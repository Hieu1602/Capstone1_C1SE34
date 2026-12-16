"""
TỔNG QUAN FILE: mqtt_handlers.py (services/mqtt)
- Vai trò: Xây dựng cặp callback `handle_telemetry` và `handle_alert` để xử lý tin nhắn MQTT từ Edge Hub gửi lên (lưu DB, upload S3 clip/ảnh, hợp nhất sinh hiệu té ngã, đẩy WebSocket và gửi FCM).
- Ai gọi / Nơi sử dụng: `app/main.py` lifespan gọi `create_mqtt_handlers(loop)` để gắn vào `MQTTSubscriber`.
- Luồng dữ liệu: Thread paho-mqtt -> đẩy coroutine vào `asyncio` event loop chính qua `run_coroutine_threadsafe` -> gọi `crud_vital.create` / `crud_incident.create_from_edge`.
"""

import asyncio
import json
import logging
from pathlib import Path
from typing import Callable

from app.core.config import settings

logger = logging.getLogger(__name__)

_LEVEL_RANK = {"SUPPRESSED": 0, "HIGH": 1, "CRITICAL": 2}


def _carry_evidence(payload: dict, old_notes: object, old_sources: object) -> None:
    """Bản cập nhật thời gian nằm sàn mang theo bằng chứng đã lưu (âm thanh, khuôn mặt) để xét mức và không bị mất."""
    from app.services.vitals.alert_texts import parse_notes

    try:
        # Bản cập nhật mất dấu khuôn mặt gửi tên rỗng: không để nó xóa người đã nhận ra ở bản đầu.
        new = {k: v for k, v in json.loads(payload.get("notes") or "{}").items() if v is not None}
        payload["notes"] = json.dumps({**parse_notes(old_notes)[0], **new}, ensure_ascii=False)
        payload["sources"] = list(dict.fromkeys([*json.loads(old_sources or "[]"), *(payload.get("sources") or ["camera"])]))
    except (ValueError, TypeError):
        pass


async def dispatch_incident_notifications(
    session,
    incident,
    payload: dict,
    trigger_side_effects: bool = True,
) -> None:
    """Phát WS thời gian thực cho mọi worker; chỉ kích hoạt Redis/còi/escalation/FCM trên 1 worker."""
    if getattr(incident, "alert_level", None) == "SUPPRESSED":
        return

    if trigger_side_effects:
        try:
            from app.services.redis import redis_service

            await redis_service.invalidate_incidents_cache()
            await redis_service.push_recent_alert({
                "id": str(incident.id),
                "device_id": str(incident.device_id),
                "alert_type": incident.alert_type,
                "alert_level": incident.alert_level,
                "message": incident.message,
                "created_at": incident.created_at.isoformat() if getattr(incident, "created_at", None) else None,
            })
        except Exception:
            pass

        if (
            incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED")
            and incident.alert_level == "CRITICAL"
        ):
            try:
                from app.api.rest.endpoints.camera.camera import extra_sources, forward

                cam_id = str(incident.device_id)
                await forward(
                    "/alarm",
                    {"trigger": True},
                    camera_id=cam_id if cam_id in extra_sources() else None,
                )
            except Exception as siren_err:
                logger.debug("[Lifespan] Camera siren trigger skipped: %s", siren_err)

    # Té ngã mức HIGH (10-14s) mới chỉ báo; camera sẽ nâng lên CRITICAL ở giây 15 nếu người đó chưa đứng dậy.
    is_escalatable = (
        incident.alert_type in ("CRITICAL_TRIAD", "CARDIO_COLLAPSE")
        or incident.alert_level == "CRITICAL"
    )
    escalation_delay = 45
    try:
        from app.api.websockets.vitals_ws import alert_clients, manager
        from app.services.escalation_service import (
            get_fall_escalation_delay,
            schedule_auto_escalation,
        )

        escalation_delay = get_fall_escalation_delay(incident)
        if trigger_side_effects and is_escalatable:
            schedule_auto_escalation(incident.id, escalation_delay)

        from app.services.vitals.alert_texts import alert_audience, alert_snapshot

        audience = alert_audience(incident.alert_type, incident.notes)
        snapshot = alert_snapshot(incident.notes)
        snapshot["patient_name"] = snapshot["patient_name"] or payload.get("patient_name")
        ws_data = {
            "type": "incident_alert",
            "audience": audience,
            "alert_type": incident.alert_type,
            "alert_level": incident.alert_level,
            "message": incident.message,
            "incident_id": str(incident.id),
            "video_clip_url": incident.video_clip_url,
            "thumbnail_url": incident.thumbnail_url,
            "device_id": str(incident.device_id),
            "notes": incident.notes,
            **snapshot,
            "escalation_seconds": escalation_delay if is_escalatable else None,
        }
        await manager.broadcast_to_device(str(incident.device_id), ws_data)

        inc_house_id = payload.get("_house_id")
        if not inc_house_id:
            try:
                from app.models.device import Device

                dev_obj = await session.get(Device, incident.device_id) if incident.device_id else None
                if dev_obj and dev_obj.house_id:
                    inc_house_id = str(dev_obj.house_id)
            except Exception:
                pass

        alert_new_payload = json.dumps(
            {
                "type": "ALERT_NEW",
                "alert_type": incident.alert_type,
                "house_id": inc_house_id,
                "data": {
                    "id": str(incident.id),
                    "device_id": str(incident.device_id),
                    "house_id": inc_house_id,
                    "audience": audience,
                    "type": incident.alert_type,
                    "alert_type": incident.alert_type,
                    "alert_level": incident.alert_level,
                    "message": incident.message,
                    "notes": incident.notes,
                    **snapshot,
                    "video_clip_url": incident.video_clip_url,
                    "thumbnail_url": incident.thumbnail_url,
                    "created_at": incident.created_at.isoformat() if getattr(incident, "created_at", None) else None,
                    "escalation_seconds": escalation_delay if is_escalatable else None,
                },
            },
            ensure_ascii=False,
        )
        for client_ws in list(alert_clients):
            try:
                await client_ws.send_text(alert_new_payload)
            except Exception:
                if client_ws in alert_clients:
                    alert_clients.remove(client_ws)
    except Exception as ws_err:
        logger.warning("[Lifespan] WS broadcast warning: %s", ws_err)

    if trigger_side_effects and (
        incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL", "ACOUSTIC_DISTRESS", "ELDERLY_OUT_OF_VIEW", "HELP_CALL_CHECK")
        or incident.alert_level in ("HIGH", "CRITICAL")
    ):
        try:
            from uuid import UUID
            from sqlalchemy import or_, select
            from app.models.camera_recording import CameraRecording
            from app.models.device import Device
            from app.models.house import House, HouseMember
            from app.models.user import User
            from app.services.notification.fcm_service import FCMService
            from app.services.storage import video_storage
            from app.services.vitals.alert_texts import alert_recipients, alert_title

            # Không chờ ảnh/clip tải lên: người nhà chỉ có 5-15 giây để xác nhận trước khi hệ thống tự gọi.
            fcm_image_url = None
            if (
                incident.thumbnail_url
                and incident.thumbnail_url.startswith("/api/v1/camera/archive/")
                and incident.thumbnail_url.endswith("/playback")
            ):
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
                house_users = alert_recipients(users_res.scalars().all(), incident.alert_type, incident.notes)
                has_eligible = any(
                    u.fcm_token
                    and getattr(u, "notifications_enabled", True)
                    and getattr(u, "critical_alert_enabled", True)
                    for u in house_users
                )
                if has_eligible:
                    fcm = FCMService()
                    cred_path = Path(settings.FCM_SERVICE_ACCOUNT_PATH)
                    if not cred_path.is_absolute() and not cred_path.is_file():
                        cred_path = Path(__file__).resolve().parents[3] / cred_path
                    if cred_path.is_file():
                        fcm.initialize(str(cred_path))
                    fcm_title = alert_title(incident.alert_type, incident.alert_level, incident.notes)
                    fcm_res = fcm.send_alert_split_by_role(
                        users=house_users,
                        title=fcm_title,
                        body=incident.message or "Có sự cố cần kiểm tra. Hãy xem camera hoặc gọi cho cụ ngay.",
                        data={
                            "type": "FALL_ALERT" if "FALL" in incident.alert_type else "INCIDENT_ALERT",
                            "incident_id": str(incident.id),
                            "device_id": str(incident.device_id),
                            "alert_type": incident.alert_type,
                            "alert_level": incident.alert_level,
                            "escalation_seconds": str(escalation_delay) if is_escalatable else "",
                            "video_clip_url": incident.video_clip_url or "",
                            "thumbnail_url": incident.thumbnail_url or "",
                        },
                        priority="high",
                        image_url=fcm_image_url,
                    )
                    logger.info("[Lifespan] Đã gửi thông báo té ngã FCM: %s", fcm_res)
        except Exception as fcm_err:
            logger.warning("[Lifespan] FCM push notification warning: %s", fcm_err)


async def check_camera_offline_and_cleanup() -> None:
    """Giám sát thiết bị UNKNOWN_OFFLINE (> 5 phút mất heartbeat) và dọn bản ghi SUPPRESSED cũ hơn 14 ngày."""
    import hashlib
    import time as _time
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import delete, select, text, update
    from app.core.database import AsyncSessionFactory
    from app.crud.crud_incident import crud_incident
    from app.models.device import Device, DeviceType
    from app.models.device_config import DeviceConfig
    from app.models.incident import Incident
    from app.services.redis import redis_service
    from app.services.vitals.fall_watch_fusion import get_sensor_matrix_config

    try:
        async with AsyncSessionFactory() as db:
            # 1. Dọn các bản ghi audit SUPPRESSED hết hạn lưu trữ (mặc định 14 ngày)
            cutoff_suppressed = datetime.now(timezone.utc) - timedelta(days=14)
            await db.execute(
                delete(Incident).where(
                    Incident.alert_level == "SUPPRESSED",
                    Incident.created_at < cutoff_suppressed,
                )
            )

            # 2. Kiểm tra trạng thái UNKNOWN_OFFLINE của Camera giám sát (gồm hình ảnh & âm thanh) theo từng nhà
            houses = await redis_service.get_monitored_houses()
            now_ts = _time.time()
            seen_cam_ids = set()
            bind = db.get_bind() if hasattr(db, "get_bind") else None
            is_postgres = getattr(getattr(bind, "dialect", None), "name", "") == "postgresql"

            for house_id_str in houses:
                health = await redis_service.get_json_key(f"secai:sensor_health:{house_id_str}")
                if not health or not health.get("camera_device_id"):
                    continue
                cam_id = health["camera_device_id"]
                last_seen = float(health.get("server_ts", 0.0))
                cam_state = str(health.get("camera_state") or "ON")
                offline_sec = 300.0
                try:
                    from uuid import UUID
                    cfg = await db.get(DeviceConfig, UUID(str(cam_id)))
                    offline_sec = float(get_sensor_matrix_config(cfg)["device_offline_alert_sec"])
                except Exception:
                    pass

                if cam_state == "OFF_BY_USER":
                    continue
                is_unknown_offline = (health.get("status") == "unknown_offline") or ((now_ts - last_seen) > offline_sec)
                if not is_unknown_offline:
                    continue

                from uuid import UUID
                cam_uuid = UUID(str(cam_id))
                if cam_uuid in seen_cam_ids:
                    continue
                seen_cam_ids.add(cam_uuid)

                # Khóa phân tán Redis tránh nhiều worker tạo trùng thông báo mất kết nối cho cùng camera
                lock_acquired = True
                try:
                    r_client = await redis_service._client()
                    lock_acquired = bool(
                        await r_client.set(f"secai:lock:device_offline:{cam_uuid}", "1", ex=300, nx=True)
                    )
                except TypeError:
                    lock_acquired = True
                except Exception:
                    lock_acquired = True
                if not lock_acquired:
                    continue

                if is_postgres:
                    lock_digest = hashlib.blake2b(
                        f"device_offline:{cam_uuid}".encode("utf-8"), digest_size=8
                    ).digest()
                    lock_int = int.from_bytes(lock_digest, byteorder="big", signed=True)
                    await db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": lock_int})

                recent_cutoff = datetime.now(timezone.utc) - timedelta(minutes=60)
                dup = (await db.execute(
                    select(Incident.id).where(
                        Incident.device_id == cam_uuid,
                        Incident.alert_type == "DEVICE_OFFLINE",
                        Incident.created_at >= recent_cutoff,
                    ).limit(1)
                )).scalar_one_or_none()
                if dup:
                    continue

                inc = await crud_incident.create(db, {
                    "device_id": cam_uuid,
                    "alert_type": "DEVICE_OFFLINE",
                    "alert_level": "LOW",
                    "message": "Camera AI giám sát đã mất kết nối hơn 5 phút nên tạm ngừng theo dõi hình ảnh và âm thanh. Hãy kiểm tra nguồn điện và Wi-Fi của camera.",
                    "notes": json.dumps({"health_state": "UNKNOWN_OFFLINE"}, ensure_ascii=False),
                    "is_acknowledged": False,
                })
                await db.commit()
                await dispatch_incident_notifications(db, inc, {"_house_id": house_id_str}, trigger_side_effects=True)
            await db.commit()
    except Exception as exc:
        logger.debug("[SensorHealth] Lỗi kiểm tra thiết bị offline / dọn dẹp SUPPRESSED: %s", exc)


def create_heartbeat_handler(loop: asyncio.AbstractEventLoop) -> Callable[[dict], None]:
    """Tạo callback nhận heartbeat Camera/Mic từ MQTT để cập nhật trạng thái ON / OFF_BY_USER / UNKNOWN_OFFLINE."""
    def handle_heartbeat(payload: dict) -> None:
        async def _save_hb():
            try:
                import time as _time
                from datetime import datetime, timezone
                from uuid import UUID
                from sqlalchemy import update
                from app.core.database import AsyncSessionFactory
                from app.models.device import Device
                from app.models.incident import Incident
                from app.services.redis import redis_service

                cam_raw = payload.get("camera_device_id") or payload.get("device_id")
                if not cam_raw:
                    return
                async with AsyncSessionFactory() as db:
                    cam_uuid = UUID(str(cam_raw))
                    dev = await db.get(Device, cam_uuid)
                    if not dev or not dev.house_id:
                        return
                    house_id_str = str(dev.house_id)
                    status = str(payload.get("status") or "online")
                    health_doc = {
                        "camera_device_id": house_id_str and str(cam_uuid),
                        "camera_active": bool(payload.get("camera_active", status == "online")),
                        "camera_state": payload.get("camera_state") or ("UNKNOWN_OFFLINE" if status == "unknown_offline" else "ON"),
                        "audio_active": bool(payload.get("audio_active", status == "online")),
                        "audio_state": payload.get("audio_state") or ("UNKNOWN_OFFLINE" if status == "unknown_offline" else "ON"),
                        "status": status,
                        "server_ts": _time.time(),
                    }
                    await redis_service.set_json_key(f"secai:sensor_health:{house_id_str}", health_doc, ttl=3600)
                    await redis_service.track_sensor_house(house_id_str)
                    if status == "online":
                        await db.execute(
                            update(Incident)
                            .where(
                                Incident.device_id == cam_uuid,
                                Incident.alert_type == "DEVICE_OFFLINE",
                                Incident.is_acknowledged.is_(False),
                            )
                            .values(
                                is_acknowledged=True,
                                acknowledged_at=datetime.now(timezone.utc),
                                notes="Tự động đóng: Camera AI giám sát đã trực tuyến trở lại.",
                            )
                        )
                        await db.commit()
            except Exception as exc:
                logger.debug("[Heartbeat] Lỗi lưu sensor_health: %s", exc)

        asyncio.run_coroutine_threadsafe(_save_hb(), loop)

    return handle_heartbeat


def create_mqtt_handlers(
    loop: asyncio.AbstractEventLoop,
) -> tuple[Callable[[dict], None], Callable[[dict], None]]:
    """Khởi tạo cặp callback `(handle_telemetry, handle_alert)` chạy an toàn trên event loop chính của FastAPI."""

    # Tiếp nhận payload telemetry từ thread MQTT và đẩy coroutine lưu chỉ số sinh hiệu vào event loop chính.
    def handle_telemetry(payload: dict) -> None:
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

    # Tiếp nhận payload cảnh báo từ thread MQTT và đẩy coroutine xử lý sự cố khẩn cấp vào event loop chính.
    def handle_alert(payload: dict) -> None:
        async def _save_alert():
            try:
                import time as _time
                from uuid import UUID
                from sqlalchemy.exc import IntegrityError
                from sqlalchemy.ext.asyncio import AsyncSession
                from app.core.database import AsyncSessionFactory
                from app.crud.crud_incident import crud_incident
                from app.crud.crud_vital import crud_vital
                from app.services.redis import redis_service

                async with AsyncSessionFactory() as session:
                    raw_dev = payload.get("device_id")
                    if raw_dev:
                        dev_uuid = await crud_vital.resolve_device_uuid(session, raw_dev)
                        if dev_uuid:
                            payload["device_id"] = dev_uuid

                    from app.services.vitals.alert_texts import AWAY_ONLY_TYPES, away_message

                    if payload.get("alert_type") in AWAY_ONLY_TYPES:
                        from app.models.device import Device
                        from app.models.house import House

                        camera = await session.get(Device, payload["device_id"]) if isinstance(payload.get("device_id"), UUID) else None
                        house = await session.get(House, camera.house_id) if camera and camera.house_id else None
                        if not house or house.current_mode != "AWAY":
                            return
                        try:
                            person = json.loads(payload.get("notes") or "{}").get("patient_name")
                        except (ValueError, TypeError, AttributeError):
                            person = None
                        payload["message"] = away_message(payload["alert_type"], person)
                        payload["_house_id"] = str(house.id)

                    if settings.AWS_S3_BUCKET_INCIDENTS and (settings.AWS_ACCESS_KEY_ID or settings.AWS_S3_ENDPOINT):
                        clip_path = payload.get("clip_path")
                        if clip_path and Path(clip_path).is_file():
                            try:
                                from app.services.storage.object_storage import object_storage

                                event_name = f"{payload.get('id', 'incident')}.mp4"
                                cloud_url = await asyncio.to_thread(
                                    object_storage.upload_file, clip_path, event_name, "video/mp4"
                                )
                                if cloud_url:
                                    payload["video_clip_url"] = cloud_url
                            except Exception as up_err:
                                logger.warning("[Lifespan] Không thể upload clip lên Object Storage: %s", up_err)

                        snapshots = payload.get("snapshots")
                        thumb_path = payload.get("thumbnail_path") or (
                            snapshots[0] if isinstance(snapshots, list) and snapshots else None
                        )
                        if thumb_path and Path(thumb_path).is_file():
                            try:
                                from app.services.storage.object_storage import object_storage

                                thumb_name = f"{payload.get('id', 'incident')}.jpg"
                                cloud_thumb = await asyncio.to_thread(
                                    object_storage.upload_file, thumb_path, thumb_name, "image/jpeg"
                                )
                                if cloud_thumb:
                                    payload["thumbnail_url"] = cloud_thumb
                            except Exception as up_err:
                                logger.warning("[Lifespan] Không thể upload ảnh lên Object Storage: %s", up_err)

                        audio_path = payload.get("audio_path")
                        if audio_path and Path(audio_path).is_file():
                            try:
                                from app.services.storage.object_storage import object_storage

                                audio_name = f"{payload.get('id', 'incident')}.wav"
                                cloud_audio = await asyncio.to_thread(
                                    object_storage.upload_file, audio_path, audio_name, "audio/wav"
                                )
                                if cloud_audio:
                                    payload["audio_url"] = cloud_audio
                                    try:
                                        notes_obj = json.loads(payload["notes"]) if isinstance(payload.get("notes"), str) else dict(payload.get("notes") or {})
                                    except (ValueError, TypeError):
                                        notes_obj = {}
                                    if isinstance(notes_obj.get("audio"), dict):
                                        notes_obj["audio"]["audio_url"] = cloud_audio
                                    else:
                                        notes_obj["audio_url"] = cloud_audio
                                    payload["notes"] = json.dumps(notes_obj, ensure_ascii=False)
                            except Exception as up_err:
                                logger.warning("[Lifespan] Không thể upload âm thanh lên Object Storage: %s", up_err)

                    fusion_watch_cleanup_id: str | None = None
                    alert_type = str(payload.get("alert_type") or "")
                    if alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED"):
                        from app.services.vitals.fall_watch_fusion import (
                            apply_to_alert,
                            fuse_fall_with_watch,
                            is_non_elderly_fall,
                        )

                        if payload.get("update_floor_duration") and payload.get("id"):
                            first_report = await crud_incident.get(session, UUID(str(payload["id"])))
                            if first_report:
                                _carry_evidence(payload, first_report.notes, first_report.sources)

                        confirmed = False
                        try:
                            confirmed = await fuse_fall_with_watch(session, payload)
                            fusion_meta = json.loads(payload.get("notes") or "{}").get("fusion") or {}
                            if confirmed and (fusion_meta.get("watch") or {}).get("abnormal") and fusion_meta.get("watch_device_id"):
                                fusion_watch_cleanup_id = str(fusion_meta["watch_device_id"])
                        except Exception as fuse_err:
                            logger.warning("[Lifespan] Không kết hợp được dữ liệu đồng hồ: %s", fuse_err)
                            confirmed = apply_to_alert(payload, None)

                        if not confirmed or payload.get("suppressed"):
                            # Nếu là gói cập nhật nằm sàn mà vẫn chưa đạt ngưỡng -> bỏ qua không ghi thêm
                            if payload.get("update_floor_duration"):
                                return
                            payload["alert_level"] = "SUPPRESSED"
                            payload["is_acknowledged"] = True
                    elif alert_type in ("ACOUSTIC_DISTRESS", "ACOUSTIC_IMPACT") or payload.get("fusion_only"):
                        from app.services.vitals.fall_watch_fusion import evaluate_fall_matrix, fuse_acoustic_with_watch

                        confirmed = await fuse_acoustic_with_watch(session, payload)
                        pending_id = payload.get("upgrade_pending_incident_id")
                        if pending_id and isinstance(session, AsyncSession):
                            house_key = payload.get("_house_id") or str(payload.get("device_id") or "default")
                            lock_key = f"secai:fusion:lock:{house_key}:{pending_id}"
                            won_lock = await redis_service.acquire_fusion_lock(lock_key, ttl=15)
                            pending_uuid = UUID(str(pending_id))
                            inc_row = await crud_incident.get(session, pending_uuid)
                            if inc_row and inc_row.alert_level == "SUPPRESSED" and won_lock:
                                from app.services.vitals.alert_texts import parse_notes

                                n_obj = parse_notes(inc_row.notes)[0]
                                old_fusion = n_obj.get("fusion") or {}
                                n_obj["audio"] = payload.get("pending_audio_meta")
                                promo_payload = {
                                    "alert_level": inc_row.alert_level,
                                    "confidence": getattr(inc_row, "confidence", 0.7),
                                    "message": inc_row.message,
                                    "sources": json.loads(inc_row.sources) if isinstance(inc_row.sources, str) else ["camera"],
                                    "notes": json.dumps(n_obj, ensure_ascii=False),
                                }
                                evaluate_fall_matrix(promo_payload, old_fusion.get("watch"), old_fusion.get("watch_device_id"))
                                inc_row.alert_level = promo_payload["alert_level"]
                                inc_row.message = promo_payload["message"]
                                inc_row.notes = promo_payload["notes"]
                                inc_row.sources = json.dumps(promo_payload["sources"], ensure_ascii=False)
                                inc_row.confidence = promo_payload.get("confidence")
                                inc_row.is_acknowledged = False
                                await session.commit()
                                await redis_service.delete_key(f"secai:pending_fall:{house_key}")
                                await dispatch_incident_notifications(session, inc_row, payload, trigger_side_effects=True)
                            return

                        if payload.get("skip_db_audit"):
                            return
                        if not confirmed:
                            payload["alert_level"] = "SUPPRESSED"
                            payload["is_acknowledged"] = True

                    event_uuid: UUID | None = None
                    if payload.get("id"):
                        try:
                            event_uuid = UUID(str(payload["id"]))
                        except (ValueError, TypeError):
                            event_uuid = None

                    incident = (
                        await crud_incident.get(session, event_uuid)
                        if (event_uuid and isinstance(session, AsyncSession))
                        else None
                    )
                    created_by_this_worker = False
                    promoted_by_this_worker = False

                    # Nâng mức tại chỗ khi người ngã vẫn nằm đó: SUPPRESSED -> HIGH (10s) -> CRITICAL (15s)
                    new_rank = _LEVEL_RANK.get(str(payload.get("alert_level")), 0)
                    if incident is not None and _LEVEL_RANK.get(incident.alert_level, 2) < new_rank:
                        if incident.alert_level == "HIGH" and incident.is_acknowledged:
                            return  # người nhà đã xác nhận từ mức HIGH thì không báo động và không gọi nữa
                        house_key = payload.get("_house_id") or str(incident.device_id or "default")
                        # Khóa riêng cho mức CRITICAL vì khóa của mức HIGH cách đó 5s vẫn còn hiệu lực.
                        lock_key = f"secai:fusion:lock:{house_key}:{incident.id}" + (":CRITICAL" if new_rank == 2 else "")
                        if await redis_service.acquire_fusion_lock(lock_key, ttl=15):
                            incident.alert_level = payload["alert_level"]
                            incident.message = payload.get("message") or incident.message
                            incident.notes = payload.get("notes") or incident.notes
                            incident.sources = json.dumps(payload.get("sources") or ["camera"], ensure_ascii=False)
                            incident.confidence = payload.get("confidence", incident.confidence)
                            incident.is_acknowledged = False
                            await session.commit()
                            await redis_service.delete_key(f"secai:pending_fall:{house_key}")
                            promoted_by_this_worker = True
                        else:
                            # Worker khác đang lưu: chờ bản đã nâng mức để client của worker này cũng nhận đúng mức mới.
                            for _ in range(10):
                                await session.refresh(incident)
                                if _LEVEL_RANK.get(incident.alert_level, 2) >= new_rank:
                                    break
                                await asyncio.sleep(0.3)
                    elif incident is None:
                        try:
                            incident = await crud_incident.create_from_edge(session, payload)
                            if fusion_watch_cleanup_id and payload.get("alert_level") != "SUPPRESSED":
                                from datetime import datetime, timedelta, timezone
                                from sqlalchemy import delete
                                from app.models.incident import Incident

                                await session.execute(
                                    delete(Incident).where(
                                        Incident.device_id == UUID(fusion_watch_cleanup_id),
                                        Incident.is_acknowledged.is_(False),
                                        Incident.alert_type.in_((
                                            "CRITICAL_TRIAD", "CARDIO_COLLAPSE", "EXERTION_HYPOXIA",
                                            "HIGH_HEART_RATE", "LOW_HEART_RATE", "LOW_SPO2",
                                            "SUDDEN_HR_SPIKE", "SUDDEN_HR_DROP", "FEVER_TACHYCARDIA",
                                        )),
                                        Incident.created_at >= datetime.now(timezone.utc) - timedelta(seconds=15),
                                    )
                                )
                            await session.commit()
                            created_by_this_worker = True
                        except IntegrityError:
                            await session.rollback()
                            incident = await crud_incident.get(session, event_uuid) if event_uuid else None
                            if incident is None:
                                raise

                    # Nếu là bản ghi SUPPRESSED: đặt pending_fall lên Redis 15s (nếu worker thắng tạo) và kết thúc êm (không WS/FCM)
                    if incident.alert_level == "SUPPRESSED" or payload.get("alert_level") == "SUPPRESSED":
                        # Chỉ cú ngã mới chờ nguồn khác xác nhận; tiếng kêu đơn lẻ không được tính là cú ngã đang chờ.
                        if created_by_this_worker and payload.get("_house_id") and "FALL_DETECTED" in incident.alert_type:
                            await redis_service.set_json_key(
                                f"secai:pending_fall:{payload['_house_id']}",
                                {
                                    "incident_id": str(incident.id),
                                    "server_ts": _time.time(),
                                    "non_elderly": is_non_elderly_fall(payload.get("notes")),
                                },
                                ttl=15,
                            )
                        return

                    trigger_once = created_by_this_worker or promoted_by_this_worker
                    await dispatch_incident_notifications(session, incident, payload, trigger_side_effects=trigger_once)
            except Exception as e:
                logger.error("[Lifespan] Error saving MQTT alert: %s", e)

        asyncio.run_coroutine_threadsafe(_save_alert(), loop)

    return handle_telemetry, handle_alert
