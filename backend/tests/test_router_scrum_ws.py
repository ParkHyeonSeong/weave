from contextlib import nullcontext
from unittest.mock import AsyncMock

import pytest
from fastapi import WebSocketDisconnect
from starlette.datastructures import QueryParams

from library import scrum_cells
from routers import ws_scrum as ws_router
from routers import ws_scrum_retro as retro_ws
from routers import scrum_week as week_router
from library.validator import require_login


def test_ws_scrum_route_registered():
    paths = {r.path for r in ws_router.router.routes}
    assert "/ws/scrum/{board_id}/weeks/{week_id}" in paths


@pytest.mark.parametrize("module,kind", [(ws_router, "week"), (retro_ws, "retro")])
@pytest.mark.parametrize("version,query,accepted", [
    (1, None, True), (1, "1", True), (1, "0", False), (1, "2", False),
    (1, "1.0", False), (1, "bad", False), (1, "1&scrumSchemaVersion=1", False),
    (2, None, False), (2, "1", False), (2, "2", True), (2, "3", False),
    (1, "", False),
])
async def test_scrum_schema_checked_before_join(monkeypatch, module, kind, version, query, accepted):
    monkeypatch.setattr(scrum_cells, "SCRUM_SCHEMA_VERSION", version)
    monkeypatch.setattr(module, "_verify_token", lambda token: {"user_id": 42})
    monkeypatch.setattr(module.db, "transactional_session", nullcontext)
    monkeypatch.setattr(module.member_model, "is_member", AsyncMock(return_value=True))
    model = getattr(module, f"{kind}_model")
    monkeypatch.setattr(model, "find_by_id", AsyncMock(return_value={"board_id": 3}))
    manager = AsyncMock()
    monkeypatch.setattr(module, f"scrum_{kind}_collab_manager", manager)
    ws = AsyncMock(headers={"host": "test", "origin": "https://test"}, cookies={})
    ws.query_params = QueryParams("" if query is None else f"scrumSchemaVersion={query}")
    ws.receive_bytes.side_effect = [b"\x00\x00\x01\x00", WebSocketDisconnect()]

    await getattr(module, f"websocket_scrum_{kind}")(ws, 3, 9)

    ws.accept.assert_awaited_once()
    if accepted:
        manager.join.assert_awaited_once()
        manager.handle_message.assert_awaited_once()
        ws.close.assert_not_awaited()
    else:
        ws.close.assert_awaited_once()
        assert ws.close.await_args.kwargs["code"] == 4409
        manager.join.assert_not_awaited()
        manager.handle_message.assert_not_awaited()
        ws.receive_bytes.assert_not_awaited()
        ws.send_bytes.assert_not_awaited()


def test_week_rest_route_registered_and_authed():
    routes = list(week_router.router.routes)
    paths = {r.path for r in routes}
    assert "/{board_id}/weeks/{iso_year}/{iso_week}" in paths
    for r in routes:
        deps = [d.dependency for d in getattr(r, "dependencies", [])]
        assert require_login in deps
