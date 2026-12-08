"""
env.py – Alembic migrations configuration.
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

config = context.config
config.set_main_option("sqlalchemy.url", settings.DATABASE_URL)

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata

IGNORED_TABLES = {"audit_logs", "system_incidents", "security_policies"}


# Lọc bỏ các bảng nằm trong danh sách bỏ qua khi chạy Alembic migration.
def include_object(object, name, type_, reflected, compare_to):
    if type_ == "table" and name in IGNORED_TABLES:
        return False
    return True


# Cấu hình và chạy Alembic migration ở chế độ ngoại tuyến không cần kết nối.
def run_migrations_offline() -> None:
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
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        include_object=include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


# Tạo async engine kết nối cơ sở dữ liệu để chạy migration bất đồng bộ.
async def run_async_migrations() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        connect_args={"statement_cache_size": 0, "prepared_statement_cache_size": 0},
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


# Khởi chạy hàm migration bất đồng bộ trong chế độ trực tuyến.
def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
