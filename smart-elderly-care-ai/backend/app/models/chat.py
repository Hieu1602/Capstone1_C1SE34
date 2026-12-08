"""
TỔNG QUAN FILE: chat.py (backend/app/models/chat.py)
- Vai trò: Định nghĩa 2 bảng SQLAlchemy ORM lưu lịch sử trò chuyện với Trợ lý AI SmartCare:
  `ChatSession` (bảng `chat_sessions`) và `ChatMessage` (bảng `chat_messages`).
- Nơi sử dụng: Các endpoint trong `chatbot.py` để tạo phiên chat, lưu câu hỏi/câu trả lời và hiển thị lại lịch sử.
- Quan hệ dữ liệu: Một `User` có nhiều `ChatSession`; một `ChatSession` có nhiều `ChatMessage` được sắp xếp
  theo `created_at` và tự động xóa theo cascade khi xóa phiên (tuân thủ quy tắc BR-4).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import Boolean, DateTime, ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.house import House


class ChatSession(Base):
    """
    ORM Model cho bảng `chat_sessions` — đại diện cho một cuộc hội thoại với Trợ lý AI SmartCare.

    Chứa thông tin chủ phiên (`user_id`), căn nhà ngữ cảnh (`house_id`), tiêu đề tự động cắt 30 ký tự (`title`),
    tên mô hình AI (`model_name`) và danh sách tin nhắn con (`messages`).
    """

    __tablename__ = "chat_sessions"

    # Khóa chính UUID, khóa ngoại chủ phiên và căn nhà gắn kèm (nếu có)
    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    house_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("houses.id", ondelete="SET NULL"),
        nullable=True,
    )
    # Tiêu đề tóm tắt (mặc định 30 ký tự đầu câu hỏi), model AI và trạng thái hoạt động
    title: Mapped[str] = mapped_column(
        String(200), nullable=False, default="Cuộc trò chuyện"
    )
    model_name: Mapped[str] = mapped_column(
        String(100), nullable=False, default="SmartCare Flash 1"
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    # Quan hệ 1-N tự động xóa tin nhắn khi xóa phiên và sắp xếp theo thời gian tăng dần
    # Relationships
    messages: Mapped[list["ChatMessage"]] = relationship(
        "ChatMessage",
        back_populates="session",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="ChatMessage.created_at",
        lazy="selectin",
    )
    user: Mapped["User"] = relationship("User", lazy="selectin")


class ChatMessage(Base):
    """
    ORM Model cho bảng `chat_messages` — lưu từng lượt hỏi/đáp trong một `ChatSession`.

    Mỗi dòng ghi rõ vai trò người gửi (`sender`: `'user'` hoặc `'ai'`), nội dung `text` và cờ báo lỗi `is_error`.
    """

    __tablename__ = "chat_messages"

    # Khóa chính UUID, khóa ngoại chủ phiên và căn nhà gắn kèm (nếu có)
    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # Khóa ngoại phiên chat cha, vai trò người gửi ('user' | 'ai'), nội dung và cờ lỗi AI
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("chat_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    sender: Mapped[str] = mapped_column(
        String(10), nullable=False  # 'user' | 'ai'
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    is_error: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), index=True
    )

    # Relationships
    session: Mapped["ChatSession"] = relationship(
        "ChatSession", back_populates="messages"
    )
