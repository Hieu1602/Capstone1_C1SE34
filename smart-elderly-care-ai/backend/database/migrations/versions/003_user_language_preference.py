"""TỔNG QUAN FILE: Migration Alembic `003_user_language_preference` thêm tùy chọn ngôn ngữ cho bảng `users`.

Revision ID: 003_user_language_preference
Revises: 002_device_model_columns

- Vai trò: Lưu ngôn ngữ giao diện ưa thích (`'vi'` hoặc `'en'`) của từng tài khoản trong CSDL để đồng bộ
  nhất quán giữa Web, Mobile và thông báo đẩy từ backend.
- Ai gọi / Nơi sử dụng: Alembic migration runner (`alembic upgrade` / `alembic downgrade`).
- Luồng dữ liệu / Cách hoạt động: `upgrade()` thêm cột `preferred_language` (mặc định `'vi'`);
  `downgrade()` xóa cột này khỏi bảng `users`.
"""

from alembic import op
import sqlalchemy as sa


# Metadata định danh chuỗi phiên bản migration
revision = "003_user_language_preference"
down_revision = "002_device_model_columns"
branch_labels = None
depends_on = None


# Thêm cột ngôn ngữ ưu tiên preferred_language vào bảng users.
def upgrade() -> None:
    """Thêm cột `preferred_language` (chuỗi tối đa 5 ký tự, mặc định `'vi'`) vào bảng `users`."""
    op.add_column(
        "users",
        sa.Column("preferred_language", sa.String(length=5), nullable=False, server_default="vi"),
    )


# Xóa cột ngôn ngữ ưu tiên preferred_language khỏi bảng users.
def downgrade() -> None:
    """Hoàn tác migration: gỡ bỏ cột `preferred_language` khỏi bảng `users`."""
    op.drop_column("users", "preferred_language")
