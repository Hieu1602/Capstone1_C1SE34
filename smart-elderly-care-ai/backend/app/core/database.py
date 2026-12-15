"""
TỔNG QUAN FILE: database.py (core)
- Vai trò: Thiết lập kết nối bất đồng bộ tới PostgreSQL/TimescaleDB (SQLAlchemy AsyncEngine & `AsyncSessionFactory`) và Redis client.
- Ai gọi / Nơi sử dụng: Các endpoint REST inject `db: AsyncSession = Depends(get_db)` hoặc `get_redis()`; `app/main.py` gọi `init_db()` / `close_db()` khi khởi động và tắt server.
- Luồng dữ liệu: Chuẩn hóa `DATABASE_URL` sang `postgresql+asyncpg` (có SSL cho AWS RDS) -> tạo pool kết nối -> cung cấp session tự commit/rollback theo vòng đời request.
"""

import os
from collections.abc import AsyncGenerator
import logging

from redis.asyncio import Redis, from_url  # type: ignore[import-untyped]
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# SQLAlchemy – PostgreSQL / TimescaleDB
# ---------------------------------------------------------------------------

def _async_database_url(database_url: str):
    """Chuẩn hóa URL PostgreSQL sang driver `postgresql+asyncpg` và tự bật SSL khi kết nối AWS RDS.

    Tham số:
        database_url: Chuỗi kết nối CSDL gốc từ biến môi trường.
    Trả về:
        Đối tượng SQLAlchemy URL đã cấu hình driver bất đồng bộ và tham số `ssl`.
    """
    url = make_url(database_url)
    if url.drivername in {"postgres", "postgresql"}:
        url = url.set(drivername="postgresql+asyncpg")

    if url.drivername == "postgresql+asyncpg":
        query = dict(url.query)
        sslmode = query.pop("sslmode", None)
        if sslmode and "ssl" not in query:
            query["ssl"] = sslmode
        if (
            not query.get("ssl")
            and url.host
            and (url.host.endswith(".rds.amazonaws.com") or url.host.endswith(".amazonaws.com"))
        ):
            query["ssl"] = "require"
        if query != dict(url.query):
            url = url.set(query=query)

    return url


_parsed_db_url = _async_database_url(settings.DATABASE_URL)

_connect_args: dict = {
    "timeout": 10,
    "command_timeout": 25,
    "statement_cache_size": 0,
    "server_settings": {
        "application_name": "smartcare_ai_fastapi",
        "tcp_keepalives_idle": "30",
        "tcp_keepalives_interval": "10",
        "tcp_keepalives_count": "5",
    },
}

_sql_echo = os.getenv("SQL_ECHO", "").lower() in ("1", "true")

engine = create_async_engine(
    _parsed_db_url,
    echo=_sql_echo,
    connect_args=_connect_args,
    pool_size=20,
    max_overflow=20,
    pool_timeout=20,
    pool_recycle=120,
    pool_pre_ping=False,
)

AsyncSessionFactory = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)
AsyncSessionLocal = AsyncSessionFactory


class Base(DeclarativeBase):
    """Lớp cơ sở (DeclarativeBase) để toàn bộ SQLAlchemy ORM models kế thừa."""
    pass


async def init_db() -> None:
    """Khởi tạo bảng CSDL, bổ sung cột schema mới an toàn (idempotent) và nạp dữ liệu mẫu ban đầu khi khởi động."""
    from sqlalchemy import text
    # Khởi tạo bảng cơ sở dữ liệu và nâng cấp schema lúc khởi động, bắt lỗi DB để ghi log cảnh báo
    try:
        import app.models  # noqa: F401
        
        # 1. Tạo các bảng cơ sở nếu chưa tồn tại
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        # 2. Cập nhật cột mới (Idempotent schema upgrades) - dùng advisory lock tránh deadlock giữa nhiều uvicorn workers
        async with engine.begin() as conn:
            if "postgresql" in str(engine.url):
                await conn.execute(text("SELECT pg_advisory_xact_lock(73241091);"))
            await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS face_image_b64 TEXT;"))
            await conn.execute(text("ALTER TABLE devices ADD COLUMN IF NOT EXISTS history_from TIMESTAMPTZ;"))
            await conn.execute(text("ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS hr_critical_margin_high INTEGER;"))
            await conn.execute(text("ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS hr_critical_margin_low INTEGER;"))

        try:
            async with engine.begin() as conn:
                if "postgresql" in str(engine.url):
                    await conn.execute(text("SELECT pg_advisory_xact_lock(73241091);"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS preferred_language VARCHAR(10) DEFAULT 'vi';"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS font_size_mode VARCHAR(20) DEFAULT 'system';"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_font_scale INTEGER DEFAULT 2;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS vibration_enabled BOOLEAN DEFAULT TRUE;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS notifications_enabled BOOLEAN DEFAULT TRUE;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS alert_sound_enabled BOOLEAN DEFAULT TRUE;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS critical_alert_enabled BOOLEAN DEFAULT TRUE;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS two_factor_enabled BOOLEAN DEFAULT FALSE;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS cchn_number VARCHAR(50);"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS specialty VARCHAR(255);"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS workplace VARCHAR(255);"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS conditions_json TEXT;"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS blood_type VARCHAR(10);"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS height_cm INTEGER;"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS weight_kg INTEGER;"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS drug_allergies TEXT;"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS food_allergies TEXT;"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS dietary_notes TEXT;"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS face_embedding TEXT;"))
                await conn.execute(text("ALTER TABLE elderly_profiles ADD COLUMN IF NOT EXISTS doctor_id UUID REFERENCES users(id) ON DELETE SET NULL;"))
                await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_elderly_profiles_doctor_id ON elderly_profiles(doctor_id);"))
                await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_elderly_profiles_house_id ON elderly_profiles(house_id);"))
                await conn.execute(text("ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS bp_systolic_high INTEGER NOT NULL DEFAULT 140;"))
                await conn.execute(text("ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS bp_systolic_low INTEGER NOT NULL DEFAULT 90;"))
                await conn.execute(text("ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS bp_diastolic_high INTEGER NOT NULL DEFAULT 90;"))
                await conn.execute(text("ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS bp_diastolic_low INTEGER NOT NULL DEFAULT 60;"))
                await conn.execute(text("ALTER TABLE device_configs ADD COLUMN IF NOT EXISTS is_custom_thresholds BOOLEAN NOT NULL DEFAULT FALSE;"))
                await conn.execute(text("ALTER TABLE vital_signs ADD COLUMN IF NOT EXISTS bp_systolic INTEGER;"))
                await conn.execute(text("ALTER TABLE vital_signs ADD COLUMN IF NOT EXISTS bp_diastolic INTEGER;"))
                await conn.execute(text("ALTER TABLE vital_signs ADD COLUMN IF NOT EXISTS elderly_id UUID REFERENCES elderly_profiles(id) ON DELETE CASCADE;"))
                await conn.execute(text("ALTER TABLE vital_signs ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;"))
                await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_vital_signs_elderly_id ON vital_signs(elderly_id);"))
                await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_vital_signs_elderly_recorded_desc ON vital_signs(elderly_id, recorded_at DESC NULLS LAST);"))
                await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_vital_signs_recorded_at_desc ON vital_signs(recorded_at DESC NULLS LAST);"))
                await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_vital_signs_time_desc ON vital_signs(\"time\" DESC);"))
                await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_vital_signs_device_time_desc ON vital_signs(device_id, \"time\" DESC);"))
                await conn.execute(text("ALTER TABLE house_members ADD COLUMN IF NOT EXISTS can_view_health BOOLEAN DEFAULT TRUE;"))
                await conn.execute(text("ALTER TABLE house_members ADD COLUMN IF NOT EXISTS can_view_camera BOOLEAN DEFAULT TRUE;"))
                await conn.execute(text("ALTER TABLE house_members ADD COLUMN IF NOT EXISTS can_handle_emergency BOOLEAN DEFAULT TRUE;"))
                await conn.execute(text("ALTER TABLE house_members ADD COLUMN IF NOT EXISTS can_manage_devices BOOLEAN DEFAULT FALSE;"))
                await conn.execute(text("ALTER TABLE house_members ADD COLUMN IF NOT EXISTS can_manage_records BOOLEAN DEFAULT FALSE;"))
                await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS location_address;"))
                await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS location_longitude;"))
                await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS location_latitude;"))
                await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS location_enabled;"))
                await conn.execute(text("ALTER TABLE users DROP COLUMN IF EXISTS email;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'active';"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS lock_reason TEXT;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_by UUID;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS lock_until TIMESTAMPTZ;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;"))
                await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER DEFAULT 1;"))
                await conn.execute(text("UPDATE users SET status = 'locked_admin' WHERE is_active = FALSE AND (status IS NULL OR status = 'active');"))
                await conn.execute(text("UPDATE users SET status = 'active' WHERE status IS NULL;"))
                await conn.execute(text("ALTER TABLE incidents DROP CONSTRAINT IF EXISTS incidents_device_id_fkey, ADD CONSTRAINT incidents_device_id_fkey FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE;"))
                await conn.execute(text("ALTER TABLE vital_signs DROP CONSTRAINT IF EXISTS vital_signs_device_id_fkey, ADD CONSTRAINT vital_signs_device_id_fkey FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE;"))
                await conn.execute(text("ALTER TABLE camera_recordings DROP CONSTRAINT IF EXISTS camera_recordings_device_id_fkey, ADD CONSTRAINT camera_recordings_device_id_fkey FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE;"))
        except Exception as upgrade_err:
            logger.debug("[DB] Upgrade columns notice: %s", upgrade_err)

        # 2. Tạo các bảng hỗ trợ và quản trị
        async with engine.begin() as conn:
            if "postgresql" in str(engine.url):
                await conn.execute(text("SELECT pg_advisory_xact_lock(73241091);"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS support_tickets (
                    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
                    user_name VARCHAR(255) NOT NULL,
                    phone VARCHAR(20) NOT NULL,
                    topic VARCHAR(255) NOT NULL,
                    device_type VARCHAR(50) DEFAULT 'other',
                    note TEXT,
                    status VARCHAR(50) DEFAULT 'pending',
                    created_at TIMESTAMPTZ DEFAULT NOW(),
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
            """))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS security_policies (
                    id VARCHAR(50) NOT NULL PRIMARY KEY,
                    name VARCHAR(255) NOT NULL,
                    description TEXT,
                    category VARCHAR(50) NOT NULL,
                    enabled BOOLEAN NOT NULL DEFAULT TRUE,
                    value VARCHAR(100),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
            """))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS audit_logs (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    timestamp TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    event VARCHAR(150) NOT NULL,
                    user_name VARCHAR(255) NOT NULL,
                    ip_address VARCHAR(50) NOT NULL,
                    severity VARCHAR(20) NOT NULL DEFAULT 'low',
                    details TEXT NOT NULL
                );
            """))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_audit_logs_timestamp ON audit_logs(timestamp DESC);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_audit_logs_event ON audit_logs(event);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_audit_logs_ip ON audit_logs(ip_address);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_audit_logs_severity ON audit_logs(severity);"))
            await conn.execute(text("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS admin_id UUID;"))
            await conn.execute(text("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS action VARCHAR(100);"))
            await conn.execute(text("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS target_type VARCHAR(50);"))
            await conn.execute(text("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS target_id VARCHAR(100);"))
            await conn.execute(text("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS reason TEXT;"))
            await conn.execute(text("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS old_value TEXT;"))
            await conn.execute(text("ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS new_value TEXT;"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS system_incidents (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    timestamp TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    service VARCHAR(100) NOT NULL,
                    incident_type VARCHAR(20) NOT NULL DEFAULT 'WARNING',
                    message TEXT NOT NULL,
                    resolved BOOLEAN NOT NULL DEFAULT FALSE,
                    resolved_at TIMESTAMPTZ
                );
            """))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_system_incidents_timestamp ON system_incidents(timestamp DESC);"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS user_terminals (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    device_name VARCHAR(255) NOT NULL,
                    device_type VARCHAR(50) NOT NULL DEFAULT 'mobile',
                    os VARCHAR(100),
                    browser VARCHAR(100),
                    ip_address VARCHAR(50) NOT NULL DEFAULT '127.0.0.1',
                    location VARCHAR(255) DEFAULT 'Đà Nẵng, Việt Nam',
                    last_active_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    is_active BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
            """))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_user_terminals_user_id ON user_terminals(user_id);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_user_terminals_last_active ON user_terminals(last_active_at DESC);"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS user_login_histories (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    device_name VARCHAR(255) NOT NULL,
                    ip_address VARCHAR(50) NOT NULL,
                    location VARCHAR(255) DEFAULT 'Đà Nẵng, Việt Nam',
                    login_time TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    login_method VARCHAR(50) NOT NULL DEFAULT 'Mật khẩu',
                    status VARCHAR(20) NOT NULL DEFAULT 'success',
                    user_agent VARCHAR(500)
                );
            """))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_user_login_histories_user_id ON user_login_histories(user_id);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_user_login_histories_login_time ON user_login_histories(login_time DESC);"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS system_notifications (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    title VARCHAR(255) NOT NULL,
                    body TEXT NOT NULL,
                    type VARCHAR(50) NOT NULL DEFAULT 'info',
                    target_audience VARCHAR(50) NOT NULL DEFAULT 'all',
                    status VARCHAR(50) NOT NULL DEFAULT 'draft',
                    scheduled_at TIMESTAMPTZ,
                    published_at TIMESTAMPTZ,
                    revoked_at TIMESTAMPTZ,
                    revoke_reason TEXT,
                    delivered_count INTEGER NOT NULL DEFAULT 0,
                    read_count INTEGER NOT NULL DEFAULT 0,
                    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
            """))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS appointments (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    doctor_id UUID REFERENCES users(id) ON DELETE SET NULL,
                    patient_id UUID NOT NULL,
                    house_id UUID REFERENCES houses(id) ON DELETE CASCADE,
                    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
                    visit_type VARCHAR(30) NOT NULL DEFAULT 'HOME_VISIT',
                    scheduled_at TIMESTAMPTZ NOT NULL,
                    duration_minutes INT NOT NULL DEFAULT 30,
                    location VARCHAR(255) NOT NULL DEFAULT 'Tại nhà (Khám tại gia)',
                    exam_type VARCHAR(255),
                    instructions TEXT,
                    clinical_notes TEXT,
                    status VARCHAR(20) NOT NULL DEFAULT 'UPCOMING',
                    cancellation_reason TEXT,
                    recurrence_pattern VARCHAR(20) NOT NULL DEFAULT 'NONE',
                    recurrence_end_date TIMESTAMPTZ,
                    parent_recurring_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
                    enable_speaker_reminder BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
            """))
            await conn.execute(text("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS elderly_id UUID REFERENCES elderly_profiles(id) ON DELETE CASCADE;"))
            await conn.execute(text("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;"))
            await conn.execute(text("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS exam_type VARCHAR(255);"))
            await conn.execute(text("ALTER TABLE appointments ADD COLUMN IF NOT EXISTS instructions TEXT;"))
            await conn.execute(text("UPDATE appointments SET elderly_id = patient_id WHERE elderly_id IS NULL AND patient_id IS NOT NULL;"))
            await conn.execute(text("UPDATE appointments SET recorded_at = scheduled_at WHERE recorded_at IS NULL AND scheduled_at IS NOT NULL;"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_doctor_id ON appointments(doctor_id);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_elderly_id ON appointments(elderly_id);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_recorded_at_desc ON appointments(recorded_at DESC NULLS LAST);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_scheduled_at_desc ON appointments(scheduled_at DESC);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_doctor_recorded ON appointments(doctor_id, recorded_at DESC NULLS LAST);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_doctor_time ON appointments(doctor_id, scheduled_at);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_patient_time ON appointments(patient_id, scheduled_at);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_status ON appointments(status, scheduled_at);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_appointments_house_id ON appointments(house_id);"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS appointment_reminders (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    appointment_id UUID NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
                    reminder_type VARCHAR(20) NOT NULL,
                    scheduled_time TIMESTAMPTZ NOT NULL,
                    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
                    sent_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
            """))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_reminders_status_time ON appointment_reminders(status, scheduled_time);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_reminders_appointment_id ON appointment_reminders(appointment_id);"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS prescriptions (
                    id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
                    patient_id UUID NOT NULL REFERENCES elderly_profiles(id) ON DELETE CASCADE,
                    doctor_id UUID REFERENCES users(id) ON DELETE SET NULL,
                    doctor_name VARCHAR(150),
                    diagnosis VARCHAR(255) NOT NULL DEFAULT 'Đơn thuốc điều trị',
                    general_notes TEXT,
                    medication_name VARCHAR(255) NOT NULL,
                    dosage VARCHAR(100) NOT NULL,
                    quantity VARCHAR(50),
                    frequency VARCHAR(100) NOT NULL DEFAULT 'Hàng ngày',
                    schedule_times_json TEXT NOT NULL DEFAULT '["08:00"]',
                    instructions TEXT,
                    start_date TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    end_date TIMESTAMPTZ,
                    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
                    enable_speaker_reminder BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
            """))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_prescriptions_patient_id ON prescriptions(patient_id);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_prescriptions_doctor_id ON prescriptions(doctor_id);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_prescriptions_status ON prescriptions(status);"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_prescriptions_dates ON prescriptions(start_date, end_date);"))

        # 3. Dữ liệu khởi tạo (Seeding an toàn)
        try:
            async with engine.begin() as conn:
                await conn.execute(text("""
                    INSERT INTO users (
                        id, phone, full_name, hashed_password, role, 
                        preferred_language, font_size_mode, custom_font_scale,
                        vibration_enabled, is_active
                    ) 
                    SELECT 
                        'b3333333-b4e1-4b08-b2d3-d949a0eb075c',
                        '+84905111222',
                        'BS. Trần Văn Minh',
                        COALESCE((SELECT hashed_password FROM users WHERE hashed_password IS NOT NULL LIMIT 1), '$2b$12$e868N806V08VlP1G4W066eZ0/C19Y2b2e55j4Uu6dO9Yv8k9k2'),
                        'doctor',
                        'vi', 'system', 2,
                        TRUE, TRUE
                    WHERE NOT EXISTS (SELECT 1 FROM users WHERE phone = '+84905111222');
                """))
        except Exception as seed_err:
            logger.debug("[DB] Doctor seed: %s", seed_err)

        logger.info("[DB] Database initialized and Web Admin schema tables verified.")
    except Exception as e:
        logger.warning(f"[DB] Could not connect to database immediately: {e}")
        logger.warning(f"[DB] Could not connect to database immediately: {e}")


async def close_db() -> None:
    """Giải phóng toàn bộ kết nối trong pool SQLAlchemy khi shutdown server."""
    await engine.dispose()
    logger.info("[DB] Database connections closed.")


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency cung cấp `AsyncSession` theo từng request: tự động commit nếu thành công hoặc rollback khi có lỗi."""
    async with AsyncSessionFactory() as session:
        # Quản lý vòng đời AsyncSession cho dependency get_db, tự động commit cuối request và rollback khi có lỗi
        try:
            yield session
            # Kiểm tra session còn hoạt động trước khi tự động commit hoặc rollback để tránh lỗi thao tác trên session đã đóng
            if session.is_active:
                # Tự động commit thay đổi cuối request và rollback an toàn nếu commit phát sinh ngoại lệ trong session
                try:
                    await session.commit()
                except Exception as commit_err:
                    logger.debug("[get_db] Auto-commit rolled back: %s", commit_err)
                    await session.rollback()
        except Exception:
            if session.is_active:
                await session.rollback()
            raise
        finally:
            await session.close()


# ---------------------------------------------------------------------------
# Redis
# ---------------------------------------------------------------------------

_redis_client: Redis | None = None


async def get_redis() -> Redis:
    """FastAPI dependency trả về Redis async client dạng singleton dùng chung."""
    global _redis_client
    if _redis_client is None:
        _redis_client = await from_url(
            settings.REDIS_URL,
            encoding="utf-8",
            decode_responses=True,
        )
    return _redis_client
