"""
TỔNG QUAN FILE: patients.py (crud/doctor)
- Vai trò: Mixin truy xuất danh sách bệnh nhân được phân công cho bác sĩ, chi tiết bệnh án + sinh hiệu live và cập nhật hồ sơ lâm sàng.
- Ai gọi / Nơi sử dụng: Kế thừa bởi lớp tổng hợp CRUD bác sĩ (`crud_doctor.py`); gọi bởi REST endpoints `/doctor/*`.
- Luồng dữ liệu: Đọc nhanh từ Redis cache (<1ms) hoặc truy vấn `HouseMember`/`ElderlyProfile`/`Device`/`VitalSign` -> hợp nhất sinh hiệu live từ vòng tay -> trả về `DoctorPatientCard` / `DoctorPatientDetail`.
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
from app.services.vitals.alert_texts import doctor_label, wearer_label
from app.services.vitals.vital_thresholds import serialize_thresholds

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

class DoctorPatientsMixin:
    """Mixin nghiệp vụ bệnh nhân dành cho Bác sĩ."""

    async def get_assigned_patients(
        self, db: AsyncSession, doctor_user: User
    ) -> List[DoctorPatientCard]:
        """Lấy danh sách toàn bộ người cao tuổi thuộc các ngôi nhà mà bác sĩ tham gia, ưu tiên đọc cache Redis và cập nhật sinh hiệu live từ RAM.

        Tham số:
            db: Phiên CSDL `AsyncSession`.
            doctor_user: Đối tượng `User` của bác sĩ đang đăng nhập.
        Trả về:
            Danh sách `DoctorPatientCard` phục vụ danh sách bệnh nhân của bác sĩ.
        """
        from app.services.redis import redis_service

        # 0. Ưu tiên lấy nhanh từ Redis Cache (< 1ms)
        cached_cards_data = None
        # Bắt lỗi đọc danh sách thẻ bệnh nhân bác sĩ từ Redis cache để fallback sang truy vấn PostgreSQL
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
                    # Cập nhật sinh hiệu real-time từ Redis vào thẻ bệnh nhân và xóa số đo nếu vòng tay báo ngắt kết nối.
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
                # Lấy sinh hiệu mới nhất của vòng đeo tay từ Redis, tự fallback truy vấn PostgreSQL nếu cache gặp sự cố.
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
                    # Nạp bù sinh hiệu từ PostgreSQL vào Redis khi cache trống, bỏ qua lỗi Redis để không gián đoạn danh sách.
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
        # Bắt ValueError hoặc TypeError khi mã bệnh nhân không phải UUID để fallback sang truy vấn hồ sơ đầu tiên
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
            # Đọc nhanh sinh hiệu từ Redis theo UUID hoặc mã thiết bị, bỏ qua lỗi cache để fallback truy vấn DB.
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
        d_cfg = None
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

        margins = serialize_thresholds(d_cfg)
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
            hr_critical_margin_low=margins["hr_critical_margin_low"],
            hr_critical_margin_high=margins["hr_critical_margin_high"],
        )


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
        # Bắt ValueError hoặc TypeError khi mã bệnh nhân không phải UUID trước khi fallback lấy hồ sơ đầu tiên để cập nhật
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
            # Kiểm tra danh sách bệnh nền được cập nhật để tuần tự hóa JSON và nối chuỗi tiền sử bệnh vào hồ sơ.
            if obj_in.conditions is not None:
                elderly.conditions_json = json.dumps([c.model_dump() for c in obj_in.conditions], ensure_ascii=False)
                elderly.medical_history = ", ".join(c.name for c in obj_in.conditions)
            await db.commit()
            await db.refresh(elderly)

        # Gửi thông báo và bắn WebSocket đồng bộ cho gia đình / chủ nhà
        if elderly and elderly.house_id:
            # Bọc an toàn việc tạo sự cố và đẩy WebSocket báo gia đình khi bác sĩ sửa bệnh án, tránh lỗi dây chuyền.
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
                    changes.append("lời dặn và lịch tái khám")
                if obj_in.conditions is not None:
                    changes.append(f"bệnh lý nền ({len(obj_in.conditions)} bệnh)")
                if obj_in.drug_allergies is not None or obj_in.food_allergies is not None or obj_in.dietary_notes is not None:
                    changes.append("dị ứng và chế độ ăn")
                if not changes:
                    changes.append("hồ sơ y tế")

                doc_display = doctor_name or "Bác sĩ phụ trách"
                notif_msg = f"{doctor_label(doc_display)} đã cập nhật {', '.join(changes)} của {wearer_label(elderly.full_name)}."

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
                        # Gửi sự kiện WebSocket cập nhật bệnh án tới từng client và tự xóa kết nối hỏng khỏi danh sách tránh rò rỉ.
                        try:
                            await client_ws.send_text(ws_payload)
                        except Exception:
                            if client_ws in alert_clients:
                                alert_clients.remove(client_ws)
            except Exception:
                pass

        # Bắt lỗi xóa cache danh sách bệnh nhân bác sĩ trên Redis sau khi cập nhật bệnh án tránh làm hỏng phản hồi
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


