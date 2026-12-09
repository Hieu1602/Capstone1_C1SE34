"""TỔNG QUAN FILE: Migration Alembic `002_device_model_columns` bổ sung cột metadata cho bảng `devices`.

- Vai trò: Đồng bộ schema bảng `devices` với ORM model hiện tại bằng cách thêm các cột mô tả phần cứng,
  pin, địa chỉ MAC/IP và liên kết tới hộ gia đình (`houses`), nhóm (`device_groups`) và người cao tuổi.
- Ai gọi / Nơi sử dụng: Alembic CLI (`alembic upgrade` / `alembic downgrade`).
- Luồng dữ liệu / Cách hoạt động: `upgrade()` thêm 10 cột mới kèm 3 khóa ngoại (`CASCADE`/`SET NULL`);
  `downgrade()` gỡ 3 khóa ngoại và xóa các cột theo thứ tự ngược lại.

Revision ID: 002_device_model_columns
Revises: 001_create_sprint_schema
"""

from alembic import op
import sqlalchemy as sa


revision = "002_device_model_columns"
down_revision = "001_create_sprint_schema"
branch_labels = None
depends_on = None


# Bổ sung các cột thông tin thiết bị mới vào bảng devices.
def upgrade() -> None:
    """Thêm 10 cột metadata phần cứng/quan hệ và 3 ràng buộc khóa ngoại vào bảng `devices`."""
    # Thêm cột loại thiết bị, tên phụ, pin, IP/MAC và liên kết house/group/elderly
    op.add_column("devices", sa.Column("sub_title", sa.String(length=255), nullable=True))
    op.add_column(
        "devices",
        sa.Column("device_type", sa.String(length=30), nullable=False, server_default="CAMERA"),
    )
    op.add_column("devices", sa.Column("status_text", sa.String(length=150), nullable=True))
    op.add_column("devices", sa.Column("battery_level", sa.SmallInteger(), nullable=True))
    op.add_column("devices", sa.Column("mac_address", sa.String(length=50), nullable=True))
    op.add_column("devices", sa.Column("ip_address", sa.String(length=45), nullable=True))
    op.add_column("devices", sa.Column("house_id", sa.UUID(), nullable=True))
    op.add_column("devices", sa.Column("group_id", sa.UUID(), nullable=True))
    op.add_column("devices", sa.Column("elderly_id", sa.UUID(), nullable=True))
    op.add_column(
        "devices",
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )

    # Gắn 3 khóa ngoại tới houses, device_groups và elderly_profiles
    op.create_foreign_key(
        "fk_devices_house_id", "devices", "houses", ["house_id"], ["id"], ondelete="CASCADE"
    )
    op.create_foreign_key(
        "fk_devices_group_id", "devices", "device_groups", ["group_id"], ["id"], ondelete="SET NULL"
    )
    op.create_foreign_key(
        "fk_devices_elderly_id", "devices", "elderly_profiles", ["elderly_id"], ["id"], ondelete="SET NULL"
    )


# Gỡ bỏ khóa ngoại và các cột đã thêm khỏi bảng devices.
def downgrade() -> None:
    """Hoàn tác migration: xóa 3 khóa ngoại trước rồi gỡ từng cột đã bổ sung khỏi bảng `devices`."""
    op.drop_constraint("fk_devices_elderly_id", "devices", type_="foreignkey")
    op.drop_constraint("fk_devices_group_id", "devices", type_="foreignkey")
    op.drop_constraint("fk_devices_house_id", "devices", type_="foreignkey")
    op.drop_column("devices", "updated_at")
    op.drop_column("devices", "elderly_id")
    op.drop_column("devices", "group_id")
    op.drop_column("devices", "house_id")
    op.drop_column("devices", "ip_address")
    op.drop_column("devices", "mac_address")
    op.drop_column("devices", "battery_level")
    op.drop_column("devices", "status_text")
    op.drop_column("devices", "device_type")
    op.drop_column("devices", "sub_title")
