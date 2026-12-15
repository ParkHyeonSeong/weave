"""응답 유실 직후의 재시도를 별도 PostgreSQL 세션에서 검증한다."""
import asyncio
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

import db_engine as db
import main
from config import COOKIE_NAME
from core.controller import auth, chat
from core.model import chat_message
from routers.schema.chat import ChatRoomCreate


@pytest_asyncio.fixture
async def committed_chat(migrated_test_db, monkeypatch):
    engine = create_async_engine(migrated_test_db, poolclass=NullPool)
    monkeypatch.setattr(db, 'AsyncSessionLocal', async_sessionmaker(engine, expire_on_commit=False))
    users = []
    async with db.transactional_session() as session:
        for name in ['Ann', 'Bob', 'Cat']:
            users.append(await session.scalar(text("""
                INSERT INTO "user" (email, password, username, status)
                VALUES (:email, :password, :name, 'active') RETURNING user_id
            """), {'email': f'{uuid4()}@chat.test', 'password': b'x', 'name': name}))
    try:
        yield users
    finally:
        async with db.transactional_session() as session:
            await session.execute(text('DELETE FROM notification WHERE user_id = ANY(:ids)'), {'ids': users})
            await session.execute(text('DELETE FROM chat_room WHERE created_by = ANY(:ids)'), {'ids': users})
            await session.execute(text('DELETE FROM canvas WHERE created_by = ANY(:ids)'), {'ids': users})
            await session.execute(text('DELETE FROM "user" WHERE user_id = ANY(:ids)'), {'ids': users})
        await engine.dispose()


async def create_room(sender, members, key=None, kind='group', *, barrier=None):
    request = SimpleNamespace(state=SimpleNamespace(payload={'user_id': sender}))
    fields = {'client_room_id': key} if key is not None else {}
    body = ChatRoomCreate(room_type=kind, member_ids=members, **fields)
    async with db.transactional_session() as session:
        if barrier:
            await session.connection()
            await barrier.wait()
        return await chat.create_room(body, request, session)


async def test_concurrent_retry_returns_one_message(committed_chat):
    sender, other, _ = committed_chat
    room_id = (await create_room(sender, [other]))['room_id']
    barrier = asyncio.Barrier(2)
    key = uuid4()

    async def send(user, message_key, concurrent=False):
        async with db.transactional_session() as session:
            if concurrent:
                await session.connection()
                await barrier.wait()
            return await chat_message.create(
                room_id, user, 'hello', session, client_message_id=message_key,
                request_hash=b'a' * 32 if message_key else None)

    first, retry = await asyncio.gather(send(sender, key, True), send(sender, key, True))
    assert first['message_id'] == retry['message_id']
    assert sorted([first['created'], retry['created']]) == [False, True]
    async with db.transactional_session() as session:
        assert await session.scalar(text('SELECT count(*) FROM chat_message WHERE room_id = :r'),
                                    {'r': room_id}) == 1
        assert await chat_message.create(room_id, sender, 'changed', session, client_message_id=key,
                                         request_hash=b'b' * 32) is None

    others = [await send(sender, uuid4()), await send(other, key), await send(sender, None),
              await send(sender, None)]
    assert len({m['message_id'] for m in [first, *others]}) == 5


async def test_room_response_lost(committed_chat):
    sender, bob, cat = committed_chat
    key = str(uuid4())
    barrier = asyncio.Barrier(2)
    first, concurrent = await asyncio.gather(
        create_room(sender, [bob, cat], key, barrier=barrier),
        create_room(sender, [cat, bob], key, barrier=barrier))
    room_id = first['room_id']
    assert concurrent['room_id'] == room_id
    assert (await create_room(sender, [bob, cat], key))['room_id'] == room_id
    assert not (await create_room(sender, [bob], key))['status']
    assert (await create_room(sender, [bob, cat], str(uuid4())))['room_id'] != room_id
    assert (await create_room(bob, [sender, cat], key))['room_id'] != room_id

    async with db.transactional_session() as session:
        await session.execute(text('DELETE FROM chat_room_member WHERE user_id = :u AND room_id = :r'),
                              {'u': sender, 'r': room_id})
    assert not (await create_room(sender, [bob, cat], key))['status']
    async with db.transactional_session() as session:
        assert await session.scalar(text('SELECT count(*) FROM chat_room_member WHERE room_id = :r'),
                                    {'r': room_id}) == 2


@pytest.mark.parametrize('fail_commit', [False, True])
async def test_room_post_waits_for_commit(committed_chat, monkeypatch, fail_commit):
    sender, bob, cat = committed_chat
    key = uuid4()
    events = []
    commit = AsyncSession.commit

    async def finish(session):
        if fail_commit:
            events.append('failed')
            raise RuntimeError('room commit failed')
        await commit(session)
        events.append('committed')

    async def observe_response(scope, receive, send):
        async def record(frame):
            if frame['type'] == 'http.response.start':
                events.append(frame['status'])
            await send(frame)

        await main.app(scope, receive, record)

    token = auth._create_token(sender, 'ann@chat.test', 'Ann')
    transport = httpx.ASGITransport(app=observe_response, raise_app_exceptions=False)
    with monkeypatch.context() as patch:
        patch.setattr(AsyncSession, 'commit', finish)
        async with httpx.AsyncClient(transport=transport, base_url='https://chat.test',
                                     cookies={COOKIE_NAME: token}) as client:
            response = await client.post('/api/chat', json={
                'client_room_id': str(key), 'room_type': 'group', 'member_ids': [bob, cat]})
    async with db.AsyncSessionLocal() as reader:
        room_id = await reader.scalar(text('SELECT room_id FROM chat_room WHERE client_room_id = :key'),
                                      {'key': key})
    if fail_commit:
        assert events == ['failed', 500]
        assert room_id is None and 'room_id' not in response.json()
    else:
        assert events == ['committed', 200]
        assert room_id and response.json()['room_id'] == room_id


async def test_room_retry_checks_existing_dm_and_recipient(committed_chat):
    sender, bob, cat = committed_chat
    key = str(uuid4())
    dm = await create_room(sender, [bob], key, 'dm')
    assert (await create_room(sender, [bob], key, 'dm'))['room_id'] == dm['room_id']
    assert (await create_room(bob, [sender], str(uuid4()), 'dm'))['room_id'] == dm['room_id']
    assert not (await create_room(sender, [bob], key, 'group'))['status']
    await create_room(sender, [cat], None, 'dm')
    assert not (await create_room(sender, [cat], key, 'dm'))['status']


@pytest.mark.parametrize('key', ['invalid', None])
def test_invalid_room_key_is_not_an_unkeyed_create(key):
    with pytest.raises(ValidationError):
        ChatRoomCreate(member_ids=[1], client_room_id=key)
