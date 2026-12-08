"""
TỔNG QUAN FILE: device_group.py (schemas)
- Vai trò: Định nghĩa Pydantic v2 DTO xác thực việc tạo, cập nhật và gán hàng loạt thiết bị vào nhóm khu vực/phòng (`DeviceGroup`).
- Ai gọi / Nơi sử dụng: `device_groups.py` và `crud_device_group.py`.
- Luồng dữ liệu: Payload tạo/sửa nhóm được cắt khoảng trắng và kiểm tra tên khác rỗng qua `@field_validator`, trả về `DeviceGroupOut` kèm tổng số thiết bị.
"""

from datetime import datetime
from typing import Any, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field, field_validator


class DeviceGroupBase(BaseModel):
    """Schema cơ sở mô tả nhóm khu vực thiết bị gồm tên phòng, mô tả, biểu tượng, màu và thứ tự sắp xếp."""
    name: str = Field(..., min_length=1, max_length=100, description="Tên nhóm khu vực (vd: Phòng khách, Phòng ngủ)")
    description: Optional[str] = Field(default=None, max_length=255)
    icon: str = Field(default="folder", max_length=50)
    color: str = Field(default="#7C3AED", max_length=20)
    sort_order: int = Field(default=0)

    @field_validator("name")
    @classmethod
    def validate_name_not_empty(cls, v: str) -> str:
        """Cắt khoảng trắng đầu/cuối và ném `ValueError` nếu tên nhóm thiết bị bị bỏ trống."""
        trimmed = v.strip()
        # Chặn tên nhóm thiết bị chỉ chứa khoảng trắng khi tạo mới bằng lỗi ValueError ngay ở validator.
        if not trimmed:
            raise ValueError("Tên nhóm không được để trống.")
        return trimmed


class DeviceGroupCreate(DeviceGroupBase):
    """Schema tạo mới nhóm thiết bị kèm danh sách ID thiết bị gán ban đầu."""
    # Danh sách ID thiết bị ban đầu được gán vào nhóm
    device_ids: Optional[List[UUID]] = Field(default_factory=list, description="Danh sách thiết bị gán vào nhóm khi tạo")


class DeviceGroupUpdate(BaseModel):
    """Schema cập nhật thông tin nhóm thiết bị và đồng bộ lại danh sách thiết bị thuộc nhóm nếu truyền `device_ids`."""
    name: Optional[str] = Field(default=None, max_length=100)
    description: Optional[str] = Field(default=None, max_length=255)
    icon: Optional[str] = Field(default=None, max_length=50)
    color: Optional[str] = Field(default=None, max_length=20)
    sort_order: Optional[int] = None
    # Nếu truyền device_ids, hệ thống sẽ đồng bộ lại các thiết bị thuộc nhóm này
    device_ids: Optional[List[UUID]] = Field(default=None, description="Danh sách ID thiết bị mới thuộc nhóm")

    @field_validator("name")
    @classmethod
    def validate_update_name(cls, v: Optional[str]) -> Optional[str]:
        """Kiểm tra tên nhóm không bị xóa trắng khi trường `name` được gửi trong payload cập nhật."""
        # Chỉ cắt khoảng trắng và kiểm tra tên nhóm khi payload cập nhật thực sự gửi trường name.
        if v is not None:
            trimmed = v.strip()
            # Chặn người dùng xóa trắng tên nhóm thiết bị khi cập nhật một phần trường name trong payload.
            if not trimmed:
                raise ValueError("Tên nhóm không được để trống.")
            return trimmed
        return v


class DeviceGroupOut(DeviceGroupBase):
    """Schema trả về thông tin nhóm thiết bị kèm tổng số thiết bị và số lượng đang trực tuyến."""
    id: UUID
    house_id: UUID
    device_count: int = 0
    online_count: int = 0
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class BatchAssignDevices(BaseModel):
    """Schema nhận danh sách ít nhất một ID thiết bị để gán hàng loạt vào nhóm."""
    device_ids: List[UUID] = Field(..., min_length=1, description="Danh sách ID thiết bị cần gán vào nhóm")

