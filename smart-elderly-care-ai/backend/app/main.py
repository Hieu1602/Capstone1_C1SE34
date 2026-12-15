"""
TỔNG QUAN FILE: main.py (backend/app/main.py)
- Vai trò: Điểm khởi chạy chính của ứng dụng FastAPI Backend Smart Elderly Care AI.
- Ai chạy: Máy chủ Uvicorn/Gunicorn (`uvicorn app.main:app`).
- Kiến trúc & luồng khởi động:
  1. `lifespan`: Kết nối DB, khởi chạy MQTT Subscriber lắng nghe Edge Hub, bật các Scheduler nhắc lịch
     & Backup AWS S3, đồng thời đồng bộ avatar cũ sang Base64.
  2. Gắn middleware đa ngôn ngữ `vi`/`en`, header bảo mật HTTP, CORS và TrustedHost.
  3. Đăng ký handler xử lý lỗi chuẩn hóa (HTTPException, 422 Validation, 500) + gắn REST API (`/api/v1`) và WebSocket (`/ws`).
"""

import logging
import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware

from app.api.rest.api import api_router
from app.api.websockets.vitals_ws import ws_router
from app.core.config import settings
from app.core.database import close_db, init_db
from app.core.i18n import normalize_language, translate_payload
from app.services.mqtt.mqtt_handlers import (
    check_camera_offline_and_cleanup,
    create_heartbeat_handler,
    create_mqtt_handlers,
)
from app.services.mqtt.mqtt_subscriber import MQTTSubscriber

logger = logging.getLogger(__name__)

from pathlib import Path
_BACKEND_DIR = Path(__file__).resolve().parent.parent
_STATIC_DIR = _BACKEND_DIR / "static" 


# ---------------------------------------------------------------------------
# Application Lifespan (startup / shutdown)
# ---------------------------------------------------------------------------

mqtt_subscriber: MQTTSubscriber | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Quản lý vòng đời khởi động và tắt ứng dụng FastAPI:
    - Khi khởi động: kết nối DB, bật MQTT Subscriber, Scheduler nhắc lịch/giọng nói và AWS Backup.
    - Khi tắt: dừng lần lượt Backup, Scheduler, MQTT Subscriber và đóng kết nối DB.
    """
    global mqtt_subscriber

    # ---- Startup ----
    logger.info("🚀 Starting Smart Elderly Care AI Backend...")

    # Database connections
    await init_db()

    # MQTT Subscriber (background thread)
    mqtt_subscriber = MQTTSubscriber()

    import asyncio
    loop = asyncio.get_running_loop()

    handle_telemetry, handle_alert = create_mqtt_handlers(loop)
    mqtt_subscriber.on_telemetry(handle_telemetry)
    mqtt_subscriber.on_alert(handle_alert)
    mqtt_subscriber.on_heartbeat(create_heartbeat_handler(loop))
    mqtt_subscriber.start()
    logger.info("✅ MQTT Subscriber started and handlers registered.")

    async def _sensor_health_loop():
        while True:
            await asyncio.sleep(60)
            await check_camera_offline_and_cleanup()

    sensor_health_task = asyncio.create_task(_sensor_health_loop())

    # Appointment & Voice reminder background workers
    from app.services.scheduler import appointment_scheduler_service, voice_reminder_scheduler_service
    await appointment_scheduler_service.start()
    await voice_reminder_scheduler_service.start()
    logger.info("✅ AppointmentSchedulerService & VoiceReminderSchedulerService started.")

    # Background task: Tự động đồng bộ các avatar dạng static file cục bộ lên Base64 trong database
    async def _sync_local_avatars_to_cloud():
        # Bọc quá trình chuyển ảnh đại diện cục bộ sang Base64 khi khởi động để không làm sập lifespan ứng dụng.
        try:
            import io, base64
            from PIL import Image
            from sqlalchemy import select
            from app.core.database import AsyncSessionFactory
            from app.models.user import User
            async with AsyncSessionFactory() as session:
                result = await session.execute(select(User).where(User.avatar_url.like('%/static/avatars/%')))
                legacy_users = result.scalars().all()
                updated_count = 0
                for u in legacy_users:
                    if not u.avatar_url:
                        continue
                    fname = Path(u.avatar_url.split('?')[0].split('#')[0]).name
                    if not fname:
                        continue
                    local_p = _STATIC_DIR / "avatars" / fname
                    if local_p.exists() and local_p.is_file():
                        img = Image.open(local_p)
                        if img.mode in ('RGBA', 'P'):
                            img = img.convert('RGB')
                        w, h = img.size
                        min_dim = min(w, h)
                        img = img.crop(((w-min_dim)//2, (h-min_dim)//2, (w+min_dim)//2, (h+min_dim)//2))
                        img.thumbnail((384, 384))
                        buf = io.BytesIO()
                        img.save(buf, format='JPEG', quality=85)
                        u.avatar_url = f"data:image/jpeg;base64,{base64.b64encode(buf.getvalue()).decode('utf-8')}"
                        updated_count += 1
                # Chỉ commit phiên database khi có ít nhất một ảnh đại diện cũ được chuyển sang Base64 thành công.
                if updated_count > 0:
                    await session.commit()
                    logger.info("✅ Auto-migrated %d local avatar(s) to cloud Base64.", updated_count)
        except Exception as e:
            logger.warning("[Lifespan] Avatar cloud sync warning: %s", e)

    asyncio.create_task(_sync_local_avatars_to_cloud())
    from app.services.storage.aws_backup_service import aws_backup_service
    aws_backup_service.start()

    yield

    # ---- Shutdown ----
    logger.info("🛑 Shutting down...")
    sensor_health_task.cancel()
    await aws_backup_service.stop()
    from app.services.scheduler import appointment_scheduler_service, voice_reminder_scheduler_service
    await voice_reminder_scheduler_service.stop()
    await appointment_scheduler_service.stop()
    if mqtt_subscriber:
        mqtt_subscriber.stop()
    await close_db()
    logger.info("✅ Shutdown complete.")


# ---------------------------------------------------------------------------
# FastAPI Application
# ---------------------------------------------------------------------------

app = FastAPI(
    title="Smart Elderly Care AI – API",
    description=(
        "Cloud Backend cho hệ thống chăm sóc người cao tuổi thông minh. "
        "Nhận telemetry từ Edge Hub, xử lý cảnh báo, cung cấp API cho Mobile & Web."
    ),
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
    lifespan=lifespan,
)


_EXACT_ALLOWED_ORIGINS = {
    "http://localhost:8081",
    "http://127.0.0.1:8081",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "https://smart-elderly-care-doctor.web.app",
    "https://smart-elderly-care-doctor.firebaseapp.com",
    "https://smart-elderly-care-ai-cap1.web.app",
    "https://smart-elderly-care-ai-cap1.firebaseapp.com",
    *settings.ALLOWED_ORIGINS,
}
_ALLOWED_ORIGIN_REGEX = __import__("re").compile(
    r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.\d+\.\d+\.\d+|.*\.web\.app|.*\.firebaseapp\.com)(:\d+)?$"
)


def _cors_headers_for(request: Request) -> dict[str, str]:
    """
    Tạo bộ header CORS động nếu `Origin` của request nằm trong whitelist hoặc khớp regex LAN/Firebase.

    - request: Đối tượng FastAPI `Request` hiện tại.
    Trả về: Dict chứa các header `Access-Control-Allow-*`, hoặc `{}` nếu origin không hợp lệ.
    """
    origin = request.headers.get("origin") or ""
    if origin and (origin in _EXACT_ALLOWED_ORIGINS or _ALLOWED_ORIGIN_REGEX.match(origin)):
        return {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Credentials": "true",
            "Access-Control-Allow-Methods": "*",
            "Access-Control-Allow-Headers": "*",
        }
    return {}


@app.middleware("http")
async def localize_api_messages(request: Request, call_next):
    """
    Middleware gắn ngôn ngữ ưa thích (`vi`/`en`) vào `request.state` và bổ sung các header bảo mật HTTP.

    - request: HTTP Request đi vào server.
    - call_next: Hàm gọi middleware/route tiếp theo.
    Trả về: Đối tượng `Response` đã gắn HSTS, CSP, X-Frame-Options,...
    """
    request.state.language = normalize_language(request.headers.get("accept-language"))
    response = await call_next(request)
    response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    # Trang tài liệu Swagger UI / ReDoc cần nạp CSS/JS từ cdn.jsdelivr.net và inline script khởi tạo; giữ CSP nghiêm ngặt cho mọi endpoint API còn lại.
    if request.url.path in ("/", "/docs", "/api/docs", "/redoc", "/api/redoc"):
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; "
            "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
            "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
            "img-src 'self' data: https://fastapi.tiangolo.com https://cdn.jsdelivr.net; "
            "font-src 'self' data: https://cdn.jsdelivr.net; "
            "frame-ancestors 'none'",
        )
    else:
        response.headers.setdefault("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    """
    Bộ xử lý ngoại lệ HTTPException toàn cục: dịch `exc.detail` theo ngôn ngữ request và gắn header CORS.
    """
    language = getattr(request.state, "language", "vi")
    content = {"detail": exc.detail}
    # Dịch nội dung thông báo lỗi HTTPException theo ngôn ngữ yêu cầu, giữ nguyên thông báo gốc nếu dịch lỗi.
    try:
        content = translate_payload(content, language)
    except Exception:
        pass
    headers = dict(exc.headers or {})
    headers.update(_cors_headers_for(request))
    return JSONResponse(
        status_code=exc.status_code,
        content=content,
        headers=headers,
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    """
    Bộ xử lý lỗi validate Pydantic (HTTP 422): tóm tắt vị trí trường lỗi đầu tiên thành thông báo dễ hiểu kèm CORS.
    """
    errors = exc.errors()
    logger.error("[422 Validation Error] Path: %s | Errors: %s", request.url.path, errors)
    first_err = errors[0] if errors else {}
    loc = " -> ".join(str(l) for l in first_err.get("loc", []))
    msg = first_err.get("msg", "Dữ liệu không hợp lệ.")
    error_msg = f"Dữ liệu không hợp lệ tại [{loc}]: {msg}"
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            "detail": error_msg,
            "errors": jsonable_encoder(errors, custom_encoder={Exception: str}),
        },
        headers=_cors_headers_for(request),
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    """
    Bộ xử lý ngoại lệ chưa lường trước (HTTP 500): ghi stack trace log và trả JSON lỗi an toàn kèm CORS.
    """
    logger.exception("[App] Unhandled server error: %s", exc)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": f"Lỗi máy chủ nội bộ: {str(exc)}"},
        headers=_cors_headers_for(request),
    )


# ---- Middleware ----
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:8081",
        "http://127.0.0.1:8081",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
        "https://smart-elderly-care-doctor.web.app",
        "https://smart-elderly-care-doctor.firebaseapp.com",
        "https://smart-elderly-care-ai-cap1.web.app",
        "https://smart-elderly-care-ai-cap1.firebaseapp.com",
        *settings.ALLOWED_ORIGINS,
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.\d+\.\d+\.\d+|.*\.web\.app|.*\.firebaseapp\.com)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=settings.ALLOWED_HOSTS,
)

# ---- Routers ----
app.include_router(api_router, prefix="/api/v1")
app.include_router(ws_router, prefix="/ws")

@app.get("/static/faces/{filename}", include_in_schema=False)
async def get_face_image(filename: str):
    """Phục vụ ảnh khuôn mặt từ ổ đĩa cục bộ hoặc khôi phục từ DB (`face_image_b64`) khi khác instance."""
    if "/" in filename or "\\" in filename or ".." in filename or not filename.endswith(".jpg"):
        raise HTTPException(status_code=400, detail="Invalid filename")
    face_path = _STATIC_DIR / "faces" / filename
    if face_path.is_file():
        return FileResponse(face_path, media_type="image/jpeg")

    import base64
    from uuid import UUID
    from app.core.database import AsyncSessionFactory
    from app.models.elderly_profile import ElderlyProfile

    try:
        profile_id = UUID(filename[:-4])
    except ValueError:
        raise HTTPException(status_code=404, detail="Face image not found") from None

    async with AsyncSessionFactory() as session:
        profile = await session.get(ElderlyProfile, profile_id)
        b64_data = getattr(profile, "face_image_b64", None) if profile else None
        if b64_data:
            raw_b64 = b64_data.split(",", 1)[1] if "," in b64_data else b64_data
            try:
                img_bytes = base64.b64decode(raw_b64)
            except Exception:
                img_bytes = b""
            if img_bytes:
                try:
                    face_path.parent.mkdir(parents=True, exist_ok=True)
                    face_path.write_bytes(img_bytes)
                except Exception:
                    pass
                return Response(content=img_bytes, media_type="image/jpeg")
    raise HTTPException(status_code=404, detail="Face image not found")


# ---- Static Files (Ảnh hồ sơ khuôn mặt người cao tuổi, avatar người dùng) ----
from fastapi.staticfiles import StaticFiles

_STATIC_DIR.mkdir(parents=True, exist_ok=True)
(_STATIC_DIR / "faces").mkdir(parents=True, exist_ok=True)
(_STATIC_DIR / "avatars").mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(_STATIC_DIR)), name="static")


# ---- Health, Docs & Root ----
@app.get("/", include_in_schema=False)
async def root():
    """Chuyển hướng trang chủ về tài liệu Swagger API."""

    from fastapi.openapi.docs import get_swagger_ui_html
    return get_swagger_ui_html(
        openapi_url=app.openapi_url or "/openapi.json",
        title=f"{app.title} - Swagger UI",
        oauth2_redirect_url=app.swagger_ui_oauth2_redirect_url,
        init_oauth=app.swagger_ui_init_oauth,
    )


# Endpoint GET /api/docs trả về trang HTML giao diện Swagger UI cho tài liệu API
@app.get("/api/docs", include_in_schema=False)
async def api_docs_redirect():

    from fastapi.openapi.docs import get_swagger_ui_html
    return get_swagger_ui_html(
        openapi_url=app.openapi_url or "/openapi.json",
        title=f"{app.title} - Swagger UI",
        oauth2_redirect_url=app.swagger_ui_oauth2_redirect_url,
        init_oauth=app.swagger_ui_init_oauth,
    )


# Endpoint GET /api/redoc chuyển hướng yêu cầu đến đường dẫn tài liệu /redoc
@app.get("/api/redoc", include_in_schema=False)
async def api_redoc_redirect():

    from fastapi.responses import RedirectResponse
    return RedirectResponse(url="/redoc")


# Endpoint GET /health kiểm tra trạng thái hoạt động và trả về phiên bản hệ thống
@app.get("/health", tags=["System"])
async def health_check():
    return {"status": "ok", "version": "1.0.0"}
