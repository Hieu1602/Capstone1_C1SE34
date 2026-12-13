"""
================================================================================
TỔNG QUAN FILE: test_appointment_history.py (backend/tests/)
================================================================================
- Vai trò: Bộ kiểm thử đơn vị thuần túy (pure unit tests, không cần kết nối DB)
  xác minh 2 thành phần cốt lõi của nghiệp vụ Lịch hẹn khám:
    1. Dịch vụ theo dõi lịch sử thay đổi (`app.services.appointment_history` - alias
       tương thích ngược trỏ về `app.services.scheduler.appointment_history`): chụp ảnh
       trước/sau (`snapshot`, `diff`) và phân loại hành động cập nhật (`RESCHEDULED` vs `UPDATED`).
    2. Hàm phân loại ô giờ bận (`classify_busy_slot` trong `app.crud.crud_appointment`)
       giữa `"PENDING"` (lịch do gia đình đề xuất, chờ bác sĩ duyệt) và `"BUSY"`.
- Ai gọi / Nơi sử dụng:
    - Chạy bằng pytest từ thư mục `backend/`: `pytest tests/test_appointment_history.py`.
- Kịch bản kiểm thử:
    - Test 1 (`test_reschedule_detected_with_old_and_new_time`): Đổi `scheduled_at` -> `diff`
      phát hiện đúng khóa `"scheduled_at"` kèm giá trị cũ/mới và `resolve_update_action` trả `"RESCHEDULED"`.
    - Test 2 (`test_non_time_edit_is_plain_update`): Chỉ đổi `location` (không đổi giờ) ->
      `diff` trả về `{"location": ["PK", "Tại nhà"]}` và `resolve_update_action` trả `"UPDATED"`.
    - Test 3 (`test_busy_slot_kind_pending_only_for_unconfirmed_family_requests`): Kiểm tra đủ 4 tổ hợp
      trạng thái & người tạo lịch để chắc chắn chỉ lịch `UPCOMING` do người ngoài bác sĩ tạo
      (gia đình yêu cầu) mới gắn nhãn `"PENDING"`.
================================================================================
"""

from datetime import datetime, timezone
from types import SimpleNamespace

from app.services import appointment_history as h


def _apt(**kw):
    """
    Hàm helper tạo đối tượng lịch hẹn giả lập (mock object bằng `SimpleNamespace`)
    với đầy đủ 7 trường theo dõi trong `TRACKED_FIELDS`, cho phép ghi đè từng trường qua `**kw`.
    """
    base = dict(
        scheduled_at=datetime(2026, 12, 1, 2, 0, tzinfo=timezone.utc),
        duration_minutes=30, visit_type="CLINIC", location="PK", exam_type=None, instructions=None, status="UPCOMING",
    )
    base.update(kw)
    return SimpleNamespace(**base)


def test_reschedule_detected_with_old_and_new_time():
    """
    Kiểm tra khi chỉ thay đổi thời gian khám (`scheduled_at`):
    - `diff()` phải ghi nhận đúng duy nhất khóa `"scheduled_at"` và giữ giá trị cũ ở vị trí `[0]`.
    - `resolve_update_action()` phải tự phân loại thành `"RESCHEDULED"` thay vì `"UPDATED"`.
    """
    # Chụp trạng thái ban đầu trước khi sửa lịch.
    before = h.snapshot(_apt())
    # So sánh với bản chụp sau khi dời giờ sang ngày 2026-12-02.
    changes = h.diff(before, h.snapshot(_apt(scheduled_at=datetime(2026, 12, 2, 3, 0, tzinfo=timezone.utc))))
    assert list(changes) == ["scheduled_at"]
    assert changes["scheduled_at"][0].startswith("2026-12-01")
    assert h.resolve_update_action(changes) == "RESCHEDULED"


def test_non_time_edit_is_plain_update():
    """
    Kiểm tra khi chỉnh sửa các trường thông tin khác (ví dụ đổi địa điểm `location` từ `"PK"` sang `"Tại nhà"`)
    nhưng giữ nguyên giờ hẹn: `resolve_update_action()` phải trả về `"UPDATED"`.
    """
    changes = h.diff(h.snapshot(_apt()), h.snapshot(_apt(location="Tại nhà")))
    assert changes == {"location": ["PK", "Tại nhà"]}
    assert h.resolve_update_action(changes) == "UPDATED"


def test_busy_slot_kind_pending_only_for_unconfirmed_family_requests():
    """
    Kiểm tra logic phân loại ô giờ chiếm chỗ trên lịch bác sĩ (`classify_busy_slot`):
    - Chỉ trả `"PENDING"` khi `status == "UPCOMING"` VÀ `created_by` khác `doctor_id` (gia đình gửi yêu cầu chờ duyệt).
    - Các trường hợp còn lại (đã `CONFIRMED`, do bác sĩ tự tạo, hoặc `created_by` là `None`) đều trả `"BUSY"`.
    """
    from app.crud.crud_appointment import classify_busy_slot

    doctor, family = "doc-1", "user-9"
    assert classify_busy_slot("UPCOMING", family, doctor) == "PENDING"  # gia đình yêu cầu, chờ BS
    assert classify_busy_slot("CONFIRMED", family, doctor) == "BUSY"  # BS đã xác nhận
    assert classify_busy_slot("UPCOMING", doctor, doctor) == "BUSY"  # BS tự tạo / dời lịch
    assert classify_busy_slot("UPCOMING", None, doctor) == "BUSY"  # Dữ liệu cũ không có created_by -> mặc định BUSY
