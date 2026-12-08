"""
security.py
JWT Authentication & Password hashing utilities.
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
    """Hash mật khẩu với bcrypt."""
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

    """Xác minh mật khẩu so với hash đã lưu."""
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
    """
    Tạo JWT Access Token.

    Args:
        subject: User ID hoặc username (sẽ lưu vào 'sub' claim)
        expires_delta: Thời gian hết hạn (mặc định từ settings)
        token_version: Phiên bản token để vô hiệu hóa khi thu hồi phiên

    Returns:
        Encoded JWT string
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
    """Tạo JWT Refresh Token với thời gian hết hạn dài hơn."""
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
    """
    Giải mã JWT Token.

    Raises:
        JWTError: Nếu token không hợp lệ hoặc hết hạn
    """
    return cast(
        dict[str, Any],
        jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM]),
    )
