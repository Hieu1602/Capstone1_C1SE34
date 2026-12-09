"""
================================================================================
TỔNG QUAN FILE: reset_vitals.py (smart-elderly-care-ai/backend/database/scripts/)
================================================================================
- Vai trò: Script bảo trì / đặt lại dữ liệu demo, xóa sạch toàn bộ dữ liệu chuỗi
  thời gian sinh hiệu trong bảng `vital_signs` (PostgreSQL/TimescaleDB), toàn bộ
  nhật ký cảnh báo sự cố trong bảng `incidents`, và dọn sạch các khóa cache tương
  ứng trên Redis để đưa ứng dụng về trạng thái trống ban đầu (Empty state).
- Ai gọi / Nơi sử dụng:
    - Chạy thủ công từ terminal trước khi quay video demo, chạy kịch bản test đồng hồ ảo
      (để tránh nhiễu từ dữ liệu/incident cũ) hoặc làm sạch môi trường phát triển:
      `cd smart-elderly-care-ai/backend`
      `PYTHONPATH=. ./.venv/bin/python database/scripts/reset_vitals.py`
- Luồng xử lý:
    1. Mở phiên `AsyncSessionFactory` tới PostgreSQL -> thực thi `DELETE FROM vital_signs;`
       và `DELETE FROM incidents;` -> `commit()` (nếu có lỗi SQL thì `rollback()`).
    2. Kết nối tới Redis qua `get_redis()` -> quét và xóa các key theo mẫu
       `vitals:*`, `device:*:vitals`, `alerts:recent` (nếu Redis không khả dụng thì chỉ cảnh báo, không crash).
================================================================================
"""

import asyncio
import logging
from sqlalchemy import text
from app.core.database import AsyncSessionFactory
from app.services.redis import redis_service

# Cấu hình định dạng log chuẩn ra console để dễ theo dõi tiến độ dọn dữ liệu.
logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger("reset_vitals")


async def main():
    """
    Thực hiện tuần tự 2 bước làm sạch dữ liệu sinh hiệu và sự cố:
    1) Xóa trắng bảng `vital_signs` và `incidents` trong PostgreSQL.
    2) Xóa các khóa cache sinh hiệu/cảnh báo liên quan trong Redis (nếu kết nối được).
    """
    logger.info("Bắt đầu dọn sạch bảng dữ liệu đo sinh hiệu (vital_signs) và sự cố (incidents)...")
    
    # 1. Xóa dữ liệu trong bảng vital_signs và incidents của PostgreSQL
    async with AsyncSessionFactory() as db:
        # Xóa sạch dữ liệu trong hai bảng vital_signs và incidents rồi commit, rollback ngay nếu lỗi truy vấn SQL.
        try:
            # Xóa toàn bộ bản ghi trong bảng vital_signs
            await db.execute(text("DELETE FROM vital_signs;"))
            logger.info("✅ Đã xóa toàn bộ bản ghi đo sinh tồn trong bảng 'vital_signs'.")
            
            # Xóa toàn bộ bản ghi sự cố trong bảng incidents
            await db.execute(text("DELETE FROM incidents;"))
            logger.info("✅ Đã xóa toàn bộ bản ghi cảnh báo trong bảng 'incidents'.")
            
            # Xác nhận giao dịch xóa xuống cơ sở dữ liệu.
            await db.commit()
        except Exception as e:
            logger.error("❌ Lỗi khi xóa bảng vital_signs / incidents: %s", e)
            await db.rollback()

    # 2. Xóa cache Redis nếu có (tránh UI đọc nhầm sinh hiệu hoặc danh sách cảnh báo cũ còn lưu trong RAM Redis)
    try:
        from app.core.database import get_redis
        r = await get_redis()
        # Danh sách các pattern key Redis mà backend dùng để cache sinh hiệu theo thiết bị và cảnh báo gần nhất.
        patterns = ["vitals:*", "device:*:vitals", "alerts:recent"]
        total_deleted = 0
        for pattern in patterns:
            keys = await r.keys(pattern)
            if keys:
                await r.delete(*keys)
                total_deleted += len(keys)
        if total_deleted > 0:
            logger.info("✅ Đã xóa sạch %d khóa cache sinh hiệu/cảnh báo trong Redis.", total_deleted)
        else:
            logger.info("ℹ️ Không có khóa cache vitals/alerts nào trong Redis.")
    except Exception as e:
        # Nếu Redis chưa bật hoặc lỗi mạng vẫn cho script kết thúc êm đẹp sau khi đã dọn Postgres.
        logger.warning("⚠️ Không thể kết nối Redis để xóa cache: %s", e)

    logger.info("🎉 Hoàn tất dọn dẹp dữ liệu mẫu! Toàn bộ màn hình Sinh hiệu và Thông báo & Sự kiện hiện đang ở trạng thái trống hoàn toàn (Empty state).")


# Điểm vào thực thi khi chạy script trực tiếp từ dòng lệnh.
if __name__ == "__main__":
    asyncio.run(main())
