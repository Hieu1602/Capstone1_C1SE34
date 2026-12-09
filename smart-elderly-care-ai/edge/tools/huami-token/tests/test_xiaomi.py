"""TỔNG QUAN FILE: Bộ kiểm thử đơn vị cho mô-đun xác thực Xiaomi (`huami_token/xiaomi.py`).

Vai trò:
    Kiểm chứng hai hàm nội bộ `_parse_xiaomi_json` và `_generate_device_id`, toàn bộ luồng
    đăng nhập 3 bước của `XiaomiSession` cùng các tình huống lỗi và bảo vệ thuộc tính.

Ai gọi / Nơi sử dụng:
    - Chạy qua `pytest` trong kiểm thử đơn vị ngoại tuyến.
    - Kiểm thử trực tiếp `XiaomiSession`, `_parse_xiaomi_json` và `_generate_device_id` trong `huami_token/xiaomi.py`.

Luồng dữ liệu / Cách hoạt động:
    Sử dụng `@patch("huami_token.xiaomi.requests.get")` và `@patch("huami_token.xiaomi.requests.post")`
    để giả lập 3 bước giao tiếp với Xiaomi Account (`serviceLogin` -> `serviceLoginAuth2` ->
    `location` trả cookie `serviceToken`), qua đó kiểm tra cả ca thành công lẫn các lỗi HTTP,
    thiếu tham số, sai mật khẩu (mã `70016`) hoặc thiếu cookie `serviceToken`.
"""
from unittest.mock import MagicMock, patch

import pytest

from huami_token.errors import AuthenticationError
from huami_token.xiaomi import XiaomiSession, _generate_device_id, _parse_xiaomi_json


class TestParseXiaomiJson:
    """Nhóm kiểm thử hàm `_parse_xiaomi_json` bóc tiền tố chống XSSI `&&&START&&&` và phân tích JSON."""

    def test_strips_prefix(self) -> None:
        """Kiểm thử loại bỏ chính xác tiền tố `&&&START&&&` trước khi `json.loads`."""
        text = '&&&START&&&{"code":0,"ssecurity":"abc"}'
        result = _parse_xiaomi_json(text)
        assert result == {"code": 0, "ssecurity": "abc"}

    def test_no_prefix(self) -> None:
        """Kiểm thử chuỗi JSON chuẩn không có tiền tố vẫn được phân tích bình thường."""
        text = '{"code":0,"result":"ok"}'
        result = _parse_xiaomi_json(text)
        assert result == {"code": 0, "result": "ok"}

    def test_invalid_json(self) -> None:
        """Kiểm thử ném ngoại lệ khi phần nội dung sau tiền tố không phải JSON hợp lệ."""
        with pytest.raises(Exception):
            _parse_xiaomi_json("&&&START&&&not json")


class TestGenerateDeviceId:
    """Nhóm kiểm thử hàm `_generate_device_id` sinh mã thiết bị định dạng `an_<md5_hex>`."""

    def test_format(self) -> None:
        """Kiểm thử `device_id` luôn bắt đầu bằng `'an_'` theo sau là đúng 32 ký tự hex MD5."""
        device_id = _generate_device_id("test@example.com")
        assert device_id.startswith("an_")
        assert len(device_id) == 3 + 32  # "an_" + 32 hex chars

    def test_deterministic(self) -> None:
        """Kiểm thử cùng một chuỗi `seed` luôn sinh ra đúng một `device_id` giống nhau."""
        assert _generate_device_id("user@x.com") == _generate_device_id("user@x.com")

    def test_different_seeds(self) -> None:
        """Kiểm thử hai chuỗi `seed` khác nhau tạo ra hai `device_id` khác nhau."""
        assert _generate_device_id("a@b.com") != _generate_device_id("c@d.com")


def _make_service_login_response(
    sign: str = "test_sign", qs: str = "test_qs", callback: str = "https://cb.example.com"
) -> MagicMock:
    """Tạo mock response `200` cho bước 1 (`serviceLogin`) chứa `_sign`, `qs` và `callback`."""
    resp = MagicMock()
    resp.status_code = 200
    resp.text = (
        f'{{"_sign":"{sign}","qs":"{qs}","callback":"{callback}","sid":"miothealth"}}'
    )
    return resp


def _make_service_login_response_with_prefix() -> MagicMock:
    """Tạo mock response cho bước `serviceLogin` có gắn tiền tố `&&&START&&&` của Xiaomi."""
    resp = MagicMock()
    resp.status_code = 200
    resp.text = '&&&START&&&{"_sign":"s","qs":"q","callback":"https://cb.example.com"}'
    return resp


def _make_auth_response(
    ssecurity: str = "YrTdzxpoL2f5MVGlER9E8w==",
    nonce: int = 123456,
    location: str = "https://account.xiaomi.com/sts?ticket=ST-abc",
    user_id: int = 9876543,
    c_user_id: str = "encryptedUserId",
) -> MagicMock:
    """Tạo mock response `200` cho bước 2 (`serviceLoginAuth2`) khi xác thực thành công."""
    resp = MagicMock()
    resp.status_code = 200
    resp.text = (
        f'{{"code":0,"ssecurity":"{ssecurity}","nonce":{nonce},'
        f'"location":"{location}","userId":{user_id},'
        f'"cUserId":"{c_user_id}","passToken":"pt_abc"}}'
    )
    return resp


def _make_auth_failure_response() -> MagicMock:
    """Tạo mock response xác thực thất bại với mã lỗi `70016` (sai tài khoản/mật khẩu) từ Xiaomi."""
    resp = MagicMock()
    resp.status_code = 200
    resp.text = '&&&START&&&{"code":70016,"description":"Invalid credentials"}'
    return resp


def _make_service_token_response(service_token: str = "svc_token_xyz") -> MagicMock:
    """Tạo mock response `200` cho bước 3 (`location`) chứa cookie `serviceToken`."""
    resp = MagicMock()
    resp.status_code = 200
    resp.cookies = {"serviceToken": service_token}
    return resp


class TestXiaomiSessionLogin:
    """Nhóm kiểm thử quy trình đăng nhập 3 bước của `XiaomiSession` và các trường hợp ngoại lệ."""

    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_login_success(self, mock_post: MagicMock, mock_get: MagicMock) -> None:
        """Kiểm thử đăng nhập 3 bước thành công lưu đủ `ssecurity`, `service_token`, `user_id` và `c_user_id`."""
        # Bước 1: GET serviceLogin, Bước 3: GET location để lấy cookie serviceToken
        mock_get.side_effect = [
            _make_service_login_response(),
            _make_service_token_response(),
        ]
        # Bước 2: POST serviceLoginAuth2 gửi hash mật khẩu
        mock_post.return_value = _make_auth_response()

        session = XiaomiSession(username="test@test.com", password="pass123")
        session.login()

        assert session.ssecurity == "YrTdzxpoL2f5MVGlER9E8w=="
        assert session.service_token == "svc_token_xyz"
        assert session.user_id == "9876543"
        assert session.c_user_id == "encryptedUserId"

    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_login_with_prefix_response(
        self, mock_post: MagicMock, mock_get: MagicMock
    ) -> None:
        """Kiểm thử `login()` xử lý bình thường khi phản hồi `serviceLogin` có tiền tố `&&&START&&&`."""
        mock_get.side_effect = [
            _make_service_login_response_with_prefix(),
            _make_service_token_response(),
        ]
        mock_post.return_value = _make_auth_response()

        session = XiaomiSession(username="test@test.com", password="pass123")
        session.login()

        assert session.ssecurity == "YrTdzxpoL2f5MVGlER9E8w=="

    @patch("huami_token.xiaomi.requests.get")
    def test_login_page_http_error(self, mock_get: MagicMock) -> None:
        """Kiểm thử `login()` ném `AuthenticationError` khi bước 1 `serviceLogin` trả HTTP `500`."""
        resp = MagicMock()
        resp.status_code = 500
        mock_get.return_value = resp

        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="serviceLogin request failed"):
            session.login()

    @patch("huami_token.xiaomi.requests.get")
    def test_login_page_missing_params(self, mock_get: MagicMock) -> None:
        """Kiểm thử `login()` ném `AuthenticationError` khi `serviceLogin` thiếu `_sign`, `qs` hoặc `callback`."""
        resp = MagicMock()
        resp.status_code = 200
        resp.text = '{"sid":"miothealth"}'
        mock_get.return_value = resp

        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="Missing _sign/qs/callback"):
            session.login()

    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_auth_invalid_credentials(
        self, mock_post: MagicMock, mock_get: MagicMock
    ) -> None:
        """Kiểm thử `login()` ném `AuthenticationError` khi API trả về mã lỗi xác thực `code != 0`."""
        mock_get.return_value = _make_service_login_response()
        mock_post.return_value = _make_auth_failure_response()

        session = XiaomiSession(username="test@test.com", password="wrong")
        with pytest.raises(AuthenticationError, match="Authentication failed"):
            session.login()

    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_no_service_token_in_cookies(
        self, mock_post: MagicMock, mock_get: MagicMock
    ) -> None:
        """Kiểm thử `login()` ném `AuthenticationError` khi cả 2 lần gọi bước 3 đều thiếu cookie `serviceToken`."""
        mock_get.side_effect = [
            _make_service_login_response(),
            # Bước 3 lần gọi đầu (allow_redirects=False) chưa có cookie serviceToken
            MagicMock(status_code=302, cookies={}),
            # Bước 3 lần gọi tiếp theo (cho phép redirect) vẫn không có cookie serviceToken
            MagicMock(status_code=200, cookies={}),
        ]
        mock_post.return_value = _make_auth_response()

        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="serviceToken not found"):
            session.login()


class TestXiaomiSessionProperties:
    """Nhóm kiểm thử cơ chế bảo vệ các thuộc tính token của `XiaomiSession` trước khi đăng nhập."""

    def test_ssecurity_before_login(self) -> None:
        """Kiểm thử truy cập `session.ssecurity` trước khi đăng nhập ném `AuthenticationError`."""
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="ssecurity"):
            _ = session.ssecurity

    def test_service_token_before_login(self) -> None:
        """Kiểm thử truy cập `session.service_token` trước khi đăng nhập ném `AuthenticationError`."""
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="service_token"):
            _ = session.service_token

    def test_user_id_before_login(self) -> None:
        """Kiểm thử truy cập `session.user_id` trước khi đăng nhập ném `AuthenticationError`."""
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="user_id"):
            _ = session.user_id

    def test_c_user_id_before_login(self) -> None:
        """Kiểm thử truy cập `session.c_user_id` trước khi đăng nhập ném `AuthenticationError`."""
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="c_user_id"):
            _ = session.c_user_id
