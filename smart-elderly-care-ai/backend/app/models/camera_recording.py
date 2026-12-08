"""
TỔNG QUAN FILE: camera_recording.py (models)
- Vai trò: Định nghĩa ORM Model `CameraRecording` (bảng `camera_recordings`) lưu metadata các đoạn video ghi hình riêng tư trên S3.
- Ai gọi / Nơi sử dụng: `camera_archive.py`, `camera_hls.py` và dịch vụ kiểm tra/ký presigned URL `video_storage.py`.
- Luồng dữ liệu: Lưu `object_key`, `kind`, `started_at`, `duration`, `size_bytes` gắn với `device_id` (và `incident_id` tùy chọn) để chỉ ký URL sau khi phân quyền hợp lệ.
"""
from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, Float, ForeignKey, Index, BigInteger, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class CameraRecording(Base):
    """ORM Model ánh xạ bảng `camera_recordings` lưu thông tin các đoạn video ghi hình camera theo dòng thời gian."""
    __tablename__ = "camera_recordings"
    __table_args__ = (Index("ix_camera_recordings_timeline", "device_id", "started_at", "id"),)

    id: Mapped[UUID] = mapped_column(primary_key=True)
    device_id: Mapped[UUID] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"), nullable=False)
    object_key: Mapped[str] = mapped_column(String(255), unique=True)
    kind: Mapped[str] = mapped_column(String(20))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    duration: Mapped[float] = mapped_column(Float)
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    # Evidence can arrive before the MQTT incident, so it deliberately has no FK.
    incident_id: Mapped[UUID | None] = mapped_column(index=True)
