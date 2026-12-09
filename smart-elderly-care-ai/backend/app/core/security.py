"""
TỔNG QUAN FILE: security.py (core)
- Vai trò: Cung cấp các hàm băm/kiểm tra mật khẩu (`bcrypt`/`passlib`) và tạo/giải mã JWT Access Token, Refresh Token.
- Ai gọi / Nơi sử dụng: Các endpoint xác thực (`auth.py`), dependency kiểm tra token (`deps.py`) và module quản lý người dùng.
- Luồng dữ liệu: Mật khẩu thô -> `hash_password` lưu hash vào DB -> đăng nhập gọi `verify_password` -> cấp JWT kèm `sub` và `token_version` qua `create_access_token` / `create_refresh_token`.
"""

from datetime import datetime, timedelta, timezone
from typing import Any, Optional, cast

import bcrypt
if not hasattr(bcrypt, "__about__"):
    setattr(bcrypt, "__about__", type("about", (), {"__version__": getattr(bcrypt, "__version__", "4.0.1")}))

from jose import JWTError, jwt
from passlib.context import CryptContext

from app.core.config import settings

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


# ---------------------------------------------------------------------------
# Password Hashing
# ---------------------------------------------------------------------------

def hash_password(plain_password: str) -> str:
    """Băm mật khẩu dạng chữ thuần sang chuỗi bcrypt an toàn để lưu trữ vào CSDL.

    Tham số:
        plain_password: Mật khẩu gốc người dùng nhập.
    Trả về:
        Chuỗi mật khẩu đã băm (hashed string).
    """
    # Băm mật khẩu bằng passlib và fallback sang thư viện bcrypt trực tiếp nếu pwd_context gặp lỗi tương thích
    try:
        return pwd_context.hash(plain_password)
    except Exception:
        import bcrypt
        pwd_bytes = plain_password.encode("utf-8")
        salt = bcrypt.gensalt()
        return bcrypt.hashpw(pwd_bytes, salt).decode("utf-8")


get_password_hash = hash_password


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Đối chiếu mật khẩu người dùng nhập với chuỗi hash bcrypt đã lưu trong CSDL.

    Tham số:
        plain_password: Mật khẩu cần kiểm tra.
        hashed_password: Chuỗi băm lưu trong CSDL.
    Trả về:
        `True` nếu khớp, `False` nếu sai hoặc chuỗi hash không hợp lệ.
    """
    # Kiểm tra mật khẩu qua passlib và fallback sang bcrypt.checkpw khi gặp ngoại lệ tương thích hash
    try:
        return pwd_context.verify(plain_password, hashed_password)
    except Exception:
        # Đối chiếu mật khẩu với mã băm bằng bcrypt và trả về False nếu định dạng hash lỗi tránh crash
        try:
            import bcrypt
            pwd_bytes = plain_password.encode("utf-8")
            hash_bytes = hashed_password.encode("utf-8")
            return bcrypt.checkpw(pwd_bytes, hash_bytes)
        except Exception:
            return False


# ---------------------------------------------------------------------------
# JWT Tokens
# ---------------------------------------------------------------------------

def create_access_token(
    subject: Any,
    expires_delta: Optional[timedelta] = None,
    token_version: int = 1,
) -> str:
    """Tạo JWT Access Token chứa định danh người dùng (`sub`) và phiên bản thu hồi token (`token_version`).

    Tham số:
        subject: ID người dùng hoặc username.
        expires_delta: Khoảng thời gian hết hạn tùy chỉnh (mặc định đọc `ACCESS_TOKEN_EXPIRE_MINUTES`).
        token_version: Số phiên bản token để vô hiệu hóa các phiên cũ khi đổi mật khẩu/thu hồi quyền.
    Trả về:
        Chuỗi JWT Access Token đã ký bằng `SECRET_KEY`.
    """
    expire = datetime.now(timezone.utc) + (
        expires_delta
        or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    payload = {
        "sub": str(subject),
        "exp": expire,
        "iat": datetime.now(timezone.utc),
        "type": "access",
        "token_version": token_version,
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def create_refresh_token(subject: Any, token_version: int = 1) -> str:
    """Tạo JWT Refresh Token dài hạn dùng để xin cấp lại Access Token mới.

    Tham số:
        subject: ID người dùng.
        token_version: Phiên bản token hiện tại của tài khoản.
    Trả về:
        Chuỗi JWT Refresh Token đã ký.
    """
    expire = datetime.now(timezone.utc) + timedelta(
        days=settings.REFRESH_TOKEN_EXPIRE_DAYS
    )
    payload = {
        "sub": str(subject),
        "exp": expire,
        "iat": datetime.now(timezone.utc),
        "type": "refresh",
        "token_version": token_version,
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def decode_token(token: str) -> dict[str, Any]:
    """Giải mã và xác thực chữ ký, hạn dùng của JWT Token bằng `SECRET_KEY`.

    Tham số:
        token: Chuỗi JWT nhận từ header hoặc request.
    Trả về:
        Payload dạng dict chứa `sub`, `type`, `exp`, `token_version`.
    Ngoại lệ:
        JWTError: Khi token sai chữ ký, sai định dạng hoặc đã hết hạn.
    """
    return cast(
        dict[str, Any],
        jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM]),
    )
