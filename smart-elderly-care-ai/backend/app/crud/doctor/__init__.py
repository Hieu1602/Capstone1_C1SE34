"""doctor package – CRUD & nghiệp vụ y khoa dành cho Bác sĩ gia đình."""

from app.crud.doctor.analytics import DoctorAnalyticsMixin
from app.crud.doctor.helpers import (
    SMARTBAND_STALE_SECONDS,
    _CLINICAL_STORE,
    _extract_cache_utc_dt,
    _format_house_display_name,
    _init_clinical_data,
    _is_smartband_fresh,
    _merge_device_vitals,
    _parse_utc_dt,
    _prescription_model_to_item,
    _resolve_elderly_id,
)
from app.crud.doctor.patients import DoctorPatientsMixin
from app.crud.doctor.prescriptions import DoctorPrescriptionsMixin


class CRUDDoctor(DoctorPatientsMixin, DoctorPrescriptionsMixin, DoctorAnalyticsMixin):
    """Lớp CRUD bác sĩ ghép từ các mixin bệnh nhân, đơn thuốc và phân tích."""


crud_doctor = CRUDDoctor()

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
