"""
TỔNG QUAN FILE: auth.py (backend/app/api/rest/endpoints/auth/auth.py)
- Vai trò: Xử lý toàn bộ nghiệp vụ xác thực và tài khoản trên ứng dụng Mobile & Web:
  kiểm tra số điện thoại, gửi/xác thực OTP, xác minh chứng chỉ hành nghề bác sĩ (CCHN),
  đăng ký thành viên/bác sĩ, đăng nhập, cấp lại refresh token và quản lý thiết bị đăng nhập.
- Ai gọi: Màn hình Đăng nhập / Đăng ký / Quên mật khẩu / Bảo mật phiên trên `apps/mobile`, `apps/web`, `apps/doctor-web`.
- Luồng chính: Client gửi request theo Pydantic schema -> kiểm tra rate limit & OTP/mật khẩu -> phát hành JWT hoặc trả thông tin user.
"""
import asyncio
import inspect
import logging
import math
import re
from datetime import datetime, timezone, timedelta
from typing import Optional, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status, BackgroundTasks
from fastapi.concurrency import run_in_threadpool
from fastapi.security import OAuth2PasswordRequestForm
from jose import JWTError, jwt
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_current_user_optional
from app.core.audit import get_client_ip, get_user_agent, record_audit_log
from app.core.config import settings
from app.core.database import get_db, AsyncSessionFactory
from app.core.security import create_access_token, create_refresh_token, verify_password
from app.crud.crud_user import crud_user, normalize_phone
from app.crud.crud_user_terminal import crud_user_terminal
from app.models.user import User
from app.schemas.user import Token, UserCreate, UserLoginHistoryOut, UserOut, UserTerminalOut
from app.services.doctor import verify_doctor_cchn
from app.services.notification.otp_service import (
    OTPLockoutError,
    OTPRateLimitError,
    clear_verified_status,
    get_otp_remaining_attempts,
    is_recently_verified,
    send_otp,
    verify_otp,
)

logger = logging.getLogger(__name__)

router = APIRouter()


async def _safe_refresh(db: AsyncSession, instance: Any) -> None:
    """
    Làm mới thuộc tính của bản ghi ORM sau khi `commit()` mà không làm lỗi các unit test dùng session giả lập.

    - db: Phiên cơ sở dữ liệu (thật hoặc mock).
    - instance: Đối tượng ORM vừa được lưu xuống DB.
    """
    refresh_fn = getattr(db, "refresh", None)
    if callable(refresh_fn):
        res = refresh_fn(instance)
        if inspect.isawaitable(res):
            await res


class OTPRequest(BaseModel):
    """Schema yêu cầu gửi mã OTP xác minh về số điện thoại."""
    phone: str = Field(min_length=9, max_length=20)


class OTPVerifyRequest(BaseModel):
    """Schema xác thực mã OTP 6 ký tự gắn với số điện thoại (hỗ trợ nhận cả khóa `code` hoặc `otp_code`)."""
    phone: str = Field(min_length=9, max_length=20)
    otp_code: str = Field(min_length=6, max_length=6)

    @model_validator(mode="before")
    @classmethod
    def normalize_fields(cls, data):
        """Chuẩn hóa trường `code` sang `otp_code` và cắt khoảng trắng thừa trước khi kiểm tra."""
        if isinstance(data, dict):
            if "otp_code" not in data and "code" in data:
                data["otp_code"] = data["code"]
            if "otp_code" in data and isinstance(data["otp_code"], str):
                data["otp_code"] = data["otp_code"].strip()
            if "phone" in data and isinstance(data["phone"], str):
                data["phone"] = data["phone"].strip()
        return data


class CCHNVerifyRequest(BaseModel):
    """Schema đầu vào để kiểm tra số Chứng chỉ hành nghề (CCHN) và họ tên bác sĩ."""
    cchn_number: str = Field(min_length=3, max_length=50)
    full_name: str = Field(min_length=2, max_length=255)


class UserRegistration(UserCreate):
    """Schema đăng ký tài khoản Thành viên / Gia đình kèm kiểm tra độ mạnh mật khẩu và mã OTP."""
    password: str = Field(min_length=6, max_length=128)
    role: str = "member"
    otp_code: Optional[str] = Field(default=None)

    # Validator kiểm tra mật khẩu dài 8 đến 16 ký tự và đủ loại ký tự
    @field_validator("password")
    @classmethod
    def validate_password_strength(cls, v: str) -> str:
        # Kiểm tra độ dài 8–16 ký tự và độ phức tạp mật khẩu cho schema đăng ký thành viên UserRegistration.
        if len(v) < 8 or len(v) > 16:
            raise ValueError("Mật khẩu phải có độ dài từ 8 đến 16 ký tự.")
        if (
            not re.search(r"[a-z]", v)
            or not re.search(r"[A-Z]", v)
            or not re.search(r"\d", v)
            or not re.search(r"[^A-Za-z0-9]", v)
        ):
            raise ValueError("Mật khẩu phải bao gồm chữ hoa, chữ thường, số và ký hiệu đặc biệt (ví dụ: Care@123).")
        return v

    # Validator chuẩn hóa otp_code và loại bỏ khoảng trắng thừa trước khi xác thực
    @model_validator(mode="before")
    @classmethod
    def normalize_fields(cls, data):
        if isinstance(data, dict):
            if "otp_code" not in data and "code" in data:
                data["otp_code"] = data["code"]
            if "otp_code" in data:
                v = data["otp_code"]
                data["otp_code"] = str(v).strip() if v is not None and str(v).strip() else None
            if "phone" in data and isinstance(data["phone"], str):
                data["phone"] = data["phone"].strip()
        return data


class DoctorRegistration(UserCreate):
    """Schema đăng ký tài khoản Bác sĩ gia đình bổ sung chứng chỉ hành nghề, nơi công tác và chuyên khoa."""
    password: str = Field(min_length=6, max_length=128)
    role: str = "doctor"
    otp_code: Optional[str] = Field(default=None)
    cchn_number: Optional[str] = Field(default=None, min_length=3, max_length=50)
    workplace: Optional[str] = Field(default=None, max_length=255)
    specialty: Optional[str] = Field(default=None, max_length=255)

    # Validator kiểm tra mật khẩu bác sĩ dài 8 đến 16 ký tự hợp lệ
    @field_validator("password")
    @classmethod
    def validate_password_strength(cls, v: str) -> str:
        # Kiểm tra độ dài 8–16 ký tự và độ phức tạp mật khẩu cho schema đăng ký bác sĩ DoctorRegistration.
        if len(v) < 8 or len(v) > 16:
            raise ValueError("Mật khẩu phải có độ dài từ 8 đến 16 ký tự.")
        if (
            not re.search(r"[a-z]", v)
            or not re.search(r"[A-Z]", v)
            or not re.search(r"\d", v)
            or not re.search(r"[^A-Za-z0-9]", v)
        ):
            raise ValueError("Mật khẩu phải bao gồm chữ hoa, chữ thường, số và ký hiệu đặc biệt (ví dụ: Care@123).")
        return v

    # Validator chuẩn hóa otp_code và phone cho dữ liệu đầu vào đăng ký bác sĩ
    @model_validator(mode="before")
    @classmethod
    def normalize_fields(cls, data):
        if isinstance(data, dict):
            if "otp_code" not in data and "code" in data:
                data["otp_code"] = data["code"]
            if "otp_code" in data:
                v = data["otp_code"]
                data["otp_code"] = str(v).strip() if v is not None and str(v).strip() else None
            if "phone" in data and isinstance(data["phone"], str):
                data["phone"] = data["phone"].strip()
        return data


class CheckPhoneRequest(BaseModel):
    """Schema chứa số điện thoại cần kiểm tra nhanh xem đã tồn tại tài khoản hay chưa."""
    phone: str = Field(min_length=9, max_length=20)


# Bộ nhớ đệm đếm số lần gọi /check-phone theo IP trong RAM: tối đa 10 lần/60s nhằm chống spam dò số điện thoại.
_CHECK_PHONE_HITS: dict[str, list[float]] = {}
_CHECK_PHONE_WINDOW_SEC = 60.0
_CHECK_PHONE_MAX_HITS = 10


@router.post("/check-phone")
async def check_phone_endpoint(
    request: Request,
    payload: CheckPhoneRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Kiểm tra nhanh số điện thoại đã được đăng ký trong hệ thống hay chưa (có giới hạn 10 lần/phút/IP chống dò quét).

    - request: FastAPI `Request` dùng lấy IP client cho bộ đếm rate-limit.
    - payload: Object chứa `phone` cần kiểm tra.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Dict cho biết `exists` (True/False) và số điện thoại đã chuẩn hóa để UI phản hồi ngay.
    """
    import time
    client_ip = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (request.client.host if request.client else "unknown")
    now = time.monotonic()
    hits = [t for t in _CHECK_PHONE_HITS.get(client_ip, []) if now - t < _CHECK_PHONE_WINDOW_SEC]
    # Giới hạn tần suất gọi check-phone theo IP, trả 429 Too Many Requests để chống dò quét số điện thoại.
    if len(hits) >= _CHECK_PHONE_MAX_HITS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Quá nhiều yêu cầu kiểm tra số điện thoại. Vui lòng thử lại sau 1 phút.",
            headers={"Retry-After": "60"},
        )
    hits.append(now)
    _CHECK_PHONE_HITS[client_ip] = hits

    # Chuẩn hóa SĐT về chuẩn +84 và kiểm tra trong bảng users xem tài khoản đã tồn tại hay chưa.
    clean = normalize_phone(payload.phone)
    existing_user = await crud_user.get_by_phone(db, phone=clean)
    if existing_user:
        return {
            "exists": True,
            "phone": clean,
            "message": "Số điện thoại này đã được đăng ký tài khoản trong hệ thống. Vui lòng đăng nhập hoặc dùng số khác.",
        }
    return {
        "exists": False,
        "phone": clean,
        "message": "Số điện thoại hợp lệ, có thể đăng ký.",
    }


def _handle_send_otp_runtime_error(exc: RuntimeError, default_msg: str) -> HTTPException:
    """Chuyển đổi lỗi rate-limit / khóa 10 phút khi gửi OTP thành HTTP 429, lỗi khác thành 500."""
    error_msg = str(exc)
    # Ánh xạ lỗi khóa hoặc giới hạn tốc độ gửi OTP sang HTTP 429 thay vì 500 Internal Server Error.
    if isinstance(exc, (OTPLockoutError, OTPRateLimitError)) or any(
        kw in error_msg.lower() for kw in ("chờ", "rate", "khóa", "quá")
    ):
        return HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=error_msg,
        )
    return HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail=error_msg or default_msg,
    )


async def _verify_otp_or_raise(
    phone: str,
    otp_code: str,
    *,
    allow_recent_verified: bool = True,
) -> None:
    """Xác thực OTP dùng chung; ném HTTP 429 khi bị khóa 10 phút hoặc HTTP 400 kèm số lần thử còn lại."""
    # Xác minh mã OTP trong threadpool và chuyển lỗi bị khóa hoặc quá lượt thành 429 Too Many Requests.
    try:
        valid = await run_in_threadpool(verify_otp, phone, otp_code, allow_recent_verified)
    except (OTPLockoutError, OTPRateLimitError, RuntimeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Lỗi xác thực mã OTP: {str(exc)}",
        ) from exc

    # Báo 400 Bad Request kèm số lượt thử còn lại khi mã OTP sai hoặc hết hạn để cảnh báo khóa tạm.
    if not valid:
        remaining = get_otp_remaining_attempts(phone)
        lock_mins = max(1, math.ceil(getattr(settings, "OTP_LOCK_SECONDS", 600) / 60))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Mã xác minh không chính xác hoặc đã hết hạn. "
                f"Bạn còn {remaining} lần thử trước khi bị tạm khóa {lock_mins} phút."
            ),
        )


@router.post("/request-otp")
async def request_otp(
    payload: OTPRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Gửi mã OTP xác thực qua SMS tới số điện thoại để đăng ký tài khoản.
    Kiểm tra số điện thoại: Nếu đã tồn tại tài khoản thì báo lỗi 409 ngay lập tức, không gửi OTP.
    """
    phone = normalize_phone(payload.phone)

    # 1. Kiểm tra số điện thoại đã tồn tại trong hệ thống chưa
    existing_user = await crud_user.get_by_phone(db, phone=phone)
    # Trả 409 Conflict khi gửi OTP đăng ký cho số điện thoại đã có tài khoản trong hệ thống.
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Số điện thoại này đã được đăng ký tài khoản trong hệ thống. Vui lòng đăng nhập hoặc dùng số khác.",
        )

    # Gửi SMS OTP đăng ký trong threadpool và chuẩn hóa lỗi runtime thành 429 hoặc 500 qua helper.
    try:
        await run_in_threadpool(send_otp, phone, "register")
    except RuntimeError as exc:
        raise _handle_send_otp_runtime_error(
            exc,
            "Không thể gửi mã xác minh SMS. Vui lòng kiểm tra lại số điện thoại.",
        ) from exc
    return {"message": "Mã xác minh đã được gửi thành công qua SMS."}


@router.post("/verify-otp")
async def verify_otp_endpoint(payload: OTPVerifyRequest):
    """Xác thực mã OTP 6 chữ số."""
    phone = normalize_phone(payload.phone)
    await _verify_otp_or_raise(phone, payload.otp_code, allow_recent_verified=True)
    return {"verified": True}


# ==============================================================================
# QUÊN MẬT KHẨU / ĐẶT LẠI MẬT KHẨU (Password Reset via OTP)
# ==============================================================================

class PasswordResetRequest(BaseModel):
    phone: str = Field(min_length=9, max_length=20)
    otp_code: str = Field(min_length=6, max_length=6)
    new_password: str = Field(min_length=6, max_length=128)

    # Validator chuẩn hóa trường mã OTP, mật khẩu mới và cắt khoảng trắng thừa
    @model_validator(mode="before")
    @classmethod
    def normalize_fields(cls, data):
        if isinstance(data, dict):
            if "otp_code" not in data and "code" in data:
                data["otp_code"] = data["code"]
            if "new_password" not in data and "password" in data:
                data["new_password"] = data["password"]
            if "otp_code" in data and isinstance(data["otp_code"], str):
                data["otp_code"] = data["otp_code"].strip()
            if "phone" in data and isinstance(data["phone"], str):
                data["phone"] = data["phone"].strip()
        return data


@router.post("/password/request-otp")
async def request_password_reset_otp(
    payload: OTPRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Bước 1 – Quên mật khẩu: Gửi mã OTP xác thực tới số điện thoại đã đăng ký.
    Yêu cầu số điện thoại phải tồn tại trong hệ thống.
    """
    phone = normalize_phone(payload.phone)
    user = await crud_user.get_by_phone(db, phone=phone)
    # Trả 404 Not Found nếu số điện thoại yêu cầu OTP đặt lại mật khẩu chưa từng đăng ký.
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Số điện thoại chưa được đăng ký trong hệ thống.",
        )
    # Gửi SMS OTP đặt lại mật khẩu trong threadpool và bắt RuntimeError để trả mã lỗi 429 hoặc 500 phù hợp.
    try:
        await run_in_threadpool(send_otp, phone, "reset_password")
    except RuntimeError as exc:
        raise _handle_send_otp_runtime_error(exc, "Không thể gửi mã xác minh SMS.") from exc
    return {"message": "Mã xác minh đặt lại mật khẩu đã được gửi qua SMS."}


@router.post("/password/reset")
@router.post("/reset-password")
async def complete_password_reset(
    payload: PasswordResetRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Bước 2 – Quên mật khẩu: Xác thực OTP và cập nhật mật khẩu mới.
    """
    phone = normalize_phone(payload.phone)

    # Xác thực mã OTP (cho phép nếu đã xác thực qua /auth/verify-otp ngay trước đó)
    if not is_recently_verified(phone):
        await _verify_otp_or_raise(phone, payload.otp_code, allow_recent_verified=True)

    # Tìm user và cập nhật mật khẩu mới
    user = await crud_user.get_by_phone(db, phone=phone)
    # Trả 404 Not Found khi đặt lại mật khẩu cho số điện thoại không tồn tại trong cơ sở dữ liệu.
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy tài khoản với số điện thoại này.",
        )

    from app.core.security import hash_password
    # Băm mật khẩu mới bằng bcrypt và reset failed_login_attempts về 0 để user đăng nhập lại ngay.
    user.hashed_password = hash_password(payload.new_password)
    user.failed_login_attempts = 0
    # Lưu mật khẩu mới vào CSDL, rollback và trả 500 Internal Server Error nếu commit thất bại.
    try:
        await db.commit()
        await db.refresh(user)
    except Exception as exc:
        await db.rollback()
        logger.error("[password/reset] Lỗi cập nhật mật khẩu: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Không thể cập nhật mật khẩu. Vui lòng thử lại.",
        ) from exc

    # Xóa trạng thái "đã xác thực OTP" sau khi đổi mật khẩu xong để tránh tái sử dụng cho lần gọi sau.
    clear_verified_status(phone)
    logger.info("[password/reset] Đặt lại mật khẩu thành công cho %s", phone)
    return {"message": "Mật khẩu đã được đặt lại thành công. Vui lòng đăng nhập lại."}


@router.post("/verify-cchn")
async def check_doctor_cchn(payload: CCHNVerifyRequest):
    """
    Tự động kiểm tra Chứng chỉ hành nghề (CCHN) Bác sĩ qua Cổng Sở Y tế TP.HCM (Medinet)
    hoặc Whitelist Demo. Không cần số CCCD.
    """
    result = await verify_doctor_cchn(
        cchn_number=payload.cchn_number,
        full_name=payload.full_name,
    )
    # Trả 400 Bad Request khi kết quả tra cứu Chứng chỉ hành nghề bác sĩ không hợp lệ hoặc bị đình chỉ.
    if not result.get("valid"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=result.get("message", "Số Chứng chỉ hành nghề không hợp lệ hoặc đang bị đình chỉ."),
        )
    return result


@router.post("/register", response_model=UserOut)
async def register(
    user_in: UserRegistration,
    db: AsyncSession = Depends(get_db),
):
    """Đăng ký tài khoản người thân / người chăm sóc."""
    user_in.phone = normalize_phone(user_in.phone)
    existing_phone = await crud_user.get_by_phone(db, phone=user_in.phone)
    # Chặn đăng ký thành viên bằng 409 Conflict nếu số điện thoại đã tồn tại trước khi kiểm tra OTP.
    if existing_phone:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Số điện thoại này đã được đăng ký tài khoản.",
        )

    # Xác thực OTP qua otp_service (hỗ trợ eSMS / Twilio / Mock)
    # Cho phép đăng ký nếu đã xác thực OTP gần đây (qua /auth/verify-otp) hoặc truyền otp_code hợp lệ
    if not is_recently_verified(user_in.phone):
        # Xác thực OTP đầu vào khi đăng ký thành viên, báo 400 Bad Request nếu thiếu mã OTP.
        if user_in.otp_code:
            await _verify_otp_or_raise(user_in.phone, user_in.otp_code, allow_recent_verified=True)
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Số điện thoại chưa được xác minh mã OTP.",
            )

    # Tạo tài khoản thành viên mới trong CSDL, bắt IntegrityError để rollback và trả 409 Conflict khi trùng dữ liệu.
    try:
        user_in.role = "member"
        user = await crud_user.create(db, obj_in=user_in)
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Tài khoản với thông tin này đã tồn tại.",
        ) from exc

    clear_verified_status(user_in.phone)
    return user


@router.post("/register-doctor", response_model=UserOut)
async def register_doctor(
    doctor_in: DoctorRegistration,
    db: AsyncSession = Depends(get_db),
):
    """
    Đăng ký tài khoản Bác sĩ gia đình (Doctor) với cơ chế tự động xác minh CCHN:
    - Xác thực số điện thoại qua OTP SMS.
    - Tự động tra cứu CCHN qua Cổng Sở Y tế TP.HCM (Medinet) hoặc Demo Whitelist.
    - Đảm bảo CCHN đang hoạt động, không bị đình chỉ/thu hồi.
    - Gán vai trò role='doctor' và quyền phụ trách bệnh án.
    """
    doctor_in.phone = normalize_phone(doctor_in.phone)
    existing_phone = await crud_user.get_by_phone(db, phone=doctor_in.phone)
    # Chặn đăng ký bác sĩ bằng 409 Conflict nếu số điện thoại đã được đăng ký trước đó.
    if existing_phone:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Số điện thoại này đã được đăng ký trong hệ thống.",
        )

    # 1. Xác thực OTP qua otp_service (hỗ trợ eSMS / Twilio / Mock)
    if not is_recently_verified(doctor_in.phone):
        # Xác thực OTP đầu vào khi đăng ký bác sĩ, báo 400 Bad Request nếu chưa gửi kèm mã OTP.
        if doctor_in.otp_code:
            await _verify_otp_or_raise(doctor_in.phone, doctor_in.otp_code, allow_recent_verified=True)
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Số điện thoại chưa được xác minh mã OTP.",
            )

    # Trả 400 Bad Request khi hồ sơ đăng ký bác sĩ thiếu số Chứng chỉ hành nghề bắt buộc.
    if not doctor_in.cchn_number:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vui lòng cung cấp số Chứng chỉ hành nghề (CCHN).",
        )

    # 2. Xác thực tự động Chứng chỉ hành nghề Bác sĩ (CCHN)
    cchn_result = await verify_doctor_cchn(
        cchn_number=doctor_in.cchn_number,
        full_name=doctor_in.full_name,
    )
    # Từ chối đăng ký bác sĩ với 400 Bad Request nếu xác thực CCHN thất bại hoặc chứng chỉ bị đình chỉ.
    if not cchn_result.get("valid"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=cchn_result.get("message", "Chứng chỉ hành nghề không hợp lệ hoặc đang bị đình chỉ."),
        )

    # 3. Điền thông tin chuyên môn chính thức từ Cổng Sở Y tế nếu chưa nhập
    if not doctor_in.specialty and cchn_result.get("scope_of_practice"):
        doctor_in.specialty = str(cchn_result["scope_of_practice"])
    if not doctor_in.workplace and cchn_result.get("workplace"):
        doctor_in.workplace = str(cchn_result["workplace"])

    # Lưu tài khoản bác sĩ vào CSDL, rollback và trả 409 Conflict nếu IntegrityError do trùng số điện thoại hoặc CCHN.
    try:
        doctor_user = await crud_user.create(db, obj_in=doctor_in)
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Số điện thoại hoặc CCHN đã được đăng ký trong hệ thống.",
        ) from exc

    clear_verified_status(doctor_in.phone)
    return doctor_user


async def _record_login_background(
    user_id: UUID,
    client_ip: str,
    user_agent: str,
    client_location: Optional[str],
    user_name: str,
    user_role: str,
    client_platform: Optional[str] = None,
    device_name: Optional[str] = None,
):
    """Ghi nhận terminal, last_login_at và audit log chạy ngầm, không làm nghẽn quá trình đăng nhập."""
    async with AsyncSessionFactory() as session:
        # Ghi nhận thiết bị, last_login_at và audit log đăng nhập trong background session, rollback khi lỗi DB để không sập tác vụ nền.
        try:
            await crud_user_terminal.record_login(
                session,
                user_id=user_id,
                ip_address=client_ip,
                user_agent=user_agent,
                custom_device_name=device_name or client_platform,
                custom_location=client_location,
            )
            await session.execute(
                text("UPDATE users SET last_login_at = :now WHERE id = :uid"),
                {"now": datetime.now(timezone.utc), "uid": str(user_id)},
            )
            platform_desc = ""
            if client_platform == "DOCTOR_WEB":
                platform_desc = "Cổng Web Bác sĩ "
            elif client_platform == "WEB_ADMIN":
                platform_desc = "Cổng Web Admin "
            elif client_platform == "MOBILE_APP":
                platform_desc = "Ứng dụng Di động "

            await session.execute(
                text("""
                    INSERT INTO audit_logs (event, user_name, ip_address, severity, details)
                    VALUES ('ĐĂNG NHẬP THÀNH CÔNG', :u, :ip, 'low', :d)
                """),
                {
                    "u": f"{user_name} ({user_role})",
                    "ip": client_ip,
                    "d": f"Đăng nhập thành công {platform_desc}qua {user_agent[:40]}.",
                },
            )
            await session.commit()

            # Đồng bộ phiên vào Redis (TTL 24 giờ)
            try:
                from app.services.redis.redis_service import redis_service
                sess_id = f"sess-{str(user_id)[:8]}"
                role_label = (
                    "Quản trị viên"
                    if user_role == "admin"
                    else ("Bác sĩ chuyên khoa" if user_role == "doctor" else ("Chủ nhà (Owner)" if user_role == "owner" else "Người thân / Gia đình"))
                )
                device_desc = client_platform or (user_agent[:40] if user_agent else "Trình duyệt Web")
                await redis_service.record_session(
                    session_id=sess_id,
                    session_data={
                        "id": sess_id,
                        "user_id": str(user_id),
                        "user_name": f"{user_name}",
                        "role": role_label,
                        "ip_address": client_ip,
                        "device": device_desc,
                        "login_time": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                        "last_active": "Vừa xong",
                        "status": "active",
                    }
                )
            except Exception as r_err:
                logger.warning("[_record_login_background] Lỗi lưu session Redis: %s", r_err)
        except Exception as err:
            logger.warning("[_record_login_background] Lỗi ghi nhận nền: %s", err)
            await session.rollback()


async def _record_failed_login_background(
    event: str,
    user_name: str,
    client_ip: str,
    details: str,
    severity: str = "medium",
):
    """Ghi nhận audit log đăng nhập thất bại chạy ngầm, hỗ trợ gộp log chống flood DB khi bị brute-force."""
    async with AsyncSessionFactory() as session:
        # Ghi audit log đăng nhập thất bại và gộp log cùng IP trong 3 phút để chống flood bảng log khi bị brute-force.
        try:
            # Lớp 3: Giảm lượng log khi bị tấn công - Gộp log nếu cùng IP gửi yêu cầu thất bại liên tiếp trong 3 phút
            cutoff = datetime.now(timezone.utc) - timedelta(minutes=3)
            recent = await session.execute(
                text("""
                    SELECT id, details FROM audit_logs
                    WHERE ip_address = :ip AND (event ILIKE '%THẤT BẠI%' OR event ILIKE '%TỰ ĐỘNG KHÓA%')
                      AND timestamp >= :cutoff
                    ORDER BY timestamp DESC LIMIT 1
                """),
                {"ip": client_ip, "cutoff": cutoff}
            )
            row = recent.fetchone()
            if row and ("thất bại" in row[1].lower() or "sai mật khẩu" in row[1].lower()) and severity != "critical":
                # Đã có log thất bại gần đây từ IP này -> Cập nhật log gần nhất thay vì spam dòng mới
                await session.execute(
                    text("""
                        UPDATE audit_logs
                        SET timestamp = CURRENT_TIMESTAMP,
                            details = :details,
                            severity = 'high'
                        WHERE id = :id
                    """),
                    {
                        "id": row[0],
                        "details": f"{row[1]} | Cảnh báo: Tiếp tục gửi yêu cầu thất bại lúc {datetime.now(timezone.utc).strftime('%H:%M:%S')}.",
                    }
                )
            else:
                await session.execute(
                    text("""
                        INSERT INTO audit_logs (event, user_name, ip_address, severity, details)
                        VALUES (:event, :user_name, :ip, :severity, :details)
                    """),
                    {
                        "event": event,
                        "user_name": user_name,
                        "ip": client_ip,
                        "severity": severity,
                        "details": details,
                    }
                )
            await session.commit()
        except Exception as err:
            logger.warning("[_record_failed_login_background] Lỗi ghi audit log thất bại: %s", err)
            await session.rollback()


# Schema Pydantic xác thực đăng nhập hai lớp với token 2FA và mã OTP
class Login2FAVerifyRequest(BaseModel):
    two_factor_token: str
    otp_code: str
    phone: Optional[str] = None


# Schema Pydantic chứa two_factor_token để yêu cầu gửi lại mã OTP 2FA
class Login2FAResendRequest(BaseModel):
    two_factor_token: str


# Hàm bất đồng bộ truy vấn người dùng cùng thông tin nhà, quyền và camera
async def _fetch_user_and_house_row(
    db: AsyncSession,
    user_id: Optional[UUID] = None,
    phone_variants: Optional[list[str]] = None,
    is_admin_alias: bool = False,
):
    from app.models.house import House, HouseMember
    from app.models.device import Device
    from sqlalchemy import func, and_, or_, select, cast, String, literal

    # Xây dựng điều kiện lọc: ưu tiên tìm theo UUID (bước 2FA), hoặc khớp SĐT đa biến thể / alias tài khoản admin.
    where_clause = (
        (User.id == user_id)
        if user_id is not None
        else or_(
            User.phone.in_(phone_variants or []),
            (User.phone == "Admin123") if is_admin_alias else literal(False),
            (User.role == "admin") if is_admin_alias else literal(False),
        )
    )

    # Truy vấn gộp 1 lần duy nhất (1 SQL roundtrip) lấy User + Nhà + Quyền thành viên ACTIVE + số thiết bị + camera mặc định.
    stmt = (
        select(
            User,
            House.id.label("house_id"),
            House.name.label("house_name"),
            House.owner_id.label("house_owner_id"),
            HouseMember.role_in_house.label("m_role"),
            HouseMember.can_view_health.label("m_health"),
            HouseMember.can_view_camera.label("m_cam"),
            HouseMember.can_handle_emergency.label("m_sos"),
            HouseMember.can_manage_devices.label("m_dev"),
            HouseMember.can_manage_records.label("m_rec"),
            select(func.count(Device.id)).where(Device.house_id == House.id).scalar_subquery().label("dev_count"),
            select(cast(Device.id, String)).where(and_(Device.house_id == House.id, Device.device_type == "CAMERA")).limit(1).scalar_subquery().label("cam_id"),
            select(Device.name).where(and_(Device.house_id == House.id, Device.device_type == "CAMERA")).limit(1).scalar_subquery().label("cam_name"),
        )
        .outerjoin(
            HouseMember,
            and_(
                HouseMember.user_id == User.id,
                HouseMember.status == "ACTIVE",
            ),
        )
        .outerjoin(
            House,
            or_(
                House.id == HouseMember.house_id,
                House.owner_id == User.id,
            ),
        )
        .where(where_clause)
        # Ưu tiên chọn căn nhà mà user là Chủ hộ (owner_id == user.id) nếu tham gia nhiều nhà.
        .order_by((House.owner_id == User.id).desc().nullslast())
        .limit(1)
    )
    res = await db.execute(stmt)
    return res.first()


# Hàm tạo token đăng nhập thành công kèm quyền hộ gia đình và audit log
def _build_login_success_token(
    user: User,
    row: Any,
    request: Request,
    background_tasks: BackgroundTasks,
) -> Token:
    client_ip = request.client.host if request.client else "127.0.0.1"
    user_agent = request.headers.get("user-agent", "")
    user_id = user.id
    user_name: str = user.full_name or user.phone or "unknown"
    user_role: str = user.role or "user"

    # Lấy vị trí client
    client_location = request.headers.get("x-client-location")
    if client_location:
        # Giải mã URL cho header x-client-location, bỏ qua ngoại lệ để fallback giữ nguyên chuỗi vị trí gốc.
        try:
            from urllib.parse import unquote
            client_location = unquote(client_location).strip()
        except Exception:
            pass

    # Ghi nhận terminal, last_login_at và audit log chạy ngầm (Non-blocking)
    client_platform = request.headers.get("x-client-platform")
    raw_dev_name = request.headers.get("x-device-name")
    decoded_dev_name = None
    if raw_dev_name:
        # Giải mã URL cho header x-device-name, fallback về chuỗi gốc đã trim nếu decode gặp ký tự lỗi.
        try:
            from urllib.parse import unquote
            decoded_dev_name = unquote(raw_dev_name).strip()
        except Exception:
            decoded_dev_name = raw_dev_name.strip()
    background_tasks.add_task(
        _record_login_background,
        user_id=user.id,
        client_ip=client_ip,
        user_agent=user_agent,
        client_location=client_location,
        user_name=user_name,
        user_role=user_role,
        client_platform=client_platform,
        device_name=decoded_dev_name,
    )

    # Xây dựng UserOut kèm quyền hạn trực tiếp trong response để Frontend nhận diện ngay tức thì
    user_out = UserOut.model_validate(user)
    h_id = row.house_id
    h_name = row.house_name
    h_owner_id = row.house_owner_id
    m_role = row.m_role
    m_health = row.m_health
    m_cam = row.m_cam
    m_sos = row.m_sos
    m_dev = row.m_dev
    m_rec = row.m_rec
    dev_count = int(row.dev_count or 0)

    if h_id:
        # Đã có căn nhà: tổng hợp quyền chi tiết (Chủ hộ mặc định có toàn quyền; Thành viên/Bác sĩ lấy theo bản ghi HouseMember).
        is_owner = (h_owner_id == user.id) or (user.role in ("admin", "owner"))
        role_in_house = "OWNER" if is_owner else (m_role or "MEMBER")
        can_cam = is_owner or (bool(m_cam) if m_cam is not None else True)
        user_out.has_house = True
        user_out.household_id = h_id
        user_out.assigned_house = h_name
        user_out.is_owner = is_owner
        user_out.role_in_house = role_in_house
        user_out.can_view_health = is_owner or (bool(m_health) if m_health is not None else True)
        user_out.can_view_camera = can_cam
        user_out.can_handle_emergency = is_owner or (bool(m_sos) if m_sos is not None else True)
        user_out.can_manage_devices = is_owner or bool(m_dev)
        user_out.can_manage_records = is_owner or bool(m_rec)
        user_out.device_count = dev_count
        user_out.has_devices = dev_count > 0
        user_out.role_title = "Chủ hộ" if is_owner else ("Bác sĩ" if user.role == "doctor" else "Thành viên")
        if can_cam and row.cam_id:
            user_out.default_camera_id = str(row.cam_id)
            user_out.default_camera_name = str(row.cam_name or "Camera AI")
    else:
        # Tài khoản mới chưa thuộc căn nhà nào: tạm bật can_manage_devices=True để user có thể khởi tạo nhà/thiết bị lần đầu.
        user_out.has_house = False
        user_out.household_id = None
        user_out.assigned_house = None
        user_out.is_owner = False
        user_out.role_in_house = "NEW_USER"
        user_out.can_view_health = False
        user_out.can_view_camera = False
        user_out.can_handle_emergency = False
        user_out.can_manage_devices = True
        user_out.can_manage_records = False
        user_out.device_count = 0
        user_out.has_devices = False
        user_out.role_title = "Tài khoản mới"

    # Nhúng token_version vào cả access_token và refresh_token để hỗ trợ thu hồi toàn bộ phiên cũ khi cần.
    user_token_version = getattr(user, "token_version", 1)
    return Token(
        access_token=create_access_token(subject=user_id, token_version=user_token_version),
        refresh_token=create_refresh_token(subject=user_id, token_version=user_token_version),
        token_type="bearer",
        user=user_out,
        requires_2fa=False,
    )


@router.post("/login", response_model=Token)
async def login(
    request: Request,
    background_tasks: BackgroundTasks,
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: AsyncSession = Depends(get_db),
):
    """
    Đăng nhập hệ thống bằng Số điện thoại + Mật khẩu.
    Tối ưu siêu tốc độ (1 SQL Query duy nhất): Lấy User + Căn nhà + Vai trò + Toàn bộ quyền hạn + Số lượng thiết bị
    trong 1 network roundtrip duy nhất. Xác định ngay là Chủ hộ, Thành viên hay Tài khoản mới.
    Hỗ trợ luồng Xác minh 2 bước (2FA): Yêu cầu OTP khi tài khoản đã bật tính năng này.
    """
    # Sinh mọi biến thể SĐT (+84, 0, bỏ đầu, 84) để khớp cả dữ liệu cũ/mới; đồng thời nhận diện alias đăng nhập Admin.
    clean_phone = (form_data.username or "").strip()
    normalized = normalize_phone(clean_phone)
    phone_variants = [clean_phone, normalized]
    if normalized.startswith("+84"):
        phone_variants.extend(["0" + normalized[3:], normalized[3:], "84" + normalized[3:]])
    elif clean_phone.startswith("0"):
        phone_variants.extend(["+84" + clean_phone[1:], clean_phone[1:], "84" + clean_phone[1:]])
    phone_variants = list(set(phone_variants))

    is_admin_alias = clean_phone.lower() in ("admin123", "admin", "root")

    client_ip = get_client_ip(request)

    # Truy vấn user và thông tin nhà khi đăng nhập, ghi audit log ngầm và báo 401 nếu sai tài khoản.
    try:
        row = await _fetch_user_and_house_row(db, phone_variants=phone_variants, is_admin_alias=is_admin_alias)
        # Chống User Enumeration: SĐT chưa tồn tại vẫn trả cùng mã 401 và thông báo chung giống sai mật khẩu.
        if not row:
            asyncio.create_task(_record_failed_login_background(
                event="ĐĂNG NHẬP THẤT BẠI: Số điện thoại không tồn tại",
                user_name=clean_phone,
                client_ip=client_ip,
                details=f"Đăng nhập thất bại với số điện thoại [{clean_phone}] chưa đăng ký trong hệ thống.",
                severity="medium",
            ))
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Số điện thoại hoặc mật khẩu không chính xác.",
            )

        user: User = row[0]
        if not user or not user.hashed_password:
            asyncio.create_task(_record_failed_login_background(
                event="ĐĂNG NHẬP THẤT BẠI: Chưa có mật khẩu",
                user_name=clean_phone,
                client_ip=client_ip,
                details=f"Tài khoản [{clean_phone}] chưa thiết lập mật khẩu truy cập.",
                severity="medium",
            ))
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Số điện thoại hoặc mật khẩu không chính xác.",
            )

        now = datetime.now(timezone.utc)

        # Kiểm tra tự hết hạn khóa tự động (10 phút)
        if getattr(user, "status", "active") == "locked_auto":
            # Từ chối đăng nhập bằng HTTP 403 và ghi nhật ký khi tài khoản vẫn đang bị khóa tạm thời
            if user.lock_until and user.lock_until > now:
                mins_left = max(1, math.ceil((user.lock_until - now).total_seconds() / 60))
                asyncio.create_task(_record_failed_login_background(
                    event="TỪ CHỐI ĐĂNG NHẬP: Tài khoản đang bị khóa tạm thời",
                    user_name=f"{user.full_name or user.phone} ({user.role})",
                    client_ip=client_ip,
                    details=f"Tài khoản đang bị tạm khóa (còn {mins_left} phút) do nhập sai mật khẩu nhiều lần.",
                    severity="high",
                ))
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=(
                        f"Tài khoản bị tạm khóa tự động còn {mins_left} phút "
                        f"do nhập sai mật khẩu quá {settings.AUTO_LOCK_MAX_FAILED_ATTEMPTS} lần."
                    ),
                )
            else:
                # Đã hết thời gian khóa tự động 10 phút -> tự động mở khóa và reset bộ đếm sai mật khẩu trước khi xác thực tiếp.
                user.status = "active"
                user.is_active = True
                user.lock_reason = None
                user.lock_until = None
                user.locked_at = None
                user.failed_login_attempts = 0
                db.add(user)
                await db.commit()
                await _safe_refresh(db, user)

        # Chặn tài khoản đang bị vô hiệu hóa / Admin khóa vĩnh viễn bằng mã 403 Forbidden kèm lý do khóa.
        if not user.is_active:
            asyncio.create_task(_record_failed_login_background(
                event="TỪ CHỐI ĐĂNG NHẬP: Tài khoản bị khóa an ninh",
                user_name=f"{user.full_name or user.phone} ({user.role})",
                client_ip=client_ip,
                details=f"Đăng nhập bị từ chối. Lý do: {user.lock_reason or 'Vi phạm chính sách'}.",
                severity="high",
            ))
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Tài khoản đã bị khóa. Lý do: {user.lock_reason or 'Vi phạm chính sách'}.",
            )

        # Kiểm tra mật khẩu qua threadpool, tăng bộ đếm sai, khóa 10 phút trả 403 nếu vượt ngưỡng hoặc trả 401.
        if not await run_in_threadpool(verify_password, form_data.password, user.hashed_password):
            # Tăng và lưu số lần nhập sai mật khẩu trực tiếp vào DB
            fail_count = int(getattr(user, "failed_login_attempts", 0) or 0) + 1
            user.failed_login_attempts = fail_count
            max_attempts = settings.AUTO_LOCK_MAX_FAILED_ATTEMPTS
            lock_minutes = settings.AUTO_LOCK_MINUTES

            # Khóa tự động 10 phút khi nhập sai đủ 5 lần
            if fail_count >= max_attempts:
                user.status = "locked_auto"
                user.is_active = False
                user.locked_at = now
                user.lock_until = now + timedelta(minutes=lock_minutes)
                user.lock_reason = (
                    f"Tự động khóa {lock_minutes} phút do nhập sai mật khẩu {fail_count} lần liên tiếp"
                )
                db.add(user)
                await db.commit()
                await _safe_refresh(db, user)
                asyncio.create_task(_record_failed_login_background(
                    event="TỰ ĐỘNG KHÓA TÀI KHOẢN (BRUTE-FORCE)",
                    user_name=f"{user.full_name or user.phone} ({user.role})",
                    client_ip=client_ip,
                    details=f"Đã tạm khóa tài khoản {lock_minutes} phút do nhập sai mật khẩu {fail_count} lần liên tiếp.",
                    severity="critical",
                ))
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=(
                        f"Tài khoản đã bị tạm khóa tự động {lock_minutes} phút "
                        f"do nhập sai mật khẩu quá {max_attempts} lần."
                    ),
                )

            db.add(user)
            await db.commit()
            await _safe_refresh(db, user)
            remaining = max(1, max_attempts - fail_count)
            asyncio.create_task(_record_failed_login_background(
                event="ĐĂNG NHẬP THẤT BẠI: Sai mật khẩu",
                user_name=f"{user.full_name or user.phone} ({user.role})",
                client_ip=client_ip,
                details=f"Nhập sai mật khẩu (Lần {fail_count}/{max_attempts}).",
                severity="medium",
            ))
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Số điện thoại hoặc mật khẩu không chính xác.",
            )

        # Đăng nhập đúng mật khẩu -> reset bộ đếm sai mật khẩu về 0
        if int(getattr(user, "failed_login_attempts", 0) or 0) > 0:
            user.failed_login_attempts = 0
            db.add(user)
            await db.commit()
            await _safe_refresh(db, user)

        # KIỂM TRA LUỒNG XÁC MINH 2 BƯỚC (2FA QUA SMS OTP)
        if getattr(user, "two_factor_enabled", False) and user.phone:
            # Gửi mã OTP xác thực đăng nhập qua SMS (chặn ngay nếu OTP đang bị khóa 10 phút)
            try:
                await run_in_threadpool(send_otp, user.phone, "login_2fa")
            except OTPLockoutError as otp_lock_err:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=str(otp_lock_err),
                ) from otp_lock_err
            except Exception as otp_err:
                logger.warning("[login 2FA] Không thể gửi OTP SMS: %s", otp_err)

            # Cấp JWT tạm thời (2fa_pre_auth, hạn 5 phút), chưa phát hành access/refresh token thật cho tới khi xác thực OTP.
            pre_auth_token = jwt.encode(
                {
                    "sub": str(user.id),
                    "phone": user.phone,
                    "type": "2fa_pre_auth",
                    "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
                },
                settings.SECRET_KEY,
                algorithm="HS256",
            )
            return Token(
                access_token="",
                refresh_token="",
                token_type="bearer",
                requires_2fa=True,
                two_factor_token=pre_auth_token,
                user=None,
            )

        return _build_login_success_token(user, row, request, background_tasks)

    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("[login] Unhandled crash: %s", exc)
        raise HTTPException(
            status_code=500,
            detail=f"Lỗi hệ thống khi đăng nhập: {str(exc)}"
        )


@router.post("/login/verify-2fa", response_model=Token)
async def verify_login_2fa(
    request: Request,
    payload: Login2FAVerifyRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
):
    """
    Bước 2 Đăng nhập: Xác thực mã OTP 2FA để hoàn tất đăng nhập sau khi nhập đúng mật khẩu.
    """
    # Giải mã JWT 2fa_pre_auth ở bước xác thực 2FA, báo 400 nếu token hết hạn hoặc sai cấu trúc.
    try:
        decoded = jwt.decode(
            payload.two_factor_token,
            settings.SECRET_KEY,
            algorithms=["HS256"],
        )
        # Từ chối token 2FA bằng 400 Bad Request nếu claim type không phải là 2fa_pre_auth.
        if decoded.get("type") != "2fa_pre_auth":
            raise HTTPException(status_code=400, detail="Mã phiên xác thực 2 bước không hợp lệ.")
        uid_str = decoded.get("sub")
        phone_in_token = decoded.get("phone")
        # Từ chối phiên 2FA bằng 400 Bad Request nếu payload token thiếu user_id hoặc số điện thoại.
        if not uid_str or not phone_in_token:
            raise HTTPException(status_code=400, detail="Phiên xác thực thiếu thông tin tài khoản.")
        user_id = UUID(uid_str)
    except (JWTError, ValueError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Phiên xác thực 2 bước đã hết hạn. Vui lòng đăng nhập lại.",
        )

    # Xác thực mã OTP qua otp_service (bắt buộc nhập mã mới cho 2FA, khóa 10 phút nếu sai 5 lần)
    await _verify_otp_or_raise(phone_in_token, payload.otp_code, allow_recent_verified=False)

    row = await _fetch_user_and_house_row(db, user_id=user_id)
    # Trả 404 Not Found khi tài khoản tương ứng với phiên xác thực 2FA không còn tồn tại.
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy tài khoản người dùng.")

    user: User = row[0]
    # Chặn hoàn tất đăng nhập 2FA bằng 403 Forbidden nếu tài khoản đang bị khóa an ninh.
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Tài khoản đã bị khóa. Lý do: {user.lock_reason or 'Vi phạm chính sách'}.",
        )

    return _build_login_success_token(user, row, request, background_tasks)


@router.post("/login/resend-2fa")
async def resend_login_2fa_otp(
    payload: Login2FAResendRequest,
):
    """Gửi lại mã OTP xác thực 2FA khi đăng nhập."""
    # Giải mã token 2fa_pre_auth khi gửi lại OTP, báo 400 Bad Request nếu phiên không hợp lệ hoặc hết hạn.
    try:
        decoded = jwt.decode(
            payload.two_factor_token,
            settings.SECRET_KEY,
            algorithms=["HS256"],
        )
        # Chặn token sai mục đích không phải loại pre-auth 2FA bằng lỗi HTTP 400 khi gửi lại mã OTP
        if decoded.get("type") != "2fa_pre_auth":
            raise HTTPException(status_code=400, detail="Mã phiên không hợp lệ.")
        phone = decoded.get("phone")
        # Từ chối token phiên 2FA thiếu số điện thoại với HTTP 400 để tránh gửi lại OTP nhầm đích
        if not phone:
            raise HTTPException(status_code=400, detail="Mã phiên không hợp lệ.")
    except (JWTError, ValueError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.",
        )

    # Gửi lại SMS OTP 2FA trong threadpool và bắt RuntimeError để trả 429 hoặc 500 khi nghẽn gửi tin.
    try:
        await run_in_threadpool(send_otp, phone, "login_2fa")
    except RuntimeError as exc:
        raise _handle_send_otp_runtime_error(exc, "Không thể gửi lại mã xác minh SMS.") from exc

    return {"message": "Mã xác minh mới đã được gửi qua SMS."}


# Schema Pydantic chứa refresh_token để yêu cầu cấp mới Access Token
class RefreshTokenRequest(BaseModel):
    refresh_token: str


@router.post("/refresh", response_model=Token)
async def refresh_token(
    payload: RefreshTokenRequest,
    db: AsyncSession = Depends(get_db),
):
    """Làm mới Access Token từ Refresh Token hợp lệ."""
    # Giải mã refresh_token và từ chối bằng 401 Unauthorized nếu thiếu sub hoặc sai loại refresh.
    try:
        decoded = jwt.decode(
            payload.refresh_token,
            settings.SECRET_KEY,
            algorithms=["HS256"],
        )
        sub = decoded.get("sub")
        # Chặn access token hoặc token thiếu định danh người dùng bằng lỗi HTTP 401 khi làm mới phiên
        if not sub or decoded.get("type") != "refresh":
            raise HTTPException(status_code=401, detail="Refresh token không hợp lệ")
        uid = UUID(sub)
    except (JWTError, ValueError):
        raise HTTPException(status_code=401, detail="Refresh token không hợp lệ hoặc đã hết hạn")

    user = await crud_user.get(db, user_id=uid)
    # Chặn cấp lại access token bằng 401 nếu tài khoản không tồn tại hoặc đã bị khóa.
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Người dùng không tồn tại hoặc đã bị khóa")

    return Token(
        access_token=create_access_token(subject=user.id),
        refresh_token=create_refresh_token(subject=user.id),
        token_type="bearer",
    )


@router.get("/me", response_model=UserOut)
async def get_current_auth_user(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy thông tin người dùng đang đăng nhập kèm phân quyền nhà."""
    from app.crud.crud_house import crud_house
    user_out = UserOut.model_validate(current_user)
    # Lấy nhà mặc định và phân quyền cho API /me, bắt ngoại lệ để tránh làm lỗi toàn bộ response thông tin user.
    try:
        house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
        if house:
            perms = await crud_house.get_user_permissions(db, house=house, user=current_user)
            user_out.has_house = True
            user_out.household_id = house.id
            user_out.assigned_house = house.name
            user_out.is_owner = perms.get("is_owner", False)
            user_out.role_in_house = perms.get("role_in_house", "MEMBER")
            user_out.can_view_health = perms.get("can_view_health", True)
            user_out.can_view_camera = perms.get("can_view_camera", True)
            user_out.can_handle_emergency = perms.get("can_handle_emergency", True)
            user_out.can_manage_devices = perms.get("can_manage_devices", False)
            user_out.can_manage_records = perms.get("can_manage_records", False)
            user_out.role_title = "Chủ hộ" if user_out.is_owner else ("Bác sĩ" if current_user.role == "doctor" else "Thành viên")
        else:
            user_out.has_house = False
            user_out.household_id = None
            user_out.assigned_house = None
            user_out.is_owner = False
            user_out.role_in_house = "NONE"
            user_out.can_view_health = False
            user_out.can_view_camera = False
            user_out.can_handle_emergency = False
            user_out.can_manage_devices = False
            user_out.can_manage_records = False
            user_out.role_title = "Tài khoản mới"
    except Exception as err:
        logger.warning("[get_current_auth_user] Tra cứu quyền hạn nhà: %s", err)

    return user_out


# ==============================================================================
# QUẢN LÝ ĐẦU CUỐI (TERMINALS) & LỊCH SỬ ĐĂNG NHẬP (LOGIN HISTORY)
# ==============================================================================

@router.get("/devices", response_model=list[UserTerminalOut])
@router.get("/terminals", response_model=list[UserTerminalOut])
async def get_user_devices(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy danh sách thiết bị đầu cuối của người dùng hiện tại."""
    client_ip = request.client.host if request.client else "127.0.0.1"
    user_agent = request.headers.get("user-agent", "")
    client_location = request.headers.get("x-client-location")
    if client_location:
        # Giải mã URL header vị trí thiết bị và bỏ qua lỗi giải mã để không làm gián đoạn tải danh sách
        try:
            from urllib.parse import unquote
            client_location = unquote(client_location).strip()
        except Exception:
            pass
    raw_dev_name = request.headers.get("x-device-name")
    decoded_dev_name = None
    if raw_dev_name:
        # Giải mã URL tên thiết bị từ header và giữ nguyên chuỗi gốc đã cắt khoảng trắng nếu giải mã lỗi
        try:
            from urllib.parse import unquote
            decoded_dev_name = unquote(raw_dev_name).strip()
        except Exception:
            decoded_dev_name = raw_dev_name.strip()
    return await crud_user_terminal.get_terminals_for_user(
        db,
        user=current_user,
        current_ip=client_ip,
        current_user_agent=user_agent,
        custom_location=client_location,
        custom_device_name=decoded_dev_name or request.headers.get("x-client-platform"),
    )


@router.delete("/devices/{device_id}")
@router.delete("/terminals/{device_id}")
async def delete_user_device(
    device_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Xóa / thu hồi thiết bị đầu cuối khỏi tài khoản."""
    # Ép kiểu UUID cho device_id cần xóa, trả 400 Bad Request nếu chuỗi ID sai định dạng.
    try:
        d_uuid = UUID(device_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="ID thiết bị không hợp lệ")

    deleted = await crud_user_terminal.delete_terminal(db, user_id=current_user.id, terminal_id=d_uuid)
    # Trả 404 Not Found khi thiết bị không tồn tại hoặc không thuộc quyền sở hữu của người dùng hiện tại.
    if not deleted:
        raise HTTPException(status_code=404, detail="Không tìm thấy thiết bị hoặc không thuộc tài khoản của bạn")

    await db.commit()
    return {"message": "Đã xóa thiết bị thành công", "device_id": device_id}


@router.get("/login-history", response_model=list[UserLoginHistoryOut])
async def get_user_login_history(
    limit: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy danh sách lịch sử đăng nhập của người dùng."""
    return await crud_user_terminal.get_login_history_for_user(
        db, user=current_user, limit=limit
    )


# Schema Pydantic chứa tên người dùng và vai trò tùy chọn khi đăng xuất.
class LogoutPayload(BaseModel):
    user_name: Optional[str] = None
    role: Optional[str] = None


@router.post("/logout", summary="Đăng xuất và ghi nhận nhật ký kiểm toán")
async def logout(
    request: Request,
    payload: Optional[LogoutPayload] = None,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Ghi nhận sự kiện ĐĂNG XUẤT vào System Audit Logs."""
    # Xác định tên hiển thị cho Audit Log (ưu tiên user đã xác thực, sau đó payload từ frontend hoặc ẩn danh).
    if current_user:
        u_name = f"{current_user.full_name} ({current_user.role})"
    elif payload and payload.user_name:
        role_label = f" ({payload.role})" if payload.role else ""
        u_name = f"{payload.user_name}{role_label}"
    else:
        u_name = "Người dùng ẩn danh"

    client_ip = get_client_ip(request)
    user_agent = get_user_agent(request)
    client_platform = request.headers.get("x-client-platform")

    platform_desc = ""
    if client_platform == "DOCTOR_WEB":
        platform_desc = "Cổng Web Bác sĩ "
    elif client_platform == "WEB_ADMIN":
        platform_desc = "Cổng Web Admin "
    elif client_platform == "MOBILE_APP":
        platform_desc = "Ứng dụng Di động "

    # Ghi lại sự kiện đăng xuất kèm nền tảng (DOCTOR_WEB / WEB_ADMIN / MOBILE_APP) vào bảng audit_logs.
    await record_audit_log(
        db=db,
        event="ĐĂNG XUẤT",
        user_name=u_name,
        details=f"Đăng xuất khỏi {platform_desc or 'hệ thống '}qua {user_agent}.",
        severity="low",
        ip_address=client_ip,
    )

    return {"message": "Đăng xuất thành công"}

