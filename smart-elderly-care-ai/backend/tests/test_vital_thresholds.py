"""
TỔNG QUAN FILE:
- Vai trò: Kiểm thử dịch vụ quản lý ngưỡng cảnh báo sinh hiệu (nhịp tim tối thiểu/tối đa và SpO2 tối thiểu): cập nhật từng phần, chuẩn hóa dict, định dạng chuỗi tóm tắt và kiểm tra tính hợp lệ về logic lẫn giới hạn sinh lý.
- Đối tượng kiểm thử / Mock sử dụng: Kiểm thử trực tiếp 4 hàm `apply_thresholds`, `serialize_thresholds`, `format_thresholds_summary`, `validate_threshold_pairs` trên đối tượng model `DeviceConfig` khởi tạo trực tiếp qua helper `_cfg()` (không dùng CSDL hay mock).
- Các nhóm test case:
  1. Cập nhật một phần ngưỡng vẫn giữ nguyên các giá trị cũ còn lại và định dạng chuỗi tóm tắt đúng mẫu.
  2. Từ chối cặp ngưỡng nhịp tim bị đảo ngược (`hr_threshold_low > hr_threshold_high`).
  3. Từ chối các giá trị ngưỡng nhịp tim hoặc SpO2 vượt ngoài phạm vi sinh lý an toàn.
"""

from app.models.device_config import DeviceConfig
from app.services.vital_thresholds import (
    apply_thresholds,
    critical_hr_limits,
    format_thresholds_summary,
    serialize_thresholds,
    validate_threshold_pairs,
)


def _cfg() -> DeviceConfig:
    """Helper tạo cấu hình `DeviceConfig` mặc định (HR 50-120 bpm, SpO2 90%) dùng chung cho các test case."""
    # Khởi tạo cấu hình ngưỡng chuẩn trong bộ nhớ.
    return DeviceConfig(hr_threshold_low=50, hr_threshold_high=120, spo2_threshold_low=90)


def test_partial_update_keeps_other_values_and_maps_pairs():
    """Kiểm tra cập nhật một phần vẫn giữ nguyên giá trị ngưỡng cũ không gửi lên và định dạng chuỗi tóm tắt chính xác."""
    # Lấy cấu hình mặc định rồi chỉ cập nhật hr_threshold_high và spo2_threshold_low.
    cfg = _cfg()
    apply_thresholds(cfg, {"hr_threshold_high": 110, "spo2_threshold_low": 92})
    t = serialize_thresholds(cfg)
    # Khẳng định hr_threshold_low vẫn giữ 50 và chuỗi tóm tắt hiển thị đúng định dạng tiếng Việt.
    assert t == {"hr_threshold_low": 50, "hr_threshold_high": 110, "spo2_threshold_low": 92,
                 "hr_critical_margin_low": 5, "hr_critical_margin_high": 20}
    assert format_thresholds_summary(t) == (
        "Nhịp tim: 50 - 110 bpm; SpO2 tối thiểu: 92%; nhịp tim khẩn cấp: dưới 45 hoặc trên 130 bpm"
    )


def test_critical_margins_are_adjustable_within_safety_limits():
    """Kiểm tra khoảng cách khẩn cấp: mặc định giữ cách tính cũ, chỉnh được, nhưng không vượt sàn 40 / trần 140."""
    for low in range(40, 81):
        for high in range(90, 161):
            old = (max(40, min(45, low - 5)), min(high + 20, 140))
            assert critical_hr_limits(low, high) == old
            # Giá trị hiển thị trên form khi chưa chỉnh: bấm lưu lại không được làm đổi mức khẩn cấp.
            t = serialize_thresholds(DeviceConfig(hr_threshold_low=low, hr_threshold_high=high, spo2_threshold_low=90))
            assert validate_threshold_pairs(t) is None
            assert critical_hr_limits(low, high, t["hr_critical_margin_low"], t["hr_critical_margin_high"]) == old
    assert critical_hr_limits(60, 90, 10, 30) == (50, 120)
    assert critical_hr_limits(50, 120, 40, 40) == (40, 140)
    assert validate_threshold_pairs({"hr_critical_margin_high": 60}) is not None


def test_inverted_pair_is_rejected():
    """Kiểm tra hàm `validate_threshold_pairs` từ chối cặp ngưỡng đảo ngược (ngưỡng dưới lớn hơn ngưỡng trên)."""
    # Áp dụng cặp giá trị nghịch lý: nhịp tim tối thiểu 100 > tối đa 90.
    cfg = _cfg()
    apply_thresholds(cfg, {"hr_threshold_low": 100, "hr_threshold_high": 90})
    # Khẳng định cấu hình đảo ngược trả về thông báo lỗi (is not None), còn cấu hình mặc định hợp lệ (is None).
    assert validate_threshold_pairs(serialize_thresholds(cfg)) is not None
    assert validate_threshold_pairs(serialize_thresholds(_cfg())) is None


def test_out_of_physiological_bounds_is_rejected():
    """Kiểm tra từ chối các ngưỡng nhịp tim hoặc SpO2 nằm ngoài giới hạn sinh lý hợp lệ."""
    # Khẳng định HR quá thấp/cao (30..220) và SpO2 quá thấp (70%) bị trả về lỗi, còn bộ (40, 160, 85) hợp lệ (None).
    assert validate_threshold_pairs({"hr_threshold_low": 30, "hr_threshold_high": 220, "spo2_threshold_low": 90}) is not None
    assert validate_threshold_pairs({"hr_threshold_low": 50, "hr_threshold_high": 120, "spo2_threshold_low": 70}) is not None
    assert validate_threshold_pairs({"hr_threshold_low": 40, "hr_threshold_high": 160, "spo2_threshold_low": 85}) is None
