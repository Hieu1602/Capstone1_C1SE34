"""
TỔNG QUAN FILE: emergency.py (schemas)
- Vai trò: Định nghĩa Pydantic DTO cho luồng gọi khẩn cấp 1 chạm (SOS 115) và gọi tổng đài hỗ trợ kỹ thuật CSKH 24/7.
- Ai gọi / Nơi sử dụng: Endpoint `/emergency/*` và `/support/*` phục vụ Mobile App.
- Luồng dữ liệu: Chặt chẽ hóa đầu vào bằng `extra="forbid"`, giới hạn tọa độ GPS hợp lệ và trả về số quay `dial_uri` + thống kê gửi thông báo.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class EmergencySOSRequest(BaseModel):
    """Schema nhận yêu cầu phát SOS khẩn cấp kèm địa chỉ, tọa độ GPS và lời nhắn."""
    address: str | None = Field(default=None, max_length=500)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    message: str | None = Field(default=None, max_length=500)

    model_config = ConfigDict(extra="forbid")


class EmergencySOSResponse(BaseModel):
    """Schema phản hồi yêu cầu SOS gồm số khẩn cấp, URI quay số và số thông báo đã đẩy."""
    status: Literal["accepted"]
    dial_number: str
    dial_uri: str
    notification_sent: int
    notification_failed: int


class SupportCallRequest(BaseModel):
    """Schema nhận yêu cầu kết nối tổng đài hỗ trợ kỹ thuật kèm chủ đề và ghi chú."""
    topic: str | None = Field(default="Hỗ trợ kết nối camera, vòng tay, hub AI", max_length=255)
    note: str | None = Field(default=None, max_length=500)

    model_config = ConfigDict(extra="forbid")


class SupportCallResponse(BaseModel):
    """Schema phản hồi yêu cầu gọi hỗ trợ gồm tên đường dây nóng, số điện thoại và URI quay số."""
    status: Literal["accepted"]
    hotline_name: str
    dial_number: str
    dial_uri: str

