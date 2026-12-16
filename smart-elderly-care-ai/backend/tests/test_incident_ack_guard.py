"""
TỔNG QUAN FILE: Bộ kiểm thử bảo vệ an toàn cho thao tác xác nhận hàng loạt sự cố (`acknowledge_all`).

- Vai trò: Đảm bảo hàm `crud_incident.acknowledge_all` không thực hiện cập nhật hàng loạt khi không truyền `current_user_id`,
  ngăn chặn lỗi bảo mật xác nhận nhầm toàn bộ cảnh báo của mọi hộ gia đình trong hệ thống.
- Đối tượng được kiểm thử / Fixture chính:
  + `app.crud.crud_incident.crud_incident`: Đối tượng CRUD xử lý sự cố y tế / cảnh báo.
- Các nhóm test case:
  1. `test_acknowledge_all_without_user_is_noop`: Truyền `db=None, current_user_id=None` và xác nhận trả về 0 (không tác động bản ghi nào).
"""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.crud.crud_incident import crud_incident
from app.services.vitals.alert_texts import alert_snapshot, alert_title


def test_acknowledge_all_without_user_is_noop():
    """Kiểm tra hàm `acknowledge_all` trả về 0 (no-op) khi `current_user_id=None`, không đụng tới DB."""
    # Không có user -> không được xác nhận hàng loạt (trước đây dễ xác nhận nhầm mọi cảnh báo của mọi gia đình)
    assert asyncio.run(crud_incident.acknowledge_all(db=None, current_user_id=None)) == 0


FALL_NOTES = (
    '{"patient_id": "fc51dc68-3ea2-4394-ac4b-906364ae425d", "patient_name": "Nguyễn Văn A", "person_role": "elderly", '
    '"fusion": {"watch": {"heart_rate": 89, "spo2": 99}}}'
)


def _run_with_incident(existing, action, **kwargs):
    """Chạy `acknowledge`/`reopen` trên một sự cố giả, không cần CSDL."""
    incident = SimpleNamespace(notes=existing, is_acknowledged=False, acknowledged_at=None, acknowledged_by=None)
    with patch.object(crud_incident, "get", AsyncMock(return_value=incident)):
        asyncio.run(getattr(crud_incident, action)(AsyncMock(), None, **kwargs))
    return incident


def test_acknowledge_keeps_who_fell_and_watch_reading():
    """Bấm "Tôi đã hỗ trợ" không được xóa tên người ngã và chỉ số đồng hồ camera đã lưu."""
    incident = _run_with_incident(f"{FALL_NOTES}\nSTOOD_DOWN|ổn định", "acknowledge", notes="Tôi đã hỗ trợ")
    assert incident.notes.endswith("STOOD_DOWN|ổn định\nTôi đã hỗ trợ")
    snapshot = alert_snapshot(incident.notes)
    assert (snapshot["patient_name"], snapshot["heart_rate"], snapshot["spo2"]) == ("Nguyễn Văn A", 89, 99)
    assert alert_title("FALL_DETECTED", "CRITICAL", incident.notes) == "🚨 Khẩn cấp: Người cao tuổi té ngã"

    incident = _run_with_incident(f"{FALL_NOTES}\nESCALATED_AUTO_CALL|x", "reopen", notes="Chưa an toàn")
    assert alert_snapshot(incident.notes)["heart_rate"] == 89
    assert "ESCALATED_AUTO_CALL" not in incident.notes


def test_acknowledge_plain_notes_still_keeps_tags():
    """Thông báo thường vẫn giữ thẻ USER/APT như trước."""
    incident = _run_with_incident("USER:ab-12|APT:cd-34", "acknowledge", notes="Đã xem")
    assert incident.notes == "USER:ab-12|APT:cd-34 | Đã xem"


def test_guest_fall_never_carries_the_elderly_watch_reading():
    notes = FALL_NOTES.replace('"elderly"', '"guest"')
    assert set(alert_snapshot(notes).values()) == {None}
