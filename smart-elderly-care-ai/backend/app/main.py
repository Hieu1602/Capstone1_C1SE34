"""
main.py
FastAPI Application Entry Point – Smart Elderly Care AI Backend.

Architecture:
- REST API (v1) với authentication, vitals, incidents, reports
- WebSocket cho real-time vital signs
- MQTT Subscriber nhận dữ liệu từ Edge Hub
- Background tasks: FCM notification, MQTT listener
"""

import logging
import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware

from app.api.v1.api import api_router
from app.api.websockets.vitals_ws import ws_router
from app.core.config import settings
from app.core.database import close_db, init_db
from app.core.i18n import normalize_language, translate_payload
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
    """Manage startup and shutdown lifecycle."""
    global mqtt_subscriber

    # ---- Startup ----
    logger.info("🚀 Starting Smart Elderly Care AI Backend...")

    # Database connections
    await init_db()

    # MQTT Subscriber (background thread)
    mqtt_subscriber = MQTTSubscriber()

    import asyncio
    loop = asyncio.get_running_loop()

    def handle_telemetry(payload: dict):
        async def _save():
            try:
                from app.core.database import AsyncSessionFactory
                from app.crud.crud_vital import crud_vital
                async with AsyncSessionFactory() as session:
                    await crud_vital.create(session, payload)
                    await session.commit()
            except Exception as e:
                logger.error("[Lifespan] Error saving MQTT telemetry: %s", e)
        asyncio.run_coroutine_threadsafe(_save(), loop)

    def handle_alert(payload: dict):
        async def _save_alert():
            try:
                from app.core.database import AsyncSessionFactory
                from app.crud.crud_incident import crud_incident
                from app.crud.crud_vital import crud_vital
                async with AsyncSessionFactory() as session:
                    raw_dev = payload.get("device_id")
                    if raw_dev:
                        dev_uuid = await crud_vital.resolve_device_uuid(session, raw_dev)
                        if dev_uuid:
                            payload["device_id"] = dev_uuid

                    # Chỉ upload trực tiếp từ backend khi file tồn tại local trên backend và có cấu hình MINIO_ENDPOINT;
                    # luồng camera Docker dùng VideoArchive (Edge -> S3 -> /api/v1/camera/archive).
                    if settings.MINIO_ENDPOINT:
                        clip_path = payload.get("clip_path")
                        if clip_path and Path(clip_path).is_file():
                            try:
                                import asyncio
                                from app.services.storage.object_storage import object_storage
                                event_name = f"{payload.get('id', 'incident')}.mp4"
                                cloud_url = await asyncio.to_thread(object_storage.upload_file, clip_path, event_name, "video/mp4")
                                if cloud_url:
                                    payload["video_clip_url"] = cloud_url
                            except Exception as up_err:
                                logger.warning("[Lifespan] Không thể upload clip lên Object Storage: %s", up_err)

                        snapshots = payload.get("snapshots")
                        thumb_path = payload.get("thumbnail_path") or (snapshots[0] if isinstance(snapshots, list) and snapshots else None)
                        if thumb_path and Path(thumb_path).is_file():
                            try:
                                import asyncio
                                from app.services.storage.object_storage import object_storage
                                thumb_name = f"{payload.get('id', 'incident')}.jpg"
                                cloud_thumb = await asyncio.to_thread(object_storage.upload_file, thumb_path, thumb_name, "image/jpeg")
                                if cloud_thumb:
                                    payload["thumbnail_url"] = cloud_thumb
                            except Exception as up_err:
                                logger.warning("[Lifespan] Không thể upload ảnh lên Object Storage: %s", up_err)

                    if payload.get("alert_type") in ("FALL_DETECTED", "AI_FALL_DETECTED"):
                        try:
                            from app.services.fall_watch_fusion import fuse_fall_with_watch
                            await fuse_fall_with_watch(session, payload)
                            fusion_meta = (json.loads(payload.get("notes") or "{}").get("fusion") or {})
                            if (fusion_meta.get("watch") or {}).get("abnormal") and fusion_meta.get("watch_device_id"):
                                from datetime import datetime, timedelta, timezone
                                from uuid import UUID
                                from sqlalchemy import delete
                                from app.models.incident import Incident

                                await session.execute(
                                    delete(Incident).where(
                                        Incident.device_id == UUID(fusion_meta["watch_device_id"]),
                                        Incident.is_acknowledged.is_(False),
                                        Incident.alert_type.in_((
                                            "CRITICAL_TRIAD", "CARDIO_COLLAPSE", "EXERTION_HYPOXIA",
                                            "HIGH_HEART_RATE", "LOW_HEART_RATE", "LOW_SPO2",
                                            "SUDDEN_HR_SPIKE", "SUDDEN_HR_DROP", "FEVER_TACHYCARDIA",
                                        )),
                                        Incident.created_at >= datetime.now(timezone.utc) - timedelta(seconds=15),
                                    )
                                )
                        except Exception as fuse_err:
                            logger.warning("[Lifespan] Không kết hợp được dữ liệu đồng hồ: %s", fuse_err)
                    incident = await crud_incident.create_from_edge(session, payload)
                    await session.commit()
                    try:
                        from app.services.redis import redis_service
                        await redis_service.invalidate_incidents_cache()
                    except Exception:
                        pass

                    if incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED") and incident.alert_level == "CRITICAL":
                        try:
                            from app.api.v1.endpoints.mobile.camera import extra_sources, forward
                            cam_id = str(incident.device_id)
                            await forward("/alarm", {"trigger": True}, camera_id=cam_id if cam_id in extra_sources() else None)
                        except Exception as siren_err:
                            logger.debug("[Lifespan] Camera siren trigger skipped: %s", siren_err)

                    # Real-time WebSocket broadcast & Auto-Escalation (45s)
                    try:
                        from app.api.websockets.vitals_ws import manager, alert_clients
                        from app.services.escalation_service import (
                            get_fall_escalation_delay,
                            schedule_auto_escalation,
                        )
                        is_escalatable = (
                            incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL_TRIAD", "CARDIO_COLLAPSE")
                            or incident.alert_level == "CRITICAL"
                        )
                        escalation_delay = get_fall_escalation_delay(incident)
                        if is_escalatable:
                            schedule_auto_escalation(incident.id, escalation_delay)

                        ws_data = {
                            "type": "incident_alert",
                            "alert_type": incident.alert_type,
                            "alert_level": incident.alert_level,
                            "message": incident.message,
                            "incident_id": str(incident.id),
                            "video_clip_url": incident.video_clip_url,
                            "thumbnail_url": incident.thumbnail_url,
                            "device_id": str(incident.device_id),
                            "notes": incident.notes,
                            "patient_name": payload.get("patient_name"),
                            "escalation_seconds": escalation_delay if is_escalatable else None,
                        }
                        await manager.broadcast_to_device(str(incident.device_id), ws_data)

                        inc_house_id = None
                        try:
                            from app.models.device import Device
                            dev_obj = await session.get(Device, incident.device_id) if incident.device_id else None
                            if dev_obj and dev_obj.house_id:
                                inc_house_id = str(dev_obj.house_id)
                        except Exception:
                            pass

                        alert_new_payload = json.dumps({
                            "type": "ALERT_NEW",
                            "alert_type": incident.alert_type,
                            "house_id": inc_house_id,
                            "data": {
                                "id": str(incident.id),
                                "device_id": str(incident.device_id),
                                "house_id": inc_house_id,
                                "type": incident.alert_type,
                                "alert_type": incident.alert_type,
                                "alert_level": incident.alert_level,
                                "message": incident.message,
                                "notes": incident.notes,
                                "patient_name": payload.get("patient_name"),
                                "video_clip_url": incident.video_clip_url,
                                "thumbnail_url": incident.thumbnail_url,
                                "created_at": incident.created_at.isoformat() if incident.created_at else None,
                                "escalation_seconds": escalation_delay if is_escalatable else None,
                            },
                        }, ensure_ascii=False)
                        for client_ws in list(alert_clients):
                            try:
                                await client_ws.send_text(alert_new_payload)
                            except Exception:
                                if client_ws in alert_clients:
                                    alert_clients.remove(client_ws)
                    except Exception as ws_err:
                        logger.warning("[Lifespan] WS broadcast warning: %s", ws_err)

                    # Gửi thông báo khẩn cấp (FCM) tới người nhà khi té ngã hoặc cảnh báo nguy cấp
                    if incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL") or incident.alert_level in ("HIGH", "CRITICAL"):
                        try:
                            import asyncio
                            from uuid import UUID
                            from app.models.camera_recording import CameraRecording
                            from app.models.device import Device
                            from app.models.house import House, HouseMember
                            from app.models.user import User
                            from app.services.notification.fcm_service import FCMService
                            from app.services.storage import video_storage
                            from sqlalchemy import select, or_

                            # Chờ tối đa 20s để VideoArchive trên Edge upload snapshot + clip 5s lên S3 (đo thực tế ~17s) và cập nhật DB
                            if incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED") and incident.alert_level == "CRITICAL":
                                for _ in range(40):
                                    has_clip = bool(incident.video_clip_url) and not incident.video_clip_url.startswith("/recordings/")
                                    has_thumb = bool(incident.thumbnail_url) and not incident.thumbnail_url.startswith("/recordings/")
                                    if has_clip and has_thumb:
                                        break
                                    await asyncio.sleep(0.5)
                                    await session.refresh(incident)

                            fcm_image_url = None
                            if incident.thumbnail_url and incident.thumbnail_url.startswith("/api/v1/camera/archive/") and incident.thumbnail_url.endswith("/playback"):
                                try:
                                    rec_id = UUID(incident.thumbnail_url.split("/")[5])
                                    rec = await session.get(CameraRecording, rec_id)
                                    if rec:
                                        fcm_image_url = await asyncio.to_thread(
                                            lambda: video_storage.client().generate_presigned_url(
                                                "get_object",
                                                Params={"Bucket": video_storage.bucket(), "Key": rec.object_key},
                                                ExpiresIn=3600,
                                            )
                                        )
                                except Exception:
                                    pass

                            device = await session.get(Device, incident.device_id)
                            if device and device.house_id:
                                house = await session.get(House, device.house_id)
                                member_subq = select(HouseMember.user_id).where(
                                    HouseMember.house_id == device.house_id,
                                    HouseMember.status == "ACTIVE",
                                )
                                user_query = select(User).where(
                                    User.is_active.is_(True),
                                    or_(
                                        User.id == house.owner_id if house else False,
                                        User.id.in_(member_subq),
                                    ),
                                )
                                users_res = await session.execute(user_query)
                                house_users = users_res.scalars().all()
                                tokens = list(dict.fromkeys(
                                    u.fcm_token
                                    for u in house_users
                                    if u.fcm_token
                                    and getattr(u, "notifications_enabled", True)
                                    and getattr(u, "critical_alert_enabled", True)
                                ))
                                if tokens:
                                    fcm = FCMService()
                                    cred_path = Path(settings.FCM_SERVICE_ACCOUNT_PATH)
                                    if not cred_path.is_absolute() and not cred_path.is_file():
                                        cred_path = Path(__file__).resolve().parents[1] / cred_path
                                    if cred_path.is_file():
                                        fcm.initialize(str(cred_path))
                                    fcm_title = f"🚨 CẢNH BÁO TÉ NGÃ: {payload.get('patient_name')}!" if payload.get('patient_name') else "🚨 CẢNH BÁO TÉ NGÃ KHẨN CẤP"
                                    fcm.send_alert(
                                        fcm_tokens=tokens,
                                        title=fcm_title,
                                        body=incident.message or "Phát hiện sự cố té ngã tại camera!",
                                        data={
                                            "type": "FALL_ALERT",
                                            "incident_id": str(incident.id),
                                            "device_id": str(incident.device_id),
                                            "alert_type": incident.alert_type,
                                            "alert_level": incident.alert_level,
                                            "video_clip_url": incident.video_clip_url or "",
                                            "thumbnail_url": incident.thumbnail_url or "",
                                        },
                                        priority="high",
                                        image_url=fcm_image_url,
                                    )
                                    logger.info("[Lifespan] Đã gửi thông báo té ngã tới %d thiết bị.", len(tokens))
                        except Exception as fcm_err:
                            logger.warning("[Lifespan] FCM push notification warning: %s", fcm_err)
            except Exception as e:
                logger.error("[Lifespan] Error saving MQTT alert: %s", e)
        asyncio.run_coroutine_threadsafe(_save_alert(), loop)

    mqtt_subscriber.on_telemetry(handle_telemetry)
    mqtt_subscriber.on_alert(handle_alert)
    mqtt_subscriber.start()
    logger.info("✅ MQTT Subscriber started and handlers registered.")

    # Appointment & Voice reminder background workers
    from app.services.scheduler import appointment_scheduler_service, voice_reminder_scheduler_service
    await appointment_scheduler_service.start()
    await voice_reminder_scheduler_service.start()
    logger.info("✅ AppointmentSchedulerService & VoiceReminderSchedulerService started.")

    # Background task: Tự động đồng bộ các avatar dạng static file cục bộ lên Base64 trong database
    async def _sync_local_avatars_to_cloud():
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
                if updated_count > 0:
                    await session.commit()
                    logger.info("✅ Auto-migrated %d local avatar(s) to cloud Base64.", updated_count)
        except Exception as e:
            logger.warning("[Lifespan] Avatar cloud sync warning: %s", e)

    asyncio.create_task(_sync_local_avatars_to_cloud())
    from app.services.aws_backup_service import aws_backup_service
    aws_backup_service.start()

    yield

    # ---- Shutdown ----
    logger.info("🛑 Shutting down...")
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
    """Set request language and attach HTTP security headers."""
    request.state.language = normalize_language(request.headers.get("accept-language"))
    response = await call_next(request)
    response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    response.headers.setdefault("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


# Xử lý ngoại lệ HTTPException, dịch thông báo lỗi theo ngôn ngữ và trả về JSON
@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    language = getattr(request.state, "language", "vi")
    content = {"detail": exc.detail}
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


# Bắt lỗi kiểm tra dữ liệu RequestValidationError, ghi log và trả về thông báo lỗi 422
@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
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


# Xử lý lỗi máy chủ chưa bắt, ghi log và trả về phản hồi 500 kèm CORS
@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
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
