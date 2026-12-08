"""
TỔNG QUAN FILE: incident.py (schemas)
- Vai trò: Định nghĩa Pydantic DTO cho API sự cố & cảnh báo (`IncidentOut` và `IncidentAck`).
- Ai gọi / Nơi sử dụng: Các endpoint `/incidents/*`, `crud_incident.py` và màn hình danh sách/chi tiết cảnh báo.
- Luồng dữ liệu: Ánh xạ bản ghi `Incident` sang JSON gồm thông tin bằng chứng media, trạng thái đã xử lý, số lần lặp và sinh hiệu đi kèm.
"""

import uuid
from datetime import datetime
from typing import Optional

from pydantic import BaseModel


class IncidentOut(BaseModel):
    """Schema trả về chi tiết một sự cố cảnh báo kèm bằng chứng video/ảnh, người xử lý và thông tin bệnh nhân."""
    id: uuid.UUID
    device_id: uuid.UUID
    elderly_id: Optional[uuid.UUID] = None
    house_id: Optional[uuid.UUID] = None
    alert_type: str
    alert_level: str
    message: str
    confidence: Optional[float] = None
    sources: Optional[str] = None
    video_clip_url: Optional[str] = None
    thumbnail_url: Optional[str] = None
    is_acknowledged: bool
    acknowledged_by: Optional[uuid.UUID] = None
    acknowledged_by_name: Optional[str] = None
    acknowledged_at: Optional[datetime] = None
    notes: Optional[str] = None
    repeat_count: Optional[int] = 1
    repeat_badge: Optional[str] = None
    patient_name: Optional[str] = None
    heart_rate: Optional[int] = None
    spo2: Optional[int] = None
    created_at: datetime

    model_config = {"from_attributes": True}


class IncidentAck(BaseModel):
    """Schema chứa ghi chú tùy chọn khi người dùng xác nhận đã xử lý sự cố."""
    notes: Optional[str] = None
