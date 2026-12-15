"""
TỔNG QUAN FILE: device.py (schemas)
- Vai trò: Định nghĩa các Pydantic v2 DTO (`DeviceConfig*`, `Device*`) xác thực dữ liệu đầu vào/ra cho API thiết bị IoT và ngưỡng cảnh báo y tế.
- Ai gọi / Nơi sử dụng: `devices.py`, `device_command.py`, `crud_device.py`.
- Luồng dữ liệu: Payload tạo/cập nhật thiết bị & cấu hình (`DeviceCreate`, `DeviceUpdate`, `DeviceConfigUpdate`) -> kiểm tra khoảng an toàn (`hr`, `spo2`, `battery_level`) -> trả về `DeviceOut` / `DeviceStatus`.
"""

from datetime import datetime
from typing import Any, Dict, List, Literal, Optional, Union
from uuid import UUID

from pydantic import BaseModel, Field, model_validator


# ---------------------------------------------------------------------------
# Device Config Schemas (Cấu hình chi tiết 1 - 1)
# ---------------------------------------------------------------------------

class DeviceConfigBase(BaseModel):
    stream_url: Optional[str] = Field(default=None, description="Luồng RTSP/WebRTC của camera")
    resolution: str = Field(default="2K", description="Độ phân giải: 2K, FHD, SD")
    is_sleep: bool = Field(default=False, description="Chế độ ngủ bảo vệ quyền riêng tư")
    is_ai_protect: bool = Field(default=True, description="Bật/tắt AI phát hiện ngã YOLO")
    has_two_way_audio: bool = Field(default=True, description="Đàm thoại 2 chiều")
    hr_threshold_high: int = Field(default=120, description="Ngưỡng nhịp tim cao (bpm)")
    hr_threshold_low: int = Field(default=50, description="Ngưỡng nhịp tim thấp (bpm)")
    hr_critical_margin_high: Optional[int] = Field(default=None, ge=5, le=40, description="Cao hơn ngưỡng cao bao nhiêu bpm thì khẩn cấp")
    hr_critical_margin_low: Optional[int] = Field(default=None, ge=5, le=40, description="Thấp hơn ngưỡng thấp bao nhiêu bpm thì khẩn cấp")
    spo2_threshold_low: int = Field(default=90, description="Ngưỡng SpO2 thấp (%)")
    bp_systolic_high: int = Field(default=140, description="Ngưỡng huyết áp tâm thu cao (mmHg)")
    bp_systolic_low: int = Field(default=90, description="Ngưỡng huyết áp tâm thu thấp (mmHg)")
    bp_diastolic_high: int = Field(default=90, description="Ngưỡng huyết áp tâm trương cao (mmHg)")
    bp_diastolic_low: int = Field(default=60, description="Ngưỡng huyết áp tâm trương thấp (mmHg)")
    fall_impact_threshold: float = Field(default=2.5, description="Ngưỡng gia tốc rơi (g)")
    immobility_seconds: int = Field(default=30, description="Thời gian bất động nghi ngã (s)")
    is_custom_thresholds: bool = Field(default=False, description="Tùy chỉnh riêng bởi chủ nhà/bác sĩ")
    configured_by_user_id: Optional[UUID] = None
    configured_by_role: Optional[str] = "SYSTEM"
    mqtt_topic: Optional[str] = None
    extra_settings: Optional[Dict[str, Any]] = None


class DeviceConfigUpdate(BaseModel):
    """Schema Pydantic cập nhật tùy chọn cấu hình luồng video, chế độ AI và ngưỡng cảnh báo sinh hiệu."""
    stream_url: Optional[str] = None
    resolution: Optional[str] = None
    is_sleep: Optional[bool] = None
    is_ai_protect: Optional[bool] = None
    has_two_way_audio: Optional[bool] = None
    hr_threshold_high: Optional[int] = Field(default=None, ge=90, le=160)
    hr_threshold_low: Optional[int] = Field(default=None, ge=40, le=80)
    hr_critical_margin_high: Optional[int] = Field(default=None, ge=5, le=40)
    hr_critical_margin_low: Optional[int] = Field(default=None, ge=5, le=40)
    spo2_threshold_low: Optional[int] = Field(default=None, ge=85, le=98)
    bp_systolic_high: Optional[int] = None
    bp_systolic_low: Optional[int] = None
    bp_diastolic_high: Optional[int] = None
    bp_diastolic_low: Optional[int] = None
    fall_impact_threshold: Optional[float] = None
    immobility_seconds: Optional[int] = None
    is_custom_thresholds: Optional[bool] = None
    configured_by_user_id: Optional[UUID] = None
    configured_by_role: Optional[str] = None
    mqtt_topic: Optional[str] = None
    extra_settings: Optional[Dict[str, Any]] = None


class DeviceConfigOut(DeviceConfigBase):
    """Schema Pydantic trả về đầy đủ cấu hình thiết bị kèm `device_id` và thời điểm cập nhật."""
    device_id: UUID
    updated_at: datetime

    model_config = {"from_attributes": True}

    @model_validator(mode="after")
    def fill_critical_margins(self):
        """Trả về khoảng cách khẩn cấp đang có hiệu lực khi chủ nhà/bác sĩ chưa tự đặt."""
        from app.services.vitals.vital_thresholds import serialize_thresholds

        effective = serialize_thresholds(self)
        self.hr_critical_margin_low = effective["hr_critical_margin_low"]
        self.hr_critical_margin_high = effective["hr_critical_margin_high"]
        return self


# ---------------------------------------------------------------------------
# Device Schemas
# ---------------------------------------------------------------------------

class DeviceBase(BaseModel):
    device_id: str = Field(..., max_length=100, description="Mã phần cứng duy nhất (vd: SECA_001, BLE_BAND_01)")
    name: str = Field(..., max_length=150, description="Tên thiết bị (vd: SECA_001)")
    sub_title: Optional[str] = Field(default=None, max_length=255, description="Mô tả phụ / thông số")
    device_type: str = Field(default="CAMERA", description="CAMERA, SMARTBAND, EDGE_HUB")
    location: Optional[str] = Field(default=None, max_length=255, description="Tên phòng (vd: Phòng khách)")
    group_id: Optional[UUID] = Field(default=None, description="ID nhóm khu vực thuộc về")
    elderly_id: Optional[UUID] = Field(default=None, description="ID cụ ông/bà đang đeo thiết bị")
    status_text: Optional[str] = Field(default=None, max_length=150)
    battery_level: Optional[int] = Field(default=None, ge=0, le=100)
    mac_address: Optional[str] = None
    ip_address: Optional[str] = None
    firmware_version: Optional[str] = None


class DeviceCreate(DeviceBase):
    """Schema Pydantic tạo mới thiết bị gắn với `house_id` và cấu hình ban đầu tùy chọn."""
    house_id: Optional[UUID] = None
    config: Optional[Union[DeviceConfigBase, DeviceConfigUpdate]] = None


class KitClaim(BaseModel):
    """Mã vạch người dùng quét để kích hoạt bộ thiết bị."""
    code: str = Field(min_length=6, max_length=100)


class KitMember(BaseModel):
    """Một thiết bị trong bộ do quản trị viên khai báo."""
    device_id: str = Field(min_length=3, max_length=100)
    name: str = Field(min_length=1, max_length=150)
    device_type: Literal["CAMERA", "SMARTBAND", "EDGE_HUB"]
    sub_title: Optional[str] = Field(default=None, max_length=255)
    mac_address: Optional[str] = Field(default=None, max_length=50)
    stream_url: Optional[str] = Field(default=None, max_length=512)


class KitCreate(BaseModel):
    """Khai báo bộ thiết bị dùng chung một mã vạch."""
    code: str = Field(min_length=6, max_length=100)
    name: str = Field(min_length=1, max_length=150)
    members: List[KitMember] = Field(min_length=1, max_length=10)


class DeviceUpdate(BaseModel):
    """Schema Pydantic cập nhật từng phần thông tin thiết bị, phòng nhóm, người đeo, pin và trạng thái kết nối."""
    name: Optional[str] = Field(default=None, max_length=150)
    sub_title: Optional[str] = Field(default=None, max_length=255)
    location: Optional[str] = Field(default=None, max_length=255)
    group_id: Optional[UUID] = None
    elderly_id: Optional[UUID] = None
    status_text: Optional[str] = None
    battery_level: Optional[int] = Field(default=None, ge=0, le=100)
    is_online: Optional[bool] = None
    mac_address: Optional[str] = None
    ip_address: Optional[str] = None
    firmware_version: Optional[str] = None


class DeviceOut(DeviceBase):
    """Schema Pydantic trả về chi tiết thiết bị, tên người cao tuổi đeo thiết bị, trạng thái online và cấu hình."""
    id: UUID
    owner_id: UUID
    house_id: Optional[UUID] = None
    wearer_name: Optional[str] = None
    is_online: bool
    last_heartbeat: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime
    config: Optional[DeviceConfigOut] = None

    model_config = {"from_attributes": True}


class DeviceStatus(BaseModel):
    """Schema Pydantic biểu diễn trạng thái trực tuyến, heartbeat gần nhất và mức pin của thiết bị."""
    device_id: str
    is_online: bool
    last_heartbeat: Optional[datetime] = None
    battery_level: Optional[int] = None
    status_text: Optional[str] = None
