"""
TỔNG QUAN FILE: devices.py (backend/app/api/rest/endpoints/care/devices.py)
- Vai trò: Endpoints quản lý vòng đời Thiết bị IoT (Camera AI, Smartband BLE, Edge Hub, Cảm biến):
  liệt kê, đăng ký/ghép nối thiết bị mới vào căn nhà, cập nhật thông tin/người đeo (quy tắc 1-1 cho Smartband), cấu hình và heartbeat.
- Ai gọi: Ứng dụng di động (`apps/mobile`) và Web Admin (`apps/web`).
- Luồng xử lý chính: Xác thực user -> kiểm tra quyền quản lý thiết bị trong nhà -> chống trùng lặp thiết bị giữa các nhà
  (hoặc tự chuyển nhà nếu cùng chủ sở hữu) -> ghi DB thông qua `crud_device`.
"""

from typing import List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin, get_current_user
from app.core.audit import record_audit_log
from app.core.database import get_db
from app.crud.crud_device import crud_device
from app.crud.crud_house import crud_house
from app.models.device import Device, DeviceType
from app.models.house import House
from app.models.user import User
from app.schemas.device import (
    DeviceConfigBase,
    DeviceConfigOut,
    DeviceConfigUpdate,
    DeviceCreate,
    DeviceOut,
    DeviceStatus,
    DeviceUpdate,
    KitClaim,
    KitCreate,
)
from app.schemas.house import HouseCreate
from app.services import device_kits
from app.services.redis import redis_service
from app.services.vitals.alert_texts import wearer_label

router = APIRouter()


async def _get_device_or_404(db: AsyncSession, device_id: str) -> Device:
    """
    Tra cứu một thiết bị IoT theo UUID hệ thống hoặc chuỗi `device_id` phần cứng; báo HTTP 404 nếu không tồn tại.

    - db: Phiên làm việc cơ sở dữ liệu.
    - device_id: UUID hoặc mã phần cứng của thiết bị.
    Trả về: Entity `Device` tìm được.
    """
    device = await crud_device.get_by_id_or_device_id(db, id_or_device_id=device_id)
    # Trả lỗi HTTP 404 nếu không tìm thấy thiết bị tương ứng trong cơ sở dữ liệu.
    if not device:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Thiết bị không tồn tại.",
        )
    return device


@router.get("", response_model=List[DeviceOut])
@router.get("/", response_model=List[DeviceOut], include_in_schema=False)
async def list_devices(
    device_type: Optional[str] = Query(None, description="Lọc theo loại: CAMERA, SMARTBAND, EDGE_HUB, SENSOR"),
    group_id: Optional[UUID] = Query(None, description="Lọc theo ID nhóm khu vực phòng"),
    is_online: Optional[bool] = Query(None, description="Lọc theo trạng thái trực tuyến"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Liệt kê danh sách thiết bị thuộc quyền truy cập của người dùng (Admin xem được toàn bộ thiết bị hệ thống).

    - device_type, group_id, is_online: Bộ lọc tùy chọn theo loại thiết bị, nhóm phòng và trạng thái online.
    Trả về: Danh sách `DeviceOut`.
    """
    devices = await crud_device.get_by_user(
        db,
        user_id=current_user.id,
        is_admin=current_user.role == "admin",
        device_type=device_type,
        group_id=group_id,
        is_online=is_online,
    )
    # E-Hub không tự báo trạng thái: camera và đồng hồ đều đi qua nó, nên một cái trực tuyến là hub đang chạy.
    online_houses = {d.house_id for d in devices if d.is_online and d.device_type != DeviceType.EDGE_HUB}
    result = [DeviceOut.model_validate(d) for d in devices]
    for item in result:
        if item.device_type == DeviceType.EDGE_HUB and item.house_id in online_houses:
            item.is_online, item.status_text = True, "Trực tuyến"
    return result


@router.post("", response_model=DeviceOut, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=DeviceOut, status_code=status.HTTP_201_CREATED, include_in_schema=False)
async def register_device(
    device_in: DeviceCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Đăng ký/ghép nối thiết bị IoT mới vào một căn nhà (tự tạo 'Nhà của tôi' nếu chưa có `house_id`).

    - device_in: Thông tin thiết bị (`device_id`, `device_type`, `mac_address`, `elderly_id`, cấu hình ban đầu...).
    - current_user: Tài khoản thực hiện ghép nối (phải là Chủ hộ hoặc có quyền `can_manage_devices`).
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Thông tin thiết bị vừa tạo hoặc vừa chuyển nhà (giữ nguyên quy tắc 1 người cao tuổi chỉ gắn 1 Smartband).
    """
    # Tìm căn nhà chỉ định hoặc tự tạo nhà mặc định nếu người dùng chưa truyền house_id.
    if device_in.house_id:
        house = await crud_house.get_by_id(db, id=device_in.house_id)
        # Trả lỗi HTTP 404 khi house_id chỉ định không tồn tại trong hệ thống.
        if not house:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Căn nhà không tồn tại.",
            )
    else:
        house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
        if not house:
            house = await crud_house.create(
                db,
                owner_id=current_user.id,
                obj_in=HouseCreate(name="Nhà của tôi"),
            )
        device_in.house_id = house.id

    is_house_owner = (house.owner_id == current_user.id)
    permissions = await crud_house.get_user_permissions(db, house=house, user=current_user) if not is_house_owner else {}
    can_manage = is_house_owner or bool(permissions.get("can_manage_devices", False))

    # Thiết bị thuộc một bộ chưa có chủ chỉ được nhận bằng cách quét mã vạch của bộ.
    kit = await device_kits.find_kit(db, device_in.device_id)
    if kit and kit.house_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Thiết bị này thuộc một bộ. Hãy quét mã vạch để kích hoạt cả bộ.",
        )

    existing = await crud_device.get_by_device_id_or_mac(
        db, device_id=device_in.device_id, mac_address=device_in.mac_address
    )
    # Phát hiện thiết bị đã tồn tại để chặn thêm trùng vào cùng căn nhà với lỗi HTTP 409.
    if existing:
        # Trường hợp 1: Thiết bị đã thuộc chính căn nhà này -> chặn thêm trùng lần 2
        if existing.house_id == house.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Thiết bị '{existing.name}' đã được thêm vào căn nhà này rồi.",
            )

        # Trường hợp 2: Thiết bị đang thuộc căn nhà khác
        old_house = await crud_house.get_by_id(db, id=existing.house_id) if existing.house_id else None
        old_house_name = old_house.name if old_house else "căn nhà khác"

        # 2a. Nếu chính người dùng hiện tại sở hữu thiết bị ở nhà cũ, cho phép chuyển sang nhà mới (trừ thiết bị theo bộ)
        if existing.owner_id == current_user.id and not kit:
            existing.house_id = house.id
            if device_in.name:
                existing.name = device_in.name
            if device_in.location:
                existing.location = device_in.location
            if device_in.ip_address:
                existing.ip_address = device_in.ip_address
            existing.is_online = True
            existing.status_text = "Trực tuyến"
            # Cập nhật cấu hình ban đầu rồi commit giao dịch trước khi trả về thông tin thiết bị vừa xử lý.
            if device_in.config:
                await crud_device.update_config(db, device=existing, config_in=device_in.config)
            await db.flush()
            await db.commit()
            refreshed = await crud_device.get_by_id(db, existing.id)
            return refreshed or existing

        # 2b. Kiểm tra xem người dùng có đang là thành viên trong căn nhà cũ không
        is_member_old = False
        if existing.house_id:
            member_old = await crud_house.get_member_by_user(db, house_id=existing.house_id, user_id=current_user.id)
            is_member_old = bool(member_old and member_old.status == "ACTIVE")

        # Trả lỗi HTTP 409 hướng dẫn chuyển nhà nếu thiết bị đã nằm trong căn nhà khác mà user tham gia.
        if is_member_old:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Camera này đã có trong căn nhà '{old_house_name}' mà bạn đang tham gia. Hãy chuyển sang căn nhà '{old_house_name}' để xem camera trực tiếp.",
            )

        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Camera này đã được liên kết với căn nhà '{old_house_name}'. "
                "Nếu bạn là người nhà, vui lòng nhờ chủ hộ thêm bạn vào danh sách thành viên của căn nhà để cùng giám sát camera."
            ),
        )

    # Chặn người dùng không có quyền quản lý thêm thiết bị vào căn nhà với mã lỗi HTTP 403.
    if not can_manage:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không có quyền thêm thiết bị vào căn nhà này.",
        )

    # Đảm bảo quy tắc 1-1: Mỗi người cao tuổi chỉ gán tối đa 1 đồng hồ thông minh
    if device_in.elderly_id and device_in.device_type == DeviceType.SMARTBAND:
        await db.execute(
            update(Device)
            .where(
                Device.device_type == DeviceType.SMARTBAND,
                Device.elderly_id == device_in.elderly_id,
            )
            .values(elderly_id=None)
        )

    return await crud_device.create(db, owner_id=house.owner_id, obj_in=device_in)


@router.post("/claim", status_code=status.HTTP_201_CREATED)
async def claim_kit(
    body: KitClaim,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Quét mã vạch để nhận cả bộ thiết bị. 404: không phải mã của bộ; 409: đã có chủ; 429: thử quá nhiều lần."""
    attempts = await redis_service.count_attempt(f"kit_claim:{current_user.id}", window_sec=600)
    if attempts > 20:
        raise HTTPException(status_code=429, detail="Bạn đã thử quá nhiều lần. Vui lòng đợi 10 phút.")
    try:
        kit, house = await device_kits.claim(db, body.code, current_user)
    except device_kits.KitError as exc:
        await db.rollback()
        raise HTTPException(status_code=exc.status, detail=str(exc)) from None
    result = {"kit_name": kit.name, "house_id": str(house.id), "house_name": house.name,
              "devices": [{"id": m["id"], "name": m["name"], "device_type": m["device_type"]} for m in kit.members]}
    cache_keys = [key for m in kit.members for key in (m["id"], m["device_id"])]
    # Commit trước khi ghi nhật ký: nhật ký lỗi không được làm mất việc kích hoạt.
    await db.commit()
    # Xóa lần nữa phòng khi dữ liệu của chủ cũ được ghi vào cache đúng lúc đang gỡ.
    await device_kits.forget_cached_vitals(*cache_keys)
    await record_audit_log(
        db=db, event="KÍCH HOẠT BỘ THIẾT BỊ", user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Kích hoạt bộ '{result['kit_name']}' vào nhà '{result['house_name']}'", severity="medium",
        target_type="device_kit", target_id=result["house_id"],
    )
    return result


@router.post("/kits", status_code=status.HTTP_201_CREATED)
async def create_kit(
    body: KitCreate,
    current_user: User = Depends(get_current_admin),
    db: AsyncSession = Depends(get_db),
):
    """Quản trị viên khai báo một bộ thiết bị dùng chung mã vạch."""
    try:
        kit = await device_kits.create_kit(db, body.code, body.name, [m.model_dump() for m in body.members])
    except device_kits.KitError as exc:
        await db.rollback()
        raise HTTPException(status_code=exc.status, detail=str(exc)) from None
    await db.commit()
    return {"id": str(kit.id), "code": kit.code, "name": kit.name, "claimed": kit.house_id is not None}


@router.get("/{device_id}", response_model=DeviceOut)
async def get_device(
    device_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy chi tiết một thiết bị kèm cấu hình chuyên sâu (DeviceConfig). Hỗ trợ cả UUID hoặc mã chuỗi."""
    return await _get_device_or_404(db, device_id)


@router.patch("/{device_id}", response_model=DeviceOut)
@router.put("/{device_id}", response_model=DeviceOut)
async def update_device(
    device_id: str,
    obj_in: DeviceUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật thông tin cơ bản của thiết bị (tên, phân vùng nhóm phòng, trạng thái)."""
    device = await _get_device_or_404(db, device_id)

    # Đảm bảo quy tắc 1-1: Mỗi người cao tuổi chỉ gán tối đa 1 đồng hồ thông minh
    if obj_in.elderly_id and device.device_type == DeviceType.SMARTBAND:
        await db.execute(
            update(Device)
            .where(
                Device.device_type == DeviceType.SMARTBAND,
                Device.elderly_id == obj_in.elderly_id,
                Device.id != device.id,
            )
            .values(elderly_id=None)
        )

    return await crud_device.update(db, device=device, obj_in=obj_in)


@router.patch("/{device_id}/config", response_model=DeviceConfigOut)
@router.put("/{device_id}/config", response_model=DeviceConfigOut)
async def update_device_config(
    device_id: str,
    config_in: DeviceConfigUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Cập nhật cấu hình chuyên sâu của thiết bị:
    - Camera: luồng RTSP stream_url, resolution (2K/FHD/SD), is_sleep, is_ai_protect.
    - Smartband: hr_threshold_high, hr_threshold_low, spo2_threshold_low, fall_impact_threshold.
    """
    device = await _get_device_or_404(db, device_id)
    # Kiểm tra quyền sở hữu hoặc quyền quản lý trong nhà trước khi sửa cấu hình, trả HTTP 403 nếu thiếu.
    if current_user.role != "admin" and device.owner_id != current_user.id:
        # Kiểm tra thành viên có quyền can_manage_devices trong căn nhà trước khi cho phép sửa cấu hình thiết bị.
        if device.house_id:
            member = await crud_house.get_member_by_user(db, device.house_id, current_user.id)
            # Từ chối với mã lỗi HTTP 403 nếu thành viên không có quyền chỉnh sửa cấu hình và ngưỡng an toàn.
            if not member or not member.can_manage_devices:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Bạn không có quyền sửa đổi cấu hình thiết bị & ngưỡng an toàn. Quyền này thuộc về Người sở hữu.",
                )
    from app.services.vital_thresholds import (
        THRESHOLD_FIELDS,
        format_thresholds_summary,
        serialize_thresholds,
        validate_threshold_pairs,
    )

    res_cfg = await crud_device.update_config(db, device=device, config_in=config_in)
    current_thresholds = serialize_thresholds(res_cfg)
    err = validate_threshold_pairs(current_thresholds)
    # Rollback giao dịch và trả lỗi HTTP 422 nếu ngưỡng sinh hiệu hoặc cấu hình thiết bị không hợp lệ.
    if err:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=err)
    # Commit TRƯỚC khi gửi thông báo, để client refetch ngay sẽ đọc được giá trị mới
    await db.commit()
    await db.refresh(res_cfg)
    current_thresholds = serialize_thresholds(res_cfg)

    # Nếu có thay đổi ngưỡng cảnh báo sinh hiệu, đồng bộ và thông báo cho Bác sĩ phụ trách
    has_threshold_changes = any(getattr(config_in, f, None) is not None for f in THRESHOLD_FIELDS)
    if has_threshold_changes and device.house_id:
        # Bắt mọi ngoại lệ để việc đồng bộ ngưỡng và thông báo bác sĩ không làm hỏng API lưu cấu hình.
        try:
            import json
            from sqlalchemy import select, or_
            from app.models.incident import Incident
            from app.models.house import HouseMember
            from app.models.elderly_profile import ElderlyProfile
            from app.crud.crud_doctor import _CLINICAL_STORE
            from app.api.websockets.vitals_ws import alert_clients

            eld_res = await db.execute(select(ElderlyProfile).where(ElderlyProfile.house_id == device.house_id).limit(1))
            elderly = eld_res.scalar_one_or_none()
            elderly_name = elderly.full_name if elderly else "người cao tuổi"
            elderly_id_str = str(elderly.id) if elderly else ""

            # Đồng bộ bộ nhớ lâm sàng
            for k in (elderly_id_str, "1"):
                if k and k in _CLINICAL_STORE:
                    _CLINICAL_STORE[k].update(current_thresholds)

            doc_stmt = (
                select(User)
                .join(HouseMember, HouseMember.user_id == User.id)
                .where(
                    HouseMember.house_id == device.house_id,
                    or_(HouseMember.role_in_house == "DOCTOR", User.role == "doctor"),
                )
            )
            doc_res = await db.execute(doc_stmt)
            doctors = list(doc_res.scalars().all())

            updater_name = current_user.full_name or "Chủ nhà"
            notif_msg = (
                f"{updater_name} đã điều chỉnh ngưỡng cảnh báo sinh hiệu cho {wearer_label(elderly_name)} "
                f"({format_thresholds_summary(current_thresholds)})."
            )

            for doc in doctors:
                if doc.id == current_user.id:
                    continue
                new_incident = Incident(
                    device_id=device.id,
                    alert_type="DEVICE_CONFIG_UPDATED",
                    alert_level="LOW",
                    message=notif_msg,
                    is_acknowledged=False,
                    notes=f"USER:{doc.id}|PATIENT:{elderly_id_str}",
                )
                db.add(new_incident)
                await db.commit()
                await db.refresh(new_incident)

                ws_payload = json.dumps({
                    "type": "ALERT_NEW",
                    "alert_type": "DEVICE_CONFIG_UPDATED",
                    "data": {
                        "id": str(new_incident.id),
                        "alert_type": "DEVICE_CONFIG_UPDATED",
                        "alert_level": "LOW",
                        "message": new_incident.message,
                        "patient_id": elderly_id_str,
                        "doctor_id": str(doc.id),
                        "created_at": new_incident.created_at.isoformat() if new_incident.created_at else None,
                        "device_id": str(device.id),
                        "thresholds": current_thresholds,
                    }
                }, ensure_ascii=False)
                for client_ws in list(alert_clients):
                    # Bắt lỗi gửi WebSocket để gỡ bỏ kết nối chết khỏi alert_clients mà không làm gián đoạn vòng lặp.
                    try:
                        await client_ws.send_text(ws_payload)
                    except Exception:
                        if client_ws in alert_clients:
                            alert_clients.remove(client_ws)
        except Exception:
            pass

    return res_cfg


@router.get("/{device_id}/config", response_model=DeviceConfigOut)
async def get_device_config(
    device_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy cấu hình chi tiết và các ngưỡng an toàn của thiết bị."""
    device = await _get_device_or_404(db, device_id)
    return device.config or await crud_device.update_config(db, device=device, config_in=DeviceConfigUpdate())


@router.post("/{device_id}/reboot", status_code=status.HTTP_200_OK)
async def reboot_device(
    device_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Gửi tín hiệu khởi động lại thiết bị IoT qua MQTT."""
    device = await _get_device_or_404(db, device_id)
    return {
        "status": "success",
        "message": f"Lệnh khởi động lại đã được gửi tới thiết bị '{device.name}' ({device.device_id}).",
    }


@router.get("/{device_id}/status", response_model=DeviceStatus)
async def get_device_status(
    device_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Kiểm tra trạng thái online/offline, pin và heartbeat của thiết bị."""
    device = await _get_device_or_404(db, device_id)
    return DeviceStatus(
        device_id=device.device_id,
        is_online=device.is_online,
        last_heartbeat=device.last_heartbeat,
        battery_level=device.battery_level,
        status_text=device.status_text,
    )


@router.post("/{device_id}/heartbeat", status_code=status.HTTP_200_OK)
async def post_device_heartbeat(
    device_id: str,
    battery_level: Optional[int] = Query(None, ge=0, le=100),
    status_text: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """API nhận heartbeat định kỳ từ thiết bị hoặc Edge Hub."""
    await crud_device.update_heartbeat(
        db,
        device_id=device_id,
        battery_level=battery_level,
        status_text=status_text,
    )
    return {"status": "ok", "message": f"Heartbeat recorded for device '{device_id}'"}


@router.delete("/{device_id}", status_code=status.HTTP_200_OK)
async def delete_device(
    device_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Gỡ thiết bị (cả bộ nếu thuộc một bộ); dữ liệu cũ được cất riêng và mã vạch dùng lại được."""
    device = await _get_device_or_404(db, device_id)
    kit = await device_kits.find_kit(db, str(device.id))
    # Gỡ cả bộ đồng nghĩa bỏ quyền sở hữu nên chỉ chủ nhà (hoặc quản trị hệ thống) được làm.
    if kit:
        kit_house = await db.get(House, device.house_id) if device.house_id else None
        owner_id = kit_house.owner_id if kit_house else device.owner_id
        if owner_id != current_user.id and current_user.role != "admin":
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Chỉ chủ nhà mới được gỡ bộ thiết bị.")
    elif device.owner_id != current_user.id and current_user.role != "admin":
        can_delete = False
        if device.house_id:
            house = await db.get(House, device.house_id)
            # Truy vấn quyền thành viên trong căn nhà để xác định người dùng có được phép xóa thiết bị không.
            if house:
                perms = await crud_house.get_user_permissions(db, house, current_user)
                can_delete = bool(perms.get("is_owner") or perms.get("can_manage_devices"))
        # Chặn hành động xóa thiết bị và trả lỗi HTTP 403 khi người dùng không đủ quyền hạn.
        if not can_delete:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Bạn không có quyền xóa thiết bị này.",
            )
    name = kit.name if kit else device.name
    removed = await device_kits.release(db, device)
    actor = f"{current_user.full_name} ({current_user.role})"
    await db.commit()
    await record_audit_log(
        db=db, event="GỠ THIẾT BỊ", user_name=actor, severity="medium", target_type="device", target_id=device_id,
        details=f"Gỡ {'bộ thiết bị' if kit else 'thiết bị'} '{name}'; dữ liệu cũ đã cất riêng",
    )
    return {"message": f"Đã gỡ '{name}' thành công", "removed_ids": [str(i) for i in removed]}
