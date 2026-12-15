"""실제 채팅 소켓 수신 루프와 트랜잭션을 사용한다. 소켓 입출력과 외부 푸시만 대체한다."""
import asyncio
import json
import threading
from uuid import uuid4

import jwt
import pytest_asyncio
import pywebpush
from fastapi import WebSocketDisconnect
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

import db_engine as db
from config import COOKIE_NAME, JWT_ALGORITHM, JWT_SECRET_KEY
from core.model import push_subscription
from library import notification_service
from library.ws_manager import manager
from routers import ws_chat
from tests.test_chat_retry import committed_chat as committed_chat, create_room


class Socket:
    headers = {'host': 'chat.test', 'origin': 'https://chat.test'}

    def __init__(self, uid, *frames, retry=True):
        self.cookies = {COOKIE_NAME: jwt.encode({'user_id': uid, 'username': 'Ann'},
                                                JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)}
        self.query_params = {'chat_retry': '1'} if retry else {}
        self.frames = iter(frames)
        self.events = []

    async def accept(self):
        pass

    async def receive_text(self):
        frame = next(self.frames, None)
        if frame is None:
            raise WebSocketDisconnect()
        if isinstance(frame, asyncio.Event):
            await frame.wait()
            frame = next(self.frames)
        return json.dumps(frame)

    async def send_text(self, raw):
        self.events.append(json.loads(raw))

    def received(self, kind='new_message'):
        return [event for event in self.events if event['type'] == kind]


async def drain_push():
    await asyncio.gather(*ws_chat._push_tasks)


@pytest_asyncio.fixture
async def pushes(committed_chat, monkeypatch):
    calls = []

    async def capture(uid, title, link, session):
        calls.append((uid, title, link))

    monkeypatch.setattr(notification_service, '_send_web_push', capture)
    monkeypatch.setattr(manager, 'active_connections', {})
    yield calls
    await drain_push()


def message(room_id, **fields):
    return {'action': 'send_message', 'room_id': room_id, 'content': 'hello',
            'client_message_id': str(uuid4()), **fields}


def attachment(room_id, filename='notes.txt'):
    return {'url': f'/api/uploads/chat/chat_{room_id}_{uuid4().hex[:12]}.txt',
            'file_name': filename, 'file_size': 4, 'file_type': 'text/plain'}


async def counts(room_id, session):
    result = await session.execute(text("""
        SELECT (SELECT count(*) FROM chat_message WHERE room_id = :r),
               (SELECT count(*) FROM chat_attachment JOIN chat_message USING (message_id) WHERE room_id = :r),
               (SELECT count(*) FROM notification WHERE entity_type = 'chat_room' AND entity_id = :r)
    """), {'r': room_id})
    return tuple(result.one())


async def test_commit_failure_emits_nothing(committed_chat, pushes, monkeypatch):
    sender, online, offline = committed_chat
    room = (await create_room(sender, [online, offline]))['room_id']
    recipient = Socket(online)
    await manager.connect(online, recipient)
    ws = Socket(sender, message(room, mentioned_user_ids=[online, offline], attachments=[attachment(room)]))
    attempted = []

    async def fail_commit(session):
        attempted.append(await counts(room, session))
        raise RuntimeError('commit failed')

    with monkeypatch.context() as patch:
        patch.setattr(AsyncSession, 'commit', fail_commit)
        await ws_chat.websocket_chat(ws)
        await drain_push()
    assert attempted == [(1, 1, 2)]
    assert not ws.received() and not recipient.received() and not recipient.received('notification')
    assert not pushes
    async with db.transactional_session() as session:
        assert await counts(room, session) == (0, 0, 0)


async def test_slow_mention_does_not_delay_next_message(committed_chat, monkeypatch):
    sender, offline, _ = committed_chat
    room = (await create_room(sender, [offline]))['room_id']
    async with db.transactional_session() as session:
        await push_subscription.upsert(offline, f'https://chat.test/{offline}', 'key', 'auth', session)
    loop = asyncio.get_running_loop()
    started, release = asyncio.Event(), threading.Event()
    pushes = []

    def block_mention(*, data, **kwargs):
        title = json.loads(data)['body']
        pushes.append(title)
        if title == 'Ann mentioned you in chat':
            loop.call_soon_threadsafe(started.set)
            release.wait(timeout=10)

    monkeypatch.setattr(manager, 'active_connections', {})
    monkeypatch.setattr(notification_service, 'VAPID_PRIVATE_KEY', 'test-key')
    monkeypatch.setattr(pywebpush, 'webpush', block_mention)
    ws = Socket(sender, message(room, mentioned_user_ids=[offline]), started, message(room, content='next'))
    task = asyncio.create_task(ws_chat.websocket_chat(ws))
    try:
        await asyncio.wait_for(started.wait(), 3)
        await asyncio.wait_for(asyncio.shield(task), 3)
        assert [m['message']['content'] for m in ws.received()] == ['hello', 'next']
    finally:
        release.set()
        started.set()
        await asyncio.wait_for(task, 3)
        await drain_push()
    assert sorted(pushes) == sorted(['Ann mentioned you in chat', 'Ann: hello', 'Ann: next'])


async def test_concurrent_retry_notifies_recipients_only_once(committed_chat, pushes):
    sender, online, offline = committed_chat
    room = (await create_room(sender, [online, offline]))['room_id']
    recipient = Socket(online)
    await manager.connect(online, recipient)
    original = message(room, attachments=[attachment(room)], mentioned_user_ids=[online, offline])
    first, retry = Socket(sender, original), Socket(sender, original)
    await asyncio.gather(ws_chat.websocket_chat(first), ws_chat.websocket_chat(retry))
    await drain_push()
    assert first.received() and retry.received()
    assert len({m['message']['message_id'] for m in first.received() + retry.received()}) == 1
    assert len(recipient.received()) == len(recipient.received('notification')) == 1
    assert len(pushes) == 2
    async with db.transactional_session() as session:
        assert await counts(room, session) == (1, 1, 2)


async def test_changing_recipients_does_not_notify_removed_mentions(committed_chat, pushes):
    sender, removed, current = committed_chat
    room = (await create_room(sender, [current]))['room_id']
    original = message(room, mentioned_user_ids=[removed, current])
    ws = Socket(sender, original, dict(original, mentioned_user_ids=[current]))
    await ws_chat.websocket_chat(ws)
    await drain_push()
    assert len(ws.received()) == 1  # 전송한 멘션 목록이 달라진 재시도는 여전히 거절한다.
    assert [uid for uid, _, _ in pushes] == [current, current]
    async with db.transactional_session() as session:
        assert await counts(room, session) == (1, 0, 1)


async def test_replay_only_to_requesting_socket(committed_chat, pushes):
    sender, online, offline = committed_chat
    room = (await create_room(sender, [online, offline]))['room_id']
    async with db.transactional_session() as session:
        page = await session.scalar(text("""
            WITH c AS (INSERT INTO canvas (canvas_name, key, created_by)
                       VALUES ('Docs', :key, :u) RETURNING canvas_id)
            INSERT INTO canvas_page (canvas_id, title, created_by)
            SELECT canvas_id, 'A page', :u FROM c RETURNING page_id
        """), {'key': uuid4().hex[:10], 'u': sender})
    other_tab, recipient = Socket(sender), Socket(online)
    await manager.connect(sender, other_tab)
    await manager.connect(online, recipient)
    original = message(room, canvas_page_id=page, attachments=[attachment(room)],
                       mentioned_user_ids=[online, offline, online])
    visible_at_receipt = []

    class Sender(Socket):
        async def send_text(self, raw):
            if json.loads(raw)['type'] == 'new_message':
                async with db.transactional_session() as reader:
                    visible_at_receipt.append(await counts(room, reader))
            await super().send_text(raw)

    first = Sender(sender, original)
    await ws_chat.websocket_chat(first)
    retry = Socket(sender, dict(original, content='  hello ', mentioned_user_ids=[offline, online]))
    await ws_chat.websocket_chat(retry)
    await drain_push()
    assert visible_at_receipt == [(1, 1, 2)]
    assert first.received() == retry.received() == recipient.received() == other_tab.received()
    assert len(first.received()) == 1
    saved = retry.received()[0]['message']
    assert saved['client_message_id'] == original['client_message_id']
    assert saved['content'] == 'hello' and saved['doc_ref']['page_id'] == page
    assert saved['attachments'][0]['file_url'] == original['attachments'][0]['url']
    assert len(recipient.received('notification')) == 1
    assert recipient.received('notification')[0]['notification']['link'] is None
    assert sorted(pushes) == sorted([(offline, 'Ann mentioned you in chat', f'/?chat={room}'),
                                     (offline, 'Ann: hello', f'/?chat={room}')])
    async with db.transactional_session() as session:
        assert await counts(room, session) == (1, 1, 2)


async def test_reject_mismatched_replay_and_removed_member(committed_chat, pushes):
    sender, bob, cat = committed_chat
    room = (await create_room(sender, [bob]))['room_id']
    other = (await create_room(sender, [cat]))['room_id']
    original = message(room)
    files = message(room, content='', attachments=[attachment(room), attachment(room, 'other.txt')])
    ws = Socket(sender, original, dict(original, room_id=other), dict(original, content='changed'),
                dict(original, mentioned_user_ids=[bob]), dict(original, task_id=1),
                dict(original, canvas_page_id=1), dict(original, issue_id=1),
                files, dict(files, attachments=list(reversed(files['attachments']))),
                dict(files, attachments=[dict(files['attachments'][0], file_size=5), files['attachments'][1]]))
    await ws_chat.websocket_chat(ws)
    await drain_push()
    assert [e['message']['content'] for e in ws.received()] == ['hello', '']
    async with db.transactional_session() as session:
        assert await counts(room, session) == (2, 2, 0)
        assert await counts(other, session) == (0, 0, 0)
        await session.execute(text('DELETE FROM chat_room_member WHERE room_id = :r AND user_id = :u'),
                              {'r': room, 'u': sender})
    lost_access = Socket(sender, original)
    await ws_chat.websocket_chat(lost_access)
    assert not lost_access.received()


async def test_ready_is_opt_in_and_invalid_sends_never_partially_succeed(committed_chat, pushes):
    sender, other, _ = committed_chat
    room = (await create_room(sender, [other]))['room_id']
    file = attachment(room)
    bad = [message(room, client_message_id='wrong'), message(room, client_message_id=None),
           message(room, attachments=[file] * 11), message(room, attachments=[file, attachment(room + 1)]),
           message(room, attachments=[file, dict(file, url='/api/uploads/task/t1_bad.txt')]),
           message(room, attachments=[{'url': file['url'], 'file_name': 'notes.txt'}]),
           message(room, attachments=[dict(file, file_size=-1)]), message(room, attachments=[file, None])]
    ws = Socket(sender, *bad, message(room))
    await ws_chat.websocket_chat(ws)
    assert ws.received('chat_ready') == [{'type': 'chat_ready', 'user_id': sender}]
    assert len(ws.received()) == 1
    legacy = Socket(sender, {'action': 'send_message', 'room_id': room, 'content': 'hello'}, retry=False)
    await ws_chat.websocket_chat(legacy)
    assert not legacy.received('chat_ready')
    assert 'client_message_id' not in legacy.received()[0]['message']
    async with db.transactional_session() as session:
        assert await counts(room, session) == (2, 0, 0)
