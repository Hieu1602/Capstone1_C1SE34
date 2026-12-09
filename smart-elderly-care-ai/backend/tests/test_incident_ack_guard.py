"""
TỔNG QUAN FILE: Bộ kiểm thử bảo vệ an toàn cho thao tác xác nhận hàng loạt sự cố (`acknowledge_all`).

- Vai trò: Đảm bảo hàm `crud_incident.acknowledge_all` không thực hiện cập nhật hàng loạt khi không truyền `current_user_id`,
  ngăn chặn lỗi bảo mật xác nhận nhầm toàn bộ cảnh báo của mọi hộ gia đình trong hệ thống.
- Đối tượng được kiểm thử / Fixture chính:
  + `app.crud.crud_incident.crud_incident`: Đối tượng CRUD xử lý sự cố y tế / cảnh báo.
- Các nhóm test case:
  1. `test_acknowledge_all_without_user_is_noop`: Truyền `db=None, current_user_id=None` và xác nhận trả về 0 (không tác động bản ghi nào).
"""
import asyncio

from app.crud.crud_incident import crud_incident


def test_acknowledge_all_without_user_is_noop():
    """Kiểm tra hàm `acknowledge_all` trả về 0 (no-op) khi `current_user_id=None`, không đụng tới DB."""
    # Không có user -> không được xác nhận hàng loạt (trước đây dễ xác nhận nhầm mọi cảnh báo của mọi gia đình)
    assert asyncio.run(crud_incident.acknowledge_all(db=None, current_user_id=None)) == 0
