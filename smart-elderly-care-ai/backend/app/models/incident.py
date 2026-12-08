"""
TỔNG QUAN FILE: incident.py (models)
- Vai trò: Định nghĩa SQLAlchemy ORM Model `Incident` (bảng `incidents`) lưu trữ toàn bộ sự cố khẩn cấp (té ngã, bất thường sinh hiệu, âm thanh) và thông báo định tuyến.
- Ai gọi / Nơi sử dụng: `crud_incident.py`, `mqtt_handlers.py`, `appointment_notify.py` và `report_service.py`.
- Luồng dữ liệu: Gắn với `Device` phát hiện và `User` đã xác nhận xử lý (`acknowledged_by`), lưu kèm link clip/thumbnail bằng chứng và metadata `notes`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING
import uuid
from datetime import datetime

if TYPE_CHECKING:
    from app.models.device import Device
    from app.models.user import User

from sqlalchemy import DateTime, Float, ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.database import Base


class Incident(Base):
    """ORM Model ánh xạ bảng `incidents` lưu thông tin cảnh báo khẩn cấp, bằng chứng media và trạng thái xác nhận."""
    __tablename__ = "incidents"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    device_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("devices.id", ondelete="CASCADE"), nullable=False, index=True
    )

    # ---- Alert Info ----
    alert_type: Mapped[str] = mapped_column(String(50), nullable=False)   # FALL_DETECTED, LOW_SPO2…
    alert_level: Mapped[str] = mapped_column(String(20), nullable=False)  # LOW/MEDIUM/HIGH/CRITICAL
    message: Mapped[str] = mapped_column(Text, nullable=False)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    sources: Mapped[str | None] = mapped_column(String(255), nullable=True)  # JSON list

    # ---- Evidence ----
    video_clip_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    thumbnail_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)

    # ---- Status ----
    is_acknowledged: Mapped[bool] = mapped_column(default=False)
    acknowledged_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    acknowledged_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), index=True
    )

    # Relationships
    device: Mapped["Device"] = relationship("Device", back_populates="incidents")  # noqa: F821
    acknowledged_user: Mapped["User | None"] = relationship(
        "User", foreign_keys=[acknowledged_by], lazy="selectin"
    )

    @property
    def acknowledged_by_name(self) -> str | None:
        """Trả về họ tên tài khoản đã xác nhận tiếp nhận/xử lý sự cố (hoặc `None` nếu chưa ai xử lý)."""
        if self.acknowledged_user and self.acknowledged_user.full_name:
            return self.acknowledged_user.full_name
        return None
