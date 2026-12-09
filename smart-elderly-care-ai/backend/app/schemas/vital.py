"""
TỔNG QUAN FILE: vital.py (schemas)
- Vai trò: Định nghĩa Pydantic DTO cho dữ liệu chỉ số sinh hiệu (`VitalOut`, `VitalCreate`, `VitalCurrentOut`, `VitalStats`).
- Ai gọi / Nơi sử dụng: Các endpoint `/vitals/*`, `vitals_ws.py`, `mqtt_handlers.py`, `vital_state_machine.py`.
- Luồng dữ liệu: Tiếp nhận payload từ Smartband/Camera/Edge Hub -> trả về danh sách lịch sử (`VitalOut`), trạng thái tức thời (`VitalCurrentOut`) và thống kê min/max/avg (`VitalStats`).
"""

import uuid
from datetime import datetime
from typing import Optional

from pydantic import BaseModel


class VitalOut(BaseModel):
    """Schema đầu ra biểu diễn một bản ghi chỉ số sinh hiệu theo thời gian."""
    id: uuid.UUID
    time: datetime
    device_id: uuid.UUID
    heart_rate: Optional[int] = None
    spo2: Optional[int] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    skin_temp_max: Optional[float] = None
    person_count: Optional[int] = None
    fall_detected: Optional[bool] = None

    @property
    def recorded_at(self) -> datetime:
        """Bí danh tương thích ngược trả về mốc thời gian ghi nhận `self.time`."""
        return self.time

    model_config = {"from_attributes": True}


class VitalCreate(BaseModel):
    """Schema đầu vào cho phép tạo bản ghi sinh hiệu và nhận thêm các trường phụ mở rộng từ cảm biến."""
    device_id: Optional[str] = None
    time: Optional[datetime] = None
    heart_rate: Optional[int] = None
    spo2: Optional[int] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    skin_temp_max: Optional[float] = None
    person_count: Optional[int] = None
    fall_detected: Optional[bool] = False
    bracelet_battery: Optional[int] = None
    battery_level: Optional[int] = None
    battery: Optional[int] = None
    activity_state: Optional[str] = None
    activity: Optional[str] = None
    is_worn: Optional[bool] = True
    source: Optional[str] = None
    raw_payload: Optional[dict] = None

    model_config = {"extra": "allow"}


class VitalCurrentOut(BaseModel):
    """Schema biểu diễn trạng thái sinh hiệu tức thời, kết nối thiết bị, gia tốc và bước chân hiện tại."""
    heart_rate: Optional[int] = None
    spo2: Optional[int] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    skin_temp_max: Optional[float] = None
    body_temp: Optional[float] = None
    person_count: Optional[int] = 0
    fall_detected: bool = False
    timestamp: Optional[int] = None
    sound: Optional[str] = "Bình thường"
    bracelet_battery: Optional[int] = None
    bracelet_connected: bool = False
    edge_hub_connected: bool = False
    device_id: Optional[str] = None
    time: Optional[datetime] = None
    activity_state: Optional[str] = None
    is_worn: Optional[bool] = None
    steps: Optional[int] = None
    distance_m: Optional[int] = None
    calories_kcal: Optional[int] = None
    accel_x: Optional[float] = None
    accel_y: Optional[float] = None
    accel_z: Optional[float] = None
    accel_g: Optional[float] = None
    battery_state: Optional[str] = None
    raw_payload: Optional[dict] = None


class VitalStats(BaseModel):
    """Schema thống kê giá trị nhỏ nhất, lớn nhất, trung bình sinh hiệu và số lần té ngã trong kỳ."""
    device_id: uuid.UUID
    period_hours: int
    heart_rate_min: Optional[float] = None
    heart_rate_max: Optional[float] = None
    heart_rate_avg: Optional[float] = None
    spo2_min: Optional[float] = None
    spo2_max: Optional[float] = None
    spo2_avg: Optional[float] = None
    fall_count: int = 0
