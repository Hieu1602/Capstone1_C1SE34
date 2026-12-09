"""TỔNG QUAN FILE: Migration Alembic `005_user_vibration_preference` thêm cấu hình rung cảnh báo.

Revision ID: 005_user_vibration_preference
Revises: 004_user_font_preferences

- Vai trò: Lưu trạng thái bật/tắt rung phản hồi (`vibration_enabled`) gắn với từng tài khoản người dùng.
- Ai gọi / Nơi sử dụng: Alembic CLI (`alembic upgrade` / `alembic downgrade`), đồng bộ thiết lập rung trên Mobile/Web.
- Luồng dữ liệu / Cách hoạt động: `upgrade()` thêm cột boolean `vibration_enabled` mặc định `true`;
  `downgrade()` xóa cột này khỏi bảng `users`.
"""

from alembic import op
import sqlalchemy as sa


# Định danh phiên bản migration và liên kết về revision 004
revision = "005_user_vibration_preference"
down_revision = "004_user_font_preferences"
branch_labels = None
depends_on = None


# Thêm cột cấu hình bật tắt rung vibration_enabled vào bảng users.
def upgrade() -> None:
    """Thêm cột boolean `vibration_enabled` (không null, mặc định bật `true`) vào bảng `users`."""
    op.add_column(
        "users",
        sa.Column("vibration_enabled", sa.Boolean(), nullable=False, server_default="true"),
    )


# Xóa cột cấu hình rung vibration_enabled khỏi bảng users.
def downgrade() -> None:
    """Hoàn tác migration: gỡ bỏ cột `vibration_enabled` khỏi bảng `users`."""
    op.drop_column("users", "vibration_enabled")
