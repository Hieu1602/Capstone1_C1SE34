"""
TỔNG QUAN FILE: appointment.py (backend/app/models/appointment.py)
- Vai trò: Định nghĩa 2 bảng SQLAlchemy ORM quản lý lịch khám (`Appointment` -> bảng `appointments`)
  và lịch nhắc tự động trước giờ khám (`AppointmentReminder` -> bảng `appointment_reminders`).
- Nơi sử dụng: CRUD lịch hẹn, endpoints Bác sĩ/Gia đình và dịch vụ Scheduler nhắc lịch tự động (trước 24h và 2h).
- Quan hệ dữ liệu: Một `Appointment` có thể gắn với bác sĩ (`doctor`), người tạo (`creator`), căn nhà (`house`),
  lịch lặp lại (`parent_recurring_id`) và nhiều bản ghi `AppointmentReminder` (tự xóa theo cascade).
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, List, Optional
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.house import House
    from app.models.user import User


class Appointment(Base):
    """
    ORM Model cho bảng `appointments` — lưu trữ lịch khám và lịch tái khám định kỳ của người cao tuổi.

    Các cột chính gồm: `doctor_id` (bác sĩ phụ trách), `patient_id` (người cao tuổi), `house_id` (hộ gia đình),
    `visit_type` (HOME_VISIT/CLINIC/TELEHEALTH), `scheduled_at` (thời điểm khám), `status` (vòng đời lịch hẹn)
    và cấu hình lặp lại `recurrence_pattern` + loa nhắc `enable_speaker_reminder`.
    """
    __tablename__ = "appointments"

    # Khóa chính UUID của bản ghi nhắc lịch
    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    doctor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False, index=True
    )
    house_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("houses.id", ondelete="CASCADE"), nullable=True, index=True
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    # Loại hình khám (HOME_VISIT | CLINIC | TELEHEALTH), thời điểm, thời lượng và địa điểm
    visit_type: Mapped[str] = mapped_column(
        String(30), nullable=False, default="HOME_VISIT"
    )
    scheduled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    duration_minutes: Mapped[int] = mapped_column(
        Integer, nullable=False, default=30
    )
    location: Mapped[str] = mapped_column(
        String(255), nullable=False, default="Tại nhà (Khám tại gia)"
    )
    exam_type: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    instructions: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    clinical_notes: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    # Trạng thái vòng đời (UPCOMING | CONFIRMED | COMPLETED | CANCELLED) và lý do hủy nếu có
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="UPCOMING", index=True
    )
    cancellation_reason: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )
    # Cấu hình lịch tái khám định kỳ (NONE | DAILY | WEEKLY | MONTHLY) và liên kết lịch gốc
    recurrence_pattern: Mapped[str] = mapped_column(
        String(20), nullable=False, default="NONE"
    )
    recurrence_end_date: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    parent_recurring_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("appointments.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Bật/tắt phát giọng nói nhắc lịch khám trên loa thiết bị Edge tại nhà
    enable_speaker_reminder: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    # Relationships
    doctor: Mapped[Optional[User]] = relationship("User", foreign_keys=[doctor_id], lazy="selectin")
    creator: Mapped[Optional[User]] = relationship("User", foreign_keys=[created_by], lazy="selectin")
    house: Mapped[Optional[House]] = relationship("House", foreign_keys=[house_id], lazy="selectin")
    reminders: Mapped[List[AppointmentReminder]] = relationship(
        "AppointmentReminder",
        back_populates="appointment",
        cascade="all, delete-orphan",
        lazy="selectin",
    )


class AppointmentReminder(Base):
    """
    ORM Model cho bảng `appointment_reminders` — lưu các mốc nhắc lịch tự động trước giờ khám (24h và 2h).

    Mỗi bản ghi liên kết 1-N về `Appointment` (tự động xóa khi lịch khám bị xóa) và theo dõi trạng thái gửi (`PENDING` / `SENT`).
    """
    __tablename__ = "appointment_reminders"

    # Khóa chính UUID của bản ghi nhắc lịch
    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # Khóa ngoại gắn lịch nhắc với Appointment (tự xóa khi lịch hẹn bị xóa)
    appointment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("appointments.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Loại nhắc trước (BEFORE_24H | BEFORE_2H), mốc gửi dự kiến và trạng thái (PENDING | SENT)
    reminder_type: Mapped[str] = mapped_column(
        String(20), nullable=False
    )
    scheduled_time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    # Trạng thái gửi nhắc lịch (PENDING | SENT) và thời điểm gửi thực tế
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="PENDING", index=True
    )
    sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    # Relationship
    appointment: Mapped[Appointment] = relationship(
        "Appointment", back_populates="reminders", lazy="selectin"
    )
