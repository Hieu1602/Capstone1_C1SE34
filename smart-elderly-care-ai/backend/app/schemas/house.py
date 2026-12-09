"""
TỔNG QUAN FILE: house.py (schemas)
- Vai trò: Định nghĩa Pydantic v2 DTO cho quản lý Căn nhà (`House*`), phân quyền thành viên gia đình / bác sĩ (`HouseMember* RBAC`) và xác nhận lời mời vào nhà.
- Ai gọi / Nơi sử dụng: Các endpoint `houses.py`, `crud_house.py` và màn hình phân quyền hộ gia đình trên Mobile/Web.
- Luồng dữ liệu: Xác thực tên nhà, chế độ an ninh (`HOME`/`AWAY`/`DISARM`/`ALARM`/`PRIVACY`) và 5 cờ quyền chi tiết của từng thành viên.
"""

from datetime import datetime
from typing import Optional
from uuid import UUID

from pydantic import BaseModel, Field


# ==============================================================================
# SCHEMAS CĂN NHÀ (HOUSE)
# ==============================================================================

class HouseBase(BaseModel):
    name: str = Field(default="Nhà của tôi", max_length=150, description="Tên định danh căn nhà")
    address: Optional[str] = Field(default=None, max_length=300, description="Địa chỉ lắp đặt")
    current_mode: str = Field(default="HOME", description="Chế độ an ninh: HOME, AWAY, DISARM, ALARM, PRIVACY")


class HouseCreate(HouseBase):
    """Schema kế thừa `HouseBase` dùng khi tạo mới một căn nhà."""
    pass


class HouseUpdate(BaseModel):
    """Schema cập nhật từng phần tên, địa chỉ và chế độ an ninh của căn nhà."""
    name: Optional[str] = Field(default=None, max_length=150)
    address: Optional[str] = Field(default=None, max_length=300)
    current_mode: Optional[str] = None


class HouseModeUpdate(BaseModel):
    """Schema nhận tên chế độ hoạt động mới cần chuyển cho căn nhà."""
    mode: str = Field(..., description="Chế độ nhà cần chuyển: HOME, AWAY, DISARM, ALARM, PRIVACY")


class HouseOut(HouseBase):
    """Schema trả về thông tin chi tiết căn nhà kèm ID chủ sở hữu và mốc thời gian."""
    id: UUID
    owner_id: UUID
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


# ==============================================================================
# SCHEMAS PHÂN QUYỀN THÀNH VIÊN GIA ĐÌNH & BÁC SĨ (HOUSE MEMBER RBAC)
# ==============================================================================

class HouseMemberBase(BaseModel):
    role_in_house: str = Field(default="MEMBER", description="Vai trò: OWNER, MEMBER, CAREGIVER, DOCTOR, RELATIVE")
    permissions: str = Field(default="VIEW", description="Nhóm quyền: ADMIN, EDIT, VIEW, OPERATOR")
    
    # Phân quyền chi tiết theo sơ đồ hệ thống:
    can_view_health: bool = Field(default=True, description="Theo dõi sức khỏe (Ủy quyền)")
    can_view_camera: bool = Field(default=True, description="Giám sát camera (Được cấp quyền)")
    can_handle_emergency: bool = Field(default=True, description="Xử lý khẩn cấp (Nhận SOS, còi báo)")
    can_manage_devices: bool = Field(default=False, description="Cấu hình thiết bị & Ngưỡng (Chủ sở hữu)")
    can_manage_records: bool = Field(default=False, description="Quản lý hồ sơ bệnh án")


class HouseMemberCreate(BaseModel):
    """Schema mời hoặc gán thành viên / bác sĩ mới vào nhà kèm bộ quyền truy cập chi tiết."""
    phone_number: str = Field(..., description="Số điện thoại của thành viên muốn mời/gán quyền")
    full_name: Optional[str] = Field(default=None, description="Họ và tên nếu chưa đăng ký")
    role_in_house: Optional[str] = Field(default="MEMBER", description="Vai trò trong gia đình")
    role: Optional[str] = Field(default=None, description="Vai trò tài khoản nếu đăng ký mới: user / caregiver / doctor")
    permissions: Optional[str] = Field(default="VIEW")
    
    can_view_health: bool = Field(default=True, description="Quyền xem chỉ số sức khoẻ")
    can_view_camera: bool = Field(default=True, description="Quyền xem camera giám sát")
    can_handle_emergency: bool = Field(default=True, description="Quyền xử lý tình huống khẩn cấp")
    can_manage_devices: bool = Field(default=False, description="Quyền cấu hình thiết bị & ngưỡng")
    can_manage_records: bool = Field(default=False, description="Quyền chỉnh sửa hồ sơ y tế")


class HouseMemberPermissionsUpdate(BaseModel):
    """Cập nhật quyền hạn cho thành viên trong gia đình do Người sở hữu thực hiện."""
    role_in_house: Optional[str] = None
    permissions: Optional[str] = None
    can_view_health: Optional[bool] = None
    can_view_camera: Optional[bool] = None
    can_handle_emergency: Optional[bool] = None
    can_manage_devices: Optional[bool] = None
    can_manage_records: Optional[bool] = None


class HouseMemberOut(BaseModel):
    """Schema trả về thông tin hồ sơ, vai trò trong nhà và bảng cờ quyền hạn của thành viên."""
    id: UUID
    house_id: UUID
    user_id: UUID
    full_name: str
    phone_number: Optional[str] = None
    avatar_url: Optional[str] = None
    user_role: str = "user"
    role: Optional[str] = None
    role_in_house: str = "MEMBER"
    permissions: str = "VIEW"
    
    can_view_health: bool = True
    can_view_camera: bool = True
    can_handle_emergency: bool = True
    can_manage_devices: bool = False
    can_manage_records: bool = False
    status: str = "ACTIVE"
    
    is_owner: bool = False
    joined_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class UserHousePermissionsOut(BaseModel):
    """Quyền hạn thực tế của người dùng hiện tại đối với căn nhà."""
    house_id: Optional[UUID] = None
    user_id: Optional[UUID] = None
    is_owner: bool = False
    role_in_house: str = "MEMBER"
    permissions: Optional[str] = "VIEW"
    can_view_health: bool = True
    can_view_camera: bool = True
    can_handle_emergency: bool = True
    can_manage_devices: bool = False
    can_manage_records: bool = False


class MemberConfirmationRespond(BaseModel):
    """Schema nhận phản hồi `'accept'` hoặc `'reject'` với lời mời gia nhập căn nhà."""
    action: str = Field(..., description="'accept' | 'reject'")
