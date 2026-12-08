# Kiểm thử đơn vị XiaomiSession cho việc sinh mã thiết bị, phân tích JSON tiền tố và xác thực.
from unittest.mock import MagicMock, patch

import pytest

from huami_token.errors import AuthenticationError
from huami_token.xiaomi import XiaomiSession, _generate_device_id, _parse_xiaomi_json


# Nhóm test kiểm tra hàm _parse_xiaomi_json xử lý tiền tố và JSON không hợp lệ.
class TestParseXiaomiJson:
    # Kiểm tra _parse_xiaomi_json loại bỏ tiền tố &&&START&&& và phân tích đúng chuỗi JSON.
    def test_strips_prefix(self) -> None:
        text = '&&&START&&&{"code":0,"ssecurity":"abc"}'
        result = _parse_xiaomi_json(text)
        assert result == {"code": 0, "ssecurity": "abc"}

    # Kiểm tra _parse_xiaomi_json phân tích chính xác chuỗi JSON khi không có tiền tố.
    def test_no_prefix(self) -> None:
        text = '{"code":0,"result":"ok"}'
        result = _parse_xiaomi_json(text)
        assert result == {"code": 0, "result": "ok"}

    # Kiểm tra _parse_xiaomi_json ném ngoại lệ khi chuỗi đầu vào không phải JSON hợp lệ.
    def test_invalid_json(self) -> None:
        with pytest.raises(Exception):
            _parse_xiaomi_json("&&&START&&&not json")


# Nhóm test kiểm tra hàm _generate_device_id về định dạng và tính nhất quán.
class TestGenerateDeviceId:
    # Kiểm tra ID thiết bị sinh ra bắt đầu bằng an_ và có 32 ký tự hex.
    def test_format(self) -> None:
        device_id = _generate_device_id("test@example.com")
        assert device_id.startswith("an_")
        assert len(device_id) == 3 + 32  # "an_" + 32 hex chars

    # Kiểm tra _generate_device_id trả về kết quả giống nhau khi dùng cùng một seed.
    def test_deterministic(self) -> None:
        assert _generate_device_id("user@x.com") == _generate_device_id("user@x.com")

    # Kiểm tra _generate_device_id tạo ra hai ID khác nhau với hai seed khác nhau.
    def test_different_seeds(self) -> None:
        assert _generate_device_id("a@b.com") != _generate_device_id("c@d.com")


# Tạo mock response 200 cho bước serviceLogin chứa _sign, qs và callback.
def _make_service_login_response(
    sign: str = "test_sign", qs: str = "test_qs", callback: str = "https://cb.example.com"
) -> MagicMock:
    resp = MagicMock()
    resp.status_code = 200
    resp.text = (
        f'{{"_sign":"{sign}","qs":"{qs}","callback":"{callback}","sid":"miothealth"}}'
    )
    return resp


# Tạo mock response cho serviceLogin có kèm tiền tố &&&START&&& trước chuỗi JSON.
def _make_service_login_response_with_prefix() -> MagicMock:
    resp = MagicMock()
    resp.status_code = 200
    resp.text = '&&&START&&&{"_sign":"s","qs":"q","callback":"https://cb.example.com"}'
    return resp


# Tạo mock response xác thực Xiaomi chứa ssecurity, nonce, location, user_id và c_user_id.
def _make_auth_response(
    ssecurity: str = "YrTdzxpoL2f5MVGlER9E8w==",
    nonce: int = 123456,
    location: str = "https://account.xiaomi.com/sts?ticket=ST-abc",
    user_id: int = 9876543,
    c_user_id: str = "encryptedUserId",
) -> MagicMock:
    resp = MagicMock()
    resp.status_code = 200
    resp.text = (
        f'{{"code":0,"ssecurity":"{ssecurity}","nonce":{nonce},'
        f'"location":"{location}","userId":{user_id},'
        f'"cUserId":"{c_user_id}","passToken":"pt_abc"}}'
    )
    return resp


# Tạo mock response xác thực thất bại với mã lỗi 70016 từ máy chủ Xiaomi.
def _make_auth_failure_response() -> MagicMock:
    resp = MagicMock()
    resp.status_code = 200
    resp.text = '&&&START&&&{"code":70016,"description":"Invalid credentials"}'
    return resp


# Tạo mock response HTTP 200 chứa cookie serviceToken sau bước xác thực.
def _make_service_token_response(service_token: str = "svc_token_xyz") -> MagicMock:
    resp = MagicMock()
    resp.status_code = 200
    resp.cookies = {"serviceToken": service_token}
    return resp


# Nhóm test kiểm tra toàn bộ quy trình đăng nhập của XiaomiSession và các lỗi.
class TestXiaomiSessionLogin:
    # Kiểm tra luồng đăng nhập XiaomiSession thành công qua các bước gọi HTTP mock.
    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_login_success(self, mock_post: MagicMock, mock_get: MagicMock) -> None:
        # Step 1: GET serviceLogin, Step 3: GET location
        mock_get.side_effect = [
            _make_service_login_response(),
            _make_service_token_response(),
        ]
        # Step 2: POST serviceLoginAuth2
        mock_post.return_value = _make_auth_response()

        session = XiaomiSession(username="test@test.com", password="pass123")
        session.login()

        assert session.ssecurity == "YrTdzxpoL2f5MVGlER9E8w=="
        assert session.service_token == "svc_token_xyz"
        assert session.user_id == "9876543"
        assert session.c_user_id == "encryptedUserId"

    # Kiểm tra đăng nhập XiaomiSession thành công khi response serviceLogin có tiền tố &&&START&&&.
    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_login_with_prefix_response(
        self, mock_post: MagicMock, mock_get: MagicMock
    ) -> None:
        mock_get.side_effect = [
            _make_service_login_response_with_prefix(),
            _make_service_token_response(),
        ]
        mock_post.return_value = _make_auth_response()

        session = XiaomiSession(username="test@test.com", password="pass123")
        session.login()

        assert session.ssecurity == "YrTdzxpoL2f5MVGlER9E8w=="

    # Kiểm tra XiaomiSession.login ném AuthenticationError khi bước serviceLogin trả về mã lỗi 500.
    @patch("huami_token.xiaomi.requests.get")
    def test_login_page_http_error(self, mock_get: MagicMock) -> None:
        resp = MagicMock()
        resp.status_code = 500
        mock_get.return_value = resp

        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="serviceLogin request failed"):
            session.login()

    # Kiểm tra XiaomiSession.login ném AuthenticationError khi response thiếu _sign, qs hoặc callback.
    @patch("huami_token.xiaomi.requests.get")
    def test_login_page_missing_params(self, mock_get: MagicMock) -> None:
        resp = MagicMock()
        resp.status_code = 200
        resp.text = '{"sid":"miothealth"}'
        mock_get.return_value = resp

        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="Missing _sign/qs/callback"):
            session.login()

    # Kiểm tra XiaomiSession.login ném AuthenticationError khi thông tin đăng nhập không hợp lệ.
    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_auth_invalid_credentials(
        self, mock_post: MagicMock, mock_get: MagicMock
    ) -> None:
        mock_get.return_value = _make_service_login_response()
        mock_post.return_value = _make_auth_failure_response()

        session = XiaomiSession(username="test@test.com", password="wrong")
        with pytest.raises(AuthenticationError, match="Authentication failed"):
            session.login()

    # Kiểm tra đăng nhập XiaomiSession khi các phản hồi chuyển hướng thiếu cookie serviceToken.
    @patch("huami_token.xiaomi.requests.get")
    @patch("huami_token.xiaomi.requests.post")
    def test_no_service_token_in_cookies(
        self, mock_post: MagicMock, mock_get: MagicMock
    ) -> None:
        mock_get.side_effect = [
            _make_service_login_response(),
            # Step 3 redirect response without serviceToken (allow_redirects=False)
            MagicMock(status_code=302, cookies={}),
            # Step 3 follow-up response also without serviceToken
            MagicMock(status_code=200, cookies={}),
        ]
        mock_post.return_value = _make_auth_response()

        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="serviceToken not found"):
            session.login()


# Nhóm test kiểm tra truy cập thuộc tính của XiaomiSession trước khi đăng nhập.
class TestXiaomiSessionProperties:
    # Kiểm tra truy cập thuộc tính ssecurity trước khi đăng nhập sẽ ném lỗi AuthenticationError.
    def test_ssecurity_before_login(self) -> None:
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="ssecurity"):
            _ = session.ssecurity

    # Kiểm tra truy cập thuộc tính service_token trước khi đăng nhập sẽ ném lỗi AuthenticationError.
    def test_service_token_before_login(self) -> None:
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="service_token"):
            _ = session.service_token

    # Kiểm tra truy cập thuộc tính user_id trước khi đăng nhập sẽ ném lỗi AuthenticationError.
    def test_user_id_before_login(self) -> None:
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="user_id"):
            _ = session.user_id

    # Kiểm tra truy cập thuộc tính c_user_id trước khi đăng nhập sẽ ném lỗi AuthenticationError.
    def test_c_user_id_before_login(self) -> None:
        session = XiaomiSession(username="test@test.com", password="pass")
        with pytest.raises(AuthenticationError, match="c_user_id"):
            _ = session.c_user_id
