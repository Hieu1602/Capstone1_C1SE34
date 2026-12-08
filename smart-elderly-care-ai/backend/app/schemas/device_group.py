"""
device_group.py – Pydantic v2 Schemas cho Phân vùng Nhóm thiết bị (DeviceGroup).
Người làm: DuongVanHieu
Nghiệp vụ: DTO xác thực tạo/cập nhật nhóm phòng và gán danh sách thiết bị.
"""

from datetime import datetime
from typing import Any, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field, field_validator


# Schema Pydantic cơ sở mô tả nhóm khu vực thiết bị với tên, biểu tượng và màu
class DeviceGroupBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=100, description="Tên nhóm khu vực (vd: Phòng khách, Phòng ngủ)")
    description: Optional[str] = Field(default=None, max_length=255)
    icon: str = Field(default="folder", max_length=50)
    color: str = Field(default="#7C3AED", max_length=20)
    sort_order: int = Field(default=0)

    # Validator cắt khoảng trắng và báo lỗi nếu tên nhóm thiết bị bị bỏ trống
    @field_validator("name")
    @classmethod
    def validate_name_not_empty(cls, v: str) -> str:
        trimmed = v.strip()
        # Chặn tên nhóm thiết bị chỉ chứa khoảng trắng khi tạo mới bằng lỗi ValueError ngay ở validator.
        if not trimmed:
            raise ValueError("Tên nhóm không được để trống.")
        return trimmed


# Schema Pydantic tạo mới nhóm thiết bị kèm danh sách ID thiết bị gán ban đầu
class DeviceGroupCreate(DeviceGroupBase):
    # Danh sách ID thiết bị ban đầu được gán vào nhóm
    device_ids: Optional[List[UUID]] = Field(default_factory=list, description="Danh sách thiết bị gán vào nhóm khi tạo")


# Schema Pydantic cập nhật thông tin nhóm và đồng bộ lại danh sách ID thiết bị
class DeviceGroupUpdate(BaseModel):
    name: Optional[str] = Field(default=None, max_length=100)
    description: Optional[str] = Field(default=None, max_length=255)
    icon: Optional[str] = Field(default=None, max_length=50)
    color: Optional[str] = Field(default=None, max_length=20)
    sort_order: Optional[int] = None
    # Nếu truyền device_ids, hệ thống sẽ đồng bộ lại các thiết bị thuộc nhóm này
    device_ids: Optional[List[UUID]] = Field(default=None, description="Danh sách ID thiết bị mới thuộc nhóm")

    # Validator kiểm tra và cắt khoảng trắng tên nhóm khi cập nhật nếu khác None
    @field_validator("name")
    @classmethod
    def validate_update_name(cls, v: Optional[str]) -> Optional[str]:
        # Chỉ cắt khoảng trắng và kiểm tra tên nhóm khi payload cập nhật thực sự gửi trường name.
        if v is not None:
            trimmed = v.strip()
            # Chặn người dùng xóa trắng tên nhóm thiết bị khi cập nhật một phần trường name trong payload.
            if not trimmed:
                raise ValueError("Tên nhóm không được để trống.")
            return trimmed
        return v


# Schema Pydantic trả về thông tin nhóm thiết bị kèm số lượng và số đang trực tuyến
class DeviceGroupOut(DeviceGroupBase):
    id: UUID
    house_id: UUID
    device_count: int = 0
    online_count: int = 0
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


# Schema Pydantic chứa danh sách ít nhất một ID thiết bị để gán vào nhóm
class BatchAssignDevices(BaseModel):
    device_ids: List[UUID] = Field(..., min_length=1, description="Danh sách ID thiết bị cần gán vào nhóm")

