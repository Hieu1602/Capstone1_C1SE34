"""
TỔNG QUAN FILE: analytics.py (crud/doctor)
- Vai trò: Mixin tổng hợp thống kê sinh hiệu dài hạn từ TimescaleDB và cập nhật cấu hình ngưỡng cảnh báo an toàn cá nhân hóa cho từng bệnh nhân.
- Ai gọi / Nơi sử dụng: Kế thừa bởi `CRUDDoctor` (`crud_doctor.py`); gọi bởi endpoints phân tích sinh hiệu & ngưỡng bệnh nhân phía bác sĩ.
- Luồng dữ liệu: Đọc cache Redis (`doctor:analytics:...`) hoặc truy vấn TimescaleDB -> tính xu hướng theo ngày -> trả về `DoctorVitalsAnalytics`; khi cập nhật ngưỡng thì ghi `DeviceConfig`, commit/refresh rồi mới phát thông báo.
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

class DoctorAnalyticsMixin:
    """Mixin phân tích sinh hiệu & ngưỡng an toàn."""

    async def get_vitals_analytics(
        self,
        db: AsyncSession,
        elderly_id: str,
        days: int = 7,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
    ) -> DoctorVitalsAnalytics:
        """Phân tích thống kê sinh hiệu dài hạn từ TimescaleDB (có cache Redis 20s) theo số ngày gần nhất hoặc khoảng ngày tùy chỉnh.

        Tham số:
            db: Phiên CSDL `AsyncSession`.
            elderly_id: UUID hồ sơ người cao tuổi.
            days: Số ngày thống kê mặc định khi không truyền `start_date`/`end_date`.
            start_date: Ngày bắt đầu lọc chuỗi `YYYY-MM-DD` (tùy chọn).
            end_date: Ngày kết thúc lọc chuỗi `YYYY-MM-DD` (tùy chọn).
        Trả về:
            Đối tượng `DoctorVitalsAnalytics` chứa trung bình/min/max và chuỗi xu hướng theo ngày.
        """
        from app.services.redis import redis_service

        cache_key = f"doctor:analytics:{elderly_id}:{days}:{start_date or ''}:{end_date or ''}"
        # Bắt lỗi đọc cache phân tích sinh hiệu trên Redis để fallback truy vấn trực tiếp từ TimescaleDB
        try:
            r = await redis_service._client()
            cached_raw = await r.get(cache_key)
            if cached_raw:
                return DoctorVitalsAnalytics(**json.loads(cached_raw))
        except Exception:
            pass

        elderly = None
        patient_name = "Bệnh nhân"
        # Bắt ValueError hoặc TypeError khi mã bệnh nhân không phải UUID để tiếp tục luồng trả về thống kê mặc định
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
                # Bắt ValueError khi parse start_date sai định dạng YYYY-MM-DD để fallback lọc dữ liệu theo số ngày gần nhất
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
                # Bắt ValueError khi parse end_date sai định dạng YYYY-MM-DD và bỏ qua mốc chặn trên để không lỗi truy vấn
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
        # Bắt lỗi ghi cache kết quả phân tích sinh hiệu lên Redis TTL 20 giây để không chặn phản hồi API
        try:
            r = await redis_service._client()
            await r.set(cache_key, json.dumps(result.model_dump(), ensure_ascii=False), ex=20)
        except Exception:
            pass
        return result

    async def update_thresholds(
        self, db: AsyncSession, elderly_id: str, thresholds_in: ThresholdsUpdate, doctor_name: Optional[str] = "Bác sĩ phụ trách"
    ) -> Dict[str, Any]:
        """Cập nhật ngưỡng cảnh báo y tế (`hr_high`, `hr_low`, `spo2_low`...) xuống `DeviceConfig`, commit/refresh DB rồi phát thông báo và WebSocket.

        Tham số:
            db: Phiên CSDL `AsyncSession`.
            elderly_id: UUID hồ sơ người cao tuổi (lỗi 404 nếu không tồn tại).
            thresholds_in: Giá trị ngưỡng mới do bác sĩ thiết lập.
            doctor_name: Tên bác sĩ lưu trong thông báo gửi về gia đình.
        Trả về:
            Dict chứa cấu hình ngưỡng đã lưu và thông tin tóm tắt đồng bộ.
        """
        from fastapi import HTTPException, status as http_status
        from app.services.vital_thresholds import (
            apply_thresholds,
            format_thresholds_summary,
            serialize_thresholds,
            validate_threshold_pairs,
        )

        updates = thresholds_in.model_dump(exclude_unset=True, exclude_none=True)
        # Chặn yêu cầu cập nhật ngưỡng rỗng bằng lỗi HTTP 400 khi không có trường sinh hiệu nào được gửi lên
        if not updates:
            raise HTTPException(
                status_code=http_status.HTTP_400_BAD_REQUEST,
                detail="Không có ngưỡng sinh hiệu nào được gửi lên để cập nhật.",
            )

        # Không "lấy đại" bệnh nhân / thiết bị khác: sai ID -> 404, tránh ghi đè nhầm ngưỡng sang người khác
        elderly = None
        # Bắt ValueError hoặc TypeError khi mã bệnh nhân sai định dạng UUID nhằm trả về lỗi HTTP 404 thay vì 500
        try:
            res = await db.execute(
                select(ElderlyProfile)
                .options(selectinload(ElderlyProfile.devices), selectinload(ElderlyProfile.house))
                .where(ElderlyProfile.id == UUID(elderly_id))
            )
            elderly = res.scalar_one_or_none()
        except (ValueError, TypeError):
            pass
        # Trả về lỗi HTTP 404 nếu không tìm thấy hồ sơ bệnh nhân đúng ID để tránh ghi nhầm ngưỡng sang người khác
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
        # Fallback tìm một thiết bị gắn với house_id nếu bệnh nhân chưa có thiết bị riêng trước khi áp dụng ngưỡng
        if not device_id and elderly.house_id:
            dev_res = await db.execute(select(Device.id).where(Device.house_id == elderly.house_id).limit(1))
            device_id = dev_res.scalar_one_or_none()
        # Chặn cập nhật bằng lỗi HTTP 404 khi bệnh nhân và căn nhà đều chưa có thiết bị nào để lưu ngưỡng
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
        # Rollback giao dịch và trả lỗi HTTP 422 nếu cặp ngưỡng min max sau gộp vi phạm quy tắc y tế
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
            f"{doctor_label(doctor_name)} đã điều chỉnh ngưỡng cảnh báo sinh hiệu cho {wearer_label(elderly.full_name)} "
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

        # Bắt lỗi xóa cache sự cố và danh sách bệnh nhân trên Redis sau khi cập nhật ngưỡng để API vẫn thành công
        try:
            from app.services.redis import redis_service
            await redis_service.invalidate_incidents_cache()
            await redis_service.invalidate_doctor_patients()
        except Exception:
            pass

        # Bắt lỗi phát thông báo WebSocket DEVICE_CONFIG_UPDATED tới các client đang kết nối sau khi lưu ngưỡng mới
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
                # Bắt lỗi gửi WebSocket tới từng client và tự động gỡ kết nối chết khỏi danh sách alert_clients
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

