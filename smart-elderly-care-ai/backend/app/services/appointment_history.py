"""Compatibility alias; canonical implementation lives in app.services.scheduler.appointment_history."""
# TỔNG QUAN FILE: Alias giữ tương thích cho các đường dẫn import cũ `app.services.appointment_history`.
# - Mã nguồn thực tế nằm ở: `backend/app/services/scheduler/appointment_history.py`.
# - Chức năng: Ghi và đọc lịch sử thay đổi của lịch khám (ai tạo/dời/hủy, lúc nào).
import sys
from app.services.scheduler import appointment_history as _impl
# Re-export tường minh để bộ kiểm tra kiểu tĩnh (Pyrefly/Pylance) nhận diện thuộc tính
from app.services.scheduler.appointment_history import (
    TRACKED_FIELDS,
    attach_last_events,
    diff,
    latest_events_map,
    list_events,
    record,
    resolve_update_action,
    snapshot,
    to_dict,
)

__all__ = [
    "TRACKED_FIELDS",
    "attach_last_events",
    "diff",
    "latest_events_map",
    "list_events",
    "record",
    "resolve_update_action",
    "snapshot",
    "to_dict",
]

sys.modules[__name__] = _impl
