"""TỔNG QUAN FILE: Cấu hình plugin, tùy chọn dòng lệnh và fixture dùng chung cho pytest.

Vai trò:
    Đăng ký các tùy chọn dòng lệnh `--email` và `--password` cho `pytest` và cung cấp hai
    fixture tương ứng để truyền thông tin tài khoản Zepp thật khi chạy kiểm thử tích hợp.

Ai gọi / Nơi sử dụng:
    - Được `pytest` tự động nạp trước khi thu thập và chạy các test trong thư mục `tests/`.
    - `tests/test_integration.py` (`TestIntegration.test_login_get_devices_logout`) nhận
      hai fixture `zepp_email` và `zepp_password` làm tham số đầu vào.

Luồng dữ liệu / Cách hoạt động:
    1. `pytest_addoption` thêm cờ `--email` và `--password` vào bộ phân tích CLI của `pytest`.
    2. Khi test yêu cầu fixture `zepp_email` hoặc `zepp_password`, fixture đọc giá trị từ
       `request.config.getoption(...)`.
    3. Nếu người dùng không truyền cờ tương ứng, fixture gọi `pytest.skip(...)` để bỏ qua
       test tích hợp an toàn mà không làm fail bộ unit test offline.
"""

import pytest


def pytest_addoption(parser: pytest.Parser) -> None:
    """Đăng ký tùy chọn dòng lệnh `--email` và `--password` cho bộ kiểm thử tích hợp Zepp."""
    # Khai báo tham số truyền từ dòng lệnh: pytest -m integration --email=... --password=...
    parser.addoption("--email", action="store", help="Zepp account email for integration tests")
    parser.addoption(
        "--password", action="store", help="Zepp account password for integration tests"
    )


@pytest.fixture
def zepp_email(request: pytest.FixtureRequest) -> str:
    """Fixture cung cấp email tài khoản Zepp từ `--email`, tự động bỏ qua test nếu thiếu."""
    # Đọc cờ --email; gọi pytest.skip để không làm hỏng phiên chạy unit test ngoại tuyến
    val = request.config.getoption("--email")
    if not val:
        pytest.skip("--email not provided")
    return val


@pytest.fixture
def zepp_password(request: pytest.FixtureRequest) -> str:
    """Fixture cung cấp mật khẩu tài khoản Zepp từ `--password`, tự động bỏ qua test nếu thiếu."""
    # Đọc cờ --password; bỏ qua test tích hợp nếu không được cung cấp
    val = request.config.getoption("--password")
    if not val:
        pytest.skip("--password not provided")
    return val
