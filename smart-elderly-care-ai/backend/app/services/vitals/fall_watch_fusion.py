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
import re
import time
from typing import Optional

HR_HIGH, HR_LOW, SPO2_LOW = 120, 50, 94
WATCH_FRESH_SEC = 120
HR_DELTA_THRESHOLD = 20
SPO2_DROP_THRESHOLD = 3
BASELINE_WINDOW_SEC = 300
HELP_CHECK_COOLDOWN_SEC = 300

DEFAULT_SENSOR_MATRIX_CONFIG = {
    # Camera: dưới 10 giây chỉ đánh giá, 10-14 giây báo mức HIGH, từ 15 giây báo CRITICAL và đếm ngược gọi cấp cứu.
    "unrecovered_floor_sec": 10.0,
    "floor_critical_sec": 15.0,
    # Có thêm âm thanh va đập xác nhận (đồng hồ vẫn ổn) thì rút từ 15 xuống 10 giây.
    "floor_critical_confirmed_sec": 10.0,
    "immobile_critical_sec": 15.0,
    "delayed_watch_wait_sec": 15.0,
    "cam_mic_window_sec": 10.0,
    "mic_watch_window_sec": 20.0,
    "watch_fresh_sec": 120.0,
    "device_offline_alert_sec": 300.0,
    "suppressed_retention_days": 14,
    "daytime_inactivity_checkin_enabled": False,
    "daytime_inactivity_minutes": 180,
}


def get_sensor_matrix_config(cfg: Optional[object] = None) -> dict:
    """Đọc cấu hình ngưỡng ma trận cảm biến từ DeviceConfig.extra_settings['sensor_matrix']."""
    merged = dict(DEFAULT_SENSOR_MATRIX_CONFIG)
    if cfg is None:
        return merged
    extra = getattr(cfg, "extra_settings", None)
    if isinstance(extra, dict) and isinstance(extra.get("sensor_matrix"), dict):
        for k, v in extra["sensor_matrix"].items():
            if k in merged and v is not None:
                merged[k] = type(merged[k])(v)
    return merged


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
            reasons.append(f"nhịp tim {hr} bpm (ngoài ngưỡng {hr_low}-{hr_high} bpm)")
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


def is_non_elderly_fall(notes: object) -> bool:
    """Người ngã là khách/người thân: không được gán số đo đồng hồ hay hồ sơ của người cao tuổi cho họ."""
    # Dò chuỗi thay vì json.loads vì notes có thể đã nối thêm thẻ leo thang phía sau.
    text = notes if isinstance(notes, str) else json.dumps(notes or {})
    return bool(re.search(r'"person_role":\s*"(?:guest|relative)"', text))


FALL_ADVICE = "Hãy đến kiểm tra ngay."
DISTRESS_ADVICE = "Hãy xem camera hoặc gọi cho cụ ngay."


def _readable(message: str, *details: str, advice: str = "") -> str:
    """Ghép câu cảnh báo dễ đọc từ chuỗi thô của camera; gọi lại trên câu đã ghép không làm lặp lời khuyên."""
    text = re.sub(r"^🚨?\s*CẢNH BÁO TÉ NGÃ:\s*", "", str(message or ""))
    text = re.sub(r"^Cảnh báo âm thanh \([^)]*\):\s*", "Micro nghe thấy: ", text)
    text = text.replace("Phát hiện người té ngã tại camera an ninh", "Camera thấy một người té ngã, chưa nhận diện được là ai")
    for old in (FALL_ADVICE, DISTRESS_ADVICE):
        text = text.replace(old, "")
    text = re.sub(r"[!.\s]*(?:\||—)\s*", ". ", text)
    parts = [p.strip().rstrip("!. ") for p in (text, *details)]
    return " ".join([f"{p}." for p in parts if p] + ([advice] if advice else []))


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


def _steady_watch_text(watch: dict) -> str:
    """Chỉ số đồng hồ lúc té ngã khi chưa có gì bất thường, để người nhận biết ngay tình trạng của cụ."""
    spo2 = f", SpO2 {watch['spo2']}%" if watch.get("spo2") else ""
    return f"Đồng hồ đang ổn định: nhịp tim {watch['heart_rate']} bpm{spo2}"


def evaluate_fall_matrix(
    payload: dict,
    watch: Optional[dict],
    watch_device_id: Optional[str] = None,
    sensor_state: Optional[dict] = None,
    matrix_cfg: Optional[dict] = None,
) -> bool:
    """
    Áp dụng ma trận quyết định 8 trạng thái cảm biến theo nguyên tắc đơn điệu:
    - Đồng thuận >= 2 nguồn (Cam+Watch, Cam+Mic, Mic+Watch, 3/3) -> CRITICAL (hoặc HIGH nếu Cam+IMPACT khi Watch ổn).
    - Nằm sàn chưa đứng dậy >= unrecovered_floor_sec (10s) -> HIGH; >= floor_critical_sec (15s) -> CRITICAL.
    - Đồng hồ bình thường không phủ quyết ca nằm sàn lâu.
    """
    cfg = dict(DEFAULT_SENSOR_MATRIX_CONFIG, **(matrix_cfg or {}))
    non_elderly = is_non_elderly_fall(payload.get("notes"))
    if non_elderly:
        watch = watch_device_id = None
    # Phân tích chuỗi JSON trường notes của cảnh báo ngã, fallback về dict raw_notes nếu dữ liệu sai định dạng JSON.
    try:
        notes = json.loads(payload["notes"]) if isinstance(payload.get("notes"), str) else dict(payload.get("notes") or {})
    except (ValueError, TypeError):
        notes = {"raw_notes": payload.get("notes")}

    sensor_ctx = dict(notes.get("sensor_context") or {})
    if sensor_state:
        sensor_ctx.update(sensor_state)
    vision_meta = notes.get("vision") if isinstance(notes.get("vision"), dict) else {}
    unrecovered_floor_sec = float(vision_meta.get("unrecovered_floor_sec") or payload.get("unrecovered_floor_sec") or 0.0)
    immobile_sec = float(vision_meta.get("immobile_sec") or payload.get("immobile_sec") or 0.0)

    sources = list(payload.get("sources") or [])
    audio_meta = notes.get("audio") if isinstance(notes.get("audio"), dict) else None
    has_audio = ("audio_ai" in sources) or bool(audio_meta)
    audio_cat = str((audio_meta or {}).get("category") or "").upper()
    has_impact_audio = has_audio and audio_cat == "IMPACT"
    has_distress_audio = has_audio and audio_cat != "IMPACT"
    has_watch_hr = watch is not None and watch.get("heart_rate") is not None
    watch_abnormal = bool(watch and (watch.get("abnormal") or watch.get("fall_detected")))
    watch_normal = has_watch_hr and not watch_abnormal

    base_msg = str(payload.get("message") or "Phát hiện té ngã")
    audio_fragment = _audio_evidence_text(audio_meta)
    confirmations: list[str] = []
    details: list[str] = []
    suppressed = False
    suppression_reason: Optional[str] = None
    on_floor_too_long = unrecovered_floor_sec >= float(cfg["floor_critical_confirmed_sec" if has_audio else "floor_critical_sec"])

    if watch_abnormal:
        # Cam + Watch (hoặc 3/3) -> CRITICAL ngay
        confirmations.append("sinh hiệu bất thường")
        if has_impact_audio:
            confirmations.append("âm thanh va đập")
        elif has_distress_audio:
            confirmations.append("âm thanh kêu cứu")
        payload["alert_level"] = "CRITICAL"
        payload["confidence"] = max(float(payload.get("confidence") or 0), 0.95)
        sources.append("smartband")
        if watch and watch.get("reasons"):
            details.append(f"Đồng hồ ghi nhận {', '.join(watch['reasons'])}")
        if audio_fragment and "Âm thanh xác nhận:" not in base_msg:
            details.append(audio_fragment)
    elif has_audio:
        # Cam + Mic đồng thuận (kể cả trong 1-1-1 khi Watch tạm báo bình thường/trễ BLE)
        confirmations.append("âm thanh va đập" if has_impact_audio else "âm thanh kêu cứu")
        if has_distress_audio or not watch_normal or on_floor_too_long:
            payload["alert_level"] = "CRITICAL"
            payload["confidence"] = max(float(payload.get("confidence") or 0), 0.90)
        else:
            payload["alert_level"] = "HIGH"
            payload["confidence"] = max(float(payload.get("confidence") or 0), 0.85)
        if not non_elderly:
            details.append(_steady_watch_text(watch) if has_watch_hr else "Không có dữ liệu nhịp tim từ đồng hồ")
        if audio_fragment and "Âm thanh xác nhận:" not in base_msg:
            details.append(audio_fragment)
    elif unrecovered_floor_sec >= float(cfg["unrecovered_floor_sec"]):
        # Nằm sàn lâu luôn được báo ở mọi tổ hợp cảm biến (#2, #4, #6, #7e)
        confirmations.append(f"chưa đứng dậy {int(round(unrecovered_floor_sec))}s")
        payload["alert_level"] = "CRITICAL" if on_floor_too_long else "HIGH"
        payload["confidence"] = max(float(payload.get("confidence") or 0), 0.92 if on_floor_too_long else 0.82)
        if immobile_sec >= float(cfg["immobile_critical_sec"]):
            details.append(f"Nằm bất động trên sàn {int(round(immobile_sec))} giây")
        else:
            details.append(f"Chưa đứng dậy sau {int(round(unrecovered_floor_sec))} giây")
        if watch_normal:
            details.append(_steady_watch_text(watch))
    else:
        # Còn trong 10s đánh giá và thiếu cả sinh hiệu bất thường lẫn âm thanh xác nhận -> lưu SUPPRESSED (có thể nâng muộn)
        suppressed = True
        if watch_normal and sensor_ctx.get("audio_active"):
            suppression_reason = "quorum_1_of_3_watch_normal"
        elif watch_normal:
            suppression_reason = "watch_vitals_normal"
        elif sensor_ctx.get("camera_active") and not sensor_ctx.get("audio_active"):
            suppression_reason = "cam_only_short_fall"
        else:
            suppression_reason = "missing_hr_and_audio"

    payload["suppressed"] = suppressed
    payload["sources"] = list(dict.fromkeys(sources))
    payload["message"] = _readable(base_msg, *details, advice=FALL_ADVICE)

    notes["fusion"] = {
        "confirmations": confirmations,
        "watch": watch,
        "watch_device_id": watch_device_id,
        # Số nguồn đồng thuận (camera, đồng hồ, âm thanh): càng nhiều thì chờ xác nhận càng ngắn trước khi tự gọi.
        "sources_agreed": 1 + int(watch_abnormal) + int(has_audio),
        "impact_audio": has_impact_audio,
        "unrecovered_floor_sec": round(unrecovered_floor_sec, 1),
        "suppressed": suppressed,
        **({"suppression_reason": suppression_reason} if suppression_reason else {}),
    }
    payload["notes"] = json.dumps(notes, ensure_ascii=False)
    return not suppressed


def apply_to_alert(
    payload: dict,
    watch: Optional[dict],
    watch_device_id: Optional[str] = None,
) -> bool:
    """Wrapper tương thích ngược gọi evaluate_fall_matrix theo các tham số mặc định."""
    return evaluate_fall_matrix(payload, watch, watch_device_id=watch_device_id)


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


async def _resolve_house_watch_and_config(session, payload: dict) -> tuple[Optional[str], Optional[dict], Optional[str], Optional[dict], dict]:
    """Tìm đồng hồ hoạt động trong cùng căn nhà, trạng thái cảm biến Redis và config ma trận."""
    from sqlalchemy import select
    from app.models.device import Device
    from app.models.device_config import DeviceConfig
    from app.services.redis import redis_service

    camera = await session.get(Device, payload.get("device_id")) if payload.get("device_id") else None
    house_id_str = str(camera.house_id) if (camera and getattr(camera, "house_id", None)) else None

    cam_cfg = None
    if payload.get("device_id"):
        try:
            cam_cfg = await session.get(DeviceConfig, payload.get("device_id"))
        except Exception:
            cam_cfg = None
    matrix_cfg = get_sensor_matrix_config(cam_cfg)

    chosen = None
    if house_id_str and camera:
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
        try:
            w_cfg = await session.get(DeviceConfig, chosen[0].id)
            if w_cfg is not None:
                matrix_cfg = get_sensor_matrix_config(w_cfg)
        except Exception:
            w_cfg = None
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
        if watch_result is not None and chosen[1].get("fall_detected"):
            watch_result["fall_detected"] = True

    sensor_state = None
    if house_id_str and hasattr(redis_service, "get_json_key"):
        sensor_state = await redis_service.get_json_key(f"secai:sensor_health:{house_id_str}")

    return house_id_str, watch_result, watch_device_id, sensor_state, matrix_cfg


async def fuse_fall_with_watch(session, payload: dict) -> bool:
    """
    Hàm chính chạy Sensor Fusion khi nhận cảnh báo té ngã từ camera Edge.
    - Trả về: `True` nếu đủ điều kiện phát cảnh báo, `False` nếu tạm lưu SUPPRESSED.
    """
    from app.services.redis import redis_service

    house_id_str, watch_result, watch_device_id, sensor_state, matrix_cfg = await _resolve_house_watch_and_config(session, payload)
    if house_id_str:
        payload["_house_id"] = house_id_str

    # Nếu Camera vừa bắt té ngã mà payload chưa kèm audio nhưng Redis có ACOUSTIC_IMPACT trong ±10s -> ghép tự động.
    try:
        notes_obj = json.loads(payload["notes"]) if isinstance(payload.get("notes"), str) else dict(payload.get("notes") or {})
    except (ValueError, TypeError):
        notes_obj = {}
    if house_id_str and not notes_obj.get("audio") and hasattr(redis_service, "get_json_key"):
        recent_imp = await redis_service.get_json_key(f"secai:recent_impact:{house_id_str}")
        if recent_imp and abs(time.time() - float(recent_imp.get("server_ts", 0.0))) <= float(matrix_cfg["cam_mic_window_sec"]):
            notes_obj["audio"] = recent_imp.get("audio")
            payload["notes"] = json.dumps(notes_obj, ensure_ascii=False)
            payload["sources"] = list(dict.fromkeys(list(payload.get("sources") or []) + ["audio_ai"]))
            if recent_imp.get("audio_url") and not payload.get("audio_url"):
                payload["audio_url"] = recent_imp["audio_url"]
            await redis_service.delete_key(f"secai:recent_impact:{house_id_str}")

    return evaluate_fall_matrix(
        payload,
        watch_result,
        watch_device_id=watch_device_id,
        sensor_state=sensor_state,
        matrix_cfg=matrix_cfg,
    )


async def _help_check_sent_recently(house_id: Optional[str], event_id: object) -> bool:
    """Mỗi nhà tối đa một lời nhờ kiểm tra trong HELP_CHECK_COOLDOWN_SEC giây."""
    from app.services.redis import redis_service

    if not house_id or not hasattr(redis_service, "get_json_key"):
        return False
    key = f"secai:help_check:{house_id}"
    last = await redis_service.get_json_key(key)
    # Mọi worker đều xử lý cùng một sự kiện nên trùng mã thì không tính là lần trước.
    if last and last.get("id") != str(event_id):
        return True
    await redis_service.set_json_key(key, {"id": str(event_id)}, ttl=HELP_CHECK_COOLDOWN_SEC)
    return False


async def _upgrade_pending_fall(payload: dict, notes: dict, house_id: Optional[str], category: str, matrix_cfg: dict) -> bool:
    """Camera vừa thấy té ngã trong cam_mic_window_sec giây: gắn âm thanh này vào sự cố đó để nâng mức tại chỗ."""
    from app.services.redis import redis_service

    if not house_id or not hasattr(redis_service, "get_json_key"):
        return False
    pending = await redis_service.get_json_key(f"secai:pending_fall:{house_id}")
    if not pending or time.time() - float(pending.get("server_ts", 0.0)) > float(matrix_cfg["cam_mic_window_sec"]):
        return False
    payload["upgrade_pending_incident_id"] = pending.get("incident_id")
    payload["pending_audio_meta"] = {
        "class_name": notes.get("class_name"),
        "vi_label": notes.get("vi_label"),
        "category": category,
        "keyword": notes.get("keyword"),
        "transcript": notes.get("transcript"),
        "audio_url": notes.get("audio_url") or payload.get("audio_url"),
    }
    payload["suppressed"] = True
    payload["skip_db_audit"] = True
    return True


async def fuse_acoustic_with_watch(session, payload: dict) -> bool:
    """
    Hợp nhất âm thanh (ACOUSTIC_IMPACT fusion_only hoặc ACOUSTIC_DISTRESS) với Đồng hồ & Camera.
    - ACOUSTIC_IMPACT đơn lẻ khi không có Đồng hồ/Camera đồng thuận -> cache Redis 20s & bỏ qua (skip_db_audit=True).
    - ACOUSTIC_IMPACT + Đồng hồ bất thường -> nâng cấp thành FALL_DETECTED CRITICAL.
    - ACOUSTIC_DISTRESS + camera vừa thấy té ngã hoặc đồng hồ bất thường -> CRITICAL.
    - ACOUSTIC_DISTRESS khi camera không thấy ai -> HELP_CALL_CHECK (nhờ kiểm tra); camera thấy người vẫn bình thường -> lưu SUPPRESSED.
    """
    from app.services.redis import redis_service
    from app.services.vitals.alert_texts import help_check_message

    house_id_str, watch_result, watch_device_id, _, matrix_cfg = await _resolve_house_watch_and_config(session, payload)
    if house_id_str:
        payload["_house_id"] = house_id_str

    try:
        notes = json.loads(payload["notes"]) if isinstance(payload.get("notes"), str) else dict(payload.get("notes") or {})
    except (ValueError, TypeError):
        notes = {}

    alert_type = str(payload.get("alert_type") or "")
    watch_abnormal = bool(watch_result and (watch_result.get("abnormal") or watch_result.get("fall_detected")))
    now_srv = time.time()

    if alert_type == "ACOUSTIC_IMPACT" or payload.get("fusion_only"):
        if watch_abnormal:
            payload["alert_type"] = "FALL_DETECTED"
            payload["alert_level"] = "CRITICAL"
            payload["confidence"] = max(float(payload.get("confidence") or 0), 0.92)
            payload["sources"] = list(dict.fromkeys(list(payload.get("sources") or []) + ["smartband"]))
            reasons = ", ".join(watch_result.get("reasons") or ["có thể té ngã"])
            payload["message"] = _readable(
                payload.get("message") or "Phát hiện tiếng va đập mạnh",
                f"Đồng hồ ghi nhận {reasons}, có thể cụ vừa té ngã",
                advice=FALL_ADVICE,
            )
            notes["fusion"] = {"sources_agreed": 2, "confirmations": ["âm thanh va đập", "sinh hiệu bất thường"], "watch": watch_result, "watch_device_id": watch_device_id, "suppressed": False}
            payload["notes"] = json.dumps(notes, ensure_ascii=False)
            payload["suppressed"] = False
            if house_id_str and hasattr(redis_service, "delete_key"):
                await redis_service.delete_key(f"secai:recent_impact:{house_id_str}")
            return True

        if await _upgrade_pending_fall(payload, notes, house_id_str, "IMPACT", matrix_cfg):
            return False

        if house_id_str and hasattr(redis_service, "get_json_key"):
            await redis_service.set_json_key(
                f"secai:recent_impact:{house_id_str}",
                {
                    "server_ts": now_srv,
                    "audio_url": payload.get("audio_url") or notes.get("audio_url"),
                    "audio": {
                        "class_name": notes.get("class_name"),
                        "vi_label": notes.get("vi_label"),
                        "category": "IMPACT",
                        "keyword": notes.get("keyword"),
                        "transcript": notes.get("transcript"),
                        "audio_url": notes.get("audio_url") or payload.get("audio_url"),
                    },
                },
                ttl=int(matrix_cfg["mic_watch_window_sec"]),
            )

        payload["suppressed"] = True
        payload["skip_db_audit"] = True
        return False

    # ACOUSTIC_DISTRESS: chỉ báo khi có nguồn khác xác nhận, vì trẻ con la đùa hay TV cũng có thể tạo ra câu "cứu tôi".
    # Tiếng va đập không tính là nguồn khác: nó cũng do chính micro nghe được.
    if watch_abnormal:
        payload["alert_level"] = "CRITICAL"
        reasons = watch_result.get("reasons") or ["sinh hiệu bất thường"]
        payload["sources"] = list(dict.fromkeys(list(payload.get("sources") or []) + ["smartband"]))
        notes["fusion"] = {"confirmations": reasons, "watch": watch_result, "watch_device_id": watch_device_id, "suppressed": False}
        payload["notes"] = json.dumps(notes, ensure_ascii=False)
        payload["message"] = _readable(
            payload.get("message") or "Micro nghe thấy tiếng kêu cứu", f"Kèm theo {', '.join(reasons)}", advice=DISTRESS_ADVICE
        )
        payload["suppressed"] = False
        return True

    if await _upgrade_pending_fall(payload, notes, house_id_str, "DISTRESS", matrix_cfg):
        return False

    # Camera không thấy ai (hoặc đang tắt/mất kết nối) nên không thể xác nhận: nhờ gia đình kiểm tra nhẹ nhàng, không còi, không tự gọi.
    camera_off = (notes.get("sensor_context") or {}).get("camera_active") is False
    if (camera_off or notes.get("person_in_view") is False) and not await _help_check_sent_recently(house_id_str, payload.get("id")):
        notes["fusion"] = {"confirmations": [], "watch": watch_result, "watch_device_id": watch_device_id, "suppressed": False}
        payload.update(
            alert_type="HELP_CALL_CHECK",
            alert_level="MEDIUM",
            message=help_check_message(notes.get("transcript") or notes.get("keyword"), camera_off),
            notes=json.dumps(notes, ensure_ascii=False),
            suppressed=False,
        )
        return True

    # Camera thấy người mà không ai té ngã (vd trẻ con la đùa): lưu để tra lại, không đẩy thông báo.
    notes["fusion"] = {"confirmations": [], "watch": watch_result, "watch_device_id": watch_device_id, "suppressed": True, "suppression_reason": "mic_only"}
    payload["notes"] = json.dumps(notes, ensure_ascii=False)
    payload["suppressed"] = True
    return False
