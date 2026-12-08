"""
TỔNG QUAN FILE: crud_doctor.py (crud)
- Vai trò: Facade re-export lớp `CRUDDoctor` và các helper lâm sàng từ gói `app.crud.doctor` để giữ tương thích đường dẫn import cũ.
- Ai gọi / Nơi sử dụng: Các REST endpoints bác sĩ (`doctor.py`) và dịch vụ đồng bộ dữ liệu bệnh nhân.
- Luồng dữ liệu: Không chứa logic riêng; chuyển tiếp import tới `app.crud.doctor` (`patients.py`, `prescriptions.py`, `analytics.py`, `helpers.py`).
"""

from app.crud.doctor import (
    SMARTBAND_STALE_SECONDS,
    _CLINICAL_STORE,
    CRUDDoctor,
    _extract_cache_utc_dt,
    _format_house_display_name,
    _init_clinical_data,
    _is_smartband_fresh,
    _merge_device_vitals,
    _parse_utc_dt,
    _prescription_model_to_item,
    _resolve_elderly_id,
    crud_doctor,
)

__all__ = [
    "CRUDDoctor",
    "crud_doctor",
    "SMARTBAND_STALE_SECONDS",
    "_CLINICAL_STORE",
    "_extract_cache_utc_dt",
    "_format_house_display_name",
    "_init_clinical_data",
    "_is_smartband_fresh",
    "_merge_device_vitals",
    "_parse_utc_dt",
    "_prescription_model_to_item",
    "_resolve_elderly_id",
]
