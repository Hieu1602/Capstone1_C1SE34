"""
TỔNG QUAN FILE: prescriptions.py (crud/doctor)
- Vai trò: Mixin quản lý đơn thuốc của bệnh nhân (lấy danh sách, kê đơn lẻ, kê đơn gộp batch, sửa/xóa, bật tắt nhắc uống thuốc và phát thông báo gia đình).
- Ai gọi / Nơi sử dụng: Kế thừa bởi lớp CRUD bác sĩ (`crud_doctor.py`); gọi bởi REST endpoints đơn thuốc phía bác sĩ & gia đình.
- Luồng dữ liệu: Nhận payload kê/sửa đơn thuốc -> lưu vào bảng `Prescription` PostgreSQL -> kiểm tra quyền `prescription_policy` và đồng bộ nhắc nhở loa Hub/ứng dụng gia đình.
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

class DoctorPrescriptionsMixin:
    """Mixin nghiệp vụ đơn thuốc."""

    async def get_prescriptions_db(self, db: AsyncSession, elderly_id: str) -> List[PrescriptionItem]:
        """Lấy toàn bộ danh sách đơn thuốc của người cao tuổi `elderly_id` từ PostgreSQL kèm cờ đơn gia đình tự thêm."""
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
        """Bác sĩ (hoặc người nhà) tạo một đơn thuốc mới cho `elderly_id`, lưu DB và đồng bộ lịch nhắc uống thuốc.

        Tham số:
            db: Phiên CSDL `AsyncSession`.
            elderly_id: ID hồ sơ người cao tuổi.
            obj_in: Dữ liệu thuốc, chẩn đoán, liều dùng, khung giờ nhắc và cờ loa Hub.
            doctor_name: Tên bác sĩ kê đơn hiển thị trên đơn.
            doctor_id: UUID bác sĩ kê đơn (nếu có).
        Trả về:
            `PrescriptionItem` vừa được lưu thành công.
        """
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
        notif_title: str = "💊 Đơn thuốc mới",
        custom_message: Optional[str] = None,
        extra_notes: Optional[str] = None,
    ) -> None:
        """Tạo Incident, phát WebSocket và bắn FCM thông báo đơn thuốc lên thanh thông báo của chủ nhà & gia đình."""
        if not patient_uuid:
            return
        # Bọc an toàn luồng tạo sự cố, phát WebSocket và gửi FCM báo đơn thuốc mới để không làm fail lưu DB.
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

            diag_str = f" ({diagnosis})" if diagnosis and diagnosis != "Đơn thuốc điều trị" else ""
            notif_msg = custom_message or (
                f"{doctor_label(doctor_name)} đã kê đơn thuốc mới{diag_str} cho {wearer_label(patient_name)}: {med_summary}. Ứng dụng sẽ nhắc khi đến giờ uống."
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
                # Xóa cache danh sách sự cố trên Redis sau khi tạo thông báo đơn thuốc mới, bỏ qua nếu Redis tạm lỗi.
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
                # Phát thông báo đơn thuốc mới qua WebSocket tới từng client và dọn socket chết nếu gửi thất bại.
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

        # Cập nhật hoặc gỡ thuốc đã sửa, xóa khỏi cache nhắc uống thuốc hôm nay trong Redis, bỏ qua nếu Redis lỗi.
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
            # Gửi sự kiện đồng bộ đơn thuốc qua WebSocket và loại bỏ socket ngắt kết nối khỏi alert_clients để tránh gửi lỗi.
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
        # Ép kiểu chuỗi ID đơn thuốc sang UUID trước khi truy vấn cập nhật, trả None ngay nếu sai định dạng.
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
            # Chỉ cập nhật trạng thái đơn thuốc khi payload có truyền trường status nhằm giữ nguyên trạng thái hiện tại nếu bỏ trống.
            if obj_in.status is not None:
                rx.status = obj_in.status
            # Chỉ ghi đè cấu hình bật tắt loa nhắc khi có giá trị gửi lên trước khi lưu DB và đồng bộ.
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
                    # Dùng khóa Redis NX 5 giây chống gửi trùng thông báo sửa đơn thuốc hàng loạt, fallback sang bộ nhớ RAM.
                    try:
                        from app.services.redis import redis_service
                        r = redis or await redis_service._client()
                        # Kiểm tra kết nối Redis khả dụng để đặt khóa chống spam 5 giây, chủ động ném lỗi để fallback bộ nhớ.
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
                        f"{doctor_label(rx.doctor_name)} đã sửa đơn thuốc '{diag_label}'{scope_label} "
                        f"của {wearer_label(p_name)}: {'; '.join(changes)}."
                    )
                    await self._notify_family_prescription(
                        db=db,
                        patient_uuid=patient_uuid,
                        doctor_name=doc_name,
                        med_summary=rx.medication_name or "",
                        diagnosis=diag_label,
                        alert_type="PRESCRIPTION_UPDATED",
                        notif_title="💊 Đơn thuốc đã được sửa",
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
        # Kiểm tra ép kiểu ID đơn thuốc sang UUID trước khi xóa, trả False để chặn lỗi ValueError do ID rác.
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
        # Xác nhận đơn thuốc tồn tại và đúng bệnh nhân rồi mới xóa khỏi DB và đồng bộ dọn cache nhắc uống thuốc.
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
        # Phân giải chuỗi ID đơn thuốc sang UUID khi bật tắt loa nhắc, trả None nếu chuỗi ID không hợp lệ.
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
        # Kiểm tra đúng đơn thuốc của bệnh nhân để đảo trạng thái bật tắt loa nhắc và đồng bộ cache Redis.
        if rx and rx.patient_id == patient_uuid:
            rx.enable_speaker_reminder = not rx.enable_speaker_reminder
            await db.commit()
            await db.refresh(rx)
            await self._sync_prescription_change(
                patient_uuid, rx.id, "PRESCRIPTION_UPDATED", updated_rx=rx, redis=redis
            )
            return _prescription_model_to_item(rx)

        return None

