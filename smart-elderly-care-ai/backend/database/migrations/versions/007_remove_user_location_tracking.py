"""Remove profile location tracking fields.

Revision ID: 007_remove_user_location
Revises: 006_user_location_tracking
"""

from alembic import op
import sqlalchemy as sa


revision = "007_remove_user_location"
down_revision = "006_user_location_tracking"
branch_labels = None
depends_on = None


# Xóa các cột theo dõi vị trí khỏi bảng users nếu chúng tồn tại.
def upgrade() -> None:
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_address")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_longitude")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_latitude")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS location_enabled")


# Khôi phục lại các cột theo dõi vị trí cho bảng users.
def downgrade() -> None:
    op.add_column(
        "users",
        sa.Column("location_enabled", sa.Boolean(), nullable=False, server_default="true"),
    )
    op.add_column("users", sa.Column("location_latitude", sa.Float(), nullable=True))
    op.add_column("users", sa.Column("location_longitude", sa.Float(), nullable=True))
    op.add_column("users", sa.Column("location_address", sa.String(length=500), nullable=True))
