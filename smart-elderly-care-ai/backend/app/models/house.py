"""
TỔNG QUAN FILE: house.py (models)
- Vai trò: Định nghĩa SQLAlchemy ORM Model `House` (bảng `houses` - căn nhà/chế độ an ninh) và `HouseMember` (bảng `house_members` - thành viên gia đình/bác sĩ & quyền chi tiết).
- Ai gọi / Nơi sử dụng: `crud_house.py`, `crud_device.py`, `crud_incident.py`, `crud/doctor/*` và phân quyền người dùng.
- Luồng dữ liệu: Một `House` sở hữu nhiều `HouseMember`, `DeviceGroup`, `Device` và `ElderlyProfile`, kiểm soát quyền xem sức khỏe, xem camera và thao tác.
"""

from __future__ import annotations

from typing import TYPE_CHECKING
import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.device import Device
    from app.models.device_group import DeviceGroup
    from app.models.elderly_profile import ElderlyProfile


class House(Base):
    """
    Bảng đại diện cho một căn nhà/hộ gia đình nơi triển khai hệ thống IoT chăm sóc người cao tuổi.
    Một căn nhà có thể bao gồm nhiều nhóm khu vực (phòng), nhiều thiết bị và nhiều thành viên.
    """
    __tablename__ = "houses"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(String(150), nullable=False, default="Nhà của tôi")
    address: Mapped[str | None] = mapped_column(String(300), nullable=True)
    
    # Chế độ bảo vệ an ninh hiện tại của ngôi nhà: HOME, AWAY, DISARM, ALARM, PRIVACY
    current_mode: Mapped[str] = mapped_column(
        String(20), nullable=False, default="HOME"
    )

    # Chủ sở hữu / người quản trị chính của căn nhà
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    # ---- Relationships ----
    owner: Mapped["User"] = relationship("User", back_populates="owned_houses")
    members: Mapped[list["HouseMember"]] = relationship(
        "HouseMember", back_populates="house", cascade="all, delete-orphan"
    )
    device_groups: Mapped[list["DeviceGroup"]] = relationship(
        "DeviceGroup", back_populates="house", cascade="all, delete-orphan"
    )
    devices: Mapped[list["Device"]] = relationship(
        "Device", back_populates="house", cascade="all, delete-orphan"
    )
    elderly_profiles: Mapped[list["ElderlyProfile"]] = relationship(
        "ElderlyProfile", back_populates="house", cascade="all, delete-orphan"
    )


class HouseMember(Base):
    """
    Bảng liên kết thành viên gia đình, người chăm sóc (Caregiver), hoặc Bác sĩ với căn nhà.
    """
    __tablename__ = "house_members"
    __table_args__ = (
        UniqueConstraint("house_id", "user_id", name="uq_house_member"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    house_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("houses.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )

    # Vai trò trong gia đình: OWNER, CAREGIVER, DOCTOR, RELATIVE
    role_in_house: Mapped[str] = mapped_column(String(50), default="MEMBER", nullable=False)
    # Quyền hạn thao tác: ADMIN, EDIT, VIEW, OPERATOR
    permissions: Mapped[str] = mapped_column(String(50), default="VIEW", nullable=False)
    status: Mapped[str] = mapped_column(String(30), default="ACTIVE", server_default="ACTIVE", nullable=False)

    # Phân quyền chi tiết (RBAC) cho Thành viên:
    can_view_health: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)
    can_view_camera: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)
    can_handle_emergency: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)
    can_manage_devices: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    can_manage_records: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)

    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    # Relationships
    house: Mapped["House"] = relationship("House", back_populates="members")
    user: Mapped["User"] = relationship("User", back_populates="house_memberships")

