"""
crud_doctor.py – CRUD & nghiệp vụ y khoa dành cho Bác sĩ gia đình.
Vị trí: backend/app/crud/crud_doctor.py
"""

from datetime import datetime, timedelta, timezone
import json
from typing import List, Optional, Dict, Any

SMARTBAND_STALE_SECONDS = 180


# Chuyển đổi chuỗi hoặc datetime bất kỳ sang đối tượng datetime múi giờ UTC
def _parse_utc_dt(val: Any) -> Optional[datetime]:
    if not val:
        return None
    if isinstance(val, datetime):
        return val if val.tzinfo else val.replace(tzinfo=timezone.utc)
    if isinstance(val, str):
        try:
            dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except Exception:
            return None
    return None


def _format_house_display_name(house: Optional[Any], elderly_name: Optional[str] = None) -> str:
    """Hiển thị tên nhà: ưu tiên tên nhà tùy chỉnh; nếu vẫn là mặc định 'Nhà của tôi' thì lấy theo tên chủ hộ."""
    if house and getattr(house, "name", None) and house.name != "Nhà của tôi":
        return house.name
    owner = getattr(house, "owner", None) if house else None
    owner_name = getattr(owner, "full_name", None) if owner else None
    if owner_name and owner_name.strip():
        return f"Gia đình {owner_name.strip()}"
    if elderly_name and elderly_name.strip():
        return f"Gia đình {elderly_name.strip()}"
    return "Nhà riêng bệnh nhân"


# Kiểm tra dữ liệu vòng đeo thông minh có còn mới theo ngưỡng thời gian
def _is_smartband_fresh(band_device: Any, ts_val: Any, now_utc: datetime) -> tuple[bool, Optional[datetime]]:
    dt = _parse_utc_dt(ts_val) or _parse_utc_dt(getattr(band_device, "last_heartbeat", None))
    if not dt:
        return False, None
    diff_sec = abs((now_utc - dt).total_seconds())
    return diff_sec <= SMARTBAND_STALE_SECONDS, dt


# Trích xuất mốc thời gian UTC từ dữ liệu sinh hiệu lưu trong cache
def _extract_cache_utc_dt(cached_vs: Optional[Dict[str, Any]]) -> Optional[datetime]:
    if not cached_vs:
        return None
    if cached_vs.get("time"):
        return _parse_utc_dt(cached_vs.get("time"))
    if cached_vs.get("cached_at") is not None:
        try:
            return datetime.fromtimestamp(float(cached_vs["cached_at"]), tz=timezone.utc)
        except Exception:
            pass
    return _parse_utc_dt(cached_vs.get("cached_at_iso"))


def _merge_device_vitals(cached_vs: Optional[Dict[str, Any]], latest_vs: Any) -> tuple[Any, Any, Any, Optional[str], Any, Optional[str]]:
    """Kết hợp sinh hiệu từ Redis cache và bản ghi VitalSign mới nhất trong DB (ưu tiên nguồn mới hơn)."""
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


# In-memory store cho hồ sơ lâm sàng có thể chỉnh sửa của Bác sĩ
_CLINICAL_STORE: Dict[str, Dict[str, Any]] = {}


# Khởi tạo cấu trúc dữ liệu lâm sàng mặc định cho hồ sơ bệnh nhân
def _init_clinical_data(patient_id: str) -> Dict[str, Any]:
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


# Chuyển đổi model đơn thuốc thành schema PrescriptionItem trả về API
def _prescription_model_to_item(rx: Prescription) -> PrescriptionItem:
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


# Phân giải chuỗi định danh người cao tuổi thành UUID hợp lệ trong cơ sở dữ liệu
async def _resolve_elderly_id(
    db: AsyncSession, elderly_id_str: str, create_if_missing: bool = False
) -> Optional[uuid.UUID]:
    target_uuid = None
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


# Lớp CRUD phục vụ bác sĩ truy vấn bệnh nhân và quản lý thông tin lâm sàng
class CRUDDoctor:

    async def get_assigned_patients(
        self, db: AsyncSession, doctor_user: User
    ) -> List[DoctorPatientCard]:
        """
        Lấy danh sách tất cả người cao tuổi trong các căn nhà mà Bác sĩ được mời tham gia (house_members).
        Tích hợp Redis In-Memory Cache (độ trễ < 1ms), tự động làm mới sinh hiệu thời gian thực từ RAM.
        """
        from app.services.redis import redis_service

        # 0. Ưu tiên lấy nhanh từ Redis Cache (< 1ms)
        cached_cards_data = None
        try:
            cached_cards_data = await redis_service.get_cached_doctor_patients(str(doctor_user.id))
        except Exception:
            pass

        if cached_cards_data is not None:
            cached_cards: List[DoctorPatientCard] = []
            for item in cached_cards_data:
                if not item.get("is_online"):
                    item["heart_rate"] = None
                    item["spo2"] = None
                    item["skin_temp_max"] = None
                    item["blood_pressure"] = None
                    item["health_status"] = "NORMAL"
                    cached_cards.append(DoctorPatientCard(**item))
                    continue

                # Cập nhật nhanh sinh hiệu thời gian thực từ Redis RAM nếu thiết bị đang trực tuyến
                dev_id = item.get("device_id")
                if dev_id:
                    try:
                        latest_vs = await redis_service.get_latest_vitals(str(dev_id))
                        if latest_vs and latest_vs.get("bracelet_connected") is False:
                            item["is_online"] = False
                            item["heart_rate"] = None
                            item["spo2"] = None
                            item["skin_temp_max"] = None
                            item["blood_pressure"] = None
                            item["health_status"] = "NORMAL"
                        elif latest_vs:
                            if latest_vs.get("heart_rate"):
                                item["heart_rate"] = latest_vs["heart_rate"]
                            if latest_vs.get("spo2"):
                                item["spo2"] = latest_vs["spo2"]
                            temp_val = latest_vs.get("skin_temp_max") or latest_vs.get("temperature")
                            if temp_val:
                                item["skin_temp_max"] = temp_val
                            if latest_vs.get("bp_systolic") is not None and latest_vs.get("bp_diastolic") is not None:
                                item["blood_pressure"] = f"{latest_vs['bp_systolic']}/{latest_vs['bp_diastolic']} mmHg"
                            item["last_updated"] = "Vừa xong (Trực tuyến)"
                            hr_val = item.get("heart_rate")
                            spo2_val = item.get("spo2")
                            if (spo2_val is not None and spo2_val < 90) or (hr_val is not None and (hr_val > 120 or hr_val < 50)):
                                item["health_status"] = "DANGER"
                            elif (spo2_val is not None and spo2_val < 95) or (hr_val is not None and (hr_val > 100 or hr_val < 55)):
                                item["health_status"] = "WARNING"
                    except Exception:
                        pass
                cached_cards.append(DoctorPatientCard(**item))
            return cached_cards

        # 1. Tối ưu: Lấy danh sách ID căn nhà trong 1 truy vấn duy nhất (Union / OR)
        house_stmt = (
            select(House.id)
            .outerjoin(
                HouseMember,
                (HouseMember.house_id == House.id)
                & (HouseMember.user_id == doctor_user.id)
                & (HouseMember.status == "ACTIVE"),
            )
            .where(
                or_(
                    House.owner_id == doctor_user.id,
                    HouseMember.id.isnot(None),
                )
            )
            .distinct()
        )
        h_res = await db.execute(house_stmt)
        house_ids = list(h_res.scalars().all())

        if not house_ids:
            return []

        # 2. Truy vấn nối (joinedload / selectinload) nạp đồng thời ElderlyProfiles, Houses và Devices
        query = (
            select(ElderlyProfile)
            .where(ElderlyProfile.house_id.in_(house_ids))
            .options(
                joinedload(ElderlyProfile.house).joinedload(House.owner),
                selectinload(ElderlyProfile.devices),
            )
            .order_by(ElderlyProfile.created_at.asc())
        )

        profiles_res = await db.execute(query)
        profiles = list(profiles_res.scalars().all())

        if not profiles:
            return []

        # 3. Thu thập thiết bị vòng đeo của tất cả bệnh nhân để khử triệt để N+1 Queries
        elderly_band_map: Dict[uuid.UUID, Any] = {}
        all_band_device_ids: List[uuid.UUID] = []

        for ep in profiles:
            if not ep.full_name or not ep.full_name.strip():
                continue
            band = None
            if ep.devices:
                for d in ep.devices:
                    if d.device_type == "SMARTBAND":
                        band = d
                        break
                if not band and ep.devices:
                    band = ep.devices[0]
            if band:
                elderly_band_map[ep.id] = band
                all_band_device_ids.append(band.id)

        # 4. Tối ưu N+1: Tải chỉ số sinh hiệu mới nhất cho TẤT CẢ thiết bị trong 1 truy vấn duy nhất (DISTINCT ON)
        latest_vitals_map: Dict[uuid.UUID, VitalSign] = {}
        if all_band_device_ids:
            vs_query = (
                select(VitalSign)
                .where(VitalSign.device_id.in_(all_band_device_ids))
                .distinct(VitalSign.device_id)
                .order_by(VitalSign.device_id, desc(VitalSign.time))
            )
            vs_res = await db.execute(vs_query)
            for vs in vs_res.scalars().all():
                latest_vitals_map[vs.device_id] = vs

        # 5. Tối ưu N+1: Tải cảnh báo / sự cố chưa xử lý cho TẤT CẢ thiết bị trong 1 truy vấn duy nhất
        from app.models.incident import Incident
        active_incidents_map: Dict[uuid.UUID, Incident] = {}
        if all_band_device_ids:
            inc_query = (
                select(Incident)
                .where(
                    Incident.device_id.in_(all_band_device_ids),
                    Incident.is_acknowledged == False,
                )
                .distinct(Incident.device_id)
                .order_by(Incident.device_id, desc(Incident.created_at))
            )
            inc_res = await db.execute(inc_query)
            for inc in inc_res.scalars().all():
                active_incidents_map[inc.device_id] = inc

        cards: List[DoctorPatientCard] = []

        for ep in profiles:
            if not ep.full_name or not ep.full_name.strip():
                continue

            h = ep.house
            band_device = elderly_band_map.get(ep.id)

            hr = None
            spo2 = None
            temp = None
            bp_str = None
            health_status = "NORMAL"
            last_updated_str = None
            is_smartband_online = False
            now_utc = datetime.now(timezone.utc)

            if band_device:
                # Ưu tiên lấy nhanh từ Redis Cache nếu có
                cached_vitals = None
                try:
                    cached_vitals = await redis_service.get_latest_vitals(str(band_device.id))
                    dev_code = getattr(band_device, 'device_id', None)
                    if not cached_vitals and dev_code:
                        cached_vitals = await redis_service.get_latest_vitals(str(dev_code))
                except Exception:
                    pass

                latest_vs = latest_vitals_map.get(band_device.id)
                hr, spo2, temp, bp_str, ts_candidate, last_updated_str = _merge_device_vitals(cached_vitals, latest_vs)

                # Cập nhật ngầm vào Redis Cache nếu Redis chưa có và DB có dữ liệu thực
                if not cached_vitals and latest_vs:
                    try:
                        await redis_service.set_latest_vitals(str(band_device.id), {
                            "heart_rate": hr,
                            "spo2": spo2,
                            "skin_temp_max": temp,
                            "bp_systolic": latest_vs.bp_systolic,
                            "bp_diastolic": latest_vs.bp_diastolic,
                            "cached_at_iso": latest_vs.time.isoformat() if latest_vs.time else None,
                        })
                    except Exception:
                        pass

                # Single Source of Truth: Smartband chỉ Online khi thiết bị không bị ngắt kết nối BLE VÀ dữ liệu mới <= 45 giây
                is_fresh, latest_dt = _is_smartband_fresh(band_device, ts_candidate, now_utc)
                cache_connected_ok = True
                if cached_vitals and cached_vitals.get("bracelet_connected") is False:
                    cache_connected_ok = False
                is_smartband_online = bool(band_device.is_online and is_fresh and cache_connected_ok)

                if not is_smartband_online:
                    hr = None
                    spo2 = None
                    temp = None
                    bp_str = None
                    if latest_dt:
                        last_updated_str = latest_dt.isoformat()

                # Chỉ gắn trạng thái cảnh báo sinh hiệu khi Smartband đang trực tuyến (tránh báo nguy cấp giả khi ngoại tuyến/chưa có dữ liệu)
                if is_smartband_online:
                    active_inc = active_incidents_map.get(band_device.id)
                    if active_inc and (active_inc.alert_level == "CRITICAL" or "FALL" in (active_inc.alert_type or "").upper()):
                        health_status = "DANGER"

            # Đánh giá ngưỡng an toàn y khoa (chỉ đánh giá khi Smartband đang online và có số liệu thực)
            if health_status != "DANGER" and is_smartband_online:
                if (spo2 is not None and spo2 < 90) or (hr is not None and (hr > 120 or hr < 50)):
                    health_status = "DANGER"
                elif (spo2 is not None and spo2 < 95) or (hr is not None and (hr > 100 or hr < 55)):
                    health_status = "WARNING"

            birth_year_val = ep.birth_year or 0
            age_val = (datetime.now().year - ep.birth_year) if ep.birth_year else 0
            gender_val = "Nam" if (ep.gender or "").upper() == "MALE" else ("Nữ" if (ep.gender or "").upper() == "FEMALE" else "")

            h_name_display = _format_house_display_name(h, ep.full_name)
            h_address = h.address if h else ""
            h_id_str = str(h.id) if h else ""

            cards.append(
                DoctorPatientCard(
                    id=str(ep.id),
                    name=ep.full_name,
                    birth_year=birth_year_val,
                    age=age_val,
                    gender=gender_val,
                    house_id=h_id_str,
                    house_name=h_name_display,
                    house_address=h_address,
                    medical_history=ep.medical_history or "",
                    emergency_contact_phone=ep.emergency_contact_phone or "0905123456",
                    avatar_url=ep.avatar_url,
                    has_face_enrolled=bool(ep.face_embedding),
                    device_id=band_device.device_id if band_device else "",
                    device_name=band_device.name if band_device else None,
                    is_online=is_smartband_online,
                    battery_level=getattr(band_device, 'battery_level', 92) if (band_device and is_smartband_online) else None,
                    heart_rate=hr,
                    spo2=spo2,
                    skin_temp_max=temp,
                    blood_pressure=bp_str,
                    blood_type=ep.blood_type or "A+",
                    bmi=round(ep.weight_kg / ((ep.height_cm / 100) ** 2), 1) if (ep.weight_kg and ep.height_cm and ep.height_cm > 0) else None,
                    health_status=health_status,
                    last_updated=last_updated_str or "Chưa có dữ liệu",
                )
            )

        # Lưu danh sách bệnh nhân vào Redis Cache ngắn hạn (TTL = 5 giây) để đảm bảo trạng thái Online/Offline luôn real-time
        try:
            from app.services.redis import redis_service
            serialized_cards = [c.model_dump() for c in cards]
            await redis_service.set_cached_doctor_patients(str(doctor_user.id), serialized_cards, ttl=5)
        except Exception:
            pass

        return cards

    async def get_patient_detail(
        self, db: AsyncSession, elderly_id_or_serial: str
    ) -> DoctorPatientDetail:
        """Lấy chi tiết hồ sơ bệnh nhân cho Bác sĩ."""
        med_record = await crud_elderly.get_medical_record(db, elderly_id_or_serial)
        prescriptions = await self.get_prescriptions_db(db, elderly_id_or_serial)

        # Khởi tạo dữ liệu lâm sàng riêng của bác sĩ nếu chưa có
        if elderly_id_or_serial not in _CLINICAL_STORE:
            _CLINICAL_STORE[elderly_id_or_serial] = _init_clinical_data(elderly_id_or_serial)
        clinical = _CLINICAL_STORE[elderly_id_or_serial]

        # Tìm hồ sơ trong DB
        elderly = None
        try:
            val_uuid = UUID(elderly_id_or_serial)
            res = await db.execute(
                select(ElderlyProfile)
                .options(joinedload(ElderlyProfile.house).joinedload(House.owner), selectinload(ElderlyProfile.devices))
                .where(ElderlyProfile.id == val_uuid)
            )
            elderly = res.scalar_one_or_none()
        except (ValueError, TypeError):
            pass

        if not elderly:
            res = await db.execute(
                select(ElderlyProfile)
                .options(joinedload(ElderlyProfile.house).joinedload(House.owner), selectinload(ElderlyProfile.devices))
                .limit(1)
            )
            elderly = res.scalar_one_or_none()

        house_id = str(elderly.house_id) if elderly and elderly.house_id else ""
        house_name = _format_house_display_name(
            elderly.house if elderly else None,
            elderly.full_name if elderly else None,
        )
        house_address = elderly.house.address if elderly and elderly.house else ""

        # Lấy thiết bị và sinh hiệu mới nhất nếu có
        band_device = None
        if elderly and elderly.devices:
            for d in elderly.devices:
                if d.device_type == "SMARTBAND":
                    band_device = d
                    break
            if not band_device and elderly.devices:
                band_device = elderly.devices[0]

        hr = None
        spo2 = None
        temp = None
        bp_str = None
        health_status = "NORMAL"
        last_updated_str = None

        live_steps = None
        live_activity = None
        is_smartband_online = False
        now_utc = datetime.now(timezone.utc)
        cached_vs = None  # init trước if band_device để Pyrefly không báo uninitialized
        if band_device:
            from app.services.redis import redis_service
            cached_vs = None
            try:
                cached_vs = await redis_service.get_latest_vitals(str(band_device.id))
                if not cached_vs and band_device.device_id:
                    cached_vs = await redis_service.get_latest_vitals(band_device.device_id)
            except Exception:
                pass

            vs_res = await db.execute(
                select(VitalSign)
                .where(VitalSign.device_id == band_device.id)
                .order_by(desc(VitalSign.time))
                .limit(1)
            )
            latest_vs = vs_res.scalar_one_or_none()

            hr, spo2, temp, bp_str, ts_candidate, last_updated_str = _merge_device_vitals(cached_vs, latest_vs)

            is_fresh, latest_dt = _is_smartband_fresh(band_device, ts_candidate, now_utc)
            cache_connected_ok = True
            if cached_vs and cached_vs.get("bracelet_connected") is False:
                cache_connected_ok = False
            is_smartband_online = band_device.is_online and is_fresh and cache_connected_ok

            if not is_smartband_online:
                hr = None
                spo2 = None
                temp = None
                bp_str = None
                if latest_dt:
                    last_updated_str = latest_dt.isoformat()

        if is_smartband_online and band_device and cached_vs:
            raw_p = cached_vs.get("raw_payload") if isinstance(cached_vs.get("raw_payload"), dict) else {}
            live_steps = cached_vs.get("steps") if cached_vs.get("steps") is not None else raw_p.get("steps")
            live_activity = (
                cached_vs.get("activity_state")
                or cached_vs.get("activity")
                or raw_p.get("activity_state")
            )

        if is_smartband_online:
            if (spo2 is not None and spo2 < 90) or (hr is not None and (hr > 120 or hr < 50)):
                health_status = "DANGER"
            elif (spo2 is not None and spo2 < 95) or (hr is not None and (hr > 100 or hr < 55)):
                health_status = "WARNING"

        height = (
            elderly.height_cm
            if (elderly and elderly.height_cm)
            else (med_record.height_cm or clinical.get("height_cm"))
        )
        weight = (
            elderly.weight_kg
            if (elderly and elderly.weight_kg)
            else (med_record.weight_kg or clinical.get("weight_kg"))
        )
        bmi = None
        if height and weight and height > 0:
            bmi = round(weight / ((height / 100) ** 2), 1)
        elif getattr(med_record, "bmi", None):
            bmi = float(med_record.bmi)

        # Đồng bộ nguồn dữ liệu chuẩn từ DB ElderlyProfile -> med_record -> clinical
        resolved_conditions = med_record.conditions if med_record.conditions else clinical.get("conditions", [])
        resolved_drug_allergies = (
            elderly.drug_allergies
            if (elderly and elderly.drug_allergies is not None)
            else (med_record.drug_allergies or clinical.get("drug_allergies"))
        )
        resolved_food_allergies = (
            elderly.food_allergies
            if (elderly and elderly.food_allergies is not None)
            else (med_record.food_allergies or clinical.get("food_allergies"))
        )
        resolved_dietary_notes = (
            elderly.dietary_notes
            if (elderly and elderly.dietary_notes is not None)
            else (med_record.dietary_notes or clinical.get("dietary_notes"))
        )
        resolved_blood_type = (
            elderly.blood_type
            if (elderly and elderly.blood_type)
            else (med_record.blood_type or clinical.get("blood_type"))
        )

        # Đọc cấu hình ngưỡng sinh hiệu hiện hành (ưu tiên DeviceConfig trong PostgreSQL, fallback _CLINICAL_STORE)
        cfg_hr_low = clinical.get("hr_threshold_low") if clinical.get("hr_threshold_low") is not None else 50
        cfg_hr_high = clinical.get("hr_threshold_high") if clinical.get("hr_threshold_high") is not None else 120
        cfg_spo2_low = clinical.get("spo2_threshold_low") if clinical.get("spo2_threshold_low") is not None else 90
        cfg_device_id = band_device.id if band_device else None
        if not cfg_device_id and elderly and elderly.house_id:
            dev_res = await db.execute(select(Device.id).where(Device.house_id == elderly.house_id).limit(1))
            cfg_device_id = dev_res.scalar_one_or_none()
        if cfg_device_id:
            cfg_res = await db.execute(select(DeviceConfig).where(DeviceConfig.device_id == cfg_device_id))
            d_cfg = cfg_res.scalar_one_or_none()
            if d_cfg:
                cfg_hr_low = d_cfg.hr_threshold_low
                cfg_hr_high = d_cfg.hr_threshold_high
                cfg_spo2_low = d_cfg.spo2_threshold_low

        return DoctorPatientDetail(
            id=med_record.id,
            name=med_record.name,
            birth_year=int(med_record.birth_year) if med_record.birth_year.isdigit() else 1948,
            age=med_record.age,
            gender=med_record.gender,
            house_id=house_id,
            house_name=house_name,
            house_address=house_address,
            medical_history=(elderly.medical_history or "") if elderly else "",
            emergency_contact_phone=(elderly.emergency_contact_phone or "0905123456") if elderly else "0905123456",
            avatar_url=med_record.avatar_url or (elderly.avatar_url if elderly else None),
            has_face_enrolled=bool(elderly.face_embedding if elderly else med_record.has_face_enrolled),
            device_id=band_device.device_id if band_device else "",
            device_name=band_device.name if band_device else None,
            is_online=is_smartband_online,
            battery_level=band_device.battery_level if (band_device and is_smartband_online) else None,
            heart_rate=hr,
            spo2=spo2,
            skin_temp_max=temp,
            blood_pressure=bp_str,
            health_status=health_status,
            last_updated=last_updated_str or "Chưa có dữ liệu",
            steps=live_steps,
            activity_state=live_activity,
            conditions=resolved_conditions,
            drug_allergies=resolved_drug_allergies,
            food_allergies=resolved_food_allergies,
            dietary_notes=resolved_dietary_notes,
            doctor_notes=clinical.get("doctor_notes"),
            blood_type=resolved_blood_type,
            height_cm=height,
            weight_kg=weight,
            bmi=bmi,
            next_appointment=(
                med_record.next_appointment
                or parse_valid_upcoming_appointment(clinical.get("next_appointment"))
            ),
            prescriptions_count=len(prescriptions),
            hr_threshold_low=cfg_hr_low,
            hr_threshold_high=cfg_hr_high,
            spo2_threshold_low=cfg_spo2_low,
        )

    async def get_prescriptions_db(self, db: AsyncSession, elderly_id: str) -> List[PrescriptionItem]:
        """Lấy danh sách đơn thuốc từ PostgreSQL theo ID người cao tuổi."""
        patient_uuid = await _resolve_elderly_id(db, elderly_id, create_if_missing=False)
        if not patient_uuid:
            return []
        res = await db.execute(
            select(Prescription)
            .where(Prescription.patient_id == patient_uuid)
            .order_by(desc(Prescription.created_at))
        )
        prescriptions = res.scalars().all()
        from app.services.prescription_policy import family_added_map

        fam = await family_added_map(db, prescriptions)
        items = [_prescription_model_to_item(rx) for rx in prescriptions]
        for it in items:
            it.is_family_added = fam.get(it.id, False)
        return items

    async def add_prescription_db(
        self,
        db: AsyncSession,
        elderly_id: str,
        obj_in: PrescriptionCreate,
        doctor_name: Optional[str] = None,
        doctor_id: Optional[uuid.UUID] = None,
    ) -> PrescriptionItem:
        """Bác sĩ kê một đơn thuốc mới và lưu vào PostgreSQL."""
        patient_uuid = await _resolve_elderly_id(db, elderly_id, create_if_missing=True)
        start_dt = obj_in.start_date or datetime.now(timezone.utc)
        new_rx = Prescription(
            patient_id=patient_uuid,
            doctor_id=doctor_id,
            doctor_name=doctor_name,
            diagnosis=obj_in.diagnosis or "Đơn thuốc điều trị",
            general_notes=obj_in.general_notes,
            medication_name=obj_in.medication_name,
            dosage=obj_in.dosage,
            quantity=obj_in.quantity,
            frequency=obj_in.frequency or "Hàng ngày",
            schedule_times_json=json.dumps(obj_in.schedule_times or ["08:00"]),
            instructions=obj_in.instructions or "",
            start_date=start_dt,
            end_date=obj_in.end_date,
            status="ACTIVE",
            enable_speaker_reminder=obj_in.enable_speaker_reminder,
        )
        db.add(new_rx)
        await db.commit()
        await db.refresh(new_rx)

        item = _prescription_model_to_item(new_rx)

        await self._notify_family_prescription(
            db=db,
            patient_uuid=patient_uuid,
            doctor_name=doctor_name or "Bác sĩ phụ trách",
            med_summary=f"{obj_in.medication_name} ({obj_in.dosage})",
            diagnosis=obj_in.diagnosis,
        )
        return item

    async def _notify_family_prescription(
        self,
        db: AsyncSession,
        patient_uuid: Optional[uuid.UUID],
        doctor_name: str,
        med_summary: str,
        diagnosis: Optional[str] = None,
        alert_type: str = "PRESCRIPTION_CREATED",
        notif_title: str = "💊 Đơn thuốc & Lịch uống thuốc mới",
        custom_message: Optional[str] = None,
        extra_notes: Optional[str] = None,
    ) -> None:
        """Tạo Incident, phát WebSocket và bắn FCM thông báo đơn thuốc lên thanh thông báo của chủ nhà & gia đình."""
        if not patient_uuid:
            return
        try:
            from app.models.incident import Incident
            from app.api.websockets.vitals_ws import alert_clients
            from app.services.notification.appointment_notify import send_appointment_fcm
            from app.services.redis import redis_service

            eld = await db.get(ElderlyProfile, patient_uuid)
            if not eld:
                return
            patient_name = eld.full_name or "người cao tuổi"
            house_id = eld.house_id

            dev_stmt = (
                select(Device.id).where(Device.house_id == house_id).limit(1)
                if house_id
                else select(Device.id).limit(1)
            )
            device_id = (await db.execute(dev_stmt)).scalar_one_or_none() or (
                await db.execute(select(Device.id).limit(1))
            ).scalar_one_or_none()

            diag_str = f" điều trị '{diagnosis}'" if diagnosis else ""
            notif_msg = custom_message or (
                f"💊 {doctor_name} đã kê đơn thuốc mới{diag_str} cho cụ {patient_name}: {med_summary}. Lịch nhắc uống thuốc đã được đồng bộ."
            )
            notes_str = f"PATIENT:{patient_uuid}|{alert_type}"
            if extra_notes:
                notes_str = f"{notes_str}|{extra_notes}"

            new_incident = None
            if device_id:
                new_incident = Incident(
                    device_id=device_id,
                    alert_type=alert_type,
                    alert_level="LOW",
                    message=notif_msg,
                    is_acknowledged=False,
                    notes=notes_str,
                )
                db.add(new_incident)
                await db.commit()
                await db.refresh(new_incident)
                try:
                    await redis_service.invalidate_incidents_cache()
                except Exception:
                    pass

            ws_payload = json.dumps({
                "type": "ALERT_NEW",
                "alert_type": alert_type,
                "data": {
                    "id": str(new_incident.id) if new_incident else f"inc-rx-{uuid.uuid4().hex[:8]}",
                    "device_id": str(device_id) if device_id else None,
                    "house_id": str(house_id) if house_id else None,
                    "alert_type": alert_type,
                    "alert_level": "LOW",
                    "message": notif_msg,
                    "notes": notes_str,
                    "patient_id": str(patient_uuid),
                    "elderly_id": str(patient_uuid),
                    "created_at": new_incident.created_at.isoformat() if (new_incident and new_incident.created_at) else None,
                }
            }, ensure_ascii=False)
            for client_ws in list(alert_clients):
                try:
                    await client_ws.send_text(ws_payload)
                except Exception:
                    if client_ws in alert_clients:
                        alert_clients.remove(client_ws)

            if house_id:
                await send_appointment_fcm(
                    db=db,
                    target_house_id=house_id,
                    doctor_id=None,
                    title=notif_title,
                    body=notif_msg,
                    data={
                        "incident_id": str(new_incident.id) if new_incident else "",
                        "type": alert_type,
                        "alert_type": alert_type,
                        "patient_id": str(patient_uuid),
                        "notes": notes_str,
                    },
                )
        except Exception:
            pass

    async def add_batch_prescriptions_db(
        self,
        db: AsyncSession,
        elderly_id: str,
        batch: BatchPrescriptionCreate,
        doctor_name: Optional[str] = None,
        doctor_id: Optional[uuid.UUID] = None,
    ) -> List[PrescriptionItem]:
        """Bác sĩ kê một đơn gồm nhiều loại thuốc và lưu vào PostgreSQL."""
        patient_uuid = await _resolve_elderly_id(db, elderly_id, create_if_missing=False)
        if not patient_uuid:
            return []
        start_dt = batch.start_date or datetime.now(timezone.utc)
        end_dt = batch.end_date
        created_items: List[PrescriptionItem] = []

        for med in batch.medications:
            note = med.instructions or ""
            if batch.general_notes:
                note = f"{note} (Dặn dò: {batch.general_notes})".strip() if note else f"Dặn dò: {batch.general_notes}"
            new_rx = Prescription(
                patient_id=patient_uuid,
                doctor_id=doctor_id,
                doctor_name=doctor_name,
                diagnosis=batch.diagnosis or "Đơn thuốc điều trị",
                general_notes=batch.general_notes,
                medication_name=med.medication_name,
                dosage=med.dosage,
                quantity=med.quantity,
                frequency=med.frequency or "Hàng ngày",
                schedule_times_json=json.dumps(med.schedule_times or ["08:00"]),
                instructions=note,
                start_date=start_dt,
                end_date=end_dt,
                status="ACTIVE",
                enable_speaker_reminder=batch.enable_speaker_reminder,
            )
            db.add(new_rx)
            await db.flush()
            await db.refresh(new_rx)
            item = _prescription_model_to_item(new_rx)
            created_items.append(item)

        await db.commit()

        med_names = ", ".join(f"{m.medication_name} ({m.dosage})" for m in batch.medications[:3])
        if len(batch.medications) > 3:
            med_names += f" và {len(batch.medications) - 3} thuốc khác"
        await self._notify_family_prescription(
            db=db,
            patient_uuid=patient_uuid,
            doctor_name=doctor_name or "Bác sĩ phụ trách",
            med_summary=med_names,
            diagnosis=batch.diagnosis,
        )
        return created_items

    async def _sync_prescription_change(
        self,
        patient_uuid: uuid.UUID,
        rx_uuid: uuid.UUID,
        event_type: str,
        updated_rx: Optional[Prescription] = None,
        redis: Any = None,
    ) -> None:
        """Dọn/cập nhật cache nhắc uống thuốc hôm nay trong Redis và phát WebSocket đồng bộ."""
        from datetime import timedelta
        from app.api.websockets.vitals_ws import alert_clients
        from app.services.redis import redis_service

        try:
            r = redis or await redis_service._client()
            if r is not None:
                vn_today = (datetime.now(timezone.utc) + timedelta(hours=7)).strftime("%Y-%m-%d")
                redis_key = f"reminders:{patient_uuid}:{vn_today}"
                raw_data = await r.get(redis_key)
                if raw_data:
                    parsed = json.loads(raw_data)
                    if isinstance(parsed, dict) and isinstance(parsed.get("medications"), list):
                        prefix = f"rx-med-{rx_uuid}-"
                        if event_type == "PRESCRIPTION_DELETED" or (updated_rx and updated_rx.status != "ACTIVE"):
                            parsed["medications"] = [
                                m for m in parsed["medications"] if not str(m.get("id", "")).startswith(prefix)
                            ]
                        elif updated_rx is not None:
                            valid_times = updated_rx.schedule_times or ["08:00"]
                            valid_ids = {f"{prefix}{t.replace(':', '')}" for t in valid_times}
                            next_meds = []
                            for m in parsed["medications"]:
                                m_id = str(m.get("id", ""))
                                if not m_id.startswith(prefix):
                                    next_meds.append(m)
                                elif m_id in valid_ids:
                                    m["name"] = updated_rx.medication_name
                                    m["dose"] = updated_rx.dosage
                                    m["instructions"] = updated_rx.instructions or ""
                                    m["enable_speaker_reminder"] = updated_rx.enable_speaker_reminder
                                    next_meds.append(m)
                            parsed["medications"] = next_meds
                        await r.set(redis_key, json.dumps(parsed), ex=7 * 86400)
        except Exception:
            pass

        ws_payload = json.dumps({
            "type": event_type,
            "alert_type": event_type,
            "data": {
                "patient_id": str(patient_uuid),
                "rx_id": str(rx_uuid),
                "alert_type": event_type,
            },
        })
        for client_ws in list(alert_clients):
            try:
                await client_ws.send_text(ws_payload)
            except Exception:
                if client_ws in alert_clients:
                    alert_clients.remove(client_ws)

    async def update_prescription_db(
        self,
        db: AsyncSession,
        elderly_id: str,
        rx_id: str,
        obj_in: PrescriptionUpdate,
        redis: Any = None,
    ) -> Optional[PrescriptionItem]:
        """Cập nhật đơn thuốc hiện có trong PostgreSQL."""
        patient_uuid = await _resolve_elderly_id(db, elderly_id, create_if_missing=False)
        if not patient_uuid:
            return None
        try:
            rx_uuid = uuid.UUID(rx_id)
        except (ValueError, TypeError):
            return None

        res = await db.execute(
            select(Prescription).where(
                Prescription.id == rx_uuid,
                Prescription.patient_id == patient_uuid,
            )
        )
        rx = res.scalar_one_or_none()

        if rx and rx.patient_id == patient_uuid:
            changes: List[str] = []
            changed_fields: List[str] = []
            old_times = json.loads(rx.schedule_times_json) if rx.schedule_times_json else []

            if obj_in.diagnosis is not None and obj_in.diagnosis.strip() != (rx.diagnosis or "").strip():
                changes.append(f"Tên đơn: '{rx.diagnosis or 'Đơn thuốc'}' → '{obj_in.diagnosis.strip()}'")
                changed_fields.append("diagnosis")
            if obj_in.medication_name is not None and obj_in.medication_name.strip() != (rx.medication_name or "").strip():
                changes.append(f"Tên thuốc: '{rx.medication_name}' → '{obj_in.medication_name.strip()}'")
                changed_fields.append("medication_name")
            if obj_in.dosage is not None and obj_in.dosage.strip() != (rx.dosage or "").strip():
                changes.append(f"Liều: {rx.dosage} → {obj_in.dosage.strip()}")
                changed_fields.append("dosage")
            if obj_in.quantity is not None and obj_in.quantity.strip() != (rx.quantity or "").strip():
                changes.append(f"Tổng: {rx.quantity or '—'} → {obj_in.quantity.strip()}")
                changed_fields.append("quantity")
            if obj_in.frequency is not None and obj_in.frequency.strip() != (rx.frequency or "").strip():
                changes.append(f"Tần suất: {rx.frequency} → {obj_in.frequency.strip()}")
                changed_fields.append("frequency")
            if obj_in.schedule_times is not None and sorted(obj_in.schedule_times) != sorted(old_times):
                changes.append(f"Giờ uống: {', '.join(old_times) or '—'} → {', '.join(obj_in.schedule_times)}")
                changed_fields.append("schedule_times")
            if obj_in.instructions is not None and obj_in.instructions.strip() != (rx.instructions or "").strip():
                changes.append("Cách dùng / Dặn dò đã cập nhật")
                changed_fields.append("instructions")
            if (obj_in.start_date is not None and obj_in.start_date != rx.start_date) or (
                obj_in.end_date is not None and obj_in.end_date != rx.end_date
            ):
                changes.append("Thời gian dùng thuốc đã cập nhật")
                changed_fields.append("dates")
            if (
                obj_in.enable_speaker_reminder is not None
                and obj_in.enable_speaker_reminder != rx.enable_speaker_reminder
            ):
                changes.append(f"Loa nhắc: {'Bật' if obj_in.enable_speaker_reminder else 'Tắt'}")
                changed_fields.append("speaker")

            if obj_in.medication_name is not None:
                rx.medication_name = obj_in.medication_name
            if obj_in.dosage is not None:
                rx.dosage = obj_in.dosage
            if obj_in.quantity is not None:
                rx.quantity = obj_in.quantity
            if obj_in.frequency is not None:
                rx.frequency = obj_in.frequency
            if obj_in.schedule_times is not None:
                rx.schedule_times_json = json.dumps(obj_in.schedule_times)
            if obj_in.instructions is not None:
                rx.instructions = obj_in.instructions
            if obj_in.diagnosis is not None:
                rx.diagnosis = obj_in.diagnosis
            if obj_in.general_notes is not None:
                rx.general_notes = obj_in.general_notes
            if obj_in.start_date is not None:
                rx.start_date = obj_in.start_date
            if obj_in.end_date is not None:
                rx.end_date = obj_in.end_date
            if obj_in.status is not None:
                rx.status = obj_in.status
            if obj_in.enable_speaker_reminder is not None:
                rx.enable_speaker_reminder = obj_in.enable_speaker_reminder
            await db.commit()
            await db.refresh(rx)
            await self._sync_prescription_change(
                patient_uuid, rx.id, "PRESCRIPTION_UPDATED", updated_rx=rx, redis=redis
            )
            if changes:
                is_order_only = all(f in ("diagnosis", "instructions", "dates") for f in changed_fields)
                diag_label = (rx.diagnosis or "Đơn thuốc điều trị").strip()
                should_notify = True
                if is_order_only:
                    redis_dedup_key = f"rx_update_notif:{patient_uuid}:{diag_label}"
                    try:
                        from app.services.redis import redis_service
                        r = redis or await redis_service._client()
                        if r is not None:
                            acquired = await r.set(redis_dedup_key, "1", ex=5, nx=True)
                            should_notify = bool(acquired)
                        else:
                            raise RuntimeError("No redis")
                    except Exception:
                        dedup_map = getattr(self, "_recent_rx_update_notif", None)
                        if dedup_map is None:
                            dedup_map = {}
                            setattr(self, "_recent_rx_update_notif", dedup_map)
                        now_ts = datetime.now(timezone.utc).timestamp()
                        last_ts = dedup_map.get(redis_dedup_key, 0.0)
                        if now_ts - last_ts <= 5.0:
                            should_notify = False
                        else:
                            dedup_map[redis_dedup_key] = now_ts

                if should_notify:
                    eld_prof = await db.get(ElderlyProfile, patient_uuid)
                    p_name = (eld_prof.full_name if eld_prof and eld_prof.full_name else "người cao tuổi")
                    doc_name = rx.doctor_name or "Bác sĩ"
                    scope_label = f" ({rx.medication_name})" if not is_order_only else ""
                    summary_msg = (
                        f"💊 {doc_name} đã cập nhật đơn thuốc điều trị '{diag_label}'{scope_label} "
                        f"cho cụ {p_name}: {'; '.join(changes)}."
                    )
                    await self._notify_family_prescription(
                        db=db,
                        patient_uuid=patient_uuid,
                        doctor_name=doc_name,
                        med_summary=rx.medication_name or "",
                        diagnosis=diag_label,
                        alert_type="PRESCRIPTION_UPDATED",
                        notif_title="💊 Đơn thuốc vừa được cập nhật",
                        custom_message=summary_msg,
                        extra_notes=f"RX_ID:{rx.id}|FIELDS:{','.join(changed_fields)}",
                    )
            return _prescription_model_to_item(rx)

        return None

    async def delete_prescription_db(
        self, db: AsyncSession, elderly_id: str, rx_id: str, redis: Any = None
    ) -> bool:
        """Xóa hoặc ngừng đơn thuốc trong PostgreSQL."""
        patient_uuid = await _resolve_elderly_id(db, elderly_id, create_if_missing=False)
        if not patient_uuid:
            return False
        try:
            rx_uuid = uuid.UUID(rx_id)
        except (ValueError, TypeError):
            return False

        res = await db.execute(
            select(Prescription).where(
                Prescription.id == rx_uuid,
                Prescription.patient_id == patient_uuid,
            )
        )
        rx = res.scalar_one_or_none()
        if rx and rx.patient_id == patient_uuid:
            await db.delete(rx)
            await db.commit()
            await self._sync_prescription_change(
                patient_uuid, rx_uuid, "PRESCRIPTION_DELETED", redis=redis
            )
            return True
        return False

    async def toggle_prescription_reminder_db(
        self, db: AsyncSession, elderly_id: str, rx_id: str, redis: Any = None
    ) -> Optional[PrescriptionItem]:
        """Bật/tắt phát loa thông minh cho đơn thuốc trong PostgreSQL."""
        patient_uuid = await _resolve_elderly_id(db, elderly_id, create_if_missing=False)
        if not patient_uuid:
            return None
        try:
            rx_uuid = uuid.UUID(rx_id)
        except (ValueError, TypeError):
            return None

        res = await db.execute(
            select(Prescription).where(
                Prescription.id == rx_uuid,
                Prescription.patient_id == patient_uuid,
            )
        )
        rx = res.scalar_one_or_none()
        if rx and rx.patient_id == patient_uuid:
            rx.enable_speaker_reminder = not rx.enable_speaker_reminder
            await db.commit()
            await db.refresh(rx)
            await self._sync_prescription_change(
                patient_uuid, rx.id, "PRESCRIPTION_UPDATED", updated_rx=rx, redis=redis
            )
            return _prescription_model_to_item(rx)

        return None

    async def update_clinical_record(
        self, db: AsyncSession, elderly_id: str, obj_in: DoctorMedicalRecordUpdate, doctor_name: Optional[str] = "Bác sĩ phụ trách"
    ) -> DoctorPatientDetail:
        """Bác sĩ cập nhật hồ sơ bệnh án, bệnh nền, dị ứng, dinh dưỡng và dặn dò."""
        if elderly_id not in _CLINICAL_STORE:
            _CLINICAL_STORE[elderly_id] = _init_clinical_data(elderly_id)
        clinical = _CLINICAL_STORE[elderly_id]

        if obj_in.doctor_notes is not None:
            clinical["doctor_notes"] = obj_in.doctor_notes
        if obj_in.next_appointment is not None:
            clinical["next_appointment"] = obj_in.next_appointment
        if obj_in.conditions is not None:
            clinical["conditions"] = obj_in.conditions
        if obj_in.drug_allergies is not None:
            clinical["drug_allergies"] = obj_in.drug_allergies
        if obj_in.food_allergies is not None:
            clinical["food_allergies"] = obj_in.food_allergies
        if obj_in.dietary_notes is not None:
            clinical["dietary_notes"] = obj_in.dietary_notes
        if obj_in.blood_type is not None:
            clinical["blood_type"] = obj_in.blood_type
        if obj_in.height_cm is not None:
            clinical["height_cm"] = obj_in.height_cm
        if obj_in.weight_kg is not None:
            clinical["weight_kg"] = obj_in.weight_kg

        # Đồng bộ lưu vào CSDL ElderlyProfile để người nhà/chủ nhà cũng thấy
        elderly = None
        try:
            val_uuid = UUID(elderly_id)
            res = await db.execute(select(ElderlyProfile).where(ElderlyProfile.id == val_uuid))
            elderly = res.scalar_one_or_none()
        except (ValueError, TypeError):
            pass

        if not elderly:
            res = await db.execute(select(ElderlyProfile).limit(1))
            elderly = res.scalar_one_or_none()

        if elderly:
            import json
            if obj_in.drug_allergies is not None:
                elderly.drug_allergies = obj_in.drug_allergies
            if obj_in.food_allergies is not None:
                elderly.food_allergies = obj_in.food_allergies
            if obj_in.dietary_notes is not None:
                elderly.dietary_notes = obj_in.dietary_notes
            if obj_in.blood_type is not None:
                elderly.blood_type = obj_in.blood_type
            if obj_in.height_cm is not None:
                elderly.height_cm = obj_in.height_cm
            if obj_in.weight_kg is not None:
                elderly.weight_kg = obj_in.weight_kg
            if obj_in.conditions is not None:
                elderly.conditions_json = json.dumps([c.model_dump() for c in obj_in.conditions], ensure_ascii=False)
                elderly.medical_history = ", ".join(c.name for c in obj_in.conditions)
            await db.commit()
            await db.refresh(elderly)

        # Gửi thông báo và bắn WebSocket đồng bộ cho gia đình / chủ nhà
        if elderly and elderly.house_id:
            try:
                import json
                from app.models.incident import Incident
                from app.api.websockets.vitals_ws import alert_clients

                dev_stmt = select(Device.id).where(Device.house_id == elderly.house_id).limit(1)
                dev_res = await db.execute(dev_stmt)
                device_id = dev_res.scalar_one_or_none()
                if not device_id:
                    any_dev = await db.execute(select(Device.id).limit(1))
                    device_id = any_dev.scalar_one_or_none()

                changes = []
                if obj_in.doctor_notes is not None or obj_in.next_appointment is not None:
                    changes.append("lời dặn dò & lịch tái khám")
                if obj_in.conditions is not None:
                    changes.append(f"bệnh lý nền ({len(obj_in.conditions)} bệnh)")
                if obj_in.drug_allergies is not None or obj_in.food_allergies is not None or obj_in.dietary_notes is not None:
                    changes.append("dị ứng & chế độ dinh dưỡng")
                if not changes:
                    changes.append("hồ sơ y tế")

                doc_display = doctor_name or "Bác sĩ phụ trách"
                notif_msg = f"🩺 {doc_display} đã cập nhật {', '.join(changes)} cho cụ {elderly.full_name}."

                if device_id:
                    new_incident = Incident(
                        device_id=device_id,
                        alert_type="MEDICAL_RECORD_UPDATED",
                        alert_level="LOW",
                        message=notif_msg,
                        is_acknowledged=False,
                        notes=f"PATIENT:{elderly.id}|DOCTOR_RECORD_UPDATE",
                    )
                    db.add(new_incident)
                    await db.commit()
                    await db.refresh(new_incident)

                    ws_payload = json.dumps({
                        "type": "ALERT_NEW",
                        "alert_type": "MEDICAL_RECORD_UPDATED",
                        "data": {
                            "id": str(new_incident.id),
                            "alert_type": "MEDICAL_RECORD_UPDATED",
                            "alert_level": "LOW",
                            "message": new_incident.message,
                            "patient_id": str(elderly.id),
                            "created_at": new_incident.created_at.isoformat() if new_incident.created_at else None,
                        }
                    }, ensure_ascii=False)
                    for client_ws in list(alert_clients):
                        try:
                            await client_ws.send_text(ws_payload)
                        except Exception:
                            if client_ws in alert_clients:
                                alert_clients.remove(client_ws)
            except Exception:
                pass

        try:
            from app.services.redis import redis_service
            await redis_service.invalidate_doctor_patients()
        except Exception:
            pass

        return await self.get_patient_detail(db, elderly_id)

    def sync_clinical_store(self, elderly_ids: List[str], update_data: Dict[str, Any]) -> None:
        """Đồng bộ dữ liệu cập nhật từ hồ sơ bệnh án người cao tuổi vào bộ nhớ đệm lâm sàng."""
        for eid in elderly_ids:
            if eid in _CLINICAL_STORE:
                for k, v in update_data.items():
                    if v is not None:
                        _CLINICAL_STORE[eid][k] = v


    async def get_vitals_analytics(
        self,
        db: AsyncSession,
        elderly_id: str,
        days: int = 7,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
    ) -> DoctorVitalsAnalytics:
        """Phân tích thống kê sinh hiệu dài hạn từ TimescaleDB thực tế theo số ngày hoặc khoảng ngày cụ thể."""
        from app.services.redis import redis_service

        cache_key = f"doctor:analytics:{elderly_id}:{days}:{start_date or ''}:{end_date or ''}"
        try:
            r = await redis_service._client()
            cached_raw = await r.get(cache_key)
            if cached_raw:
                return DoctorVitalsAnalytics(**json.loads(cached_raw))
        except Exception:
            pass

        elderly = None
        patient_name = "Bệnh nhân"
        try:
            val_uuid = UUID(elderly_id)
            res = await db.execute(
                select(ElderlyProfile)
                .options(selectinload(ElderlyProfile.devices))
                .where(ElderlyProfile.id == val_uuid)
            )
            elderly = res.scalar_one_or_none()
            if elderly:
                patient_name = elderly.full_name
        except (ValueError, TypeError):
            pass

        band_device = None
        if elderly and elderly.devices:
            for d in elderly.devices:
                if d.device_type == "SMARTBAND":
                    band_device = d
                    break
            if not band_device and elderly.devices:
                band_device = elderly.devices[0]

        daily_trends = []
        avg_hr = None
        min_hr = None
        max_hr = None
        avg_spo2 = None
        min_spo2 = None
        avg_temp = None
        hr_stability_score = None
        spo2_drops = 0

        if band_device:
            conditions = [VitalSign.device_id == band_device.id]
            vn_tz = timezone(timedelta(hours=7))
            is_single_day = bool(start_date and end_date and start_date == end_date) or days == 1

            if start_date:
                try:
                    s_dt = datetime.strptime(start_date, "%Y-%m-%d").replace(
                        hour=0, minute=0, second=0, microsecond=0, tzinfo=vn_tz
                    )
                    conditions.append(VitalSign.time >= s_dt)
                except ValueError:
                    conditions.append(VitalSign.time >= (datetime.now(timezone.utc) - timedelta(days=days)))
            else:
                since_time = datetime.now(timezone.utc) - timedelta(days=days)
                conditions.append(VitalSign.time >= since_time)

            if end_date:
                try:
                    e_dt = datetime.strptime(end_date, "%Y-%m-%d").replace(
                        hour=23, minute=59, second=59, microsecond=999999, tzinfo=vn_tz
                    )
                    conditions.append(VitalSign.time <= e_dt)
                except ValueError:
                    pass

            vs_query = await db.execute(
                select(
                    VitalSign.time,
                    VitalSign.heart_rate,
                    VitalSign.spo2,
                    VitalSign.skin_temp_max,
                    VitalSign.bp_systolic,
                    VitalSign.bp_diastolic,
                )
                .where(*conditions)
                .order_by(VitalSign.time.asc())
            )
            records = list(vs_query.all())

            if records:
                hrs = [r.heart_rate for r in records if r.heart_rate is not None]
                spo2s = [r.spo2 for r in records if r.spo2 is not None]
                temps = [r.skin_temp_max for r in records if r.skin_temp_max is not None]

                if hrs:
                    avg_hr = round(sum(hrs) / len(hrs), 1)
                    min_hr = min(hrs)
                    max_hr = max(hrs)
                    hr_stability_score = max(50, min(100, 100 - (max_hr - min_hr)))
                if spo2s:
                    avg_spo2 = round(sum(spo2s) / len(spo2s), 1)
                    min_spo2 = min(spo2s)
                    spo2_drops = sum(1 for s in spo2s if s < 95)
                if temps:
                    avg_temp = round(sum(temps) / len(temps), 1)

                by_date: Dict[str, List[Any]] = {}
                for r in records:
                    local_dt = r.time.astimezone(vn_tz) if r.time.tzinfo else r.time.replace(tzinfo=timezone.utc).astimezone(vn_tz)
                    date_key = local_dt.strftime("%d/%m")
                    if date_key not in by_date:
                        by_date[date_key] = []
                    by_date[date_key].append(r)

                for d_str, day_recs in by_date.items():
                    d_hrs = [r.heart_rate for r in day_recs if r.heart_rate is not None]
                    d_spo2s = [r.spo2 for r in day_recs if r.spo2 is not None]
                    d_temps = [r.skin_temp_max for r in day_recs if r.skin_temp_max is not None]

                    bp_val = None
                    for r in reversed(day_recs):
                        if r.bp_systolic and r.bp_diastolic:
                            bp_val = f"{r.bp_systolic}/{r.bp_diastolic}"
                            break

                    # Đảm bảo hiển thị đầy đủ 24 giờ trong ngày (00:00 -> 23:00) theo giờ địa phương VN
                    hours_24 = [f"{h:02d}:00" for h in range(24)]
                    by_hour: Dict[str, Dict[str, Any]] = {
                        h_str: {"hrs": [], "spo2s": [], "temps": [], "bp": None}
                        for h_str in hours_24
                    }
                    for r in day_recs:
                        local_dt = r.time.astimezone(vn_tz) if r.time.tzinfo else r.time.replace(tzinfo=timezone.utc).astimezone(vn_tz)
                        h_key = f"{local_dt.hour:02d}:00"
                        if h_key in by_hour:
                            if r.heart_rate is not None:
                                by_hour[h_key]["hrs"].append(r.heart_rate)
                            if r.spo2 is not None:
                                by_hour[h_key]["spo2s"].append(r.spo2)
                            if r.skin_temp_max is not None:
                                by_hour[h_key]["temps"].append(r.skin_temp_max)
                            if r.bp_systolic and r.bp_diastolic:
                                by_hour[h_key]["bp"] = f"{r.bp_systolic}/{r.bp_diastolic}"

                    hourly_list = []
                    for h_str in hours_24:
                        h_data = by_hour[h_str]
                        hourly_list.append({
                            "time": h_str,
                            "heart_rate": round(sum(h_data["hrs"]) / len(h_data["hrs"])) if h_data["hrs"] else None,
                            "spo2": round(sum(h_data["spo2s"]) / len(h_data["spo2s"]), 1) if h_data["spo2s"] else None,
                            "bp": h_data["bp"],
                            "skin_temp": round(sum(h_data["temps"]) / len(h_data["temps"]), 1) if h_data["temps"] else None,
                        })

                    daily_trends.append({
                        "date": d_str,
                        "avg_heart_rate": round(sum(d_hrs) / len(d_hrs)) if d_hrs else None,
                        "min_heart_rate": min(d_hrs) if d_hrs else None,
                        "max_heart_rate": max(d_hrs) if d_hrs else None,
                        "avg_spo2": round(sum(d_spo2s) / len(d_spo2s), 1) if d_spo2s else None,
                        "min_spo2": min(d_spo2s) if d_spo2s else None,
                        "avg_skin_temp": round(sum(d_temps) / len(d_temps), 1) if d_temps else None,
                        "bp": bp_val,
                        "steps": 0,
                        "hourly_records": hourly_list,
                    })

            elif is_single_day and start_date:
                # Nếu xem ngày cụ thể nhưng chưa có bản ghi: vẫn tạo khung 24 giờ để hiển thị trục thời gian 24h
                try:
                    d_target = datetime.strptime(start_date, "%Y-%m-%d")
                    d_str = d_target.strftime("%d/%m")
                except ValueError:
                    d_str = start_date
                hourly_list = [
                    {
                        "time": f"{h:02d}:00",
                        "heart_rate": None,
                        "spo2": None,
                        "bp": None,
                        "skin_temp": None,
                    }
                    for h in range(24)
                ]
                daily_trends.append({
                    "date": d_str,
                    "avg_heart_rate": None,
                    "min_heart_rate": None,
                    "max_heart_rate": None,
                    "avg_spo2": None,
                    "min_spo2": None,
                    "avg_skin_temp": None,
                    "bp": None,
                    "steps": 0,
                    "hourly_records": hourly_list,
                })

        result = DoctorVitalsAnalytics(
            patient_id=elderly_id,
            patient_name=patient_name,
            days=days,
            avg_heart_rate=avg_hr,
            min_heart_rate=min_hr,
            max_heart_rate=max_hr,
            avg_spo2=avg_spo2,
            min_spo2=min_spo2,
            avg_skin_temp=avg_temp,
            hr_stability_score=hr_stability_score,
            spo2_drops_count=spo2_drops,
            daily_trends=daily_trends,
        )
        try:
            r = await redis_service._client()
            await r.set(cache_key, json.dumps(result.model_dump(), ensure_ascii=False), ex=20)
        except Exception:
            pass
        return result

    async def update_thresholds(
        self, db: AsyncSession, elderly_id: str, thresholds_in: ThresholdsUpdate, doctor_name: Optional[str] = "Bác sĩ phụ trách"
    ) -> Dict[str, Any]:
        """Cập nhật cấu hình ngưỡng y tế khuyến nghị cho thiết bị của bệnh nhân.

        Thứ tự bắt buộc: ghi DeviceConfig -> commit() -> refresh() -> đọc lại ngưỡng từ DB
        -> dựng nội dung thông báo / payload WebSocket. Không dùng giá trị cũ trong bộ nhớ.
        """
        from fastapi import HTTPException, status as http_status
        from app.services.vital_thresholds import (
            apply_thresholds,
            format_thresholds_summary,
            serialize_thresholds,
            validate_threshold_pairs,
        )

        updates = thresholds_in.model_dump(exclude_unset=True, exclude_none=True)
        if not updates:
            raise HTTPException(
                status_code=http_status.HTTP_400_BAD_REQUEST,
                detail="Không có ngưỡng sinh hiệu nào được gửi lên để cập nhật.",
            )

        # Không "lấy đại" bệnh nhân / thiết bị khác: sai ID -> 404, tránh ghi đè nhầm ngưỡng sang người khác
        elderly = None
        try:
            res = await db.execute(
                select(ElderlyProfile)
                .options(selectinload(ElderlyProfile.devices), selectinload(ElderlyProfile.house))
                .where(ElderlyProfile.id == UUID(elderly_id))
            )
            elderly = res.scalar_one_or_none()
        except (ValueError, TypeError):
            pass
        if not elderly:
            raise HTTPException(
                status_code=http_status.HTTP_404_NOT_FOUND,
                detail=f"Không tìm thấy bệnh nhân với ID '{elderly_id}'.",
            )

        # Cùng thứ tự với get_patient_detail: vòng đeo của cụ -> thiết bị của cụ -> thiết bị trong nhà của cụ
        device_id = None
        if elderly.devices:
            band = next((d for d in elderly.devices if d.device_type == "SMARTBAND"), None)
            device_id = (band or elderly.devices[0]).id
        if not device_id and elderly.house_id:
            dev_res = await db.execute(select(Device.id).where(Device.house_id == elderly.house_id).limit(1))
            device_id = dev_res.scalar_one_or_none()
        if not device_id:
            raise HTTPException(
                status_code=http_status.HTTP_404_NOT_FOUND,
                detail=f"Bệnh nhân {elderly.full_name} chưa được gán thiết bị nào để áp dụng ngưỡng.",
            )

        cfg_res = await db.execute(select(DeviceConfig).where(DeviceConfig.device_id == device_id))
        d_cfg = cfg_res.scalar_one_or_none()
        if not d_cfg:
            d_cfg = DeviceConfig(device_id=device_id)
            db.add(d_cfg)
        apply_thresholds(d_cfg, updates)

        # Kiểm tra cặp min/max trên giá trị SAU khi gộp (cập nhật một phần vẫn phải hợp lệ)
        err = validate_threshold_pairs(serialize_thresholds(d_cfg))
        if err:
            await db.rollback()
            raise HTTPException(status_code=http_status.HTTP_422_UNPROCESSABLE_ENTITY, detail=err)

        d_cfg.is_custom_thresholds = True
        d_cfg.configured_by_role = "DOCTOR"
        await db.commit()
        await db.refresh(d_cfg)
        # Nguồn dữ liệu duy nhất: giá trị vừa được lưu trong PostgreSQL
        current_thresholds = serialize_thresholds(d_cfg)

        # Đồng bộ bộ nhớ lâm sàng theo đúng giá trị đã lưu
        for key in {elderly_id, str(elderly.id)}:
            if key not in _CLINICAL_STORE:
                _CLINICAL_STORE[key] = _init_clinical_data(key)
            _CLINICAL_STORE[key].update(current_thresholds)

        notif_msg = (
            f"🩺 {doctor_name} đã điều chỉnh ngưỡng cảnh báo sinh hiệu cho cụ {elderly.full_name} "
            f"({format_thresholds_summary(current_thresholds)})."
        )

        from app.models.incident import Incident
        new_incident = Incident(
            device_id=device_id,
            alert_type="DEVICE_CONFIG_UPDATED",
            alert_level="LOW",
            message=notif_msg,
            is_acknowledged=False,
            notes=f"PATIENT:{elderly.id}|DOCTOR_THRESHOLD_UPDATE",
        )
        db.add(new_incident)
        await db.commit()
        await db.refresh(new_incident)

        try:
            from app.services.redis import redis_service
            await redis_service.invalidate_incidents_cache()
            await redis_service.invalidate_doctor_patients()
        except Exception:
            pass

        try:
            from app.api.websockets.vitals_ws import alert_clients
            ws_payload = json.dumps({
                "type": "ALERT_NEW",
                "alert_type": "DEVICE_CONFIG_UPDATED",
                "data": {
                    "id": str(new_incident.id),
                    "alert_type": "DEVICE_CONFIG_UPDATED",
                    "alert_level": "LOW",
                    "message": new_incident.message,
                    "patient_id": str(elderly.id),
                    "created_at": new_incident.created_at.isoformat() if new_incident.created_at else None,
                    "device_id": str(device_id),
                    "thresholds": current_thresholds,
                    "updated_fields": sorted(updates.keys()),
                }
            }, ensure_ascii=False)
            for client_ws in list(alert_clients):
                try:
                    await client_ws.send_text(ws_payload)
                except Exception:
                    if client_ws in alert_clients:
                        alert_clients.remove(client_ws)
        except Exception:
            pass

        return {
            "success": True,
            "message": "Đã cập nhật ngưỡng an toàn y tế thành công và đồng bộ xuống Hub.",
            "device_id": str(device_id),
            "thresholds": current_thresholds,
        }


crud_doctor = CRUDDoctor()
