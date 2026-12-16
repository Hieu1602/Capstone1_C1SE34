"""
TỔNG QUAN FILE: patients.py (backend/app/api/rest/endpoints/care/patients.py)
- Vai trò: API quản lý Hồ sơ người cao tuổi (`ElderlyProfile`) và Bệnh án chi tiết trong hộ gia đình:
  liệt kê theo phân quyền nhà/bác sĩ (có Redis cache), thêm/sửa/xóa hồ sơ, cập nhật bệnh án và lịch hẹn phía gia đình.
- Ai gọi: Ứng dụng di động (`apps/mobile`, `PatientMedicalRecordScreen`) và cổng Bác sĩ (`apps/doctor-web`).
- Luồng xử lý chính: Xác định phạm vi hộ gia đình theo vai trò (`admin` / `doctor` / `owner` hoặc `member`)
  -> truy vấn `ElderlyProfile` kèm nhà & thiết bị -> xóa cache Redis khi có thêm/xóa hồ sơ.
"""

from typing import Any, Dict, List, Optional
from datetime import datetime, timezone
import uuid
from fastapi import APIRouter, BackgroundTasks, Body, Depends, Header, HTTPException, Query, Response, status, UploadFile, File
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_current_user_optional
from app.core.database import AsyncSessionFactory, get_db
from app.crud.crud_elderly import crud_elderly
from app.crud.crud_house import crud_house
from app.crud.crud_vital import crud_vital
from app.models.user import User
from app.services import appointment_history
from app.services.vitals.alert_texts import wearer_label
from app.schemas.patient import (
    ElderlyProfileCreate,
    PatientMedicalRecordOut,
    PatientMedicalRecordUpdate,
)
from app.schemas.appointment import (
    AppointmentCreate,
    AppointmentResponse,
    AppointmentUpdate,
    BusySlotItem,
    FamilyAppointmentCancelRequest,
)
from app.schemas.vital import VitalOut

router = APIRouter()


@router.get("", response_model=List[Dict[str, Any]])
@router.get("/", response_model=List[Dict[str, Any]], include_in_schema=False)
async def list_patients(
    q: Optional[str] = Query(None, description="Tìm kiếm theo tên bệnh nhân"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy danh sách hồ sơ người cao tuổi thuộc quyền theo dõi của người dùng hiện tại (có hỗ trợ tìm kiếm & Redis Cache).

    - q: Từ khóa tìm theo họ tên, SĐT khẩn cấp hoặc tiền sử bệnh.
    - current_user: Tài khoản đang gọi (bắt buộc đăng nhập để trả dữ liệu, nếu chưa đăng nhập hoặc chưa có nhà trả `[]`).
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Danh sách dict hồ sơ rút gọn kèm tuổi, giới tính, nhóm máu, tên nhà và avatar.
    """
    curr_uid_str = str(current_user.id) if current_user else "none"
    cache_key = f"cache:patients:list:u_{curr_uid_str}:q_{q or 'all'}"

    # Thử lấy nhanh từ Redis Cache
    from app.services.redis import redis_service
    # Lấy danh sách bệnh nhân từ Redis cache để tăng tốc phản hồi và âm thầm chuyển sang truy vấn DB nếu lỗi
    try:
        cached = await redis_service.get_cached_patients_list(cache_key)
        if cached is not None:
            return cached
    except Exception:
        pass

    from app.models.elderly_profile import ElderlyProfile
    from app.models.house import House, HouseMember
    from sqlalchemy import select, or_
    from sqlalchemy.orm import joinedload, selectinload

    query = (
        select(ElderlyProfile)
        .options(
            joinedload(ElderlyProfile.house),
            selectinload(ElderlyProfile.devices),
        )
    )

    if current_user:
        if current_user.role == "admin":
            pass
        elif current_user.role == "doctor":
            mem_subq = select(HouseMember.house_id).where(
                HouseMember.user_id == current_user.id,
                HouseMember.status == "ACTIVE",
            )
            owner_subq = select(House.id).where(House.owner_id == current_user.id)
            query = query.where(
                or_(
                    ElderlyProfile.house_id.in_(mem_subq),
                    ElderlyProfile.house_id.in_(owner_subq),
                )
            )
        else:
            house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
            if house:
                query = query.where(ElderlyProfile.house_id == house.id)
            else:
                # Tài khoản mới chưa tham gia căn nhà nào -> trả về danh sách rỗng (Không dùng dữ liệu ảo)
                return []
    else:
        # Chưa đăng nhập -> không trả dữ liệu người cao tuổi
        return []

    if q and q.strip():
        term = q.strip()
        query = query.where(
            or_(
                ElderlyProfile.full_name.ilike(f"%{term}%"),
                ElderlyProfile.emergency_contact_phone.ilike(f"%{term}%"),
                ElderlyProfile.medical_history.ilike(f"%{term}%"),
            )
        )

    query = query.order_by(ElderlyProfile.created_at.asc())

    res = await db.execute(query)
    profiles = list(res.scalars().all())

    current_year = datetime.now().year
    out = []
    for p in profiles:
        if not p.full_name or not p.full_name.strip():
            continue
        calc_age = (current_year - p.birth_year) if p.birth_year else 0
        out.append({
            "id": str(p.id),
            "elderly_id": str(p.id),
            "full_name": p.full_name,
            "name": p.full_name,
            "birth_year": p.birth_year,
            "age": calc_age,
            "gender": p.gender or "Nam",
            "blood_type": p.blood_type or "",
            "house_name": p.house.name if (hasattr(p, "house") and p.house) else f"Gia đình {p.full_name}".strip(),
            "avatar_url": p.avatar_url,
            "emergency_contact_phone": p.emergency_contact_phone or "",
        })

    # Lưu kết quả vào Redis Cache (TTL = 180s)
    try:
        await redis_service.set_cached_patients_list(cache_key, out, ttl=180)
    except Exception:
        pass

    return out


@router.post("", response_model=Dict[str, Any], status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=Dict[str, Any], status_code=status.HTTP_201_CREATED, include_in_schema=False)
async def create_patient(
    payload: ElderlyProfileCreate,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Thêm một hồ sơ người cao tuổi mới vào căn nhà mặc định của người dùng và xóa cache danh sách bệnh nhân.

    - payload: Thông tin hồ sơ người cao tuổi (`ElderlyProfileCreate`).
    - current_user: Tài khoản đang đăng nhập (trả 401 nếu chưa đăng nhập).
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Thông tin hồ sơ vừa tạo kèm thông báo thành công.
    """
    # Chặn yêu cầu tạo hồ sơ bệnh nhân bằng mã HTTP 401 nếu người dùng chưa đăng nhập hợp lệ
    if not current_user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Yêu cầu đăng nhập")

    house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
    # Trả về lỗi HTTP 404 nếu không lấy hoặc khởi tạo được căn nhà mặc định cho người dùng hiện tại
    if not house:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy căn nhà")

    new_profile = await crud_elderly.create_profile(db, house_id=house.id, data=payload.model_dump())

    # Xóa cache danh sách người cao tuổi
    try:
        from app.services.redis import redis_service
        r = await redis_service._client()
        keys = await r.keys("cache:patients:*")
        if keys:
            await r.delete(*keys)
    except Exception:
        pass

    current_year = datetime.now().year
    calc_age = (current_year - new_profile.birth_year) if new_profile.birth_year else 75
    return {
        "id": str(new_profile.id),
        "elderly_id": str(new_profile.id),
        "full_name": new_profile.full_name,
        "name": new_profile.full_name,
        "birth_year": new_profile.birth_year,
        "age": calc_age,
        "gender": new_profile.gender or "Nam",
        "avatar_url": new_profile.avatar_url,
        "emergency_contact_phone": new_profile.emergency_contact_phone or "",
        "message": "Thêm hồ sơ người cao tuổi thành công",
    }


@router.delete("/{patient_id}")
async def delete_patient(
    patient_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Xóa hồ sơ người cao tuổi (khi qua đời hoặc không còn chăm sóc).
    Tự động giải phóng các thiết bị đang gán (devices.elderly_id = NULL).
    """
    # Chặn truy cập bằng lỗi HTTP 401 nếu chưa xác thực người dùng trước khi kiểm tra UUID hồ sơ
    if not current_user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Yêu cầu đăng nhập")

    import uuid
    # Kiểm tra và ép kiểu tham số patient_id sang UUID, trả về lỗi HTTP 400 nếu mã định dạng không hợp lệ
    try:
        p_uuid = uuid.UUID(patient_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Mã người cao tuổi không hợp lệ")

    from app.models.elderly_profile import ElderlyProfile
    profile = await db.get(ElderlyProfile, p_uuid)
    # Kiểm tra hồ sơ người cao tuổi có tồn tại trước khi xóa, trả về HTTP 404 nếu không tìm thấy
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Hồ sơ người cao tuổi không tồn tại")

    success = await crud_elderly.delete_profile(db, profile_id=p_uuid)
    # Bắt kết quả xóa hồ sơ thất bại từ tầng CRUD để trả về mã lỗi HTTP 500 trước khi xóa cache
    if not success:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Không thể xóa hồ sơ")

    # Xóa cache Redis
    try:
        from app.services.redis import redis_service
        r = await redis_service._client()
        keys = await r.keys("cache:patients:*")
        if keys:
            await r.delete(*keys)
    except Exception:
        pass

    return {
        "success": True,
        "message": f"Đã xóa hồ sơ người cao tuổi {profile.full_name} và giải phóng các thiết bị theo dõi liên quan.",
        "deleted_id": str(p_uuid),
    }


@router.get("/{patient_id}/medical-record", response_model=PatientMedicalRecordOut)
async def get_patient_medical_record(
    patient_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy thông tin hồ sơ y tế / bệnh án của người cao tuổi theo ID (hoặc patient_id = 1).
    Tự động liên kết với hồ sơ người cao tuổi của Căn nhà người dùng.
    """
    from app.models.elderly_profile import ElderlyProfile
    from app.models.house import House
    import uuid

    house_id = None
    patient_uuid = None
    # Thử ép kiểu patient_id sang UUID để tra cứu hồ sơ bệnh nhân, bỏ qua nếu chuỗi không phải UUID
    try:
        patient_uuid = uuid.UUID(patient_id)
    except (ValueError, TypeError):
        pass

    target_profile = None
    if patient_uuid:
        target_profile = await db.get(ElderlyProfile, patient_uuid)
        if target_profile:
            house_id = target_profile.house_id

    if not house_id and current_user:
        house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
        if house:
            house_id = house.id

    if current_user and current_user.role not in ("admin", "doctor"):
        if house_id:
            house = await db.get(House, house_id)
            # Kiểm tra quyền xem sức khỏe của thành viên không phải chủ nhà trước khi trả bệnh án, thiếu thì 403.
            if house and house.owner_id != current_user.id:
                member = await crud_house.get_member_by_user(db, house.id, current_user.id)
                # Chặn xem hồ sơ bệnh án bằng HTTP 403 khi thành viên không tồn tại hoặc thiếu quyền xem sức khỏe.
                if not member or not member.can_view_health:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="Bạn chưa được cấp quyền xem dữ liệu hồ sơ bệnh nhân.",
                    )

    return await crud_elderly.get_medical_record(
        db=db, patient_id_or_serial=patient_id, house_id=house_id
    )


async def _notify_doctors_medical_record_background(
    house_id: uuid.UUID,
    record_id: str,
    patient_name: str,
    updater_id: Optional[uuid.UUID],
    updater_name: str,
    detail_parts: list[str],
) -> None:
    """Tạo thông báo Incident, WS và FCM cho bác sĩ phụ trách ở background để không chặn HTTP PUT."""
    # Chạy tác vụ nền mở phiên DB mới để tạo thông báo Incident và gửi bác sĩ khi hồ sơ được cập nhật
    try:
        import json
        from sqlalchemy import select, or_
        from app.models.device import Device
        from app.models.incident import Incident
        from app.models.house import HouseMember

        async with AsyncSessionFactory() as db:
            dev_res = await db.execute(select(Device.id).where(Device.house_id == house_id).limit(1))
            device_id = dev_res.scalar_one_or_none()
            if not device_id:
                any_dev = await db.execute(select(Device.id).limit(1))
                device_id = any_dev.scalar_one_or_none()
            if not device_id:
                return

            doc_res = await db.execute(
                select(User)
                .join(HouseMember, HouseMember.user_id == User.id)
                .where(
                    HouseMember.house_id == house_id,
                    or_(HouseMember.role_in_house == "DOCTOR", User.role == "doctor"),
                )
            )
            doctors = list(doc_res.scalars().all())
            if not doctors:
                return

            notif_msg = f"{updater_name} đã cập nhật hồ sơ bệnh án của {wearer_label(patient_name)}."
            if detail_parts:
                notif_msg += f" ({'; '.join(detail_parts)})"

            created_incidents: list[tuple[User, Incident]] = []
            for doc in doctors:
                if updater_id and doc.id == updater_id:
                    continue
                new_incident = Incident(
                    device_id=device_id,
                    alert_type="MEDICAL_RECORD_UPDATED",
                    alert_level="LOW",
                    message=notif_msg,
                    is_acknowledged=False,
                    notes=f"USER:{doc.id}|PATIENT:{record_id}",
                )
                db.add(new_incident)
                created_incidents.append((doc, new_incident))

            # Thoát sớm khỏi tác vụ nền nếu không có bác sĩ phụ trách nào khác cần tạo cảnh báo bệnh án.
            if not created_incidents:
                return
            await db.commit()

            for doc, inc in created_incidents:
                # Đẩy thông báo cập nhật bệnh án qua WebSocket tới các client đang kết nối mà không làm sập tác vụ nền.
                try:
                    from app.api.websockets.vitals_ws import alert_clients
                    ws_payload = json.dumps({
                        "type": "ALERT_NEW",
                        "alert_type": "MEDICAL_RECORD_UPDATED",
                        "data": {
                            "id": str(inc.id),
                            "alert_type": "MEDICAL_RECORD_UPDATED",
                            "alert_level": "LOW",
                            "message": inc.message,
                            "patient_id": record_id,
                            "doctor_id": str(doc.id),
                            "created_at": inc.created_at.isoformat() if inc.created_at else None,
                        },
                    }, ensure_ascii=False)
                    for client_ws in list(alert_clients):
                        # Gửi payload cảnh báo qua từng kết nối WebSocket và tự dọn client bị đứt kết nối khỏi danh sách.
                        try:
                            await client_ws.send_text(ws_payload)
                        except Exception:
                            if client_ws in alert_clients:
                                alert_clients.remove(client_ws)
                except Exception:
                    pass

                # Chỉ gửi thông báo đẩy FCM về cập nhật hồ sơ bệnh án khi tài khoản bác sĩ có token thiết bị.
                if doc.fcm_token:
                    # Gửi thông báo đẩy FCM báo cập nhật bệnh án cho bác sĩ và bỏ qua nếu dịch vụ FCM lỗi.
                    try:
                        # pyrefly: ignore[missing-module-attribute]
                        from app.services.notification.fcm_service import send_fcm_notification
                        await send_fcm_notification(
                            fcm_token=doc.fcm_token,
                            title="📋 Hồ sơ bệnh án được cập nhật",
                            body=notif_msg,
                            data={
                                "type": "MEDICAL_RECORD_UPDATED",
                                "patient_id": record_id,
                                "incident_id": str(inc.id),
                            },
                        )
                    except Exception:
                        pass
    except Exception as notify_err:
        import logging
        logging.getLogger(__name__).warning("Lỗi dispatch thông báo cập nhật bệnh án: %s", notify_err)


@router.put("/{patient_id}/medical-record", response_model=PatientMedicalRecordOut)
@router.post("/{patient_id}/medical-record", response_model=PatientMedicalRecordOut)
async def update_patient_medical_record(
    patient_id: str,
    update_in: PatientMedicalRecordUpdate,
    background_tasks: BackgroundTasks,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật thông tin hồ sơ bệnh án người cao tuổi."""
    from sqlalchemy import select
    from sqlalchemy.orm import joinedload
    from app.models.elderly_profile import ElderlyProfile

    house_id = None
    patient_uuid = None
    # Thử chuyển đổi patient_id sang UUID phục vụ truy vấn chi tiết hồ sơ, bỏ qua ngoại lệ sai định dạng
    try:
        patient_uuid = uuid.UUID(patient_id)
    except (ValueError, TypeError):
        pass

    target_profile = None
    if patient_uuid:
        res_prof = await db.execute(
            select(ElderlyProfile)
            .options(joinedload(ElderlyProfile.house))
            .where(ElderlyProfile.id == patient_uuid)
        )
        target_profile = res_prof.scalar_one_or_none()
        if target_profile:
            house_id = target_profile.house_id

    # Lấy căn nhà mặc định theo tài khoản hiện tại nếu thiếu house_id và trả lỗi HTTP 404 nếu chưa có nhà
    if not house_id and current_user:
        house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
        # Trả về HTTP 404 khi người dùng chưa thuộc căn nhà nào để gắn với hồ sơ bệnh án.
        if not house:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Bạn chưa tham gia căn nhà nào.",
            )
        house_id = house.id

    if current_user and current_user.role not in ("admin", "doctor"):
        if house_id:
            house = target_profile.house if (target_profile and target_profile.house_id == house_id) else None
            if not house:
                from app.models.house import House
                house = await db.get(House, house_id)
            # Bắt buộc thành viên không phải chủ nhà phải có quyền quản lý hồ sơ trước khi sửa bệnh án.
            if house and house.owner_id != current_user.id:
                member = await crud_house.get_member_by_user(db, house.id, current_user.id)
                # Từ chối sửa hồ sơ bệnh án bằng HTTP 403 khi thành viên không có quyền quản lý bản ghi.
                if not member or not member.can_manage_records:
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="Chỉ Người sở hữu hoặc Bác sĩ phụ trách mới có quyền chỉnh sửa hồ sơ bệnh án.",
                    )

    res_record = await crud_elderly.update_medical_record(
        db=db,
        patient_id_or_serial=patient_id,
        update_in=update_in,
        house_id=house_id,
    )

    # Kiểm tra bản ghi hồ sơ y tế sau truy vấn có tồn tại không, trả về lỗi HTTP 404 nếu thiếu
    if not res_record:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy hồ sơ người cao tuổi yêu cầu.",
        )

    raw_record_id = getattr(res_record, "id", None)
    record_id = f"{raw_record_id}" if raw_record_id is not None else patient_id

    # Đồng bộ bộ nhớ đệm lâm sàng bác sĩ nếu có
    try:
        from app.crud.crud_doctor import crud_doctor
        crud_doctor.sync_clinical_store(
            elderly_ids=[record_id, patient_id],
            update_data={
                "drug_allergies": update_in.drug_allergies,
                "food_allergies": update_in.food_allergies,
                "dietary_notes": update_in.dietary_notes,
                "blood_type": update_in.blood_type,
                "height_cm": update_in.height_cm,
                "weight_kg": update_in.weight_kg,
                "conditions": update_in.conditions,
            },
        )
    except Exception:
        pass

    # Gửi thông báo cho Bác sĩ phụ trách căn nhà ở background (không chặn API phản hồi)
    if house_id:
        updater_name = current_user.full_name if (current_user and current_user.full_name) else "Chủ nhà"
        patient_name = res_record.name or "người cao tuổi"
        detail_parts = []
        if update_in.drug_allergies is not None and update_in.drug_allergies != "":
            detail_parts.append(f"Dị ứng thuốc: {update_in.drug_allergies}")
        if update_in.food_allergies is not None and update_in.food_allergies != "":
            detail_parts.append(f"Dị ứng thức ăn: {update_in.food_allergies}")
        if update_in.dietary_notes is not None and update_in.dietary_notes != "":
            detail_parts.append(f"Chế độ ăn: {update_in.dietary_notes}")
        if update_in.conditions is not None:
            detail_parts.append(f"Tiền sử bệnh lý: {', '.join(c.name for c in update_in.conditions)}")
        background_tasks.add_task(
            _notify_doctors_medical_record_background,
            house_id=house_id,
            record_id=record_id,
            patient_name=patient_name,
            updater_id=current_user.id if current_user else None,
            updater_name=updater_name,
            detail_parts=detail_parts,
        )

    return res_record


@router.get("/{patient_id}/vitals", response_model=List[VitalOut])
async def get_patient_vitals(
    patient_id: str,
    target_date: Optional[str] = Query(None, description="Ngày lọc (YYYY-MM-DD)"),
    limit: int = Query(100, ge=1, le=5000),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Lấy dữ liệu sinh hiệu chuỗi thời gian của bệnh nhân / người cao tuổi theo ngày."""
    return await crud_vital.get_history(
        db=db,
        device_id="BLE_BAND_001",
        limit=limit,
        target_date=target_date,
    )


@router.post("/{patient_id}/face-enroll")
async def enroll_patient_face(
    patient_id: str,
    file: UploadFile = File(...),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Đăng ký khuôn mặt người cao tuổi trực tiếp qua Hồ sơ bệnh án.
    Chấp nhận tệp ảnh tải lên (JPG / PNG) từ điện thoại hoặc máy tính.
    """
    house_id = None
    # Xác định căn nhà mặc định của người dùng đang đăng nhập và trả lỗi HTTP 404 nếu chưa tham gia nhà nào
    if current_user:
        house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
        # Chặn đăng ký khuôn mặt bằng HTTP 404 nếu tài khoản hiện tại chưa tham gia căn nhà nào.
        if not house:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Bạn chưa tham gia căn nhà nào.",
            )
        house_id = house.id
        # Kiểm tra thành viên không phải chủ nhà, bác sĩ hay admin phải có quyền quản lý mới được đăng ký ảnh.
        if current_user.role not in ("admin", "doctor") and house.owner_id != current_user.id:
            member = await crud_house.get_member_by_user(db, house.id, current_user.id)
            # Chặn cập nhật khuôn mặt bằng HTTP 403 nếu thành viên trong nhà không được cấp quyền quản lý hồ sơ.
            if not member or not member.can_manage_records:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Chỉ Người sở hữu hoặc Bác sĩ phụ trách mới có quyền cập nhật khuôn mặt người cao tuổi.",
                )

    # Kiểm tra tệp ảnh khuôn mặt đầu vào có rỗng không, trả về lỗi HTTP 400 nếu thiếu ảnh chân dung
    if not file:
        raise HTTPException(status_code=400, detail="Vui lòng cung cấp tệp ảnh chân dung khuôn mặt.")

    # Đọc dữ liệu bytes từ tệp ảnh tải lên và gọi đăng ký khuôn mặt, trả lỗi HTTP 400 nếu sai định dạng
    try:
        if hasattr(file, "read"):
            content = await file.read()
        elif isinstance(file, bytes):
            content = file
        else:
            raise HTTPException(status_code=400, detail="Định dạng tệp không hợp lệ.")

        return await crud_elderly.enroll_face(
            db=db,
            patient_id_or_serial=patient_id,
            image_bytes=content,
            house_id=house_id,
        )
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi hệ thống khi đăng ký khuôn mặt: {exc}")


async def _get_ingest_camera(device_id: uuid.UUID, authorization: str, db: AsyncSession):
    """Xác thực token ingest của camera và trả về thiết bị CAMERA đã gán vào nhà (404 nếu chưa gán)."""
    from app.api.rest.endpoints.camera.camera_archive import authenticate_ingest
    from app.models.device import Device

    authenticate_ingest(device_id, authorization)
    camera = await db.get(Device, device_id)
    if not camera or camera.device_type != "CAMERA" or not camera.house_id:
        raise HTTPException(status_code=404, detail="Camera is not assigned to a house")
    return camera


@router.get("/enrolled-relatives")
async def get_enrolled_relatives(
    response: Response,
    device_id: uuid.UUID = Query(...),
    authorization: str = Header(default=""),
    db: AsyncSession = Depends(get_db),
):
    """
    API cho Edge Hub lấy ảnh đại diện của người thân trong nhà để hiện tên thay cho "Khách".
    Gồm chủ hộ / thành viên ACTIVE có ảnh đại diện; không gồm bác sĩ và người cao tuổi.
    Tách khỏi `/enrolled-faces` vì mọi khuôn mặt trong danh sách đó đều được báo động té ngã.
    """
    from sqlalchemy import or_, select
    from app.models.house import House, HouseMember

    camera = await _get_ingest_camera(device_id, authorization, db)
    # Camera gọi API này mỗi 60s nên gửi kèm chế độ nhà: chỉ chế độ Xa mới tìm người lạ / cụ ra khỏi khung hình.
    house = await db.get(House, camera.house_id)
    response.headers["X-House-Mode"] = str(getattr(house, "current_mode", None) or "HOME")
    owner = select(House.owner_id).where(House.id == camera.house_id)
    members = select(HouseMember.user_id).where(
        HouseMember.house_id == camera.house_id,
        HouseMember.status == "ACTIVE",
        HouseMember.role_in_house != "DOCTOR",
    )
    res = await db.execute(select(User).where(
        or_(User.id.in_(owner), User.id.in_(members)),
        User.is_active.is_(True),
        User.role.notin_(("doctor", "elderly")),
        User.avatar_url.like("data:image%"),
    ))
    return [
        {"user_id": str(u.id), "full_name": u.full_name, "face_image": u.avatar_url}
        for u in res.scalars().all()
    ]


@router.get("/enrolled-faces")
async def get_enrolled_faces(
    device_id: uuid.UUID = Query(...),
    authorization: str = Header(default=""),
    db: AsyncSession = Depends(get_db),
):
    """
    API cho Edge Hub đồng bộ danh sách khuôn mặt người cao tuổi trong nhà.
    Dữ liệu sinh trắc học: chỉ camera có token ingest hợp lệ, và chỉ bệnh nhân cùng nhà với camera.
    """
    import json
    from sqlalchemy import select
    from app.models.elderly_profile import ElderlyProfile

    camera = await _get_ingest_camera(device_id, authorization, db)
    res = await db.execute(select(ElderlyProfile).where(
        ElderlyProfile.face_embedding.isnot(None), ElderlyProfile.house_id == camera.house_id))
    profiles = res.scalars().all()

    return [
        {
            "elderly_id": str(p.id),
            "full_name": p.full_name,
            "avatar_url": p.avatar_url,
            "face_image": getattr(p, "face_image_b64", None),
            "face_embedding": json.loads(p.face_embedding) if p.face_embedding else [],
        }
        for p in profiles
    ]


# Kiểm tra quyền xem hoặc quản lý lịch khám của người dùng trong hộ gia đình.
async def _ensure_house_access(
    db: AsyncSession,
    current_user: Optional[User],
    house_id: Optional[uuid.UUID],
    require_manage: bool = False,
) -> None:
    if not current_user or current_user.role in ("admin", "doctor") or not house_id:
        return
    from app.models.house import House

    house = await db.get(House, house_id)
    owner_id = getattr(house, "owner_id", None) if house else None
    # Kiểm tra quyền thành viên ACTIVE đối với người không phải chủ hộ để chặn xem lịch khám bằng lỗi HTTP 403
    if house and owner_id is not None and owner_id != current_user.id:
        member = await crud_house.get_member_by_user(db, house.id, current_user.id)
        # Chặn truy cập lịch khám bằng HTTP 403 nếu không phải thành viên hoặc trạng thái thành viên chưa kích hoạt.
        if not member or getattr(member, "status", "ACTIVE") != "ACTIVE":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Bạn không có quyền truy cập lịch khám của hộ gia đình này.",
            )
        # Từ chối quyền xem lịch khám bằng HTTP 403 khi thành viên bị tắt quyền xem thông tin sức khỏe.
        if not require_manage and getattr(member, "can_view_health", True) is False:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Bạn không có quyền xem thông tin sức khỏe của hộ gia đình này.",
            )
        if require_manage:
            role_in_house = getattr(member, "role_in_house", None)
            perms = getattr(member, "permissions", None)
            can_manage = (
                getattr(member, "can_manage_records", False)
                or role_in_house in ("OWNER", "CAREGIVER", "DOCTOR")
                or perms in ("ADMIN", "EDIT", "OPERATOR")
            )
            # Trả về HTTP 403 nếu thành viên thiếu quyền quản lý hồ sơ để đặt, sửa hoặc xác nhận lịch khám.
            if not can_manage:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Bạn cần quyền quản lý hồ sơ (Owner/Caregiver) để đặt, sửa hoặc xác nhận lịch khám.",
                )


# Tìm bác sĩ phụ trách của hộ gia đình hoặc bác sĩ hoạt động trong hệ thống.
async def _resolve_assigned_doctor(
    db: AsyncSession, house_id: Optional[uuid.UUID]
) -> tuple[Optional[uuid.UUID], str]:
    from app.models.house import HouseMember
    from sqlalchemy import or_, select

    if house_id:
        doc_stmt = (
            select(User)
            .join(HouseMember, HouseMember.user_id == User.id)
            .where(
                HouseMember.house_id == house_id,
                HouseMember.status == "ACTIVE",
                or_(
                    HouseMember.role_in_house.ilike("%doctor%"),
                    User.role == "doctor",
                ),
            )
            .limit(1)
        )
        doc_user = (await db.execute(doc_stmt)).scalar_one_or_none()
        if doc_user:
            return doc_user.id, doc_user.full_name

    doc_sys = (
        await db.execute(select(User).where(User.role == "doctor", User.is_active == True).limit(1))
    ).scalar_one_or_none()
    if doc_sys:
        return doc_sys.id, doc_sys.full_name
    return None, "Bác sĩ phụ trách"


# Chuyển đổi ngoại lệ ValueError khi thao tác lịch khám sang mã lỗi HTTP tương ứng.
def _map_patient_apt_error(exc: ValueError) -> HTTPException:
    msg = str(exc)
    low = msg.lower()
    # Ánh xạ chuỗi thông báo lỗi nghiệp vụ sang mã HTTP 404 khi thiếu dữ liệu, 409 khi trùng lịch hoặc 400
    if "không tìm thấy" in low:
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
    # Kiểm tra thông báo lỗi trùng lịch hoặc khung giờ để trả về HTTP 409 Conflict thay vì 400.
    if "trùng" in low or "đã có lịch khám" in low or "khung giờ này" in low:
        return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=msg)


# Tải lịch khám thuộc quyền quản lý của gia đình và kiểm tra trạng thái hợp lệ.
async def _load_family_owned_appointment(
    db: AsyncSession,
    patient_id: str,
    appointment_id: str,
    current_user: Optional[User],
):
    from app.crud.crud_appointment import crud_appointment

    # Ép kiểu UUID cho mã bệnh nhân và chặn chuỗi sai định dạng bằng lỗi HTTP 400.
    try:
        patient_uuid = uuid.UUID(patient_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID bệnh nhân không hợp lệ.")
    # Ép kiểu UUID cho mã lịch khám cần tải và báo HTTP 400 nếu sai định dạng.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID lịch khám không hợp lệ.")

    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Chặn truy cập bằng HTTP 404 khi lịch khám không tồn tại hoặc không thuộc bệnh nhân này.
    if not existing or existing.patient_id != patient_uuid:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch khám yêu cầu.")

    await _ensure_house_access(db, current_user, existing.house_id, require_manage=True)

    notes_str = existing.clinical_notes or ""
    is_confirmed_or_negotiating = (
        existing.status == "CONFIRMED"
        or "[ĐÃ XÁC NHẬN ĐÓN TIẾP]" in notes_str
        or "[BS dời lịch]" in notes_str
    )
    is_family_created = existing.created_by is not None and existing.created_by != existing.doctor_id
    # Ngăn gia đình hủy hoặc dời lịch chưa xác nhận do bác sĩ tạo bằng lỗi HTTP 403.
    if not is_family_created and not is_confirmed_or_negotiating:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ có thể hủy hoặc dời lịch khám do gia đình tự đặt.",
        )
    if (
        current_user is not None
        and current_user.role not in ("admin", "doctor")
        and not existing.house_id
        and existing.created_by != current_user.id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không có quyền thao tác trên lịch khám này.",
        )

    # Chặn sửa hoặc hủy bằng HTTP 400 nếu lịch khám không ở trạng thái sắp tới hoặc đã xác nhận.
    if existing.status not in ("UPCOMING", "CONFIRMED"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Chỉ có thể thao tác trên lịch khám đang ở trạng thái sắp tới.",
        )
    return patient_uuid, apt_uuid, existing


# Lấy danh sách khung giờ bận của bác sĩ phụ trách cho bệnh nhân.
@router.get(
    "/{patient_id}/appointments/busy-slots",
    response_model=List[BusySlotItem],
    summary="Khung giờ bận của bác sĩ phụ trách (không lộ PII bệnh nhân khác)",
)
async def get_patient_doctor_busy_slots(
    patient_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    from sqlalchemy import select
    from app.models.appointment import Appointment
    from app.models.elderly_profile import ElderlyProfile

    # Chuyển mã bệnh nhân sang UUID khi lấy giờ bận bác sĩ, báo HTTP 400 nếu sai định dạng.
    try:
        patient_uuid = uuid.UUID(patient_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID bệnh nhân không hợp lệ.")

    profile = await db.get(ElderlyProfile, patient_uuid)
    # Trả về HTTP 404 khi không tìm thấy hồ sơ người cao tuổi để tra giờ bận bác sĩ.
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")

    await _ensure_house_access(db, current_user, profile.house_id)

    doctor_id, _ = await _resolve_assigned_doctor(db, profile.house_id)
    if not doctor_id:
        return []

    stmt = (
        select(
            Appointment.id,
            Appointment.scheduled_at,
            Appointment.duration_minutes,
            Appointment.visit_type,
            Appointment.status,
            Appointment.created_by,
            Appointment.patient_id,
        )
        .where(
            Appointment.doctor_id == doctor_id,
            Appointment.status.in_(["UPCOMING", "CONFIRMED"]),
        )
        .order_by(Appointment.scheduled_at.asc())
    )
    from app.crud.crud_appointment import classify_busy_slot

    rows = (await db.execute(stmt)).all()
    return [
        BusySlotItem(
            id=str(aid),
            scheduled_at=sat,
            duration_minutes=dur or 30,
            visit_type=vt or "HOME_VISIT",
            kind=classify_busy_slot(st, created_by, doctor_id),
            is_own=(pid == patient_uuid),
        )
        for aid, sat, dur, vt, st, created_by, pid in rows
    ]


@router.get(
    "/{patient_id}/appointments",
    response_model=List[Any],
    summary="Danh sách lịch khám của bệnh nhân (Dành cho Người nhà & Người chăm sóc)",
)
async def get_patient_appointments(
    patient_id: str,
    status: Optional[str] = Query(None, description="Trạng thái lịch khám (UPCOMING | COMPLETED | CANCELLED | ALL)"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Người nhà xem danh sách các cuộc hẹn khám, tái khám của người cao tuổi ở chế độ chỉ đọc (Read-only)."""
    from app.crud.crud_appointment import build_appointment_response, crud_appointment
    from app.models.elderly_profile import ElderlyProfile

    # Kiểm tra định dạng UUID của mã bệnh nhân trước khi truy vấn danh sách lịch khám, lỗi trả 400.
    try:
        patient_uuid = uuid.UUID(patient_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="ID bệnh nhân không hợp lệ.")

    profile = await db.get(ElderlyProfile, patient_uuid)
    if profile:
        await _ensure_house_access(db, current_user, profile.house_id)

    try:
        await crud_appointment.expire_unconfirmed_doctor_appointments(
            db=db,
            patient_id=patient_uuid,
        )
    except Exception:
        pass

    records = await crud_appointment.get_appointments(
        db=db,
        patient_id=patient_uuid,
        status=status,
    )

    patient_name = (profile.full_name if (profile and profile.full_name) else "Bệnh nhân người cao tuổi")
    return await appointment_history.attach_last_events(
        db,
        [
            build_appointment_response(
                r,
                patient_name=patient_name,
                doctor_name=r.doctor.full_name if r.doctor else "Bác sĩ gia đình",
            )
            for r in records
        ],
    )


# Lấy lịch sử thay đổi và thao tác của một lịch khám bệnh nhân.
@router.get(
    "/{patient_id}/appointments/{appointment_id}/history",
    response_model=List[Any],
    summary="Lịch sử thao tác của một lịch khám (Người nhà)",
)
async def get_patient_appointment_history(
    patient_id: str,
    appointment_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    from app.crud.crud_appointment import crud_appointment

    # Xác thực đồng thời UUID bệnh nhân và lịch khám trước khi xem lịch sử, lỗi trả HTTP 400.
    try:
        patient_uuid = uuid.UUID(patient_id)
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="ID không hợp lệ.")
    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Trả về HTTP 404 khi tra lịch sử của lịch khám không tồn tại hoặc sai bệnh nhân.
    if not existing or existing.patient_id != patient_uuid:
        raise HTTPException(status_code=404, detail="Không tìm thấy lịch khám yêu cầu.")
    await _ensure_house_access(db, current_user, existing.house_id)
    return await appointment_history.list_events(db, apt_uuid)


@router.post(
    "/{patient_id}/appointments",
    response_model=AppointmentResponse,
    status_code=status.HTTP_201_CREATED,
)
@router.post(
    "/appointments",
    response_model=AppointmentResponse,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
async def request_patient_appointment(
    appointment_in: AppointmentCreate,
    patient_id: Optional[str] = None,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Người nhà đặt lịch hẹn hoặc yêu cầu lịch khám với Bác sĩ phụ trách."""
    from app.crud.crud_appointment import build_appointment_response, crud_appointment
    from app.models.elderly_profile import ElderlyProfile
    from app.services.notification.appointment_notify import (
        broadcast_alert_ws,
        format_vn_dt,
        send_appointment_fcm,
    )
    from sqlalchemy import select

    target_id_str = patient_id or appointment_in.patient_id
    # Kiểm tra UUID bệnh nhân khi đặt lịch khám mới và chặn mã sai định dạng với HTTP 400.
    try:
        patient_uuid = uuid.UUID(target_id_str)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="ID bệnh nhân không hợp lệ.")

    target_profile = await db.get(ElderlyProfile, patient_uuid)
    # Báo lỗi HTTP 404 khi người nhà đặt lịch khám cho hồ sơ người cao tuổi không tồn tại.
    if not target_profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")

    await _ensure_house_access(db, current_user, target_profile.house_id, require_manage=True)

    appointment_in.patient_id = str(target_profile.id)
    appointment_in.patient_name = target_profile.full_name

    # 1. Tìm bác sĩ phụ trách ngôi nhà
    doctor_id, doctor_name = await _resolve_assigned_doctor(db, target_profile.house_id)

    created_by = current_user.id if current_user else None

    # Tạo chuỗi lịch khám mới và ánh xạ lỗi nghiệp vụ sang mã HTTP 400, 404 hoặc 409.
    try:
        root_apt, _, _ = await crud_appointment.create_appointment_series(
            db=db,
            obj_in=appointment_in,
            doctor_id=doctor_id,
            created_by=created_by,
        )
    except ValueError as e:
        raise _map_patient_apt_error(e)
    await appointment_history.record(db, root_apt, "REQUESTED", current_user)

    # 2. Tạo Incident & bắn WebSocket/FCM thông báo cho Bác sĩ & các thành viên
    try:
        from app.models.incident import Incident
        from app.models.device import Device

        dev_res = await db.execute(select(Device.id).where(Device.house_id == target_profile.house_id).limit(1))
        dev_id = dev_res.scalar_one_or_none()
        if not dev_id:
            any_dev = await db.execute(select(Device.id).limit(1))
            dev_id = any_dev.scalar_one_or_none()

        req_user_name = current_user.full_name if current_user else "Người nhà"
        scheduled_str = format_vn_dt(root_apt.scheduled_at, "thời gian đã hẹn")
        msg = f"{req_user_name} đã đặt lịch khám cho {wearer_label(target_profile.full_name)} lúc {scheduled_str}."

        incident = None
        if dev_id:
            incident = Incident(
                device_id=dev_id,
                alert_type="APPOINTMENT_SCHEDULED",
                alert_level="LOW",
                message=msg,
                is_acknowledged=False,
                notes=f"PATIENT:{target_profile.id}|APPOINTMENT_REQUESTED|APT:{root_apt.id}",
            )
            db.add(incident)
            await db.commit()
            await db.refresh(incident)
            # Làm mới cache sự cố trên Redis sau khi đặt lịch khám và bỏ qua lỗi kết nối Redis.
            try:
                from app.services.redis import redis_service
                await redis_service.invalidate_incidents_cache()
            except Exception:
                pass

        await broadcast_alert_ws(
            {
                "type": "APPOINTMENT_SCHEDULED",
                "alert_type": "APPOINTMENT_SCHEDULED",
                "appointment_id": str(root_apt.id),
                "data": {
                    "id": str(incident.id) if incident else None,
                    "title": "🗓️ Gia đình yêu cầu lịch khám",
                    "appointment_id": str(root_apt.id),
                    "patient_id": str(target_profile.id),
                    "doctor_id": str(doctor_id) if doctor_id else None,
                    "created_by": str(created_by) if created_by else None,
                    "scheduled_at": root_apt.scheduled_at.isoformat(),
                    "message": msg,
                    "notes": f"PATIENT:{target_profile.id}|APPOINTMENT_REQUESTED|APT:{root_apt.id}",
                },
            }
        )
        if doctor_id:
            await send_appointment_fcm(
                db=db,
                target_house_id=None,
                doctor_id=doctor_id,
                title="🗓️ Gia đình yêu cầu lịch khám",
                body=msg,
                data={
                    "type": "APPOINTMENT_REQUESTED",
                    "appointment_id": str(root_apt.id),
                    "patient_id": str(target_profile.id),
                },
            )
    except Exception:
        pass

    return build_appointment_response(
        root_apt,
        patient_name=target_profile.full_name or "Bệnh nhân người cao tuổi",
        doctor_name=doctor_name,
    )


# Cập nhật hoặc dời lịch khám do gia đình đặt và thông báo cho bác sĩ.
@router.put(
    "/{patient_id}/appointments/{appointment_id}",
    response_model=AppointmentResponse,
    summary="Người nhà dời/cập nhật lịch khám tự đặt",
)
async def update_patient_appointment(
    patient_id: str,
    appointment_id: str,
    appointment_in: AppointmentUpdate,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    from sqlalchemy import select
    from app.crud.crud_appointment import (
        AUTO_CANCEL_UNCONFIRMED_REASON,
        build_appointment_response,
        crud_appointment,
        get_patient_names_map,
        is_unconfirmed_doctor_appointment_expired,
    )
    from app.models.device import Device
    from app.models.incident import Incident
    from app.services.notification.appointment_notify import (
        broadcast_alert_ws,
        format_vn_dt,
        send_appointment_fcm,
    )

    _, apt_uuid, existing_apt = await _load_family_owned_appointment(db, patient_id, appointment_id, current_user)
    before = appointment_history.snapshot(existing_apt)

    schedule_changed = (
        appointment_in.scheduled_at is not None
        or appointment_in.visit_type is not None
        or appointment_in.location is not None
    )

    # Cập nhật hoặc dời lịch khám và chuyển đổi lỗi trùng giờ, dữ liệu sai sang HTTP tương ứng.
    try:
        updated = await crud_appointment.update_appointment(
            db=db,
            appointment_id=apt_uuid,
            obj_in=appointment_in,
            reset_confirmation=schedule_changed,
            new_created_by=(current_user.id if (schedule_changed and current_user) else None),
        )
    except ValueError as e:
        raise _map_patient_apt_error(e)

    # Trả về HTTP 404 nếu lịch khám cần cập nhật hoặc dời không còn tồn tại trong hệ thống.
    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch khám yêu cầu.")
    await appointment_history.record(db, updated, "UPDATED", current_user, before=before)

    patient_names = await get_patient_names_map(db, [updated.patient_id])
    patient_name = patient_names.get(updated.patient_id, "Bệnh nhân người cao tuổi")
    doctor_name = updated.doctor.full_name if updated.doctor else "Bác sĩ phụ trách"
    req_user_name = current_user.full_name if current_user else "Người nhà"
    scheduled_str = format_vn_dt(updated.scheduled_at, "thời gian đã hẹn")
    notify_msg = f"{req_user_name} đã dời lịch khám của {wearer_label(patient_name)} sang {scheduled_str}."

    # Tìm thiết bị đại diện để lưu sự cố dời lịch và gửi thông báo nhưng bỏ qua nếu lỗi.
    try:
        dev_stmt = (
            select(Device.id).where(Device.house_id == updated.house_id).limit(1)
            if updated.house_id
            else select(Device.id).limit(1)
        )
        dev_id = (await db.execute(dev_stmt)).scalar_one_or_none()
        if not dev_id:
            dev_id = (await db.execute(select(Device.id).limit(1))).scalar_one_or_none()

        inc_id_str = f"inc-rescheduled-{updated.id}"
        doc_tag = f"USER:{updated.doctor_id}|" if updated.doctor_id else ""
        notes_str = f"{doc_tag}APPOINTMENT_REQUESTED|PATIENT:{updated.patient_id}|APT:{updated.id}"
        if dev_id:
            resched_inc = Incident(
                device_id=dev_id,
                alert_type="APPOINTMENT_RESCHEDULED",
                alert_level="LOW",
                message=notify_msg,
                is_acknowledged=False,
                notes=notes_str,
            )
            db.add(resched_inc)
            await db.commit()
            await db.refresh(resched_inc)
            inc_id_str = str(resched_inc.id)
            # Xóa cache sự cố trên Redis sau khi dời lịch khám và không để lỗi cache chặn phản hồi.
            try:
                from app.services.redis import redis_service
                await redis_service.invalidate_incidents_cache()
            except Exception:
                pass

        await broadcast_alert_ws(
            {
                "type": "APPOINTMENT_RESCHEDULED",
                "alert_type": "APPOINTMENT_RESCHEDULED",
                "appointment_id": str(updated.id),
                "patient_id": str(updated.patient_id),
                "data": {
                    "id": inc_id_str,
                    "alert_type": "APPOINTMENT_RESCHEDULED",
                    "appointment_id": str(updated.id),
                    "patient_id": str(updated.patient_id),
                    "doctor_id": str(updated.doctor_id) if updated.doctor_id else None,
                    "created_by": str(current_user.id) if current_user else None,
                    "scheduled_at": updated.scheduled_at.isoformat() if updated.scheduled_at else None,
                    "message": notify_msg,
                    "notes": notes_str,
                },
            }
        )
        if updated.doctor_id:
            await send_appointment_fcm(
                db=db,
                target_house_id=None,
                doctor_id=updated.doctor_id,
                title="🗓️ Gia đình đã dời lịch khám",
                body=notify_msg,
                data={
                    "type": "APPOINTMENT_RESCHEDULED",
                    "appointment_id": str(updated.id),
                    "patient_id": str(updated.patient_id),
                },
            )
    except Exception:
        pass

    return build_appointment_response(
        updated,
        patient_name=patient_name,
        doctor_name=doctor_name,
    )


# Hủy lịch khám do gia đình đặt, ghi nhận lịch sử và báo cho bác sĩ.
@router.post(
    "/{patient_id}/appointments/{appointment_id}/cancel",
    response_model=AppointmentResponse,
    summary="Người nhà hủy lịch khám tự đặt",
)
async def cancel_patient_appointment(
    patient_id: str,
    appointment_id: str,
    cancel_in: Optional[FamilyAppointmentCancelRequest] = Body(default=None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    from sqlalchemy import or_, select
    from app.crud.crud_appointment import (
        AUTO_CANCEL_UNCONFIRMED_REASON,
        build_appointment_response,
        crud_appointment,
        get_patient_names_map,
        is_unconfirmed_doctor_appointment_expired,
    )
    from app.models.incident import Incident
    from app.services.notification.appointment_notify import (
        broadcast_alert_ws,
        format_vn_dt,
        send_appointment_fcm,
    )

    _, apt_uuid, _ = await _load_family_owned_appointment(db, patient_id, appointment_id, current_user)
    reason = (cancel_in.cancellation_reason if cancel_in else None) or "Gia đình hủy yêu cầu lịch khám"

    # Thực hiện hủy lịch khám và trả về HTTP 400 nếu vi phạm điều kiện trạng thái hủy.
    try:
        cancelled = await crud_appointment.cancel_appointment(
            db=db, appointment_id=apt_uuid, cancellation_reason=reason
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    # Trả về HTTP 404 khi không tìm thấy lịch khám cần hủy trong cơ sở dữ liệu.
    if not cancelled:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch khám yêu cầu.")
    await appointment_history.record(db, cancelled, "CANCELLED", current_user, note=reason)

    patient_names = await get_patient_names_map(db, [cancelled.patient_id])
    patient_name = patient_names.get(cancelled.patient_id, "Bệnh nhân người cao tuổi")
    doctor_name = cancelled.doctor.full_name if cancelled.doctor else "Bác sĩ phụ trách"
    req_user_name = current_user.full_name if current_user else "Người nhà"
    scheduled_str = format_vn_dt(cancelled.scheduled_at, "thời gian đã hẹn")
    notify_msg = (
        f"{req_user_name} đã hủy lịch khám của {wearer_label(patient_name)} lúc {scheduled_str}. "
        f"Lý do: {(cancelled.cancellation_reason or reason).strip().rstrip('.')}."
    )

    # Đánh dấu đã xử lý các cảnh báo đặt hoặc dời lịch liên quan và báo hủy qua WS, FCM.
    try:
        inc_stmt = select(Incident).where(
            Incident.alert_type.in_(["APPOINTMENT_SCHEDULED", "APPOINTMENT_RESCHEDULED"]),
            or_(
                Incident.notes == str(apt_uuid),
                Incident.notes.contains(f"APT:{apt_uuid}"),
            ),
        )
        related_incidents = list((await db.execute(inc_stmt)).scalars().all())
        for inc in related_incidents:
            inc.is_acknowledged = True
            inc.acknowledged_at = datetime.now(timezone.utc)
            inc.acknowledged_by = current_user.id if current_user else None
        # Chỉ commit cơ sở dữ liệu khi có sự cố đặt hoặc dời lịch liên quan vừa được đánh dấu đã đọc.
        if related_incidents:
            await db.commit()
        # Xóa cache danh sách sự cố trên Redis sau khi hủy lịch và bỏ qua nếu Redis gián đoạn.
        try:
            from app.services.redis import redis_service
            await redis_service.invalidate_incidents_cache()
        except Exception:
            pass

        await broadcast_alert_ws(
            {
                "type": "APPOINTMENT_CANCELLED",
                "alert_type": "APPOINTMENT_CANCELLED",
                "appointment_id": str(cancelled.id),
                "patient_id": str(cancelled.patient_id),
                "cancellation_reason": cancelled.cancellation_reason,
                "data": {
                    "id": f"inc-cancelled-{cancelled.id}",
                    "appointment_id": str(cancelled.id),
                    "patient_id": str(cancelled.patient_id),
                    "patient_name": patient_name,
                    "doctor_id": str(cancelled.doctor_id) if cancelled.doctor_id else None,
                    "cancellation_reason": cancelled.cancellation_reason,
                    "message": notify_msg,
                },
            }
        )
        if cancelled.doctor_id:
            await send_appointment_fcm(
                db=db,
                target_house_id=None,
                doctor_id=cancelled.doctor_id,
                title="🗓️ Gia đình đã hủy lịch khám",
                body=notify_msg,
                data={
                    "type": "APPOINTMENT_CANCELLED",
                    "appointment_id": str(cancelled.id),
                    "patient_id": str(cancelled.patient_id),
                    "cancellation_reason": cancelled.cancellation_reason,
                },
            )
    except Exception:
        pass

    return build_appointment_response(
        cancelled,
        patient_name=patient_name,
        doctor_name=doctor_name,
    )


# Xử lý xác nhận lịch khám sắp tới của bác sĩ và ghi lại lịch sử.
async def _execute_confirm_appointment(
    appointment_id: str,
    current_user: Optional[User],
    db: AsyncSession,
    patient_id: Optional[str] = None,
):
    import uuid
    import logging
    from app.crud.crud_appointment import (
        AUTO_CANCEL_UNCONFIRMED_REASON,
        build_appointment_response,
        crud_appointment,
        get_patient_names_map,
        is_unconfirmed_doctor_appointment_expired,
    )
    from app.schemas.appointment import AppointmentStatusEnum
    from app.services.notification.appointment_notify import notify_doctor_appointment_confirmed

    logger = logging.getLogger("appointments")

    patient_uuid: Optional[uuid.UUID] = None
    # Chỉ kiểm tra định dạng UUID mã bệnh nhân khi endpoint truyền tham số này, sai thì báo HTTP 400.
    if patient_id is not None:
        # Xác thực chuỗi UUID của mã bệnh nhân khi xác nhận lịch khám và trả HTTP 400 nếu sai.
        try:
            patient_uuid = uuid.UUID(patient_id)
        except (ValueError, TypeError):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID bệnh nhân không hợp lệ.")

    # Ép kiểu UUID cho mã lịch khám cần xác nhận và báo HTTP 400 nếu chuỗi không hợp lệ.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID lịch khám không hợp lệ.")

    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Chặn xác nhận bằng HTTP 404 nếu lịch khám không tồn tại trong cơ sở dữ liệu.
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch khám yêu cầu.")
    # Ngăn xác nhận nhầm lịch của bệnh nhân khác bằng lỗi HTTP 404 khi có truyền mã bệnh nhân.
    if patient_uuid is not None and existing.patient_id != patient_uuid:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch khám của bệnh nhân này.")

    await _ensure_house_access(db, current_user, existing.house_id, require_manage=True)

    # Chặn xác nhận bằng HTTP 400 nếu lịch khám không còn ở trạng thái sắp tới UPCOMING.
    if existing.status != AppointmentStatusEnum.UPCOMING.value:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Chỉ có thể xác nhận lịch khám đang ở trạng thái sắp tới (UPCOMING).",
        )

    # Nếu lịch bác sĩ đặt đã quá 24 giờ chưa xác nhận -> tự động hủy và từ chối xác nhận
    if is_unconfirmed_doctor_appointment_expired(existing):
        cancelled = await crud_appointment.cancel_appointment(
            db, apt_uuid, AUTO_CANCEL_UNCONFIRMED_REASON
        )
        if cancelled:
            await appointment_history.record(
                db, cancelled, "CANCELLED", None, note=AUTO_CANCEL_UNCONFIRMED_REASON
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Lịch khám đã tự động hủy do quá 24 giờ người nhà chưa xác nhận.",
        )

    # Cập nhật xác nhận lịch khám kèm báo bác sĩ và chuyển ValueError nghiệp vụ sang lỗi HTTP 400.
    try:
        apt = await notify_doctor_appointment_confirmed(
            db=db,
            appointment_id=apt_uuid,
            ack_user=current_user,
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    # Trả về HTTP 404 nếu không tìm thấy bản ghi lịch khám sau bước xác nhận với bác sĩ.
    if not apt:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch khám yêu cầu.")
    await appointment_history.record(db, apt, "CONFIRMED", current_user)

    logger.info(
        "[FAMILY APPOINTMENT CONFIRMED] Người thân đã xác nhận lịch hẹn %s của Bác sĩ %s vào %s.",
        apt.id,
        apt.doctor.full_name if apt.doctor else "phụ trách",
        apt.scheduled_at,
    )

    patient_names = await get_patient_names_map(db, [apt.patient_id])
    doctor_name = apt.doctor.full_name if apt.doctor else "Bác sĩ gia đình"
    return build_appointment_response(
        apt,
        patient_name=patient_names.get(apt.patient_id, "Bệnh nhân người cao tuổi"),
        doctor_name=doctor_name,
    )


# Endpoint để người nhà xác nhận lịch khám theo mã bệnh nhân và lịch hẹn.
@router.post(
    "/{patient_id}/appointments/{appointment_id}/confirm",
    response_model=Any,
    summary="Chủ nhà hoặc Người thân xác nhận lịch khám của Bác sĩ",
)
async def confirm_patient_appointment_by_patient(
    patient_id: str,
    appointment_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    return await _execute_confirm_appointment(appointment_id, current_user, db, patient_id=patient_id)


# Endpoint để chủ nhà hoặc người thân xác nhận lịch khám theo mã lịch hẹn.
@router.post(
    "/appointments/{appointment_id}/confirm",
    response_model=Any,
    summary="Chủ nhà hoặc Người thân xác nhận lịch khám của Bác sĩ",
)
async def confirm_patient_appointment(
    appointment_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    return await _execute_confirm_appointment(appointment_id, current_user, db)


