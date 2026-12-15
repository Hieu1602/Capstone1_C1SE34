"""
================================================================================
TỔNG QUAN FILE: fall_watch_fusion.py (backend/app/services/vitals/)
================================================================================
- Vai trò: "Bộ não tổng hợp đa cảm biến" (Sensor Fusion) khi Camera phát hiện té ngã.
- Cách hoạt động: Khi camera báo té ngã, hàm `fuse_fall_with_watch` sẽ tìm đồng hồ thông minh
  trong cùng căn nhà, đọc nhịp tim/SpO2 hiện tại + trung bình 5 phút trước khi ngã, kết hợp với
  âm thanh (tiếng va đập / kêu cứu kèm file .wav hoặc lời nói thu được) để quyết định xác nhận `CRITICAL`
  hay bỏ qua cảnh báo chưa đủ bằng chứng (`suppressed=True`).
- Ai gọi: Bộ xử lý MQTT (`mqtt_handlers.py`) và dịch vụ leo thang cảnh báo (`escalation_service.py`).
================================================================================
"""
import json
import time
from typing import Optional

HR_HIGH, HR_LOW, SPO2_LOW = 120, 50, 94
WATCH_FRESH_SEC = 120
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
    hr_low: int = HR_LOW,
    hr_high: int = HR_HIGH,
    spo2_low: int = SPO2_LOW,
) -> Optional[dict]:
    """
    Đánh giá dữ liệu sinh hiệu từ vòng đeo tay xem có dấu hiệu bất thường lúc xảy ra ngã không.
    - `vitals`: Dict sinh hiệu lấy từ Redis (`heart_rate`, `spo2`, `cached_at`, `is_worn`).
    - `now`: Timestamp hiện tại (giây) để kiểm tra dữ liệu còn mới trong 120s không.
    - `baseline_hr`, `baseline_spo2`: Chỉ số trung bình 5 phút trước khi ngã để phát hiện tăng/tụt đột ngột.
    - `hr_low`, `hr_high`, `spo2_low`: Ngưỡng cá nhân hóa theo cấu hình `DeviceConfig` của đồng hồ.
    - Trả về: `None` nếu không đeo/mất kết nối/dữ liệu cũ; ngược lại trả dict `{heart_rate, spo2, abnormal, reasons}`.
    """
    # Bỏ qua dữ liệu đồng hồ nếu chưa đeo trên tay hoặc mất kết nối BLE
    if not vitals or vitals.get("is_worn") is False or vitals.get("bracelet_connected") is False:
        return None
    # Chỉ dùng dữ liệu đồng hồ còn mới trong cửa sổ WATCH_FRESH_SEC giây
    if (now or time.time()) - float(vitals.get("cached_at") or 0) > WATCH_FRESH_SEC:
        return None
    hr, spo2 = vitals.get("heart_rate"), vitals.get("spo2")
    if hr is None and spo2 is None:
        return None

    # Đánh giá bất thường dựa trên cả ngưỡng thiết lập cho thiết bị lẫn biến động đột ngột so với nền 5 phút
    reasons = []
    if hr is not None:
        if not hr_low <= hr <= hr_high:
            reasons.append(f"nhịp tim {hr} bpm (vượt ngưỡng {hr_low}-{hr_high} bpm)")
        elif baseline_hr is not None and abs(hr - baseline_hr) >= HR_DELTA_THRESHOLD:
            delta = int(round(hr - baseline_hr))
            reasons.append(f"nhịp tim biến động {delta:+d} bpm (nền {int(round(baseline_hr))} bpm)")

    if spo2 is not None:
        if spo2 < spo2_low:
            reasons.append(f"SpO2 {spo2}%")
        elif baseline_spo2 is not None and (baseline_spo2 - spo2) >= SPO2_DROP_THRESHOLD:
            drop = int(round(baseline_spo2 - spo2))
            reasons.append(f"SpO2 tụt {drop}% (nền {int(round(baseline_spo2))}%)")

    return {
        "heart_rate": hr,
        "spo2": spo2,
        "baseline_hr": round(baseline_hr, 1) if baseline_hr is not None else None,
        "baseline_spo2": round(baseline_spo2, 1) if baseline_spo2 is not None else None,
        "thresholds": {"hr_low": hr_low, "hr_high": hr_high, "spo2_low": spo2_low},
        "abnormal": bool(reasons),
        "reasons": reasons,
    }


def _audio_evidence_text(audio_meta: Optional[dict]) -> str:
    """Tạo chuỗi mô tả bằng chứng âm thanh (loại âm thanh, từ ngữ hoặc từ khóa thu được)."""
    if not isinstance(audio_meta, dict) or not audio_meta:
        return ""
    label = audio_meta.get("vi_label") or audio_meta.get("class_name")
    cat = str(audio_meta.get("category") or "").upper()
    if not label:
        label = "Tiếng va đập" if cat == "IMPACT" else "Tiếng kêu cứu"
    transcript = str(audio_meta.get("transcript") or "").strip()
    keyword = str(audio_meta.get("keyword") or "").strip()
    if transcript:
        return f'Âm thanh xác nhận: {label} (Từ ngữ thu được: "{transcript}")'
    if keyword:
        return f'Âm thanh xác nhận: {label} (Từ khóa: "{keyword}")'
    return f"Âm thanh xác nhận: {label}"


def apply_to_alert(
    payload: dict,
    watch: Optional[dict],
    watch_device_id: Optional[str] = None,
) -> bool:
    """
    Áp dụng luật xác nhận té ngã đa phương thức:
    1) Có dữ liệu đồng hồ: chỉ phát cảnh báo (`CRITICAL`) khi sinh hiệu bất thường; sinh hiệu ổn -> bỏ qua (`suppressed=True`).
    2) Không có thông số nhịp tim: chỉ phát cảnh báo (`CRITICAL`) khi có âm thanh va đập hoặc kêu cứu kèm theo; ngược lại bỏ qua.
    - Trả về: `True` nếu đủ điều kiện phát cảnh báo, `False` nếu cần bỏ qua (`payload["suppressed"] = True`).
    """
    # Phân tích chuỗi JSON trường notes của cảnh báo ngã, fallback về dict raw_notes nếu dữ liệu sai định dạng JSON.
    try:
        notes = json.loads(payload["notes"]) if isinstance(payload.get("notes"), str) else dict(payload.get("notes") or {})
    except (ValueError, TypeError):
        notes = {"raw_notes": payload.get("notes")}

    sources = list(payload.get("sources") or [])
    audio_meta = notes.get("audio") if isinstance(notes.get("audio"), dict) else None
    has_audio = ("audio_ai" in sources) or bool(audio_meta)
    audio_cat = str((audio_meta or {}).get("category") or "").upper()
    has_impact_audio = has_audio and audio_cat == "IMPACT"
    has_distress_audio = has_audio and audio_cat != "IMPACT"
    has_watch_hr = watch is not None and watch.get("heart_rate") is not None

    base_msg = str(payload.get("message") or "Phát hiện té ngã")
    audio_fragment = _audio_evidence_text(audio_meta)
    confirmations: list[str] = []
    suffix = ""
    suppressed = False
    suppression_reason: Optional[str] = None

    if watch and watch["abnormal"]:
        # Camera bắt được ngã thật + đồng hồ xác nhận sinh hiệu bất thường -> CRITICAL
        confirmations.append("sinh hiệu bất thường")
        if has_impact_audio:
            confirmations.append("âm thanh va đập")
        elif has_distress_audio:
            confirmations.append("âm thanh kêu cứu")
        payload["alert_level"] = "CRITICAL"
        payload["confidence"] = max(float(payload.get("confidence") or 0), 0.95)
        sources.append("smartband")
        suffix += f" | Đồng hồ xác nhận sinh hiệu bất thường ({', '.join(watch['reasons'])})"
        if audio_fragment and "Âm thanh xác nhận:" not in base_msg:
            suffix += f" | {audio_fragment}"
    elif has_watch_hr:
        # Có nhịp tim đồng hồ và sinh hiệu bình thường -> không phát thông báo nghi ngờ té ngã
        suppressed = True
        suppression_reason = "watch_vitals_normal"
    elif has_audio:
        # Không có nhịp tim đồng hồ -> cần camera + âm thanh va đập hoặc kêu cứu + bằng chứng âm thanh
        confirmations.append("âm thanh va đập" if has_impact_audio else "âm thanh kêu cứu")
        payload["alert_level"] = "CRITICAL"
        payload["confidence"] = max(float(payload.get("confidence") or 0), 0.90)
        suffix += " | Không có dữ liệu nhịp tim — xác nhận bằng âm thanh"
        if audio_fragment and "Âm thanh xác nhận:" not in base_msg:
            suffix += f" | {audio_fragment}"
    else:
        # Thiếu cả nhịp tim bất thường lẫn âm thanh xác nhận -> bỏ qua để tránh báo động giả
        suppressed = True
        suppression_reason = "missing_hr_and_audio"

    payload["suppressed"] = suppressed
    payload["sources"] = list(dict.fromkeys(sources))
    if suffix:
        payload["message"] = base_msg + suffix
    elif not payload.get("message"):
        payload["message"] = base_msg

    notes["fusion"] = {
        "confirmations": confirmations,
        "watch": watch,
        "watch_device_id": watch_device_id,
        "impact_audio": has_impact_audio,
        "suppressed": suppressed,
        **({"suppression_reason": suppression_reason} if suppression_reason else {}),
    }
    payload["notes"] = json.dumps(notes, ensure_ascii=False)
    return not suppressed


async def _fetch_baseline(session, watch_id) -> tuple[Optional[float], Optional[float]]:
    """
    Truy vấn TimescaleDB lấy nhịp tim và SpO2 trung bình 5 phút trước sự cố (bỏ 15s sát sự cố) làm đường nền.
    - `session`: Phiên CSDL PostgreSQL/TimescaleDB.
    - `watch_id`: UUID thiết bị đồng hồ.
    - Trả về: `(avg_hr, avg_spo2)`.
    """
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
    # Loại bỏ mẫu lỗi/giá trị 0 trước khi tính trung bình nền sinh hiệu
    hrs = [r[0] for r in rows if r[0] is not None and r[0] > 0]
    spo2s = [r[1] for r in rows if r[1] is not None and r[1] > 0]
    avg_hr = (sum(hrs) / len(hrs)) if hrs else None
    avg_spo2 = (sum(spo2s) / len(spo2s)) if spo2s else None
    return avg_hr, avg_spo2


async def _fetch_watch_thresholds(session, watch_id) -> tuple[int, int, int]:
    """Đọc ngưỡng nhịp tim và SpO2 cá nhân hóa từ bảng `device_configs` của đồng hồ."""
    from app.models.device_config import DeviceConfig

    # Bắt lỗi truy vấn để fallback về ngưỡng mặc định nếu bản ghi config chưa tồn tại hoặc đang mock test.
    try:
        cfg = await session.get(DeviceConfig, watch_id)
    except Exception:
        return HR_LOW, HR_HIGH, SPO2_LOW
    if cfg is None:
        return HR_LOW, HR_HIGH, SPO2_LOW
    hr_low = getattr(cfg, "hr_threshold_low", None)
    hr_high = getattr(cfg, "hr_threshold_high", None)
    spo2_low = getattr(cfg, "spo2_threshold_low", None)
    is_custom = bool(getattr(cfg, "is_custom_thresholds", False))
    return (
        int(hr_low) if isinstance(hr_low, (int, float)) else HR_LOW,
        int(hr_high) if isinstance(hr_high, (int, float)) else HR_HIGH,
        int(spo2_low) if (is_custom and isinstance(spo2_low, (int, float))) else SPO2_LOW,
    )


async def fuse_fall_with_watch(session, payload: dict) -> bool:
    """
    Hàm chính chạy Sensor Fusion khi nhận cảnh báo té ngã từ camera Edge.
    - `session`: Phiên CSDL đang xử lý.
    - `payload`: Dict cảnh báo té ngã từ camera/Edge (được cập nhật `alert_level`, `message`, `notes`, `suppressed` tại chỗ).
    - Trả về: `True` nếu đủ điều kiện phát cảnh báo, `False` nếu bị lọc bỏ.
    """
    from sqlalchemy import select
    from app.models.device import Device
    from app.services.redis import redis_service

    # Tìm đồng hồ đang hoạt động trong cùng căn nhà; ưu tiên đồng hồ gắn đúng bệnh nhân bị ngã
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

    # Nếu chọn được đồng hồ thì đọc ngưỡng thiết lập riêng + đường nền 5 phút và đánh giá kết hợp với cảnh báo
    watch_result = None
    watch_device_id = None
    if chosen:
        watch_device_id = str(chosen[0].id)
        hr_low, hr_high, spo2_low = await _fetch_watch_thresholds(session, chosen[0].id)
        baseline_hr, baseline_spo2 = await _fetch_baseline(session, chosen[0].id)
        watch_result = assess_watch(
            chosen[1],
            baseline_hr=baseline_hr,
            baseline_spo2=baseline_spo2,
            hr_low=hr_low,
            hr_high=hr_high,
            spo2_low=spo2_low,
        )

    return apply_to_alert(payload, watch_result, watch_device_id=watch_device_id)
