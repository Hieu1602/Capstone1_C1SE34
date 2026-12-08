"""
TỔNG QUAN FILE: vital_sign.py (models)
- Vai trò: Định nghĩa ORM Model `VitalSign` (TimescaleDB hypertable `vital_signs` phân vùng theo cột `time`) lưu chuỗi thời gian chỉ số sinh hiệu và cờ té ngã.
- Ai gọi / Nơi sử dụng: `mqtt_handlers.py`, `vital_state_machine.py`, `crud_vital.py`, `aggregator.py`, `pdf_builder.py`, `excel_builder.py`.
- Luồng dữ liệu: Thiết bị đeo tay/camera gửi gói tin sinh hiệu -> ghi bản ghi theo `(id, time)` gắn `device_id` phục vụ biểu đồ, đánh giá ngưỡng và xuất báo cáo.
"""

from __future__ import annotations

from typing import TYPE_CHECKING
import uuid
from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, Integer, String, Index, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.device import Device


class VitalSign(Base):
    """
    TimescaleDB hypertable – Phân vùng theo cột 'time'.
    Hypertable được tạo qua Alembic migration:
        SELECT create_hypertable('vital_signs', 'time');
    """

    __tablename__ = "vital_signs"
    __table_args__ = (
        Index("ix_vital_signs_time_desc", text('"time" DESC')),
        Index("ix_vital_signs_device_time_desc", "device_id", text('"time" DESC')),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        primary_key=True,
        server_default=func.now(),
        nullable=False,
        index=True,
    )

    device_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("devices.id", ondelete="CASCADE"), nullable=False, index=True
    )

    # ---- Vital Signs ----
    heart_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)      # bpm
    spo2: Mapped[int | None] = mapped_column(Integer, nullable=True)            # %
    bp_systolic: Mapped[int | None] = mapped_column(Integer, nullable=True)     # Huyết áp tâm thu (mmHg)
    bp_diastolic: Mapped[int | None] = mapped_column(Integer, nullable=True)    # Huyết áp tâm trương (mmHg)
    skin_temp_max: Mapped[float | None] = mapped_column(Float, nullable=True)   # °C
    person_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fall_detected: Mapped[bool | None] = mapped_column(nullable=True)

    # Relationship
    device: Mapped["Device"] = relationship("Device", back_populates="vital_signs")  # noqa: F821
