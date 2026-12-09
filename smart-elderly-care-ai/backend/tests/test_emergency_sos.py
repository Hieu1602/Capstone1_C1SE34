"""
TỔNG QUAN FILE: test_emergency_sos.py

- Vai trò:
  Kiểm thử xác thực schema đầu vào và logic xử lý endpoint kích hoạt cảnh báo khẩn cấp SOS
  dành cho ứng dụng di động (gửi thông báo FCM tới người thân trong nhà và trả về đầu số 115).

- Đối tượng được kiểm thử / Mock sử dụng:
  + Schema & endpoint mục tiêu: `EmergencySOSRequest` (`app.schemas.emergency`) và
    `emergency.trigger_emergency_sos` (`app.api.rest.endpoints.care.emergency`).
  + Mock sử dụng: `monkeypatch` thay thế `_get_household_recipients` và `asyncio.to_thread`,
    `AsyncMock` giả lập hàm gửi FCM bất đồng bộ, `SimpleNamespace` giả lập user/recipient,
    `object()` giả lập `AsyncSession` (không thao tác DB thật).

- Các nhóm test case chính:
  1. Validation tọa độ GPS & độ dài chuỗi: từ chối vĩ độ/kinh độ ngoài biên hoặc địa chỉ/lời nhắn > 500 ký tự.
  2. Luồng SOS có người nhận trong hộ gia đình: gửi FCM với payload chuẩn và trả về `tel:115`.
  3. Luồng SOS khi chưa có người nhận FCM: vẫn trả về số gọi khẩn cấp `115` để gọi cứu thương kịp thời.
"""

import asyncio
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.rest.endpoints.care import emergency
from app.models.user import User
from app.schemas.emergency import EmergencySOSRequest


# Kiểm tra schema EmergencySOSRequest từ chối tọa độ không hợp lệ hoặc chuỗi vượt quá giới hạn ký tự.
@pytest.mark.parametrize(
    "payload",
    [
        {"latitude": 91, "longitude": 0},
        {"longitude": -181},
        {"address": "x" * 501},
        {"message": "x" * 501},
    ],
)
def test_emergency_sos_rejects_invalid_location_or_oversized_message(payload):
    """
    Kiểm thử Pydantic schema `EmergencySOSRequest` chặn tọa độ sai hoặc nội dung quá dài.

    Các trường hợp biên được tham số hóa:
    - `latitude=91`: vượt giới hạn [-90, 90].
    - `longitude=-181`: vượt giới hạn [-180, 180].
    - `address` hoặc `message` dài 501 ký tự: vượt giới hạn tối đa 500 ký tự.
    """
    # Xác nhận Pydantic ném ValidationError cho từng payload không hợp lệ
    with pytest.raises(ValidationError):
        EmergencySOSRequest.model_validate(payload)


# Kiểm tra kích hoạt SOS gửi thông báo FCM tới các thành viên trong nhà và trả về số gọi khẩn cấp 115.
def test_trigger_emergency_sos_notifies_household_and_returns_dial_target(monkeypatch):
    """
    Kiểm thử luồng đầy đủ khi kích hoạt SOS có người nhận trong hộ gia đình.

    Kiểm chứng:
    - Truy vấn danh sách thiết bị/người nhận của hộ gia đình theo `user.id`.
    - Gửi thông báo đẩy FCM qua `asyncio.to_thread` với tiêu đề, nội dung chứa địa chỉ và data `EMERGENCY_SOS`.
    - Phản hồi trả về đúng `dial_number="115"`, `dial_uri="tel:115"` và bộ đếm `notification_sent=1`.
    """
    # Tạo người gọi SOS và DB giả (không truy vấn DB thật vì đã mock helper lấy người nhận)
    fake_user = SimpleNamespace(
        id="caller-id",
        full_name="Test Caller",
    )
    fake_db = object()
    recipient = SimpleNamespace(fcm_token="family-device-token")
    mock_get_recipients = AsyncMock(return_value=[recipient])
    # Thay thế hàm truy vấn người nhận trong nhà bằng AsyncMock trả về 1 thiết bị có FCM token
    monkeypatch.setattr(
        emergency,
        "_get_household_recipients",
        mock_get_recipients,
    )
    send_notifications = AsyncMock(
        return_value={"success_count": 1, "failure_count": 0}
    )

    # Hàm giả lập thay thế asyncio.to_thread để chạy trực tiếp send_notifications đồng bộ trong kiểm thử kích hoạt cảnh báo SOS.
    async def send_in_thread(*args, **kwargs):
        """Chạy trực tiếp hàm gửi thông báo mock thay cho luồng nền `asyncio.to_thread`."""
        return await send_notifications(*args, **kwargs)

    # Gắn mock cho asyncio.to_thread và chuẩn bị payload vị trí + lời nhắn SOS
    monkeypatch.setattr(emergency.asyncio, "to_thread", send_in_thread)
    payload = EmergencySOSRequest(
        address="Địa chỉ khẩn cấp",
        latitude=10,
        longitude=106,
        message="Cần hỗ trợ khẩn cấp",
    )

    # Gọi trực tiếp hàm endpoint bất đồng bộ thông qua asyncio.run
    response = asyncio.run(
        emergency.trigger_emergency_sos(
            payload,
            current_user=cast(User, fake_user),
            db=cast(AsyncSession, fake_db),
        )
    )

    # Kiểm tra thông tin quay số khẩn cấp 115 và thống kê gửi thông báo
    assert response.dial_number == "115"
    assert response.dial_uri == "tel:115"
    assert response.notification_sent == 1
    assert response.notification_failed == 0
    # Xác nhận đã tra cứu đúng người nhận của user kích hoạt SOS
    mock_get_recipients.assert_awaited_once_with(
        fake_db, fake_user.id
    )
    send_notifications.assert_awaited_once()
    # Kiểm tra nội dung văn bản thông báo và dictionary data đính kèm cho ứng dụng di động
    notification_args = send_notifications.await_args.args
    assert notification_args[3] == "Test Caller: Cần hỗ trợ khẩn cấp. Vị trí: Địa chỉ khẩn cấp"
    assert notification_args[4] == {
        "type": "EMERGENCY_SOS",
        "user_id": "caller-id",
        "address": "Địa chỉ khẩn cấp",
        "latitude": "10.0",
        "longitude": "106.0",
    }


# Kiểm tra vẫn trả về thông tin gọi 115 ngay cả khi không có thành viên nào nhận thông báo.
def test_trigger_emergency_sos_still_returns_dial_target_without_recipients(monkeypatch):
    """
    Kiểm thử khả năng dự phòng: không có thiết bị người thân nào đăng ký FCM vẫn trả về `tel:115`.

    Đảm bảo người cao tuổi luôn gọi được cấp cứu 115 ngay cả khi không gửi được thông báo đẩy.
    """
    fake_user = SimpleNamespace(
        id="caller-id",
        full_name="Test Caller",
    )
    # Giả lập hộ gia đình chưa có thành viên/token FCM nào
    monkeypatch.setattr(
        emergency,
        "_get_household_recipients",
        AsyncMock(return_value=[]),
    )

    # Gọi endpoint với EmergencySOSRequest mặc định (không bắt buộc tọa độ/địa chỉ)
    response = asyncio.run(
        emergency.trigger_emergency_sos(
            EmergencySOSRequest(),
            current_user=cast(User, fake_user),
            db=cast(AsyncSession, object()),
        )
    )

    # Khẳng định vẫn trả về tel:115 và số lượng gửi/lỗi đều bằng 0
    assert response.dial_uri == "tel:115"
    assert response.notification_sent == 0
    assert response.notification_failed == 0
