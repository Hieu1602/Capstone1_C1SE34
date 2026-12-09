"""TỔNG QUAN FILE: Migration Alembic `97ac06294dc2` gộp hai nhánh migration phân tách (Merge Head).

Revision ID: 97ac06294dc2
Revises: 007_remove_user_location, ffb261857ae2
Create Date: 2026-10-21 14:37:46.381104

- Vai trò: Hợp nhất hai nhánh revision (`007_remove_user_location` và `ffb261857ae2`) thành một head
  duy nhất để các migration về sau (bắt đầu từ `503241ecffea`) có thể chạy tuần tự.
- Ai gọi / Nơi sử dụng: Alembic CLI khi kiểm tra đồ thị lịch sử (`alembic heads` / `alembic upgrade`).
- Luồng dữ liệu / Cách hoạt động: Là merge revision thuần túy nên `upgrade()` và `downgrade()` đều `pass`.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '97ac06294dc2'
down_revision: Union[str, Sequence[str], None] = ('007_remove_user_location', 'ffb261857ae2')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Hàm nâng cấp trống dùng để gộp các nhánh migration bị phân tách.
def upgrade() -> None:
    """Merge point không thay đổi DDL; chỉ hợp nhất đồ thị revision của Alembic."""
    pass


# Hàm hoàn tác trống cho bản migration gộp nhánh.
def downgrade() -> None:
    """Merge point hoàn tác rỗng khi downgrade quay lại hai nhánh trước."""
    pass

