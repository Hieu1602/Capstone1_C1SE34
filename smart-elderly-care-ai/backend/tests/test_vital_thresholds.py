"""Kiểm thử dịch vụ áp dụng, chuẩn hóa và kiểm tra hợp lệ ngưỡng sinh hiệu (nhịp tim, SpO2)."""

from app.models.device_config import DeviceConfig
from app.services.vital_thresholds import (
    apply_thresholds,
    format_thresholds_summary,
    serialize_thresholds,
    validate_threshold_pairs,
)


# Tạo cấu hình ngưỡng sinh hiệu mặc định dùng chung cho các test case.
def _cfg() -> DeviceConfig:
    return DeviceConfig(hr_threshold_low=50, hr_threshold_high=120, spo2_threshold_low=90)


# Kiểm tra cập nhật một phần vẫn giữ nguyên ngưỡng cũ và định dạng chuỗi tóm tắt chính xác.
def test_partial_update_keeps_other_values_and_maps_pairs():
    cfg = _cfg()
    apply_thresholds(cfg, {"hr_threshold_high": 110, "spo2_threshold_low": 92})
    t = serialize_thresholds(cfg)
    assert t == {"hr_threshold_low": 50, "hr_threshold_high": 110, "spo2_threshold_low": 92}
    assert format_thresholds_summary(t) == "Nhịp tim: 50 - 110 bpm; SpO2 tối thiểu: 92%"


# Kiểm tra từ chối cặp ngưỡng đảo ngược (ngưỡng dưới lớn hơn ngưỡng trên).
def test_inverted_pair_is_rejected():
    cfg = _cfg()
    apply_thresholds(cfg, {"hr_threshold_low": 100, "hr_threshold_high": 90})
    assert validate_threshold_pairs(serialize_thresholds(cfg)) is not None
    assert validate_threshold_pairs(serialize_thresholds(_cfg())) is None


# Kiểm tra từ chối các giá trị ngưỡng nằm ngoài giới hạn sinh lý hợp lệ.
def test_out_of_physiological_bounds_is_rejected():
    assert validate_threshold_pairs({"hr_threshold_low": 30, "hr_threshold_high": 220, "spo2_threshold_low": 90}) is not None
    assert validate_threshold_pairs({"hr_threshold_low": 50, "hr_threshold_high": 120, "spo2_threshold_low": 70}) is not None
    assert validate_threshold_pairs({"hr_threshold_low": 40, "hr_threshold_high": 160, "spo2_threshold_low": 85}) is None
