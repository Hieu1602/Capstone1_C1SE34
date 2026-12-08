"""
TỔNG QUAN FILE: system_notification.py (schemas)
- Vai trò: Định nghĩa Pydantic DTO cho luồng tạo, cập nhật, hẹn giờ phát hành và thu hồi thông báo toàn hệ thống (`SystemNotification*`).
- Ai gọi / Nơi sử dụng: Các endpoint `/system-notifications/*` phục vụ cổng Web Admin, `doctor-web` và Mobile App.
- Luồng dữ liệu: Ràng buộc `type`, `target_audience` (`all`/`caregivers`/`doctors`/`elderly`), `status` và trả về thống kê `delivered_count`/`read_count`.
"""

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


NotificationType = Literal["info", "system_maintenance", "emergency", "health_tip", "feature_update"]
TargetAudience = Literal["all", "caregivers", "doctors", "elderly"]
NotificationStatus = Literal["draft", "scheduled", "published", "revoked"]


class SystemNotificationBase(BaseModel):
    """Schema cơ sở định nghĩa tiêu đề, nội dung, nhóm nhận và lịch phát/hết hạn thông báo."""
    title: str = Field(..., min_length=1, max_length=255, description="Tiêu đề thông báo")
    body: str = Field(..., min_length=1, description="Nội dung thông báo")
    type: NotificationType = Field(default="info", description="Phân loại thông báo")
    target_audience: TargetAudience = Field(default="all", description="Đối tượng nhận thông báo")
    scheduled_at: Optional[datetime] = Field(default=None, description="Thời gian dự kiến phát hành")
    expires_at: Optional[datetime] = Field(default=None, description="Thời gian hết hạn thông báo (tự động đóng/ẩn)")


class SystemNotificationCreate(SystemNotificationBase):
    """Schema tạo mới thông báo hệ thống kèm trạng thái ban đầu (`draft`, `scheduled` hoặc `published`)."""
    status: Optional[Literal["draft", "scheduled", "published"]] = Field(
        default="draft", description="Trạng thái khởi tạo: draft (nháp), scheduled (lên lịch), published (phát hành ngay)"
    )


class SystemNotificationUpdate(BaseModel):
    """Schema cập nhật từng phần nội dung, phân loại, đối tượng nhận hoặc lịch phát hành."""
    title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    body: Optional[str] = Field(default=None, min_length=1)
    type: Optional[NotificationType] = None
    target_audience: Optional[TargetAudience] = None
    status: Optional[NotificationStatus] = None
    scheduled_at: Optional[datetime] = None
    expires_at: Optional[datetime] = None


class SystemNotificationSchedule(BaseModel):
    """Schema nhận mốc thời gian dự kiến để lên lịch tự động phát hành thông báo."""
    scheduled_at: datetime = Field(..., description="Thời gian lên lịch phát hành")


class SystemNotificationRevoke(BaseModel):
    """Schema chứa lý do tùy chọn khi quản trị viên thu hồi một thông báo đã phát hành."""
    revoke_reason: Optional[str] = Field(default="Thu hồi bởi Quản trị viên hệ thống", description="Lý do thu hồi thông báo")


class SystemNotificationOut(BaseModel):
    """Schema trả về toàn bộ chi tiết và số liệu tiếp cận của một thông báo hệ thống."""
    id: UUID
    title: str
    body: str
    type: str
    target_audience: str
    status: str
    scheduled_at: Optional[datetime] = None
    published_at: Optional[datetime] = None
    expires_at: Optional[datetime] = None
    revoked_at: Optional[datetime] = None
    revoke_reason: Optional[str] = None
    delivered_count: int = 0
    read_count: int = 0
    created_by: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

