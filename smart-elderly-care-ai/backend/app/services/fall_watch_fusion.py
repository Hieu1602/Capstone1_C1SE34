"""
TỔNG QUAN FILE: fall_watch_fusion.py (services)
- Vai trò: Alias tương thích ngược cho module hợp nhất cảnh báo té ngã camera với sinh hiệu đồng hồ BLE (`app.services.vitals.fall_watch_fusion`).
- Ai gọi / Nơi sử dụng: `mqtt_handlers.py`, unit tests (`test_fall_watch_fusion.py`) và các service nhập từ đường dẫn cũ.
- Luồng dữ liệu: Re-export tường minh các hằng số ngưỡng (`HR_HIGH`, `SPO2_LOW`, `WATCH_FRESH_SEC`...) và hàm `fuse_fall_with_watch`, `assess_watch`, `apply_to_alert`, đồng thời ánh xạ `sys.modules[__name__]` về module chính.
"""
import sys
from app.services.vitals import fall_watch_fusion as _impl
# Re-export tường minh để bộ kiểm tra kiểu tĩnh (Pyrefly/Pylance) nhận diện thuộc tính
from app.services.vitals.fall_watch_fusion import (
    BASELINE_WINDOW_SEC,
    DEFAULT_SENSOR_MATRIX_CONFIG,
    HIGH_FALL_DELAY_SEC,
    HIGH_IMPACT_FALL_DELAY_SEC,
    HR_DELTA_THRESHOLD,
    HR_HIGH,
    HR_LOW,
    SPO2_DROP_THRESHOLD,
    SPO2_LOW,
    WATCH_FRESH_SEC,
    apply_to_alert,
    assess_watch,
    evaluate_fall_matrix,
    fuse_acoustic_with_watch,
    fuse_fall_with_watch,
    get_sensor_matrix_config,
)

__all__ = [
    "BASELINE_WINDOW_SEC",
    "DEFAULT_SENSOR_MATRIX_CONFIG",
    "HIGH_FALL_DELAY_SEC",
    "HIGH_IMPACT_FALL_DELAY_SEC",
    "HR_DELTA_THRESHOLD",
    "HR_HIGH",
    "HR_LOW",
    "SPO2_DROP_THRESHOLD",
    "SPO2_LOW",
    "WATCH_FRESH_SEC",
    "apply_to_alert",
    "assess_watch",
    "evaluate_fall_matrix",
    "fuse_acoustic_with_watch",
    "fuse_fall_with_watch",
    "get_sensor_matrix_config",
]

sys.modules[__name__] = _impl
