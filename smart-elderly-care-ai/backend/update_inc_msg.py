"""
================================================================================
TỔNG QUAN FILE: update_inc_msg.py (smart-elderly-care-ai/backend/)
================================================================================
- Vai trò: Script tiện ích chạy một lần (one-off maintenance script) dùng để chỉnh
  sửa trực tiếp nội dung trường `message` của một bản ghi `Incident` cụ thể
  (thông báo lời mời tham gia căn nhà) trong cơ sở dữ liệu PostgreSQL.
- Ai gọi / Nơi sử dụng:
    - Chạy thủ công từ terminal trong môi trường backend (khi cần vá nhanh dữ liệu
      lời mời mẫu/test sang câu tiếng Việt hoàn chỉnh):
      `cd smart-elderly-care-ai/backend && PYTHONPATH=. python update_inc_msg.py`
- Luồng xử lý:
    1. Mở phiên làm việc bất đồng bộ (`AsyncSessionFactory`) tới DB cấu hình trong app.
    2. Truy vấn bản ghi `Incident` có `id == UUID('13269b69-42b3-4357-a369-fac1a4fc0aa3')`.
    3. Nếu tìm thấy bản ghi, ghi đè thuộc tính `inc.message` sang nội dung lời mời
       tham gia hộ gia đình thực tế và `commit()` giao dịch xuống CSDL.
================================================================================
"""

import asyncio
from uuid import UUID
from app.core.database import AsyncSessionFactory
from app.models.incident import Incident
from sqlalchemy import select


async def main():
    """
    Truy vấn bản ghi sự cố (`Incident`) mục tiêu theo UUID cố định và cập nhật
    nội dung thông báo lời mời thành viên gia đình bằng tiếng Việt chuẩn.
    """
    # Mở phiên async SQLAlchemy và tự động đóng kết nối khi thoát khỏi khối `async with`.
    async with AsyncSessionFactory() as db:
        # Tìm đúng 1 bản ghi Incident theo khóa chính UUID đã chỉ định.
        res = await db.execute(select(Incident).where(Incident.id == UUID('13269b69-42b3-4357-a369-fac1a4fc0aa3')))
        inc = res.scalar_one_or_none()
        # Chỉ thực hiện cập nhật và commit khi bản ghi thực sự tồn tại trong CSDL.
        if inc:
            inc.message = 'Chủ hộ Nguyễn Hữu Nghĩa đã gửi lời mời bạn tham gia căn nhà "Nhà của tôi" với vai trò Thành viên gia đình. Hãy nhấn vào đây để xác nhận vào nhà.'
            await db.commit()
            print('Updated incident message to real text!')


# Thực thi coroutine `main()` ngay khi file được chạy hoặc import.
asyncio.run(main())
