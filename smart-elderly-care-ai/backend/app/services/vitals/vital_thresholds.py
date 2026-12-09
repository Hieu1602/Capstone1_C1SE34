"""
================================================================================
TỔNG QUAN FILE: vital_thresholds.py (backend/app/services/vitals/)
================================================================================
- Vai trò: Tập trung quy tắc đọc, kiểm tra tính hợp lệ và format ngưỡng cảnh báo Nhịp tim / SpO2.
- Ai gọi: Endpoint thiết bị (`devices.py`), bác sĩ (`doctor.py` / `analytics.py`) và unit tests.
- Nguyên tắc: Nguồn chuẩn duy nhất là bảng `DeviceConfig` trong PostgreSQL; luôn serialize sau khi
  `commit()` + `refresh()` để đồng bộ thống nhất giữa Backend, Mobile và Web Bác sĩ.
================================================================================
"""

from __future__ import annotations

from typing import Any, Dict, Optional

# (low_field, high_field, tên hiển thị) – dùng để kiểm tra min < max
THRESHOLD_PAIRS = (
    ("hr_threshold_low", "hr_threshold_high", "Nhịp tim"),
)

THRESHOLD_FIELDS = (
    "hr_threshold_low",
    "hr_threshold_high",
    "spo2_threshold_low",
)

DEFAULT_THRESHOLDS: Dict[str, Any] = {
    "hr_threshold_low": 50,
    "hr_threshold_high": 120,
    "spo2_threshold_low": 90,
}

# Giới hạn sinh lý an toàn cho người cao tuổi: (min, max, nhãn)
THRESHOLD_BOUNDS: Dict[str, tuple[int, int, str]] = {
    "hr_threshold_low": (40, 80, "Nhịp tim tối thiểu (bpm)"),
    "hr_threshold_high": (90, 160, "Nhịp tim tối đa (bpm)"),
    "spo2_threshold_low": (85, 98, "SpO2 tối thiểu (%)"),
}


def serialize_thresholds(cfg: Any) -> Dict[str, Any]:
    """
    Đọc ngưỡng hiện hành từ bản ghi `DeviceConfig` thành dict phẳng (lấp giá trị mặc định nếu thiếu).
    - Tham số `cfg`: Object ORM `DeviceConfig` (hoặc `None`).
    - Trả về: `{hr_threshold_low, hr_threshold_high, spo2_threshold_low}`.
    """
    out: Dict[str, Any] = {}
    for field in THRESHOLD_FIELDS:
        value = getattr(cfg, field, None) if cfg is not None else None
        out[field] = value if value is not None else DEFAULT_THRESHOLDS[field]
    return out


def apply_thresholds(cfg: Any, updates: Dict[str, Any]) -> None:
    """
    Ghi đè các trường ngưỡng khác `None` từ `updates` vào bản ghi ORM `cfg`.
    - `cfg`: Bản ghi `DeviceConfig` cần cập nhật.
    - `updates`: Dict chứa các giá trị ngưỡng mới từ request.
    """
    for field in THRESHOLD_FIELDS:
        value = updates.get(field)
        if value is not None:
            setattr(cfg, field, value)


def validate_threshold_pairs(values: Dict[str, Any]) -> Optional[str]:
    """
    Kiểm tra các ngưỡng có nằm trong khoảng sinh lý an toàn và ngưỡng thấp < ngưỡng cao hay không.
    - Tham số `values`: Dict chứa ngưỡng cần kiểm tra.
    - Trả về: Chuỗi thông báo lỗi tiếng Việt nếu vi phạm; `None` nếu hợp lệ hoàn toàn.
    """
    for field, (lo, hi, label) in THRESHOLD_BOUNDS.items():
        val = values.get(field)
        if val is not None and not (lo <= val <= hi):
            return f"{label} phải nằm trong khoảng {lo} - {hi} (nhận được: {val})."
    for low_f, high_f, label in THRESHOLD_PAIRS:
        low, high = values.get(low_f), values.get(high_f)
        if low is not None and high is not None and low >= high:
            return f"Ngưỡng {label} không hợp lệ: giá trị thấp ({low}) phải nhỏ hơn giá trị cao ({high})."
    return None


def format_thresholds_summary(t: Dict[str, Any]) -> str:
    """
    Biến dict ngưỡng `t` thành câu mô tả dễ đọc (vd: 'Nhịp tim: 50 - 120 bpm; SpO2 tối thiểu: 90%') dùng trong thông báo.
    """
    return f"Nhịp tim: {t['hr_threshold_low']} - {t['hr_threshold_high']} bpm; SpO2 tối thiểu: {t['spo2_threshold_low']}%"
