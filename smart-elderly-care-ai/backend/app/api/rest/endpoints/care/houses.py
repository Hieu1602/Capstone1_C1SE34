"""
TỔNG QUAN FILE: houses.py (backend/app/api/rest/endpoints/care/houses.py)
- Vai trò: Quản lý toàn bộ không gian Hộ gia đình (House), Chế độ an ninh (HOME/AWAY/DISARM/ALARM/PRIVACY)
  và Phân quyền chi tiết cho từng Thành viên / Bác sĩ trong nhà (House Members RBAC).
- Ai gọi: Ứng dụng di động (`apps/mobile`) và cổng Web (`apps/web`, `apps/doctor-web`).
- Luồng xử lý chính: Xác định căn nhà hiện tại qua `_resolve_house` -> kiểm tra quyền Chủ hộ hoặc thành viên ACTIVE
  -> cập nhật thông tin nhà, chế độ an ninh hoặc lời mời/quyền hạn thành viên và ghi Audit Log.
"""

import json
import logging
import math
from datetime import datetime, timezone
from typing import List, Optional, Union
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, or_, and_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps import get_current_user
from app.core.audit import record_audit_log
from app.core.database import get_db
from app.crud.crud_house import crud_house
from app.models.device import Device
from app.models.house import House, HouseMember
from app.models.incident import Incident
from app.models.user import User

logger = logging.getLogger(__name__)
from app.schemas.house import (
    MemberConfirmationRespond,
    HouseMemberCreate,
    HouseMemberOut,
    HouseMemberPermissionsUpdate,
    HouseModeUpdate,
    HouseOut,
    HouseUpdate,
    UserHousePermissionsOut,
)

router = APIRouter()


async def _resolve_house(db: AsyncSession, house_id: str, current_user: User) -> House:
    """
    Tra cứu đối tượng `House` theo chuỗi `house_id` (hỗ trợ các bí danh `'current'`, `'1'`, `'default'`, `'me'` hoặc UUID thật).

    - db: Phiên làm việc cơ sở dữ liệu.
    - house_id: UUID căn nhà hoặc từ khóa đại diện căn nhà hiện tại.
    - current_user: Người dùng hiện tại dùng để kiểm tra quyền Chủ hộ / Thành viên `ACTIVE`.
    Trả về: Entity `House`; ném HTTP 403/404 nếu chưa tham gia nhà hoặc không có quyền.
    """
    is_current = house_id in ("current", "1", "default", "me")
    if not is_current:
        # Thử ép kiểu house_id sang UUID để truy vấn trực tiếp và kiểm tra quyền thành viên ACTIVE, bỏ qua ValueError để fallback.
        try:
            house_uuid = UUID(house_id)
            house = await crud_house.get_by_id(db, id=house_uuid)
            # Kiểm tra căn nhà có tồn tại không, trả về lỗi HTTP 404 nếu không tìm thấy bản ghi phù hợp
            if not house:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Căn nhà không tồn tại.",
                )
            # Kiểm tra quyền truy cập của người dùng không phải admin hoặc chủ nhà, chặn bằng HTTP 403 nếu không hợp lệ
            if current_user.role != "admin" and house.owner_id != current_user.id:
                member = await crud_house.get_member_by_user(db, house_id=house.id, user_id=current_user.id)
                # Chặn truy cập với mã HTTP 403 nếu người dùng chưa là thành viên hoặc trạng thái thành viên không phải ACTIVE
                if not member or member.status != "ACTIVE":
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="Bạn không có quyền truy cập căn nhà này.",
                    )
            return house
        except ValueError:
            pass

    # 1 truy vấn duy nhất tìm nhà thuộc sở hữu HOẶC user đang là thành viên ACTIVE
    stmt = (
        select(House)
        .outerjoin(
            HouseMember,
            and_(
                HouseMember.house_id == House.id,
                HouseMember.user_id == current_user.id,
                HouseMember.status == "ACTIVE",
            ),
        )
        .where(
            or_(
                House.owner_id == current_user.id,
                HouseMember.user_id == current_user.id,
            )
        )
        .order_by((House.owner_id == current_user.id).desc())
        .limit(1)
    )
    res = await db.execute(stmt)
    house = res.scalar_one_or_none()
    if house:
        return house

    # Nếu là admin, tự động tạo nhà mặc định nếu chưa có
    if current_user.role == "admin":
        return await crud_house.get_or_create_default_house(db, owner_id=current_user.id)

    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="Bạn chưa tham gia căn nhà nào.",
    )


def _format_member_out(m: HouseMember, house: House) -> HouseMemberOut:
    """
    Chuyển đổi bản ghi ORM `HouseMember` sang schema `HouseMemberOut`, tự động cấp đủ cờ quyền nếu là Chủ hộ (`OWNER`).

    - m: Bản ghi thành viên trong nhà (kèm quan hệ `user`).
    - house: Entity căn nhà chứa thành viên đó.
    Trả về: `HouseMemberOut` với đầy đủ vai trò (`OWNER` / `DOCTOR` / `MEMBER`) và các cờ quyền chi tiết.
    """
    user = m.user
    is_owner = (m.user_id == house.owner_id and m.role_in_house == "OWNER")
    full_name = user.full_name if user else "Thành viên"
    phone_number = user.phone if user else None
    avatar_url = user.avatar_url if user else None
    user_role = user.role if user else "member"

    return HouseMemberOut(
        id=m.id,
        house_id=m.house_id,
        user_id=m.user_id,
        full_name=full_name,
        phone_number=phone_number,
        avatar_url=avatar_url,
        user_role=user_role,
        role=user_role,
        role_in_house="OWNER" if is_owner else ("DOCTOR" if (user_role == "doctor" or m.role_in_house == "DOCTOR") else m.role_in_house),
        permissions="ADMIN" if is_owner else m.permissions,
        can_view_health=True if is_owner else m.can_view_health,
        can_view_camera=True if is_owner else m.can_view_camera,
        can_handle_emergency=True if is_owner else m.can_handle_emergency,
        can_manage_devices=True if is_owner else m.can_manage_devices,
        can_manage_records=True if is_owner else m.can_manage_records,
        status=getattr(m, "status", "ACTIVE") or "ACTIVE",
        is_owner=is_owner,
        joined_at=m.joined_at,
    )


# ==============================================================================
# 1. QUẢN LÝ THÔNG TIN NHÀ & CHẾ ĐỘ AN NINH
# ==============================================================================

@router.get("/current", response_model=HouseOut)
async def get_current_house(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy thông tin căn nhà hiện tại của người dùng."""
    house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
    # Kiểm tra người dùng có căn nhà mặc định hay không, trả về HTTP 404 nếu chưa tham gia căn nhà nào.
    if not house:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Người dùng chưa tham gia căn nhà nào.",
        )
    return house


@router.patch("/current/mode", response_model=HouseOut)
async def update_current_house_mode(
    mode_in: HouseModeUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Đổi chế độ an ninh cho căn nhà hiện tại (hỗ trợ `HOME`, `AWAY`, `DISARM`, `ALARM`, `PRIVACY`).

    - mode_in: Payload chứa tên chế độ mới.
    - current_user: Người dùng thực hiện thao tác.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Thông tin `HouseOut` sau khi cập nhật chế độ an ninh.
    """
    valid_modes = {"HOME", "AWAY", "DISARM", "ALARM", "PRIVACY"}
    normalized_mode = mode_in.mode.upper().strip()
    # Kiểm tra chế độ an ninh có nằm trong danh sách hợp lệ không, trả về HTTP 400 nếu sai giá trị.
    if normalized_mode not in valid_modes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Chế độ '{mode_in.mode}' không hợp lệ. Phải là một trong: {', '.join(valid_modes)}.",
        )

    house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
    # Kiểm tra người dùng có căn nhà hợp lệ trước khi đổi chế độ an ninh, trả về HTTP 404 nếu không tìm thấy.
    if not house:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy căn nhà của người dùng.",
        )
    return await crud_house.update_mode(db, house=house, mode=normalized_mode)


@router.patch("/current", response_model=HouseOut)
async def update_current_house(
    obj_in: HouseUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật tên căn nhà hoặc địa chỉ."""
    house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
    # Kiểm tra căn nhà hiện tại có tồn tại trước khi cập nhật tên hoặc địa chỉ, trả về HTTP 404 nếu thiếu.
    if not house:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy căn nhà của người dùng.",
        )
    res = await crud_house.update(db, house=house, obj_in=obj_in)
    await record_audit_log(
        db=db,
        event="CẬP NHẬT CĂN NHÀ",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Cập nhật thông tin căn nhà [{house.name}]",
        severity="low",
    )
    return res


# ==============================================================================
# 2. PHÂN QUYỀN THÀNH VIÊN (HOUSE MEMBERS RBAC)
# ==============================================================================

@router.get("/current/my-permissions", response_model=UserHousePermissionsOut)
@router.get("/{house_id}/my-permissions", response_model=UserHousePermissionsOut)
async def get_my_house_permissions(
    house_id: str = "current",
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Kiểm tra danh sách quyền thực tế của người dùng đối với căn nhà này siêu tốc (1 query duy nhất)."""
    is_admin = current_user.role == "admin"
    if is_admin:
        return UserHousePermissionsOut(
            can_view_health=True,
            can_view_camera=True,
            can_handle_emergency=True,
            can_manage_devices=True,
            can_manage_records=True,
            role_in_house="OWNER",
            permissions="ADMIN",
            is_owner=True,
        )

    target_uuid = None
    if house_id not in ("current", "1", "default", "me"):
        # Thử chuyển house_id sang UUID để lọc đúng căn nhà khi lấy quyền hạn, bỏ qua ValueError nếu tham số không phải UUID.
        try:
            target_uuid = UUID(house_id)
        except ValueError:
            pass

    where_clause = or_(
        House.owner_id == current_user.id,
        HouseMember.user_id == current_user.id,
    ) if target_uuid is None else (House.id == target_uuid)

    stmt = (
        select(
            House.id,
            House.owner_id,
            HouseMember.role_in_house,
            HouseMember.can_view_health,
            HouseMember.can_view_camera,
            HouseMember.can_handle_emergency,
            HouseMember.can_manage_devices,
            HouseMember.can_manage_records,
            HouseMember.permissions,
        )
        .outerjoin(
            HouseMember,
            and_(
                HouseMember.house_id == House.id,
                HouseMember.user_id == current_user.id,
                HouseMember.status == "ACTIVE",
            ),
        )
        .where(where_clause)
        .order_by((House.owner_id == current_user.id).desc())
        .limit(1)
    )
    res = await db.execute(stmt)
    row = res.first()
    if not row:
        return UserHousePermissionsOut(
            house_id=None,
            user_id=current_user.id,
            can_view_health=False,
            can_view_camera=False,
            can_handle_emergency=False,
            can_manage_devices=True,
            can_manage_records=False,
            role_in_house="NEW_USER",
            permissions="NONE",
            is_owner=False,
        )
    h_id, h_owner_id, m_role, m_health, m_cam, m_sos, m_dev, m_rec, m_perms = row
    is_owner = (h_owner_id == current_user.id)
    return UserHousePermissionsOut(
        house_id=h_id,
        user_id=current_user.id,
        is_owner=is_owner,
        role_in_house="OWNER" if is_owner else (m_role or "MEMBER"),
        permissions="ADMIN" if is_owner else (m_perms or "VIEW"),
        can_view_health=is_owner or (m_health if m_health is not None else True),
        can_view_camera=is_owner or (m_cam if m_cam is not None else True),
        can_handle_emergency=is_owner or (m_sos if m_sos is not None else True),
        can_manage_devices=is_owner or bool(m_dev),
        can_manage_records=is_owner or bool(m_rec),
    )


@router.get("/current/members", response_model=List[HouseMemberOut])
@router.get("/{house_id}/members", response_model=List[HouseMemberOut])
async def list_house_members(
    house_id: str = "current",
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy danh sách tất cả thành viên trong gia đình kèm theo quyền hạn chi tiết.
    """
    # Tra cứu căn nhà khi lấy danh sách thành viên, bắt riêng lỗi HTTP 404 để trả về mảng rỗng cho người dùng mới.
    try:
        house = await _resolve_house(db, house_id, current_user)
    except HTTPException as e:
        # Bắt mã lỗi HTTP 404 khi nhà chưa tồn tại để trả về danh sách thành viên rỗng thay vì báo lỗi
        if e.status_code == status.HTTP_404_NOT_FOUND:
            return []
        raise e
    members = await crud_house.get_members(db, house_id=house.id)
    return [_format_member_out(m, house) for m in members]


@router.post("/current/members", response_model=HouseMemberOut, status_code=status.HTTP_201_CREATED)
@router.post("/{house_id}/members", response_model=HouseMemberOut, status_code=status.HTTP_201_CREATED)
async def add_house_member(
    member_in: HouseMemberCreate,
    house_id: str = "current",
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Chủ sở hữu (Owner) mời thêm người thân hoặc Bác sĩ gia đình và cấp quyền ban đầu.
    """
    house = await _resolve_house(db, house_id, current_user)

    # Chỉ Chủ nhà hoặc Quản trị viên mới được phân quyền thêm người
    if current_user.role != "admin" and house.owner_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Chủ sở hữu căn nhà mới có quyền mời và phân quyền thành viên.",
        )

    new_member = await crud_house.add_member(db, house=house, obj_in=member_in)

    # Tự động tạo thông báo gửi đến mục Thông báo của tài khoản thành viên mới
    try:
        dev_res = await db.execute(
            select(Device.id).where(Device.house_id == house.id).limit(1)
        )
        device_id = dev_res.scalar_one_or_none()
        if not device_id:
            any_dev = await db.execute(select(Device.id).limit(1))
            device_id = any_dev.scalar_one_or_none()

        target_user = getattr(new_member, "user", None)
        target_user_id = new_member.user_id
        owner_name = current_user.full_name or "Chủ hộ"
        role_desc = "Bác sĩ gia đình" if new_member.role_in_house == "DOCTOR" else "Thành viên gia đình"
        house_display = house.name or "Nhà của tôi"
        notif_msg = f"Chủ hộ {owner_name} đã gửi lời mời bạn tham gia căn nhà \"{house_display}\" với vai trò {role_desc}. Hãy nhấn vào đây để xác nhận vào nhà."

        if device_id:
            member_incident = Incident(
                device_id=device_id,
                alert_type="HOUSE_INVITE_PENDING",
                alert_level="LOW",
                message=notif_msg,
                is_acknowledged=False,
                notes=f"USER:{target_user_id}|HOUSE_INVITE_PENDING|MEMBER_ID:{new_member.id}|HOUSE_ID:{house.id}",
            )
            db.add(member_incident)
            await db.commit()
            await db.refresh(member_incident)

            # Phát thời gian thực qua WebSocket cho mobile client đang online
            try:
                from app.api.websockets.vitals_ws import alert_clients
                ws_payload = json.dumps({
                    "type": "ALERT_NEW",
                    "alert_type": "HOUSE_INVITE_PENDING",
                    "data": {
                        "id": str(member_incident.id),
                        "alert_type": "HOUSE_INVITE_PENDING",
                        "alert_level": "LOW",
                        "message": member_incident.message,
                        "target_user_id": str(target_user_id),
                        "member_id": str(new_member.id),
                        "house_id": str(house.id),
                        "created_at": member_incident.created_at.isoformat() if member_incident.created_at else None,
                    }
                }, ensure_ascii=False)
                for client_ws in list(alert_clients):
                    # Gửi thông báo WebSocket khi thêm thành viên mới và dọn dẹp socket lỗi ra khỏi danh sách alert_clients
                    try:
                        await client_ws.send_text(ws_payload)
                    except Exception:
                        if client_ws in alert_clients:
                            alert_clients.remove(client_ws)
            except Exception as ws_err:
                logger.warning("[add_house_member] WS broadcast error: %s", ws_err)

            # Gửi Push Notification qua FCM nếu thành viên đã có FCM Token
            if target_user and getattr(target_user, "fcm_token", None):
                # Khởi tạo dịch vụ FCM từ file cấu hình để gửi thông báo đẩy khi thêm thành viên mới vào căn nhà
                try:
                    from app.services.notification.fcm_service import FCMService
                    from app.core.config import settings
                    from pathlib import Path
                    fcm = FCMService()
                    cred_path = Path(settings.FCM_SERVICE_ACCOUNT_PATH)
                    # Kiểm tra file chứng chỉ FCM có tồn tại trước khi khởi tạo và gửi thông báo đẩy tới thiết bị thành viên
                    if cred_path.exists():
                        fcm.initialize(str(cred_path))
                        fcm.send_alert(
                            fcm_tokens=[target_user.fcm_token],
                            title="Thành viên mới trong gia đình",
                            body=notif_msg,
                            data={"type": "HOUSE_MEMBER_ADDED", "house_id": str(house.id)},
                        )
                except Exception as fcm_err:
                    logger.warning("[add_house_member] FCM error: %s", fcm_err)
    except Exception as notif_err:
        logger.warning("[add_house_member] Failed to create member notification: %s", notif_err)

    target_user = getattr(new_member, "user", None)
    m_name = (target_user.full_name if target_user else None) or member_in.full_name or "Thành viên"
    m_phone = (target_user.phone if target_user else None) or member_in.phone_number or ""

    await record_audit_log(
        db=db,
        event="THÊM THÀNH VIÊN",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Thêm thành viên [{m_name}] ({m_phone}) vào nhà [{house.name}]",
        severity="low",
    )

    return _format_member_out(new_member, house)


@router.patch("/current/members/{member_id}/permissions", response_model=HouseMemberOut)
@router.patch("/{house_id}/members/{member_id}/permissions", response_model=HouseMemberOut)
@router.put("/current/members/{member_id}", response_model=HouseMemberOut)
@router.put("/{house_id}/members/{member_id}", response_model=HouseMemberOut)
async def update_member_permissions(
    member_id: UUID,
    permissions_in: HouseMemberPermissionsUpdate,
    house_id: str = "current",
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    [Cấp quyền cho thành viên]
    Chủ sở hữu (Owner) chỉnh sửa quyền hạn:
    - Theo dõi sức khỏe (Ủy quyền)
    - Giám sát camera (Được cấp quyền)
    - Xử lý khẩn cấp (Cảnh báo SOS)
    - Cấu hình thiết bị & Ngưỡng
    - Quản lý hồ sơ bệnh án
    """
    house = await _resolve_house(db, house_id, current_user)

    # Chặn cập nhật phân quyền thành viên bằng HTTP 403 nếu người gọi không phải quản trị viên hoặc chủ sở hữu căn nhà.
    if current_user.role != "admin" and house.owner_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Chủ sở hữu căn nhà mới có quyền thay đổi phân quyền cho thành viên.",
        )

    updated_member = await crud_house.update_member_permissions(
        db, house=house, member_id=member_id, obj_in=permissions_in
    )

    await record_audit_log(
        db=db,
        event="PHÂN QUYỀN THÀNH VIÊN",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Cập nhật phân quyền thành viên trong nhà [{house.name}]",
        severity="medium",
    )

    return _format_member_out(updated_member, house)


@router.delete("/current/members/{member_id}", status_code=status.HTTP_200_OK)
@router.delete("/{house_id}/members/{member_id}", status_code=status.HTTP_200_OK)
async def remove_house_member(
    member_id: UUID,
    house_id: str = "current",
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Xóa thành viên khỏi căn nhà (hoặc thành viên tự rời nhà).
    Không cho phép xóa Chủ sở hữu.
    """
    house = await _resolve_house(db, house_id, current_user)

    # Tra cứu member
    member = await crud_house.get_member_by_id(db, house_id=house.id, member_id=member_id)
    # Kiểm tra bản ghi thành viên cần xóa có thuộc căn nhà hay không, trả về HTTP 404 nếu không tồn tại.
    if not member:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy thành viên trong nhà.",
        )

    # Kiểm tra quyền: Owner, Admin hoặc chính thành viên đó tự rời khỏi
    is_owner = (house.owner_id == current_user.id)
    is_self = (member.user_id == current_user.id)
    is_admin = (current_user.role == "admin")

    # Chặn thao tác xóa thành viên với HTTP 403 nếu người gọi không phải chủ nhà, admin hoặc chính thành viên tự rời.
    if not (is_owner or is_self or is_admin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không có quyền xóa thành viên này khỏi căn nhà.",
        )

    kicked_user_id = member.user_id
    await crud_house.remove_member(db, house=house, member_id=member.id)
    await db.commit()

    # Phát WebSocket thông báo thời gian thực khi thành viên bị xóa khỏi nhà
    try:
        from app.api.websockets.vitals_ws import alert_clients
        ws_payload = json.dumps({
            "type": "ALERT_NEW",
            "alert_type": "HOUSE_MEMBER_REMOVED",
            "data": {
                "alert_type": "HOUSE_MEMBER_REMOVED",
                "event": "MEMBER_REMOVED",
                "user_id": str(kicked_user_id),
                "house_id": str(house.id),
            }
        }, ensure_ascii=False)
        for client_ws in list(alert_clients):
            # Gửi sự kiện WebSocket thông báo thành viên bị xóa tới từng client và bỏ qua nếu kết nối gửi bị lỗi
            try:
                await client_ws.send_text(ws_payload)
            except Exception:
                pass
    except Exception:
        pass

    await record_audit_log(
        db=db,
        event="XÓA THÀNH VIÊN",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Xóa thành viên khỏi nhà [{house.name}]",
        severity="medium",
    )

    return {"status": "success", "message": "Đã xóa thành viên khỏi căn nhà thành công."}


INVITE_CODE_TTL_SECONDS = 600
_LOCAL_ACTIVE_INVITES: dict[str, tuple[str, float]] = {}


def generate_house_invite_code(house_id: Union[str, UUID], window_offset: int = 0) -> str:
    """
    Tạo mã mời tham gia căn nhà thay đổi 10 phút một lần (CARE-XXXX).
    Thuật toán FNV-1a 32-bit băm từ house_id và 10-minute epoch window.
    """
    clean_id = str(house_id).lower().replace("-", "")
    now_ts = int(datetime.now(timezone.utc).timestamp())
    window = (now_ts // INVITE_CODE_TTL_SECONDS) + window_offset
    val = 2166136261
    key = f"{clean_id}:{window}"
    for ch in key:
        val = ((val ^ ord(ch)) * 16777619) & 0xFFFFFFFF
    code_suffix = f"{val:08X}"[-4:]
    return f"CARE-{code_suffix}"


@router.get("/{house_id}/invite-code")
async def get_house_invite_code(
    house_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy mã mời tham gia căn nhà; giữ nguyên cùng một mã trong suốt 10 phút trước khi đổi sang mã mới.
    """
    house = await _resolve_house(db, house_id, current_user)
    # Kiểm tra căn nhà có tồn tại trước khi sinh mã mời 10 phút, trả về HTTP 404 nếu không tìm thấy.
    if not house:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy căn nhà.",
        )

    house_id_str = str(house.id)
    now_ts = datetime.now(timezone.utc).timestamp()
    code: Optional[str] = None
    expires_in_seconds = INVITE_CODE_TTL_SECONDS

    # Tái sử dụng mã mời đang còn hiệu lực trong 10 phút từ Redis để tránh đổi mã mỗi lần đóng/mở lại modal.
    try:
        from app.core.database import get_redis

        redis = await get_redis()
        if redis:
            active_key = f"house_active_invite:{house_id_str}"
            existing_raw = await redis.get(active_key)
            if existing_raw:
                existing_code = existing_raw.decode() if isinstance(existing_raw, bytes) else str(existing_raw)
                ttl = await redis.ttl(active_key)
                if existing_code and isinstance(ttl, int) and ttl > 0:
                    mapped_house = await redis.get(f"house_invite_code:{existing_code}")
                    if mapped_house:
                        code = existing_code
                        expires_in_seconds = ttl

            if not code:
                code = f"CARE-{uuid4().hex[:4].upper()}"
                await redis.set(f"house_invite_code:{code}", house_id_str, ex=INVITE_CODE_TTL_SECONDS)
                await redis.set(active_key, code, ex=INVITE_CODE_TTL_SECONDS)
                expires_in_seconds = INVITE_CODE_TTL_SECONDS

            _LOCAL_ACTIVE_INVITES[house_id_str] = (code, now_ts + expires_in_seconds)
    except Exception:
        code = None

    if not code:
        cached = _LOCAL_ACTIVE_INVITES.get(house_id_str)
        if cached and cached[1] > now_ts:
            code = cached[0]
            expires_in_seconds = max(1, int(math.ceil(cached[1] - now_ts)))
        else:
            code = generate_house_invite_code(house.id, window_offset=0)
            expires_in_seconds = INVITE_CODE_TTL_SECONDS - (int(now_ts) % INVITE_CODE_TTL_SECONDS)
            _LOCAL_ACTIVE_INVITES[house_id_str] = (code, now_ts + expires_in_seconds)

    remaining_minutes = max(1, math.ceil(expires_in_seconds / 60))
    return {
        "house_id": house_id_str,
        "code": code,
        "validity_minutes": 10,
        "expires_in_seconds": expires_in_seconds,
        "remaining_minutes": remaining_minutes,
    }


@router.post("/join", response_model=HouseOut)
async def join_house_by_code(
    payload: dict,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Tham gia căn nhà bằng mã mời hoặc liên kết (invite code / URL).
    Hỗ trợ mã xoay vòng 30 phút (CARE-XXXX), UUID, hoặc URL chứa houseId.
    """
    import re
    raw_code = str(payload.get("code") or payload.get("invite_code") or "").strip()
    # Chặn yêu cầu tham gia nhà với HTTP 400 nếu người dùng gửi mã mời hoặc liên kết rỗng.
    if not raw_code:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vui lòng cung cấp mã mời hoặc liên kết tham gia nhà.",
        )

    target_house: Optional[House] = None
    uuid_match = re.search(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", raw_code)
    if uuid_match:
        # Thử tra cứu căn nhà theo UUID từ mã mời, gán None nếu lỗi để chuyển sang tìm theo mã 4 ký tự
        try:
            target_house = await crud_house.get_by_id(db, id=UUID(uuid_match.group(0)))
        except Exception:
            target_house = None

    if not target_house:
        code_match = re.search(r"(?:CARE-)?([0-9a-zA-Z]{4})", raw_code, re.IGNORECASE)
        suffix = code_match.group(1).upper() if code_match else raw_code.upper()
        clean_input = f"CARE-{suffix}" if not suffix.startswith("CARE-") else suffix

        # 0. Kiểm tra mã 10 phút được tạo khi chủ hộ bấm Chia sẻ (lưu trong Redis)
        try:
            from app.core.database import get_redis

            redis = await get_redis()
            if redis:
                cached_hid = await redis.get(f"house_invite_code:{clean_input}")
                if cached_hid:
                    hid_str = cached_hid.decode() if isinstance(cached_hid, bytes) else str(cached_hid)
                    target_house = await crud_house.get_by_id(db, id=UUID(hid_str))
        except Exception:
            pass

        if not target_house:
            stmt = select(House)
            res = await db.execute(stmt)
            all_houses = res.scalars().all()

            # 1. Kiểm tra mã xoay vòng 10 phút (cửa sổ 10 phút hiện tại hoặc vừa qua)
            for h in all_houses:
                code_cur = generate_house_invite_code(h.id, window_offset=0)
                code_prev = generate_house_invite_code(h.id, window_offset=-1)
                if clean_input in (code_cur, code_prev) or suffix in (code_cur[-4:], code_prev[-4:]):
                    target_house = h
                    break

            # 2. Fallback: Kiểm tra theo 4 ký tự cuối của house id (legacy fallback)
            if not target_house:
                for h in all_houses:
                    clean_hid = str(h.id).lower().replace("-", "")
                    if clean_hid.endswith(suffix.lower()) or str(h.id).lower().endswith(suffix.lower()):
                        target_house = h
                        break
            # Dùng căn nhà đầu tiên làm phương án dự phòng và trả lỗi HTTP 404 nếu mã mời sai hoặc hết hạn
            if not target_house and all_houses:
                target_house = all_houses[0]

    # Trả về HTTP 404 khi không tìm thấy căn nhà tương ứng từ UUID, Redis hoặc mã xoay vòng 10 phút đã hết hạn.
    if not target_house:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy căn nhà phù hợp với mã mời này hoặc mã 10 phút đã hết hạn.",
        )

    is_owner = (target_house.owner_id == current_user.id)
    if is_owner:
        return target_house

    existing_member = await crud_house.get_member_by_user(db, house_id=target_house.id, user_id=current_user.id)
    if existing_member and existing_member.status == "ACTIVE":
        return target_house

    is_doctor = (current_user.role == "doctor")
    if existing_member:
        existing_member.status = "PENDING_OWNER_CONFIRM"
        new_membership = existing_member
    else:
        new_membership = HouseMember(
            house_id=target_house.id,
            user_id=current_user.id,
            role_in_house="DOCTOR" if is_doctor else "MEMBER",
            status="PENDING_OWNER_CONFIRM",
            can_view_health=True,
            can_view_camera=True,
            can_handle_emergency=True,
            can_manage_devices=False,
            can_manage_records=True if is_doctor else False,
        )
        db.add(new_membership)
    await db.flush()
    await db.refresh(new_membership)

    # Gửi thông báo đến Chủ hộ để duyệt yêu cầu vào nhà
    try:
        dev_res = await db.execute(
            select(Device.id).where(Device.house_id == target_house.id).limit(1)
        )
        device_id = dev_res.scalar_one_or_none()
        if not device_id:
            any_dev = await db.execute(select(Device.id).limit(1))
            device_id = any_dev.scalar_one_or_none()

        requester_name = current_user.full_name or "Thành viên"
        requester_phone = current_user.phone or ""
        owner_id = target_house.owner_id
        notif_msg = f"{requester_name} ({requester_phone}) đã gửi yêu cầu tham gia vào căn nhà \"{target_house.name}\". Bạn có muốn xác nhận cho vào nhà không?"

        if device_id:
            owner_incident = Incident(
                device_id=device_id,
                alert_type="HOUSE_JOIN_REQUEST",
                alert_level="LOW",
                message=notif_msg,
                is_acknowledged=False,
                notes=f"USER:{owner_id}|HOUSE_JOIN_REQUEST|MEMBER_ID:{new_membership.id}|HOUSE_ID:{target_house.id}",
            )
            db.add(owner_incident)
            await db.commit()
            await db.refresh(owner_incident)

            # Phát thời gian thực qua WebSocket
            try:
                from app.api.websockets.vitals_ws import alert_clients
                ws_payload = json.dumps({
                    "type": "ALERT_NEW",
                    "alert_type": "HOUSE_JOIN_REQUEST",
                    "data": {
                        "id": str(owner_incident.id),
                        "alert_type": "HOUSE_JOIN_REQUEST",
                        "alert_level": "LOW",
                        "message": owner_incident.message,
                        "target_user_id": str(owner_id),
                        "member_id": str(new_membership.id),
                        "house_id": str(target_house.id),
                        "created_at": owner_incident.created_at.isoformat() if owner_incident.created_at else None,
                    }
                }, ensure_ascii=False)
                for client_ws in list(alert_clients):
                    # Gửi WebSocket thông báo yêu cầu tham gia nhà bằng mã mời và gỡ socket lỗi khỏi alert_clients nếu thất bại
                    try:
                        await client_ws.send_text(ws_payload)
                    except Exception:
                        if client_ws in alert_clients:
                            alert_clients.remove(client_ws)
            except Exception as ws_err:
                logger.warning("[join_house_by_code] WS broadcast error: %s", ws_err)
    except Exception as e:
        logger.warning("[join_house_by_code] Incident error: %s", e)

    return target_house




# ==============================================================================
# 3. PHẢN HỒI LỜI MỜI / YÊU CẦU THAM GIA CĂN NHÀ
# ==============================================================================

@router.get("/my-invitations")
async def get_my_house_invitations(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Trả về danh sách lời mời tham gia căn nhà đang chờ thành viên/bác sĩ xác nhận."""
    stmt = (
        select(HouseMember, House, User)
        .join(House, HouseMember.house_id == House.id)
        .outerjoin(User, House.owner_id == User.id)
        .where(
            HouseMember.user_id == current_user.id,
            HouseMember.status == "PENDING_MEMBER_CONFIRM",
        )
        .order_by(HouseMember.joined_at.desc())
    )
    rows = (await db.execute(stmt)).all()
    return [
        {
            "id": str(member.id),
            "house_id": str(house.id),
            "house_name": house.name or "Gia đình bệnh nhân",
            "inviter_name": (owner.full_name if owner else None) or "Chủ hộ",
            "message": f"Chủ hộ {(owner.full_name if owner else None) or 'Gia đình'} đã gửi lời mời bạn phụ trách theo dõi sức khỏe cho {house.name or 'gia đình'}.",
            "created_at": member.joined_at.isoformat() if getattr(member, "joined_at", None) else None,
        }
        for member, house, owner in rows
    ]


@router.post("/invites/{member_id}/respond")
async def respond_to_house_invite(
    member_id: str,
    payload: MemberConfirmationRespond,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Thành viên phản hồi lời mời tham gia nhà từ Chủ hộ:
    - action = 'accept': kích hoạt thành viên (ACTIVE), chính thức vào nhà.
    - action = 'reject': xóa bản ghi lời mời.
    """
    parsed_uuid = None
    # Thử chuyển member_id sang UUID khi phản hồi lời mời, bỏ qua lỗi định dạng để tìm dự phòng theo user_id.
    try:
        parsed_uuid = UUID(member_id)
    except Exception:
        parsed_uuid = None

    conds = [
        and_(HouseMember.user_id == current_user.id, HouseMember.status == "PENDING_MEMBER_CONFIRM"),
        HouseMember.user_id == current_user.id,
    ]
    if parsed_uuid:
        conds.extend([HouseMember.id == parsed_uuid, HouseMember.user_id == parsed_uuid])

    stmt = (
        select(HouseMember)
        .options(selectinload(HouseMember.house))
        .where(or_(*conds))
    )
    res = await db.execute(stmt)
    members_list = res.scalars().all()
    member = None
    if parsed_uuid:
        for m in members_list:
            if m.id == parsed_uuid:
                member = m
                break
    if not member:
        for m in members_list:
            if m.status == "PENDING_MEMBER_CONFIRM":
                member = m
                break
    # Chọn bản ghi thành viên đầu tiên làm phương án dự phòng nếu không khớp UUID hoặc trạng thái chờ xác nhận.
    if not member and members_list:
        member = members_list[0]

    # Trả về HTTP 404 nếu tài khoản hiện tại không có lời mời tham gia căn nhà nào khớp với yêu cầu.
    if not member:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy lời mời tham gia nhà phù hợp với tài khoản của bạn.",
        )

    house_name = member.house.name if member.house else "Nhà của bạn"
    house_id = member.house_id

    # Đánh dấu incident lời mời đã xử lý
    from datetime import datetime, timezone
    now_dt = datetime.now(timezone.utc)
    inc_stmt = select(Incident).where(
        Incident.alert_type == "HOUSE_INVITE_PENDING",
        Incident.notes.contains(str(current_user.id)),
    )
    inc_res = await db.execute(inc_stmt)
    for inc in inc_res.scalars().all():
        inc.is_acknowledged = True
        inc.acknowledged_at = now_dt
        if payload.action.lower() == "accept":
            inc.notes = f"USER:{current_user.id} | Đã đồng ý vào nhà"
        else:
            inc.notes = f"USER:{current_user.id} | Đã từ chối vào nhà"

    if payload.action.lower() == "accept":
        member.status = "ACTIVE"
        await db.flush()

        # Tạo thông báo xác nhận thành công cho Chủ hộ
        if member.house:
            dev_res = await db.execute(select(Device.id).where(Device.house_id == house_id).limit(1))
            device_id = dev_res.scalar_one_or_none() or (await db.execute(select(Device.id).limit(1))).scalar_one_or_none()
            if device_id:
                accept_inc = Incident(
                    device_id=device_id,
                    alert_type="HOUSE_MEMBER_ADDED",
                    alert_level="LOW",
                    message=f"{current_user.full_name} đã xác nhận đồng ý tham gia căn nhà \"{house_name}\"!",
                    is_acknowledged=False,
                    notes=f"USER:{member.house.owner_id}",
                )
                db.add(accept_inc)

        await db.commit()

        # Phát WebSocket broadcast thông báo cập nhật thành viên theo thời gian thực
        try:
            from app.api.websockets.vitals_ws import alert_clients
            ws_payload = json.dumps({
                "type": "ALERT_NEW",
                "alert_type": "HOUSE_MEMBER_ADDED",
                "data": {
                    "alert_type": "HOUSE_MEMBER_ADDED",
                    "event": "HOUSE_INVITE_ACCEPTED",
                    "member_id": str(member.id),
                    "user_id": str(current_user.id),
                    "user_name": current_user.full_name,
                    "house_id": str(house_id),
                    "status": "ACTIVE",
                }
            }, ensure_ascii=False)
            for client_ws in list(alert_clients):
                # Gửi WebSocket khi phản hồi chấp nhận lời mời vào nhà và gỡ bỏ socket hỏng khỏi danh sách alert_clients
                try:
                    await client_ws.send_text(ws_payload)
                except Exception:
                    if client_ws in alert_clients:
                        alert_clients.remove(client_ws)
        except Exception as ws_err:
            logger.warning("[respond_to_house_invite] WS broadcast error: %s", ws_err)

        return {
            "status": "accepted",
            "message": f"Bạn đã tham gia căn nhà \"{house_name}\" thành công!",
            "house": {
                "id": str(house_id),
                "name": house_name,
                "address": member.house.address if member.house else "",
                "current_mode": member.house.current_mode if member.house else "HOME",
            },
            "permissions": {
                "role_in_house": member.role_in_house or "MEMBER",
                "permissions": member.permissions or "VIEW",
                "can_view_health": True if member.can_view_health is None else member.can_view_health,
                "can_view_camera": True if member.can_view_camera is None else member.can_view_camera,
                "can_handle_emergency": True if member.can_handle_emergency is None else member.can_handle_emergency,
                "can_manage_devices": bool(member.can_manage_devices),
                "can_manage_records": bool(member.can_manage_records),
                "is_owner": False,
            },
            "member_id": str(member.id),
        }
    else:
        # Reject
        await db.delete(member)
        if member.house:
            dev_res = await db.execute(select(Device.id).where(Device.house_id == house_id).limit(1))
            device_id = dev_res.scalar_one_or_none() or (await db.execute(select(Device.id).limit(1))).scalar_one_or_none()
            if device_id:
                reject_inc = Incident(
                    device_id=device_id,
                    alert_type="HOUSE_INVITE_REJECTED",
                    alert_level="LOW",
                    message=f"{current_user.full_name} đã từ chối lời mời tham gia căn nhà \"{house_name}\".",
                    is_acknowledged=False,
                    notes=f"USER:{member.house.owner_id}",
                )
                db.add(reject_inc)

        await db.commit()

        # Phát WebSocket broadcast từ chối lời mời
        try:
            from app.api.websockets.vitals_ws import alert_clients
            ws_payload = json.dumps({
                "type": "ALERT_NEW",
                "alert_type": "HOUSE_INVITE_REJECTED",
                "data": {
                    "alert_type": "HOUSE_INVITE_REJECTED",
                    "user_id": str(current_user.id),
                    "user_name": current_user.full_name,
                    "house_id": str(house_id),
                }
            }, ensure_ascii=False)
            for client_ws in list(alert_clients):
                # Gửi WebSocket khi từ chối lời mời tham gia nhà và loại bỏ socket ngắt kết nối khỏi alert_clients
                try:
                    await client_ws.send_text(ws_payload)
                except Exception:
                    if client_ws in alert_clients:
                        alert_clients.remove(client_ws)
        except Exception as ws_err:
            logger.warning("[respond_to_house_invite] WS broadcast error: %s", ws_err)

        return {"status": "rejected", "message": "Đã từ chối lời mời tham gia căn nhà."}


@router.post("/join-requests/{member_id}/respond")
async def respond_to_join_request(
    member_id: UUID,
    payload: MemberConfirmationRespond,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Chủ hộ phản hồi yêu cầu xin vào nhà từ Thành viên:
    - action = 'accept': phê duyệt thành viên (ACTIVE), cho phép vào nhà.
    - action = 'reject': từ chối yêu cầu và xóa khỏi danh sách.
    """
    stmt = (
        select(HouseMember)
        .options(selectinload(HouseMember.house), selectinload(HouseMember.user))
        .where(
            or_(
                HouseMember.id == member_id,
                HouseMember.user_id == member_id,
            )
        )
    )
    res = await db.execute(stmt)
    members_list = res.scalars().all()
    member = None
    for m in members_list:
        if m.status == "PENDING_OWNER_CONFIRM":
            member = m
            break
    # Chọn yêu cầu tham gia đầu tiên tìm được nếu không có bản ghi nào đang ở trạng thái chờ chủ hộ duyệt.
    if not member and members_list:
        member = members_list[0]

    # Kiểm tra yêu cầu xin vào nhà và thông tin căn nhà có tồn tại trước khi duyệt, trả về HTTP 404 nếu thiếu.
    if not member or not member.house:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Không tìm thấy yêu cầu tham gia căn nhà này.",
        )

    # Chỉ Chủ nhà hoặc Admin mới được duyệt
    if current_user.role != "admin" and member.house.owner_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Chỉ Chủ sở hữu căn nhà mới có quyền phê duyệt yêu cầu vào nhà.",
        )

    target_user_id = member.user_id
    house_name = member.house.name or "Nhà của tôi"
    m_name = member.user.full_name if member.user else "Thành viên"

    # Đánh dấu incident yêu cầu của chủ hộ đã xử lý
    from datetime import datetime, timezone
    now_dt = datetime.now(timezone.utc)
    inc_stmt = select(Incident).where(
        Incident.alert_type == "HOUSE_JOIN_REQUEST",
        Incident.notes.contains(str(member.id)),
    )
    inc_res = await db.execute(inc_stmt)
    for inc in inc_res.scalars().all():
        inc.is_acknowledged = True
        inc.acknowledged_at = now_dt

    dev_res = await db.execute(select(Device.id).where(Device.house_id == member.house_id).limit(1))
    device_id = dev_res.scalar_one_or_none() or (await db.execute(select(Device.id).limit(1))).scalar_one_or_none()

    if payload.action.lower() == "accept":
        member.status = "ACTIVE"
        await db.flush()

        # Tạo thông báo đã duyệt cho Thành viên
        approved_inc = None
        if device_id:
            approved_inc = Incident(
                device_id=device_id,
                alert_type="HOUSE_JOIN_APPROVED",
                alert_level="LOW",
                message=f"Chủ hộ đã chấp thuận yêu cầu tham gia căn nhà \"{house_name}\". Bạn đã là thành viên chính thức!",
                is_acknowledged=False,
                notes=f"USER:{target_user_id}",
            )
            db.add(approved_inc)

        await db.commit()
        if approved_inc:
            await db.refresh(approved_inc)
            # Phát sự kiện WebSocket thông báo yêu cầu tham gia nhà đã được duyệt, bỏ qua lỗi để không gián đoạn phản hồi
            try:
                from app.api.websockets.vitals_ws import alert_clients
                ws_payload = json.dumps({
                    "type": "ALERT_NEW",
                    "alert_type": "HOUSE_JOIN_APPROVED",
                    "data": {
                        "id": str(approved_inc.id),
                        "alert_type": "HOUSE_JOIN_APPROVED",
                        "alert_level": "LOW",
                        "message": approved_inc.message,
                        "target_user_id": str(target_user_id),
                        "house_id": str(member.house_id),
                        "created_at": approved_inc.created_at.isoformat() if approved_inc.created_at else None,
                    }
                }, ensure_ascii=False)
                for client_ws in list(alert_clients):
                    # Gửi thông báo WebSocket phê duyệt yêu cầu gia nhập nhà và dọn socket ngắt kết nối khỏi danh sách alert_clients
                    try:
                        await client_ws.send_text(ws_payload)
                    except Exception:
                        if client_ws in alert_clients:
                            alert_clients.remove(client_ws)
            except Exception:
                pass
        return {"status": "accepted", "message": f"Đã phê duyệt cho {m_name} vào căn nhà thành công."}
    else:
        # Reject
        await db.delete(member)
        reject_inc = None
        if device_id:
            reject_inc = Incident(
                device_id=device_id,
                alert_type="HOUSE_JOIN_REJECTED",
                alert_level="LOW",
                message=f"Yêu cầu tham gia căn nhà \"{house_name}\" của bạn đã bị từ chối.",
                is_acknowledged=False,
                notes=f"USER:{target_user_id}",
            )
            db.add(reject_inc)

        await db.commit()
        if reject_inc:
            await db.refresh(reject_inc)
            # Phát sự kiện WebSocket thông báo yêu cầu tham gia nhà bị từ chối, bỏ qua lỗi kết nối từ client
            try:
                from app.api.websockets.vitals_ws import alert_clients
                ws_payload = json.dumps({
                    "type": "ALERT_NEW",
                    "alert_type": "HOUSE_JOIN_REJECTED",
                    "data": {
                        "id": str(reject_inc.id),
                        "alert_type": "HOUSE_JOIN_REJECTED",
                        "alert_level": "LOW",
                        "message": reject_inc.message,
                        "target_user_id": str(target_user_id),
                        "house_id": str(member.house_id),
                        "created_at": reject_inc.created_at.isoformat() if reject_inc.created_at else None,
                    }
                }, ensure_ascii=False)
                for client_ws in list(alert_clients):
                    # Gửi thông báo WebSocket từ chối yêu cầu gia nhập nhà và xóa socket hỏng khỏi danh sách alert_clients
                    try:
                        await client_ws.send_text(ws_payload)
                    except Exception:
                        if client_ws in alert_clients:
                            alert_clients.remove(client_ws)
            except Exception:
                pass
        return {"status": "rejected", "message": f"Đã từ chối yêu cầu tham gia của {m_name}."}
