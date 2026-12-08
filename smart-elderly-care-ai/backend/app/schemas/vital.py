"""
vital.py – Pydantic Schemas cho Vital Signs endpoints.
"""

import uuid
from datetime import datetime
from typing import Optional

from pydantic import BaseModel


# Schema đầu ra chứa các chỉ số sinh hiệu đã ghi nhận của thiết bị.
class VitalOut(BaseModel):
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

    # Thuộc tính trả về thời gian ghi nhận chỉ số sinh hiệu từ trường time.
    @property
    def recorded_at(self) -> datetime:
        return self.time

    model_config = {"from_attributes": True}


# Schema đầu vào để tạo mới bản ghi chỉ số sinh hiệu và té ngã.
class VitalCreate(BaseModel):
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


# Schema biểu diễn các chỉ số sinh hiệu và trạng thái té ngã hiện tại.
class VitalCurrentOut(BaseModel):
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


# Schema thống kê giá trị tối thiểu, tối đa, trung bình sinh hiệu và té ngã.
class VitalStats(BaseModel):
    device_id: uuid.UUID
    period_hours: int
    heart_rate_min: Optional[float] = None
    heart_rate_max: Optional[float] = None
    heart_rate_avg: Optional[float] = None
    spo2_min: Optional[float] = None
    spo2_max: Optional[float] = None
    spo2_avg: Optional[float] = None
    fall_count: int = 0
