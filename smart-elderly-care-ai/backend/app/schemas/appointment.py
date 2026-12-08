"""
TỔNG QUAN FILE: appointment.py (schemas)
- Vai trò: Định nghĩa Enum trạng thái/hình thức khám/chu kỳ lặp và toàn bộ Pydantic v2 DTO cho vòng đời lịch hẹn khám & tái khám.
- Ai gọi / Nơi sử dụng: Endpoint `/appointments/*`, `crud_appointment.py` và `appointment_notify.py`.
- Luồng dữ liệu: Chuẩn hóa `visit_type` (`HOME` -> `HOME_VISIT`), kiểm tra `recurrence_pattern` & `cancellation_reason`, và serialize danh sách lịch hẹn kèm `last_event`.
"""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import List, Optional
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _normalize_visit_type(value: str) -> str:
    """Chuẩn hóa `visit_type` viết hoa, map bí danh `HOME` -> `HOME_VISIT` và ném `ValueError` nếu không hợp lệ."""
    norm = str(value).strip().upper()
    # Chuẩn hóa bí danh cũ HOME thành HOME_VISIT để giữ tương thích ngược cho API đặt lịch khám.
    if norm == "HOME":
        norm = VisitTypeEnum.HOME_VISIT.value
    valid = {e.value for e in VisitTypeEnum}
    # Chặn giá trị visit_type nằm ngoài tập hợp lệ CLINIC, HOME_VISIT, TELEHEALTH bằng lỗi ValueError ngay tầng schema.
    if norm not in valid:
        raise ValueError(f"visit_type phải thuộc: {', '.join(sorted(valid))}")
    return norm


class VisitTypeEnum(str, Enum):
    """Các hình thức khám bệnh được hỗ trợ: phòng khám (`CLINIC`), tại nhà (`HOME_VISIT`) hoặc từ xa (`TELEHEALTH`)."""
    CLINIC = "CLINIC"
    HOME_VISIT = "HOME_VISIT"
    TELEHEALTH = "TELEHEALTH"


class AppointmentStatusEnum(str, Enum):
    """Các trạng thái vòng đời lịch hẹn: sắp tới, đã xác nhận, hoàn thành và đã hủy."""
    UPCOMING = "UPCOMING"
    CONFIRMED = "CONFIRMED"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"


class RecurrencePatternEnum(str, Enum):
    """Chu kỳ lặp lại của lịch tái khám: không lặp, hàng tuần, hàng tháng hoặc hàng quý."""
    NONE = "NONE"
    WEEKLY = "WEEKLY"
    MONTHLY = "MONTHLY"
    QUARTERLY = "QUARTERLY"


class ReminderTypeEnum(str, Enum):
    """Các mốc nhắc lịch hẹn trước giờ khám: trước 24 giờ hoặc trước 2 giờ."""
    BEFORE_24H = "BEFORE_24H"
    BEFORE_2H = "BEFORE_2H"


class ReminderStatusEnum(str, Enum):
    """Trạng thái xử lý của một tác vụ nhắc lịch hẹn: đang chờ, đã gửi hoặc đã hủy."""
    PENDING = "PENDING"
    SENT = "SENT"
    CANCELLED = "CANCELLED"


class AppointmentCreate(BaseModel):
    """Payload to schedule a new appointment or follow-up visit."""
    patient_id: str = Field(..., description="ID của bệnh nhân người cao tuổi")
    patient_name: Optional[str] = Field(None, description="Tên bệnh nhân")
    doctor_id: Optional[uuid.UUID] = Field(None, description="ID bác sĩ phụ trách (tùy chọn khi admin chỉ định)")
    scheduled_at: datetime = Field(..., description="Thời gian hẹn (ISO 8601 UTC hoặc local with tz)")
    duration_minutes: int = Field(default=30, ge=5, le=240, description="Thời lượng dự kiến (phút)")
    visit_type: str = Field(default=VisitTypeEnum.HOME_VISIT.value, description="Hình thức khám (CLINIC | HOME_VISIT | TELEHEALTH)")
    location: str = Field(default="Tại nhà (Khám tại gia)", description="Địa điểm hoặc phòng khám")
    exam_type: Optional[str] = Field(None, max_length=255, description="Loại/mục đích khám")
    instructions: Optional[str] = Field(None, description="Hướng dẫn chuẩn bị cho bệnh nhân/gia đình")
    clinical_notes: Optional[str] = Field(None, description="Ghi chú dặn dò chuẩn bị của bác sĩ")
    enable_speaker_reminder: bool = Field(default=True, description="Kích hoạt phát loa thông minh tại nhà")
    recurrence_pattern: str = Field(default=RecurrencePatternEnum.NONE.value, description="Chu kỳ lặp (NONE | WEEKLY | MONTHLY | QUARTERLY)")
    recurrence_occurrences: int = Field(default=1, ge=1, le=12, description="Số lần lặp định kỳ (tối đa 12)")

    @field_validator("visit_type", mode="before")
    @classmethod
    def validate_visit_type(cls, v):
        """Chuẩn hóa hình thức khám khi tạo lịch hẹn, mặc định `HOME_VISIT` nếu bỏ trống."""
        if v is None:
            return VisitTypeEnum.HOME_VISIT.value
        return _normalize_visit_type(v)

    @field_validator("recurrence_pattern", mode="before")
    @classmethod
    def validate_recurrence_pattern(cls, v):
        """Chuẩn hóa chu kỳ lặp lại viết hoa và kiểm tra thuộc `RecurrencePatternEnum`."""
        if v is None:
            return RecurrencePatternEnum.NONE.value
        norm = str(v).strip().upper()
        valid = {e.value for e in RecurrencePatternEnum}
        # Từ chối chu kỳ lặp recurrence_pattern không thuộc danh sách cho phép để tránh lưu sai lịch tái khám.
        if norm not in valid:
            raise ValueError(f"recurrence_pattern phải thuộc: {', '.join(sorted(valid))}")
        return norm


class AppointmentUpdate(BaseModel):
    """Payload to reschedule or modify an upcoming appointment."""
    scheduled_at: Optional[datetime] = None
    duration_minutes: Optional[int] = Field(None, ge=5, le=240)
    visit_type: Optional[str] = None
    location: Optional[str] = None
    exam_type: Optional[str] = Field(None, max_length=255)
    instructions: Optional[str] = None
    clinical_notes: Optional[str] = None
    enable_speaker_reminder: Optional[bool] = None

    @field_validator("visit_type", mode="before")
    @classmethod
    def validate_visit_type(cls, v):
        """Chuẩn hóa `visit_type` khi cập nhật lịch hẹn (giữ `None` nếu không truyền)."""
        if v is None:
            return None
        return _normalize_visit_type(v)


class AppointmentCancelRequest(BaseModel):
    """Payload to cancel an appointment."""
    cancellation_reason: str = Field(..., min_length=3, max_length=500, description="Lý do hủy hẹn bắt buộc")

    @field_validator("cancellation_reason", mode="before")
    @classmethod
    def strip_cancellation_reason(cls, v):
        """Cắt khoảng trắng đầu/cuối của lý do hủy lịch hẹn do bác sĩ/chủ hộ nhập."""
        return v.strip() if isinstance(v, str) else v


class FamilyAppointmentCancelRequest(BaseModel):
    """Optional payload when family cancels a family-requested appointment."""
    cancellation_reason: Optional[str] = Field(default="Gia đình hủy yêu cầu lịch khám", max_length=500)

    @field_validator("cancellation_reason", mode="before")
    @classmethod
    def normalize_cancellation_reason(cls, v):
        """Cắt khoảng trắng lý do hủy của gia đình hoặc gán câu mặc định nếu bỏ trống."""
        if v is None or (isinstance(v, str) and not v.strip()):
            return "Gia đình hủy yêu cầu lịch khám"
        return v.strip() if isinstance(v, str) else v


class BusySlotItem(BaseModel):
    """Minimal busy-slot metadata for doctor availability (no patient PII)."""
    id: str
    scheduled_at: datetime
    duration_minutes: int = 30
    visit_type: str
    # BUSY = bác sĩ đã nhận lịch; PENDING = gia đình yêu cầu, chờ bác sĩ xác nhận (vẫn giữ chỗ)
    kind: str = "BUSY"
    # True nếu là lịch của chính bệnh nhân đang đặt (không lộ thông tin bệnh nhân khác)
    is_own: bool = False


class AppointmentCompleteRequest(BaseModel):
    """Optional payload when marking an appointment as completed."""
    clinical_notes: Optional[str] = Field(None, max_length=2000)


class AppointmentReminderItem(BaseModel):
    """Schema Pydantic biểu diễn một mốc nhắc lịch hẹn đọc từ ORM."""
    model_config = ConfigDict(from_attributes=True)

    id: str
    appointment_id: str
    reminder_type: str
    scheduled_time: datetime
    status: str
    sent_at: Optional[datetime] = None


class AppointmentResponse(BaseModel):
    """Standard response model for appointment details."""
    model_config = ConfigDict(from_attributes=True)

    id: str
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = None
    patient_id: str
    patient_name: str
    house_id: Optional[str] = None
    created_by: Optional[uuid.UUID] = None
    visit_type: str
    scheduled_at: datetime
    duration_minutes: int = 30
    location: str
    exam_type: Optional[str] = None
    instructions: Optional[str] = None
    clinical_notes: Optional[str] = None
    status: str = "UPCOMING"
    cancellation_reason: Optional[str] = None
    recurrence_pattern: str = "NONE"
    parent_recurring_id: Optional[str] = None
    enable_speaker_reminder: bool = True
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    created_appointments: Optional[List["AppointmentResponse"]] = None
    # Thao tác gần nhất (ai, lúc nào) – chỉ có trong API danh sách
    last_event: Optional["AppointmentEventOut"] = None


class AppointmentEventOut(BaseModel):
    """Một dòng lịch sử thao tác lịch khám."""
    id: str
    appointment_id: str
    action: str
    actor_id: Optional[str] = None
    actor_name: Optional[str] = None
    actor_role: Optional[str] = None
    changes: Optional[dict] = None
    note: Optional[str] = None
    created_at: Optional[datetime] = None


AppointmentResponse.model_rebuild()


class AppointmentCreateResponse(BaseModel):
    """Response returned upon appointment creation."""
    primary_appointment: AppointmentResponse
    created_count: int = 1
    scheduled_reminders_count: int = 2


AppointmentCreateResponse.model_rebuild()
