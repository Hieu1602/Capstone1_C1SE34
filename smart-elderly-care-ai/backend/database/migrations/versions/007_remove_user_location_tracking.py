"""TỔNG QUAN FILE: Migration Alembic `007_remove_user_location` gỡ bỏ các cột định vị khỏi bảng `users`.

Revision ID: 007_remove_user_location
Revises: 006_user_location_tracking

- Vai trò: Dọn dẹp 4 cột định vị (`location_address`, `location_longitude`, `location_latitude`,
  `location_enabled`) ra khỏi hồ sơ tài khoản khi thay đổi thiết kế lưu trữ.
- Ai gọi / Nơi sử dụng: Alembic CLI (`alembic upgrade` / `alembic downgrade`), là một nhánh trước khi merge tại `97ac06294dc2`.
- Luồng dữ liệu / Cách hoạt động: `upgrade()` dùng `DROP COLUMN IF EXISTS` an toàn tránh lỗi nếu cột không tồn tại;
  `downgrade()` tạo lại đủ 4 cột như ban đầu.
"""

from alembic import op
import sqlalchemy as sa


# Thông tin revision dùng cho một trong hai nhánh lịch sử trước khi gộp head
revision = "007_remove_user_location"
down_revision = "006_user_location_tracking"
branch_labels = None
depends_on = None


# Xóa các cột theo dõi vị trí khỏi bảng users nếu chúng tồn tại.
def upgrade() -> None:
    """Thực thi DDL `DROP COLUMN IF EXISTS` gỡ 4 cột định vị khỏi bảng `users`."""
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_address")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_longitude")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_latitude")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_enabled")


# Khôi phục lại các cột theo dõi vị trí cho bảng users.
def downgrade() -> None:
    """Hoàn tác migration: tạo lại 4 cột theo dõi vị trí trên bảng `users`."""
    op.add_column(
        "users",
        sa.Column("location_enabled", sa.Boolean(), nullable=False, server_default="true"),
    )
    op.add_column("users", sa.Column("location_latitude", sa.Float(), nullable=True))
    op.add_column("users", sa.Column("location_longitude", sa.Float(), nullable=True))
    op.add_column("users", sa.Column("location_address", sa.String(length=500), nullable=True))
