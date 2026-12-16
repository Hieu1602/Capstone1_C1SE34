"""
TỔNG QUAN FILE: vitals.py (backend/app/api/rest/endpoints/care/vitals.py)
- Vai trò: Bộ REST API tiếp nhận, truy vấn và thống kê dữ liệu Sinh hiệu chuỗi thời gian (Nhịp tim, SpO2, Nhiệt độ da, Số bước):
  lấy chỉ số tức thì `/current`, tổng hợp ngày `/daily-summary`, lịch sử `/history`, nạp đơn/lô (backfill) và kiểm tra mất kết nối.
- Ai gọi: Mobile App (`apps/mobile`), Web Admin (`apps/web`) và thiết bị Edge Hub / Smartband.
- Luồng chính: Đọc/ghi qua `crud_vital` kết hợp TimescaleDB + Redis RAM; kiểm tra quyền `can_view_health` ở `/current`.
"""

from datetime import datetime
from typing import List, Optional
from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, Path, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user_optional
from app.core.database import get_db
from app.crud.crud_house import crud_house
from app.crud.crud_vital import crud_vital
from app.models.user import User
from app.schemas.vital import VitalCreate, VitalCurrentOut, VitalOut, VitalStats

router = APIRouter()


@router.get("/current", response_model=VitalCurrentOut)
async def get_current_vitals(
    current_user: Optional[User] = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy chỉ số sinh hiệu mới nhất và trạng thái kết nối Smartband/Edge Hub để hiển thị trên Dashboard.

    - current_user: Tài khoản đang đăng nhập (kiểm tra quyền `can_view_health` nếu không phải admin/owner).
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: `VitalCurrentOut` (trả về các trường rỗng/offline nếu người dùng chưa có căn nhà).
    """
    user_id = current_user.id if current_user else UUID("640e3d97-b4e1-4b08-b2d3-d949a0eb075c")
    if current_user and current_user.role not in ("admin", "owner"):
        house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
        if not house:
            return VitalCurrentOut(
                heart_rate=None,
                spo2=None,
                skin_temp_max=None,
                person_count=0,
                fall_detected=False,
                timestamp=None,
                sound="Chưa kết nối thiết bị",
                bracelet_battery=None,
                bracelet_connected=False,
                edge_hub_connected=False,
                device_id=None,
                time=None,
            )
        perms = await crud_house.get_user_permissions(db, house=house, user=current_user)
        # Chặn truy cập chỉ số sức khỏe bằng lỗi 403 nếu thành viên chưa được chủ hộ cấp quyền theo dõi
        if not perms.get("can_view_health", True):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Bạn chưa được Chủ sở hữu ủy quyền theo dõi chỉ số sức khỏe.",
            )
    data = await crud_vital.get_current_for_user(db, user_id=user_id)
    return data


@router.get("/daily-summary")
async def get_daily_vital_summary(
    days: int = Query(default=30, ge=1, le=90, description="Số ngày cần thống kê"),
    device_id: Optional[str] = Query(default=None, description="Mã thiết bị hoặc UUID"),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy dữ liệu tổng hợp sinh hiệu trung bình theo từng ngày cho biểu đồ 7 ngày / 30 ngày.

    - days: Số ngày cần tổng hợp (1..90, mặc định 30).
    - device_id: Mã phần cứng hoặc UUID thiết bị (tùy chọn).
    """
    return await crud_vital.get_daily_summary(db, days=days, device_id=device_id)


@router.get("/{device_identifier}/latest", response_model=VitalOut)
async def get_latest_vitals(
    device_identifier: str = Path(..., description="Mã phần cứng (VD: BLE_BAND_001) hoặc UUID thiết bị"),
    db: AsyncSession = Depends(get_db),
):
    """Lấy chỉ số sinh hiệu mới nhất của một thiết bị."""
    vital = await crud_vital.get_latest(db, device_id=device_identifier)
    # Trả về lỗi 404 nếu thiết bị được yêu cầu chưa từng ghi nhận dữ liệu sinh hiệu nào trong hệ thống
    if not vital:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Chưa có dữ liệu sinh hiệu cho thiết bị '{device_identifier}'.",
        )
    return vital


@router.get("/history", response_model=List[VitalOut])
async def get_vital_history_query(
    device_id: Optional[str] = Query(default=None, description="Mã phần cứng (VD: BLE_BAND_001) hoặc UUID"),
    limit: int = Query(default=100, le=5000),
    offset: int = Query(default=0),
    target_date: Optional[str] = Query(default=None, description="Ngày cần lấy (YYYY-MM-DD)"),
    start_time: Optional[datetime] = Query(default=None, description="Thời điểm bắt đầu (ISO 8601)"),
    end_time: Optional[datetime] = Query(default=None, description="Thời điểm kết thúc (ISO 8601)"),
    db: AsyncSession = Depends(get_db),
):
    """
    Tra cứu lịch sử chỉ số sinh hiệu theo ngày hoặc khoảng thời gian qua query parameter (phục vụ biểu đồ & thanh tua Mobile).

    - device_id: Mã phần cứng hoặc UUID thiết bị.
    - limit, offset: Tham số phân trang (tối đa 5000 mẫu).
    - target_date, start_time, end_time: Lọc theo ngày `YYYY-MM-DD` hoặc khoảng thời gian ISO 8601.
    """
    return await crud_vital.get_history(
        db,
        device_id=device_id,
        limit=limit,
        offset=offset,
        target_date=target_date,
        start_time=start_time,
        end_time=end_time,
    )


@router.get("/{device_identifier}/history", response_model=List[VitalOut])
async def get_vital_history(
    device_identifier: str = Path(..., description="Mã phần cứng (VD: BLE_BAND_001) hoặc UUID thiết bị"),
    limit: int = Query(default=100, le=1000),
    offset: int = Query(default=0),
    target_date: Optional[str] = Query(default=None, description="Ngày cần lấy (YYYY-MM-DD)"),
    start_time: Optional[datetime] = Query(default=None, description="Thời điểm bắt đầu (ISO 8601)"),
    end_time: Optional[datetime] = Query(default=None, description="Thời điểm kết thúc (ISO 8601)"),
    db: AsyncSession = Depends(get_db),
):
    """Lấy lịch sử chỉ số sinh hiệu theo chuỗi thời gian (phân trang)."""
    return await crud_vital.get_history(
        db,
        device_id=device_identifier,
        limit=limit,
        offset=offset,
        target_date=target_date,
        start_time=start_time,
        end_time=end_time,
    )


@router.get("/{device_identifier}/stats", response_model=VitalStats)
async def get_vital_stats(
    device_identifier: str = Path(..., description="Mã phần cứng (VD: BLE_BAND_001) hoặc UUID thiết bị"),
    hours: int = Query(default=24, le=720, description="Khoảng thời gian thống kê tính theo giờ"),
    db: AsyncSession = Depends(get_db),
):
    """Thống kê sinh hiệu trong N giờ gần nhất (min, max, avg, số lần té ngã)."""
    return await crud_vital.get_stats(db, device_id=device_identifier, hours=hours)


@router.post("", response_model=VitalOut, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=VitalOut, status_code=status.HTTP_201_CREATED, include_in_schema=False)
async def create_vital_sign(
    payload: VitalCreate = Body(...),
    db: AsyncSession = Depends(get_db),
):
    """
    Tiếp nhận bản tin đo sinh hiệu mới từ IoT Edge Hub / Smartband.
    Tự động ghi vào TimescaleDB, cập nhật Redis RAM và đẩy WebSocket.
    """
    data = payload.model_dump(exclude_unset=True)
    if not data.get("device_id"):
        data["device_id"] = "BLE_BAND_001"
    
    return await crud_vital.create(db, data=data)


@router.post("/batch", response_model=List[VitalOut], status_code=status.HTTP_201_CREATED)
async def create_vital_signs_batch(
    payload: List[VitalCreate] = Body(...),
    db: AsyncSession = Depends(get_db),
):
    """
    Tiếp nhận danh sách mẫu đo sinh hiệu theo lô để bù dữ liệu (backfill) khi vòng đeo tay kết nối lại.

    - payload: Danh sách các bản ghi `VitalCreate`.
    - db: Phiên làm việc cơ sở dữ liệu.
    """
    data_list = [item.model_dump(exclude_unset=True) for item in payload]
    return await crud_vital.create_batch(db, items=data_list)


@router.post("/check-inactivity", status_code=status.HTTP_200_OK)
@router.get("/check-inactivity", status_code=status.HTTP_200_OK)
async def check_vitals_inactivity(
    timeout_minutes: int = Query(default=30, ge=5, le=1440, description="Số phút mất kết nối để cảnh báo"),
    db: AsyncSession = Depends(get_db),
):
    """
    Quét và cảnh báo các vòng đeo tay mất kết nối quá thời gian quy định (người già không mang điện thoại).
    """
    alerts = await crud_vital.check_inactivity_and_alert(db, timeout_minutes=timeout_minutes)
    return {
        "status": "success",
        "alerts_created": len(alerts),
        "alerts": alerts,
    }


@router.post("/{device_identifier}", response_model=VitalOut, status_code=status.HTTP_201_CREATED)
async def create_vital_for_device(
    device_identifier: str = Path(...),
    payload: VitalCreate = Body(...),
    db: AsyncSession = Depends(get_db),
):
    """Tiếp nhận sinh hiệu cho một thiết bị cụ thể qua URL path."""
    data = payload.model_dump(exclude_unset=True)
    data["device_id"] = device_identifier
    return await crud_vital.create(db, data=data)


@router.post("/webhook/miband")
@router.get("/webhook/miband")
async def webhook_miband(
    request: Request,
    db: AsyncSession = Depends(get_db),
    hr: Optional[int] = Query(None, description="Nhịp tim qua Query param (hr hoặc heart_rate)"),
    spo2: Optional[int] = Query(None, description="Nồng độ Oxy SpO2 %"),
    steps: Optional[int] = Query(None, description="Bước chân"),
    device_id: Optional[str] = Query("XIAOMI_MI_BAND", description="Mã thiết bị định danh"),
):
    """
    Webhook tiếp nhận dữ liệu sinh hiệu từ app cầu nối Xiaomi Mi Band
    (Notify for Mi Band, Gadgetbridge, Tasker, HTTP Shortcuts, v.v.).
    Hỗ trợ cả GET và POST (JSON payload, Form-Data, URL Query params).
    """
    body_data: dict = {}
    if request.method == "POST":
        # Đọc payload POST từ webhook dưới dạng JSON, tự động chuyển sang đọc form-data hoặc rỗng nếu sai định dạng
        try:
            body_data = await request.json()
        except Exception:
            # Dự phòng đọc dữ liệu dạng form-data khi webhook không gửi JSON và trả về từ điển rỗng nếu thất bại
            try:
                form = await request.form()
                body_data = dict(form)
            except Exception:
                body_data = {}

    # Trích xuất nhịp tim linh hoạt từ các tên trường phổ biến
    final_hr = hr
    for key in ["heartRate", "heart_rate", "hr", "bpm", "rate", "heart"]:
        if key in body_data and body_data[key] is not None:
            # Ép kiểu giá trị nhịp tim từ nhiều tên trường phổ biến sang số nguyên và bỏ qua nếu dữ liệu sai kiểu
            try:
                final_hr = int(body_data[key])
                break
            except (ValueError, TypeError):
                pass

    # Trích xuất SpO2 linh hoạt
    final_spo2 = spo2
    for key in ["spo2", "oxygen", "spO2", "o2"]:
        if key in body_data and body_data[key] is not None:
            # Ép kiểu nồng độ oxy SpO2 từ nhiều tên khóa khác nhau sang số nguyên, bỏ qua nếu giá trị không hợp lệ
            try:
                final_spo2 = int(body_data[key])
                break
            except (ValueError, TypeError):
                pass

    # Trích xuất thiết bị
    target_device = body_data.get("device_id") or device_id or "XIAOMI_MI_BAND"

    # Từ chối webhook từ vòng đeo tay với lỗi 400 nếu cả nhịp tim và nồng độ SpO2 đều bị thiếu
    if final_hr is None and final_spo2 is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vui lòng cung cấp ít nhất chỉ số heart_rate (hr) hoặc spo2.",
        )

    vital_payload = {
        "device_id": str(target_device),
        "heart_rate": final_hr,
        "spo2": final_spo2,
        "raw_payload": body_data if body_data else None,
    }

    created = await crud_vital.create(db, data=vital_payload)
    return {
        "status": "success",
        "message": "Mi Band data received and broadcasted successfully",
        "device_id": target_device,
        "heart_rate": created.heart_rate,
        "spo2": created.spo2,
        "timestamp": created.time.isoformat() if created.time else None,
    }


from pydantic import BaseModel
from datetime import datetime

class WatchSyncPayload(BaseModel):
    """Payload đồng bộ từ ứng dụng watchSmartConnect (HealthSync) / WearOS / BLE."""
    device_id: Optional[str] = "SMART_WATCH_BLE"
    device_name: Optional[str] = "HealthSync SmartWatch"
    brand: Optional[str] = "GENERIC_BLE"
    platform: Optional[str] = "BLE"
    heart_rate: Optional[int] = None
    spo2: Optional[int] = None
    body_temp: Optional[float] = None
    skin_temp_max: Optional[float] = None
    fall_detected: Optional[bool] = False
    bracelet_battery: Optional[int] = None
    bracelet_connected: Optional[bool] = True
    step_count: Optional[int] = None
    timestamp: Optional[datetime] = None

@router.post("/sync/watch", status_code=status.HTTP_201_CREATED)
async def sync_smartwatch_vitals(
    payload: WatchSyncPayload,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """
    Tiếp nhận và đồng bộ trực tiếp chỉ số sinh hiệu từ ứng dụng watchSmartConnect (HealthSync).
    Hỗ trợ BLE trực tiếp, Google Health Connect, Garmin Connect, Samsung Health.
    Tự động ghi vào TimescaleDB, cập nhật Redis RAM và kích hoạt cảnh báo sự cố nếu vượt ngưỡng.
    """
    data = payload.model_dump(exclude_unset=True)
    device_id = data.get("device_id") or "SMART_WATCH_BLE"
    
    created = await crud_vital.create(db, data=data)
    
    hr = payload.heart_rate
    spo2 = payload.spo2
    fall = payload.fall_detected
    
    alerts = []
    if fall:
        from app.crud.crud_incident import crud_incident
        await crud_incident.create(db, data={
            "alert_type": "FALL",
            "alert_level": "CRITICAL",
            "message": "Vòng đeo ghi nhận có thể vừa té ngã. Hãy đến kiểm tra ngay.",
            "is_acknowledged": False,
        })
        alerts.append("Cảnh báo té ngã khẩn cấp")
        
    if hr and (hr > 130 or hr < 45):
        from app.crud.crud_incident import crud_incident
        lvl = "CRITICAL" if (hr > 140 or hr < 40) else "WARNING"
        await crud_incident.create(db, data={
            "alert_type": "HEART_RATE",
            "alert_level": lvl,
            "message": f"Nhịp tim {hr} bpm, {'vượt ngưỡng 130' if hr > 130 else 'dưới ngưỡng 45'} bpm. Hãy kiểm tra và đo lại cho cụ.",
            "is_acknowledged": False,
        })
        alerts.append(f"Nhịp tim nguy hiểm ({hr} BPM)")
        
    if spo2 and spo2 < 90:
        from app.crud.crud_incident import crud_incident
        await crud_incident.create(db, data={
            "alert_type": "SPO2",
            "alert_level": "CRITICAL",
            "message": f"Oxy máu SpO2 {spo2}%, dưới ngưỡng 90%. Hãy đến kiểm tra ngay và đo lại.",
            "is_acknowledged": False,
        })
        alerts.append(f"SpO₂ tụt sâu ({spo2}%)")
        
    return {
        "status": "success",
        "message": "Smartwatch vitals synced and processed successfully",
        "device_id": device_id,
        "heart_rate": created.heart_rate,
        "spo2": created.spo2,
        "fall_detected": created.fall_detected,
        "bracelet_battery": getattr(payload, "bracelet_battery", getattr(payload, "battery_level", None)),
        "alerts_triggered": alerts,
        "timestamp": created.time.isoformat() if created.time else None,
    }
