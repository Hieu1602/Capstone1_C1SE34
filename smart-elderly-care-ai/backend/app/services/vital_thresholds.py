"""
TỔNG QUAN FILE: vital_thresholds.py (services)
- Vai trò: Alias tương thích ngược cho module quản lý và kiểm định ngưỡng cảnh báo sinh hiệu (`app.services.vitals.vital_thresholds`).
- Ai gọi / Nơi sử dụng: `analytics.py`, `test_vital_thresholds.py` và các endpoint cập nhật ngưỡng.
- Luồng dữ liệu: Re-export bộ ngưỡng mặc định (`DEFAULT_THRESHOLDS`, `THRESHOLD_BOUNDS`, `THRESHOLD_PAIRS`) và hàm `apply_thresholds`, `validate_threshold_pairs`, `serialize_thresholds`.
"""
import sys
from app.services.vitals import vital_thresholds as _impl
# Re-export tường minh để bộ kiểm tra kiểu tĩnh (Pyrefly/Pylance) nhận diện thuộc tính
from app.services.vitals.vital_thresholds import (
    DEFAULT_THRESHOLDS,
    THRESHOLD_BOUNDS,
    THRESHOLD_FIELDS,
    THRESHOLD_PAIRS,
    apply_thresholds,
    critical_hr_limits,
    format_thresholds_summary,
    serialize_thresholds,
    validate_threshold_pairs,
)

__all__ = [
    "DEFAULT_THRESHOLDS",
    "THRESHOLD_BOUNDS",
    "THRESHOLD_FIELDS",
    "THRESHOLD_PAIRS",
    "apply_thresholds",
    "critical_hr_limits",
    "format_thresholds_summary",
    "serialize_thresholds",
    "validate_threshold_pairs",
]

sys.modules[__name__] = _impl
