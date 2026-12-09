"""
TỔNG QUAN FILE: Cấu hình môi trường chạy Alembic database migrations bất đồng bộ (Async SQLAlchemy).

- Vai trò: Kết nối Alembic với metadata của toàn bộ model SQLAlchemy (`app.models`) và `DATABASE_URL`
  từ `settings`, hỗ trợ sinh và áp dụng migration ở cả hai chế độ offline (xuất SQL) và online (PostgreSQL async).
- Ai gọi / Nơi sử dụng: Lệnh CLI `alembic upgrade` / `alembic revision` trong thư mục `backend`.
- Luồng dữ liệu / Cách hoạt động:
  1. Nạp toàn bộ model qua `import app.models` để `Base.metadata` đầy đủ bảng.
  2. `include_object` lọc bỏ các bảng hệ thống trong `IGNORED_TABLES` để Alembic không đụng chạm nhầm.
  3. Chế độ online dùng `async_engine_from_config` kèm `NullPool` và tắt statement cache (tương thích PgBouncer/AWS),
     chạy `do_run_migrations` thông qua `connection.run_sync(...)`.
"""

import asyncio
from logging.config import fileConfig

from alembic import context  # type: ignore[import-untyped]
from sqlalchemy import pool
from sqlalchemy.ext.asyncio import async_engine_from_config

from app.core.config import settings
from app.core.database import Base

# Import tất cả models để Alembic nhận diện
import app.models  # noqa: F401

# Lấy đối tượng config Alembic từ alembic.ini và ghi đè URL kết nối từ biến môi trường ứng dụng
config = context.config
config.set_main_option("sqlalchemy.url", settings.DATABASE_URL)

# Nạp cấu hình logging Python nếu file ini có khai báo logger
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# Metadata đích dùng để Alembic so sánh lệch schema khi chạy --autogenerate
target_metadata = Base.metadata

# Danh sách bảng quản lý riêng bên ngoài, không để Alembic tự sinh lệnh xóa/sửa khi autogenerate
IGNORED_TABLES = {"audit_logs", "system_incidents", "security_policies"}


# Lọc bỏ các bảng nằm trong danh sách bỏ qua khi chạy Alembic migration.
def include_object(object, name, type_, reflected, compare_to):
    """Bỏ qua các bảng nằm trong `IGNORED_TABLES` khi Alembic phản chiếu schema."""
    if type_ == "table" and name in IGNORED_TABLES:
        return False
    return True


# Cấu hình và chạy Alembic migration ở chế độ ngoại tuyến không cần kết nối.
def run_migrations_offline() -> None:
    """Chạy migration ở chế độ offline để sinh câu lệnh SQL mà không cần kết nối DB trực tiếp."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        include_object=include_object,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


# Cấu hình ngữ cảnh Alembic với kết nối DB và thực thi migration.
def do_run_migrations(connection):
    """Hàm đồng bộ được gọi bên trong `connection.run_sync` để áp dụng migration lên transaction."""
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        include_object=include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


# Tạo async engine kết nối cơ sở dữ liệu để chạy migration bất đồng bộ.
async def run_async_migrations() -> None:
    """Khởi tạo async SQLAlchemy engine (NullPool, tắt prepared cache) và thực thi migration."""
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        # Tắt statement/prepared cache để tránh lỗi khi kết nối qua pooler như PgBouncer / RDS Proxy
        connect_args={"statement_cache_size": 0, "prepared_statement_cache_size": 0},
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


# Khởi chạy hàm migration bất đồng bộ trong chế độ trực tuyến.
def run_migrations_online() -> None:
    """Điểm vào chế độ migration trực tuyến thông qua vòng lặp sự kiện `asyncio.run`."""
    asyncio.run(run_async_migrations())


# Tự động chọn chế độ offline hoặc online theo cờ truyền từ CLI Alembic
if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
