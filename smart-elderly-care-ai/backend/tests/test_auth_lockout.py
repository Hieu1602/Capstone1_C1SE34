"""
TỔNG QUAN FILE: test_auth_lockout.py

- Vai trò:
  Kiểm thử cơ chế bảo mật chống dò mật khẩu và mã OTP (Brute-force Protection):
  tự động khóa tài khoản hoặc chặn gửi/xác thực OTP trong 10 phút sau 5 lần nhập sai liên tiếp,
  tự động mở khóa khi hết hạn, reset bộ đếm khi thành công sớm, và ngăn vượt 2FA bằng trạng thái OTP cũ.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Module mục tiêu: `app.api.rest.endpoints.auth.auth` (`login`, `verify_otp_endpoint`),
    `app.services.notification.otp_service` (`send_otp`, `verify_otp`, `OTPLockoutError`),
    `app.core.config.settings` (`AUTO_LOCK_MINUTES`, `AUTO_LOCK_MAX_FAILED_ATTEMPTS`).
  + Mock sử dụng: `_FakeRow` / `_make_fake_user` giả lập kết quả JOIN user-house từ SQLAlchemy,
    `MagicMock`/`AsyncMock` giả lập `AsyncSession` và các tác vụ nền (`_record_failed_login_background`,
    `_record_login_background`), và patch `_get_redis_client=None` để kiểm thử bộ nhớ cục bộ của `otp_service`.

- Các nhóm test case chính:
  1. `test_login_locks_for_10_minutes_after_5_wrong_passwords_and_auto_unlocks`:
     Sai mật khẩu 4 lần trả 401; lần thứ 5 khóa `locked_auto` 10 phút (403); trong lúc khóa nhập đúng vẫn 403;
     hết hạn khóa tự mở khóa và cấp `access_token`.
  2. `test_login_resets_failed_attempts_on_success_before_5`:
     Sai 3 lần rồi đăng nhập đúng -> bộ đếm `failed_login_attempts` được reset về 0.
  3. `test_otp_locks_for_10_minutes_after_5_wrong_attempts_and_blocks_resend`:
     Sai OTP 4 lần trả 400; lần thứ 5 khóa 429 trong 10 phút, chặn cả `send_otp` (`OTPLockoutError`) lẫn
     nhập lại đúng mã cũ; hết hạn khóa thì gửi/xác thực OTP lại bình thường.
  4. `test_2fa_login_does_not_bypass_otp_using_prior_verified_state`:
     Khi đăng nhập 2FA (`allow_recent_verified=False`), không được dùng trạng thái đã xác thực OTP trước đó để lách qua.
"""

# Bộ kiểm thử cơ chế khóa tài khoản và OTP 10 phút khi sai 5 lần, tự mở khóa và bảo vệ luồng 2FA.
import asyncio
import time
import types
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import BackgroundTasks, HTTPException

from app.api.rest.endpoints.auth import auth as auth_ep
from app.core.config import settings
from app.core.security import hash_password
from app.services.notification import otp_service


# Xóa toàn bộ trạng thái OTP, xác thực và đếm lỗi lưu cục bộ
def _clear_local_otp_state():
    """Xóa sạch các từ điển lưu OTP, trạng thái đã xác thực, rate-limit và số lần sai trong bộ nhớ."""
    otp_service._LOCAL_OTP_STORE.clear()
    otp_service._LOCAL_VERIFIED_STORE.clear()
    otp_service._LOCAL_RATE_LIMIT_STORE.clear()
    otp_service._LOCAL_FAILED_ATTEMPTS.clear()


# Tạo đối tượng Request giả lập với địa chỉ IP cục bộ cho kiểm thử
def _make_fake_request():
    """Tạo đối tượng `Request` FastAPI giả lập mang IP localhost `127.0.0.1`."""
    req = MagicMock()
    req.client = types.SimpleNamespace(host="127.0.0.1")
    req.headers = {}
    return req


# Tạo đối tượng biểu mẫu đăng nhập giả lập chứa username và password
def _make_fake_form(username: str, password: str):
    """Tạo biểu mẫu `OAuth2PasswordRequestForm` giả lập chứa `username` và `password`."""
    return types.SimpleNamespace(username=username, password=password)


# Tạo đối tượng người dùng giả lập với mật khẩu băm và cấu hình 2FA
def _make_fake_user(password: str = "Care@1234", two_factor_enabled: bool = False):
    """Tạo thực thể `User` giả lập với mật khẩu đã băm bằng `hash_password` và đầy đủ thuộc tính mặc định."""
    return types.SimpleNamespace(
        id=uuid.uuid4(),
        full_name="Nguyễn Văn Test",
        phone="+84912345678",
        hashed_password=hash_password(password),
        role="member",
        is_active=True,
        status="active",
        lock_reason=None,
        locked_at=None,
        lock_until=None,
        failed_login_attempts=0,
        token_version=1,
        two_factor_enabled=two_factor_enabled,
        avatar_url=None,
        cchn_number=None,
        specialty=None,
        workplace=None,
        preferred_language="vi",
        font_size_mode="system",
        custom_font_scale=2,
        vibration_enabled=True,
        notifications_enabled=True,
        alert_sound_enabled=True,
        critical_alert_enabled=True,
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
        last_login_at=None,
    )


# Tạo bản ghi giả lập kết hợp user và thông tin nhà dạng SimpleNamespace
def _make_row(user):
    """Tạo bản ghi giả lập dạng `SimpleNamespace` đại diện cho 1 dòng JOIN user-house."""
    return types.SimpleNamespace(
        __getitem__=lambda self, idx: user if idx == 0 else None,
        house_id=None,
        house_name=None,
        house_owner_id=None,
        m_role=None,
        m_health=None,
        m_cam=None,
        m_sos=None,
        m_dev=None,
        m_rec=None,
        dev_count=0,
        cam_id=None,
        cam_name=None,
    )


# Lớp mô phỏng hàng dữ liệu truy vấn kết hợp người dùng và hộ gia đình
class _FakeRow:
    """Mô phỏng 1 dòng kết quả truy vấn SQLAlchemy chứa `User` tại index `0` và thông tin hộ gia đình."""

    # Khởi tạo hàng dữ liệu giả lập chứa thông tin user và quyền hộ gia đình
    def __init__(self, user):
        """Gán đối tượng `user` và khởi tạo mặc định các cột thông tin nhà/thiết bị là `None` hoặc `0`."""
        self.user = user
        self.house_id = None
        self.house_name = None
        self.house_owner_id = None
        self.m_role = None
        self.m_health = None
        self.m_cam = None
        self.m_sos = None
        self.m_dev = None
        self.m_rec = None
        self.dev_count = 0
        self.cam_id = None
        self.cam_name = None

    # Truy xuất đối tượng user tại vị trí 0 hoặc báo lỗi vượt chỉ số
    def __getitem__(self, idx: int):
        """Cho phép giải nén `row[0]` để lấy `self.user` giống SQLAlchemy `Row`."""
        # Kiểm tra chỉ số idx bằng 0 để trả về đối tượng user giả lập hoặc ném IndexError mô phỏng hàng truy vấn SQLAlchemy.
        if idx == 0:
            return self.user
        raise IndexError(idx)


# Kiểm thử đăng nhập sai 5 lần bị khóa 10 phút và tự mở khóa
def test_login_locks_for_10_minutes_after_5_wrong_passwords_and_auto_unlocks():
    """
    Kiểm thử quy trình khóa tự động 10 phút khi đăng nhập sai mật khẩu 5 lần và tự mở khóa khi hết hạn.

    Kịch bản kiểm chứng:
    - Lần 1..4 nhập sai: trả HTTP 401 và tăng `failed_login_attempts`.
    - Lần 5 nhập sai: chuyển `status="locked_auto"`, `is_active=False`, đặt `lock_until` ~ 10 phút, trả HTTP 403.
    - Trong thời gian khóa: nhập ĐÚNG mật khẩu vẫn bị chặn 403.
    - Khi `lock_until` trôi qua quá khứ: tự mở khóa, reset bộ đếm lỗi về 0 và trả `access_token`.
    """
    # Kịch bản bất đồng bộ kiểm tra sai mật khẩu 4 lần trả 401, lần 5 khóa 403 trong 10 phút rồi tự mở.
    async def _run():
        """Thực thi chuỗi gọi `auth_ep.login` bất đồng bộ để kiểm tra vòng đời khóa và tự mở khóa."""
        user = _make_fake_user("Care@1234")
        row = _FakeRow(user)
        db = MagicMock()
        db.add = MagicMock()
        db.commit = AsyncMock()

        with (
            patch.object(auth_ep, "_fetch_user_and_house_row", AsyncMock(return_value=row)),
            patch.object(auth_ep, "_record_failed_login_background", AsyncMock()),
            patch.object(auth_ep, "_record_login_background", AsyncMock()),
        ):
            # 4 lần nhập sai đầu tiên -> HTTP 401 kèm số lần còn lại (4 -> 1)
            for attempt in range(1, 5):
                with pytest.raises(HTTPException) as exc_info:
                    await auth_ep.login(
                        request=_make_fake_request(),
                        background_tasks=BackgroundTasks(),
                        form_data=_make_fake_form(user.phone, "WrongPass@1"),
                        db=db,
                    )
                assert exc_info.value.status_code == 401
                assert "không chính xác" in exc_info.value.detail
                assert user.failed_login_attempts == attempt
                assert user.status == "active"

            # Lần nhập sai thứ 5 -> khóa tự động 10 phút (HTTP 403)
            before_lock = datetime.now(timezone.utc)
            with pytest.raises(HTTPException) as exc_info:
                await auth_ep.login(
                    request=_make_fake_request(),
                    background_tasks=BackgroundTasks(),
                    form_data=_make_fake_form(user.phone, "WrongPass@1"),
                    db=db,
                )
            assert exc_info.value.status_code == 403
            assert "10 phút" in exc_info.value.detail
            assert user.status == "locked_auto"
            assert user.is_active is False
            assert user.lock_until is not None
            # Kiểm tra khoảng thời gian lock_until nằm trong khoảng 9.5 đến 10.5 phút tính từ lúc bị khóa
            delta_mins = (user.lock_until - before_lock).total_seconds() / 60
            assert 9.5 <= delta_mins <= 10.5

            # Trong thời gian khóa, nhập ĐÚNG mật khẩu vẫn bị chặn 403
            with pytest.raises(HTTPException) as exc_info:
                await auth_ep.login(
                    request=_make_fake_request(),
                    background_tasks=BackgroundTasks(),
                    form_data=_make_fake_form(user.phone, "Care@1234"),
                    db=db,
                )
            assert exc_info.value.status_code == 403
            assert "tạm khóa tự động" in exc_info.value.detail

            # Sau 10 phút hết hạn khóa -> tự mở khóa, reset counter và đăng nhập thành công
            user.lock_until = datetime.now(timezone.utc) - timedelta(seconds=1)
            token = await auth_ep.login(
                request=_make_fake_request(),
                background_tasks=BackgroundTasks(),
                form_data=_make_fake_form(user.phone, "Care@1234"),
                db=db,
            )
            assert token.access_token
            assert user.status == "active"
            assert user.is_active is True
            assert user.failed_login_attempts == 0

    assert settings.AUTO_LOCK_MINUTES == 10
    assert settings.AUTO_LOCK_MAX_FAILED_ATTEMPTS == 5
    asyncio.run(_run())


# Kiểm thử đăng nhập đúng trước 5 lần sai sẽ đặt lại bộ đếm lỗi
def test_login_resets_failed_attempts_on_success_before_5():
    """Kiểm thử sau 3 lần sai mật khẩu, nếu lần thứ 4 đăng nhập đúng thì `failed_login_attempts` về 0."""
    # Kịch bản bất đồng bộ kiểm tra đăng nhập thành công trước ngưỡng 5 lần sai sẽ đặt lại bộ đếm failed_login_attempts về 0.
    async def _run():
        """Chạy 3 lần sai mật khẩu rồi 1 lần đúng để xác nhận reset bộ đếm lỗi."""
        user = _make_fake_user("Care@1234")
        row = _FakeRow(user)
        db = MagicMock()
        db.add = MagicMock()
        db.commit = AsyncMock()

        with (
            patch.object(auth_ep, "_fetch_user_and_house_row", AsyncMock(return_value=row)),
            patch.object(auth_ep, "_record_failed_login_background", AsyncMock()),
            patch.object(auth_ep, "_record_login_background", AsyncMock()),
        ):
            for _ in range(3):
                with pytest.raises(HTTPException) as exc_info:
                    await auth_ep.login(
                        request=_make_fake_request(),
                        background_tasks=BackgroundTasks(),
                        form_data=_make_fake_form(user.phone, "WrongPass@1"),
                        db=db,
                    )
                assert exc_info.value.status_code == 401
            assert user.failed_login_attempts == 3

            # Đăng nhập đúng -> phải cấp token và đưa bộ đếm lỗi về 0
            token = await auth_ep.login(
                request=_make_fake_request(),
                background_tasks=BackgroundTasks(),
                form_data=_make_fake_form(user.phone, "Care@1234"),
                db=db,
            )
            assert token.access_token
            assert user.failed_login_attempts == 0

    asyncio.run(_run())


# Kiểm thử nhập sai OTP 5 lần bị khóa 10 phút và chặn gửi lại
def test_otp_locks_for_10_minutes_after_5_wrong_attempts_and_blocks_resend():
    """
    Kiểm thử nhập sai mã OTP 5 lần bị khóa 10 phút (HTTP 429), chặn cả gửi lại mã và mở khóa sau khi hết hạn.
    """
    # Kịch bản bất đồng bộ kiểm tra nhập sai OTP 5 lần bị khóa 429, chặn gửi lại 10 phút rồi mở khóa.
    async def _run():
        """Kiểm tra vòng đời khóa/mở khóa OTP ở chế độ mock local memory."""
        _clear_local_otp_state()
        phone = "+84912345679"

        with (
            patch.object(otp_service, "_get_redis_client", return_value=None),
            patch.object(settings, "OTP_MODE", "mock"),
            patch.object(settings, "OTP_LOCK_SECONDS", 600),
            patch.object(settings, "OTP_MAX_ATTEMPTS", 5),
        ):
            real_code = otp_service.send_otp(phone, purpose="register")
            wrong_code = "000000" if real_code != "000000" else "111111"

            # 4 lần nhập sai OTP -> HTTP 400 kèm số lần thử còn lại
            for attempt in range(1, 5):
                with pytest.raises(HTTPException) as exc_info:
                    await auth_ep.verify_otp_endpoint(
                        auth_ep.OTPVerifyRequest(phone=phone, otp_code=wrong_code)
                    )
                assert exc_info.value.status_code == 400
                assert f"còn {5 - attempt} lần thử" in exc_info.value.detail

            # Lần nhập sai thứ 5 -> khóa tạm 10 phút ngay lập tức (HTTP 429)
            with pytest.raises(HTTPException) as exc_info:
                await auth_ep.verify_otp_endpoint(
                    auth_ep.OTPVerifyRequest(phone=phone, otp_code=wrong_code)
                )
            assert exc_info.value.status_code == 429
            assert "10 phút" in exc_info.value.detail

            # Trong thời gian khóa, nhập đúng mã cũ hay gửi lại mã mới (dù hết cooldown 60s) đều bị chặn
            otp_service._LOCAL_RATE_LIMIT_STORE[phone] = time.time() - 120
            with pytest.raises(otp_service.OTPLockoutError) as lock_exc:
                otp_service.send_otp(phone, purpose="register")
            assert "10 phút" in str(lock_exc.value)

            with pytest.raises(HTTPException) as exc_info:
                await auth_ep.verify_otp_endpoint(
                    auth_ep.OTPVerifyRequest(phone=phone, otp_code=real_code)
                )
            assert exc_info.value.status_code == 429

            # Sau khi hết 10 phút khóa -> gửi và xác thực OTP lại bình thường
            count, _ = otp_service._LOCAL_FAILED_ATTEMPTS[phone]
            otp_service._LOCAL_FAILED_ATTEMPTS[phone] = (count, time.time() - 1)
            new_code = otp_service.send_otp(phone, purpose="register")
            res = await auth_ep.verify_otp_endpoint(
                auth_ep.OTPVerifyRequest(phone=phone, otp_code=new_code)
            )
            assert res == {"verified": True}

    asyncio.run(_run())


# Kiểm thử đăng nhập 2FA không cho vượt qua OTP bằng trạng thái xác thực cũ
def test_2fa_login_does_not_bypass_otp_using_prior_verified_state():
    """Kiểm thử đăng nhập 2FA bắt buộc xác minh mã OTP mới, không chấp nhận trạng thái đã xác thực trước đó."""
    _clear_local_otp_state()
    phone = "+84912345680"
    with (
        patch.object(otp_service, "_get_redis_client", return_value=None),
        patch.object(settings, "OTP_MODE", "mock"),
    ):
        otp_service._record_verified(phone, time.time())
        otp_service.send_otp(phone, purpose="login_2fa")
        # 2FA bắt buộc allow_recent_verified=False -> nhập sai phải báo False chứ không được pass
        assert otp_service.verify_otp(phone, "000000", allow_recent_verified=False) is False
