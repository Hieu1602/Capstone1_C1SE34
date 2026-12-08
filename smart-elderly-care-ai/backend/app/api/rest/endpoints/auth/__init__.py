"""auth package – Xác thực OTP / mật khẩu, token và phiên đăng nhập."""

from app.api.rest.endpoints.auth.auth import router as auth_router

__all__ = ["auth_router"]
