"""
TỔNG QUAN FILE: Bộ kiểm thử và rà soát (audit) cơ chế Heartbeat thiết bị và giám sát Web Admin (Module FC23 / TC-FC24).

- Vai trò: Kiểm chứng logic TTL 60 giây trên `RedisService` khi thiết bị gửi heartbeat, đồng thời rà soát
  các khoảng trống hiện tại trong endpoint đồng bộ heartbeat DB, endpoint cập nhật ticket hỗ trợ cho Admin
  và phân quyền `get_current_user` trên các route giám sát hạ tầng.
- Đối tượng được kiểm thử / Fixture chính:
  + `app.services.redis.redis_service.RedisService` (kết hợp lớp giả lập `_FakeTTLRedis` theo đồng hồ ảo).
  + `crud_device.update_heartbeat`, `mobile_devices_ep.post_device_heartbeat`.
  + `mobile_support_ep.router`, `admin_monitoring_ep`, `admin_infra_ep`.
- Các nhóm test case:
  1. `test_tc_fc24_10_heartbeat_timeout_branches_30_59_61_never`: Kiểm tra biên TTL 60s ở các mốc 30s, 59s, 61s và thiết bị chưa từng gửi heartbeat.
  2. `test_tc_fc24_02_03_heartbeat_db_sync_and_offline_alert_gap`: Kiểm tra mã nguồn xác nhận `update_heartbeat` chưa gọi `set_device_heartbeat`.
  3. `test_tc_fc24_06_support_admin_update_routes_missing`: Kiểm tra danh sách route của module support hiện chưa có route cập nhật trạng thái cho Admin.
  4. `test_tc_fc24_07_admin_monitoring_dependency_audit`: Kiểm tra các endpoint giám sát/hạ tầng admin hiện chưa gắn dependency `get_current_user`.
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

from app.api.rest.endpoints.care import devices as mobile_devices_ep  # noqa: E402
from app.api.rest.endpoints.care import support as mobile_support_ep  # noqa: E402
from app.api.rest.endpoints.admin import infrastructure as admin_infra_ep  # noqa: E402
from app.api.rest.endpoints.admin import monitoring as admin_monitoring_ep  # noqa: E402
from app.crud.crud_device import crud_device  # noqa: E402
from app.services.redis.redis_service import RedisService  # noqa: E402


class _FakeTTLRedis:
    """
    Lớp giả lập Redis bất đồng bộ hỗ trợ kiểm tra hết hạn khóa (TTL) dựa trên hàm đồng hồ ảo `clock_fn`.

    Cho phép mô phỏng thời gian trôi qua (30s, 59s, 61s) tức thì trong unit test mà không cần `time.sleep()`.
    """

    def __init__(self, clock_fn):
        """Khởi tạo bộ lưu trữ khóa-giá trị (kèm mốc hết hạn), tập hợp và hash trong bộ nhớ."""
        self._now = clock_fn
        self._kv: dict[str, tuple[str, float | None]] = {}
        self._sets: dict[str, set[str]] = {}
        self._hashes: dict[str, dict[str, str]] = {}

    async def set(self, key: str, value: str, ex: int | None = None):
        """Lưu cặp khóa/giá trị vào bộ nhớ kèm thời điểm hết hạn `self._now() + ex` nếu có `ex`."""
        exp = (self._now() + ex) if ex is not None else None
        self._kv[key] = (value, exp)
        return True

    async def get(self, key: str):
        """Lấy giá trị theo `key`; tự động xóa và trả về `None` nếu đồng hồ ảo đã vượt quá mốc `exp`."""
        item = self._kv.get(key)
        if not item:
            return None
        val, exp = item
        if exp is not None and self._now() >= exp:
            del self._kv[key]
            return None
        return val

    async def sadd(self, key: str, member: str):
        """Thêm một phần tử `member` vào tập hợp tại `key` trong bộ nhớ giả lập."""
        self._sets.setdefault(key, set()).add(member)

    async def smembers(self, key: str):
        """Trả về bản sao tập hợp các phần tử đang lưu tại `key`."""
        return set(self._sets.get(key, set()))

    async def srem(self, key: str, member: str):
        """Xóa phần tử `member` khỏi tập hợp tại `key` (bỏ qua nếu không tồn tại)."""
        self._sets.get(key, set()).discard(member)

    async def hset(self, key: str, field: str, value: str):
        """Gán giá trị `value` cho trường `field` trong hash tại `key`."""
        self._hashes.setdefault(key, {})[field] = value


def test_tc_fc24_10_heartbeat_timeout_branches_30_59_61_never():
    """
    TC-FC24-10: Kiểm tra ranh giới TTL 60 giây của heartbeat thiết bị trên `RedisService`.

    Kiểm chứng 4 nhánh: sau 30s (online), sau 59s (sát biên, vẫn online),
    sau 61s (vừa hết hạn -> offline và biến mất khỏi `get_online_devices`), và thiết bị chưa từng gửi (`never`).
    """
    # Dùng đồng hồ ảo bắt đầu tại t=1000.0 và mock _client trả về _FakeTTLRedis.
    t_now = [1000.0]
    fake_redis = _FakeTTLRedis(lambda: t_now[0])
    svc = RedisService()
    svc._client = AsyncMock(return_value=fake_redis)  # type: ignore[method-assign]

    assert svc.TTL_DEVICE_HEARTBEAT == 60

    async def _run():
        """Chạy tuần tự kịch bản gửi heartbeat tại t=1000 và kiểm tra trạng thái online ở các mốc 30s, 59s, 61s."""
        # Gửi heartbeat lần đầu tại t = 1000.0
        await svc.set_device_heartbeat("GW-EDGE-01")
        t_now[0] = 1030.0  # Sau 30s -> còn hạn (Online)
        at_30 = await svc.is_device_online("GW-EDGE-01")
        t_now[0] = 1059.0  # Sau 59s -> vẫn còn hạn (Online)
        at_59 = await svc.is_device_online("GW-EDGE-01")
        t_now[0] = 1061.0  # Sau 61s -> quá TTL 60s -> hết hạn (Offline)
        at_61 = await svc.is_device_online("GW-EDGE-01")
        online_after = await svc.get_online_devices()
        never_sent = await svc.is_device_online("GW-NEVER-SENT")
        return at_30, at_59, at_61, online_after, never_sent

    at_30, at_59, at_61, online_after, never_sent = asyncio.run(_run())
    # Xác nhận đúng trạng thái ở từng mốc thời gian và danh sách thiết bị đang trực tuyến.
    assert at_30 is True
    assert at_59 is True
    assert at_61 is False
    assert "GW-EDGE-01" not in online_after
    assert never_sent is False


def test_tc_fc24_02_03_heartbeat_db_sync_and_offline_alert_gap():
    """
    TC-FC24-02/03: Kiểm tra tĩnh mã nguồn để ghi nhận khoảng trống đồng bộ giữa DB heartbeat và Redis TTL.

    Xác nhận `crud_device.update_heartbeat` và `post_device_heartbeat` hiện chỉ ghi PostgreSQL
    mà chưa gọi `redis_service.set_device_heartbeat`.
    """
    hb_src = inspect.getsource(crud_device.update_heartbeat)
    ep_src = inspect.getsource(mobile_devices_ep.post_device_heartbeat)
    syncs_redis_from_heartbeat = "set_device_heartbeat" in hb_src or "set_device_heartbeat" in ep_src
    # Hiện tại update_heartbeat chỉ ghi xuống Postgres mà chưa gọi redis_service.set_device_heartbeat
    assert syncs_redis_from_heartbeat is False


def test_tc_fc24_06_support_admin_update_routes_missing():
    """
    TC-FC24-06: Kiểm tra các đường dẫn đã đăng ký trong `mobile_support_ep.router`.

    Xác nhận đã có `/tickets` và `/tickets/me`, nhưng hiện chưa tồn tại endpoint cập nhật trạng thái ticket cho Admin.
    """
    support_routes = [r.path for r in mobile_support_ep.router.routes]
    has_status_update = any("status" in p or "{ticket_id}" in p for p in support_routes)
    assert "/tickets" in support_routes
    assert "/tickets/me" in support_routes
    assert has_status_update is False


def test_tc_fc24_07_admin_monitoring_dependency_audit():
    """
    TC-FC24-07: Kiểm tra tĩnh mã nguồn các endpoint giám sát/hạ tầng phía Admin.

    Ghi nhận `get_services_health`, `get_metrics` và `get_database_status` hiện chưa khai báo dependency `get_current_user`.
    """
    mon_src = inspect.getsource(admin_monitoring_ep.get_services_health)
    metrics_src = inspect.getsource(admin_monitoring_ep.get_metrics)
    db_src = inspect.getsource(admin_infra_ep.get_database_status)
    assert "get_current_user" not in mon_src
    assert "get_current_user" not in metrics_src
    assert "get_current_user" not in db_src
