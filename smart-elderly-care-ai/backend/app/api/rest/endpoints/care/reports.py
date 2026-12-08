"""
================================================================================
TỔNG QUAN FILE: reports.py (backend/app/api/rest/endpoints/care/)
================================================================================
- Vai trò: Cung cấp các API tổng hợp báo cáo sức khỏe định kỳ (JSON tóm tắt, PDF y khoa, Excel thô).
- Ai gọi: Màn hình Báo cáo Y tế trên Mobile App và Doctor Web Portal.
- Luồng xử lý chung:
  1) Xác định thiết bị & người cao tuổi tương ứng (`resolve_device`).
  2) Lấy dữ liệu sinh hiệu (`VitalSign`) và nhật ký cảnh báo (`Incident`) trong kỳ (7 hoặc 30 ngày).
  3) Kết xuất ra JSON / PDF / Excel kèm tên file chuẩn ASCII (tương thích mọi trình duyệt).
================================================================================
"""

import io
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user_optional
from app.core.database import get_db
from app.core.i18n import get_request_language
from app.crud.crud_incident import crud_incident
from app.crud.crud_vital import crud_vital
from app.models.house import House, HouseMember
from app.models.user import User
from app.models.vital_sign import VitalSign
from app.schemas.report import HealthReportSummaryOut
from app.services.reports.report_service import report_service

router = APIRouter()


async def _resolve_house_people(
    db: AsyncSession,
    elderly,
    device,
) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """
    Truy vấn tên căn nhà, tên Chủ hộ và tên Bác sĩ phụ trách để in lên tiêu đề báo cáo PDF.
    - `db`: Phiên PostgreSQL.
    - `elderly`, `device`: Hồ sơ người cao tuổi và thiết bị để suy ra `house_id`.
    - Trả về: `(tên_nhà, tên_chủ_hộ, chuỗi_tên_bác_sĩ)`.
    """
    house_id = getattr(elderly, "house_id", None) or getattr(device, "house_id", None)
    if not house_id:
        return None, None, None
    h_res = await db.execute(
        select(House.name, User.full_name)
        .join(User, User.id == House.owner_id)
        .where(House.id == house_id)
    )
    h_row = h_res.first()
    house_name = h_row[0] if h_row else None
    owner_name = h_row[1] if h_row else None

    d_res = await db.execute(
        select(User.full_name)
        .join(HouseMember, HouseMember.user_id == User.id)
        .where(
            HouseMember.house_id == house_id,
            HouseMember.status == "ACTIVE",
            (HouseMember.role_in_house == "DOCTOR") | (User.role == "doctor"),
        )
    )
    doctors = [r[0] for r in d_res.all() if r[0]]
    doctor_name = ", ".join(dict.fromkeys(doctors)) if doctors else None
    return house_name, owner_name, doctor_name


async def _get_vitals_in_period(
    db: AsyncSession,
    device_uuid: Optional[UUID],
    start_time: datetime,
    end_time: datetime,
) -> list[VitalSign]:
    """
    Lấy toàn bộ bản ghi sinh hiệu theo khoảng thời gian để tránh bị cắt mất ngày cũ do giới hạn số dòng.
    - `device_uuid`: UUID thiết bị đo (trả `[]` nếu `None`).
    - `start_time`, `end_time`: Mốc thời gian bắt đầu/kết thúc (UTC).
    - Trả về: Danh sách `VitalSign` sắp xếp tăng dần theo thời gian.
    """
    # Tránh truy vấn DB khi người dùng/bệnh nhân chưa liên kết thiết bị đeo
    if not device_uuid:
        return []
    # Truy vấn dữ liệu sinh hiệu tăng dần theo thời gian để vẽ đúng trục biểu đồ và báo cáo
    res = await db.execute(
        select(VitalSign)
        .where(
            VitalSign.device_id == device_uuid,
            VitalSign.time >= start_time,
            VitalSign.time <= end_time,
        )
        .order_by(VitalSign.time.asc())
    )
    return list(res.scalars().all())


def _patient_filename_tag(elderly) -> str:
    """
    Chuyển tên người cao tuổi sang dạng `_Ten_Khong_Dau` an toàn cho HTTP header `Content-Disposition`.
    - Tham số `elderly`: Hồ sơ người cao tuổi (lấy thuộc tính `full_name`).
    - Trả về: Chuỗi hậu tố tên file ASCII (hoặc chuỗi rỗng nếu thiếu tên).
    """
    # Chuẩn hóa chữ Đ/đ riêng rồi tách dấu Unicode NFD để tương thích header tên file trên mọi trình duyệt
    full_name = getattr(elderly, "full_name", None) if elderly else None
    if not full_name:
        return ""
    s = unicodedata.normalize("NFD", str(full_name).strip().replace("đ", "d").replace("Đ", "D"))
    ascii_name = "".join(c for c in s if unicodedata.category(c) != "Mn")
    clean_name = re.sub(r"[^A-Za-z0-9\-]+", "_", ascii_name).strip("_")
    return f"_{clean_name}" if clean_name else ""


@router.get("/summary", response_model=HealthReportSummaryOut)
async def get_health_report_summary(
    request: Request,
    period: str = Query(default="WEEK", pattern="^(WEEK|MONTH)$", description="Chu kỳ báo cáo: WEEK (7 ngày) hoặc MONTH (30 ngày)"),
    patient_id: Optional[str] = Query(default=None, description="Mã người cao tuổi"),
    device_id: Optional[str] = Query(default=None, description="Mã phần cứng hoặc UUID thiết bị"),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy dữ liệu tổng quan báo cáo sức khỏe thực tế từ CSDL TimescaleDB / PostgreSQL.
    Tự động truy vấn theo thiết bị của người dùng hoặc bệnh nhân, không sử dụng dữ liệu ảo.
    """
    # Xác định thiết bị và hồ sơ người cao tuổi tương ứng trước khi tổng hợp báo cáo tuần/tháng
    user_id = current_user.id if current_user else None
    device, elderly = await report_service.resolve_device(
        db, user_id=user_id, patient_id=patient_id, device_id=device_id
    )

    return await report_service.get_health_report_summary(
        db=db,
        device=device,
        elderly=elderly,
        period=period,
        language=get_request_language(request),
        user_id=user_id,
    )


@router.get("/pdf")
async def export_default_pdf(
    request: Request,
    period: Optional[str] = Query(default=None, pattern="^(WEEK|MONTH)$"),
    days: int = Query(default=7, le=90),
    patient_id: Optional[str] = Query(None),
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Xuất báo cáo PDF y khoa tổng quan thực tế cho người dùng / bệnh nhân."""
    from datetime import datetime, timedelta, timezone

    # Quy đổi chu kỳ WEEK/MONTH sang số ngày thống kê và xác định khoảng thời gian UTC
    calc_days = 30 if period == "MONTH" else (7 if period == "WEEK" else days)
    user_id = current_user.id if current_user else None
    now = datetime.now(timezone.utc)
    start_time = now - timedelta(days=calc_days)

    # Xác định thiết bị đích và nạp song song chuỗi sinh hiệu + nhật ký sự cố trong kỳ
    device, elderly = await report_service.resolve_device(
        db, user_id=user_id, patient_id=patient_id, device_id=device_id
    )

    resolved_id: Optional[UUID] = device.id if device else None
    resolved_dev_str: str = device.device_id if device else "UNKNOWN_DEVICE"

    vitals = await _get_vitals_in_period(db, resolved_id, start_time, now)
    incidents = await report_service.get_house_incidents_in_period(
        db=db,
        device=device,
        elderly=elderly,
        user_id=user_id,
        start_time=start_time,
        end_time=now,
    )
    if not incidents:
        # Dự phòng tối đa 100 sự cố gần nhất khi cửa sổ ngày chọn chưa có cảnh báo
        all_house_inc = await report_service.get_house_incidents_in_period(
            db=db,
            device=device,
            elderly=elderly,
            user_id=user_id,
            start_time=None,
            end_time=now,
        )
        incidents = all_house_inc[:100]

    # Truy vấn tên nhà, chủ hộ và bác sĩ phụ trách để in đầu trang báo cáo PDF
    house_name, owner_name, doctor_name = await _resolve_house_people(db, elderly, device)
    pdf_bytes = report_service.generate_pdf(
        device_id=resolved_dev_str,
        vitals=vitals,
        incidents=incidents,
        elderly=elderly,
        language=get_request_language(request),
        period_days=calc_days,
        device=device,
        house_name=house_name,
        owner_name=owner_name,
        doctor_name=doctor_name,
    )
    patient_tag = _patient_filename_tag(elderly)
    pdf_filename = f"report_health{patient_tag}_{calc_days}d.pdf"
    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={pdf_filename}"},
    )


@router.get("/excel")
async def export_default_excel(
    request: Request,
    period: Optional[str] = Query(default=None, pattern="^(WEEK|MONTH)$"),
    days: int = Query(default=30, le=365),
    patient_id: Optional[str] = Query(None),
    device_id: Optional[str] = Query(None),
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Xuất bảng dữ liệu Excel chuỗi thời gian thực tế cho người dùng / bệnh nhân."""
    from datetime import datetime, timedelta, timezone

    # Quy đổi chu kỳ báo cáo (mặc định 30 ngày cho Excel) và xác định thiết bị mục tiêu
    calc_days = 30 if period == "MONTH" else (7 if period == "WEEK" else days)
    user_id = current_user.id if current_user else None
    now = datetime.now(timezone.utc)
    start_time = now - timedelta(days=calc_days)

    device, elderly = await report_service.resolve_device(
        db, user_id=user_id, patient_id=patient_id, device_id=device_id
    )

    resolved_id: Optional[UUID] = device.id if device else None
    resolved_dev_str: str = device.device_id if device else "UNKNOWN_DEVICE"

    vitals = await _get_vitals_in_period(db, resolved_id, start_time, now)
    incidents = await report_service.get_house_incidents_in_period(
        db=db,
        device=device,
        elderly=elderly,
        user_id=user_id,
        start_time=start_time,
        end_time=now,
    )
    if not incidents:
        # Dự phòng tối đa 500 sự cố gần nhất để file Excel vẫn phản ánh đầy đủ lịch sử
        all_house_inc = await report_service.get_house_incidents_in_period(
            db=db,
            device=device,
            elderly=elderly,
            user_id=user_id,
            start_time=None,
            end_time=now,
        )
        incidents = all_house_inc[:500]

    # Xuất workbook Excel chuỗi thời gian và trả về tên file chuẩn hóa ASCII
    excel_bytes = report_service.generate_excel(
        device_id=resolved_dev_str,
        vitals=vitals,
        incidents=incidents,
        elderly=elderly,
        language=get_request_language(request),
        period_days=calc_days,
    )
    patient_tag = _patient_filename_tag(elderly)
    excel_filename = f"report_health{patient_tag}_{calc_days}d.xlsx"
    return StreamingResponse(
        io.BytesIO(excel_bytes),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={excel_filename}"},
    )


@router.get("/{device_id}/pdf")
async def export_pdf_report(
    device_id: str,
    request: Request,
    days: int = Query(default=7, le=90),
    db: AsyncSession = Depends(get_db),
):
    """
    Xuất báo cáo y tế PDF cho N ngày gần nhất theo mã thiết bị.
    """
    # Quy đổi mã thiết bị sang UUID nội bộ trước khi truy vấn dữ liệu thô
    uuid_val = await crud_vital.resolve_device_uuid(db, device_id)
    now = datetime.now(timezone.utc)
    start_time = now - timedelta(days=days)
    vitals = await _get_vitals_in_period(db, uuid_val, start_time, now)
    incidents = await crud_incident.list(db, device_id=uuid_val, limit=100)

    pdf_bytes = report_service.generate_pdf(
        device_id=uuid_val or device_id,
        vitals=vitals,
        incidents=incidents,
        language=get_request_language(request),
    )
    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=report_{device_id}.pdf"},
    )


@router.get("/{device_id}/excel")
async def export_excel_report(
    device_id: str,
    request: Request,
    days: int = Query(default=30, le=365),
    db: AsyncSession = Depends(get_db),
):
    """
    Xuất báo cáo Excel với raw data sinh hiệu và incidents theo mã thiết bị.
    """
    # Quy đổi mã thiết bị sang UUID nội bộ để đọc đầy đủ chuỗi sinh hiệu và sự cố thô
    uuid_val = await crud_vital.resolve_device_uuid(db, device_id)
    now = datetime.now(timezone.utc)
    start_time = now - timedelta(days=days)
    vitals = await _get_vitals_in_period(db, uuid_val, start_time, now)
    incidents = await crud_incident.list(db, device_id=uuid_val, limit=500)

    excel_bytes = report_service.generate_excel(
        device_id=uuid_val or device_id,
        vitals=vitals,
        incidents=incidents,
        language=get_request_language(request),
    )
    return StreamingResponse(
        io.BytesIO(excel_bytes),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=report_{device_id}.xlsx"},
    )
