"""Kết hợp cảnh báo té ngã từ camera với nhịp tim/SpO2 của đồng hồ đang đeo."""
import json
import time
from typing import Optional

# shortcut: ngưỡng cố định theo DecisionMatrix của Edge; nâng cấp sang device_configs nếu cần ngưỡng riêng từng bệnh nhân.
WATCH_FRESH_SEC = 120
HR_HIGH, HR_LOW, SPO2_LOW = 120, 50, 94
HR_DELTA_THRESHOLD = 20
SPO2_DROP_THRESHOLD = 3
BASELINE_WINDOW_SEC = 300
HIGH_FALL_DELAY_SEC = 90
HIGH_IMPACT_FALL_DELAY_SEC = 60


def assess_watch(
    vitals: Optional[dict],
    now: Optional[float] = None,
    baseline_hr: Optional[float] = None,
    baseline_spo2: Optional[float] = None,
) -> Optional[dict]:
    """Trả None nếu đồng hồ không hoạt động (không có dữ liệu mới, không đeo); ngược lại trả kết luận."""
    if not vitals or vitals.get("is_worn") is False or vitals.get("bracelet_connected") is False:
        return None
    if (now or time.time()) - float(vitals.get("cached_at") or 0) > WATCH_FRESH_SEC:
        return None
    hr, spo2 = vitals.get("heart_rate"), vitals.get("spo2")
    if hr is None and spo2 is None:
        return None

    reasons = []
    if hr is not None:
        if not HR_LOW <= hr <= HR_HIGH:
            reasons.append(f"nhịp tim {hr} bpm")
        elif baseline_hr is not None and abs(hr - baseline_hr) >= HR_DELTA_THRESHOLD:
            delta = int(round(hr - baseline_hr))
            reasons.append(f"nhịp tim biến động {delta:+d} bpm (nền {int(round(baseline_hr))} bpm)")

    if spo2 is not None:
        if spo2 < SPO2_LOW:
            reasons.append(f"SpO2 {spo2}%")
        elif baseline_spo2 is not None and (baseline_spo2 - spo2) >= SPO2_DROP_THRESHOLD:
            drop = int(round(baseline_spo2 - spo2))
            reasons.append(f"SpO2 tụt {drop}% (nền {int(round(baseline_spo2))}%)")

    return {
        "heart_rate": hr,
        "spo2": spo2,
        "baseline_hr": round(baseline_hr, 1) if baseline_hr is not None else None,
        "baseline_spo2": round(baseline_spo2, 1) if baseline_spo2 is not None else None,
        "abnormal": bool(reasons),
        "reasons": reasons,
    }


def apply_to_alert(
    payload: dict,
    watch: Optional[dict],
    watch_device_id: Optional[str] = None,
) -> None:
    """Gộp nguồn xác nhận độc lập (âm thanh kêu cứu/va đập từ Edge, sinh hiệu HR/SpO2 từ đồng hồ).

    - CRITICAL (45s): HR/SpO2 bất thường, hoặc không có dữ liệu đồng hồ, hoặc đồng hồ bình thường + tiếng kêu cứu (DISTRESS).
    - HIGH (60s nếu có IMPACT / 90s nếu không): đồng hồ bình thường + không có tiếng kêu cứu.
    """
    # Phân tích chuỗi JSON trường notes của cảnh báo ngã, fallback về dict raw_notes nếu dữ liệu sai định dạng JSON.
    try:
        notes = json.loads(payload["notes"]) if isinstance(payload.get("notes"), str) else dict(payload.get("notes") or {})
    except (ValueError, TypeError):
        notes = {"raw_notes": payload.get("notes")}

    sources = list(payload.get("sources") or [])
    has_audio = "audio_ai" in sources
    audio_cat = str((notes.get("audio") or {}).get("category") or "").upper()
    has_distress_audio = has_audio and audio_cat != "IMPACT"
    has_impact_audio = has_audio and audio_cat == "IMPACT"

    confirmations = ["âm thanh kêu cứu"] if has_distress_audio else []
    suffix = ""
    if watch and watch["abnormal"]:
        confirmations.append("sinh hiệu bất thường")
        suffix += f" | Đồng hồ xác nhận sinh hiệu bất thường ({', '.join(watch['reasons'])})"
        sources.append("smartband")

    recheck_delay_sec = None
    if confirmations:
        payload["alert_level"] = "CRITICAL"
        payload["confidence"] = max(float(payload.get("confidence") or 0), 0.95)
        if watch and not watch["abnormal"]:
            vitals = ", ".join(x for x in (
                f"HR {watch['heart_rate']} bpm" if watch["heart_rate"] is not None else "",
                f"SpO2 {watch['spo2']}%" if watch["spo2"] is not None else "",
            ) if x)
            suffix += f" | Đồng hồ: sinh hiệu bình thường ({vitals})"
        elif watch is None:
            suffix += " | Chưa có dữ liệu đồng hồ đối chiếu"
    elif watch is None:
        payload["alert_level"] = "CRITICAL"
        suffix += " | Chưa có dữ liệu đồng hồ đối chiếu"
        if has_impact_audio:
            suffix += " | Có tiếng động va đập kèm theo"
    else:
        vitals = ", ".join(x for x in (
            f"HR {watch['heart_rate']} bpm" if watch["heart_rate"] is not None else "",
            f"SpO2 {watch['spo2']}%" if watch["spo2"] is not None else "",
        ) if x)
        payload["alert_level"] = "HIGH"
        suffix += f" | Đồng hồ: sinh hiệu bình thường ({vitals})"
        if has_impact_audio:
            suffix += " | Có tiếng động va đập kèm theo"
            recheck_delay_sec = HIGH_IMPACT_FALL_DELAY_SEC
        else:
            recheck_delay_sec = HIGH_FALL_DELAY_SEC

    payload["sources"] = list(dict.fromkeys(sources))
    payload["message"] = (payload.get("message") or "Phát hiện té ngã") + suffix
    notes["fusion"] = {
        "confirmations": confirmations,
        "watch": watch,
        "watch_device_id": watch_device_id,
        "impact_audio": has_impact_audio,
        **({"recheck_delay_sec": recheck_delay_sec} if recheck_delay_sec is not None else {}),
    }
    payload["notes"] = json.dumps(notes, ensure_ascii=False)


async def _fetch_baseline(session, watch_id) -> tuple[Optional[float], Optional[float]]:
    """Lấy HR và SpO2 trung bình 5 phút trước khi ngã (bỏ qua 15s gần nhất để tránh lẫn mẫu sau ngã)."""
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import select
    from app.models.vital_sign import VitalSign

    now_dt = datetime.now(timezone.utc)
    since = now_dt - timedelta(seconds=BASELINE_WINDOW_SEC)
    until = now_dt - timedelta(seconds=15)
    rows = (await session.execute(
        select(VitalSign.heart_rate, VitalSign.spo2)
        .where(
            VitalSign.device_id == watch_id,
            VitalSign.time >= since,
            VitalSign.time <= until,
        )
        .order_by(VitalSign.time.desc())
        .limit(30)
    )).all()
    hrs = [r[0] for r in rows if r[0] is not None and r[0] > 0]
    spo2s = [r[1] for r in rows if r[1] is not None and r[1] > 0]
    avg_hr = (sum(hrs) / len(hrs)) if hrs else None
    avg_spo2 = (sum(spo2s) / len(spo2s)) if spo2s else None
    return avg_hr, avg_spo2


async def fuse_fall_with_watch(session, payload: dict) -> None:
    """Tìm đồng hồ cùng nhà với camera, gộp sinh hiệu HR/SpO2 (+ biến động nền) + âm thanh vào cảnh báo té ngã."""
    from sqlalchemy import select
    from app.models.device import Device
    from app.services.redis import redis_service

    camera = await session.get(Device, payload.get("device_id")) if payload.get("device_id") else None
    chosen = None
    if camera and camera.house_id:
        watches = (await session.execute(select(Device).where(
            Device.house_id == camera.house_id, Device.device_type == "SMARTBAND"))).scalars().all()
        active = []
        for w in watches:
            cached = await redis_service.get_latest_vitals(str(w.id))
            result = assess_watch(cached)
            if result:
                active.append((w, cached))
        patient = str(payload.get("patient_id") or "")
        match = [(w, c) for w, c in active if patient and str(w.elderly_id or "") == patient]
        # Không biết ai ngã mà nhà có nhiều đồng hồ thì không đoán.
        chosen = match[0] if match else (active[0] if len(active) == 1 else None)

    watch_result = None
    watch_device_id = None
    if chosen:
        watch_device_id = str(chosen[0].id)
        baseline_hr, baseline_spo2 = await _fetch_baseline(session, chosen[0].id)
        watch_result = assess_watch(chosen[1], baseline_hr=baseline_hr, baseline_spo2=baseline_spo2)

    apply_to_alert(payload, watch_result, watch_device_id=watch_device_id)
