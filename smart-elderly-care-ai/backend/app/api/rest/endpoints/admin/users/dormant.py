"""
TỔNG QUAN FILE: dormant.py (backend/app/api/rest/endpoints/admin/users/dormant.py)
- Vai trò: Cung cấp các API quản trị cho Admin lọc tài khoản "ngủ đông" (lâu ngày không đăng nhập),
  thực hiện nhắc nhở/khóa/xóa hàng loạt, và xử lý "nhà hoang" (chuyển quyền Chủ hộ hoặc giải tán).
- Ai gọi: Trang Quản lý Người dùng & Tab Tài khoản ngủ đông trên Web Admin (`apps/web`).
- Luồng xử lý chính: Kiểm tra quyền Admin -> lọc tài khoản theo mốc 3 tháng / 6 tháng / 1 năm (miễn trừ Admin
  và Chủ hộ còn thành viên/thiết bị hoạt động) -> thực hiện hành động có xác nhận 2 bước và ghi Audit Log.
"""

from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, Request, UploadFile, status
from starlette.concurrency import run_in_threadpool
from sqlalchemy import select, update, delete

from sqlalchemy.ext.asyncio import AsyncSession

from sqlalchemy.orm import selectinload

from typing import Optional

import base64

import io

import logging

import time

from pathlib import Path



import math
from datetime import datetime, timezone, timedelta
from typing import Optional, Union, List, Any

from app.api.deps import get_current_admin, get_current_user
from app.core.config import settings
from app.core.audit import record_audit_log
from app.services import device_kits
from app.core.database import get_db

from app.core.security import hash_password, verify_password
from app.crud.crud_user import crud_user, normalize_phone
from app.services.notification.otp_service import (
    OTPLockoutError,
    OTPRateLimitError,
    clear_verified_status,
    get_otp_remaining_attempts,
    is_recently_verified,
    verify_otp,
)
from app.crud.crud_user_terminal import crud_user_terminal

from app.models.elderly_profile import ElderlyProfile
from app.models.house import House, HouseMember
from app.models.device import Device
from app.models.incident import Incident
from app.models.system_notification import SystemNotification
from app.models.user import User, UserStatus
from app.models.user_terminal import UserTerminal, UserLoginHistory
from app.models.device_group import DeviceGroup
from sqlalchemy import func, or_, and_

from pydantic import BaseModel
from app.schemas.user import (
    DeleteAccountRequest,
    FontSizePreferenceUpdate,
    LanguagePreferenceUpdate,
    NotificationPreferenceUpdate,
    PasswordChange,
    UserLoginHistoryOut,
    UserOut,
    UserTerminalOut,
    UserUpdate,
    UserStatusUpdate,
    UserPaginationOut,
    DormantPreviewOut,
    DormantBatchActionIn,
)


from app.api.rest.endpoints.admin.users.helpers import (
    DORMANCY_THRESHOLDS,
    DORMANT_DAYS_MAP,
    ROLE_GROUPS,
    _USERS_CACHE,
    _broadcast_user_profile_update,
    _process_and_save_avatar,
    check_user_deletion_guards,
    check_user_locking_guards,
    get_avatar_dir,
    get_user_dormancy_level,
    invalidate_users_cache,
)

logger = logging.getLogger(__name__)
router = APIRouter()

@router.get("/dormant/preview", response_model=DormantPreviewOut)
async def preview_dormant_users(
    level: str = Query("3m", description="Mức ngủ đông: 3m (> 3 tháng), 6m (> 6 tháng), 1y (> 1 năm)"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    Lọc danh sách tài khoản ngủ đông dự kiến xử lý theo mốc thời gian (chỉ đọc, chưa thay đổi DB).

    - level: Mốc không hoạt động (`3m` = >3 tháng, `6m` = >6 tháng, `1y` = >1 năm).
    - db: Phiên làm việc cơ sở dữ liệu.
    - current_user: Tài khoản Admin đang thực hiện tra cứu.
    Trả về: `DormantPreviewOut` gồm số lượng ngày ngưỡng, tổng số tài khoản đủ điều kiện và danh sách chi tiết.
    """
    now = datetime.now(timezone.utc)
    # Kỹ thuật 1: Dictionary Lookup Table O(1)
    days = DORMANT_DAYS_MAP.get(level, settings.DORMANT_REMIND_DAYS)
    threshold_dt = now - timedelta(days=days)

    # Truy vấn tất cả tài khoản không phải admin có lần đăng nhập cuối (hoặc ngày tạo) cũ hơn mốc ngưỡng
    stmt = (
        select(User)
        .options(
            selectinload(User.owned_houses).selectinload(House.devices),
            selectinload(User.owned_houses).selectinload(House.members),
            selectinload(User.house_memberships).selectinload(HouseMember.house),
        )
        .where(
            User.role != "admin",
            or_(
                and_(User.last_login_at.is_not(None), User.last_login_at <= threshold_dt),
                and_(User.last_login_at.is_(None), User.created_at <= threshold_dt),
            )
        )
    )
    res = await db.execute(stmt)
    candidates = list(res.scalars().all())

    eligible_users: list[UserOut] = []
    for u in candidates:
        # Miễn trừ chủ hộ nếu nhà vẫn còn thành viên khác hoặc thiết bị còn hoạt động trong ngưỡng khóa
        skip_owner = False
        if u.owned_houses:
            for h in u.owned_houses:
                has_active_mems = any(m.user_id != u.id and m.status == "ACTIVE" for m in h.members)
                has_active_devs = any(
                    d.is_online or (d.last_heartbeat and d.last_heartbeat >= (now - timedelta(days=settings.DORMANT_LOCK_DAYS)))
                    for d in h.devices
                )
                if has_active_mems or has_active_devs:
                    skip_owner = True
                    break
        if skip_owner:
            continue

        # Gắn mức độ ngủ đông và kiểm tra điều kiện an toàn trước khi cho phép xóa
        u_out = UserOut.model_validate(u)
        u_out.dormancy_level = get_user_dormancy_level(u, now)
        can_del, r = await check_user_deletion_guards(db, u, current_user)
        u_out.can_delete = can_del
        u_out.cannot_delete_reason = r
        eligible_users.append(u_out)

    return DormantPreviewOut(
        level=level,
        threshold_days=days,
        count=len(eligible_users),
        items=eligible_users,
    )


@router.post("/dormant/batch-action")
async def execute_dormant_batch_action(
    payload: DormantBatchActionIn,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    Thực hiện xử lý hàng loạt tài khoản ngủ đông (gửi nhắc nhở, khóa tài khoản hoặc xóa vĩnh viễn).

    - payload: Yêu cầu xử lý gồm mốc `level`, loại hành động `action` (`remind`/`lock`/`delete`),
      cờ xác nhận 2 bước `confirmed` và lý do `reason`.
    - db: Phiên làm việc cơ sở dữ liệu.
    - current_user: Tài khoản Admin đang thực hiện thao tác.
    Trả về: Kết quả thống kê số tài khoản đã được xử lý kèm thông báo trạng thái.
    """
    # Bắt buộc xác nhận hai bước trước khi xử lý hàng loạt tài khoản ngủ đông, chặn bằng lỗi 400.
    if not payload.confirmed:
        raise HTTPException(status_code=400, detail="Cần xác nhận hai bước để thực hiện hành động hàng loạt.")

    preview = await preview_dormant_users(level=payload.level, db=db, current_user=current_user)
    target_ids = [u.id for u in preview.items]

    if not target_ids:
        return {"status": "success", "message": "Không có tài khoản nào phù hợp để thực hiện.", "count": 0}

    now = datetime.now(timezone.utc)
    res = await db.execute(select(User).where(User.id.in_(target_ids)))
    target_users = list(res.scalars().all())

    affected_count = 0
    LOCKED_STATUSES = {UserStatus.LOCKED_ADMIN, UserStatus.LOCKED_AUTO}

    # Kỹ thuật 2: Structural Pattern Matching (match-case) thay thế if-elif-else
    match payload.action:
        case "remind":
            for u in target_users:
                notif = SystemNotification(
                    title="Nhắc nhở duy trì tài khoản",
                    body=f"Xin chào {u.full_name}, tài khoản của bạn đã lâu không hoạt động. Vui lòng đăng nhập lại để duy trì dịch vụ chăm sóc gia đình.",
                    type="info",
                    target_audience="caregivers",
                    status="published",
                    published_at=now,
                    created_by=current_user.id,
                )
                db.add(notif)
                affected_count += 1

            await record_audit_log(
                db=db,
                event="GỬI CẢNH BÁO NGỦ ĐÔNG HÀNG LOẠT",
                user_name=f"{current_user.full_name} ({current_user.role})",
                details=f"Admin gửi thông báo nhắc nhở tới {affected_count} tài khoản ngủ đông mức [{payload.level}]. Lý do: {payload.reason}",
                severity="medium",
                admin_id=str(current_user.id),
                action="BATCH_REMIND_DORMANT",
                reason=payload.reason,
                commit=False,
            )

        case "lock":
            # Khóa tài khoản và tăng token_version để vô hiệu hóa toàn bộ JWT đang đăng nhập
            for u in target_users:
                u.status = UserStatus.LOCKED_ADMIN
                u.is_active = False
                u.lock_reason = payload.reason
                u.locked_at = now
                u.locked_by = current_user.id
                u.lock_until = None
                u.token_version = (u.token_version or 1) + 1
                db.add(u)
                affected_count += 1

            await record_audit_log(
                db=db,
                event="KHÓA TÀI KHOẢN NGỦ ĐÔNG HÀNG LOẠT",
                user_name=f"{current_user.full_name} ({current_user.role})",
                details=f"Admin khóa {affected_count} tài khoản ngủ đông mức [{payload.level}]. Lý do: {payload.reason}",
                severity="high",
                admin_id=str(current_user.id),
                action="BATCH_LOCK_DORMANT",
                reason=payload.reason,
                commit=False,
            )

        case "delete":
            # Chỉ cho phép xóa vĩnh viễn các tài khoản đã ở trạng thái khóa trước đó và qua kiểm tra ràng buộc
            for u in target_users:
                # Kỹ thuật 4: Kiểm tra nhanh bằng set O(1)
                if u.status not in LOCKED_STATUSES:
                    continue
                can_del, _ = await check_user_deletion_guards(db, u, current_user)
                if not can_del:
                    continue
                await crud_user.delete(db, u.id)
                affected_count += 1

            await record_audit_log(
                db=db,
                event="XÓA TÀI KHOẢN NGỦ ĐÔNG HÀNG LOẠT",
                user_name=f"{current_user.full_name} ({current_user.role})",
                details=f"Admin xóa vĩnh viễn {affected_count} tài khoản ngủ đông mức [{payload.level}]. Lý do: {payload.reason}",
                severity="high",
                admin_id=str(current_user.id),
                action="BATCH_DELETE_DORMANT",
                reason=payload.reason,
                commit=False,
            )

        case _:
            raise HTTPException(status_code=400, detail=f"Hành động [{payload.action}] không được hỗ trợ.")

    await db.commit()
    invalidate_users_cache()
    return {
        "status": "success",
        "message": f"Đã thực hiện thao tác [{payload.action}] thành công cho {affected_count} tài khoản.",
        "count": affected_count,
    }


@router.post("/houses/{house_id}/dissolve-or-transfer")
async def dissolve_or_transfer_house(
    house_id: str,
    payload: dict = Body(default={}),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    Xử lý căn nhà có Chủ hộ ngừng hoạt động dài hạn (chuyển quyền Chủ hộ hoặc giải tán hoàn toàn).

    - house_id: Chuỗi UUID của căn nhà cần xử lý.
    - payload: Dict tùy chọn chứa `reason` ghi vào Audit Log.
    - db: Phiên làm việc cơ sở dữ liệu.
    - current_user: Tài khoản Admin đang thao tác.
    Trả về: Kết quả đã chuyển quyền (`transferred`) cho thành viên hoạt động gần nhất hoặc đã giải tán (`dissolved`).
    """
    from uuid import UUID
    # Bắt lỗi định dạng UUID của house_id trước khi chuyển quyền chủ hộ hoặc giải tán nhà, trả lỗi 400.
    try:
        h_uuid = UUID(house_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="House ID không hợp lệ")

    # Truy vấn tất cả tài khoản không phải admin có lần đăng nhập cuối (hoặc ngày tạo) cũ hơn mốc ngưỡng
    stmt = (
        select(House)
        .options(
            selectinload(House.owner),
            selectinload(House.members).selectinload(HouseMember.user),
            selectinload(House.devices),
            selectinload(House.elderly_profiles),
            selectinload(House.device_groups),
        )
        .where(House.id == h_uuid)
    )
    res = await db.execute(stmt)
    house = res.scalar_one_or_none()
    # Kiểm tra căn nhà tồn tại trước khi chuyển quyền hoặc giải tán, trả về HTTP 404 nếu không thấy.
    if not house:
        raise HTTPException(status_code=404, detail="Không tìm thấy căn nhà")

    reason = payload.get("reason") or "Xử lý nhà không hoạt động dài hạn theo chính sách"
    now = datetime.now(timezone.utc)

    # Tìm các thành viên còn hoạt động (khác chủ hộ hiện tại) để ưu tiên chuyển quyền thay vì giải tán
    active_members = [
        m for m in house.members
        if m.user_id != house.owner_id and m.status == "ACTIVE" and m.user and m.user.is_active
    ]

    if active_members:
        # Chọn thành viên đăng nhập gần nhất làm Chủ hộ mới và nâng quyền trong nhà + hệ thống
        active_members.sort(key=lambda m: m.user.last_login_at or m.user.created_at, reverse=True)
        new_owner_member = active_members[0]
        new_owner = new_owner_member.user
        old_owner = house.owner

        house.owner_id = new_owner.id
        new_owner_member.role_in_house = "OWNER"
        new_owner_member.permissions = "ADMIN"
        if new_owner.role in ("member", "caregiver", "user"):
            new_owner.role = "owner"

        notif = SystemNotification(
            title=f"Chỉ định Chủ hộ mới: {house.name}",
            body=f"Bạn đã được chỉ định làm Chủ hộ của căn nhà [{house.name}] do Chủ hộ trước đó đã ngừng hoạt động.",
            type="info",
            target_audience="all",
            status="published",
            published_at=now,
            created_by=current_user.id,
        )
        db.add(notif)

        await record_audit_log(
            db=db,
            event="CHUYỂN QUYỀN CHỦ HỘ",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Chuyển quyền Chủ hộ căn nhà [{house.name}] từ [{old_owner.full_name if old_owner else 'N/A'}] sang [{new_owner.full_name}]. Lý do: {reason}",
            severity="medium",
            admin_id=str(current_user.id),
            action="TRANSFER_HOUSE_OWNER",
            target_type="house",
            target_id=str(house.id),
            reason=reason,
            old_value=str(old_owner.id) if old_owner else None,
            new_value=str(new_owner.id),
            commit=False,
        )
        await db.commit()
        return {
            "status": "transferred",
            "action": "transfer_owner",
            "message": f"Đã chuyển quyền Chủ hộ căn nhà [{house.name}] cho thành viên [{new_owner.full_name}] thành công.",
            "house_id": str(house.id),
            "new_owner_id": str(new_owner.id),
            "new_owner_name": new_owner.full_name,
        }
    else:
        # Không còn thành viên hoạt động: giải tán nhà theo 4 bước (gửi thông báo, gỡ thiết bị, xóa liên kết/nhà, xóa chủ hộ cũ)
        old_owner = house.owner
        for m in house.members:
            if m.user:
                notif = SystemNotification(
                    title=f"Thông báo giải tán căn nhà: {house.name}",
                    body=f"Căn nhà [{house.name}] đã bị giải tán do Chủ hộ và thiết bị ngừng hoạt động dài hạn. Mọi liên kết chăm sóc đã kết thúc.",
                    type="info",
                    target_audience="all",
                    status="published",
                    published_at=now,
                    created_by=current_user.id,
                )
                db.add(notif)

        # Cất riêng dữ liệu và giải phóng mã vạch, rồi nạp lại nhà để không còn tham chiếu thiết bị đã xóa.
        await device_kits.archive_house(db, house, "HOUSE_DISSOLVED")
        await db.refresh(house, ["devices"])

        for m in list(house.members):
            await db.delete(m)
        for eld in list(house.elderly_profiles):
            await db.delete(eld)
        for grp in list(house.device_groups):
            await db.delete(grp)

        house_name = house.name
        await db.delete(house)

        if old_owner and old_owner.role != "admin":
            can_del_owner, _ = await check_user_deletion_guards(db, old_owner, current_user)
            if can_del_owner:
                await crud_user.delete(db, old_owner.id)

        await record_audit_log(
            db=db,
            event="GIẢI TÁN CĂN NHÀ HOANG",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Đã giải tán căn nhà [{house_name}] và thu hồi tài nguyên do bỏ hoang dài hạn. Lý do: {reason}",
            severity="high",
            admin_id=str(current_user.id),
            action="DISSOLVE_DORMANT_HOUSE",
            target_type="house",
            target_id=str(h_uuid),
            reason=reason,
            commit=False,
        )
        await db.commit()
        return {
            "status": "dissolved",
            "action": "dissolve_house",
            "message": f"Đã giải tán căn nhà [{house_name}] và gỡ toàn bộ thiết bị thành công.",
            "house_id": str(h_uuid),
        }

