"""
TỔNG QUAN FILE: alert_texts.py (backend/app/services/vitals)
- Vai trò: Nơi duy nhất đặt câu chữ cho cảnh báo sinh hiệu gửi gia đình và bác sĩ.
- Cách viết: ai -> chỉ số đo được -> mức bị vượt -> một việc nên làm. Không chẩn đoán bệnh vì vòng đeo chỉ hỗ trợ cảnh báo sớm.
- Lưu ý: app, web bác sĩ, báo cáo PDF và bộ chống lặp đọc lại số trong câu. Giữ số `bpm` đầu tiên là nhịp tim vừa đo,
  oxy viết `SpO2 86%`, mức bị vượt viết `ngưỡng 90 bpm` / `ngưỡng 90%`.
"""

import json
from typing import Optional

# Tên sự cố: (mức thường, mức khẩn cấp)
_LABELS = {
    "HIGH_HEART_RATE": ("Nhịp tim cao", "Nhịp tim rất cao"),
    "LOW_HEART_RATE": ("Nhịp tim thấp", "Nhịp tim rất thấp"),
    "SUDDEN_HR_SPIKE": ("Nhịp tim tăng đột ngột",) * 2,
    "SUDDEN_HR_DROP": ("Nhịp tim giảm đột ngột",) * 2,
    "ARRHYTHMIA_SUSPECT": ("Nhịp tim cao lặp lại",) * 2,
    "ARRHYTHMIA_RECURRENT": ("Nhịp tim cao lặp lại",) * 2,
    "CRITICAL_TRIAD": ("Sốt, tim nhanh và oxy máu thấp",) * 2,
    "EXERTION_HYPOXIA": ("Oxy máu thấp kèm tim nhanh",) * 2,
    "FEVER_TACHYCARDIA": ("Sốt kèm tim nhanh",) * 2,
    "CARDIO_COLLAPSE": ("Nhịp tim và oxy máu rất thấp",) * 2,
    "LOW_SPO2": ("Oxy máu thấp",) * 2,
    "HIGH_FEVER": ("Thân nhiệt cao",) * 2,
    "FALL_DETECTED": ("Phát hiện té ngã",) * 2,
    "AI_FALL_DETECTED": ("Phát hiện té ngã",) * 2,
    "ACOUSTIC_DISTRESS": ("Nghe thấy tiếng kêu cứu",) * 2,
    "HELP_CALL_CHECK": ("Có tiếng gọi, nhờ bạn kiểm tra",) * 2,
    "DEVICE_BATTERY_DEAD": ("Vòng đeo đã hết pin",) * 2,
    "LOW_BATTERY": ("Vòng đeo sắp hết pin",) * 2,
    "OUT_OF_RANGE_NO_PHONE": ("Vòng đeo ngoài vùng kết nối",) * 2,
    "ELDERLY_OUT_OF_VIEW": ("Cụ ra khỏi khung hình camera",) * 2,
    "STRANGER_DETECTED": ("Có người lạ trước camera",) * 2,
    "DEVICE_OFFLINE": ("Camera mất kết nối",) * 2,
}
# Chỉ báo khi nhà bật chế độ Xa; ở nhà thì cụ đi lại hay có khách là chuyện bình thường.
AWAY_ONLY_TYPES = frozenset({"ELDERLY_OUT_OF_VIEW", "STRANGER_DETECTED"})
# Việc trong nhà và thiết bị: chỉ gia đình nhận, bác sĩ không nhận.
FAMILY_ONLY_TYPES = AWAY_ONLY_TYPES | {
    "PERSON_DETECTED", "LOW_BATTERY", "DEVICE_BATTERY_DEAD", "DEVICE_OFFLINE", "DEVICE_DISCONNECTED", "DEVICE_ONLINE",
    "OUT_OF_RANGE_NO_PHONE", "HELP_CALL_CHECK",
}
# Ai té ngã, theo `person_role` mà camera gửi kèm.
_FALL_LABELS = {"elderly": "Người cao tuổi té ngã", "relative": "Người thân té ngã", "guest": "Khách té ngã"}
_SOFT_ICONS = {"DEVICE_BATTERY_DEAD": "🪫", "LOW_BATTERY": "🔋", "HELP_CALL_CHECK": "👂"}


def is_health_alert(alert_type: Optional[str]) -> bool:
    """Cảnh báo sức khỏe của người cao tuổi (té ngã, sinh hiệu, kêu cứu), không phải việc trong nhà hay thiết bị."""
    return alert_type in _LABELS and alert_type not in FAMILY_ONLY_TYPES


def alert_label(alert_type: Optional[str], level: Optional[str] = None) -> str:
    """Tên sự cố bằng tiếng Việt; loại lạ trả tên chung, không lộ mã nội bộ."""
    return _LABELS.get(alert_type or "", ("Có cảnh báo cần kiểm tra",) * 2)[level == "CRITICAL"]


def parse_notes(notes: object) -> tuple[dict, str]:
    """(Bằng chứng JSON, phần chữ nối sau nó) của `notes`; notes chữ tự do trả ({}, chính nó)."""
    if not isinstance(notes, str):
        return (notes if isinstance(notes, dict) else {}), ""
    try:
        # raw_decode vì notes có thể đã nối thêm thẻ leo thang hoặc ghi chú xử lý phía sau JSON.
        data, end = json.JSONDecoder().raw_decode(notes)
    except ValueError:
        return {}, notes
    return (data, notes[end:].strip()) if isinstance(data, dict) else ({}, notes)


def fall_person(notes: object) -> tuple[Optional[str], Optional[str]]:
    """(`elderly`/`relative`/`guest`, tên) của người té ngã; (None, None) khi camera không phân biệt được."""
    data = parse_notes(notes)[0]
    role, name = data.get("person_role"), data.get("patient_name")
    if role not in _FALL_LABELS:
        return None, None
    return role, None if role == "guest" or not name else str(name).removeprefix("Người thân: ")


def alert_snapshot(notes: object) -> dict:
    """Người gặp sự cố và chỉ số đồng hồ lúc đó, lấy từ bằng chứng camera lưu trong notes."""
    data = parse_notes(notes)[0]
    role, _ = fall_person(notes)
    watch = (data.get("fusion") or {}).get("watch") or {}
    if role in ("guest", "relative"):
        watch = {}  # đồng hồ là của người cao tuổi, không phải của họ
    name = None if role == "guest" else data.get("patient_name")
    return {
        "elderly_id": data.get("patient_id") if role not in ("guest", "relative") else None,
        "patient_name": str(name).removeprefix("Người thân: ") if name else None,
        "heart_rate": watch.get("heart_rate") or None,
        "spo2": watch.get("spo2") or None,
    }


def alert_title(alert_type: str, level: Optional[str] = None, notes: object = None) -> str:
    """Tiêu đề thông báo đẩy, phân biệt mức khẩn cấp với mức cần chú ý; té ngã thì nêu ai té."""
    label = alert_label(alert_type, level)
    if "FALL_DETECTED" in (alert_type or ""):
        label = _FALL_LABELS.get(fall_person(notes)[0], label)
    if alert_type in _SOFT_ICONS:
        return f"{_SOFT_ICONS[alert_type]} {label}"
    return f"🚨 Khẩn cấp: {label}" if level == "CRITICAL" else f"⚠️ {label}"


def alert_audience(alert_type: Optional[str], notes: object = None) -> str:
    """`family` nếu chỉ gia đình cần biết (việc trong nhà, thiết bị, khách/người thân té ngã); còn lại `all` gồm cả bác sĩ."""
    from app.services.vitals.fall_watch_fusion import is_non_elderly_fall

    return "family" if alert_type in FAMILY_ONLY_TYPES or is_non_elderly_fall(notes) else "all"


def alert_recipients(users, alert_type: Optional[str], notes: object = None) -> list:
    """Bỏ tài khoản bác sĩ khỏi danh sách nhận thông báo chỉ dành cho gia đình."""
    if alert_audience(alert_type, notes) == "all":
        return list(users)
    return [u for u in users if (getattr(u, "role", None) or "").strip().lower() != "doctor"]


def away_message(alert_type: str, name: Optional[str] = None) -> str:
    """Câu báo của chế độ Xa."""
    if alert_type == "STRANGER_DETECTED":
        return "Camera thấy một người không khớp khuôn mặt nào đã đăng ký. Nhà đang ở chế độ Xa, hãy xem camera ngay."
    return f"{wearer_label(name) if name else 'Cụ'} đã ra khỏi khung hình camera. Nhà đang ở chế độ Xa, hãy xem camera hoặc gọi hỏi thăm cụ."


def help_check_message(heard: Optional[str], camera_off: bool) -> str:
    """Lời nhờ kiểm tra khi micro nghe tiếng gọi mà camera không xác nhận được."""
    sound = f'tiếng giống "{heard}"' if heard else "tiếng kêu"
    seen = "camera đang không xem được hình" if camera_off else "camera không thấy ai"
    return f"Micro nghe {sound} nhưng {seen}. Bạn gọi hỏi thăm cụ giúp nhé, rồi bấm xác nhận nếu cụ vẫn ổn."


def wearer_label(full_name: Optional[str], device_name: Optional[str] = None) -> str:
    """Cách gọi người đeo: `Cụ <họ tên>`, chưa gán hồ sơ thì theo tên vòng."""
    name = (full_name or "").strip()
    if name:
        return name if name.lower().startswith(("cụ ", "ông ", "bà ", "bác ", "người cao tuổi", "bệnh nhân")) else f"Cụ {name}"
    return f"Người đeo {device_name}" if device_name else "Người đeo vòng"


def doctor_label(full_name: Optional[str]) -> str:
    """Cách gọi bác sĩ; tên đã có học hàm/chức danh (`BS.`, `ThS.`…) thì không thêm chữ "Bác sĩ" nữa."""
    name = (full_name or "").strip()
    if not name:
        return "Bác sĩ phụ trách"
    titled = name.lower().startswith(("bác sĩ", "bs.", "bs ", "bsck", "ths", "ts.", "ts ", "pgs", "gs.", "gs "))
    return name if titled else f"Bác sĩ {name}"


def finding_only(message: str) -> str:
    """Phần số đo của câu cảnh báo (bỏ tên người và lời khuyên) để lồng vào thông báo khác."""
    return message.split(": ", 1)[-1].split(". ", 1)[0].rstrip(".")


def heart_rate_message(
    who: str,
    hr: int,
    *,
    high: bool,
    critical: bool,
    limit: int,
    prev_hr: Optional[int] = None,
    seconds: int = 0,
) -> str:
    """Câu cảnh báo nhịp tim vượt ngưỡng; có `prev_hr` thì nêu thêm là vừa tăng/giảm nhanh."""
    if prev_hr is not None:
        change = "tăng" if high else "giảm"
        finding = f"nhịp tim {change} nhanh ({prev_hr} ➔ {hr} bpm) trong {seconds} giây"
    else:
        finding = f"nhịp tim {hr} bpm"
    if critical:
        finding += f", đã tới mức khẩn cấp (ngưỡng {limit} bpm)"
        action = (
            "Hãy đến kiểm tra ngay; gọi 115 nếu cụ đau ngực, khó thở hoặc lơ mơ."
            if high
            else "Hãy đến kiểm tra ngay; gọi 115 nếu cụ choáng, ngất hoặc lơ mơ."
        )
    else:
        finding += f", {'vượt' if high else 'dưới'} ngưỡng {limit} bpm"
        action = (
            "Hãy cho cụ ngồi nghỉ và đo lại sau vài phút."
            if high
            else "Hãy hỏi xem cụ có chóng mặt, mệt không và đo lại."
        )
    return f"{who}: {finding}. {action}"
