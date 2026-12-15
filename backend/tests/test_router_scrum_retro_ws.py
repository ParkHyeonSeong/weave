from contextlib import nullcontext
from unittest.mock import AsyncMock

import pytest
from starlette.datastructures import QueryParams

from routers import ws_scrum
from routers import ws_scrum_retro as ws_router
from routers import scrum_retro as retro_router
from library.validator import require_login


def test_ws_scrum_retro_route_registered():
    paths = {r.path for r in ws_router.router.routes}
    assert "/ws/scrum/{board_id}/retros/{retro_id}" in paths


@pytest.mark.parametrize("module,kind", [(ws_scrum, "week"), (ws_router, "retro")])
@pytest.mark.parametrize("code", [4001, 4003, 4004])
async def test_scrum_schema_rejection_does_not_preempt_access_checks(monkeypatch, module, kind, code):
    monkeypatch.setattr(module, "_verify_token", lambda token: None if code == 4001 else {"user_id": 42})
    monkeypatch.setattr(module.db, "transactional_session", nullcontext)
    monkeypatch.setattr(module.member_model, "is_member", AsyncMock(return_value=code != 4003))
    monkeypatch.setattr(getattr(module, f"{kind}_model"), "find_by_id", AsyncMock(return_value=None))
    ws = AsyncMock(headers={"host": "test", "origin": "https://test"}, cookies={})
    ws.query_params = QueryParams("scrumSchemaVersion=invalid")

    await getattr(module, f"websocket_scrum_{kind}")(ws, 3, 9)

    ws.accept.assert_not_awaited()
    assert ws.close.await_args.kwargs["code"] == code


def test_retro_rest_routes_registered_and_authed():
    routes = list(retro_router.router.routes)
    paths = {r.path for r in routes}
    assert "/{board_id}/retros/current" in paths
    assert "/{board_id}/retros" in paths
    for r in routes:
        deps = [d.dependency for d in getattr(r, "dependencies", [])]
        assert require_login in deps


def test_retro_rest_route_ordering_current_before_list():
    # 정적 경로(/retros/current)가 동적 매칭(/retros)보다 먼저 선언되어야 한다.
    paths = [r.path for r in retro_router.router.routes]
    assert paths.index("/{board_id}/retros/current") < paths.index("/{board_id}/retros")
