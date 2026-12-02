"""Kết hợp cảnh báo té ngã từ camera với nhịp tim/SpO2 của đồng hồ đang đeo."""
import json
import time
from typing import Optional

# shortcut: ngưỡng cố định theo DecisionMatrix của Edge; nâng cấp sang device_configs nếu cần ngưỡng riêng từng bệnh nhân.
WATCH_FRESH_SEC = 120
HR_HIGH, HR_LOW, SPO2_LOW = 120, 50, 94


def assess_watch(vitals: Optional[dict], now: Optional[float] = None) -> Optional[dict]:
    """Trả None nếu đồng hồ không hoạt động (không có dữ liệu mới, không đeo); ngược lại trả kết luận."""
    if not vitals or vitals.get("is_worn") is False or vitals.get("bracelet_connected") is False:
        return None
    if (now or time.time()) - float(vitals.get("cached_at") or 0) > WATCH_FRESH_SEC:
        return None
    hr, spo2 = vitals.get("heart_rate"), vitals.get("spo2")
    if hr is None and spo2 is None:
        return None
    reasons = []
    if hr is not None and not HR_LOW <= hr <= HR_HIGH:
        reasons.append(f"nhịp tim {hr} bpm")
    if spo2 is not None and spo2 < SPO2_LOW:
        reasons.append(f"SpO2 {spo2}%")
    return {"heart_rate": hr, "spo2": spo2, "abnormal": bool(reasons), "reasons": reasons}


WATCH_FALL_WINDOW_SEC = 15  # đồng hồ báo ngã (gia tốc) gần thời điểm camera xác nhận


def apply_to_alert(payload: dict, watch: Optional[dict], watch_fell: bool = False) -> None:
    """Gộp nguồn xác nhận độc lập (âm thanh từ Edge, đồng hồ báo ngã, sinh hiệu bất thường).

    Có >= 1 nguồn xác nhận -> CRITICAL; đồng hồ đang đeo, bình thường, không nguồn nào khác -> HIGH;
    không có thêm dữ liệu -> giữ nguyên. Không bao giờ chặn cảnh báo té ngã.
    """
    sources = list(payload.get("sources") or [])
    confirmations = ["âm thanh"] if "audio_ai" in sources else []
    suffix = ""
    if watch_fell:
        confirmations.append("đồng hồ phát hiện cú ngã")
        suffix += " | Đồng hồ phát hiện cú ngã (gia tốc rơi tự do + va chạm)"
    if watch and watch["abnormal"]:
        confirmations.append("sinh hiệu bất thường")
        suffix += f" | Đồng hồ xác nhận sinh hiệu bất thường ({', '.join(watch['reasons'])})"
    if watch_fell or (watch and watch["abnormal"]):
        sources.append("smartband")

    if confirmations:
        payload["alert_level"] = "CRITICAL"
        payload["confidence"] = max(float(payload.get("confidence") or 0), 0.95)
    elif watch:
        vitals = ", ".join(x for x in (
            f"HR {watch['heart_rate']} bpm" if watch["heart_rate"] is not None else "",
            f"SpO2 {watch['spo2']}%" if watch["spo2"] is not None else "",
        ) if x)
        payload["alert_level"] = "HIGH"
        suffix += f" | Đồng hồ: sinh hiệu bình thường ({vitals})"
    else:
        return

    payload["sources"] = list(dict.fromkeys(sources))
    payload["message"] = (payload.get("message") or "Phát hiện té ngã") + suffix
    try:
        notes = json.loads(payload["notes"]) if isinstance(payload.get("notes"), str) else dict(payload.get("notes") or {})
    except (ValueError, TypeError):
        notes = {"raw_notes": payload.get("notes")}
    notes["fusion"] = {"confirmations": confirmations, "watch": watch, "watch_fell": watch_fell}
    payload["notes"] = json.dumps(notes, ensure_ascii=False)


async def fuse_fall_with_watch(session, payload: dict) -> None:
    """Tìm đồng hồ cùng nhà với camera, gộp sinh hiệu + cờ ngã của đồng hồ + âm thanh vào cảnh báo té ngã."""
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import select
    from app.models.device import Device
    from app.models.vital_sign import VitalSign
    from app.services.redis import redis_service

    camera = await session.get(Device, payload.get("device_id")) if payload.get("device_id") else None
    chosen = None
    if camera and camera.house_id:
        watches = (await session.execute(select(Device).where(
            Device.house_id == camera.house_id, Device.device_type == "SMARTBAND"))).scalars().all()
        active = []
        for w in watches:
            result = assess_watch(await redis_service.get_latest_vitals(str(w.id)))
            if result:
                active.append((w, result))
        patient = str(payload.get("patient_id") or "")
        match = [(w, r) for w, r in active if patient and str(w.elderly_id or "") == patient]
        # Không biết ai ngã mà nhà có nhiều đồng hồ thì không đoán.
        chosen = match[0] if match else (active[0] if len(active) == 1 else None)

    watch_fell = False
    if chosen:
        # Redis chỉ giữ bản tin mới nhất (bị ghi đè sau ~5s), nên tra lịch sử vital_signs.
        since = datetime.now(timezone.utc) - timedelta(seconds=WATCH_FALL_WINDOW_SEC)
        watch_fell = (await session.execute(select(VitalSign.time).where(
            VitalSign.device_id == chosen[0].id, VitalSign.fall_detected.is_(True), VitalSign.time >= since,
        ).limit(1))).first() is not None
    apply_to_alert(payload, chosen[1] if chosen else None, watch_fell)
