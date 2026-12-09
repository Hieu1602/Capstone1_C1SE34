"""TỔNG QUAN FILE: Bộ kiểm thử đơn vị cho lớp `ZeppSession` (`huami_token/zepp.py`).

Vai trò:
    Kiểm tra logic đăng nhập 2 bước, xử lý các tình huống lỗi HTTP/thiếu token, đăng xuất
    và bảo vệ các `@property` khi phiên chưa đăng nhập của `ZeppSession`.

Ai gọi / Nơi sử dụng:
    - Chạy qua `pytest` trong kiểm thử đơn vị ngoại tuyến.
    - Kiểm thử trực tiếp `ZeppSession` và các ngoại lệ `AuthenticationError`, `LogoutError`.

Luồng dữ liệu / Cách hoạt động:
    Dùng `@patch("huami_token.zepp.requests.post")` để giả lập tuần tự các phản hồi HTTP
    (303 Redirect chứa `access`/`refresh`, 200 JSON chứa `token_info`, và 200 `{"result":"ok"}`),
    rồi kiểm tra giá trị các thuộc tính hoặc ngoại lệ ném ra qua `pytest.raises`.
"""
from unittest.mock import MagicMock, patch

import pytest

from huami_token.errors import AuthenticationError, LogoutError
from huami_token.zepp import ZeppSession


def _make_redirect_response(access: str = "acc123", refresh: str = "ref456") -> MagicMock:
    """Tạo mock phản hồi HTTP `303` kèm header `Location` chứa `access` và `refresh` token."""
    resp = MagicMock()
    resp.status_code = 303
    resp.headers = {
        "Location": f"https://example.com/callback?access={access}&refresh={refresh}"
    }
    return resp


def _make_login_response(
    login_token: str = "lt_abc",
    app_token: str = "at_xyz",
    user_id: str = "12345",
) -> MagicMock:
    """Tạo mock phản hồi HTTP `200` trả về `token_info` cho bước đăng nhập thứ hai của Zepp."""
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "token_info": {
            "login_token": login_token,
            "app_token": app_token,
            "user_id": user_id,
        }
    }
    return resp


class TestLogin:
    """Nhóm kiểm thử luồng đăng nhập `ZeppSession.login()` trong các ca thành công và thất bại."""

    @patch("huami_token.zepp.requests.post")
    def test_login_success(self, mock_post: MagicMock) -> None:
        """Kiểm thử đăng nhập 2 bước thành công gán đúng `app_token`, `user_id` và `login_token`."""
        # Thứ tự phản hồi mock: bước 1 (303 redirect) -> bước 2 (200 token_info)
        mock_post.side_effect = [_make_redirect_response(), _make_login_response()]

        session = ZeppSession(username="test@test.com", password="pass123")
        session.login()

        assert session.app_token == "at_xyz"
        assert session.user_id == "12345"
        assert session.login_token == "lt_abc"

    @patch("huami_token.zepp.requests.post")
    def test_login_bad_status(self, mock_post: MagicMock) -> None:
        """Kiểm thử `login()` ném `AuthenticationError` khi bước 1 trả về HTTP `401` thay vì `303`."""
        resp = MagicMock()
        resp.status_code = 401
        mock_post.return_value = resp

        session = ZeppSession(username="test@test.com", password="wrong")
        with pytest.raises(AuthenticationError, match="No redirect after token request"):
            session.login()

    @patch("huami_token.zepp.requests.post")
    def test_login_missing_tokens(self, mock_post: MagicMock) -> None:
        """Kiểm thử `login()` ném `AuthenticationError` khi URL `Location` thiếu `access`/`refresh`."""
        resp = MagicMock()
        resp.status_code = 303
        resp.headers = {"Location": "https://example.com/callback?other=value"}
        mock_post.return_value = resp

        session = ZeppSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="No refresh or access token"):
            session.login()


class TestLogout:
    """Nhóm kiểm thử quy trình đăng xuất `ZeppSession.logout()`."""

    @patch("huami_token.zepp.requests.post")
    def test_logout_success(self, mock_post: MagicMock) -> None:
        """Kiểm thử đăng xuất thành công khi máy chủ trả về HTTP `200` với `result == 'ok'`."""
        # Thiết lập sẵn phiên đã đăng nhập (2 bước login) rồi gọi logout ở request thứ 3
        mock_post.side_effect = [
            _make_redirect_response(),
            _make_login_response(),
            MagicMock(status_code=200, json=MagicMock(return_value={"result": "ok"})),
        ]

        session = ZeppSession(username="test@test.com", password="pass")
        session.login()
        session.logout()  # should not raise

    @patch("huami_token.zepp.requests.post")
    def test_logout_failure(self, mock_post: MagicMock) -> None:
        """Kiểm thử `logout()` ném `LogoutError` khi API trả về `result != 'ok'`."""
        mock_post.side_effect = [
            _make_redirect_response(),
            _make_login_response(),
            MagicMock(status_code=200, json=MagicMock(return_value={"result": "error"})),
        ]

        session = ZeppSession(username="test@test.com", password="pass")
        session.login()
        with pytest.raises(LogoutError):
            session.logout()


class TestProperties:
    """Nhóm kiểm thử cơ chế chặn truy cập sớm các token thuộc tính của `ZeppSession` trước khi đăng nhập."""

    def test_app_token_before_login(self) -> None:
        """Kiểm thử truy cập `session.app_token` trước khi đăng nhập ném `AuthenticationError`."""
        session = ZeppSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="app_token"):
            _ = session.app_token

    def test_user_id_before_login(self) -> None:
        """Kiểm thử truy cập `session.user_id` trước khi đăng nhập ném `AuthenticationError`."""
        session = ZeppSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="user_id"):
            _ = session.user_id

    def test_login_token_before_login(self) -> None:
        """Kiểm thử truy cập `session.login_token` trước khi đăng nhập ném `AuthenticationError`."""
        session = ZeppSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="login_token"):
            _ = session.login_token
