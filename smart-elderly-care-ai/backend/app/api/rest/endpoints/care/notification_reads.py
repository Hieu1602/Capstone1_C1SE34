"""
TỔNG QUAN FILE: notification_reads.py (backend/app/api/rest/endpoints/care/notification_reads.py)
- Vai trò: Lưu và đồng bộ trạng thái "đã đọc / chưa đọc" thông báo lên PostgreSQL (bảng `NotificationRead` kèm giờ đọc)
  để Doctor Web và App Bác sĩ trên Mobile luôn khớp trạng thái theo thời gian thực.
- Ai gọi: Cổng Bác sĩ Web (`apps/doctor-web`) và Mobile App (`apps/mobile`).
- Luồng xử lý chính: Đọc danh sách key đã đọc (`list_my_reads`) hoặc cập nhật trạng thái (`set_my_reads` dùng upsert
  giữ nguyên giờ đọc đầu tiên) -> phát sự kiện WebSocket `NOTIFICATIONS_READ` tới các thiết bị khác cùng tài khoản.
"""

from datetime import datetime, timedelta, timezone
from typing import List

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.activity_log import NotificationRead
from app.models.user import User
from app.services.notification.appointment_notify import broadcast_alert_ws

router = APIRouter()

MAX_KEYS_PER_REQUEST = 500


class NotificationReadOut(BaseModel):
    """Schema trả về một khóa thông báo đã đọc kèm mốc thời gian đọc đầu tiên."""
    key: str
    read_at: datetime


class NotificationReadUpdate(BaseModel):
    """Schema đầu vào đánh dấu đã đọc (`read=True`) hoặc chưa đọc (`read=False`) cho tối đa 500 khóa thông báo."""
    keys: List[str] = Field(..., min_length=1, max_length=MAX_KEYS_PER_REQUEST)
    read: bool = True


def _clean_keys(keys: List[str]) -> List[str]:
    """
    Chuẩn hóa danh sách khóa thông báo: cắt khoảng trắng, giới hạn tối đa 100 ký tự và loại bỏ trùng lặp.

    - keys: Danh sách chuỗi khóa thông báo thô từ client.
    Trả về: Danh sách khóa sạch đã sắp xếp.
    """
    return sorted({k.strip()[:100] for k in keys if k and k.strip()})


@router.get("", response_model=List[NotificationReadOut], summary="Danh sách thông báo đã đọc của tôi (kèm giờ đọc)")
async def list_my_reads(
    days: int = Query(60, ge=1, le=365),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy danh sách các khóa thông báo mà người dùng hiện tại đã đọc trong vòng `days` ngày gần nhất.

    - days: Số ngày tra cứu ngược từ hiện tại (1..365, mặc định 60).
    - current_user: Tài khoản đang đăng nhập.
    Trả về: Danh sách `NotificationReadOut` gồm `key` và `read_at`.
    """
    since = datetime.now(timezone.utc) - timedelta(days=days)
    res = await db.execute(
        select(NotificationRead.notification_key, NotificationRead.read_at).where(
            NotificationRead.user_id == current_user.id, NotificationRead.read_at >= since
        )
    )
    return [NotificationReadOut(key=k, read_at=t) for k, t in res.all()]


@router.post("", response_model=List[NotificationReadOut], summary="Đánh dấu đã đọc / chưa đọc")
async def set_my_reads(
    body: NotificationReadUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Cập nhật trạng thái đã đọc / chưa đọc cho danh sách khóa thông báo rồi phát WebSocket `NOTIFICATIONS_READ` đồng bộ.

    - body: Danh sách `keys` và cờ `read` (`True` = đánh dấu đã đọc và giữ nguyên `read_at` đầu tiên; `False` = bỏ đánh dấu).
    - current_user: Tài khoản thực hiện cập nhật.
    Trả về: Danh sách khóa đã đọc kèm mốc thời gian tương ứng (hoặc `[]` khi đánh dấu chưa đọc).
    """
    keys = _clean_keys(body.keys)
    if not keys:
        return []
    now = datetime.now(timezone.utc)
    if body.read:
        # Giữ giờ đọc ĐẦU TIÊN nếu đã đọc trước đó (không ghi đè)
        stmt = (
            pg_insert(NotificationRead)
            .values([{"user_id": current_user.id, "notification_key": k, "read_at": now} for k in keys])
            .on_conflict_do_nothing(constraint="uq_notification_reads_user_key")
        )
        await db.execute(stmt)
    else:
        await db.execute(
            delete(NotificationRead).where(
                NotificationRead.user_id == current_user.id, NotificationRead.notification_key.in_(keys)
            )
        )
    await db.commit()

    rows = []
    if body.read:
        res = await db.execute(
            select(NotificationRead.notification_key, NotificationRead.read_at).where(
                NotificationRead.user_id == current_user.id, NotificationRead.notification_key.in_(keys)
            )
        )
        rows = [NotificationReadOut(key=k, read_at=t) for k, t in res.all()]

    # Thiết bị khác của CÙNG người dùng tự cập nhật (client lọc theo user_id)
    await broadcast_alert_ws(
        {
            "type": "NOTIFICATIONS_READ",
            "data": {
                "user_id": str(current_user.id),
                "read": body.read,
                "items": [{"key": r.key, "read_at": r.read_at.isoformat()} for r in rows] if body.read
                else [{"key": k} for k in keys],
            },
        }
    )
    return rows
