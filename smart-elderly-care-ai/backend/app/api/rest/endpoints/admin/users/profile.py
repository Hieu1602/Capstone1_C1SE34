"""
TỔNG QUAN FILE: profile.py (backend/app/api/rest/endpoints/admin/users/profile.py)
- Vai trò: Endpoints tự phục vụ (`/me`) cho người dùng đang đăng nhập: xem hồ sơ kèm quyền trong căn nhà,
  cập nhật thông tin cá nhân/ảnh đại diện Base64, đổi mật khẩu, cài đặt ngôn ngữ/cỡ chữ, xem thiết bị & lịch sử đăng nhập.
- Ai gọi: Ứng dụng di động (`apps/mobile`), Web Bác sĩ (`apps/doctor-web`) và Web Admin (`apps/web`).
- Luồng chính: Đọc `current_user` từ JWT -> đồng bộ ảnh avatar cục bộ sang Base64 nếu cần -> tra cứu quyền từ `crud_house` -> trả về `UserOut`.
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

@router.get("/me", response_model=UserOut)
async def get_current_user_profile(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Lấy hồ sơ chi tiết của người dùng hiện tại kèm thông tin căn nhà mặc định và các cờ quyền hạn (`can_view_health`, `can_view_camera`,...).

    - current_user: Người dùng đã xác thực qua JWT.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: `UserOut` (tự động chuyển đổi avatar file cũ `/static/avatars/` sang Base64 lưu DB nếu tồn tại).
    """
    # Nếu avatar_url trỏ tới đường dẫn file cục bộ /static/avatars/... và file tồn tại,
    # tự động đồng bộ chuyển đổi sang Base64 data URI vào database
    if current_user.avatar_url and current_user.avatar_url.startswith("/static/avatars/"):
        # Đọc ảnh avatar cục bộ, chuyển sang RGB rồi đồng bộ Base64 vào DB và bỏ qua nếu lỗi xử lý ảnh
        try:
            avatar_dir = get_avatar_dir()
            filename = current_user.avatar_url.split("/static/avatars/")[-1]
            local_file = avatar_dir / filename
            if local_file.exists():
                from PIL import Image
                img = Image.open(local_file)
                if img.mode in ("RGBA", "P"):
                    img = img.convert("RGB")
                w, h = img.size
                min_dim = min(w, h)
                img = img.crop(((w - min_dim) // 2, (h - min_dim) // 2, (w + min_dim) // 2, (h + min_dim) // 2))
                img.thumbnail((384, 384))
                buf = io.BytesIO()
                img.save(buf, format="JPEG", quality=85)
                b64_str = base64.b64encode(buf.getvalue()).decode("utf-8")
                current_user.avatar_url = f"data:image/jpeg;base64,{b64_str}"
                await db.commit()
                await db.refresh(current_user)
        except Exception as e:
            logger.warning("[get_current_user_profile] Auto-sync avatar error: %s", e)

    # Tối ưu siêu tốc: Xác định ngay lập tức vai trò (Chủ nhà, Thành viên, Tài khoản mới)
    # và các quyền hạn xem camera/sức khỏe để Frontend phản hồi tức thì
    from app.crud.crud_house import crud_house
    user_out = UserOut.model_validate(current_user)
    # Bắt lỗi tra cứu nhà và phân quyền hộ gia đình để vẫn trả về thông tin hồ sơ người dùng.
    try:
        house = await crud_house.get_or_create_default_house(db, owner_id=current_user.id)
        if house:
            perms = await crud_house.get_user_permissions(db, house=house, user=current_user)
            user_out.has_house = True
            user_out.household_id = house.id
            user_out.assigned_house = house.name
            user_out.is_owner = perms.get("is_owner", False)
            user_out.role_in_house = perms.get("role_in_house", "MEMBER")
            user_out.can_view_health = perms.get("can_view_health", True)
            user_out.can_view_camera = perms.get("can_view_camera", True)
            user_out.can_handle_emergency = perms.get("can_handle_emergency", True)
            user_out.can_manage_devices = perms.get("can_manage_devices", False)
            user_out.can_manage_records = perms.get("can_manage_records", False)
            user_out.role_title = "Chủ hộ" if user_out.is_owner else ("Bác sĩ" if current_user.role == "doctor" else "Thành viên")
        else:
            user_out.has_house = False
            user_out.household_id = None
            user_out.assigned_house = None
            user_out.is_owner = False
            user_out.role_in_house = "NONE"
            user_out.can_view_health = False
            user_out.can_view_camera = False
            user_out.can_handle_emergency = False
            user_out.can_manage_devices = False
            user_out.can_manage_records = False
            user_out.role_title = "Tài khoản mới"
    except Exception as err:
        logger.warning("[get_current_user_profile] Tra cứu quyền hạn nhà: %s", err)

    return user_out


@router.patch("/me", response_model=UserOut)
@router.put("/me", response_model=UserOut)
async def update_profile(
    update_in: UserUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Cập nhật thông tin cá nhân của người dùng hiện tại (họ tên, số điện thoại mới cần xác thực OTP, FCM token, ngôn ngữ, avatar).

    - update_in: Dữ liệu các trường cần thay đổi (chỉ cập nhật trường có truyền lên).
    - current_user: Người dùng hiện tại.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Hồ sơ `UserOut` sau khi lưu thay đổi.
    """
    update_data = update_in.model_dump(exclude_unset=True)

    # Cập nhật số điện thoại
    if "phone" in update_data and update_data["phone"]:
        new_phone = normalize_phone(update_data["phone"])
        # Chỉ kiểm tra trùng số điện thoại và bắt xác thực OTP khi người dùng thay đổi sang số mới
        if new_phone != current_user.phone:
            existing = await crud_user.get_by_phone(db, phone=new_phone)
            # Trả về HTTP 409 Conflict khi số điện thoại mới đã được một tài khoản khác trong hệ thống sử dụng
            if existing and existing.id != current_user.id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Số điện thoại này đã được sử dụng bởi một tài khoản khác.",
                )

            # Bắt buộc xác thực OTP với số điện thoại mới
            otp_code = update_data.pop("otp_code", None)
            # Bắt buộc kiểm tra mã OTP cho số điện thoại mới nếu số này chưa được xác thực gần đây
            if not is_recently_verified(new_phone):
                # Kiểm tra đã truyền otp_code khi đổi số điện thoại và báo HTTP 400 nếu người dùng chưa nhập mã
                if otp_code:
                    # Xác thực OTP ngoài luồng chính và bắt lỗi khóa hoặc giới hạn tần suất để trả HTTP 429 Too Many Requests
                    try:
                        valid = await run_in_threadpool(verify_otp, new_phone, str(otp_code).strip(), False)
                    except (OTPLockoutError, OTPRateLimitError, RuntimeError) as exc:
                        raise HTTPException(
                            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail=str(exc),
                        ) from exc
                    except Exception as exc:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=f"Lỗi xác thực mã OTP: {str(exc)}",
                        ) from exc
                    # Trả về HTTP 400 kèm số lần thử còn lại khi mã OTP xác thực đổi số điện thoại sai hoặc hết hạn
                    if not valid:
                        remaining = get_otp_remaining_attempts(new_phone)
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=(
                                f"Mã xác thực OTP không chính xác hoặc đã hết hạn. "
                                f"Bạn còn {remaining} lần thử trước khi bị tạm khóa 10 phút."
                            ),
                        )
                else:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Vui lòng nhập mã OTP để xác nhận thay đổi số điện thoại.",
                    )
            clear_verified_status(new_phone)
            update_data["phone"] = new_phone
    else:
        update_data.pop("otp_code", None)

    # Nếu avatar_url gửi lên dưới dạng Base64 data URI, tối ưu và lưu trực tiếp vào database
    if update_data.get("avatar_url") and update_data["avatar_url"].startswith("data:image"):
        # Giải mã avatar Base64 và chuẩn hóa sang JPEG, bắt lỗi ảnh hỏng để tránh crash luồng cập nhật hồ sơ
        try:
            raw_val = update_data["avatar_url"]
            _, b64_str = raw_val.split(",", 1)
            raw_bytes = base64.b64decode(b64_str)
            from PIL import Image
            Image.MAX_IMAGE_PIXELS = None
            img = Image.open(io.BytesIO(raw_bytes))
            if img.mode in ("RGBA", "P"):
                img = img.convert("RGB")
            w, h = img.size
            min_dim = min(w, h)
            img = img.crop(((w - min_dim) // 2, (h - min_dim) // 2, (w + min_dim) // 2, (h + min_dim) // 2))
            img.thumbnail((256, 256))
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=80)
            opt_bytes = buf.getvalue()
            opt_b64 = base64.b64encode(opt_bytes).decode("utf-8")
            update_data["avatar_url"] = f"data:image/jpeg;base64,{opt_b64}"

            # Lưu dự phòng vào static/avatars/
            try:
                avatar_dir = get_avatar_dir()
                fname = f"user_{current_user.id}_{int(time.time())}.jpg"
                with open(avatar_dir / fname, "wb") as f:
                    f.write(opt_bytes)
            except Exception:
                pass
        except Exception as e:
            logger.warning("[update_profile] Could not optimize avatar: %s", e)
            # Loại bỏ avatar_url dài quá 100KB khi nén ảnh thất bại nhằm tránh ghi chuỗi quá lớn vào DB
            if len(update_data.get("avatar_url", "")) > 100000:
                update_data.pop("avatar_url", None)

    updated_user = await crud_user.update(db, db_obj=current_user, obj_in=update_data)
    await db.commit()
    await db.refresh(updated_user)
    await _broadcast_user_profile_update(updated_user)

    await record_audit_log(
        db=db,
        event="CẬP NHẬT HỒ SƠ",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details="Người dùng đã cập nhật thông tin hồ sơ cá nhân",
        severity="low",
    )

    return updated_user


@router.post("/me/avatar", response_model=UserOut)
@router.put("/me/avatar", response_model=UserOut)
@router.patch("/me/avatar", response_model=UserOut)
async def upload_my_avatar(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Tải lên và cập nhật ảnh đại diện (Avatar) cho tài khoản người dùng hiện tại.
    Hỗ trợ cả multipart/form-data (tệp ảnh) và JSON (Base64 data URI / URL ảnh).
    """
    content_type = request.headers.get("content-type", "").lower()
    img_bytes: Optional[bytes] = None

    # 1. Kiểm tra multipart/form-data
    if "multipart/form-data" in content_type:
        # Đọc bytes ảnh đại diện từ multipart form-data và bỏ qua lỗi parse để tiếp tục thử đọc dạng JSON
        try:
            form = await request.form()
            uploaded_file = form.get("file") or form.get("avatar") or form.get("image")

            if isinstance(uploaded_file, UploadFile):
                img_bytes = await uploaded_file.read()
            elif isinstance(uploaded_file, bytes):
                img_bytes = uploaded_file
        except Exception:
            pass

    # 2. Kiểm tra JSON body (Base64 data URI hoặc URL)
    if not img_bytes:
        # Đọc JSON body lấy chuỗi hoặc URL ảnh đại diện và bỏ qua lỗi parse để kiểm tra thiếu dữ liệu
        try:
            body = await request.json()

            if isinstance(body, dict):
                raw_b64 = (
                    body.get("avatar_base64")
                    or body.get("avatar_url")
                    or body.get("image")
                    or body.get("avatar")
                    or body.get("data")
                )

                if raw_b64 and isinstance(raw_b64, str):
                    raw_b64 = raw_b64.strip()

                    if raw_b64.startswith("data:image"):
                        if "," in raw_b64:
                            _, data_str = raw_b64.split(",", 1)
                            raw_b64 = data_str

                        img_bytes = base64.b64decode(raw_b64)
                    elif raw_b64.startswith("http://") or raw_b64.startswith("https://") or raw_b64.startswith("/static/"):
                        current_user.avatar_url = raw_b64
                        await db.commit()
                        await db.refresh(current_user)
                        await _broadcast_user_profile_update(current_user)

                        return current_user
                    else:
                        # Giải mã chuỗi Base64 thuần làm ảnh đại diện và bỏ qua lỗi định dạng để trả HTTP 400 phía sau
                        try:
                            img_bytes = base64.b64decode(raw_b64)
                        except Exception:
                            pass
        except Exception:
            pass

    # Chặn yêu cầu tải avatar khi không đọc được dữ liệu ảnh hợp lệ bằng lỗi HTTP 400.
    if not img_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vui lòng cung cấp tệp ảnh hoặc chuỗi ảnh đại diện hợp lệ.",
        )

    return await _process_and_save_avatar(img_bytes, current_user, db)


@router.post("/me/avatar/upload", response_model=UserOut)
async def upload_my_avatar_file(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Endpoint chuyên biệt nhận tệp ảnh đại diện qua Multipart form-data."""
    img_bytes = await file.read()

    return await _process_and_save_avatar(img_bytes, current_user, db)


@router.delete("/me/avatar", response_model=UserOut)
async def delete_my_avatar(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Xóa ảnh đại diện hiện tại và khôi phục về mặc định."""
    avatar_dir = get_avatar_dir()

    if current_user.avatar_url and "/static/avatars/" in current_user.avatar_url:
        old_filename = current_user.avatar_url.split("/static/avatars/")[-1]
        old_path = avatar_dir / old_filename

        if old_path.exists():
            # Xóa tệp avatar cũ trên đĩa khi gỡ ảnh đại diện và bỏ qua ngoại lệ tránh chặn việc reset avatar
            try:
                old_path.unlink()
            except Exception:
                pass

    current_user.avatar_url = None
    await db.commit()
    await db.refresh(current_user)
    await _broadcast_user_profile_update(current_user)

    return current_user


@router.delete("/me")
async def delete_my_account(
    payload: Optional[DeleteAccountRequest] = Body(default=None),
    password: Optional[str] = Query(default=None),
    reason: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Người dùng tự xóa vĩnh viễn tài khoản của chính mình.
    Yêu cầu mật khẩu xác thực.
    Kiểm tra các ràng buộc an toàn:
    - Admin cuối cùng không được tự xóa
    - Chủ hộ còn thành viên khác thì không được tự xóa (cần chuyển quyền hoặc giải tán trước)
    - Dọn dẹp tài nguyên nhà (nếu không còn ai), thiết bị, nhật ký và tài khoản
    """
    provided_password = (payload.password if payload and payload.password else password)
    provided_reason = (payload.reason if payload and payload.reason else reason) or "Người dùng chủ động yêu cầu xóa tài khoản vĩnh viễn"

    # 1. Xác thực mật khẩu
    if not provided_password:
        raise HTTPException(
            status_code=400,
            detail="Vui lòng cung cấp mật khẩu hiện tại để xác nhận xóa tài khoản."
        )
    # Xác thực mật khẩu hiện tại trước khi cho phép tự xóa vĩnh viễn tài khoản, trả lỗi 400 nếu sai.
    if not verify_password(provided_password, current_user.hashed_password):
        raise HTTPException(
            status_code=400,
            detail="Mật khẩu xác nhận không chính xác. Vui lòng kiểm tra lại."
        )

    # 2. Kiểm tra ràng buộc an toàn
    # 2.1 Admin duy nhất
    if current_user.role == "admin":
        admin_count_res = await db.execute(
            select(func.count(User.id)).where(User.role == "admin", User.is_active == True)
        )
        admin_count = admin_count_res.scalar() or 0
        # Chặn tự xóa tài khoản với HTTP 400 nếu người dùng hiện tại là quản trị viên hoạt động duy nhất
        if admin_count <= 1:
            raise HTTPException(
                status_code=400,
                detail="Không thể xóa tài khoản Quản trị viên duy nhất của hệ thống."
            )

    # 2.2 Kiểm tra căn nhà sở hữu
    houses_res = await db.execute(select(House).where(House.owner_id == current_user.id))
    owned_houses = list(houses_res.scalars().all())
    for house in owned_houses:
        mem_res = await db.execute(
            select(func.count(HouseMember.id)).where(
                HouseMember.house_id == house.id,
                HouseMember.user_id != current_user.id,
                HouseMember.status == "ACTIVE"
            )
        )
        active_mems = mem_res.scalar() or 0
        # Chặn xóa tài khoản chủ hộ bằng HTTP 400 khi căn nhà vẫn còn thành viên khác đang hoạt động
        if active_mems > 0:
            raise HTTPException(
                status_code=400,
                detail=f"Căn nhà '{house.name}' vẫn còn {active_mems} thành viên gia đình khác đang hoạt động. Vui lòng chuyển quyền Chủ hộ hoặc mời thành viên rời nhà trước khi xóa tài khoản."
            )

    # 2.3 Cảnh báo khẩn cấp chưa xử lý
    inc_res = await db.execute(
        select(Incident.id)
        .join(Device, Incident.device_id == Device.id)
        .where(
            Device.owner_id == current_user.id,
            Incident.is_acknowledged == False,
            Incident.alert_level != "SUPPRESSED",
        )
        .limit(1)
    )
    # Chặn người dùng tự xóa tài khoản bằng lỗi 400 khi vẫn còn cảnh báo khẩn cấp chưa xử lý.
    if inc_res.scalar_one_or_none():
        raise HTTPException(
            status_code=400,
            detail="Tài khoản đang có cảnh báo khẩn cấp chưa được xử lý. Vui lòng kiểm tra và xử lý cảnh báo trước khi xóa."
        )

    # 3. Tiến hành dọn dẹp dữ liệu
    target_name = current_user.full_name
    target_phone = current_user.phone or ""
    uid = current_user.id

    # 3.0 Cất riêng dữ liệu và giải phóng mã vạch của bộ thiết bị cho chủ mới
    await device_kits.archive_user(db, uid)

    # 3.1 Dọn dẹp nhà do user sở hữu (khi không còn thành viên nào khác)
    for house in owned_houses:
        devs_res = await db.execute(select(Device).where(Device.house_id == house.id))
        for dev in devs_res.scalars().all():
            dev.house_id = None
            dev.group_id = None
            dev.is_online = False
            db.add(dev)
        await db.execute(delete(HouseMember).where(HouseMember.house_id == house.id))
        await db.execute(delete(ElderlyProfile).where(ElderlyProfile.house_id == house.id))
        await db.execute(delete(DeviceGroup).where(DeviceGroup.house_id == house.id))
        await db.delete(house)

    # 3.2 Dọn dẹp thiết bị cá nhân thuộc sở hữu của user
    await db.execute(delete(Device).where(Device.owner_id == uid))

    # 3.3 Gỡ acknowledged_by trên Incident
    await db.execute(
        update(Incident).where(Incident.acknowledged_by == uid).values(acknowledged_by=None)
    )

    # 3.4 Xóa UserTerminal, UserLoginHistory, HouseMember
    await db.execute(delete(UserTerminal).where(UserTerminal.user_id == uid))
    await db.execute(delete(UserLoginHistory).where(UserLoginHistory.user_id == uid))
    await db.execute(delete(HouseMember).where(HouseMember.user_id == uid))

    # 3.5 Xóa avatar trên đĩa nếu có
    if current_user.avatar_url and "/static/avatars/" in current_user.avatar_url:
        old_filename = current_user.avatar_url.split("/static/avatars/")[-1]
        old_path = get_avatar_dir() / old_filename
        if old_path.exists():
            # Xóa tệp avatar cũ trên đĩa khi tự xóa tài khoản và bỏ qua lỗi file hệ thống để tiếp tục xóa
            try:
                old_path.unlink()
            except Exception:
                pass

    # 3.6 Ghi log kiểm toán
    await record_audit_log(
        db=db,
        event="XÓA TÀI KHOẢN VĨNH VIỄN",
        user_name=f"{target_name} ({current_user.role})",
        details=f"Người dùng tự xóa vĩnh viễn tài khoản [{target_name}] ({target_phone}). Lý do: {provided_reason}",
        severity="high",
        admin_id=str(uid),
        action="SELF_DELETE_USER",
        target_type="user",
        target_id=str(uid),
        reason=provided_reason,
        commit=False,
    )

    # 3.7 Xóa người dùng và commit transaction
    await crud_user.delete(db, uid)
    await db.commit()
    invalidate_users_cache()

    return {
        "success": True,
        "message": "Tài khoản của bạn đã được xóa vĩnh viễn thành công.",
        "user_id": str(uid),
    }


@router.patch("/me/language", response_model=UserOut)
@router.put("/me/language", response_model=UserOut)
async def update_language(
    payload: LanguagePreferenceUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật ngôn ngữ giao diện của người dùng (vi hoặc en)."""

    return await crud_user.update(
        db,
        db_obj=current_user,
        obj_in={"preferred_language": payload.preferred_language},
    )


@router.patch("/me/font-preferences", response_model=UserOut)
@router.put("/me/font-preferences", response_model=UserOut)
async def update_font_preferences(
    payload: FontSizePreferenceUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lưu tùy chọn cỡ chữ để app khôi phục sau khi đăng nhập lại.
    FontSizePreferenceUpdate kiểm tra chế độ và mức cỡ chữ trước khi cập nhật
    hồ sơ người dùng; PATCH và PUT cùng được hỗ trợ để tương thích với client.
    """

    return await crud_user.update(
        db,
        db_obj=current_user,
        obj_in=payload.model_dump(),
    )


@router.patch("/me/language", response_model=UserOut)
@router.put("/me/language", response_model=UserOut)
async def update_my_language(
    payload: dict = Body(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Cap nhat ngon ngu uu tien cua nguoi dung."""
    lang = payload.get("preferred_language") or payload.get("language") or "vi"
    if lang not in ["vi", "en"]:
        lang = "vi"
    return await crud_user.update(
        db,
        db_obj=current_user,
        obj_in={"preferred_language": lang, "language": lang},
    )


@router.get("/me/notification-preferences")
async def get_my_notification_preferences(
    current_user: User = Depends(get_current_user),
):
    """Lấy tùy chọn nhận thông báo cảnh báo của người dùng hiện tại."""

    return {
        "notifications_enabled": getattr(current_user, "notifications_enabled", True),
        "alert_sound_enabled": getattr(current_user, "alert_sound_enabled", True),
        "critical_alert_enabled": getattr(current_user, "critical_alert_enabled", True),
    }


@router.patch("/me/notification-preferences", response_model=UserOut)
@router.put("/me/notification-preferences", response_model=UserOut)
async def update_notification_preferences(
    payload: NotificationPreferenceUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật cài đặt nhận thông báo cảnh báo (thông báo đẩy, âm thanh, cảnh báo khẩn cấp)."""
    update_data = payload.model_dump(exclude_unset=True)

    return await crud_user.update(
        db,
        db_obj=current_user,
        obj_in=update_data,
    )


# Schema Pydantic chứa trạng thái bật hoặc tắt xác thực hai yếu tố.
class TwoFactorPreferenceUpdate(BaseModel):
    enabled: bool


@router.patch("/me/two-factor", response_model=UserOut)
@router.put("/me/two-factor", response_model=UserOut)
async def update_two_factor_preference(
    payload: TwoFactorPreferenceUpdate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật trạng thái Xác minh 2 bước (2FA qua SMS OTP) khi đăng nhập."""
    current_user.two_factor_enabled = payload.enabled
    db.add(current_user)
    await db.commit()
    await db.refresh(current_user)
    return current_user


# Endpoint đổi mật khẩu cho người dùng hiện tại sau khi kiểm tra mật khẩu cũ.
@router.patch("/me/password")
async def change_current_user_password(
    update_in: PasswordChange,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    # Xác minh mật khẩu cũ trước khi đổi mật khẩu mới, trả về HTTP 400 nếu mật khẩu hiện tại sai.
    if not verify_password(update_in.current_password, current_user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Mật khẩu hiện tại không chính xác.",
        )

    # Chặn đổi mật khẩu trùng với mật khẩu hiện tại bằng lỗi HTTP 400 để đảm bảo an toàn tài khoản.
    if verify_password(update_in.new_password, current_user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Mật khẩu mới phải khác mật khẩu hiện tại.",
        )

    hashed_password = hash_password(update_in.new_password)
    await crud_user.update(db, db_obj=current_user, obj_in={"hashed_password": hashed_password})

    await record_audit_log(
        db=db,
        event="ĐỔI MẬT KHẨU",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details="Người dùng đổi mật khẩu tài khoản thành công",
        severity="medium",
    )

    return {"message": "Mật khẩu đã được cập nhật."}


@router.patch("/me/fcm-token", response_model=UserOut)
async def update_fcm_token(
    fcm_token: str = Body(..., embed=True),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Cập nhật FCM Push token khi app mobile / web khởi động."""

    return await crud_user.update(db, db_obj=current_user, obj_in={"fcm_token": fcm_token})


@router.post("/me/test-push")
async def test_push_notification(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Bắn thông báo đẩy thử nghiệm (FCM / Web Push) tới thiết bị của người dùng hiện tại."""
    # Chặn gửi thông báo đẩy thử nghiệm bằng lỗi 400 nếu tài khoản chưa liên kết FCM Push Token.
    if not current_user.fcm_token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tài khoản chưa được liên kết FCM Push Token. Vui lòng mở ứng dụng di động hoặc bật thông báo trên web trước.",
        )

    from app.services.notification.fcm_service import FCMService
    fcm = FCMService()
    fcm.initialize()
    res = fcm.send_alert(
        fcm_tokens=[current_user.fcm_token],
        title="🔔 Thông báo thử nghiệm SmartCare AI",
        body="Hệ thống thông báo đẩy FCM / Web Push đã được cấu hình thành công trên thiết bị của bạn!",
        data={
            "type": "TEST_PUSH",
            "time": datetime.now(timezone.utc).isoformat(),
            "target_url": "/notifications",
        },
        priority="high",
    )
    return {
        "message": "Đã gửi thông báo đẩy thử nghiệm.",
        "success_count": res.get("success_count", 0),
        "failure_count": res.get("failure_count", 0),
        "token_prefix": current_user.fcm_token[:15] + "...",
    }

# ==============================================================================
# QUẢN LÝ ĐẦU CUỐI (CLIENT TERMINALS / DEVICES) & LỊCH SỬ ĐĂNG NHẬP (LOGIN HISTORY)
# ==============================================================================


@router.get("/me/terminals", response_model=list[UserTerminalOut])
@router.get("/me/devices", response_model=list[UserTerminalOut])
async def get_my_terminals(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy danh sách thiết bị đầu cuối (Client Terminals) đang đăng nhập của tài khoản."""
    client_ip = request.client.host if request.client else "127.0.0.1"
    user_agent = request.headers.get("user-agent", "")
    client_location = request.headers.get("x-client-location")
    if client_location:
        # Giải mã URL header x-client-location của thiết bị và bỏ qua lỗi encoding để tránh gián đoạn danh sách terminal
        try:
            from urllib.parse import unquote
            client_location = unquote(client_location).strip()
        except Exception:
            pass
    raw_dev_name = request.headers.get("x-device-name")
    decoded_dev_name = None
    if raw_dev_name:
        # Giải mã URL tên thiết bị từ header x-device-name và fallback dùng chuỗi thô cắt khoảng trắng nếu giải mã lỗi
        try:
            from urllib.parse import unquote
            decoded_dev_name = unquote(raw_dev_name).strip()
        except Exception:
            decoded_dev_name = raw_dev_name.strip()
    terminals = await crud_user_terminal.get_terminals_for_user(
        db,
        user=current_user,
        current_ip=client_ip,
        current_user_agent=user_agent,
        custom_location=client_location,
        custom_device_name=decoded_dev_name or request.headers.get("x-client-platform"),
    )

    return terminals


@router.delete("/me/terminals/{terminal_id}")
@router.delete("/me/devices/{terminal_id}")
async def revoke_my_terminal(
    terminal_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Thu hồi quyền và xóa thiết bị đầu cuối khỏi tài khoản."""
    from uuid import UUID

    # Ép kiểu terminal_id sang UUID khi thu hồi thiết bị và trả về HTTP 400 nếu định dạng không hợp lệ
    try:
        t_uuid = UUID(terminal_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="ID thiết bị không hợp lệ")

    deleted = await crud_user_terminal.delete_terminal(db, user_id=current_user.id, terminal_id=t_uuid)

    # Trả về HTTP 404 khi thiết bị cần thu hồi không tồn tại hoặc không thuộc tài khoản đang đăng nhập
    if not deleted:
        raise HTTPException(status_code=404, detail="Không tìm thấy thiết bị hoặc không thuộc tài khoản của bạn")

    await db.commit()

    return {"message": "Đã thu hồi và xóa thiết bị thành công", "terminal_id": terminal_id}


@router.get("/me/login-history", response_model=list[UserLoginHistoryOut])
@router.get("/me/logins", response_model=list[UserLoginHistoryOut])
async def get_my_login_history(
    limit: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Lấy danh sách lịch sử các phiên đăng nhập của người dùng."""
    histories = await crud_user_terminal.get_login_history_for_user(
        db, user=current_user, limit=limit
    )

    return histories

