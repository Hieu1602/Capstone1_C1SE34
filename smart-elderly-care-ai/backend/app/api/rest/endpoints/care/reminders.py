# -*- coding: utf-8 -*-
"""
TỔNG QUAN FILE: reminders.py (backend/app/api/rest/endpoints/care/reminders.py)
- Vai trò: API quản lý lịch nhắc uống thuốc, uống nước, bữa ăn và sinh hoạt hằng ngày cho người cao tuổi.
- Ai gọi: Widget & màn hình Nhắc uống thuốc trên Mobile App (`apps/mobile`).
- Nguyên tắc & Kiến trúc: Zero Fake Data — kết hợp giữa đơn thuốc `ACTIVE` trong PostgreSQL (`Prescription`)
  với trạng thái đã uống / nhắc nhở tùy chỉnh lưu theo ngày (múi giờ Việt Nam UTC+7) trong Redis.
"""

from __future__ import annotations

import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from redis.asyncio import Redis
from sqlalchemy import select, or_
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.services.prescription_policy import (
    ensure_can_edit_prescriptions,
    resolve_accessible_patient_id,
)
from app.core.database import get_redis, get_db
from app.models.user import User
from app.models.prescription import Prescription

logger = logging.getLogger(__name__)

router = APIRouter()


class ReminderItemIn(BaseModel):
    """Schema đầu vào tạo một mục nhắc nhở uống thuốc hoặc hoạt động sinh hoạt đơn lẻ."""
    name: str = Field(..., description="Tên thuốc hoặc hoạt động nhắc nhở")
    time: str = Field(..., description="Giờ nhắc nhở (HH:MM)")
    session: str = Field(default="MORNING", description="Buổi: MORNING, NOON, EVENING")
    dose: str = Field(default="", description="Liều lượng (VD: 1 viên sau ăn)")
    purpose: str = Field(default="", description="Mục đích sử dụng hoặc bệnh nền liên quan")
    category: str = Field(default="MEDICATION", description="MEDICATION, VITALS, ACTIVITY, REST")
    patient_id: Optional[str] = Field(default=None, description="ID người cao tuổi")


class MedicationItemIn(BaseModel):
    """Schema mô tả thông tin một loại thuốc, liều lượng và các buổi/giờ uống khi gia đình tạo toa thuốc."""
    name: str = Field(..., description="Tên thuốc & hàm lượng (VD: Amlodipine 5mg)")
    dose: str = Field(default="1 viên", description="Liều lượng (VD: 1 viên)")
    sessions: List[str] = Field(default=["MORNING"], description="Cữ uống: MORNING, NOON, AFTERNOON, EVENING")
    time: Optional[str] = Field(default="08:00", description="Giờ hẹn cụ thể (HH:mm)")
    session_times: Optional[Dict[str, str]] = Field(default=None, description="Giờ hẹn riêng cho từng buổi")
    instructions: Optional[str] = Field(default="Sau khi ăn", description="Ghi chú / Hướng dẫn (trước/sau ăn)")


class HydrationItemIn(BaseModel):
    """Schema đầu vào tạo nhắc nhở uống nước hằng ngày."""
    time: str = Field(default="08:00", description="Giờ uống nước (HH:MM)")
    amount: str = Field(default="250ml", description="Lượng nước (VD: 200ml, 250ml)")
    note: str = Field(default="Nước ấm", description="Ghi chú")
    patient_id: Optional[str] = Field(default=None, description="ID người cao tuổi")


class PrescriptionCreateIn(BaseModel):
    """Schema đầu vào cho người nhà tạo đơn thuốc mới gồm chẩn đoán, ngày hiệu lực và danh sách thuốc."""
    diagnosis: str = Field(..., description="Tên bệnh / Chẩn đoán (Diagnosis)")
    start_date: str = Field(..., description="Ngày bắt đầu uống (YYYY-MM-DD)")
    end_date: str = Field(..., description="Ngày kết thúc đợt thuốc (YYYY-MM-DD)")
    medications: List[MedicationItemIn] = Field(..., description="Danh sách các loại thuốc trong đơn")
    patient_id: Optional[str] = Field(default=None, description="ID người cao tuổi")


VN_TZ = timezone(timedelta(hours=7))


def _now_vn() -> datetime:
    """Trả về thời điểm hiện tại theo múi giờ Việt Nam (UTC+7)."""
    return datetime.now(VN_TZ)


def _get_redis_key(target_id: Optional[str], date_str: str) -> str:
    """Tạo khóa Redis chuẩn `reminders:{patient_id}:{YYYY-MM-DD}` lưu trạng thái uống thuốc trong ngày."""
    uid = target_id or "default_user"
    return f"reminders:{uid}:{date_str}"


@router.get("/today", summary="Lấy danh sách nhắc nhở hôm nay của cụ")
async def get_today_reminders(
    patient_id: Optional[str] = Query(None, description="Lọc theo ID người cao tuổi"),
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """
    Tổng hợp toàn bộ lịch nhắc uống thuốc, bữa ăn và uống nước trong ngày hôm nay cho người cao tuổi.

    - patient_id: ID hồ sơ người cao tuổi cần xem (nếu bỏ trống tự chọn người cao tuổi hợp lệ trong hộ).
    - current_user, redis, db: Tài khoản đang đăng nhập, kết nối Redis và phiên DB.
    Trả về: Dict gồm danh sách cữ uống thuốc (`medications`), `doctor_prescriptions`, `meals`, `hydrations` và bộ đếm hoàn thành.
    """
    today_now = _now_vn()
    today_str = today_now.strftime("%Y-%m-%d")
    today_start = datetime.combine(today_now.date(), datetime.min.time(), tzinfo=VN_TZ)
    today_end = datetime.combine(today_now.date(), datetime.max.time(), tzinfo=VN_TZ)

    patient_uuid = await resolve_accessible_patient_id(db, current_user, patient_id)
    if patient_uuid is None:
        return {
            "date": today_str,
            "total_medications": 0,
            "completed_medications": 0,
            "hub_voice_reminder_enabled": True,
            "medications": [],
            "meals": [],
            "hydrations": [],
            "doctor_prescriptions": [],
        }

    target_id = str(patient_uuid)
    redis_key = _get_redis_key(target_id, today_str)

    medications_raw: List[Dict[str, Any]] = []
    meals: List[Dict[str, Any]] = []
    hydrations: List[Dict[str, Any]] = []

    # Đọc và parse danh sách thuốc, bữa ăn, uống nước hôm nay từ Redis, ghi cảnh báo nếu cache lỗi.
    try:
        raw_data = await redis.get(redis_key)
        if raw_data:
            parsed = json.loads(raw_data)
            if isinstance(parsed, dict):
                medications_raw = parsed.get("medications", [])
                meals = parsed.get("meals", [])
                hydrations = parsed.get("hydrations", [])
            elif isinstance(parsed, list):
                medications_raw = parsed
    except Exception as exc:
        logger.warning("[Reminders] Lỗi khi truy vấn nhắc nhở từ Redis: %s", exc)

    # Lập bản đồ trạng thái đã uống đã ghi nhận trong Redis cho ngày hôm nay
    existing_status_map: Dict[str, Dict[str, Any]] = {}
    custom_meds: List[Dict[str, Any]] = []
    for m in medications_raw:
        m_id = m.get("id")
        if m_id:
            existing_status_map[m_id] = {
                "taken": m.get("taken", False),
                "takenAt": m.get("takenAt"),
            }
            if not m_id.startswith("rx-med-"):
                custom_meds.append(m)

    stmt = (
        select(Prescription)
        .where(
            Prescription.patient_id == patient_uuid,
            Prescription.status == "ACTIVE",
            Prescription.start_date <= today_end,
            or_(Prescription.end_date.is_(None), Prescription.end_date >= today_start),
        )
        .order_by(Prescription.created_at.asc())
    )
    res = await db.execute(stmt)
    db_prescriptions = list(res.scalars().all())

    doctor_prescriptions: List[Dict[str, Any]] = []
    synced_doses: List[Dict[str, Any]] = []

    from app.services.prescription_policy import family_added_map

    family_added = await family_added_map(db, db_prescriptions)
    for rx in db_prescriptions:
        rx_id_str = str(rx.id)
        is_family_added = family_added.get(rx_id_str, False)
        doctor_prescriptions.append({
            "is_family_added": is_family_added,
            "id": rx_id_str,
            "patient_id": str(rx.patient_id),
            "medication_name": rx.medication_name,
            "dosage": rx.dosage,
            "quantity": rx.quantity,
            "frequency": rx.frequency,
            "schedule_times": rx.schedule_times,
            "instructions": rx.instructions or "",
            "doctor_name": rx.doctor_name,
            "diagnosis": rx.diagnosis,
            "general_notes": rx.general_notes,
            "start_date": rx.start_date.isoformat() if rx.start_date else None,
            "end_date": rx.end_date.isoformat() if rx.end_date else None,
            "status": rx.status,
            "enable_speaker_reminder": rx.enable_speaker_reminder,
            "created_at": rx.created_at.strftime("%Y-%m-%d %H:%M:%S") if rx.created_at else None,
        })

        times = rx.schedule_times or ["08:00"]
        for t in times:
            session = "MORNING" if t < "11:00" else ("NOON" if t < "14:00" else "EVENING")
            dose_id = f"rx-med-{rx.id}-{t.replace(':', '')}"
            prior_state = existing_status_map.get(dose_id, {})
            is_taken = bool(prior_state.get("taken", False))
            taken_at = prior_state.get("takenAt")

            synced_doses.append({
                "id": dose_id,
                "name": rx.medication_name,
                "time": t,
                "session": session,
                "dose": rx.dosage,
                "quantity": rx.quantity,
                "instructions": rx.instructions or "",
                "purpose": rx.diagnosis or f"Chỉ định bởi {rx.doctor_name or 'Bác sĩ'}",
                "category": "MEDICATION",
                "taken": is_taken,
                "takenAt": taken_at,
                "from_doctor": not is_family_added,
                "doctor_name": rx.doctor_name,
                "enable_speaker_reminder": rx.enable_speaker_reminder,
                "created_at": rx.created_at.strftime("%Y-%m-%d %H:%M:%S") if rx.created_at else today_str,
            })

    synced_keys = {(d.get("name"), d.get("time")) for d in synced_doses}
    deduped_custom = [m for m in custom_meds if (m.get("name"), m.get("time")) not in synced_keys]
    consolidated_medications = synced_doses + deduped_custom

    # Lưu lại toàn bộ cữ thuốc đồng bộ vào Redis để endpoint toggle luôn tìm thấy mục tương ứng
    data_to_store = {
        "medications": consolidated_medications,
        "meals": meals,
        "hydrations": hydrations,
    }
    # Lưu danh sách nhắc nhở thuốc đã hợp nhất vào Redis với hạn 7 ngày và bỏ qua nếu lỗi.
    try:
        await redis.set(redis_key, json.dumps(data_to_store), ex=7 * 86400)
    except Exception as store_err:
        logger.warning("[Reminders] Không thể lưu cache Redis: %s", store_err)

    completed_count = sum(1 for m in consolidated_medications if m.get("taken", False))

    return {
        "date": today_str,
        "patient_id": patient_id,
        "total_medications": len(consolidated_medications),
        "completed_medications": completed_count,
        "hub_voice_reminder_enabled": True,
        "medications": consolidated_medications,
        "meals": meals,
        "hydrations": hydrations,
        "doctor_prescriptions": doctor_prescriptions,
    }


@router.post("", summary="Tạo cữ thuốc hoặc nhắc nhở mới")
async def create_reminder(
    item_in: ReminderItemIn,
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Thêm một cữ thuốc hoặc hoạt động nhắc nhở thực tế cho người cao tuổi."""
    # Cữ thuốc thuộc đơn thuốc -> chỉ bác sĩ phụ trách được thêm
    if not item_in.patient_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Thiếu ID người cao tuổi.")
    patient_uuid = await ensure_can_edit_prescriptions(db, current_user, item_in.patient_id)
    today_str = _now_vn().strftime("%Y-%m-%d")
    redis_key = _get_redis_key(str(patient_uuid), today_str)

    medications: List[Dict[str, Any]] = []
    meals: List[Dict[str, Any]] = []
    hydrations: List[Dict[str, Any]] = []

    # Đọc lịch nhắc nhở cũ từ Redis và bỏ qua lỗi kết nối để tránh gián đoạn thao tác tạo cữ mới
    try:
        raw_data = await redis.get(redis_key)
        if raw_data:
            parsed = json.loads(raw_data)
            if isinstance(parsed, dict):
                medications = parsed.get("medications", [])
                meals = parsed.get("meals", [])
                hydrations = parsed.get("hydrations", [])
            elif isinstance(parsed, list):
                medications = parsed
    except Exception:
        pass

    new_item = {
        "id": f"rem-{uuid.uuid4().hex[:8]}",
        "name": item_in.name,
        "time": item_in.time,
        "session": item_in.session,
        "dose": item_in.dose,
        "purpose": item_in.purpose,
        "category": item_in.category,
        "patient_id": item_in.patient_id,
        "taken": False,
        "created_at": _now_vn().isoformat(),
    }
    medications.append(new_item)

    # Lưu vào Redis với TTL 7 ngày
    data_to_store = {
        "medications": medications,
        "meals": meals,
        "hydrations": hydrations,
    }
    await redis.set(redis_key, json.dumps(data_to_store), ex=7 * 86400)

    return {"status": "success", "message": "Đã tạo lịch nhắc nhở thành công", "data": new_item}


@router.post("/prescription", summary="Thêm đơn thuốc điều trị mới với nhiều loại thuốc")
async def create_prescription(
    prescription_in: PrescriptionCreateIn,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """
    Kê đơn thuốc điều trị mới:
    - Lưu thông tin đơn thuốc gồm: Tên bệnh / Chẩn đoán, Ngày bắt đầu, Ngày kết thúc.
    - Hỗ trợ thêm nhiều loại thuốc cùng lúc: Tên & hàm lượng, liều lượng, cữ uống & giờ hẹn, hướng dẫn.
    - Tự động phân rã thành các cữ nhắc nhở cụ thể trong ngày (Sáng / Trưa / Chiều / Tối).
    - Lưu đồng thời vào PostgreSQL (Prescription table) để đồng bộ hoàn toàn với Doctor Web.
    """
    # Đơn thuốc là chỉ định y khoa: chỉ bác sĩ phụ trách được kê; người nhà chỉ xem
    if not prescription_in.patient_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Thiếu ID người cao tuổi.")
    patient_uuid = await ensure_can_edit_prescriptions(db, current_user, prescription_in.patient_id)
    # Phân tích ngày bắt đầu đơn thuốc sang múi giờ UTC và tự lấy giờ hiện tại nếu chuỗi ngày sai định dạng
    try:
        s_vn = datetime.strptime(prescription_in.start_date, "%Y-%m-%d").replace(tzinfo=VN_TZ)
        s_date = s_vn.astimezone(timezone.utc)
    except Exception:
        s_date = datetime.now(timezone.utc)
    # Chuyển đổi ngày kết thúc đơn thuốc đến cuối ngày theo UTC và gán rỗng nếu không có hoặc sai định dạng
    try:
        e_vn = datetime.strptime(prescription_in.end_date, "%Y-%m-%d").replace(
            hour=23, minute=59, second=59, microsecond=999999, tzinfo=VN_TZ
        )
        e_date = e_vn.astimezone(timezone.utc)
    except Exception:
        e_date = None

    session_default_times = {
        "MORNING": "08:00",
        "NOON": "12:00",
        "AFTERNOON": "17:00",
        "EVENING": "20:00",
    }

    reminders_count = 0
    for med in prescription_in.medications:
        chosen_sessions = med.sessions if med.sessions else ["MORNING"]
        sched_times = []
        for sess in chosen_sessions:
            item_time = (
                (med.session_times or {}).get(sess)
                or (med.time if len(chosen_sessions) == 1 else None)
                or session_default_times.get(sess, "08:00")
            )
            if item_time not in sched_times:
                sched_times.append(item_time)
        reminders_count += len(sched_times or ["08:00"])

        # Lưu bản ghi PostgreSQL Prescription; GET /today sẽ tự đồng bộ cữ rx-med-* từ bảng này
        db_rx = Prescription(
            patient_id=patient_uuid,
            doctor_id=current_user.id if current_user else None,
            doctor_name=current_user.full_name if current_user else "Người chăm sóc",
            diagnosis=prescription_in.diagnosis,
            medication_name=med.name,
            dosage=med.dose,
            frequency="Hàng ngày",
            schedule_times_json=json.dumps(sched_times or ["08:00"]),
            instructions=med.instructions or "",
            start_date=s_date,
            end_date=e_date,
            status="ACTIVE",
            enable_speaker_reminder=True,
        )
        db.add(db_rx)

    await db.commit()

    rx_entry = {
        "id": f"rx-{uuid.uuid4().hex[:8]}",
        "patient_id": str(patient_uuid),
        "diagnosis": prescription_in.diagnosis,
        "start_date": prescription_in.start_date,
        "end_date": prescription_in.end_date,
        "medications_count": len(prescription_in.medications),
        "medications": [m.model_dump() for m in prescription_in.medications],
        "created_at": _now_vn().isoformat(),
    }

    # Thông báo cho gia đình chạy nền để không làm timeout request lưu đơn thuốc
    creator_name = (
        current_user.full_name
        if (current_user and getattr(current_user, "full_name", None))
        else "Chủ hộ / Người chăm sóc"
    )
    med_summary = ", ".join(f"{m.name} ({m.dose})" for m in prescription_in.medications[:3])
    if len(prescription_in.medications) > 3:
        med_summary += f" và {len(prescription_in.medications) - 3} thuốc khác"

    # Tác vụ nền mở phiên CSDL riêng gửi thông báo đơn thuốc mới cho gia đình tránh làm chậm API
    async def _bg_notify_prescription() -> None:
        # Bắt ngoại lệ khi mở phiên CSDL nền gửi thông báo đơn thuốc mới để tránh làm sập tác vụ nền của server
        try:
            from app.core.database import AsyncSessionLocal
            from app.crud.crud_doctor import crud_doctor

            async with AsyncSessionLocal() as bg_db:
                await crud_doctor._notify_family_prescription(
                    db=bg_db,
                    patient_uuid=patient_uuid,
                    doctor_name=creator_name,
                    med_summary=med_summary,
                    diagnosis=prescription_in.diagnosis,
                )
        except Exception as exc:
            logger.warning("[Reminders] Lỗi gửi thông báo đơn thuốc mới cho gia đình: %s", exc)

    background_tasks.add_task(_bg_notify_prescription)

    return {
        "status": "success",
        "message": f"Đã lưu đơn thuốc '{prescription_in.diagnosis}' với {len(prescription_in.medications)} loại thuốc thành công.",
        "prescription": rx_entry,
        "reminders_count": reminders_count,
    }


@router.delete("/prescription/{rx_id}", summary="Xóa đơn thuốc điều trị")
async def delete_prescription_reminder(
    rx_id: str,
    patient_id: Optional[str] = Query(None, description="ID người cao tuổi"),
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Xóa một đơn thuốc khỏi PostgreSQL và dọn cữ thuốc liên quan trong Redis."""
    from app.crud.crud_doctor import crud_doctor

    # Kiểm tra bắt buộc có ID người cao tuổi khi xóa đơn thuốc, trả về lỗi 400 nếu bị thiếu
    if not patient_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Thiếu ID người cao tuổi.")
    patient_uuid = await ensure_can_edit_prescriptions(db, current_user, patient_id)

    deleted = await crud_doctor.delete_prescription_db(db, str(patient_uuid), rx_id, redis=redis)
    # Xác nhận kết quả xóa đơn thuốc từ CSDL, trả về lỗi 404 nếu không tìm thấy bản ghi cần xóa
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy đơn thuốc cần xóa")

    return {"status": "success", "message": "Đã xóa đơn thuốc thành công"}


@router.put("/{reminder_id}/toggle", summary="Đánh dấu đã uống hoặc chưa uống thuốc")
async def toggle_reminder(
    reminder_id: str,
    patient_id: Optional[str] = Query(None, description="Lọc theo ID người cao tuổi"),
    taken: Optional[bool] = Query(None, description="Trạng thái đã uống mong muốn"),
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Cập nhật trạng thái đã uống thuốc / hoàn thành một cữ nhắc nhở."""
    patient_uuid = await resolve_accessible_patient_id(db, current_user, patient_id)
    # Chặn thao tác đánh dấu uống thuốc với lỗi 404 khi không xác định được hồ sơ người cao tuổi hợp lệ
    if patient_uuid is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")
    today_now = _now_vn()
    today_str = today_now.strftime("%Y-%m-%d")
    redis_key = _get_redis_key(str(patient_uuid), today_str)

    # Bắt lỗi tổng quát trong quá trình đổi trạng thái uống thuốc trên Redis để ghi log và trả lỗi 500
    try:
        raw_data = None
        # Thử đọc lịch nhắc nhở từ Redis và ghi cảnh báo nếu mất kết nối để dùng dữ liệu rỗng dự phòng
        try:
            raw_data = await redis.get(redis_key)
        except Exception as exc:
            logger.warning("[Reminders] Lỗi kết nối Redis trong toggle: %s", exc)

        parsed = json.loads(raw_data) if raw_data else {"medications": [], "meals": [], "hydrations": []}
        medications = parsed.get("medications", []) if isinstance(parsed, dict) else parsed

        found = False
        new_state = False
        taken_at = None
        for m in medications:
            if m.get("id") == reminder_id:
                m["taken"] = taken if taken is not None else (not m.get("taken", False))
                new_state = m["taken"]
                taken_at = today_now.strftime("%H:%M") if new_state else None
                m["takenAt"] = taken_at
                found = True
                break

        # Fallback nếu toggle một dose rx-med hợp lệ trước khi GET /today kịp khởi tạo
        if not found and reminder_id.startswith("rx-med-"):
            parts = reminder_id.split("-")
            time_raw = parts[-1] if len(parts) >= 4 else "0800"
            t_str = f"{time_raw[:2]}:{time_raw[2:]}" if len(time_raw) == 4 else "08:00"
            session = "MORNING" if t_str < "11:00" else ("NOON" if t_str < "14:00" else "EVENING")
            new_state = True
            taken_at = today_now.strftime("%H:%M")
            new_item = {
                "id": reminder_id,
                "name": "Thuốc điều trị",
                "time": t_str,
                "session": session,
                "dose": "1 liều",
                "category": "MEDICATION",
                "taken": new_state,
                "takenAt": taken_at,
                "from_doctor": True,
                "created_at": today_str,
            }
            medications.append(new_item)
            found = True

        # Báo lỗi 404 nếu không tìm thấy cữ thuốc cần cập nhật trong Redis và không thuộc mã đơn thuốc bác sĩ
        if not found:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy mục nhắc nhở tương ứng")

        if isinstance(parsed, dict):
            parsed["medications"] = medications
        else:
            parsed = {"medications": medications}

        # Lưu trạng thái uống thuốc đã cập nhật vào Redis với hạn 7 ngày và ghi cảnh báo nếu lỗi kết nối
        try:
            await redis.set(redis_key, json.dumps(parsed), ex=7 * 86400)
        except Exception as exc:
            logger.warning("[Reminders] Lỗi lưu Redis trong toggle: %s", exc)

        return {
            "status": "success",
            "reminder_id": reminder_id,
            "taken": new_state,
            "takenAt": taken_at,
        }

    except HTTPException:
        raise
    except Exception as exc:
        logger.error("[Reminders] Lỗi khi cập nhật trạng thái nhắc nhở: %s", exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Lỗi máy chủ")


@router.delete("/{reminder_id}", summary="Xóa một mục nhắc nhở")
async def delete_reminder(
    reminder_id: str,
    patient_id: Optional[str] = Query(None, description="Lọc theo ID người cao tuổi"),
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Xóa một cữ thuốc khỏi lịch nhắc nhở hôm nay."""
    # Cữ thuốc thuộc đơn thuốc -> chỉ bác sĩ phụ trách được xóa (người nhà chỉ xem / đánh dấu đã uống)
    if not patient_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Thiếu ID người cao tuổi.")
    patient_uuid = await ensure_can_edit_prescriptions(db, current_user, patient_id)
    today_str = _now_vn().strftime("%Y-%m-%d")
    redis_key = _get_redis_key(str(patient_uuid), today_str)

    # Lấy và xóa cữ thuốc khỏi Redis theo ID, trả lỗi 404 nếu không thấy hoặc 500 khi lỗi hệ thống
    try:
        raw_data = await redis.get(redis_key)
        # Trả về lỗi 404 khi không có dữ liệu lịch nhắc nhở trong ngày trên Redis để thực hiện xóa cữ thuốc
        if not raw_data:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch nhắc nhở")

        parsed = json.loads(raw_data)
        medications = parsed.get("medications", []) if isinstance(parsed, dict) else parsed

        initial_len = len(medications)
        medications = [m for m in medications if m.get("id") != reminder_id]

        # Kiểm tra độ dài danh sách sau khi lọc để báo lỗi 404 nếu không tìm thấy cữ thuốc cần xóa
        if len(medications) == initial_len:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy mục nhắc nhở để xóa")

        if isinstance(parsed, dict):
            parsed["medications"] = medications
        else:
            parsed = medications

        await redis.set(redis_key, json.dumps(parsed), ex=7 * 86400)
        return {"status": "success", "message": "Đã xóa lịch nhắc nhở thành công"}

    except HTTPException:
        raise
    except Exception as exc:
        logger.error("[Reminders] Lỗi khi xóa nhắc nhở: %s", exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Lỗi máy chủ")


# ==============================================================================
# CÁC ENDPOINT QUẢN LÝ BỔ SUNG NƯỚC ĐỊNH KỲ (HYDRATION)
# ==============================================================================

@router.post("/hydration", summary="Thêm mốc nhắc uống nước mới")
async def create_hydration_reminder(
    item_in: HydrationItemIn,
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Thêm một mốc nhắc nhở uống nước trong ngày cho người cao tuổi."""
    patient_uuid = await resolve_accessible_patient_id(db, current_user, item_in.patient_id, require_manage_records=True)
    # Từ chối thêm mốc uống nước bằng lỗi 404 nếu tài khoản không có quyền hoặc thiếu hồ sơ người cao tuổi
    if patient_uuid is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")
    today_str = _now_vn().strftime("%Y-%m-%d")
    redis_key = _get_redis_key(str(patient_uuid), today_str)

    data: Dict[str, Any] = {"medications": [], "meals": [], "hydrations": []}
    # Đọc dữ liệu nhắc nhở từ Redis và khởi tạo khóa uống nước nếu thiếu, bỏ qua lỗi kết nối để ghi mới
    try:
        raw_data = await redis.get(redis_key)
        if raw_data:
            parsed = json.loads(raw_data)
            if isinstance(parsed, dict):
                data = parsed
                data.setdefault("hydrations", [])
    except Exception:
        pass

    new_h = {
        "id": f"hyd-{uuid.uuid4().hex[:8]}",
        "time": item_in.time,
        "amount": item_in.amount,
        "note": item_in.note,
        "done": False,
        "created_at": _now_vn().isoformat(),
    }
    data["hydrations"].append(new_h)
    data["hydrations"].sort(key=lambda x: x.get("time", ""))
    await redis.set(redis_key, json.dumps(data), ex=7 * 86400)
    return {"status": "success", "message": "Đã thêm mốc uống nước thành công", "data": new_h}


@router.post("/hydration/template", summary="Tạo lịch uống nước chuẩn y tế cho người cao tuổi")
async def create_standard_hydration_template(
    patient_id: Optional[str] = Query(None, description="Lọc theo ID người cao tuổi"),
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Tự động tạo lịch uống nước 4 cữ chuẩn y tế lão khoa (1.5 - 2L/ngày)."""
    patient_uuid = await resolve_accessible_patient_id(db, current_user, patient_id, require_manage_records=True)
    # Chặn tạo lịch uống nước chuẩn bằng lỗi 404 khi thiếu hồ sơ người cao tuổi hoặc không đủ quyền quản lý
    if patient_uuid is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")
    today_str = _now_vn().strftime("%Y-%m-%d")
    redis_key = _get_redis_key(str(patient_uuid), today_str)

    data: Dict[str, Any] = {"medications": [], "meals": [], "hydrations": []}
    # Đọc lịch nhắc nhở hiện có trên Redis để giữ lại thuốc và bữa ăn khi tạo mẫu uống nước chuẩn
    try:
        raw_data = await redis.get(redis_key)
        if raw_data:
            parsed = json.loads(raw_data)
            if isinstance(parsed, dict):
                data = parsed
    except Exception:
        pass

    standard_slots = [
        {"id": f"hyd-{uuid.uuid4().hex[:8]}", "time": "07:00", "amount": "250ml", "note": "Ly nước ấm khi thức dậy (kích hoạt tuần hoàn & tiêu hóa)", "done": False},
        {"id": f"hyd-{uuid.uuid4().hex[:8]}", "time": "10:30", "amount": "200ml", "note": "Giữa buổi sáng (bù nước sau vận động nhẹ)", "done": False},
        {"id": f"hyd-{uuid.uuid4().hex[:8]}", "time": "15:00", "amount": "250ml", "note": "Giữa buổi chiều (tránh tụt huyết áp tư thế)", "done": False},
        {"id": f"hyd-{uuid.uuid4().hex[:8]}", "time": "19:30", "amount": "150ml", "note": "Sau bữa tối (uống trước ngủ 1-2h, tránh tiểu đêm)", "done": False},
    ]
    data["hydrations"] = standard_slots
    await redis.set(redis_key, json.dumps(data), ex=7 * 86400)
    return {"status": "success", "message": "Đã tạo lịch uống nước chuẩn y tế 4 cữ thành công", "data": standard_slots}


@router.put("/hydration/{hydration_id}/toggle", summary="Đánh dấu đã uống hoặc chưa uống nước")
async def toggle_hydration(
    hydration_id: str,
    patient_id: Optional[str] = Query(None, description="Lọc theo ID người cao tuổi"),
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Cập nhật trạng thái đã bổ sung nước cho một mốc giờ."""
    patient_uuid = await resolve_accessible_patient_id(db, current_user, patient_id)
    # Trả về lỗi 404 khi không tìm thấy hồ sơ người cao tuổi hợp lệ lúc cập nhật trạng thái uống nước
    if patient_uuid is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")
    today_str = _now_vn().strftime("%Y-%m-%d")
    redis_key = _get_redis_key(str(patient_uuid), today_str)

    # Đọc Redis và đảo trạng thái hoàn thành mốc uống nước, báo lỗi 404 nếu thiếu dữ liệu hoặc 500 khi lỗi
    try:
        raw_data = await redis.get(redis_key)
        # Báo lỗi 404 nếu khóa lịch nhắc nhở trong ngày chưa tồn tại trên Redis khi người dùng đánh dấu uống nước
        if not raw_data:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch nhắc nhở")
        parsed = json.loads(raw_data)
        hydrations = parsed.get("hydrations", [])
        found = False
        new_state = False
        for h in hydrations:
            if h.get("id") == hydration_id:
                h["done"] = not h.get("done", False)
                new_state = h["done"]
                found = True
                break
        # Trả về lỗi 404 khi mã mốc uống nước cần đổi trạng thái không tồn tại trong danh sách trên Redis
        if not found:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy mốc nước tương ứng")
        await redis.set(redis_key, json.dumps(parsed), ex=7 * 86400)
        return {"status": "success", "hydration_id": hydration_id, "done": new_state}
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("[Reminders] Lỗi khi cập nhật mốc nước: %s", exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Lỗi máy chủ")


@router.delete("/hydration/{hydration_id}", summary="Xóa một mốc nhắc uống nước")
async def delete_hydration(
    hydration_id: str,
    patient_id: Optional[str] = Query(None, description="Lọc theo ID người cao tuổi"),
    current_user: User = Depends(get_current_user),
    redis: Redis = Depends(get_redis),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """Xóa một mốc nhắc nhở uống nước."""
    patient_uuid = await resolve_accessible_patient_id(db, current_user, patient_id, require_manage_records=True)
    # Báo lỗi 404 khi không tìm thấy hồ sơ người cao tuổi hoặc thiếu quyền quản lý lúc xóa mốc uống nước
    if patient_uuid is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")
    today_str = _now_vn().strftime("%Y-%m-%d")
    redis_key = _get_redis_key(str(patient_uuid), today_str)

    # Tải dữ liệu từ Redis và lọc bỏ mốc uống nước theo ID, bắt lỗi 404 khi thiếu hoặc 500 lúc lưu
    try:
        raw_data = await redis.get(redis_key)
        # Chặn thao tác xóa mốc uống nước bằng lỗi 404 nếu chưa có dữ liệu lịch nhắc nhở trong ngày trên Redis
        if not raw_data:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch nhắc nhở")
        parsed = json.loads(raw_data)
        hydrations = parsed.get("hydrations", [])
        initial_len = len(hydrations)
        parsed["hydrations"] = [h for h in hydrations if h.get("id") != hydration_id]
        # Đối chiếu số lượng mốc uống nước sau khi lọc để trả về lỗi 404 nếu không tìm thấy mục cần xóa
        if len(parsed["hydrations"]) == initial_len:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy mốc nước để xóa")
        await redis.set(redis_key, json.dumps(parsed), ex=7 * 86400)
        return {"status": "success", "message": "Đã xóa mốc uống nước thành công"}
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("[Reminders] Lỗi khi xóa mốc nước: %s", exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Lỗi máy chủ")
