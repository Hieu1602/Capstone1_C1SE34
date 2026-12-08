"""Backend verification tests for Fleet Heartbeat & Cloud Monitoring (Module FC23 / TC-FC24).

Covers:
- TC-FC24-02 / 03: Checking whether stopping/resuming heartbeat flips DB online state & raises/clears offline alerts.
- TC-FC24-06: Support ticket creation + missing Admin status update endpoints.
- TC-FC24-07: Non-admin authorization check on Web Admin router functions/dependencies.
- TC-FC24-10: RedisService 60-second TTL heartbeat timeout branches (30s, 59s, 61s, never).
"""

from __future__ import annotations

import asyncio
import inspect
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest

backend_dir = Path(__file__).resolve().parent.parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

from app.api.v1.endpoints.mobile import devices as mobile_devices_ep  # noqa: E402
from app.api.v1.endpoints.mobile import support as mobile_support_ep  # noqa: E402
from app.api.v1.endpoints.web_admin import infrastructure as admin_infra_ep  # noqa: E402
from app.api.v1.endpoints.web_admin import monitoring as admin_monitoring_ep  # noqa: E402
from app.crud.crud_device import crud_device  # noqa: E402
from app.services.redis.redis_service import RedisService  # noqa: E402


class _FakeTTLRedis:
    """Minimal async Redis double tracking per-key expiration against a virtual clock."""

    # Khởi tạo bộ lưu trữ Redis giả lập trong bộ nhớ hỗ trợ hàm thời gian.
    def __init__(self, clock_fn):
        self._now = clock_fn
        self._kv: dict[str, tuple[str, float | None]] = {}
        self._sets: dict[str, set[str]] = {}
        self._hashes: dict[str, dict[str, str]] = {}

    # Lưu cặp khóa giá trị vào Redis giả lập kèm thời gian hết hạn TTL.
    async def set(self, key: str, value: str, ex: int | None = None):
        exp = (self._now() + ex) if ex is not None else None
        self._kv[key] = (value, exp)
        return True

    # Lấy giá trị theo khóa từ Redis giả lập và xóa nếu đã quá hạn TTL.
    async def get(self, key: str):
        item = self._kv.get(key)
        if not item:
            return None
        val, exp = item
        if exp is not None and self._now() >= exp:
            del self._kv[key]
            return None
        return val

    # Thêm một phần tử vào tập hợp theo khóa trong Redis giả lập.
    async def sadd(self, key: str, member: str):
        self._sets.setdefault(key, set()).add(member)

    # Trả về bản sao tập hợp các phần tử theo khóa từ Redis giả lập.
    async def smembers(self, key: str):
        return set(self._sets.get(key, set()))

    # Xóa một phần tử khỏi tập hợp theo khóa trong Redis giả lập.
    async def srem(self, key: str, member: str):
        self._sets.get(key, set()).discard(member)

    # Gán giá trị cho một trường trong hash theo khóa trên Redis giả lập.
    async def hset(self, key: str, field: str, value: str):
        self._hashes.setdefault(key, {})[field] = value


def test_tc_fc24_10_heartbeat_timeout_branches_30_59_61_never():
    """TC-FC24-10: Verify 60s Redis TTL boundary across 30s, 59s, 61s, and never."""
    t_now = [1000.0]
    fake_redis = _FakeTTLRedis(lambda: t_now[0])
    svc = RedisService()
    svc._client = AsyncMock(return_value=fake_redis)  # type: ignore[method-assign]

    assert svc.TTL_DEVICE_HEARTBEAT == 60

    # Kiểm thử vòng đời heartbeat của gateway ở các mốc 30s, 59s còn trực tuyến và 61s quá hạn ngoại tuyến.
    async def _run():
        # Sent at t=1000.0
        await svc.set_device_heartbeat("GW-EDGE-01")
        t_now[0] = 1030.0  # 30s -> Online
        at_30 = await svc.is_device_online("GW-EDGE-01")
        t_now[0] = 1059.0  # 59s -> still Online
        at_59 = await svc.is_device_online("GW-EDGE-01")
        t_now[0] = 1061.0  # 61s -> expired -> Offline
        at_61 = await svc.is_device_online("GW-EDGE-01")
        online_after = await svc.get_online_devices()
        never_sent = await svc.is_device_online("GW-NEVER-SENT")
        return at_30, at_59, at_61, online_after, never_sent

    at_30, at_59, at_61, online_after, never_sent = asyncio.run(_run())
    assert at_30 is True
    assert at_59 is True
    assert at_61 is False
    assert "GW-EDGE-01" not in online_after
    assert never_sent is False


def test_tc_fc24_02_03_heartbeat_db_sync_and_offline_alert_gap():
    """TC-FC24-02/03: Audit whether post_device_heartbeat syncs Redis TTL and whether 60s offline alerts exist."""
    hb_src = inspect.getsource(crud_device.update_heartbeat)
    ep_src = inspect.getsource(mobile_devices_ep.post_device_heartbeat)
    syncs_redis_from_heartbeat = "set_device_heartbeat" in hb_src or "set_device_heartbeat" in ep_src
    # Currently update_heartbeat only writes Postgres without calling redis_service.set_device_heartbeat
    assert syncs_redis_from_heartbeat is False


def test_tc_fc24_06_support_admin_update_routes_missing():
    """TC-FC24-06: Verify whether any admin ticket list or status-update endpoint exists."""
    support_routes = [r.path for r in mobile_support_ep.router.routes]
    has_status_update = any("status" in p or "{ticket_id}" in p for p in support_routes)
    assert "/tickets" in support_routes
    assert "/tickets/me" in support_routes
    assert has_status_update is False


def test_tc_fc24_07_admin_monitoring_dependency_audit():
    """TC-FC24-07: Check whether monitoring/infrastructure endpoints enforce admin role dependency."""
    mon_src = inspect.getsource(admin_monitoring_ep.get_services_health)
    metrics_src = inspect.getsource(admin_monitoring_ep.get_metrics)
    db_src = inspect.getsource(admin_infra_ep.get_database_status)
    assert "get_current_user" not in mon_src
    assert "get_current_user" not in metrics_src
    assert "get_current_user" not in db_src
