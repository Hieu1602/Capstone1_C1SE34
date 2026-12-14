"""
TỔNG QUAN FILE: otp_service.py (services/notification)
- Vai trò: Sinh mã OTP 6 số an toàn, kiểm soát giới hạn tần suất (rate-limit 60s), khóa tạm sau 5 lần nhập sai, gửi SMS qua eSMS/Twilio/Mock và lưu trữ trên Redis (fallback RAM).
- Ai gọi / Nơi sử dụng: Các endpoint đăng ký tài khoản, quên mật khẩu và xác thực 2FA (`auth.py`).
- Luồng dữ liệu: `send_otp` kiểm tra khóa/rate-limit -> sinh OTP 6 số & lưu TTL 5 phút -> gửi SMS; `verify_otp` đối chiếu an toàn hằng thời gian và ghi trạng thái đã xác thực 10 phút.
"""

import hmac
import logging
import math
import secrets
import time
from typing import Optional

from app.core.config import settings
from app.crud.crud_user import normalize_phone
from app.services.notification.esms_service import send_esms_sms

logger = logging.getLogger(__name__)


class OTPRateLimitError(RuntimeError):
    """Lỗi vượt quá tần suất gửi lại OTP (60 giây/lần)."""


class OTPLockoutError(RuntimeError):
    """Lỗi khóa tạm OTP trong 10 phút sau khi nhập sai quá số lần cho phép."""


# Thời hạn mã OTP còn hiệu lực (giây) - mặc định 5 phút
OTP_TTL_SECONDS = 300
# Thời gian khóa tạm OTP khi nhập sai quá 5 lần (giây) - mặc định 10 phút
OTP_LOCK_SECONDS = int(getattr(settings, "OTP_LOCK_SECONDS", 600) or 600)
# Thời hạn trạng thái "đã xác thực" được lưu để gọi tiếp /register hoặc /password/reset (10 phút)
VERIFIED_TTL_SECONDS = 600

# Bộ nhớ đệm cục bộ (In-memory cache) dự phòng khi Redis không khả dụng
# phone -> (code, expire_at)
_LOCAL_OTP_STORE: dict[str, tuple[str, float]] = {}
# phone -> verified_at
_LOCAL_VERIFIED_STORE: dict[str, float] = {}
# phone -> last_sent_at (rate-limiting)
_LOCAL_RATE_LIMIT_STORE: dict[str, float] = {}
# phone -> (failed_attempt_count, expire_at)
_LOCAL_FAILED_ATTEMPTS: dict[str, tuple[int, float]] = {}


def _get_redis_client():
    """Lấy Redis connection client nếu cấu hình REDIS_URL khả dụng."""
    # Kết nối Redis timeout ngắn để lưu OTP và fallback về bộ nhớ cục bộ nếu lỗi
    try:
        from redis.client import Redis  # type: ignore[import-untyped]
        if getattr(settings, "REDIS_URL", None):
            return Redis.from_url(
                settings.REDIS_URL,
                decode_responses=True,
                socket_connect_timeout=0.5,
                socket_timeout=0.5,
            )
    except Exception as exc:
        logger.debug("[OTP] Không thể kết nối Redis, sử dụng in-memory cache: %s", exc)
    return None


def _get_lock_seconds() -> int:
    """Đọc thời gian khóa tạm khi nhập sai quá số lần OTP cho phép (tính bằng giây) từ cấu hình."""
    return int(getattr(settings, "OTP_LOCK_SECONDS", OTP_LOCK_SECONDS) or 600)


def _get_max_attempts() -> int:
    """Đọc số lần nhập sai OTP tối đa cho phép trước khi khóa tạm từ cấu hình."""
    return int(getattr(settings, "OTP_MAX_ATTEMPTS", 5) or 5)


def generate_otp_code(length: int = 6) -> str:
    """Tạo mã OTP ngẫu nhiên an toàn gồm 6 chữ số."""
    return f"{secrets.randbelow(10**length):0{length}d}"


def _check_rate_limit(phone: str) -> None:
    """
    Kiểm tra rate-limit: Không cho phép gửi OTP liên tục trong khoảng thời gian ngắn.
    Mặc định: 60 giây giữa 2 lần gửi.
    Raise OTPRateLimitError nếu vi phạm.
    """
    rate_limit_seconds = getattr(settings, "OTP_RATE_LIMIT_SECONDS", 60)
    now = time.time()

    r = _get_redis_client()
    if r:
        # Kiểm tra thời điểm gửi OTP gần nhất trên Redis để chặn spam trong khoảng chờ
        try:
            last_sent = r.get(f"otp_rate:{phone}")
            # Tính thời gian trôi qua từ lần gửi trước trên Redis để chặn gửi OTP liên tục
            if last_sent:
                elapsed = now - float(last_sent)
                # Ném lỗi OTPRateLimitError kèm số giây chờ còn lại khi gửi lại OTP quá sớm
                if elapsed < rate_limit_seconds:
                    remaining = max(1, math.ceil(rate_limit_seconds - elapsed))
                    raise OTPRateLimitError(
                        f"Vui lòng chờ {remaining} giây trước khi gửi lại mã xác minh."
                    )
        except RuntimeError:
            raise
        except Exception as exc:
            logger.warning("[OTP] Lỗi đọc rate-limit từ Redis: %s", exc)

    # Kiểm tra in-memory fallback
    last_sent_at = _LOCAL_RATE_LIMIT_STORE.get(phone)
    # Chặn gửi lại OTP từ cache cục bộ khi chưa hết thời gian chờ chống spam
    if last_sent_at:
        elapsed = now - last_sent_at
        # Từ chối gửi lại mã và báo số giây chờ còn lại khi vi phạm tần suất
        if elapsed < rate_limit_seconds:
            remaining = max(1, math.ceil(rate_limit_seconds - elapsed))
            raise OTPRateLimitError(
                f"Vui lòng chờ {remaining} giây trước khi gửi lại mã xác minh."
            )


def _record_rate_limit(phone: str) -> None:
    """Ghi nhận thời điểm gửi OTP gần nhất để áp dụng rate-limit."""
    now = time.time()
    rate_limit_seconds = getattr(settings, "OTP_RATE_LIMIT_SECONDS", 60)

    _LOCAL_RATE_LIMIT_STORE[phone] = now
    r = _get_redis_client()
    if r:
        # Lưu mốc thời gian gửi OTP vào Redis kèm TTL và bỏ qua nếu Redis lỗi
        try:
            r.setex(f"otp_rate:{phone}", rate_limit_seconds, str(now))
        except Exception as exc:
            logger.warning("[OTP] Lỗi ghi rate-limit Redis: %s", exc)


def _get_current_failed_attempts(phone: str) -> tuple[int, int]:
    """
    Trả về `(so_lan_sai, so_giay_con_lai)` cho số điện thoại (hết hạn sau 10 phút).
    Ưu tiên đọc từ Redis, dự phòng In-memory có kiểm tra expire_at.
    """
    now = time.time()
    r = _get_redis_client()
    # Ưu tiên đọc trạng thái khóa tạm hoặc số lần nhập sai OTP còn hiệu lực từ Redis
    if r:
        # Đọc TTL khóa tạm và số lần nhập sai OTP từ Redis kèm fallback về local cache
        try:
            lock_ttl = r.ttl(f"otp_lock:{phone}")
            # Trả về ngưỡng tối đa và thời gian khóa còn lại ngay nếu số điện thoại đang bị khóa
            if lock_ttl and lock_ttl > 0:
                return _get_max_attempts(), int(lock_ttl)

            raw_attempts = r.get(f"otp_attempts:{phone}")
            # Lấy số lần nhập sai và TTL còn lại từ Redis để tính thời gian khóa chính xác
            if raw_attempts is not None:
                attempts = int(raw_attempts)
                ttl = r.ttl(f"otp_attempts:{phone}")
                remaining_sec = int(ttl) if ttl and ttl > 0 else _get_lock_seconds()
                return attempts, remaining_sec
        except Exception as exc:
            logger.warning("[OTP] Lỗi đọc attempts từ Redis: %s", exc)

    entry = _LOCAL_FAILED_ATTEMPTS.get(phone)
    if entry:
        attempts, expire_at = entry
        if now < expire_at:
            return attempts, max(1, math.ceil(expire_at - now))
        _LOCAL_FAILED_ATTEMPTS.pop(phone, None)

    return 0, 0


def get_otp_remaining_attempts(phone: str) -> int:
    """Trả về số lần nhập OTP sai còn lại trước khi bị khóa 10 phút."""
    clean_phone = normalize_phone(phone)
    max_attempts = _get_max_attempts()
    attempts, _ = _get_current_failed_attempts(clean_phone)
    return max(0, max_attempts - attempts)


def _check_max_attempts(phone: str) -> None:
    """
    Kiểm tra số lần nhập sai OTP liên tiếp.
    Khóa tạm 10 phút nếu đạt ngưỡng tối đa (mặc định 5 lần).
    """
    max_attempts = _get_max_attempts()
    attempts, remaining_sec = _get_current_failed_attempts(phone)
    # Chặn thao tác và báo lỗi khóa tạm nếu số lần nhập sai OTP chạm ngưỡng tối đa
    if attempts >= max_attempts:
        mins_left = max(1, math.ceil((remaining_sec or _get_lock_seconds()) / 60))
        raise OTPLockoutError(
            f"Bạn đã nhập sai mã OTP quá {max_attempts} lần. Vui lòng chờ {mins_left} phút rồi thử lại."
        )


def _record_failed_attempt(phone: str) -> tuple[int, int]:
    """
    Tăng bộ đếm lần nhập sai OTP với thời hạn khóa 10 phút.
    Khi chạm ngưỡng 5 lần, tạo khóa `otp_lock:{phone}` và vô hiệu hóa mã OTP hiện tại.
    """
    max_attempts = _get_max_attempts()
    lock_seconds = _get_lock_seconds()
    now = time.time()

    prev_entry = _LOCAL_FAILED_ATTEMPTS.get(phone)
    # Cộng dồn số lần nhập sai OTP trong bộ nhớ cục bộ nếu cửa sổ khóa chưa hết
    if prev_entry and now < prev_entry[1]:
        local_count = prev_entry[0] + 1
    else:
        local_count = 1
    _LOCAL_FAILED_ATTEMPTS[phone] = (local_count, now + lock_seconds)

    current_count = local_count
    r = _get_redis_client()
    # Tăng bộ đếm nhập sai trên Redis và khóa tài khoản tạm thời khi đạt ngưỡng sai
    if r:
        # Cập nhật số lần sai và đặt khóa tạm trên Redis đồng thời cảnh báo nếu lỗi
        try:
            key = f"otp_attempts:{phone}"
            current_count = int(r.incr(key))
            r.expire(key, lock_seconds)
            # Tạo khóa tạm và vô hiệu hóa ngay mã OTP trên Redis khi nhập sai đạt ngưỡng
            if current_count >= max_attempts:
                r.setex(f"otp_lock:{phone}", lock_seconds, "1")
                r.delete(f"otp:{phone}")
        except Exception as exc:
            logger.warning("[OTP] Lỗi ghi failed attempts Redis: %s", exc)

    # Xóa mã OTP cục bộ và ghi nhận trạng thái khóa tạm khi vượt quá số lần sai
    if current_count >= max_attempts:
        _LOCAL_OTP_STORE.pop(phone, None)
        _LOCAL_FAILED_ATTEMPTS[phone] = (current_count, now + lock_seconds)
        logger.warning("[OTP] Đã khóa tạm OTP cho %s trong %ds sau %d lần nhập sai", phone, lock_seconds, current_count)

    return current_count, max(0, max_attempts - current_count)


def _reset_failed_attempts(phone: str) -> None:
    """Reset bộ đếm và khóa tạm OTP sau khi xác thực thành công."""
    _LOCAL_FAILED_ATTEMPTS.pop(phone, None)
    r = _get_redis_client()
    # Xóa bộ đếm lần sai và khóa tạm OTP trên Redis sau khi xác thực thành công
    if r:
        # Bỏ qua lỗi kết nối Redis khi xóa bộ đếm và khóa tạm OTP sau xác thực
        try:
            r.delete(f"otp_attempts:{phone}", f"otp_lock:{phone}")
        except Exception:
            pass


def clear_verified_status(phone: str) -> None:
    """Xóa trạng thái đã xác thực OTP sau khi hoàn tất đăng ký / đặt lại mật khẩu / đổi SĐT."""
    clean_phone = normalize_phone(phone)
    _LOCAL_VERIFIED_STORE.pop(clean_phone, None)
    r = _get_redis_client()
    if r:
        # Xóa cờ đã xác thực OTP trên Redis sau khi hoàn tất tác vụ và bỏ qua lỗi
        try:
            r.delete(f"verified:{clean_phone}")
        except Exception:
            pass


def send_otp(phone: str, purpose: str = "register") -> str:
    """Tạo mã OTP 6 số mới, lưu Redis/RAM và gửi SMS theo kênh cấu hình (`esms`, `twilio`, `mock`), có chặn khóa tạm và rate-limit 60s.

    Tham số:
        phone: Số điện thoại nhận OTP (tự chuẩn hóa `+84`).
        purpose: Mục đích gửi mã (`"register"` hoặc `"reset_password"`).
    Trả về:
        Chuỗi mã OTP 6 chữ số vừa tạo và gửi đi.
    """
    clean_phone = normalize_phone(phone)
    mode = (getattr(settings, "OTP_MODE", "esms") or "esms").strip().lower()

    # Nếu đang bị khóa 10 phút do sai OTP quá 5 lần thì không cho gửi lại mã để né khóa
    _check_max_attempts(clean_phone)

    # Luôn kiểm tra rate-limit 60 giây giữa 2 lần gửi
    _check_rate_limit(clean_phone)

    # Tạo mã OTP ngẫu nhiên thực tế gồm 6 chữ số
    code = generate_otp_code(6)

    # Lưu mã OTP vào Redis / in-memory cache
    now = time.time()
    expire_at = now + OTP_TTL_SECONDS

    r = _get_redis_client()
    if r:
        # Lưu mã OTP và mục đích vào Redis kèm fallback sang bộ nhớ cục bộ nếu lỗi
        try:
            r.setex(f"otp:{clean_phone}", OTP_TTL_SECONDS, code)
            r.setex(f"otp_purpose:{clean_phone}", OTP_TTL_SECONDS, purpose)
        except Exception as redis_err:
            logger.warning("[OTP] Lỗi ghi Redis: %s", redis_err)
            _LOCAL_OTP_STORE[clean_phone] = (code, expire_at)
    else:
        _LOCAL_OTP_STORE[clean_phone] = (code, expire_at)

    masked_phone = f"{clean_phone[:4]}***{clean_phone[-2:]}" if len(clean_phone) >= 6 else clean_phone

    # Gửi qua kênh được cấu hình
    if mode == "mock":
        _record_rate_limit(clean_phone)
        logger.info("[OTP MOCK] Gửi OTP cho %s (purpose=%s): %s", masked_phone, purpose, code)
        return code

    if mode == "esms":
        # Lấy Template ID từ cấu hình (chỉ dùng nếu được thiết lập cụ thể trong .env)
        register_template = (getattr(settings, "ESMS_OTP_REGISTER_TEMPLATE_ID", "") or "").strip()
        reset_template = (getattr(settings, "ESMS_OTP_RESET_TEMPLATE_ID", "") or "").strip()

        if purpose in ("reset_password", "forgot_password"):
            content = f"{code} la ma dat lai mat khau Baotrixemay cua ban"
            temp_id = reset_template if reset_template else None
        else:
            content = f"{code} la ma xac minh dang ky Baotrixemay cua ban"
            temp_id = register_template if register_template else None

        # Gửi SMS OTP qua eSMS rồi ghi rate-limit hoặc chuyển lỗi mạng thành RuntimeError cho API
        try:
            send_esms_sms(
                phone=clean_phone,
                content=content,
                temp_id=temp_id,
                params=[code] if temp_id else None,
            )
            # Ghi nhận rate-limit sau khi gửi thành công
            _record_rate_limit(clean_phone)
            logger.info("[OTP eSMS] Đã gửi OTP thành công cho %s (purpose=%s)", masked_phone, purpose)
        except Exception as exc:
            logger.error("[OTP eSMS] Gửi OTP thất bại cho %s: %s", masked_phone, exc)
            raise RuntimeError(f"Không thể gửi tin nhắn xác minh SMS qua eSMS: {str(exc)}") from exc
        return code

    # Gửi mã OTP qua Twilio Verify và ghi nhận rate-limit khi hệ thống cấu hình chế độ Twilio
    if mode == "twilio":
        # Fallback hỗ trợ Twilio Verify nếu được cấu hình
        try:
            from app.services.notification.twilio_verify import send_otp as twilio_send_otp
            twilio_send_otp(clean_phone)
            _record_rate_limit(clean_phone)
            return code
        except Exception as exc:
            logger.error("[OTP Twilio] Lỗi gửi Twilio: %s", exc)
            raise RuntimeError(str(exc)) from exc

    # Mặc định ghi log
    _record_rate_limit(clean_phone)
    logger.info("[OTP] Gửi OTP mặc định tới %s: %s", masked_phone, code)
    return code


def verify_otp(phone: str, code: str, allow_recent_verified: bool = True) -> bool:
    """Xác thực mã OTP người dùng nhập cho số điện thoại `phone`, tự đếm số lần sai và khóa tạm sau 5 lần sai.

    Tham số:
        phone: Số điện thoại cần xác minh.
        code: Mã OTP 6 số người dùng nhập.
        allow_recent_verified: Cho phép dùng cờ đã xác thực gần đây (đặt `False` với 2FA để luôn đòi OTP mới).
    Trả về:
        `True` nếu OTP hợp lệ, ngược lại `False` (hoặc ném `OTPLockoutError` khi bị khóa).
    """
    clean_phone = normalize_phone(phone)
    clean_code = (code or "").strip()
    now = time.time()

    # Kiểm tra trạng thái khóa tạm trước khi làm bất kỳ bước nào khác
    _check_max_attempts(clean_phone)

    # Kiểm tra trạng thái đã xác thực gần đây (chỉ áp dụng cho bước chuyển tiếp đăng ký / đặt lại MK)
    if allow_recent_verified and is_recently_verified(clean_phone):
        return True

    # Kiểm tra trong Redis
    r = _get_redis_client()
    expected_code: Optional[str] = None
    if r:
        # Đọc mã OTP lưu trên Redis và giải mã UTF-8 an toàn trước khi fallback local cache
        try:
            val = r.get(f"otp:{clean_phone}")
            expected_code = val.decode("utf-8") if isinstance(val, bytes) else val
        except Exception as exc:
            logger.warning("[OTP] Lỗi đọc Redis: %s", exc)

    # Nếu Redis không có, kiểm tra in-memory cache
    if not expected_code and clean_phone in _LOCAL_OTP_STORE:
        stored_code, expire_at = _LOCAL_OTP_STORE[clean_phone]
        if now <= expire_at:
            expected_code = stored_code
        else:
            _LOCAL_OTP_STORE.pop(clean_phone, None)

    if expected_code and hmac.compare_digest(expected_code, clean_code):
        # Xác thực thành công: Ghi nhận trạng thái đã xác thực (nếu cho phép) và xóa OTP 1 lần
        if allow_recent_verified:
            _record_verified(clean_phone, now)
        _reset_failed_attempts(clean_phone)
        if r:
            # Xóa mã OTP dùng một lần trên Redis sau khi khớp thành công để tránh dùng lại
            try:
                r.delete(f"otp:{clean_phone}")
            except Exception:
                pass
        _LOCAL_OTP_STORE.pop(clean_phone, None)
        return True

    # Xác thực thất bại: Ghi nhận lần nhập sai; nếu đạt 5 lần thì khóa 10 phút ngay lập tức
    attempts, _ = _record_failed_attempt(clean_phone)
    max_attempts = _get_max_attempts()
    # Ném lỗi khóa tạm OTP ngay sau lần xác thực sai chạm ngưỡng tối đa cho phép
    if attempts >= max_attempts:
        lock_mins = max(1, math.ceil(_get_lock_seconds() / 60))
        raise OTPLockoutError(
            f"Bạn đã nhập sai mã OTP quá {max_attempts} lần. Vui lòng chờ {lock_mins} phút rồi thử lại."
        )
    return False


def is_recently_verified(phone: str) -> bool:
    """Kiểm tra số điện thoại vừa xác thực OTP thành công trong khoảng 10 phút gần đây."""
    clean_phone = normalize_phone(phone)
    now = time.time()

    r = _get_redis_client()
    if r:
        # Kiểm tra cờ số điện thoại vừa xác thực OTP trên Redis và bỏ qua nếu lỗi
        try:
            if r.exists(f"verified:{clean_phone}"):
                return True
        except Exception:
            pass

    verified_at = _LOCAL_VERIFIED_STORE.get(clean_phone)
    if verified_at and (now - verified_at) <= VERIFIED_TTL_SECONDS:
        return True

    return False


def _record_verified(clean_phone: str, timestamp: float) -> None:
    """Ghi nhận số điện thoại đã xác thực thành công vào Redis và In-Memory."""
    _LOCAL_VERIFIED_STORE[clean_phone] = timestamp
    r = _get_redis_client()
    if r:
        # Lưu trạng thái số điện thoại đã xác thực OTP lên Redis với TTL dự phòng lỗi
        try:
            r.setex(f"verified:{clean_phone}", VERIFIED_TTL_SECONDS, "1")
        except Exception:
            pass
