"""Request and response schemas for one-touch emergency SOS."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


# Schema Pydantic nhận yêu cầu SOS khẩn cấp kèm địa chỉ, tọa độ và lời nhắn
class EmergencySOSRequest(BaseModel):
    address: str | None = Field(default=None, max_length=500)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    message: str | None = Field(default=None, max_length=500)

    model_config = ConfigDict(extra="forbid")


# Schema Pydantic phản hồi yêu cầu SOS gồm số gọi khẩn cấp và số lượng thông báo
class EmergencySOSResponse(BaseModel):
    status: Literal["accepted"]
    dial_number: str
    dial_uri: str
    notification_sent: int
    notification_failed: int


# Schema Pydantic nhận yêu cầu gọi hỗ trợ kỹ thuật kèm chủ đề và ghi chú
class SupportCallRequest(BaseModel):
    topic: str | None = Field(default="Hỗ trợ kết nối camera, vòng tay, hub AI", max_length=255)
    note: str | None = Field(default=None, max_length=500)

    model_config = ConfigDict(extra="forbid")


# Schema Pydantic phản hồi yêu cầu gọi hỗ trợ gồm tên đường dây nóng và số quay
class SupportCallResponse(BaseModel):
    status: Literal["accepted"]
    hotline_name: str
    dial_number: str
    dial_uri: str

