"""
TỔNG QUAN FILE: escalation_service.py (backend/app/services/escalation_service.py)
- Vai trò: Dịch vụ Leo thang Khẩn cấp Tự động (Auto-Escalation SOS v2) khi xảy ra sự cố nguy kịch hoặc té ngã.
- Ai gọi: Bộ xử lý MQTT cảnh báo (`mqtt_handlers.py`) ngay sau khi tạo bản ghi `Incident` mức cao/nguy kịch.
- Quy trình 3 bước theo thiết kế lâm sàng:
  1. Chờ trong cửa sổ quy định (45s mặc định; 15/10/5s cho té ngã có 1/2/3 nguồn đồng thuận hoặc 0s nếu tái phát trong 5 phút).
  2. Chạy `recheck_vitals_recovery`: kiểm tra sinh hiệu 45s gần nhất hoặc dữ liệu đồng hồ đối chiếu.
     - Té ngã `CRITICAL` hoặc mất tín hiệu -> bắt buộc gọi Cloud VoIP (`place_cloud_emergency_call`) + bắn WebSocket.
     - Tự hồi phục ổn định -> chuyển sang `STOOD_DOWN`, hủy gọi và ghi nhận theo dõi 5 phút.
"""

import asyncio
import json
import logging
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID

from sqlalchemy import select

from app.core.database import AsyncSessionLocal

logger = logging.getLogger("escalation_service")

# Cấu hình thời gian chờ leo thang (chuẩn lâm sàng 45s, có thể ghi đè qua env ESCALATION_DELAY_SECONDS)
DEFAULT_ESCALATION_DELAY_SECONDS = int(os.environ.get("ESCALATION_DELAY_SECONDS", "45"))
# Camera chỉ báo CRITICAL sau 15s nằm sàn (đã báo HIGH từ giây 10), nên chờ xác nhận ngắn để giữ thời gian vàng.
# Camera, đồng hồ và âm thanh cùng xác nhận thì độ tin cậy cao hơn nên chờ ngắn hơn: {số nguồn: giây chờ}.
FALL_ESCALATION_DELAYS = {1: 15, 2: 10, 3: 5}


def get_fall_escalation_delay(incident) -> int:
    """Số giây chờ người nhà xác nhận trước khi tự gọi: té ngã 15s / 10s / 5s theo 1 / 2 / 3 nguồn đồng thuận, sinh hiệu 45s."""
    if incident.alert_type not in ("FALL_DETECTED", "AI_FALL_DETECTED"):
        return DEFAULT_ESCALATION_DELAY_SECONDS
    match = re.search(r'"sources_agreed":\s*([123])', incident.notes or "")
    return FALL_ESCALATION_DELAYS[int(match.group(1)) if match else 1]


ESCALATION_TARGET_PHONE = "0898230852"
ESCALATION_TAG = "ESCALATED_AUTO_CALL"

# Lưu các task đếm ngược đang chạy theo incident_id để tránh trùng lặp
_active_timers: dict[str, asyncio.Task] = {}

# Lưu vết các thiết bị vừa tự hồi phục STOOD_DOWN: {device_id_str: timestamp_utc}
_stood_down_devices: dict[str, datetime] = {}


def record_stood_down_device(device_id: str | UUID) -> None:
    """Ghi nhận mốc thời gian thiết bị vừa tự hồi phục an toàn."""
    _stood_down_devices[str(device_id)] = datetime.now(timezone.utc)


def check_recent_stood_down(device_id: str | UUID) -> bool:
    """Kiểm tra xem thiết bị có vừa tự hồi phục trong vòng 5 phút (300 giây) trước đó không."""
    dev_str = str(device_id)
    t = _stood_down_devices.get(dev_str)
    if not t:
        return False
    now = datetime.now(timezone.utc)
    if (now - t).total_seconds() <= 300:
        return True
    _stood_down_devices.pop(dev_str, None)
    return False


async def broadcast_ws_event(payload: dict) -> None:
    """Phát sự kiện WebSocket tới toàn bộ client đang kết nối (/ws/alerts)."""
    # Phát sự kiện WebSocket tới toàn bộ client cảnh báo và chặn ngoại lệ tổng để không làm sập luồng leo thang.
    try:
        from app.api.websockets.vitals_ws import alert_clients
        text = json.dumps(payload, ensure_ascii=False)
        for client_ws in list(alert_clients):
            # Gửi tin nhắn WebSocket cho từng client và gỡ kết nối hỏng khỏi alert_clients nếu gửi thất bại.
            try:
                await client_ws.send_text(text)
            except Exception:
                if client_ws in alert_clients:
                    alert_clients.remove(client_ws)
    except Exception as exc:
        logger.warning("[Escalation] Lỗi broadcast WS: %s", exc)


async def recheck_vitals_recovery(session, incident) -> tuple[bool, str]:
    """
    Kiểm tra lại (Recheck) dữ liệu sinh hiệu 45 giây gần nhất trước khi quyết định có leo thang gọi khẩn cấp hay không.

    - session: Phiên làm việc cơ sở dữ liệu bất đồng bộ.
    - incident: Sự cố cần đánh giá khả năng tự hồi phục.
    Trả về: `(True, lý_do)` nếu bệnh nhân đã hồi phục ổn định (hủy gọi -> `STOOD_DOWN`), hoặc `(False, lý_do)` nếu phải gọi khẩn cấp.
    """
    if incident.alert_type in ("FALL_DETECTED", "AI_FALL_DETECTED"):
        if incident.alert_level == "CRITICAL":
            return False, "Sự cố té ngã CRITICAL: Bắt buộc kích hoạt chuỗi khẩn cấp (Không hủy bằng sinh hiệu)."
        from app.services.vitals.fall_watch_fusion import is_non_elderly_fall
        if is_non_elderly_fall(incident.notes):
            return False, "Người té ngã không đeo đồng hồ theo dõi và chưa có ai xác nhận an toàn."
        return await _recheck_high_fall_with_watch(session, incident)

    from app.models.vital_sign import VitalSign

    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=45)
    stmt = (
        select(VitalSign)
        .where(VitalSign.device_id == incident.device_id, VitalSign.time >= cutoff)
        .order_by(VitalSign.time.desc())
        .limit(10)
    )
    res = await session.execute(stmt)
    vitals = res.scalars().all()

    # 1. Kiểm tra mất tín hiệu
    if not vitals:
        return False, "Mất tín hiệu đo: Không có dữ liệu sinh hiệu trong 45s qua sau cơn nguy cấp."

    valid_samples = [v for v in vitals if (v.heart_rate or 0) > 0]
    if len(valid_samples) < 3:
        return False, "Mất tín hiệu hoặc thiếu mẫu hợp lệ sau cơn nguy cấp (ít hơn 3 mẫu đo)."

    alert_type = incident.alert_type

    # 2. Vị từ hồi phục theo từng loại sự cố
    if alert_type in ("CARDIO_COLLAPSE", "LOW_HEART_RATE"):
        for v in valid_samples[:5]:
            hr = v.heart_rate or 0
            spo2 = v.spo2
            if not (55 <= hr <= 100):
                return False, f"Nhịp tim vẫn nguy hiểm ({hr} bpm, chưa đạt ngưỡng an toàn 55-100 bpm)."
            if spo2 is not None and spo2 < 93:
                return False, f"Oxy máu SpO2 vẫn chưa hồi phục an toàn ({spo2}%, yêu cầu >= 93%)."
        avg_hr = sum(v.heart_rate for v in valid_samples[:5]) // len(valid_samples[:5])
        avg_spo2 = sum(v.spo2 or 98 for v in valid_samples[:5]) // len(valid_samples[:5])
        return True, f"Nhịp tim & SpO2 đã hồi phục an toàn (TB: {avg_hr} bpm, SpO2: {avg_spo2}%)."

    elif alert_type == "HIGH_HEART_RATE":
        for v in valid_samples[:5]:
            hr = v.heart_rate or 0
            if hr > 100:
                return False, f"Nhịp tim vẫn cao ({hr} bpm, vượt ngưỡng hồi phục 100 bpm)."
        avg_hr = sum(v.heart_rate for v in valid_samples[:5]) // len(valid_samples[:5])
        return True, f"Nhịp tim đã hạ về mức an toàn ({avg_hr} bpm <= 100 bpm)."

    elif alert_type == "LOW_SPO2":
        for v in valid_samples[:5]:
            spo2 = v.spo2 or 0
            if spo2 < 93:
                return False, f"SpO2 vẫn thấp ({spo2}%, chưa đạt ngưỡng an toàn 93%)."
        avg_spo2 = sum(v.spo2 or 0 for v in valid_samples[:5]) // len(valid_samples[:5])
        return True, f"SpO2 đã hồi phục ổn định ({avg_spo2}% >= 93%)."

    elif alert_type == "CRITICAL_TRIAD":
        for v in valid_samples[:5]:
            hr = v.heart_rate or 0
            spo2 = v.spo2 or 0
            temp = v.skin_temp_max
            if hr > 100 or (spo2 > 0 and spo2 < 93) or (temp and temp >= 37.5):
                return False, "Thân nhiệt, nhịp tim hoặc oxy máu vẫn chưa trở lại an toàn."
        return True, "Thân nhiệt, nhịp tim và oxy máu đã ổn định."

    return False, f"Sự cố {alert_type}: Duy trì leo thang an toàn."


async def _recheck_high_fall_with_watch(session, incident) -> tuple[bool, str]:
    """Recheck đồng hồ cho té ngã mức HIGH: ổn định thì STOOD_DOWN, bất thường/mất tín hiệu thì nâng CRITICAL và gọi."""
    from app.models.vital_sign import VitalSign
    from app.services.fall_watch_fusion import (
        HR_DELTA_THRESHOLD,
        HR_HIGH,
        HR_LOW,
        SPO2_DROP_THRESHOLD,
        SPO2_LOW,
    )

    fusion = {}
    # Phân tích JSON ghi chú sự cố để lấy ID đồng hồ ghép nối và bỏ qua nếu sai định dạng.
    try:
        notes_obj = json.loads(incident.notes) if isinstance(incident.notes, str) else (incident.notes or {})
        fusion = notes_obj.get("fusion") or {}
    except (ValueError, TypeError):
        pass

    watch_id_str = fusion.get("watch_device_id")
    target_device_id = UUID(watch_id_str) if watch_id_str else incident.device_id
    watch_meta = fusion.get("watch") or {}
    baseline_hr = watch_meta.get("baseline_hr")
    baseline_spo2 = watch_meta.get("baseline_spo2")
    th = watch_meta.get("thresholds") or {}
    hr_low = int(th.get("hr_low", HR_LOW))
    hr_high = int(th.get("hr_high", HR_HIGH))
    spo2_low = int(th.get("spo2_low", SPO2_LOW))

    cutoff = datetime.now(timezone.utc) - timedelta(seconds=60)
    stmt = (
        select(VitalSign)
        .where(VitalSign.device_id == target_device_id, VitalSign.time >= cutoff)
        .order_by(VitalSign.time.desc())
        .limit(10)
    )
    vitals = (await session.execute(stmt)).scalars().all()
    valid_samples = [v for v in vitals if (v.heart_rate or 0) > 0]
    if not valid_samples:
        return False, "Mất tín hiệu đồng hồ sau khi camera phát hiện té ngã."

    for v in valid_samples[:5]:
        hr, spo2 = v.heart_rate, v.spo2
        reason = None
        if hr is not None:
            if not (hr_low <= hr <= hr_high):
                reason = f"nhịp tim {hr} bpm"
            elif baseline_hr is not None and abs(hr - baseline_hr) >= HR_DELTA_THRESHOLD:
                reason = f"nhịp tim biến động {int(round(hr - baseline_hr)):+d} bpm"
        if not reason and spo2 is not None:
            if spo2 < spo2_low:
                reason = f"SpO2 {spo2}%"
            elif baseline_spo2 is not None and (baseline_spo2 - spo2) >= SPO2_DROP_THRESHOLD:
                reason = f"SpO2 tụt {int(round(baseline_spo2 - spo2))}%"
        if reason:
            incident.alert_level = "CRITICAL"
            return False, f"Sinh hiệu đồng hồ chuyển bất thường sau té ngã ({reason})."

    latest = valid_samples[0]
    spo2_txt = f", SpO2: {latest.spo2}%" if latest.spo2 is not None else ""
    return True, f"Sinh hiệu đồng hồ tiếp tục ổn định sau té ngã (HR: {latest.heart_rate} bpm{spo2_txt})."


async def execute_escalation_decision(incident_id: str | UUID, force_escalate: bool = False, custom_reason: Optional[str] = None) -> dict | None:
    """Thực hiện RECHECK và ra quyết định: STOOD_DOWN (hồi phục) hoặc ESCALATED_AUTO_CALL (gọi điện tới 0898230852)."""
    inc_uuid = UUID(str(incident_id))
    async with AsyncSessionLocal() as session:
        from app.models.incident import Incident
        incident = await session.get(Incident, inc_uuid)
        if not incident:
            return None

        if incident.is_acknowledged:
            return {
                "id": str(incident.id),
                "is_acknowledged": True,
                "escalation_status": "RESOLVED",
            }

        # 1. BƯỚC RECHECK LÂM SÀNG
        if force_escalate:
            is_recovered, reason = False, custom_reason or "Tình trạng bất thường vừa tái diễn hoặc cần hỗ trợ khẩn cấp."
        else:
            is_recovered, reason = await recheck_vitals_recovery(session, incident)

        # 2A. NẾU ĐÃ TỰ HỒI PHỤC ỔN ĐỊNH -> CHUYỂN SANG STOOD_DOWN (HỦY GỌI)
        if is_recovered:
            existing_notes = (incident.notes or "").strip()
            tag_line = f"STOOD_DOWN|{reason}"
            incident.notes = f"{existing_notes}\n{tag_line}".strip() if existing_notes else tag_line
            await session.commit()
            await session.refresh(incident)

            record_stood_down_device(incident.device_id)

            ws_payload = {
                "type": "INCIDENT_STOOD_DOWN",
                "incident_id": str(incident.id),
                "data": {
                    "id": str(incident.id),
                    "device_id": str(incident.device_id),
                    "alert_type": incident.alert_type,
                    "escalation_status": "STOOD_DOWN",
                    "reason": reason,
                    "message": f"Chỉ số của cụ đã tự hồi phục an toàn ({reason}). Đã hủy tự động gọi tới {ESCALATION_TARGET_PHONE}.",
                    "target_phone": ESCALATION_TARGET_PHONE,
                    "stood_down_at": datetime.now(timezone.utc).isoformat(),
                },
            }
            await broadcast_ws_event(ws_payload)
            logger.info("[Escalation] Sự cố %s tự hồi phục -> STOOD_DOWN: %s", incident.id, reason)
            return ws_payload["data"]

        # 2B. NẾU VẪN NGUY HIỂM / MẤT TÍN HIỆU / TÉ NGÃ -> TỰ ĐỘNG GỌI 0898230852
        existing_notes = (incident.notes or "").strip()
        # Ghi thẻ ESCALATED_AUTO_CALL vào notes sự cố một lần duy nhất nhằm tránh lưu trùng lặp khi leo thang.
        if ESCALATION_TAG not in existing_notes:
            tag_line = f"{ESCALATION_TAG}|{reason} - Tự động gọi tới số {ESCALATION_TARGET_PHONE}"
            incident.notes = f"{existing_notes}\n{tag_line}".strip() if existing_notes else tag_line
            await session.commit()
            await session.refresh(incident)

        # Xóa cache danh sách sự cố trên Redis sau khi cập nhật notes và bỏ qua âm thầm nếu Redis lỗi.
        try:
            from app.services.redis import redis_service
            await redis_service.invalidate_incidents_cache()
        except Exception:
            pass

        # Tên người gặp sự cố: thiết bị chưa gán hồ sơ (vd camera) thì gọi chung, không đọc tên giả.
        patient_name = "Người cao tuổi trong nhà"
        try:
            from app.models.device import Device
            from app.models.elderly_profile import ElderlyProfile
            from app.services.vitals.alert_texts import fall_person, wearer_label
            full_name = (await session.execute(
                select(ElderlyProfile.full_name)
                .join(Device, Device.elderly_id == ElderlyProfile.id)
                .where(Device.id == incident.device_id)
            )).scalar_one_or_none()
            role, person = fall_person(incident.notes)
            if role == "guest":
                patient_name = "Một vị khách trong nhà"
            elif role == "relative":
                patient_name = f"Người thân {person}" if person else "Một người thân trong nhà"
            elif role == "elderly" and person:
                patient_name = wearer_label(person)
            elif isinstance(full_name, str) and full_name.strip():
                patient_name = wearer_label(full_name)
        except Exception as e_name:
            logger.warning("[Escalation] Không đọc được tên người gặp sự cố: %s", e_name)

        # Kích hoạt cuộc gọi qua Tổng đài VoIP Cloud Gateway
        try:
            from app.services.voip_service import place_cloud_emergency_call
            await place_cloud_emergency_call(
                target_phone=ESCALATION_TARGET_PHONE,
                patient_name=patient_name,
                reason=reason,
                incident_id=str(incident.id),
            )
        except Exception as e_voip:
            logger.warning("[Escalation] Không thể kết nối VoIP Cloud: %s", e_voip)

        # Bắn thông báo đẩy FCM / Web Push khẩn cấp tới điện thoại Người nhà & Web Bác sĩ (chạy nền)
        try:
            from app.models.device import Device
            from app.models.house import House, HouseMember
            from app.models.user import User
            from app.services.notification.fcm_service import FCMService
            from app.services.vitals.alert_texts import alert_label, alert_recipients

            house_users = []
            if incident.device_id:
                dev = await session.get(Device, incident.device_id)
                if dev and dev.house_id:
                    # 1. Tìm tất cả thành viên & bác sĩ trong căn nhà qua HouseMember
                    stmt_members = select(HouseMember.user_id).where(
                        HouseMember.house_id == dev.house_id,
                        HouseMember.status == "ACTIVE",
                    )
                    mem_res = await session.execute(stmt_members)
                    user_ids = set(mem_res.scalars().all())

                    # 2. Bổ sung chủ nhà nếu có
                    house = await session.get(House, dev.house_id)
                    if house and house.owner_id:
                        user_ids.add(house.owner_id)

                    if user_ids:
                        stmt_users = select(User).where(User.id.in_(user_ids), User.is_active.is_(True))
                        u_res = await session.execute(stmt_users)
                        house_users = alert_recipients(u_res.scalars().all(), incident.alert_type, incident.notes)

            # Chỉ khởi tạo FCMService và gửi cảnh báo đỏ leo thang khi có người dùng đủ điều kiện nhận.
            if any(
                u.fcm_token
                and getattr(u, "notifications_enabled", True)
                and getattr(u, "critical_alert_enabled", True)
                for u in house_users
            ):
                fcm = FCMService()
                fcm_res = fcm.send_alert_split_by_role(
                    users=house_users,
                    title="🚨 Khẩn cấp: Chưa có ai xác nhận sự cố",
                    body=f"{patient_name}: {alert_label(incident.alert_type, incident.alert_level).lower()}, chưa có người thân xác nhận. Hệ thống đang gọi số {ESCALATION_TARGET_PHONE}; hãy đến kiểm tra ngay.",
                    data={
                        "type": "INCIDENT_ESCALATED",
                        "incident_id": str(incident.id),
                        "device_id": str(incident.device_id) if incident.device_id else "",
                        "alert_type": incident.alert_type,
                        "alert_level": incident.alert_level,
                        "target_phone": ESCALATION_TARGET_PHONE,
                        "url": "/notifications",
                    },
                    priority="high",
                )
                logger.info("[Escalation] Đã bắn FCM push notification leo thang: %s", fcm_res)
        except Exception as e_fcm:
            logger.warning("[Escalation] Lỗi khi gửi FCM Push leo thang khẩn cấp: %s", e_fcm)

        ws_payload = {
            "type": "INCIDENT_ESCALATED",
            "incident_id": str(incident.id),
            "data": {
                "id": str(incident.id),
                "device_id": str(incident.device_id),
                "alert_type": incident.alert_type,
                "alert_level": incident.alert_level,
                "escalation_status": ESCALATION_TAG,
                "target_phone": ESCALATION_TARGET_PHONE,
                "escalated_at": datetime.now(timezone.utc).isoformat(),
                "reason": reason,
                "message": f"Đã tự động kích hoạt gọi tới người nhà ({ESCALATION_TARGET_PHONE}) sau khi hết thời gian chờ (Lý do: {reason})",
            },
        }
        await broadcast_ws_event(ws_payload)
        logger.warning("[Escalation] Đã leo thang khẩn cấp sự cố %s -> %s (Gọi: %s, Lý do: %s)", incident.id, ESCALATION_TAG, ESCALATION_TARGET_PHONE, reason)
        return ws_payload["data"]


async def _escalation_countdown_worker(incident_id: str, delay_seconds: int) -> None:
    """Chờ hết delay_seconds, sau đó thực hiện RECHECK lâm sàng và ra quyết định gọi điện."""
    # Chờ hết thời gian đếm ngược rồi thực thi leo thang, xử lý hủy task và dọn timer đang chạy.
    try:
        if delay_seconds > 0:
            await asyncio.sleep(delay_seconds)
        await execute_escalation_decision(incident_id)
    except asyncio.CancelledError:
        logger.info("[Escalation] Đã hủy bộ đếm ngược cho sự cố %s", incident_id)
    except Exception as exc:
        logger.error("[Escalation] Lỗi trong worker đếm ngược %s: %s", incident_id, exc)
    finally:
        _active_timers.pop(incident_id, None)


def schedule_auto_escalation(incident_id: str | UUID, delay_seconds: int = DEFAULT_ESCALATION_DELAY_SECONDS) -> None:
    """Lên lịch bộ đếm ngược leo thang tự động cho sự cố té ngã / nguy kịch."""
    inc_str = str(incident_id)
    existing = _active_timers.get(inc_str)
    if existing and not existing.done():
        return
    # Tạo task asyncio đếm ngược leo thang sự cố và bắt RuntimeError nếu hàm chạy ngoài event loop đang hoạt động.
    try:
        loop = asyncio.get_running_loop()
        task = loop.create_task(_escalation_countdown_worker(inc_str, delay_seconds))
        _active_timers[inc_str] = task
        logger.info("[Escalation] Đã bật bộ đếm ngược %ds cho sự cố %s (Đích gọi: %s)", delay_seconds, inc_str, ESCALATION_TARGET_PHONE)
    except RuntimeError:
        logger.debug("[Escalation] Không có event loop để tạo task đếm ngược cho %s", inc_str)


def cancel_auto_escalation(incident_id: str | UUID) -> None:
    """Hủy bộ đếm ngược khi người nhà hoặc bác sĩ đã xác nhận xử lý."""
    inc_str = str(incident_id)
    task = _active_timers.pop(inc_str, None)
    if task and not task.done():
        task.cancel()
