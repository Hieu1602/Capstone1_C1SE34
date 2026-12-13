"""TỔNG QUAN FILE: Kiểm thử tích hợp (Integration Test) với máy chủ API Zepp thật.

Vai trò:
    Xác minh toàn bộ quy trình kết nối mạng thực tế với máy chủ Zepp/Amazfit gồm đăng nhập,
    lấy danh sách thiết bị đeo đã ghép đôi và đăng xuất tài khoản.

Ai gọi / Nơi sử dụng:
    - Chạy thủ công qua `pytest -m integration --email=... --password=...` (được đánh dấu
      marker `@pytest.mark.integration` trong `pyproject.toml`, bỏ qua khi chạy test thường).
    - Nhận fixture `zepp_email` và `zepp_password` từ `tests/conftest.py`.

Luồng dữ liệu / Cách hoạt động:
    Khởi tạo `ZeppSession` với tài khoản thật -> gọi `session.login()` -> kiểm tra có
    `user_id` và `app_token` -> tạo `ZeppClient` -> gọi `get_devices()` đảm bảo có ít nhất
    1 thiết bị -> gọi `session.logout()` để dọn dẹp phiên.
"""

import pytest

from huami_token.zepp import ZeppClient, ZeppSession


@pytest.mark.integration
class TestIntegration:
    """Bộ kiểm thử tích hợp thực tế giao tiếp trực tiếp với máy chủ Zepp."""

    def test_login_get_devices_logout(self, zepp_email: str, zepp_password: str) -> None:
        """Kiểm thử end-to-end: đăng nhập Zepp -> lấy danh sách thiết bị -> đăng xuất phiên."""
        # Khởi tạo phiên đăng nhập Zepp bằng tài khoản kiểm thử thật truyền từ CLI
        session = ZeppSession(username=zepp_email, password=zepp_password)
        session.login()

        # Xác nhận đã nhận được user_id và app_token sau 2 bước đăng nhập
        assert session.user_id
        assert session.app_token

        # Truy vấn danh sách thiết bị liên kết và đăng xuất phiên làm việc để thu hồi token
        client = ZeppClient(session)
        devices = client.get_devices()
        assert len(devices) > 0

        session.logout()
