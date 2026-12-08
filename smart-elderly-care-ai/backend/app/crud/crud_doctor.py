"""
crud_doctor.py – Facade tương thích ngược; phần cài đặt đã tách sang app.crud.doctor.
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
