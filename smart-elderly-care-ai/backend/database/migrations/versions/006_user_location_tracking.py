"""TỔNG QUAN FILE: Migration Alembic `006_user_location_tracking` thêm thông tin định vị vào bảng `users`.

Revision ID: 006_user_location_tracking
Revises: 005_user_vibration_preference

- Vai trò: Bổ sung các cột lưu quyền chia sẻ vị trí (`location_enabled`), tọa độ GPS (`location_latitude`,
  `location_longitude`) và địa chỉ chữ (`location_address`) cho người dùng.
- Ai gọi / Nơi sử dụng: Alembic CLI (`alembic upgrade` / `alembic downgrade`).
- Luồng dữ liệu / Cách hoạt động: `upgrade()` thêm 4 cột định vị vào `users`; `downgrade()` xóa lần lượt 4 cột này.
"""

from alembic import op
import sqlalchemy as sa


# Mã revision và revision tiền nhiệm trực tiếp (005)
revision = "006_user_location_tracking"
down_revision = "005_user_vibration_preference"
branch_labels = None
depends_on = None


# Thêm các cột theo dõi vị trí người dùng vào bảng users.
def upgrade() -> None:
    """Thêm 4 cột lưu cài đặt và tọa độ/địa chỉ định vị cho tài khoản người dùng."""
    # Mặc định bật cờ chia sẻ vị trí, các trường tọa độ/địa chỉ ban đầu cho phép NULL
    op.add_column(
        "users",
        sa.Column("location_enabled", sa.Boolean(), nullable=False, server_default="true"),
    )
    op.add_column(
        "users",
        sa.Column("location_latitude", sa.Float(), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column("location_longitude", sa.Float(), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column("location_address", sa.String(length=500), nullable=True),
    )


# Xóa các cột theo dõi vị trí khỏi bảng users khi hoàn tác.
def downgrade() -> None:
    """Hoàn tác migration: gỡ 4 cột định vị khỏi bảng `users` theo thứ tự đảo ngược."""
    op.drop_column("users", "location_address")
    op.drop_column("users", "location_longitude")
    op.drop_column("users", "location_latitude")
    op.drop_column("users", "location_enabled")
