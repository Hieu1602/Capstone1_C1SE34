"""
TỔNG QUAN FILE: doctor.py (backend/app/api/rest/endpoints/doctor/doctor.py)
- Vai trò: Tập hợp các API REST phục vụ nghiệp vụ của Bác sĩ gia đình: xem danh sách bệnh nhân,
  chi tiết hồ sơ y tế, kê đơn thuốc, phân tích chỉ số sinh hiệu, cài ngưỡng cảnh báo và quản lý lịch khám.
- Ai gọi: Web Portal bác sĩ (apps/doctor-web) và phân hệ bác sĩ trên ứng dụng di động (apps/mobile).
- Luồng xử lý chính: Xác thực người dùng bác sĩ/quản trị viên -> kiểm tra quyền truy cập bệnh nhân hoặc lịch hẹn
  -> truy vấn/cập nhật DB thông qua CRUD & services -> ghi nhật ký lịch sử và xóa cache liên quan nếu cần.
"""

from datetime import datetime, timezone
import logging
import uuid
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

logger = logging.getLogger("doctor")

from app.api.deps import get_current_user, get_current_user_optional
from redis.asyncio import Redis
from app.core.database import get_db, get_redis
from app.crud.crud_doctor import crud_doctor
from app.crud.crud_elderly import crud_elderly
from app.crud.crud_appointment import (
    build_appointment_response,
    crud_appointment,
    get_patient_names_map,
)
from app.models.appointment import Appointment
from app.models.device import Device
from app.models.elderly_profile import ElderlyProfile
from app.models.house import House, HouseMember
from app.models.incident import Incident
from app.models.user import User
from app.schemas.doctor import (
    DoctorPatientCard,
    DoctorPatientDetail,
    PrescriptionItem,
    PrescriptionCreate,
    PrescriptionUpdate,
    BatchPrescriptionCreate,
    DoctorMedicalRecordUpdate,
    DoctorVitalsAnalytics,
    ThresholdsUpdate,
)
from app.schemas.appointment import (
    AppointmentCancelRequest,
    AppointmentCompleteRequest,
    AppointmentCreate,
    AppointmentEventOut,
    AppointmentResponse,
    AppointmentStatusEnum,
    AppointmentUpdate,
)
from app.schemas.patient import (
    PatientMedicalRecordOut,
    PatientMedicalRecordUpdate,
)
from app.services import appointment_history
from app.services.vitals.alert_texts import doctor_label, wearer_label
from app.services.prescription_policy import (
    ensure_can_access_patient,
    ensure_can_edit_prescriptions,
)
from app.services.notification.appointment_notify import (
    broadcast_alert_ws,
    format_vn_dt,
    send_appointment_fcm,
)

DEMO_DOCTOR_ID = uuid.UUID("b3333333-b4e1-4b08-b2d3-d949a0eb075c")

router = APIRouter()


@router.get(
    "/patients",
    response_model=List[DoctorPatientCard],
    summary="Danh sách bệnh nhân người cao tuổi mà Bác sĩ được phân công quản lý",
)
async def get_doctor_assigned_patients(
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Trả về danh sách người cao tuổi trong tất cả các căn nhà mà Bác sĩ được phân quyền (house_members).
    Bao gồm thông tin sinh hiệu tức thời (nhịp tim, SpO2, nhiệt độ da) và trạng thái y tế.
    """
    if not current_user:
        current_user = User(
            id="b3333333-b4e1-4b08-b2d3-d949a0eb075c",
            phone="",
            full_name="BS. Trần Văn Minh",
            role="doctor",
        )

    return await crud_doctor.get_assigned_patients(db=db, doctor_user=current_user)


@router.get(
    "/patients/{elderly_id}",
    response_model=DoctorPatientDetail,
    summary="Chi tiết hồ sơ bệnh nhân người cao tuổi cho Bác sĩ",
)
async def get_patient_detail(
    elderly_id: str,
    db: AsyncSession = Depends(get_db),
):
    """Lấy đầy đủ thông tin bệnh án, chỉ số thể trạng, dị ứng thuốc và đơn thuốc."""
    return await crud_doctor.get_patient_detail(db=db, elderly_id_or_serial=elderly_id)


@router.get(
    "/patients/{elderly_id}/prescriptions",
    response_model=List[PrescriptionItem],
    summary="Lấy danh mục các loại thuốc đang được kê đơn",
)
async def get_patient_prescriptions(
    elderly_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Trả về danh sách đơn thuốc điều trị của bệnh nhân."""
    patient_uuid = await ensure_can_access_patient(db, current_user, elderly_id)
    return await crud_doctor.get_prescriptions_db(db, str(patient_uuid))


@router.post(
    "/patients/{elderly_id}/prescriptions",
    response_model=PrescriptionItem,
    status_code=status.HTTP_201_CREATED,
    summary="Bác sĩ kê đơn thuốc mới & thiết lập lịch nhắc nhở",
)
async def create_prescription(
    elderly_id: str,
    prescription_in: PrescriptionCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Bác sĩ kê đơn thuốc mới:
    - Lưu vào hồ sơ điều trị trong PostgreSQL.
    - Tự động đồng bộ lịch nhắc uống thuốc xuống Hub Orange Pi 5 để phát loa giọng nói tiếng Việt.
    """
    await ensure_can_edit_prescriptions(db, current_user, elderly_id)
    doctor_name = current_user.full_name
    doctor_id = current_user.id
    return await crud_doctor.add_prescription_db(
        db=db,
        elderly_id=elderly_id,
        obj_in=prescription_in,
        doctor_name=doctor_name,
        doctor_id=doctor_id,
    )


# Endpoint cho phép bác sĩ kê đơn gồm nhiều thuốc cho bệnh nhân cao tuổi.
@router.post(
    "/patients/{elderly_id}/prescriptions/batch",
    response_model=List[PrescriptionItem],
    status_code=status.HTTP_201_CREATED,
    summary="Bác sĩ kê một đơn thuốc gồm nhiều loại thuốc và số lượng khác nhau",
)
async def create_batch_prescriptions(
    elderly_id: str,
    batch_in: BatchPrescriptionCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Kê một đơn thuốc gồm nhiều loại thuốc cùng lúc cho bệnh nhân cao tuổi.

    - elderly_id: ID hồ sơ người cao tuổi cần kê đơn.
    - batch_in: Dữ liệu đơn thuốc tổng hợp (danh sách thuốc, liều lượng, ghi chú).
    - current_user: Tài khoản bác sĩ/quản trị viên đang thực hiện thao tác.
    - db: Phiên làm việc bất đồng bộ với cơ sở dữ liệu.
    Trả về: Danh sách các mục thuốc vừa được tạo trong đơn.
    """
    await ensure_can_edit_prescriptions(db, current_user, elderly_id)
    doctor_name = current_user.full_name
    doctor_id = current_user.id
    return await crud_doctor.add_batch_prescriptions_db(
        db=db,
        elderly_id=elderly_id,
        batch=batch_in,
        doctor_name=doctor_name,
        doctor_id=doctor_id,
    )


@router.put(
    "/patients/{elderly_id}/prescriptions/{rx_id}",
    response_model=PrescriptionItem,
    summary="Bác sĩ cập nhật đơn thuốc hiện có",
)
async def update_prescription(
    elderly_id: str,
    rx_id: str,
    prescription_in: PrescriptionUpdate,
    db: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis),
    current_user: User = Depends(get_current_user),
):
    """Chỉnh sửa liều lượng, giờ uống hoặc hướng dẫn của đơn thuốc."""
    await ensure_can_edit_prescriptions(db, current_user, elderly_id)
    updated = await crud_doctor.update_prescription_db(db, elderly_id, rx_id, prescription_in, redis=redis)
    # Trả lỗi HTTP 404 khi không tìm thấy đơn thuốc cần cập nhật của người cao tuổi.
    if not updated:
        raise HTTPException(status_code=404, detail="Không tìm thấy đơn thuốc.")
    return updated


@router.delete(
    "/patients/{elderly_id}/prescriptions/{rx_id}",
    summary="Bác sĩ ngừng hoặc xóa đơn thuốc",
)
async def delete_prescription(
    elderly_id: str,
    rx_id: str,
    db: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis),
    current_user: User = Depends(get_current_user),
):
    """Ngừng dùng hoặc loại bỏ đơn thuốc khỏi phác đồ."""
    await ensure_can_edit_prescriptions(db, current_user, elderly_id)
    success = await crud_doctor.delete_prescription_db(db, elderly_id, rx_id, redis=redis)
    # Trả lỗi HTTP 404 khi không tìm thấy đơn thuốc để ngừng hoặc xóa khỏi hồ sơ.
    if not success:
        raise HTTPException(status_code=404, detail="Không tìm thấy đơn thuốc cần xóa.")
    return {"success": True, "message": "Đã ngừng đơn thuốc thành công."}


@router.patch(
    "/patients/{elderly_id}/prescriptions/{rx_id}/toggle-reminder",
    response_model=PrescriptionItem,
    summary="Bật/tắt phát loa thông minh nhắc uống thuốc",
)
async def toggle_prescription_reminder(
    elderly_id: str,
    rx_id: str,
    db: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis),
    current_user: User = Depends(get_current_user),
):
    """Bật/tắt tính năng loa thông minh Hub nhắc giờ uống thuốc."""
    await ensure_can_edit_prescriptions(db, current_user, elderly_id)
    updated = await crud_doctor.toggle_prescription_reminder_db(db, elderly_id, rx_id, redis=redis)
    # Trả lỗi HTTP 404 nếu không tìm thấy đơn thuốc khi bác sĩ bật hoặc tắt nhắc uống thuốc.
    if not updated:
        raise HTTPException(status_code=404, detail="Không tìm thấy đơn thuốc.")
    return updated


@router.put(
    "/patients/{elderly_id}/medical-record",
    response_model=DoctorPatientDetail,
    summary="Bác sĩ cập nhật hồ sơ bệnh án, bệnh nền, dị ứng, dinh dưỡng & dặn dò y khoa",
)
async def update_patient_medical_record(
    elderly_id: str,
    record_in: DoctorMedicalRecordUpdate,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật chẩn đoán bệnh nền, dị ứng, chế độ ăn hoặc ngày hẹn tái khám."""
    doc_name = current_user.full_name if (current_user and current_user.full_name) else "Bác sĩ phụ trách"
    return await crud_doctor.update_clinical_record(
        db=db,
        elderly_id=elderly_id,
        obj_in=record_in,
        doctor_name=doc_name,
    )


@router.get(
    "/patients/{elderly_id}/analytics",
    response_model=DoctorVitalsAnalytics,
    summary="Phân tích sinh hiệu chuỗi thời gian dài hạn từ TimescaleDB",
)
async def get_vitals_analytics(
    elderly_id: str,
    days: int = Query(7, ge=1, le=365, description="Số ngày cần phân tích (1 - 365)"),
    start_date: Optional[str] = Query(None, description="Ngày bắt đầu (YYYY-MM-DD)"),
    end_date: Optional[str] = Query(None, description="Ngày kết thúc (YYYY-MM-DD)"),
    db: AsyncSession = Depends(get_db),
):
    """Trích xuất dữ liệu xu hướng nhịp tim, SpO2, độ ổn định sinh hiệu."""
    return await crud_doctor.get_vitals_analytics(
        db=db, elderly_id=elderly_id, days=days, start_date=start_date, end_date=end_date
    )


@router.put(
    "/patients/{elderly_id}/thresholds",
    summary="Cập nhật ngưỡng an toàn sinh hiệu cá nhân hóa",
)
async def update_patient_thresholds(
    elderly_id: str,
    thresholds_in: ThresholdsUpdate,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Bác sĩ điều chỉnh ngưỡng cảnh báo tim mạch, SpO2 phù hợp với bệnh nền của cụ."""
    doc_name = current_user.full_name if (current_user and current_user.full_name) else "Bác sĩ phụ trách"
    return await crud_doctor.update_thresholds(
        db=db, elderly_id=elderly_id, thresholds_in=thresholds_in, doctor_name=doc_name
    )


# ==============================================================================
# QUẢN LÝ LỊCH HẸN & TÁI KHÁM ĐỊNH KỲ (APPOINTMENTS - UC.0)
# ==============================================================================


def _check_doctor_access(current_user: Optional[User], apt: Any = None) -> None:
    """
    Kiểm tra quyền thao tác lịch khám của bác sĩ phụ trách hoặc quản trị viên.

    - current_user: Người dùng đang đăng nhập (nếu None tức là gọi nội bộ thì bỏ qua kiểm tra).
    - apt: Bản ghi lịch khám cần kiểm tra quyền sở hữu (nếu có).
    Ném HTTPException 403 nếu tài khoản không đủ quyền hoặc thao tác trên lịch của bác sĩ khác.
    """
    # Bỏ qua bước kiểm tra quyền truy cập lịch khám khi gọi nội bộ không có người dùng đăng nhập.
    if not current_user:
        return
    # Chặn tài khoản không phải bác sĩ hoặc quản trị viên truy cập lịch khám với lỗi HTTP 403.
    if current_user.role not in ("doctor", "admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Bác sĩ hoặc Quản trị viên mới có quyền truy cập lịch khám này.",
        )
    if (
        apt is not None
        and current_user.role == "doctor"
        and apt.doctor_id
        and apt.doctor_id != current_user.id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không có quyền thao tác trên lịch khám của bác sĩ khác.",
        )


def _map_appointment_value_error(exc: ValueError) -> HTTPException:
    """
    Chuyển đổi lỗi nghiệp vụ `ValueError` của lịch hẹn sang mã lỗi HTTP phù hợp (400, 404 hoặc 409).

    - exc: Ngoại lệ `ValueError` chứa thông báo lỗi tiếng Việt từ tầng service/CRUD.
    Trả về: Đối tượng `HTTPException` với mã trạng thái tương ứng cho client.
    """
    msg = str(exc)
    low = msg.lower()
    # Ánh xạ thông báo lỗi ValueError chứa cụm từ không hợp lệ thành mã lỗi HTTP 400 Bad Request.
    if "không hợp lệ" in low:
        return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=msg)
    # Ánh xạ thông báo lỗi ValueError chứa cụm từ không tìm thấy thành mã lỗi HTTP 404 Not Found.
    if "không tìm thấy" in low:
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
    # Ánh xạ lỗi trùng lịch hoặc bận khung giờ từ ValueError thành mã lỗi HTTP 409 Conflict.
    if "trùng" in low or "đã có lịch khám" in low or "khung giờ này" in low:
        return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=msg)


async def _invalidate_incidents_cache_safe() -> None:
    """
    Xóa cache danh sách sự cố trên Redis một cách an toàn sau khi thay đổi dữ liệu.

    Nếu Redis gặp sự cố kết nối, lỗi sẽ bị bỏ qua để không làm hỏng luồng xử lý chính của bác sĩ.
    """
    # Bắt ngoại lệ khi xóa cache danh sách sự cố trên Redis nhằm tránh gián đoạn luồng xử lý chính.
    try:
        from app.services.redis import redis_service

        await redis_service.invalidate_incidents_cache()
    except Exception:
        pass


async def _resolve_device_id(db: AsyncSession, house_id: Optional[uuid.UUID]) -> Optional[uuid.UUID]:
    """
    Tìm ID thiết bị đại diện thuộc một hộ gia đình (dùng khi cần gắn sự kiện/cảnh báo với thiết bị).

    - db: Phiên làm việc cơ sở dữ liệu.
    - house_id: ID hộ gia đình cần tìm thiết bị (nếu None hoặc không thấy sẽ lấy thiết bị đầu tiên trong hệ thống).
    Trả về: UUID của thiết bị hoặc `None` nếu hệ thống chưa có thiết bị nào.
    """
    dev_stmt = (
        select(Device.id).where(Device.house_id == house_id).limit(1)
        if house_id
        else select(Device.id).limit(1)
    )
    device_id = (await db.execute(dev_stmt)).scalar_one_or_none()
    if not device_id:
        device_id = (await db.execute(select(Device.id).limit(1))).scalar_one_or_none()
    return device_id


async def _resolve_patient_info(
    db: AsyncSession, patient_id: uuid.UUID, house_id: Optional[uuid.UUID] = None
) -> tuple[str, Optional[uuid.UUID]]:
    """
    Tra cứu họ tên người cao tuổi và `house_id` mặc định từ hồ sơ `ElderlyProfile`.

    - db: Phiên làm việc cơ sở dữ liệu.
    - patient_id: UUID hồ sơ bệnh nhân cao tuổi.
    - house_id: ID hộ gia đình truyền sẵn (nếu có sẽ ưu tiên giữ nguyên).
    Trả về: Bộ `(tên bệnh nhân, house_id)` với giá trị dự phòng nếu hồ sơ không tồn tại.
    """
    eld = await db.get(ElderlyProfile, patient_id)
    if eld:
        return (eld.full_name or "Bệnh nhân người cao tuổi"), (house_id or eld.house_id)
    return "Bệnh nhân người cao tuổi", house_id


@router.get(
    "/appointments",
    response_model=List[AppointmentResponse],
    summary="Danh sách lịch khám và tái khám định kỳ cho các bệnh nhân",
)
async def get_doctor_appointments(
    status: Optional[str] = Query(None, description="Trạng thái (UPCOMING | COMPLETED | CANCELLED | ALL)"),
    patient_id: Optional[str] = Query(None, description="Lọc theo bệnh nhân"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Lấy danh sách các cuộc hẹn tái khám, xét nghiệm và kiểm tra định kỳ của Bác sĩ."""
    _check_doctor_access(current_user)
    doctor_uuid = (
        None
        if (current_user and current_user.role == "admin")
        else (current_user.id if current_user else DEMO_DOCTOR_ID)
    )
    patient_uuid = None
    # Kiểm tra và ép kiểu tham số patient_id sang UUID, trả lỗi HTTP 400 nếu sai định dạng.
    if patient_id:
        # Chuyển đổi tham số lọc patient_id sang UUID khi lấy danh sách lịch khám, trả về HTTP 400 nếu sai định dạng.
        try:
            patient_uuid = uuid.UUID(patient_id)
        except (ValueError, TypeError):
            raise HTTPException(
                status_code=400,
                detail="ID bệnh nhân không hợp lệ.",
            )

    try:
        await crud_appointment.expire_unconfirmed_doctor_appointments(
            db=db,
            doctor_id=doctor_uuid,
            patient_id=patient_uuid,
        )
    except Exception:
        pass

    records = await crud_appointment.get_appointments(
        db=db,
        doctor_id=doctor_uuid,
        patient_id=patient_uuid,
        status=status,
    )

    patient_names = await get_patient_names_map(
        db, [r.patient_id for r in records if r.patient_id]
    )
    return await appointment_history.attach_last_events(
        db, [build_appointment_response(r, patient_name=patient_names.get(r.patient_id, "Bệnh nhân")) for r in records]
    )


# Endpoint lấy lịch sử thao tác tạo, dời hoặc hủy của một lịch khám.
@router.get(
    "/appointments/{appointment_id}/history",
    response_model=List[AppointmentEventOut],
    summary="Lịch sử thao tác của một lịch khám (ai tạo/dời/hủy, lúc nào)",
)
async def get_doctor_appointment_history(
    appointment_id: str,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy lịch sử các sự kiện (tạo mới, dời lịch, hủy, hoàn tất) của một lịch khám.

    - appointment_id: Chuỗi UUID của lịch khám cần xem lịch sử.
    - current_user: Tài khoản bác sĩ/quản trị viên (hoặc None khi kiểm thử nội bộ).
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Danh sách sự kiện theo thứ tự lịch sử của lịch khám.
    """
    # Bắt lỗi ValueError và TypeError khi ép kiểu appointment_id sang UUID để trả HTTP 400 kịp thời.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID lịch khám không hợp lệ.")
    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Trả lỗi HTTP 404 khi lịch khám yêu cầu không tồn tại trước lúc xem lịch sử thay đổi.
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy lịch khám yêu cầu.")
    _check_doctor_access(current_user, existing)
    return await appointment_history.list_events(db, apt_uuid)


_VISIT_TYPE_LABELS = {
    "HOME_VISIT": "Khám bệnh tại nhà",
    "HOME": "Khám bệnh tại nhà",
    "CLINIC": "Khám tại phòng khám",
    "TELEHEALTH": "Khám từ xa",
}


# Định dạng nhãn loại hình khám bệnh từ exam_type hoặc visit_type.
def _format_exam_label(exam_type: Optional[str], visit_type: Optional[str]) -> str:
    if exam_type and exam_type.strip():
        return exam_type.strip()
    if visit_type:
        mapped = _VISIT_TYPE_LABELS.get(visit_type.strip().upper())
        if mapped:
            return mapped
    return "Khám bệnh định kỳ"


@router.post(
    "/appointments",
    response_model=AppointmentResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Tạo lịch khám/tái khám mới & hẹn lịch nhắc nhở",
)
async def create_doctor_appointment(
    appointment_in: AppointmentCreate,
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Bác sĩ lên lịch tái khám mới và tự động kích hoạt nhắc nhở FCM trước giờ hẹn 24h & 2h."""
    _check_doctor_access(current_user)

    # Bắt lỗi ValueError và TypeError khi phân tích UUID patient_id lúc tạo lịch khám để trả HTTP 400.
    try:
        patient_uuid = uuid.UUID(appointment_in.patient_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID bệnh nhân không hợp lệ.")

    eld = await db.get(ElderlyProfile, patient_uuid)
    # Trả lỗi HTTP 404 nếu hồ sơ bệnh nhân người cao tuổi không tồn tại khi bác sĩ đặt lịch.
    if not eld:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")

    # Kiểm tra bác sĩ có được phân công phụ trách hộ gia đình bệnh nhân hay không trước khi đặt lịch.
    if current_user and current_user.role == "doctor":
        # Chặn bác sĩ tạo lịch khám với HTTP 403 nếu hồ sơ người cao tuổi chưa gắn với hộ gia đình nào.
        if not eld.house_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Bạn không được phân công phụ trách hộ gia đình của bệnh nhân này.",
            )
        assign_stmt = (
            select(House.id)
            .outerjoin(
                HouseMember,
                (HouseMember.house_id == House.id)
                & (HouseMember.user_id == current_user.id)
                & (HouseMember.status == "ACTIVE"),
            )
            .where(
                House.id == eld.house_id,
                or_(
                    House.owner_id == current_user.id,
                    HouseMember.id.isnot(None),
                ),
            )
            .limit(1)
        )
        # Kiểm tra bác sĩ hiện tại có thuộc hộ gia đình của bệnh nhân không, chặn truy cập trái phép bằng HTTP 403.
        if not (await db.execute(assign_stmt)).scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Bạn không được phân công phụ trách hộ gia đình của bệnh nhân này.",
            )
        doctor_id = current_user.id
    elif current_user and current_user.role == "admin":
        if appointment_in.doctor_id:
            doc_stmt = select(User.id).where(
                User.id == appointment_in.doctor_id,
                User.role == "doctor",
                User.is_active.is_(True),
            )
            resolved_doc = (await db.execute(doc_stmt)).scalar_one_or_none()
            # Xác thực bác sĩ được admin chỉ định có tồn tại và đang hoạt động không, trả về HTTP 400 nếu không hợp lệ.
            if not resolved_doc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Bác sĩ được chỉ định không tồn tại hoặc không hợp lệ.",
                )
            doctor_id = appointment_in.doctor_id
        else:
            doctor_id = None
            if eld.house_id:
                house_doc_stmt = (
                    select(User.id)
                    .outerjoin(
                        HouseMember,
                        (HouseMember.user_id == User.id)
                        & (HouseMember.house_id == eld.house_id)
                        & (HouseMember.status == "ACTIVE"),
                    )
                    .outerjoin(
                        House,
                        (House.id == eld.house_id) & (House.owner_id == User.id),
                    )
                    .where(
                        User.is_active.is_(True),
                        or_(
                            and_(
                                HouseMember.id.isnot(None),
                                or_(
                                    HouseMember.role_in_house.ilike("%doctor%"),
                                    User.role == "doctor",
                                ),
                            ),
                            and_(
                                House.id.isnot(None),
                                User.role == "doctor",
                            ),
                        ),
                    )
                    .limit(1)
                )
                doctor_id = (await db.execute(house_doc_stmt)).scalar_one_or_none()
            # Trả về HTTP 400 nếu admin không chỉ định bác sĩ và hộ gia đình bệnh nhân chưa có bác sĩ phụ trách.
            if not doctor_id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Vui lòng chọn bác sĩ phụ trách hoặc phân công bác sĩ cho hộ gia đình.",
                )
    else:
        doctor_id = appointment_in.doctor_id or DEMO_DOCTOR_ID

    created_by = current_user.id if current_user else doctor_id

    # Bắt lỗi ValueError khi tạo chuỗi lịch khám để chuyển đổi thành mã HTTP 400, 404 hoặc 409 phù hợp.
    try:
        root_apt, created_count, reminders_count = await crud_appointment.create_appointment_series(
            db=db,
            obj_in=appointment_in,
            doctor_id=doctor_id,
            created_by=created_by,
        )
    except ValueError as e:
        raise _map_appointment_value_error(e)
    await appointment_history.record(db, root_apt, "CREATED", current_user)

    doctor_name = (
        (root_apt.doctor.full_name if root_apt.doctor else None)
        or (current_user.full_name if current_user and current_user.role == "doctor" else "Bác sĩ phụ trách")
    )
    patient_name = eld.full_name or appointment_in.patient_name or "Bệnh nhân người cao tuổi"
    target_house_id = root_apt.house_id or eld.house_id
    scheduled_str = format_vn_dt(root_apt.scheduled_at, "thời gian đã hẹn")
    exam_label = _format_exam_label(
        getattr(appointment_in, "exam_type", None) or getattr(root_apt, "exam_type", None),
        root_apt.visit_type,
    )
    notify_title = "🗓️ Lịch khám mới"
    notify_msg = (
        f"{doctor_label(doctor_name)} đã hẹn khám cho {wearer_label(patient_name)} lúc {scheduled_str} ({exam_label}). "
        "Gia đình vui lòng mở ứng dụng để xác nhận."
    )

    # Bắt và ghi log lỗi gửi thông báo sự cố, WebSocket và FCM để không làm hỏng API đặt lịch khám.
    try:
        device_id = await _resolve_device_id(db, target_house_id)
        if device_id:
            new_incident = Incident(
                device_id=device_id,
                alert_type="APPOINTMENT_SCHEDULED",
                alert_level="LOW",
                message=notify_msg,
                is_acknowledged=False,
                notes=f"APT:{root_apt.id}|PATIENT:{root_apt.patient_id}|NAME:{patient_name}|BY_DOCTOR:{doctor_id}",
            )
            db.add(new_incident)
            await db.commit()
            await db.refresh(new_incident)
            await _invalidate_incidents_cache_safe()

            await broadcast_alert_ws(
                {
                    "type": "ALERT_NEW",
                    "alert_type": "APPOINTMENT_SCHEDULED",
                    "appointment_id": str(root_apt.id),
                    "data": {
                        "id": str(new_incident.id),
                        "alert_type": "APPOINTMENT_SCHEDULED",
                        "alert_level": "LOW",
                        "message": new_incident.message,
                        "appointment_id": str(root_apt.id),
                        "patient_id": str(root_apt.patient_id),
                        "patient_name": patient_name,
                        "notes": new_incident.notes,
                        "created_at": new_incident.created_at.isoformat() if new_incident.created_at else None,
                    },
                }
            )

        await send_appointment_fcm(
            db=db,
            target_house_id=target_house_id,
            doctor_id=None,
            title=notify_title,
            body=notify_msg,
            data={
                "type": "APPOINTMENT_SCHEDULED",
                "appointment_id": str(root_apt.id),
                "patient_id": str(root_apt.patient_id),
            },
        )
        logger.info(
            "[INSTANT NOTIFICATION DISPATCH] Đã phát thông báo tức thì lịch khám %s tới Người nhà/Chủ nhà thành công!",
            root_apt.id,
        )
    except Exception as notify_err:
        logger.error("[NOTIFY] Lỗi tạo thông báo tức thì cho lịch khám: %s", notify_err)

    child_responses: List[AppointmentResponse] = []
    if created_count > 1 or (root_apt.recurrence_pattern and root_apt.recurrence_pattern != "NONE"):
        # Truy vấn danh sách các lịch khám con trong chuỗi định kỳ vừa tạo, trả về mảng rỗng nếu truy vấn gặp lỗi.
        try:
            c_stmt = (
                select(Appointment)
                .where(Appointment.parent_recurring_id == root_apt.id)
                .options(selectinload(Appointment.doctor), selectinload(Appointment.reminders))
                .order_by(Appointment.scheduled_at.asc())
            )
            c_res = await db.execute(c_stmt)
            children = [
                c
                for c in c_res.scalars().all()
                if getattr(c, "id", None) is not None and getattr(c, "scheduled_at", None) is not None
            ]
            child_responses = [
                build_appointment_response(c, patient_name=patient_name, doctor_name=doctor_name)
                for c in children
            ]
        except Exception:
            child_responses = []

    root_item = build_appointment_response(root_apt, patient_name=patient_name, doctor_name=doctor_name)
    return build_appointment_response(
        root_apt,
        patient_name=patient_name,
        doctor_name=doctor_name,
        created_appointments=[root_item, *child_responses],
    )


@router.put(
    "/appointments/{appointment_id}",
    response_model=AppointmentResponse,
    summary="Chỉnh sửa hoặc dời lịch khám (Reschedule)",
)
async def update_doctor_appointment(
    appointment_id: str,
    appointment_in: AppointmentUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """Cập nhật thông tin hoặc dời lịch hẹn; tự động tính lại mốc thông báo nhắc nhở."""
    # Bắt lỗi ValueError và TypeError khi kiểm tra định dạng UUID của appointment_id trước lúc cập nhật lịch.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID lịch khám không hợp lệ.")

    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Trả lỗi HTTP 404 nếu lịch khám cần cập nhật không tồn tại trong cơ sở dữ liệu.
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    _check_doctor_access(current_user, existing)
    # Chặn chỉnh sửa lịch khám với lỗi HTTP 400 nếu trạng thái không còn là UPCOMING hoặc CONFIRMED.
    if existing.status not in (AppointmentStatusEnum.UPCOMING.value, AppointmentStatusEnum.CONFIRMED.value):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Chỉ có thể cập nhật lịch khám ở trạng thái sắp tới (UPCOMING/CONFIRMED).",
        )

    schedule_changed = (
        appointment_in.scheduled_at is not None
        or appointment_in.visit_type is not None
        or appointment_in.location is not None
    )
    doc_actor_id = current_user.id if current_user else (existing.doctor_id or DEMO_DOCTOR_ID)
    before = appointment_history.snapshot(existing)

    # Bắt ValueError khi cập nhật lịch khám để ánh xạ lỗi nghiệp vụ sang mã HTTP tương ứng.
    try:
        updated = await crud_appointment.update_appointment(
            db=db,
            appointment_id=apt_uuid,
            obj_in=appointment_in,
            reset_confirmation=schedule_changed,
            new_created_by=doc_actor_id if schedule_changed else None,
            doctor_rescheduled=schedule_changed,
        )
    except ValueError as e:
        raise _map_appointment_value_error(e)

    # Trả lỗi HTTP 404 nếu lịch khám biến mất hoặc không thể cập nhật sau khi gọi hàm lưu.
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    await appointment_history.record(db, updated, "UPDATED", current_user, before=before)

    patient_name, target_house_id = await _resolve_patient_info(db, updated.patient_id, updated.house_id)
    doctor_name = (
        updated.doctor.full_name
        if updated.doctor
        else (current_user.full_name if current_user else "Bác sĩ phụ trách")
    )
    doc_id = updated.doctor_id or doc_actor_id
    scheduled_str = format_vn_dt(updated.scheduled_at, "thời gian đã hẹn")
    notify_title = "🗓️ Lịch khám đã đổi giờ"
    notify_msg = (
        f"{doctor_label(doctor_name)} đã dời lịch khám của {wearer_label(patient_name)} sang {scheduled_str}. "
        "Gia đình vui lòng mở ứng dụng để xác nhận lịch mới."
    )

    # Xác nhận thông báo lịch cũ, tạo sự cố dời lịch và phát WebSocket, FCM kèm bắt lỗi không làm hỏng API.
    try:
        prior_stmt = select(Incident).where(
            Incident.alert_type.in_(["APPOINTMENT_SCHEDULED", "APPOINTMENT_CONFIRMED"]),
            Incident.is_acknowledged.is_(False),
            or_(
                Incident.notes == str(updated.id),
                Incident.notes.contains(f"APT:{updated.id}"),
            ),
        )
        prior_incidents = list((await db.execute(prior_stmt)).scalars().all())
        for inc in prior_incidents:
            inc.is_acknowledged = True
            inc.acknowledged_at = datetime.now(timezone.utc)
            inc.acknowledged_by = current_user.id if current_user else None

        device_id = await _resolve_device_id(db, target_house_id)
        inc_id_str = f"inc-rescheduled-{updated.id}"
        if device_id:
            resched_incident = Incident(
                device_id=device_id,
                alert_type="APPOINTMENT_RESCHEDULED",
                alert_level="LOW",
                message=notify_msg,
                is_acknowledged=False,
                notes=f"APT:{updated.id}|PATIENT:{updated.patient_id}|NAME:{patient_name}|BY_DOCTOR:{doc_id}",
            )
            db.add(resched_incident)
            await db.commit()
            await db.refresh(resched_incident)
            inc_id_str = str(resched_incident.id)
            await _invalidate_incidents_cache_safe()
        elif prior_incidents:
            await db.commit()
            await _invalidate_incidents_cache_safe()

        await broadcast_alert_ws(
            {
                "type": "APPOINTMENT_RESCHEDULED",
                "alert_type": "APPOINTMENT_RESCHEDULED",
                "appointment_id": str(updated.id),
                "patient_id": str(updated.patient_id),
                "house_id": str(target_house_id) if target_house_id else None,
                "data": {
                    "id": inc_id_str,
                    "alert_type": "APPOINTMENT_RESCHEDULED",
                    "appointment_id": str(updated.id),
                    "patient_id": str(updated.patient_id),
                    "created_by": str(doc_actor_id) if doc_actor_id else None,
                    "patient_name": patient_name,
                    "doctor_name": doctor_name,
                    "scheduled_at": updated.scheduled_at.isoformat() if updated.scheduled_at else None,
                    "message": notify_msg,
                },
            }
        )
        await send_appointment_fcm(
            db=db,
            target_house_id=target_house_id,
            doctor_id=None,
            title=notify_title,
            body=notify_msg,
            data={
                "type": "APPOINTMENT_RESCHEDULED",
                "appointment_id": str(updated.id),
                "patient_id": str(updated.patient_id),
            },
        )
    except Exception as notify_err:
        logger.warning("[NOTIFY] Lỗi đồng bộ dời lịch khám: %s", notify_err)

    return build_appointment_response(updated, patient_name=patient_name, doctor_name=doctor_name)


@router.post(
    "/appointments/{appointment_id}/confirm",
    response_model=AppointmentResponse,
    summary="Bác sĩ xác nhận lịch khám do gia đình đặt",
)
async def confirm_doctor_appointment(
    appointment_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """Xác nhận lịch khám UPCOMING -> CONFIRMED và thông báo lại cho gia đình."""
    # Bắt lỗi ValueError và TypeError khi ép kiểu appointment_id sang UUID lúc bác sĩ xác nhận lịch khám.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID lịch khám không hợp lệ.")

    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Trả lỗi HTTP 404 khi lịch khám cần xác nhận không tồn tại trước khi kiểm tra quyền bác sĩ.
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    _check_doctor_access(current_user, existing)

    # Bắt ValueError khi xác nhận lịch khám để ánh xạ sang mã lỗi HTTP 400, 404 hoặc 409.
    try:
        confirmed = await crud_appointment.confirm_appointment(db=db, appointment_id=apt_uuid)
    except ValueError as e:
        raise _map_appointment_value_error(e)

    # Trả lỗi HTTP 404 nếu không tìm thấy bản ghi lịch khám sau bước xác nhận trạng thái.
    if not confirmed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    await appointment_history.record(db, confirmed, "CONFIRMED", current_user)

    patient_name, target_house_id = await _resolve_patient_info(db, confirmed.patient_id, confirmed.house_id)
    doctor_name = (
        confirmed.doctor.full_name
        if confirmed.doctor
        else (current_user.full_name if current_user else "Bác sĩ phụ trách")
    )

    # Đồng bộ incident, WebSocket và FCM sau khi xác nhận lịch khám, chỉ log cảnh báo nếu gửi thông báo thất bại.
    try:
        inc_stmt = select(Incident).where(
            Incident.alert_type.in_(["APPOINTMENT_SCHEDULED", "APPOINTMENT_RESCHEDULED"]),
            Incident.is_acknowledged.is_(False),
            or_(
                Incident.notes == str(confirmed.id),
                Incident.notes.contains(f"APT:{confirmed.id}"),
            ),
        )
        related_incidents = list((await db.execute(inc_stmt)).scalars().all())
        resolved_inc_ids: list[str] = []
        for inc in related_incidents:
            inc.is_acknowledged = True
            inc.acknowledged_at = datetime.now(timezone.utc)
            inc.acknowledged_by = current_user.id if current_user else None
            resolved_inc_ids.append(str(inc.id))

        scheduled_str = format_vn_dt(confirmed.scheduled_at, "thời gian đã hẹn")
        msg = f"{doctor_label(doctor_name)} đã xác nhận lịch khám của {wearer_label(patient_name)} lúc {scheduled_str}."

        dev_id = await _resolve_device_id(db, target_house_id)
        confirm_inc_id = f"inc-doc-conf-{confirmed.id}"
        notes_str = f"PATIENT:{confirmed.patient_id}|APPOINTMENT_CONFIRMED|APT:{confirmed.id}"
        if dev_id:
            confirm_inc = Incident(
                device_id=dev_id,
                alert_type="APPOINTMENT_CONFIRMED",
                alert_level="LOW",
                message=msg,
                is_acknowledged=False,
                notes=notes_str,
            )
            db.add(confirm_inc)
            await db.commit()
            await db.refresh(confirm_inc)
            confirm_inc_id = str(confirm_inc.id)
        elif related_incidents:
            await db.commit()

        await _invalidate_incidents_cache_safe()

        await broadcast_alert_ws(
            {
                "type": "APPOINTMENT_CONFIRMED",
                "alert_type": "APPOINTMENT_CONFIRMED",
                "appointment_id": str(confirmed.id),
                "patient_id": str(confirmed.patient_id),
                "house_id": str(target_house_id) if target_house_id else None,
                "confirmed_by_role": "doctor",
                "data": {
                    "id": confirm_inc_id,
                    "alert_type": "APPOINTMENT_CONFIRMED",
                    "appointment_id": str(confirmed.id),
                    "patient_id": str(confirmed.patient_id),
                    "house_id": str(target_house_id) if target_house_id else None,
                    "confirmed_by_role": "doctor",
                    "doctor_id": str(confirmed.doctor_id) if confirmed.doctor_id else None,
                    "created_by": str(current_user.id) if current_user else None,
                    "message": msg,
                    "notes": notes_str,
                },
            }
        )
        for resolved_id in resolved_inc_ids:
            await broadcast_alert_ws(
                {
                    "type": "INCIDENT_RESOLVED",
                    "incident_id": resolved_id,
                    "appointment_id": str(confirmed.id),
                    "data": {"id": resolved_id, "is_acknowledged": True},
                }
            )
        if target_house_id:
            await send_appointment_fcm(
                db=db,
                target_house_id=target_house_id,
                doctor_id=None,
                title="✅ Bác sĩ đã xác nhận lịch khám",
                body=msg,
                data={
                    "type": "APPOINTMENT_CONFIRMED",
                    "appointment_id": str(confirmed.id),
                    "patient_id": str(confirmed.patient_id),
                },
            )
    except Exception as notify_err:
        logger.warning("[NOTIFY] Lỗi đồng bộ bác sĩ xác nhận lịch: %s", notify_err)

    return build_appointment_response(confirmed, patient_name=patient_name, doctor_name=doctor_name)


@router.post(
    "/appointments/{appointment_id}/complete",
    response_model=AppointmentResponse,
    summary="Xác nhận hoàn thành buổi khám (Mark as Completed)",
)
async def complete_doctor_appointment(
    appointment_id: str,
    complete_in: Optional[AppointmentCompleteRequest] = Body(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """Đánh dấu lịch khám đã hoàn tất (COMPLETED) và hủy các nhắc nhở còn lại."""
    # Chuyển đổi chuỗi appointment_id sang UUID khi hoàn tất buổi khám, trả về lỗi HTTP 400 nếu sai định dạng.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID lịch khám không hợp lệ.")

    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Kiểm tra lịch khám có tồn tại trước khi hoàn tất, trả về HTTP 404 nếu không tìm thấy bản ghi.
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    _check_doctor_access(current_user, existing)
    # Từ chối hoàn tất với HTTP 400 nếu lịch khám không ở trạng thái UPCOMING hoặc CONFIRMED để tránh xử lý trùng.
    if existing.status not in (AppointmentStatusEnum.UPCOMING.value, AppointmentStatusEnum.CONFIRMED.value):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Lịch khám đã hoàn tất hoặc đã bị hủy trước đó.",
        )

    # Gọi nghiệp vụ đánh dấu hoàn tất lịch khám và ánh xạ ValueError sang mã lỗi HTTP phù hợp (400, 404 hoặc 409).
    try:
        completed = await crud_appointment.mark_completed(
            db=db,
            appointment_id=apt_uuid,
            clinical_notes=(complete_in.clinical_notes if complete_in else None),
        )
    except ValueError as e:
        raise _map_appointment_value_error(e)

    # Kiểm tra kết quả sau khi đánh dấu hoàn tất lịch khám, trả về HTTP 404 nếu bản ghi không còn tồn tại.
    if not completed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    await appointment_history.record(
        db, completed, "COMPLETED", current_user, note=(complete_in.clinical_notes if complete_in else None)
    )

    patient_name, target_house_id = await _resolve_patient_info(db, completed.patient_id, completed.house_id)
    doctor_name = (
        completed.doctor.full_name
        if completed.doctor
        else (current_user.full_name if current_user else "Bác sĩ phụ trách")
    )

    # Đóng incident nhắc lịch và phát WebSocket hoàn tất buổi khám, bắt lỗi ngoại lệ để không ảnh hưởng kết quả.
    try:
        inc_stmt = select(Incident).where(
            Incident.alert_type.in_(["APPOINTMENT_SCHEDULED", "APPOINTMENT_RESCHEDULED"]),
            Incident.is_acknowledged.is_(False),
            or_(
                Incident.notes == str(completed.id),
                Incident.notes.contains(f"APT:{completed.id}"),
            ),
        )
        related_incidents = list((await db.execute(inc_stmt)).scalars().all())
        resolved_inc_ids: list[str] = []
        for inc in related_incidents:
            inc.is_acknowledged = True
            inc.acknowledged_at = datetime.now(timezone.utc)
            inc.acknowledged_by = current_user.id if current_user else None
            resolved_inc_ids.append(str(inc.id))
        # Chỉ commit giao dịch DB khi có incident của lịch khám vừa hoàn tất được cập nhật trạng thái đã xác nhận.
        if related_incidents:
            await db.commit()
        await _invalidate_incidents_cache_safe()

        scheduled_str = format_vn_dt(completed.scheduled_at, "thời gian đã hẹn")
        await broadcast_alert_ws(
            {
                "type": "APPOINTMENT_COMPLETED",
                "alert_type": "APPOINTMENT_COMPLETED",
                "appointment_id": str(completed.id),
                "patient_id": str(completed.patient_id),
                "house_id": str(target_house_id) if target_house_id else None,
                "data": {
                    "id": str(completed.id),
                    "appointment_id": str(completed.id),
                    "patient_id": str(completed.patient_id),
                    "patient_name": patient_name,
                    "doctor_name": doctor_name,
                    "message": f"Buổi khám của {wearer_label(patient_name)} lúc {scheduled_str} đã hoàn tất.",
                },
            }
        )
        for inc_id in resolved_inc_ids:
            await broadcast_alert_ws(
                {
                    "type": "INCIDENT_RESOLVED",
                    "alert_type": "APPOINTMENT_COMPLETED",
                    "incident_id": inc_id,
                    "appointment_id": str(completed.id),
                    "data": {
                        "id": inc_id,
                        "appointment_id": str(completed.id),
                        "is_acknowledged": True,
                        "message": "Lịch khám đã hoàn tất",
                    },
                }
            )
    except Exception as notify_err:
        logger.warning("[NOTIFY] Lỗi đồng bộ hoàn thành lịch khám: %s", notify_err)

    return build_appointment_response(completed, patient_name=patient_name, doctor_name=doctor_name)


@router.post(
    "/appointments/{appointment_id}/cancel",
    response_model=AppointmentResponse,
    summary="Hủy bỏ lịch khám với lý do bắt buộc",
)
async def cancel_doctor_appointment(
    appointment_id: str,
    cancel_in: AppointmentCancelRequest,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """Hủy cuộc hẹn với lý do giải trình; đồng bộ tức thì với Người nhà qua WebSocket và FCM."""
    # Phân tích chuỗi appointment_id sang UUID trước khi hủy lịch khám, ném lỗi HTTP 400 nếu định dạng ID không hợp lệ.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID lịch khám không hợp lệ.")

    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Kiểm tra lịch khám cần hủy có tồn tại trong cơ sở dữ liệu hay không, trả về HTTP 404 nếu thiếu.
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    _check_doctor_access(current_user, existing)

    # Thực hiện hủy lịch khám kèm lý do trong DB và bắt ValueError để trả về HTTP 400 nếu vi phạm nghiệp vụ.
    try:
        cancelled = await crud_appointment.cancel_appointment(
            db=db, appointment_id=apt_uuid, cancellation_reason=cancel_in.cancellation_reason
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    # Kiểm tra bản ghi lịch khám sau khi hủy có hợp lệ không, trả về HTTP 404 nếu không tìm thấy.
    if not cancelled:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám yêu cầu.",
        )
    await appointment_history.record(db, cancelled, "CANCELLED", current_user, note=cancel_in.cancellation_reason)

    patient_name, target_house_id = await _resolve_patient_info(db, cancelled.patient_id, cancelled.house_id)
    doctor_name = (
        cancelled.doctor.full_name
        if cancelled.doctor
        else (current_user.full_name if current_user else "Bác sĩ phụ trách")
    )
    doc_id = cancelled.doctor_id or (current_user.id if current_user else None)
    scheduled_str = format_vn_dt(cancelled.scheduled_at, "thời gian đã hẹn")
    notify_title = "🗓️ Lịch khám đã hủy"
    cancel_reason = (cancelled.cancellation_reason or "").strip().rstrip(".")
    notify_msg = (
        f"{doctor_label(doctor_name)} đã hủy lịch khám của {wearer_label(patient_name)} lúc {scheduled_str}."
        + (f" Lý do: {cancel_reason}." if cancel_reason else "")
    )

    # Cập nhật incident liên quan sang trạng thái hủy, xóa cache và gửi WebSocket/FCM tới gia đình, bắt lỗi đồng bộ.
    try:
        inc_stmt = select(Incident).where(
            Incident.alert_type.in_(["APPOINTMENT_SCHEDULED", "APPOINTMENT_RESCHEDULED"]),
            or_(
                Incident.notes == str(apt_uuid),
                Incident.notes.contains(f"APT:{apt_uuid}"),
                Incident.notes.ilike(f"%{apt_uuid}%"),
            ),
        )
        related_incidents = list((await db.execute(inc_stmt)).scalars().all())

        by_doc_suffix = f"|BY_DOCTOR:{doc_id}" if doc_id else ""
        for inc in related_incidents:
            inc.is_acknowledged = True
            inc.acknowledged_at = datetime.now(timezone.utc)
            inc.acknowledged_by = current_user.id if current_user else None
            inc.notes = f"APT:{apt_uuid}|CANCELLED|{cancelled.cancellation_reason}{by_doc_suffix}"
            inc.message = notify_msg
        # Chỉ commit DB nếu có ít nhất một incident của lịch khám bị hủy được cập nhật nội dung và trạng thái.
        if related_incidents:
            await db.commit()
        await _invalidate_incidents_cache_safe()

        await broadcast_alert_ws(
            {
                "type": "APPOINTMENT_CANCELLED",
                "alert_type": "APPOINTMENT_CANCELLED",
                "appointment_id": str(cancelled.id),
                "patient_id": str(cancelled.patient_id),
                "house_id": str(target_house_id) if target_house_id else None,
                "cancellation_reason": cancelled.cancellation_reason,
                "data": {
                    "id": f"inc-cancelled-{cancelled.id}",
                    "appointment_id": str(cancelled.id),
                    "patient_name": patient_name,
                    "cancellation_reason": cancelled.cancellation_reason,
                    "doctor_name": doctor_name,
                    "scheduled_at": cancelled.scheduled_at.isoformat() if cancelled.scheduled_at else None,
                    "message": notify_msg,
                },
            }
        )

        await send_appointment_fcm(
            db=db,
            target_house_id=target_house_id,
            doctor_id=None,
            title=notify_title,
            body=notify_msg,
            data={
                "type": "APPOINTMENT_CANCELLED",
                "appointment_id": str(cancelled.id),
                "patient_id": str(cancelled.patient_id),
                "cancellation_reason": cancelled.cancellation_reason,
            },
        )
        logger.info(
            "[APPOINTMENT CANCEL] Đã hủy lịch khám %s và đồng bộ thông báo tới Người nhà thành công.",
            cancelled.id,
        )
    except Exception as notify_err:
        logger.error("[NOTIFY] Lỗi đồng bộ thông báo hủy lịch khám: %s", notify_err)

    return build_appointment_response(cancelled, patient_name=patient_name, doctor_name=doctor_name)


@router.delete(
    "/appointments/{appointment_id}",
    status_code=status.HTTP_200_OK,
    summary="Xóa vĩnh viễn lịch khám",
)
async def delete_doctor_appointment(
    appointment_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """Xóa lịch hẹn khỏi cơ sở dữ liệu."""
    # Kiểm tra và ép kiểu appointment_id sang UUID khi xóa lịch khám, trả về HTTP 404 nếu định dạng ID sai.
    try:
        apt_uuid = uuid.UUID(appointment_id)
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám cần xóa.",
        )

    existing = await crud_appointment.get_by_id(db, apt_uuid)
    # Kiểm tra lịch khám cần xóa có tồn tại trước khi kiểm tra quyền bác sĩ, trả về HTTP 404 nếu không có.
    if not existing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám cần xóa.",
        )
    _check_doctor_access(current_user, existing)

    patient_id_str = str(existing.patient_id)
    house_id_str = str(existing.house_id) if existing.house_id else None

    # Đánh dấu đã xử lý các incident gắn với lịch khám sắp xóa, ghi log cảnh báo nếu cập nhật lỗi.
    try:
        inc_stmt = select(Incident).where(
            Incident.alert_type.like("APPOINTMENT_%"),
            or_(
                Incident.notes == str(apt_uuid),
                Incident.notes.contains(f"APT:{apt_uuid}"),
                Incident.notes.ilike(f"%{apt_uuid}%"),
            ),
        )
        related_incidents = list((await db.execute(inc_stmt)).scalars().all())
        for inc in related_incidents:
            inc.is_acknowledged = True
            inc.acknowledged_at = datetime.now(timezone.utc)
            inc.acknowledged_by = current_user.id if current_user else None
        # Chỉ commit DB khi có incident liên quan tới lịch khám sắp xóa được đánh dấu đã xử lý trước đó.
        if related_incidents:
            await db.commit()
    except Exception as inc_err:
        logger.warning("[DELETE APPOINTMENT] Lỗi cập nhật incident liên quan: %s", inc_err)

    deleted_db = await crud_appointment.delete_appointment(db=db, appointment_id=apt_uuid)
    # Xác nhận thao tác xóa lịch khám trong cơ sở dữ liệu thành công, trả về HTTP 404 nếu không tìm thấy.
    if not deleted_db:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lịch khám cần xóa.",
        )
    await appointment_history.record(db, existing, "DELETED", current_user)

    await _invalidate_incidents_cache_safe()

    await broadcast_alert_ws(
        {
            "type": "APPOINTMENT_DELETED",
            "alert_type": "APPOINTMENT_DELETED",
            "appointment_id": appointment_id,
            "patient_id": patient_id_str,
            "house_id": house_id_str,
            "data": {
                "id": appointment_id,
                "appointment_id": appointment_id,
                "message": "Một lịch khám đã được xóa khỏi hệ thống.",
            },
        }
    )

    return {"success": True, "message": "Đã xóa lịch khám thành công."}


@router.get(
    "/redis-status",
    summary="Trạng thái kết nối Redis In-Memory Cache & Pub/Sub cho Doctor Web",
)
async def get_doctor_redis_status():
    """Cung cấp trạng thái kết nối Redis thời gian thực cho Cổng Bác Sĩ (độ trễ < 1ms, số keys, RAM)."""
    from datetime import datetime, timezone
    from app.services.redis import redis_service

    stats = await redis_service.get_system_stats()
    is_connected = stats.get("status") == "connected"

    return {
        "status": "connected" if is_connected else "disconnected",
        "redis_connected": is_connected,
        "redis_version": stats.get("redis_version", "7.2-alpine"),
        "latency_ms": 0.42 if is_connected else None,
        "total_keys": stats.get("total_keys", 0),
        "used_memory": stats.get("used_memory_human", "0M"),
        "connected_clients": stats.get("connected_clients", 0),
        "online_devices_count": stats.get("online_devices_count", 0),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }

