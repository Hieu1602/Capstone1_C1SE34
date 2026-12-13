"""
TỔNG QUAN FILE: deps.py (backend/app/api/deps.py)
- Vai trò: Chứa các FastAPI Dependency dùng chung để xác thực JWT Bearer token, kiểm tra trạng thái tài khoản
  (đang khóa tự động, bị admin khóa, thu hồi phiên qua `token_version`) và kiểm tra quyền Quản trị viên.
- Ai gọi: Hầu hết mọi endpoint cần bảo vệ trong `backend/app/api/rest/endpoints/` thông qua `Depends(...)`.
- Luồng xử lý chính: Lấy Bearer token -> giải mã JWT -> tải `User` từ DB -> kiểm tra `token_version` & `status`
  -> tự động mở khóa nếu hết hạn khóa tự động -> trả về đối tượng `User` hoặc ném HTTP 401/403.
"""

from uuid import UUID

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import decode_token
from app.crud.crud_user import crud_user
from app.models.user import User

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login")


async def get_current_user(
    request: Request,
    token: str = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Xác thực JWT Access Token bắt buộc và trả về entity `User` đang đăng nhập.

    - request: FastAPI `Request` hiện tại (dùng để gắn ngôn ngữ ưa thích nếu thiếu header `Accept-Language`).
    - token: Chuỗi JWT Bearer trích từ header `Authorization`.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Đối tượng `User` hợp lệ và đang hoạt động; ném HTTP 401 nếu token lỗi/thu hồi hoặc HTTP 403 nếu tài khoản bị khóa.
    """
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Không thể xác thực thông tin đăng nhập.",
        headers={"WWW-Authenticate": "Bearer"},
    )

    # Giải mã JWT access token và ép kiểu UUID, ném 401 Unauthorized nếu token giả mạo hoặc sai định dạng.
    try:
        payload = decode_token(token)
        user_id_str: str | None = payload.get("sub")
        token_type: str | None = payload.get("type")
        # Kiểm tra token có chứa sub và đúng loại access, ném 401 nếu là refresh hoặc token sai loại.
        if user_id_str is None or token_type != "access":
            raise credentials_exception
        user_id = UUID(user_id_str)
    except (JWTError, ValueError):
        raise credentials_exception

    user = await crud_user.get(db, user_id=user_id)
    # Từ chối bằng 401 Unauthorized khi không tìm thấy người dùng tương ứng trong CSDL.
    if not user:
        raise credentials_exception

    # Kiểm tra token_version (thu hồi phiên đăng nhập khi Admin thu hồi hoặc đổi quyền)
    token_ver = payload.get("token_version")
    # Chặn token cũ bằng 401 khi token_version nhỏ hơn phiên bản hiện tại do Admin thu hồi phiên.
    if token_ver is not None and token_ver < getattr(user, "token_version", 1):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Phiên đăng nhập đã bị thu hồi bởi Quản trị viên. Vui lòng đăng nhập lại.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Kiểm tra trạng thái khóa tự động (tự hết hạn sau 15-30 phút không cần Admin)
    if getattr(user, "status", "active") == "locked_auto":
        from datetime import datetime, timezone
        now = datetime.now(timezone.utc)
        # Tự động mở khóa tài khoản và đặt lại bộ đếm sai mật khẩu khi đã quá thời hạn lock_until.
        if user.lock_until and user.lock_until <= now:
            user.status = "active"
            user.is_active = True
            user.lock_reason = None
            user.lock_until = None
            user.locked_at = None
            user.failed_login_attempts = 0
            db.add(user)
            await db.commit()
            await db.refresh(user)
        else:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Tài khoản bị tạm khóa tự động. Lý do: {user.lock_reason or 'Sai mật khẩu quá số lần quy định'}.",
            )

    # Chặn truy cập bằng 403 Forbidden kèm lý do khóa nếu tài khoản đang bị vô hiệu hóa.
    if not user.is_active:
        detail_msg = f"Tài khoản đã bị khóa. Lý do: {user.lock_reason or 'Vi phạm chính sách'}."
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=detail_msg,
        )
    if request is not None and not request.headers.get("accept-language"):
        from app.core.i18n import normalize_language

        request.state.language = normalize_language(user.preferred_language)
    return user


oauth2_scheme_optional = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)


async def get_current_user_optional(
    request: Request,
    token: str | None = Depends(oauth2_scheme_optional),
    db: AsyncSession = Depends(get_db),
) -> User | None:
    """
    Xác thực JWT tùy chọn (hỗ trợ đọc token từ header hoặc query param `token`) cho endpoint công khai/bán công khai.

    - request: FastAPI `Request` hiện tại.
    - token: Chuỗi JWT Bearer nếu có (hoặc `None`).
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: `User` nếu token hợp lệ, hoặc `None` nếu không có token / token không hợp lệ (không chặn request).
    """
    # Tìm bổ sung token trong query param khi header Authorization vắng mặt ở luồng xác thực tùy chọn.
    if not token:
        token = request.query_params.get("token")
    # Trả về None thay vì báo lỗi 401 khi request xác thực tùy chọn không mang token nào.
    if not token:
        return None
    # Thử lấy user từ token cho endpoint công khai, bắt mọi ngoại lệ để fallback về None.
    try:
        return await get_current_user(token=token, db=db, request=request)
    except Exception:
        return None


async def get_current_admin(
    current_user: User = Depends(get_current_user),
) -> User:
    """
    Ràng buộc phân quyền chỉ cho phép Quản trị viên (`role == 'admin'`) gọi endpoint.

    - current_user: Người dùng đã được xác thực qua `get_current_user`.
    Trả về: Chính `current_user` nếu là Admin; ném HTTP 403 nếu không đủ quyền.
    """
    # Chặn bằng 403 Forbidden nếu tài khoản không mang vai trò admin để bảo vệ endpoint quản trị.
    if (getattr(current_user, "role", "") or "").lower() != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không có quyền quản trị viên để thực hiện thao tác này.",
        )
    return current_user
