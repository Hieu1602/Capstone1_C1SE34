"""
TỔNG QUAN FILE: user.py (models)
- Vai trò: Định nghĩa SQLAlchemy ORM Model `User` (bảng `users`) cùng hằng số vai trò (`UserRole`) và trạng thái khóa (`UserStatus`).
- Ai gọi / Nơi sử dụng: Toàn bộ các CRUD, endpoint xác thực, phân quyền nhà (`HouseMember`) và quản trị tài khoản.
- Luồng dữ liệu: Ánh xạ cột CSDL gồm thông tin đăng nhập, cài đặt cá nhân (ngôn ngữ/font/âm thanh/2FA), chuyên môn bác sĩ (CCHN/chuyên khoa) và cờ khóa tài khoản.
"""
# pyright: reportMissingImports=false

from __future__ import annotations

from typing import TYPE_CHECKING
import uuid
from datetime import datetime

if TYPE_CHECKING:
    from app.models.device import Device
    from app.models.house import House, HouseMember
    from app.models.user_terminal import UserTerminal, UserLoginHistory

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.database import Base


class UserRole(str):
    """Tập hằng số chuỗi định nghĩa các vai trò tài khoản trong hệ thống (`owner`, `member`, `caregiver`, `doctor`, `admin`)."""
    OWNER     = "owner"
    USER      = "owner"
    MEMBER    = "member"
    CAREGIVER = "caregiver"
    DOCTOR    = "doctor"
    ADMIN     = "admin"


class UserStatus(str):
    """Tập hằng số chuỗi định nghĩa trạng thái hoạt động hoặc khóa tài khoản (`active`, `locked_auto`, `locked_admin`)."""
    ACTIVE       = "active"
    LOCKED_AUTO  = "locked_auto"
    LOCKED_ADMIN = "locked_admin"


class User(Base):
    """ORM Model ánh xạ bảng `users` lưu tài khoản, mật khẩu băm bcrypt, tùy chọn cá nhân, thông tin bác sĩ và kiểm soát bảo mật."""
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    full_name: Mapped[str] = mapped_column(String(255), nullable=False)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    phone: Mapped[str | None] = mapped_column(
        String(20), unique=True, index=True, nullable=True
    )
    avatar_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    role: Mapped[str] = mapped_column(
        String(20), nullable=False, default="member"
    )
    preferred_language: Mapped[str] = mapped_column(
        String(5), nullable=False, default="vi", server_default="vi"
    )
    font_size_mode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="system", server_default="system"
    )
    custom_font_scale: Mapped[int] = mapped_column(
        Integer, nullable=False, default=2, server_default="2"
    )
    vibration_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    notifications_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    alert_sound_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    critical_alert_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    two_factor_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # Người dùng tự đồng ý cho camera trong nhà dùng ảnh đại diện để nhận ra mình (mặc định tắt)
    camera_face_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    cchn_number: Mapped[str | None] = mapped_column(String(50), nullable=True)
    specialty: Mapped[str | None] = mapped_column(String(255), nullable=True)
    workplace: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    status: Mapped[str] = mapped_column(
        String(30), nullable=False, default=UserStatus.ACTIVE, server_default=UserStatus.ACTIVE
    )
    lock_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    locked_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    lock_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    failed_login_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    token_version: Mapped[int] = mapped_column(Integer, default=1, server_default="1", nullable=False)
    fcm_token: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    last_login_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    # Relationships (dùng lazy="select" an toàn, tránh tự động trigger queries khi bảng chưa có)
    devices: Mapped[list["Device"]] = relationship(  # noqa: F821
        "Device", back_populates="owner", lazy="select"
    )
    owned_houses: Mapped[list["House"]] = relationship(  # noqa: F821
        "House", back_populates="owner", cascade="all, delete-orphan", lazy="select"
    )
    house_memberships: Mapped[list["HouseMember"]] = relationship(  # noqa: F821
        "HouseMember", back_populates="user", cascade="all, delete-orphan", lazy="select"
    )
    terminals: Mapped[list["UserTerminal"]] = relationship(  # noqa: F821
        "UserTerminal", back_populates="user", cascade="all, delete-orphan", lazy="select"
    )
    login_histories: Mapped[list["UserLoginHistory"]] = relationship(  # noqa: F821
        "UserLoginHistory", back_populates="user", cascade="all, delete-orphan", lazy="select"
    )
