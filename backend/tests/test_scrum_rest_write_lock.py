"""스크럼 셀 REST 쓰기, 협업 방 입장 및 저장 응답 순서를 실제 Postgres로 확인한다.

test_collab_manager.py의 TxStore는 행 락을 흉내 내지 않는다. 여기서는 실제 컨트롤러·모델·세션으로 서로
다른 연결이 각자 커밋하는 상황을 만든다. 그래서 rollback 격리 fixture(db_session) 대신 테스트 DB에 커밋하고
끝나면 지운다.
"""
import asyncio
import contextlib
import uuid
from datetime import date
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import WebSocket
from pycrdt import Doc, XmlElement, XmlFragment
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from core.controller import scrum_board as board_ctrl
from core.controller import scrum_week as week_ctrl
from core.model import scrum_retro, scrum_week
from library import ws_collab_manager as cm
from library.scrum_cells import read_cells, write_cell_into_doc
from routers import ws_scrum, ws_scrum_retro
from routers.schema import scrum_board as board_schema
from routers.schema.scrum_cell import WeekCellWrite


def _req(user_id):
    return SimpleNamespace(state=SimpleNamespace(payload={'user_id': user_id}))


class _WS:
    async def send_bytes(self, data):
        pass


@pytest_asyncio.fixture
async def committed_board(migrated_test_db, monkeypatch):
    """커밋된 사용자·보드와 요청 세션 팩토리. 컨트롤러가 쓰는 협업 매니저와 방 저장 세션을 테스트 DB 쪽으로 바꾼다."""
    engine = create_async_engine(migrated_test_db, poolclass=NullPool)
    Session = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)

    @contextlib.asynccontextmanager
    async def test_tx():
        async with Session() as s:
            yield s
            await s.commit()

    monkeypatch.setattr(cm.db, "transactional_session", test_tx)
    mgr = cm.CollabManager(cm.ScrumWeekStore(), scrum=True)
    monkeypatch.setattr(week_ctrl, "scrum_week_collab_manager", mgr)
    tag = uuid.uuid4().hex[:8]
    async with Session() as s:
        uid = (await s.execute(text("""
            INSERT INTO "user" (email, password, username, status)
            VALUES (:e, :p, :u, 'active') RETURNING user_id
        """), {"e": f"lock-{tag}@test.local", "p": b"x", "u": f"lock{tag}"})).scalar_one()
        bid = (await board_ctrl.create(board_schema.ScrumBoardCreate(name="lock"), _req(uid), s))["board_id"]
        await s.commit()
    try:
        yield SimpleNamespace(Session=Session, mgr=mgr, uid=uid, bid=bid)
    finally:
        async with Session() as s:
            await s.execute(text("DELETE FROM scrum_board WHERE board_id = :b"), {"b": bid})  # member·week CASCADE
            await s.execute(text('DELETE FROM "user" WHERE user_id = :u'), {"u": uid})
            await s.commit()
        await engine.dispose()


async def _request(Session, call):
    """db.session 의존성과 같은 경계 — 컨트롤러가 끝난 뒤 커밋한다."""
    async with Session() as s:
        out = await call(s)
        await s.commit()
        return out


async def test_concurrent_roomless_cell_writes_keep_both(committed_board):
    # 아무도 보드를 열지 않은 주에 같은 사람의 월·화 셀 쓰기가 동시에 온다(에이전트 병렬 호출). 두 요청이 같은 옛
    # 상태를 읽으면 나중 커밋이 전체 문서로 앞 쓰기를 덮는다. 락이 없으면 거의 매번 한쪽이 사라져 5주를 확인한다.
    b = committed_board
    for week in range(1, 6):
        await _request(b.Session, lambda s: week_ctrl.get_week(b.bid, 2031, week, _req(b.uid), s))

        def write(day, value):
            return _request(b.Session, lambda s: week_ctrl.write_week_cell(
                b.bid, 2031, week, WeekCellWrite(day=day, row="plan", text=value, mode="replace"),
                _req(b.uid), s))

        await asyncio.gather(write(0, "MON"), write(1, "TUE"))
        cells = (await _request(b.Session, lambda s: week_ctrl.get_week_cells(
            b.bid, 2031, week, _req(b.uid), s)))["cells"]
        assert "MON" in cells[f"{b.uid}:0:plan"] and "TUE" in cells[f"{b.uid}:1:plan"], (week, cells)


async def test_room_join_waits_for_uncommitted_rest_write(committed_board):
    # 방이 없을 때의 REST 쓰기가 UPDATE를 보냈지만 라우트 커밋 전에 누가 보드를 연다. 입장이 커밋 전 상태를 읽으면
    # 그 방에 REST 쓰기가 없고, 그 방이 저장될 때 DB의 쓰기를 덮는다 — 입장은 커밋을 기다렸다 읽어야 한다.
    b = committed_board
    week = await _request(b.Session, lambda s: week_ctrl.get_week(b.bid, 2031, 10, _req(b.uid), s))
    week_id = week["week"]["week_id"]
    key = f"{b.uid}:2:plan"
    ws = _WS()
    rest = b.Session()
    joining = None
    try:
        await week_ctrl.write_week_cell(
            b.bid, 2031, 10, WeekCellWrite(day=2, row="plan", text="REST", mode="replace"), _req(b.uid), rest)

        async def open_board():
            async with b.Session() as s:
                room = await b.mgr.join(week_id, b.uid, ws, s)
                await s.commit()
                return room

        joining = asyncio.create_task(open_board())
        await asyncio.sleep(0.3)
        assert not joining.done()                        # REST 요청이 커밋하기 전에는 기다린다
        await rest.commit()
        room = await asyncio.wait_for(joining, 5)
        assert "REST" in read_cells(room.doc.get_update(), [key])[key]
    finally:
        await rest.close()
        if joining is not None:
            await asyncio.gather(joining, return_exceptions=True)
        await b.mgr.leave(week_id, b.uid, ws)


async def _seed_scrum_document(b, kind):
    async with b.Session() as s:
        if kind == "week":
            mgr = b.mgr
            room_id = (await scrum_week.get_or_create(b.bid, 2031, 8, s))["week_id"]
            keys = [f"{b.uid}:0:plan", f"{b.uid}:1:plan"]
        else:
            mgr = cm.CollabManager(cm.ScrumRetroStore(), scrum=True)
            retro = await scrum_retro.get_or_create_current(b.bid, "weekly", 1, 4, date(2031, 2, 17), s)
            room_id = retro["retro_id"]
            keys = [f"{b.uid}:keep", f"{b.uid}:try"]
        client = Doc()
        write_cell_into_doc(client, keys[1], "지울 글")
        await mgr.store.save_yjs_state(room_id, client.get_update(), s)
        await s.commit()
        return mgr, room_id, keys, client


@pytest.mark.parametrize("kind", ["week", "retro"])
@pytest.mark.parametrize("failure", ["update", "zero_rows", "commit"])
async def test_scrum_failed_last_leave_keeps_dirty_room(committed_board, monkeypatch, kind, failure):
    b = committed_board
    mgr, room_id, keys, client = await _seed_scrum_document(b, kind)
    ws, next_ws = _WS(), _WS()
    room = await _request(b.Session, lambda s: mgr.join(room_id, b.uid, ws, s))
    write_cell_into_doc(client, keys[0], "마지막 글")
    write_cell_into_doc(client, keys[1], "")
    await mgr.handle_message(room_id, ws, cm._encode_update(client))
    save = mgr.store.save_yjs_state

    async def fail_update(rid, state, session):
        if failure == "zero_rows":
            return await save(-rid, state, session)
        raise RuntimeError("UPDATE failed")

    async def fail_commit(session):
        raise RuntimeError("COMMIT failed")

    try:
        with monkeypatch.context() as fault:
            if failure == "commit":
                fault.setattr(AsyncSession, "commit", fail_commit)
            else:
                fault.setattr(mgr.store, "save_yjs_state", fail_update)
            await mgr.leave(room_id, b.uid, ws)

        assert mgr.rooms.get(room_id) is room and room.dirty
        async with b.Session() as s:
            original = await mgr.store.get_yjs_state(room_id, s)
            assert read_cells(original, keys) == {keys[0]: "", keys[1]: "지울 글"}
        reopened = await _request(b.Session, lambda s: mgr.join(room_id, b.uid, next_ws, s))
        expected = {keys[0]: "마지막 글", keys[1]: ""}
        assert read_cells(reopened.doc.get_update(), keys) == expected
        await mgr.leave(room_id, b.uid, next_ws)
        assert room_id not in mgr.rooms
        async with b.Session() as s:
            assert read_cells(await mgr.store.get_yjs_state(room_id, s), keys) == expected
    finally:
        if room.persist_task:
            room.persist_task.cancel()
            await asyncio.gather(room.persist_task, return_exceptions=True)


@pytest.mark.parametrize("router,kind", [(ws_scrum, "week"), (ws_scrum_retro, "retro")])
async def test_scrum_socket_commits_reconnect_deletion_then_text_and_chip_before_replies(
        committed_board, monkeypatch, router, kind):
    b = committed_board
    mgr, room_id, keys, client = await _seed_scrum_document(b, kind)
    monkeypatch.setattr(router, "_verify_token", lambda token: {"user_id": b.uid})
    monkeypatch.setattr(router, f"scrum_{kind}_collab_manager", mgr)

    # 전체 삭제만 하면 상태 벡터가 그대로다. 재접속 때 보낸 step 2에 삭제 기록이 들어 있다.
    before_delete = client.get_update()
    server_vector = client.get_state()
    write_cell_into_doc(client, keys[1], "")
    assert client.get_state() == server_vector
    step1 = cm._encode_state_vector(client)
    step2 = cm._encode_update(client, server_vector)
    write_cell_into_doc(client, keys[0], "마지막 글")
    chip = XmlElement("taskRef")
    client.get(keys[0], type=XmlFragment).children[0].children.append(chip)
    chip.attributes["taskId"] = "123"
    update = bytes([cm.MSG_SYNC, cm.SYNC_UPDATE]) + cm._encode_update(client, server_vector)[2:]
    frames = [step1, step2, b"\x04\x01\x01", update, b"\x04\x01\x02"]
    incoming = iter([{"type": "websocket.connect"},
                     *({"type": "websocket.receive", "bytes": frame} for frame in frames),
                     {"type": "websocket.disconnect", "code": 1000}])
    results = []

    async def receive():
        return next(incoming)

    async def send(event):
        data = event.get("bytes", b"")
        if data[:1] == b"\x04":
            async with b.Session() as s:
                results.append((data, await mgr.store.get_yjs_state(room_id, s)))

    ws = WebSocket({"type": "websocket", "query_string": b"scrumSchemaVersion=1",
                    "headers": [(b"host", b"test"), (b"origin", b"https://test")]}, receive, send)
    await getattr(router, f"websocket_scrum_{kind}")(ws, b.bid, room_id)
    assert [data for data, _ in results] == [b"\x04\x01\x01", b"\x04\x01\x02"]
    restored = Doc()
    restored.apply_update(before_delete)
    restored.apply_update(results[0][1])
    assert not str(restored.get(keys[1], type=XmlFragment))
    assert read_cells(results[1][1], keys) == {keys[0]: "마지막 글", keys[1]: ""}
    restored.apply_update(results[1][1])
    assert 'taskId="123"' in str(restored.get(keys[0], type=XmlFragment))
    assert room_id not in mgr.rooms
    reopened = await _request(b.Session, lambda s: mgr.join(room_id, b.uid, _WS(), s))
    assert 'taskId="123"' in str(reopened.doc.get(keys[0], type=XmlFragment))
    assert not str(reopened.doc.get(keys[1], type=XmlFragment))
