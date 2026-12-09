"""TỔNG QUAN FILE: Migration Alembic `004_user_font_preferences` lưu tùy chọn cỡ chữ người dùng.

Revision ID: 004_user_font_preferences
Revises: 003_user_language_preference

- Vai trò: Hỗ trợ tính năng hỗ trợ thị lực cho người cao tuổi bằng cách lưu chế độ cỡ chữ
  (`font_size_mode`: `'system'` hoặc `'custom'`) và mức phóng chữ (`custom_font_scale`) trong bảng `users`.
- Ai gọi / Nơi sử dụng: Alembic CLI (`alembic upgrade` / `alembic downgrade`), phục vụ API `/users/me/font-preferences`.
- Luồng dữ liệu / Cách hoạt động: `upgrade()` thêm 2 cột với giá trị mặc định `'system'` và `2`;
  `downgrade()` xóa lần lượt 2 cột này theo thứ tự đảo ngược.
"""

from alembic import op
import sqlalchemy as sa


# Thông tin phiên bản và revision cha của migration
revision = "004_user_font_preferences"
down_revision = "003_user_language_preference"
branch_labels = None
depends_on = None


# Thêm hai cột tùy chọn cỡ chữ giao diện vào bảng users.
def upgrade() -> None:
    """Thêm cột `font_size_mode` và `custom_font_scale` với giá trị mặc định cho người dùng hiện có."""
    # Lưu chế độ chọn kích thước chữ theo hệ thống ('system') hay người dùng tự chỉnh ('custom')
    op.add_column(
        "users",
        sa.Column("font_size_mode", sa.String(length=20), nullable=False, server_default="system"),
    )
    # Lưu bậc phóng to chữ tùy chỉnh (mặc định mức 2 - tiêu chuẩn)
    op.add_column(
        "users",
        sa.Column("custom_font_scale", sa.Integer(), nullable=False, server_default="2"),
    )


# Xóa hai cột tùy chọn cỡ chữ giao diện khỏi bảng users.
def downgrade() -> None:
    """Hoàn tác migration: xóa `custom_font_scale` và `font_size_mode` khỏi bảng `users`."""
    op.drop_column("users", "custom_font_scale")
    op.drop_column("users", "font_size_mode")
