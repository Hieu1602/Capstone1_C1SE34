"""
TỔNG QUAN FILE: audit.py (core)
- Vai trò: Hỗ trợ trích xuất IP/User-Agent và ghi nhật ký kiểm toán (`audit_logs`) cho các thao tác quản trị, bảo mật và thay đổi dữ liệu quan trọng.
- Ai gọi / Nơi sử dụng: Các endpoint đăng nhập, phân quyền, thao tác Admin và quản trị người dùng.
- Luồng dữ liệu: Nhận `AsyncSession` + thông tin sự kiện/hành động/giá trị cũ-mới -> trích xuất IP từ `Request` -> chèn bản ghi append-only vào bảng `audit_logs` mà không làm sập luồng chính nếu ghi log lỗi.
"""
import logging
from typing import Optional
from fastapi import Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)


def get_client_ip(request: Optional[Request] = None) -> str:
    """Lấy địa chỉ IP của client gửi request, ưu tiên header `x-forwarded-for` khi chạy sau proxy/Nginx."""
    if not request:
        return "127.0.0.1"
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "127.0.0.1"


def get_user_agent(request: Optional[Request] = None) -> str:
    """Lấy chuỗi mô tả trình duyệt/thiết bị (`user-agent`, cắt tối đa 50 ký tự) từ HTTP Request."""
    if not request:
        return "System"
    return request.headers.get("user-agent", "Unknown")[:50]


async def record_audit_log(
    db: AsyncSession,
    event: str,
    user_name: str,
    details: str,
    severity: str = "low",
    ip_address: Optional[str] = None,
    request: Optional[Request] = None,
    admin_id: Optional[str] = None,
    action: Optional[str] = None,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    reason: Optional[str] = None,
    old_value: Optional[str] = None,
    new_value: Optional[str] = None,
    commit: bool = True,
) -> None:
    """Ghi một bản ghi nhật ký kiểm toán vào bảng `audit_logs` theo kiểu append-only, an toàn không làm gián đoạn nghiệp vụ chính.

    Tham số:
        db: Phiên kết nối CSDL `AsyncSession`.
        event: Tên sự kiện kiểm toán (ví dụ: `LOGIN_FAILED`, `UPDATE_ROLE`).
        user_name: Tên hoặc email người thực hiện hành động.
        details: Mô tả chi tiết sự kiện.
        severity: Mức độ nghiêm trọng (`low`, `medium`, `high`, `critical`).
        ip_address: IP ghi đè tùy chọn (nếu không truyền sẽ tự đọc từ `request`).
        request: HTTP `Request` để tự trích xuất IP nếu cần.
        admin_id: ID quản trị viên thực hiện thao tác.
        action: Tên hành động cụ thể (mặc định lấy `event`).
        target_type: Loại đối tượng bị tác động (`user`, `device`, `house`...).
        target_id: ID đối tượng bị tác động.
        reason: Lý do thực hiện thay đổi.
        old_value: Giá trị trước khi thay đổi.
        new_value: Giá trị sau khi thay đổi.
        commit: `True` để tự commit ngay, `False` nếu chạy chung transaction với thao tác gọi nó.
    """
    ip = ip_address or get_client_ip(request)
    act = action or event
    # Chèn bản ghi audit_logs vào DB và bắt mọi ngoại lệ kèm rollback nhằm không làm hỏng nghiệp vụ chính
    try:
        await db.execute(
            text("""
                INSERT INTO audit_logs (
                    event, user_name, ip_address, severity, details,
                    admin_id, action, target_type, target_id, reason, old_value, new_value
                )
                VALUES (
                    :event, :user_name, :ip_address, :severity, :details,
                    :admin_id, :action, :target_type, :target_id, :reason, :old_value, :new_value
                )
            """),
            {
                "event": event,
                "user_name": user_name,
                "ip_address": ip,
                "severity": severity,
                "details": details,
                "admin_id": admin_id,
                "action": act,
                "target_type": target_type,
                "target_id": str(target_id) if target_id else None,
                "reason": reason,
                "old_value": old_value,
                "new_value": new_value,
            },
        )
        # Chỉ commit phiên DB sau khi ghi audit log nếu cờ commit bật và rollback khi ghi log thất bại
        if commit:
            await db.commit()
    except Exception as exc:
        logger.warning("[AuditLog] Không thể ghi audit log: %s", exc)
        # Chỉ thực hiện rollback transaction khi ghi audit log lỗi nếu hàm này được phép tự quản lý commit
        if commit:
            # Thử rollback phiên DB sau lỗi ghi audit log và nuốt ngoại lệ để không che khuất lỗi gốc
            try:
                await db.rollback()
            except Exception:
                pass

