"""Add doctor CCHN, specialty, and workplace fields to users.

Revision ID: 007_doctor_cchn_fields
Revises: 006_user_location_tracking
"""

from alembic import op
import sqlalchemy as sa


revision = "007_doctor_cchn_fields"
down_revision = "006_user_location_tracking"
branch_labels = None
depends_on = None


# Thêm các cột thông tin chứng chỉ hành nghề bác sĩ vào bảng users.
def upgrade() -> None:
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
    op.drop_column("users", "workplace")
    op.drop_column("users", "specialty")
    op.drop_column("users", "cchn_number")

