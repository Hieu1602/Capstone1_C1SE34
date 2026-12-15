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


def create_mqtt_handlers(
    loop: asyncio.AbstractEventLoop,
) -> tuple[Callable[[dict], None], Callable[[dict], None]]:
    """Khởi tạo cặp callback `(handle_telemetry, handle_alert)` chạy an toàn trên event loop chính của FastAPI.

    Tham số:
        loop: Event loop asyncio chính của server FastAPI.
    Trả về:
        Tuple hai hàm đồng bộ `handle_telemetry(payload)` và `handle_alert(payload)` để gắn vào MQTTSubscriber.
    """

    # Tiếp nhận payload telemetry từ thread MQTT và đẩy coroutine lưu chỉ số sinh hiệu vào event loop chính.
    def handle_telemetry(payload: dict) -> None:
        # Mở phiên DB bất đồng bộ để lưu bản ghi telemetry vào database và commit giao dịch an toàn.
        async def _save():
            # Lưu dữ liệu telemetry MQTT vào database và ghi log lỗi nếu ghi DB thất bại để không sập subscriber.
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
        # Xử lý toàn bộ luồng lưu sự cố MQTT gồm chuẩn hóa thiết bị, upload media, phát WS và gửi FCM.
        async def _save_alert():
            # Thực thi toàn bộ luồng lưu cảnh báo MQTT và bắt ngoại lệ tổng nhằm bảo vệ callback khỏi văng lỗi.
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

                    # Chỉ upload trực tiếp từ backend khi file tồn tại local trên backend và có cấu hình AWS S3;
                    # luồng camera Docker dùng VideoArchive (Edge -> S3 -> /api/v1/camera/archive).
                    if settings.AWS_S3_BUCKET_INCIDENTS and (settings.AWS_ACCESS_KEY_ID or settings.AWS_S3_ENDPOINT):
                        clip_path = payload.get("clip_path")
                        if clip_path and Path(clip_path).is_file():
                            # Upload file video clip sự cố lên Object Storage ngoài thread chính và ghi cảnh báo nếu upload thất bại.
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
                            # Upload ảnh thumbnail sự cố lên Object Storage ngoài thread chính và tiếp tục lưu incident dù upload lỗi.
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
                            # Upload đoạn âm thanh bằng chứng (.wav) lên Object Storage và gắn lại URL trong notes.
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

                    if payload.get("alert_type") in ("FALL_DETECTED", "AI_FALL_DETECTED"):
                        # Kết hợp cảnh báo té ngã camera với sinh hiệu đồng hồ/âm thanh và bỏ qua nếu chưa đủ xác nhận.
                        from app.services.vitals.fall_watch_fusion import apply_to_alert, fuse_fall_with_watch

                        confirmed = False
                        try:
                            confirmed = await fuse_fall_with_watch(session, payload)
                            fusion_meta = json.loads(payload.get("notes") or "{}").get("fusion") or {}
                            if confirmed and (fusion_meta.get("watch") or {}).get("abnormal") and fusion_meta.get(
                                "watch_device_id"
                            ):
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
                            confirmed = apply_to_alert(payload, None)

                        if not confirmed or payload.get("suppressed"):
                            fusion_meta = json.loads(payload.get("notes") or "{}").get("fusion") or {}
                            watch_meta = fusion_meta.get("watch") or {}
                            logger.warning(
                                "[FallFusion] Bỏ qua cảnh báo té ngã chưa đủ xác nhận (reason=%s, device=%s, hr=%s, thresholds=%s)",
                                fusion_meta.get("suppression_reason"),
                                payload.get("device_id"),
                                watch_meta.get("heart_rate"),
                                watch_meta.get("thresholds"),
                            )
                            return

                    incident = await crud_incident.create_from_edge(session, payload)
                    await session.commit()
                    # Làm mới cache danh sách sự cố trên Redis sau khi tạo incident và bỏ qua nếu Redis không sẵn sàng.
                    try:
                        from app.services.redis import redis_service

                        await redis_service.invalidate_incidents_cache()
                    except Exception:
                        pass

                    if (
                        incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED")
                        and incident.alert_level == "CRITICAL"
                    ):
                        # Gửi lệnh kích hoạt còi hú tới camera khi té ngã CRITICAL và bỏ qua nếu camera không phản hồi.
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

                    # Real-time WebSocket broadcast & Auto-Escalation (45s)
                    try:
                        from app.api.websockets.vitals_ws import alert_clients, manager
                        from app.services.escalation_service import (
                            get_fall_escalation_delay,
                            schedule_auto_escalation,
                        )

                        is_escalatable = (
                            incident.alert_type
                            in ("FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL_TRIAD", "CARDIO_COLLAPSE")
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
                        # Truy vấn house_id từ thiết bị phát sự cố để định tuyến WebSocket và bỏ qua nếu đọc DB lỗi.
                        try:
                            from app.models.device import Device

                            dev_obj = (
                                await session.get(Device, incident.device_id) if incident.device_id else None
                            )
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
                            },
                            ensure_ascii=False,
                        )
                        for client_ws in list(alert_clients):
                            # Gửi JSON ALERT_NEW qua WebSocket từng client và loại bỏ kết nối chết khỏi alert_clients khi gửi lỗi.
                            try:
                                await client_ws.send_text(alert_new_payload)
                            except Exception:
                                if client_ws in alert_clients:
                                    alert_clients.remove(client_ws)
                    except Exception as ws_err:
                        logger.warning("[Lifespan] WS broadcast warning: %s", ws_err)

                    # Gửi thông báo khẩn cấp (FCM) tới người nhà khi té ngã hoặc cảnh báo nguy cấp
                    if incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL") or (
                        incident.alert_level in ("HIGH", "CRITICAL")
                    ):
                        # Chờ Edge upload video/ảnh té ngã rồi gửi thông báo đẩy FCM khẩn cấp kèm ảnh tới người nhà.
                        try:
                            from uuid import UUID
                            from sqlalchemy import or_, select
                            from app.models.camera_recording import CameraRecording
                            from app.models.device import Device
                            from app.models.house import House, HouseMember
                            from app.models.user import User
                            from app.services.notification.fcm_service import FCMService
                            from app.services.storage import video_storage

                            # Chờ tối đa 20s để VideoArchive trên Edge upload snapshot + clip 5s lên S3 (đo thực tế ~17s) và cập nhật DB
                            if (
                                incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED")
                                and incident.alert_level == "CRITICAL"
                            ):
                                for _ in range(40):
                                    has_clip = bool(incident.video_clip_url) and not incident.video_clip_url.startswith(
                                        "/recordings/"
                                    )
                                    has_thumb = bool(incident.thumbnail_url) and not incident.thumbnail_url.startswith(
                                        "/recordings/"
                                    )
                                    if has_clip and has_thumb:
                                        break
                                    await asyncio.sleep(0.5)
                                    await session.refresh(incident)

                            fcm_image_url = None
                            if (
                                incident.thumbnail_url
                                and incident.thumbnail_url.startswith("/api/v1/camera/archive/")
                                and incident.thumbnail_url.endswith("/playback")
                            ):
                                # Tạo presigned URL S3 cho ảnh thumbnail sự cố để đính kèm FCM và bỏ qua nếu đường dẫn sai.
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
                                # Chỉ nạp chứng chỉ Firebase và gửi thông báo đẩy té ngã khi có người dùng đủ điều kiện nhận.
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
                                    fcm_title = (
                                        f"🚨 CẢNH BÁO TÉ NGÃ: {payload.get('patient_name')}!"
                                        if payload.get("patient_name")
                                        else "🚨 CẢNH BÁO TÉ NGÃ KHẨN CẤP"
                                    )
                                    fcm_res = fcm.send_alert_split_by_role(
                                        users=house_users,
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
                                    logger.info("[Lifespan] Đã gửi thông báo té ngã FCM: %s", fcm_res)
                        except Exception as fcm_err:
                            logger.warning("[Lifespan] FCM push notification warning: %s", fcm_err)
            except Exception as e:
                logger.error("[Lifespan] Error saving MQTT alert: %s", e)

        asyncio.run_coroutine_threadsafe(_save_alert(), loop)

    return handle_telemetry, handle_alert
