"""TỔNG QUAN FILE: Migration Alembic `008_camera_recordings` tạo bảng lưu metadata video/ảnh camera.

Revision ID: 008_camera_recordings
Revises: 503241ecffea

- Vai trò: Lưu chỉ mục khóa đối tượng S3/archive (`object_key`), phân loại (`kind`), thời điểm bắt đầu
  (`started_at`), thời lượng, dung lượng và liên kết sự cố (`incident_id`) phục vụ phát lại HLS/playback.
- Ai gọi / Nơi sử dụng: Alembic CLI (`alembic upgrade` / `alembic downgrade`), gắn với API `/camera/archive/*`.
- Luồng dữ liệu / Cách hoạt động: `upgrade()` tạo bảng `camera_recordings` và 2 index tối ưu truy vấn
  timeline (`device_id`, `started_at`, `id`) & tìm theo `incident_id`; `downgrade()` xóa bảng này.
"""
from alembic import op
import sqlalchemy as sa

# Định danh migration 008 nối sau revision sync 503241ecffea
revision = "008_camera_recordings"
down_revision = "503241ecffea"
branch_labels = None
depends_on = None


# Tạo bảng camera_recordings lưu trữ thông tin các đoạn video ghi hình camera.
def upgrade():
    """Tạo bảng `camera_recordings` cùng index theo timeline thiết bị và khóa ngoại sự cố."""
    # Lưu metadata từng đoạn video/snapshot trên object storage mà không sửa các bảng hiện có
    op.create_table("camera_recordings",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("device_id", sa.Uuid(), sa.ForeignKey("devices.id"), nullable=False),
        sa.Column("object_key", sa.String(255), nullable=False, unique=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("duration", sa.Float(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("incident_id", sa.Uuid(), nullable=True))
    # Hai chỉ mục hỗ trợ truy vấn phân trang keyset trên timeline và tìm clip gắn sự cố
    op.create_index("ix_camera_recordings_timeline", "camera_recordings", ["device_id", "started_at", "id"])
    op.create_index("ix_camera_recordings_incident_id", "camera_recordings", ["incident_id"])


# Xóa bảng camera_recordings khi hoàn tác migration.
def downgrade():
    """Hoàn tác migration: xóa bảng `camera_recordings`."""
    op.drop_table("camera_recordings")
