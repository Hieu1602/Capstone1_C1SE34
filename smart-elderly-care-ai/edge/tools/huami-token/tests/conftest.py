"""Cấu hình fixture và tùy chọn dòng lệnh pytest cho kiểm thử tích hợp huami-token."""

import pytest


# Đăng ký tùy chọn dòng lệnh --email và --password cho pytest khi chạy test tích hợp
def pytest_addoption(parser: pytest.Parser) -> None:
    # Khai báo tham số --email và --password truyền từ CLI khi chạy test tích hợp
    parser.addoption("--email", action="store", help="Zepp account email for integration tests")
    parser.addoption(
        "--password", action="store", help="Zepp account password for integration tests"
    )


# Fixture lấy tham số --email từ pytest hoặc bỏ qua test nếu thiếu giá trị
@pytest.fixture
def zepp_email(request: pytest.FixtureRequest) -> str:
    # Bỏ qua test nếu không truyền --email
    val = request.config.getoption("--email")
    if not val:
        pytest.skip("--email not provided")
    return val


# Fixture lấy tham số --password từ pytest hoặc bỏ qua test nếu thiếu giá trị
@pytest.fixture
def zepp_password(request: pytest.FixtureRequest) -> str:
    # Bỏ qua test nếu không truyền --password
    val = request.config.getoption("--password")
    if not val:
        pytest.skip("--password not provided")
    return val
