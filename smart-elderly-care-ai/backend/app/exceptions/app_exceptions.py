"""
================================================================================
TỔNG QUAN FILE: app_exceptions.py (backend/app/exceptions/)
================================================================================
- Vai trò: Định nghĩa hệ thống lớp lỗi tùy chỉnh (Custom Exception) chuẩn REST cho toàn bộ Backend.
- Cách dùng: Khi service/CRUD gặp lỗi nghiệp vụ, chỉ cần `raise NotFoundError(...)` hoặc
  `raise ConflictError(...)`; bộ xử lý tập trung trong `main.py` sẽ tự bắt và trả JSON chuẩn
  kèm HTTP status code tương ứng.
================================================================================
"""

from http import HTTPStatus
from typing import Any, Optional


class AppError(Exception):
    """
    Base exception cho tất cả custom errors của ứng dụng.

    Attributes:
        message: Thông điệp lỗi ngắn gọn (human-readable).
        status_code: HTTP status code tương ứng.
        detail: Chi tiết lỗi bổ sung (optional).
    """

    # Mã HTTP mặc định (500) và thông báo dự phòng khi lớp con không ghi đè
    status_code: int = HTTPStatus.INTERNAL_SERVER_ERROR.value
    default_message: str = "Lỗi máy chủ nội bộ."

    # Khởi tạo ngoại lệ ứng dụng tùy chỉnh với thông điệp và chi tiết lỗi
    def __init__(
        self,
        message: Optional[str] = None,
        detail: Optional[Any] = None,
    ) -> None:
        """
        Khởi tạo ngoại lệ chuẩn với thông điệp và chi tiết bổ sung.
        - `message`: Thông báo lỗi hiển thị cho client (nếu bỏ trống dùng `default_message`).
        - `detail`: Dữ liệu lỗi chi tiết đính kèm (tùy chọn).
        """
        self.message = message or self.default_message
        self.detail = detail
        super().__init__(self.message)

    def to_dict(self) -> dict:
        """Chuyển thông tin ngoại lệ thành `dict` chuẩn (`{"error": ..., "detail": ...}`) để trả JSON."""
        payload: dict = {"error": self.message}
        # Chỉ đính kèm trường detail khi caller truyền chi tiết bổ sung
        if self.detail is not None:
            payload["detail"] = self.detail
        return payload


# Các lớp ngoại lệ chuyên biệt tương ứng từng mã lỗi HTTP chuẩn REST
class NotFoundError(AppError):
    """404 – Tài nguyên không tồn tại."""
    status_code = HTTPStatus.NOT_FOUND.value
    default_message = "Tài nguyên không tìm thấy."


class UnauthorizedError(AppError):
    """401 – Chưa xác thực."""
    status_code = HTTPStatus.UNAUTHORIZED.value
    default_message = "Yêu cầu xác thực. Vui lòng đăng nhập."


class ForbiddenError(AppError):
    """403 – Không có quyền truy cập."""
    status_code = HTTPStatus.FORBIDDEN.value
    default_message = "Không có quyền thực hiện hành động này."


class ConflictError(AppError):
    """409 – Xung đột dữ liệu (ví dụ: trùng email)."""
    status_code = HTTPStatus.CONFLICT.value
    default_message = "Dữ liệu đã tồn tại."


class ValidationError(AppError):
    """422 – Dữ liệu đầu vào không hợp lệ."""
    status_code = HTTPStatus.UNPROCESSABLE_ENTITY.value
    default_message = "Dữ liệu đầu vào không hợp lệ."


class ServiceUnavailableError(AppError):
    """503 – Dịch vụ phụ thuộc không khả dụng (Redis, MQTT, AI service)."""
    status_code = HTTPStatus.SERVICE_UNAVAILABLE.value
    default_message = "Dịch vụ tạm thời không khả dụng. Vui lòng thử lại sau."
