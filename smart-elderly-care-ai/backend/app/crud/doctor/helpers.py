"""
TỔNG QUAN FILE: helpers.py (crud/doctor)
- Vai trò: Tập hợp các hàm phụ trợ dùng chung cho các mixin bác sĩ (chuẩn hóa ngày giờ UTC, kiểm tra độ tươi Smartband, gộp sinh hiệu Redis/DB, chuyển đổi đơn thuốc).
- Ai gọi / Nơi sử dụng: Các mixin trong `app/crud/doctor/` (`patients.py`, `prescriptions.py`, `analytics.py`) và re-export tại `crud_doctor.py`.
- Luồng dữ liệu: Nhận dữ liệu thô từ Redis cache / SQLAlchemy ORM model -> chuẩn hóa timestamp và chọn nguồn sinh hiệu mới nhất -> trả về tuple/schema sạch.
"""

from datetime import datetime, timedelta, timezone
import json
from typing import List, Optional, Dict, Any

import uuid
from uuid import UUID

from sqlalchemy import select, desc, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload, joinedload

from app.models.house import House, HouseMember
from app.models.elderly_profile import ElderlyProfile
from app.models.device import Device
from app.models.device_config import DeviceConfig
from app.models.vital_sign import VitalSign
from app.models.user import User
from app.models.prescription import Prescription
from app.crud.crud_elderly import crud_elderly, parse_valid_upcoming_appointment
from app.schemas.doctor import (
    DoctorPatientCard,
    DoctorPatientDetail,
    PrescriptionItem,
    PrescriptionCreate,
    PrescriptionUpdate,
    MedicationItemCreate,
    BatchPrescriptionCreate,
    DoctorMedicalRecordUpdate,
    DoctorVitalsAnalytics,
    ThresholdsUpdate,
)
from app.schemas.patient import MedicalCondition, PatientMedicalRecordUpdate


SMARTBAND_STALE_SECONDS = 180


def _parse_utc_dt(val: Any) -> Optional[datetime]:
    """Chuyển đổi chuỗi ISO hoặc đối tượng `datetime` bất kỳ sang `datetime` có múi giờ UTC (trả `None` nếu không hợp lệ)."""
    if not val:
        return None
    if isinstance(val, datetime):
        return val if val.tzinfo else val.replace(tzinfo=timezone.utc)
    if isinstance(val, str):
        # Bắt lỗi parse chuỗi thời gian ISO trong cache sinh hiệu và trả về None nếu định dạng không hợp lệ
        try:
            dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except Exception:
            return None
    return None


def _format_house_display_name(house: Optional[Any], elderly_name: Optional[str] = None) -> str:
    """Định dạng tên hộ gia đình hiển thị cho bác sĩ: ưu tiên tên tùy chỉnh, nếu là `'Nhà của tôi'` thì ghép theo tên chủ hộ hoặc bệnh nhân."""
    if house and getattr(house, "name", None) and house.name != "Nhà của tôi":
        return house.name
    owner = getattr(house, "owner", None) if house else None
    owner_name = getattr(owner, "full_name", None) if owner else None
    if owner_name and owner_name.strip():
        return f"Gia đình {owner_name.strip()}"
    if elderly_name and elderly_name.strip():
        return f"Gia đình {elderly_name.strip()}"
    return "Nhà riêng bệnh nhân"


def _is_smartband_fresh(band_device: Any, ts_val: Any, now_utc: datetime) -> tuple[bool, Optional[datetime]]:
    """Kiểm tra dữ liệu vòng đeo tay Smartband có còn tươi trong ngưỡng `SMARTBAND_STALE_SECONDS` hay không."""
    dt = _parse_utc_dt(ts_val) or _parse_utc_dt(getattr(band_device, "last_heartbeat", None))
    if not dt:
        return False, None
    diff_sec = abs((now_utc - dt).total_seconds())
    return diff_sec <= SMARTBAND_STALE_SECONDS, dt


def _extract_cache_utc_dt(cached_vs: Optional[Dict[str, Any]]) -> Optional[datetime]:
    """Trích xuất mốc thời gian UTC từ dict sinh hiệu lưu trong Redis cache (ưu tiên `time`, fallback `cached_at`)."""
    if not cached_vs:
        return None
    if cached_vs.get("time"):
        return _parse_utc_dt(cached_vs.get("time"))
    if cached_vs.get("cached_at") is not None:
        # Bắt lỗi ép kiểu timestamp số thực cached_at trong cache sinh hiệu để fallback sang chuỗi cached_at_iso
        try:
            return datetime.fromtimestamp(float(cached_vs["cached_at"]), tz=timezone.utc)
        except Exception:
            pass
    return _parse_utc_dt(cached_vs.get("cached_at_iso"))


def _merge_device_vitals(cached_vs: Optional[Dict[str, Any]], latest_vs: Any) -> tuple[Any, Any, Any, Optional[str], Any, Optional[str]]:
    """Gộp chỉ số sinh hiệu từ Redis cache và bản ghi `VitalSign` mới nhất trong DB, ưu tiên nguồn có timestamp mới hơn."""
    cache_dt = _extract_cache_utc_dt(cached_vs)
    db_dt = _parse_utc_dt(getattr(latest_vs, "time", None)) if latest_vs else None
    prefer_db = bool(latest_vs and (not cached_vs or (db_dt and (not cache_dt or db_dt >= cache_dt))))

    c_hr = cached_vs.get("heart_rate") if cached_vs else None
    c_spo2 = cached_vs.get("spo2") if cached_vs else None
    c_temp = (cached_vs.get("skin_temp_max") or cached_vs.get("temperature")) if cached_vs else None
    c_bp = (
        f"{cached_vs['bp_systolic']}/{cached_vs['bp_diastolic']} mmHg"
        if cached_vs and cached_vs.get("bp_systolic") is not None and cached_vs.get("bp_diastolic") is not None
        else None
    )

    d_hr = latest_vs.heart_rate if latest_vs else None
    d_spo2 = latest_vs.spo2 if latest_vs else None
    d_temp = latest_vs.skin_temp_max if latest_vs else None
    d_bp = (
        f"{latest_vs.bp_systolic}/{latest_vs.bp_diastolic} mmHg"
        if latest_vs and latest_vs.bp_systolic is not None and latest_vs.bp_diastolic is not None
        else None
    )

    if prefer_db:
        hr = d_hr if d_hr is not None else c_hr
        spo2 = d_spo2 if d_spo2 is not None else c_spo2
        temp = d_temp if d_temp is not None else c_temp
        bp_str = d_bp if d_bp is not None else c_bp
        ts_candidate = db_dt or cache_dt
        last_updated_str = db_dt.isoformat() if db_dt else (cached_vs.get("time") or cached_vs.get("cached_at_iso") if cached_vs else None)
    else:
        hr = c_hr if c_hr is not None else d_hr
        spo2 = c_spo2 if c_spo2 is not None else d_spo2
        temp = c_temp if c_temp is not None else d_temp
        bp_str = c_bp if c_bp is not None else d_bp
        ts_candidate = cache_dt or db_dt
        last_updated_str = (
            (cache_dt.isoformat() if cache_dt else None)
            or (db_dt.isoformat() if db_dt else None)
            or ("Vừa xong (Trực tuyến)" if cached_vs else None)
        )

    return hr, spo2, temp, bp_str, ts_candidate, last_updated_str


# In-memory store cho hồ sơ lâm sàng có thể chỉnh sửa của Bác sĩ
_CLINICAL_STORE: Dict[str, Dict[str, Any]] = {}


def _init_clinical_data(patient_id: str) -> Dict[str, Any]:
    """Khởi tạo cấu trúc từ điển dữ liệu lâm sàng rỗng mặc định cho một hồ sơ bệnh nhân."""
    return {
        "conditions": [],
        "drug_allergies": None,
        "food_allergies": None,
        "dietary_notes": None,
        "doctor_notes": None,
        "next_appointment": None,
        "blood_type": None,
        "height_cm": None,
        "weight_kg": None,
    }


def _prescription_model_to_item(rx: Prescription) -> PrescriptionItem:
    """Chuyển đổi bản ghi ORM `Prescription` sang schema phản hồi `PrescriptionItem` trả về cho Mobile/Web."""
    times = rx.schedule_times
    return PrescriptionItem(
        id=str(rx.id),
        patient_id=str(rx.patient_id),
        medication_name=rx.medication_name,
        dosage=rx.dosage,
        quantity=rx.quantity,
        frequency=rx.frequency or "Hàng ngày",
        schedule_times=times,
        instructions=rx.instructions or "",
        doctor_name=rx.doctor_name,
        diagnosis=rx.diagnosis,
        general_notes=rx.general_notes,
        start_date=rx.start_date.isoformat() if rx.start_date else None,
        end_date=rx.end_date.isoformat() if rx.end_date else None,
        status=rx.status or "ACTIVE",
        enable_speaker_reminder=rx.enable_speaker_reminder,
        created_at=rx.created_at.strftime("%Y-%m-%d %H:%M:%S") if rx.created_at else None,
    )


async def _resolve_elderly_id(
    db: AsyncSession, elderly_id_str: str, create_if_missing: bool = False
) -> Optional[uuid.UUID]:
    """Phân giải và xác thực chuỗi `elderly_id_str` thành UUID hồ sơ người cao tuổi tồn tại trong bảng `elderly_profiles`."""
    target_uuid = None
    # Bắt ValueError hoặc TypeError khi chuyển chuỗi định danh người cao tuổi sang UUID và trả None nếu không hợp lệ
    try:
        target_uuid = uuid.UUID(elderly_id_str)
    except (ValueError, TypeError):
        pass

    if target_uuid:
        res = await db.execute(select(ElderlyProfile.id).where(ElderlyProfile.id == target_uuid))
        if res.scalar_one_or_none():
            return target_uuid
        return None

    return None

