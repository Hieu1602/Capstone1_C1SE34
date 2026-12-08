"""Kiểm thử tích hợp luồng đăng nhập, lấy danh sách thiết bị và đăng xuất Zepp."""

import pytest

from huami_token.zepp import ZeppClient, ZeppSession


# Lớp kiểm thử tích hợp xác minh luồng hoạt động thực tế với API Zepp
@pytest.mark.integration
class TestIntegration:
    # Kiểm thử tích hợp quy trình đăng nhập Zepp, lấy danh sách thiết bị và đăng xuất
    def test_login_get_devices_logout(self, zepp_email: str, zepp_password: str) -> None:
        # Khởi tạo phiên đăng nhập Zepp bằng tài khoản kiểm thử
        session = ZeppSession(username=zepp_email, password=zepp_password)
        session.login()

        assert session.user_id
        assert session.app_token

        # Truy vấn danh sách thiết bị liên kết và đăng xuất phiên làm việc
        client = ZeppClient(session)
        devices = client.get_devices()
        assert len(devices) > 0

        session.logout()
