"""
TỔNG QUAN FILE:
- Vai trò: Kiểm thử đơn vị cho chức năng nhận diện thiết bị đầu cuối từ chuỗi User-Agent/IP và xác thực schema đầu ra cho Thiết bị đầu cuối (`UserTerminalOut`) cùng Lịch sử đăng nhập (`UserLoginHistoryOut`).
- Đối tượng kiểm thử / Mock sử dụng: Kiểm thử trực tiếp hàm `parse_device_info` và hai schema Pydantic `UserTerminalOut`, `UserLoginHistoryOut`; không sử dụng kết nối CSDL hay mock phức tạp (chỉ truyền dữ liệu chuỗi và đối tượng mẫu trực tiếp).
- Các nhóm test case:
  1. Phân tích thông tin thiết bị từ User-Agent & IP cho Android, iPhone (iOS), Windows Chrome và trường hợp ưu tiên tên tùy chỉnh.
  2. Kiểm tra validation dữ liệu hợp lệ trên schema `UserTerminalOut` và `UserLoginHistoryOut`.
"""

import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.crud.crud_user_terminal import crud_user_terminal, parse_device_info
from app.models.user import User
from app.models.user_terminal import UserLoginHistory, UserTerminal
from app.schemas.user import UserLoginHistoryOut, UserTerminalOut


def test_parse_device_info_android():
    """Kiểm thử `parse_device_info` nhận diện đúng mẫu máy Samsung Android, hệ điều hành và vị trí theo IP nội bộ."""
    # Chuẩn bị chuỗi User-Agent của ứng dụng Android trên máy SM-A127F kèm IP mạng LAN.
    ua = "Mozilla/5.0 (Linux; Android 14; SM-A127F Build/UP1A.231005.007; wv) AppleWebKit/537.36"
    info = parse_device_info(ua, "192.168.1.15")
    # Khẳng định nhận diện đúng tên Samsung Galaxy SM-A127F, loại mobile, OS Android 14 và địa điểm Đà Nẵng.
    assert "Samsung Galaxy SM-A127F" in info["device_name"]
    assert info["device_type"] == "mobile"
    assert info["os"] == "Android 14"
    assert "Đà Nẵng" in info["location"]


def test_parse_device_info_iphone():
    """Kiểm thử `parse_device_info` nhận diện đúng thiết bị iPhone và hệ điều hành iOS."""
    # Chuẩn bị User-Agent chuẩn của iPhone chạy iOS 17.4 và một địa chỉ IP công cộng.
    ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15"
    info = parse_device_info(ua, "115.79.138.90")
    # Khẳng định kết quả trả về tên iPhone 15 Pro, loại mobile và OS là iOS.
    assert info["device_name"] == "iPhone 15 Pro"
    assert info["device_type"] == "mobile"
    assert info["os"] == "iOS"


def test_parse_device_info_windows_chrome():
    """Kiểm thử `parse_device_info` phân tích đúng máy tính Windows chạy trình duyệt Chrome."""
    # Chuẩn bị User-Agent trình duyệt Chrome trên Windows 64-bit cùng IP localhost.
    ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/129.0.0.0 Safari/537.36"
    info = parse_device_info(ua, "127.0.0.1")
    # Khẳng định phân loại là desktop và gắn đúng tên/hệ điều hành Windows 11.
    assert info["device_type"] == "desktop"
    assert "Windows 11" in info["device_name"]
    assert info["os"] == "Windows 11"


def test_parse_device_info_custom_name():
    """Kiểm thử `parse_device_info` ưu tiên giữ nguyên tên thiết bị tùy chỉnh khi được truyền vào."""
    # Truyền User-Agent=None nhưng chỉ định tham số custom_device_name.
    info = parse_device_info(None, "127.0.0.1", custom_device_name="My Tablet SM-T500")
    # Khẳng định tên thiết bị trả về dùng đúng chuỗi tùy chỉnh.
    assert info["device_name"] == "My Tablet SM-T500"


def test_user_terminal_schema_validation():
    """Kiểm thử khởi tạo và xác thực dữ liệu hợp lệ cho schema đầu ra `UserTerminalOut`."""
    # Tạo UUID và mốc thời gian UTC hiện tại cho bản ghi thiết bị đầu cuối mẫu.
    t_id = uuid.uuid4()
    now = datetime.now(timezone.utc)
    out = UserTerminalOut(
        id=t_id,
        device_name="Samsung Galaxy SM-A127F",
        device_type="mobile",
        os="Android 14",
        browser="SECA Mobile App",
        ip_address="192.168.1.100",
        location="Đà Nẵng, Việt Nam",
        last_active_at=now,
        is_current=True,
        is_active=True,
        created_at=now,
    )
    # Khẳng định các trường quan trọng trên schema giữ nguyên đúng giá trị sau validation.
    assert out.device_name == "Samsung Galaxy SM-A127F"
    assert out.is_current is True


def test_user_login_history_schema_validation():
    """Kiểm thử khởi tạo và xác thực dữ liệu hợp lệ cho schema đầu ra `UserLoginHistoryOut`."""
    # Tạo UUID và mốc thời gian UTC hiện tại cho bản ghi lịch sử đăng nhập mẫu.
    h_id = uuid.uuid4()
    now = datetime.now(timezone.utc)
    out = UserLoginHistoryOut(
        id=h_id,
        device_name="Samsung Galaxy SM-A127F",
        ip_address="192.168.1.100",
        location="Đà Nẵng, Việt Nam",
        login_time=now,
        login_method="Mật khẩu",
        status="success",
        user_agent="SECA Mobile App",
        is_current=True,
    )
    # Khẳng định trạng thái đăng nhập và phương thức đăng nhập khớp dữ liệu đầu vào.
    assert out.status == "success"
    assert out.login_method == "Mật khẩu"

