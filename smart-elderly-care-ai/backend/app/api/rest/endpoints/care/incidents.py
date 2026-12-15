"""
TỔNG QUAN FILE: incidents.py (backend/app/api/rest/endpoints/care/incidents.py)
- Vai trò: API quản lý Sự cố & Cảnh báo (`Incident`): liệt kê cảnh báo theo phân tuyến vai trò (Smart Alert Routing),
  xác nhận từng sự cố hoặc đánh dấu đã đọc tất cả, kèm link ảnh/video bằng chứng trên S3.
- Ai gọi: Màn hình Cảnh báo trên Mobile App (`apps/mobile`) và Trang Thông báo trên Doctor Web (`apps/doctor-web`).
- Tối ưu & bảo mật: Cache Redis (`TTL=180s`), Batch presigned S3 URLs cho `thumbnail_url` (tránh N+1 query),
  và bảo vệ các cảnh báo mức `HIGH`/`CRITICAL` không bị tắt nhầm khi bác sĩ bấm "Đọc tất cả".
"""

import logging
from typing import List
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from app.api.deps import get_current_user, get_current_user_optional
from app.core.database import get_db
from app.crud.crud_incident import crud_incident
from app.models.user import User
from app.services.emergency_policy import ensure_can_trigger_emergency
from app.schemas.incident import IncidentAck, IncidentOut

logger = logging.getLogger("incidents")

router = APIRouter()

# Cảnh báo khẩn cấp: chỉ được tắt bằng thao tác "Đã xử lý" rõ ràng, không bằng "đánh dấu tất cả đã đọc"
URGENT_ALERT_LEVELS = ("HIGH", "CRITICAL")


@router.get("", response_model=List[IncidentOut])
@router.get("/", response_model=List[IncidentOut], include_in_schema=False)
async def list_incidents(
    device_id: str | None = Query(default=None),
    alert_level: str | None = Query(default=None),
    target_role: str | None = Query(default=None, description="Lọc đối tượng nhận: doctor | doctor_analytics | family | caregiver"),
    alert_type: str | None = Query(default=None, description="Lọc theo loại cảnh báo, nhiều loại cách nhau bởi dấu phẩy"),
    include_suppressed: bool = Query(default=False, description="Chỉ dành cho Admin tra cứu bản ghi SUPPRESSED"),
    limit: int = Query(default=20, le=500),
    offset: int = Query(default=0),
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_current_user_optional),
):
    """
    Lấy danh sách sự cố & cảnh báo theo vai trò nhận (Smart Alert Routing), có dùng Redis Cache và ký URL ảnh hàng loạt.

    - device_id, alert_level, target_role, alert_type: Các bộ lọc theo thiết bị, mức độ, vai trò và danh sách loại cảnh báo.
    - limit, offset: Giới hạn phân trang (tối đa 500 bản ghi).
    Trả về: Danh sách `IncidentOut` kèm `thumbnail_url` đã ký presigned S3 (hạn 15 phút) nếu có.
    """
    curr_uid = current_user.id if current_user else None
    effective_target_role = target_role or ("doctor" if (current_user and current_user.role == "doctor") else None)
    alert_types = sorted({t.strip() for t in (alert_type or "").split(",") if t.strip()}) or None
    types_key = ",".join(alert_types) if alert_types else "all"
    effective_include_suppressed = bool(include_suppressed and current_user and current_user.role == "admin")
    cache_key = f"cache:incidents:u_{str(curr_uid)}:r_{effective_target_role or 'all'}:d_{device_id or 'all'}:l_{alert_level or 'all'}:t_{types_key}:sup_{int(effective_include_suppressed)}:lim_{limit}:off_{offset}"

    # 1. Thử lấy từ Redis Cache (< 1ms)
    from app.services.redis import redis_service
    # Đọc danh sách sự cố từ Redis cache để trả kết quả nhanh và fallback sang truy vấn DB nếu Redis lỗi
    try:
        cached = await redis_service.get_cached_incidents(cache_key)
        if cached is not None:
            return [IncidentOut(**item) for item in cached]
    except Exception as e:
        logger.debug("[Redis] Cache miss hoặc lỗi: %s", e)

    resolved_dev_uuid = None
    if device_id:
        from app.crud.crud_vital import crud_vital
        resolved_dev_uuid = await crud_vital.resolve_device_uuid(db, device_id)

    incidents = await crud_incident.list(
        db=db,
        device_id=resolved_dev_uuid,
        alert_level=alert_level,
        limit=limit,
        offset=offset,
        current_user_id=curr_uid,
        target_role=effective_target_role,
        alert_types=alert_types,
        include_suppressed=effective_include_suppressed,
    )

    serialized = [IncidentOut.model_validate(inc).model_dump(mode="json") for inc in incidents]

    # Batch-resolve thumbnail_url (/api/v1/camera/archive/{id}/playback) sang presigned S3 URL
    # trong 1 query duy nhất để mobile hiển thị ảnh ngay trên danh sách, tránh N+1 request /playback.
    rec_map: dict[UUID, list[dict]] = {}
    for item in serialized:
        thumb = item.get("thumbnail_url") or ""
        if thumb.startswith("/api/v1/camera/archive/") and thumb.endswith("/playback"):
            # Tách và ép kiểu UUID bản ghi camera từ đường dẫn thumbnail để gom nhóm ký URL, bỏ qua chuỗi sai định dạng
            try:
                rec_id = UUID(thumb.split("/")[5])
                rec_map.setdefault(rec_id, []).append(item)
            except (ValueError, IndexError):
                pass
    if rec_map:
        # Truy vấn hàng loạt object_key từ CameraRecording để tạo presigned S3 URL cho thumbnail, tránh N+1 và bỏ qua nếu lỗi
        try:
            from sqlalchemy import select
            from app.models.camera_recording import CameraRecording
            from app.services.storage import video_storage
            rows = (
                await db.execute(
                    select(CameraRecording.id, CameraRecording.object_key).where(
                        CameraRecording.id.in_(list(rec_map.keys()))
                    )
                )
            ).all()
            s3 = video_storage.client()
            bkt = video_storage.bucket()
            for rec_id, obj_key in rows:
                signed_url = s3.generate_presigned_url(
                    "get_object",
                    Params={"Bucket": bkt, "Key": obj_key},
                    ExpiresIn=900,
                )
                for item in rec_map.get(rec_id, []):
                    item["thumbnail_url"] = signed_url
        except Exception as sign_err:
            logger.debug("[Incidents] Batch thumbnail signing skipped: %s", sign_err)

    # 2. Lưu vào Redis Cache (TTL = 180s)
    try:
        await redis_service.set_cached_incidents(cache_key, serialized, ttl=180)
    except Exception as cache_err:
        logger.debug("[Redis] Không thể lưu cache incidents: %s", cache_err)

    return [IncidentOut(**item) for item in serialized]


@router.post("/acknowledge-all")
@router.patch("/acknowledge-all")
async def acknowledge_all_incidents(
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Xác nhận đã đọc toàn bộ thông báo thuộc phạm vi của người dùng hiện tại (bắt buộc đăng nhập).

    - Lưu ý nghiệp vụ: Khi `current_user` là bác sĩ, thao tác này bỏ qua các cảnh báo khẩn cấp (`HIGH`/`CRITICAL`)
      để tránh tắt nhầm cảnh báo nguy hiểm mà người nhà chưa xử lý, đồng thời gửi đồng bộ xác nhận lịch khám nếu có.
    Trả về: `{"status": "success", "acknowledged_count": int}`.
    """
    from app.services.notification.appointment_notify import (
        extract_appointment_id,
        notify_doctor_appointment_confirmed,
    )

    curr_uid = current_user.id
    is_doctor = current_user.role == "doctor"

    apt_ids_to_confirm: list[str] = []
    scoped_incidents = await crud_incident.list(db, limit=100, current_user_id=curr_uid)

    for inc in scoped_incidents:
        if (
            not inc.is_acknowledged
            and inc.alert_type in ("APPOINTMENT_SCHEDULED", "APPOINTMENT_RESCHEDULED")
            and inc.notes
            and "APPOINTMENT_REQUESTED" not in inc.notes
        ):
            apt_id = extract_appointment_id(inc.notes)
            if apt_id and apt_id not in apt_ids_to_confirm:
                apt_ids_to_confirm.append(apt_id)

    count = await crud_incident.acknowledge_all(
        db,
        current_user_id=curr_uid,
        exclude_levels=URGENT_ALERT_LEVELS if is_doctor else None,
    )
    await db.commit()

    for apt_id in apt_ids_to_confirm:
        # Đồng bộ trạng thái xác nhận lịch khám tới bác sĩ khi xác nhận tất cả sự cố, ghi log nếu lỗi
        try:
            await notify_doctor_appointment_confirmed(
                db=db,
                appointment_id=apt_id,
                ack_user=current_user,
            )
        except Exception as notify_err:
            logger.warning("[acknowledge_all_incidents] Lỗi đồng bộ xác nhận lịch %s: %s", apt_id, notify_err)

    import json
    # Báo cho các client khác (web <-> app) tải lại danh sách ngay; cũng xóa cache trong task này
    background_tasks.add_task(
        _bg_post_acknowledge,
        json.dumps({"type": "INCIDENTS_ACKNOWLEDGED", "data": {"user_id": str(curr_uid), "count": count}}),
    )
    return {"status": "success", "acknowledged_count": count}


@router.get("/{incident_id}", response_model=IncidentOut)
async def get_incident(
    incident_id: UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy chi tiết một sự kiện cụ thể kèm URL clip video 5 giây."""
    incident = await crud_incident.get(db, incident_id)
    # Kiểm tra sự cố có tồn tại không trước khi phân quyền, trả về HTTP 404 nếu không tìm thấy bản ghi
    if not incident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Incident not found",
        )
    if (getattr(current_user, "role", "") or "").lower() not in ("admin", "doctor"):
        from app.crud.crud_house import crud_house
        from app.models.device import Device
        from app.models.house import House

        dev = await db.get(Device, incident.device_id) if getattr(incident, "device_id", None) else None
        house = await db.get(House, dev.house_id) if (dev and getattr(dev, "house_id", None)) else None
        # Chặn truy cập bằng HTTP 403 nếu không tìm thấy căn nhà gắn với thiết bị phát sinh sự cố
        if not house:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Không có quyền truy cập sự kiện này.")
        # Kiểm tra quyền thành viên ACTIVE nếu người dùng không phải chủ nhà, trả lỗi HTTP 403 nếu không hợp lệ
        if house.owner_id != current_user.id:
            member = await crud_house.get_member_by_user(db, house.id, current_user.id)
            # Kiểm tra thành viên có tồn tại và ở trạng thái ACTIVE không, chặn truy cập sự cố bằng lỗi HTTP 403
            if not member or getattr(member, "status", "ACTIVE") != "ACTIVE":
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Không có quyền truy cập sự kiện này.")
    return incident


async def _broadcast_alert_payload(ws_payload: str):
    """Phát WebSocket payload tới tất cả alert_clients."""
    # Phát payload cảnh báo WebSocket tới toàn bộ alert_clients và tự động gỡ socket lỗi để tránh làm sập luồng phát
    try:
        from app.api.websockets.vitals_ws import alert_clients
        for client_ws in list(alert_clients):
            # Gửi chuỗi JSON cảnh báo qua từng kết nối WebSocket và gỡ bỏ socket hỏng khỏi danh sách alert_clients
            try:
                await client_ws.send_text(ws_payload)
            except Exception:
                if client_ws in alert_clients:
                    alert_clients.remove(client_ws)
    except Exception as ws_err:
        logger.warning("[incidents] WS broadcast error: %s", ws_err)


async def _bg_post_acknowledge(ws_payload: str):
    """Background task: Xóa cache Redis TRƯỚC khi phát WS để client re-fetch không dính cache cũ."""
    # Xóa cache sự cố trên Redis sau khi xác nhận hoặc mở lại, bỏ qua nếu Redis lỗi để vẫn phát WebSocket
    try:
        from app.services.redis import redis_service
        await redis_service.invalidate_incidents_cache()
    except Exception:
        pass
    await _broadcast_alert_payload(ws_payload)


_bg_post_reopen = _bg_post_acknowledge


@router.patch("/{incident_id}/acknowledge", response_model=IncidentOut)
@router.post("/{incident_id}/acknowledge", response_model=IncidentOut)
async def acknowledge_incident(
    incident_id: UUID,
    background_tasks: BackgroundTasks,
    ack: IncidentAck | None = Body(default=None),
    note: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Xác nhận đã xử lý sự kiện (caregiver/bác sĩ mark as handled) - phản hồi <200ms."""
    resolved_note = ack.notes if (ack and ack.notes) else note
    ack_by = current_user.id if current_user else None
    incident = await crud_incident.acknowledge(
        db, incident_id, notes=resolved_note, acknowledged_by=ack_by
    )
    # Kiểm tra sự cố tồn tại trước khi xác nhận và đồng bộ lịch khám bác sĩ, trả HTTP 404 nếu thiếu
    if not incident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Incident not found",
        )

    # Nếu xác nhận thông báo uống thuốc đúng giờ / nhắc lại (không phải nhắc trước 15 phút) -> đánh dấu đã uống cữ thuốc
    if incident.alert_type == "MEDICATION_REMINDER":
        try:
            from app.services.scheduler.voice_reminder_scheduler import mark_medication_slot_taken_from_incident
            await mark_medication_slot_taken_from_incident(db, incident)
        except Exception as med_err:
            logger.warning("[acknowledge_incident] Lỗi đồng bộ trạng thái đã uống thuốc: %s", med_err)

    # Nếu người nhà xác nhận thông báo đặt lịch khám của Bác sĩ -> đồng bộ xác nhận & báo Bác sĩ
    is_doctor_actor = bool(current_user and current_user.role == "doctor")
    if (
        not is_doctor_actor
        and incident.alert_type in ("APPOINTMENT_SCHEDULED", "APPOINTMENT_RESCHEDULED")
        and incident.notes
        and "APPOINTMENT_REQUESTED" not in incident.notes
    ):
        from app.services.notification.appointment_notify import (
            extract_appointment_id,
            notify_doctor_appointment_confirmed,
        )
        apt_id = extract_appointment_id(incident.notes)
        if apt_id:
            # Gửi thông báo xác nhận lịch khám tới bác sĩ khi người nhà xác nhận sự cố và ghi log nếu thất bại
            try:
                await notify_doctor_appointment_confirmed(
                    db=db,
                    appointment_id=apt_id,
                    ack_user=current_user,
                )
                incident = await crud_incident.get(db, incident_id) or incident
            except Exception as notify_err:
                logger.warning("[acknowledge_incident] Lỗi kích hoạt notify_doctor_appointment_confirmed: %s", notify_err)

    # Hủy bộ đếm ngược tự động gọi cấp cứu nếu đang chạy
    try:
        from app.services.escalation_service import cancel_auto_escalation
        cancel_auto_escalation(incident.id)
    except Exception:
        pass

    # Lấy tên hiển thị của người xử lý
    handler_name = incident.acknowledged_by_name
    if not handler_name and current_user:
        handler_name = current_user.full_name or current_user.phone
    if not handler_name:
        handler_name = "Bác sĩ phụ trách"

    import json
    ack_ws_payload = json.dumps({
        "type": "INCIDENT_RESOLVED",
        "incident_id": str(incident.id),
        "data": {
            "id": str(incident.id),
            "is_acknowledged": True,
            "acknowledged_by": str(incident.acknowledged_by) if incident.acknowledged_by else str(ack_by or ""),
            "acknowledged_by_name": handler_name,
            "acknowledged_at": incident.acknowledged_at.isoformat() if incident.acknowledged_at else None,
            "note": resolved_note or "Đã xác nhận xử lý",
        }
    }, ensure_ascii=False)
    background_tasks.add_task(_bg_post_acknowledge, ack_ws_payload)

    return incident


@router.patch("/{incident_id}/reopen", response_model=IncidentOut)
@router.post("/{incident_id}/reopen", response_model=IncidentOut)
async def reopen_incident(
    incident_id: UUID,
    background_tasks: BackgroundTasks,
    note: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Mở lại cảnh báo sự cố nếu người cao tuổi chưa an toàn - phản hồi <200ms."""
    incident = await crud_incident.reopen(
        db, incident_id, notes=note or "Chưa an toàn - Người nhà đã mở lại cảnh báo khẩn cấp"
    )
    # Kiểm tra sự cố tồn tại trước khi mở lại cảnh báo WebSocket, trả về lỗi HTTP 404 nếu không tìm thấy
    if not incident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Incident not found",
        )

    import json
    reopen_ws_payload = json.dumps({
        "type": "ALERT_NEW",
        "alert_type": incident.alert_type,
        "data": {
            "id": str(incident.id),
            "device_id": str(incident.device_id),
            "type": incident.alert_type,
            "alert_type": incident.alert_type,
            "alert_level": incident.alert_level,
            "message": incident.message,
            "is_acknowledged": False,
        }
    }, ensure_ascii=False)
    background_tasks.add_task(_bg_post_reopen, reopen_ws_payload)

    return incident


@router.post("/{incident_id}/escalate")
async def escalate_incident(
    incident_id: UUID,
    ack: IncidentAck | None = Body(default=None),
    note: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
):
    """
    Leo thang khẩn cấp tự động (ESCALATED_AUTO_CALL):
    - Đánh dấu sự cố đã kích hoạt gọi cấp cứu tự động sau 45s không phản hồi hoặc gọi ngay.
    - Broadcast sự kiện INCIDENT_ESCALATED qua WebSocket tới Bác sĩ & Gia đình.
    """
    from app.services.escalation_service import cancel_auto_escalation, mark_incident_escalated

    # Bác sĩ quản lý nhiều bệnh nhân -> không được leo thang gọi cấp cứu thay gia đình
    ensure_can_trigger_emergency(current_user)
    cancel_auto_escalation(incident_id)
    reason = ack.notes if (ack and ack.notes) else note
    result = await mark_incident_escalated(incident_id, reason=reason)
    # Kiểm tra kết quả xóa hoặc cập nhật sự cố có hợp lệ không, trả lỗi HTTP 404 nếu không tìm thấy
    if not result:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Incident not found",
        )
    return {"status": "ok", "data": result}

