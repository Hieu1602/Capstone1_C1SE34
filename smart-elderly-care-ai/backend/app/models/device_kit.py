"""
TỔNG QUAN FILE: device_kit.py (models)
- Vai trò: `DeviceKit` là một bộ thiết bị bán kèm nhau (E-Hub + camera + đồng hồ) kích hoạt bằng một mã vạch;
  `DeviceArchive`/`DeviceArchiveRow` là kho cất riêng dữ liệu của chủ cũ khi gỡ thiết bị hoặc xóa tài khoản.
- Ai gọi / Nơi sử dụng: `app/services/device_kits.py`.
- Luồng dữ liệu: Bộ chưa có chủ thì KHÔNG có dòng nào trong `devices`; thông tin phần cứng nằm ở `members`.
  Khi kích hoạt, thiết bị được tạo lại với đúng UUID cũ để camera/E-Hub không phải cấu hình lại.
"""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Identity, Index, String
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.core.database import Base


class DeviceKit(Base):
    """Bộ thiết bị dùng chung một mã vạch; `house_id` rỗng nghĩa là chưa có chủ và mã đang dùng được."""
    __tablename__ = "device_kits"
    __table_args__ = (Index("ix_device_kits_members", "members", postgresql_using="gin"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Nội dung mã vạch sau khi app chuẩn hóa, ví dụ CAM_SN_22550A3009164
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    # [{"id", "device_id", "name", "device_type", "sub_title", "mac_address", "stream_url"}]
    members: Mapped[list] = mapped_column(JSONB, nullable=False)
    # Nhà bị xóa theo bất kỳ đường nào thì mã tự được giải phóng
    house_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("houses.id", ondelete="SET NULL"), nullable=True, index=True
    )
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class DeviceArchive(Base):
    """Một gói dữ liệu cũ. Cố ý không có khóa ngoại tới user/house/device vì các dòng đó sẽ bị xóa."""
    __tablename__ = "device_archives"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    former_owner_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    former_house_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    reason: Mapped[str] = mapped_column(String(50), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class DeviceArchiveRow(Base):
    """Bản sao nguyên vẹn một dòng dữ liệu cũ. Không có API nào đọc bảng này."""
    __tablename__ = "device_archive_rows"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    archive_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("device_archives.id", ondelete="CASCADE"), nullable=False, index=True
    )
    table_name: Mapped[str] = mapped_column(String(50), nullable=False)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)
