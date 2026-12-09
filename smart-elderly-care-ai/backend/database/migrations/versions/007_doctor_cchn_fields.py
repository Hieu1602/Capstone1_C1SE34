"""TỔNG QUAN FILE: Migration Alembic `007_doctor_cchn_fields` bổ sung thông tin hành nghề bác sĩ.

Revision ID: 007_doctor_cchn_fields
Revises: 006_user_location_tracking

- Vai trò: Lưu số chứng chỉ hành nghề (`cchn_number`), chuyên khoa (`specialty`) và đơn vị công tác
  (`workplace`) trực tiếp trên bảng `users` cho tài khoản vai trò bác sĩ.
- Ai gọi / Nơi sử dụng: Alembic CLI (`alembic upgrade` / `alembic downgrade`).
- Luồng dữ liệu / Cách hoạt động: `upgrade()` thêm 3 cột nullable (tương thích tài khoản không phải bác sĩ);
  `downgrade()` xóa 3 cột theo thứ tự đảo ngược.
"""

from alembic import op
import sqlalchemy as sa


# Mã định danh migration và revision tiền nhiệm 006
revision = "007_doctor_cchn_fields"
down_revision = "006_user_location_tracking"
branch_labels = None
depends_on = None


# Thêm các cột thông tin chứng chỉ hành nghề bác sĩ vào bảng users.
def upgrade() -> None:
    """Thêm 3 cột `cchn_number`, `specialty`, `workplace` (nullable) vào bảng `users`."""
    # Cột lưu mã chứng chỉ hành nghề phục vụ bước xác minh tài khoản bác sĩ
    op.add_column(
        "users",
        sa.Column("cchn_number", sa.String(length=50), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column("specialty", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column("workplace", sa.String(length=255), nullable=True),
    )


# Xóa các cột chứng chỉ hành nghề, chuyên khoa, nơi làm việc khỏi users.
def downgrade() -> None:
    """Hoàn tác migration: xóa 3 cột thông tin hành nghề bác sĩ khỏi bảng `users`."""
    op.drop_column("users", "workplace")
    op.drop_column("users", "specialty")
    op.drop_column("users", "cchn_number")

