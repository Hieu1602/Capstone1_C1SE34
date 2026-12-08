"""
TỔNG QUAN FILE: support.py (schemas)
- Vai trò: Định nghĩa Pydantic DTO cho Tổng đài hỗ trợ CSKH 24/7 (`SupportTicket*`, `SupportHotlineOut`), FAQ và tài liệu hướng dẫn (`UserGuideSection`, `ProjectDocOut`).
- Ai gọi / Nơi sử dụng: Các endpoint `/support/*` phục vụ màn hình Hỗ trợ khách hàng & Giới thiệu dự án trên Mobile/Web.
- Luồng dữ liệu: Validate phiếu yêu cầu hỗ trợ gửi lên và cấu trúc JSON đường dây nóng, câu hỏi thường gặp, tài liệu kiến trúc AIoT.
"""

import uuid
from datetime import datetime
from typing import Any, List, Optional
from pydantic import BaseModel, Field


class SupportTicketCreate(BaseModel):
    """Schema nhận yêu cầu tạo phiếu hỗ trợ kỹ thuật theo chủ đề và loại thiết bị."""
    topic: str = Field(
        default="Hỗ trợ kết nối camera, vòng tay, hub AI",
        description="Chủ đề yêu cầu hỗ trợ",
    )
    device_type: Optional[str] = Field(
        default="all",
        description="Loại thiết bị: camera, smartband, hub, app, other",
    )
    phone: Optional[str] = Field(default=None, description="Số điện thoại liên hệ")
    note: Optional[str] = Field(
        default=None, description="Mô tả chi tiết tình trạng gặp phải"
    )


class SupportTicketOut(BaseModel):
    """Schema trả về chi tiết một phiếu yêu cầu hỗ trợ kỹ thuật."""
    id: uuid.UUID
    user_id: Optional[uuid.UUID] = None
    user_name: str
    phone: str
    topic: str
    device_type: str
    note: Optional[str] = None
    status: str
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class SupportHotlineOut(BaseModel):
    """Schema trả về thông tin tổng đài CSKH, kênh liên hệ và các chủ đề hỗ trợ."""
    hotline_name: str
    hotline_number: str
    dial_uri: str
    operating_hours: str
    description: str
    support_channels: List[dict[str, str]]
    support_topics: List[str]


class FAQItem(BaseModel):
    """Schema mô tả một câu hỏi thường gặp kèm câu trả lời và phân loại."""
    question: str
    answer: str
    category: str


class UserGuideSection(BaseModel):
    """Schema biểu diễn một mục hướng dẫn sử dụng theo từng bước và mẹo hữu ích."""
    id: str
    title: str
    icon: str
    badge: str
    description: str
    steps: List[str]
    tips: List[str]


class ProjectDocOut(BaseModel):
    """Schema trả về tài liệu giới thiệu kiến trúc hệ thống, mô hình AI và danh mục thiết bị IoT."""
    project_name: str
    project_code: str
    version: str
    tagline: str
    description: str
    objectives: List[str]
    architecture: dict[str, Any]
    ai_models: List[dict[str, str]]
    iot_devices: List[dict[str, str]]
    user_guides: List[UserGuideSection]
    hotline_info: SupportHotlineOut

