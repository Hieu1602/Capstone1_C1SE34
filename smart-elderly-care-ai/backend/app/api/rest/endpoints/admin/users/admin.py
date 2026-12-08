"""
TỔNG QUAN FILE: admin.py (backend/app/api/rest/endpoints/admin/users/admin.py)
- Vai trò: Endpoints quản trị tài khoản người dùng dành cho Admin: liệt kê/lọc người dùng có phân trang + cache,
  tạo mới tài khoản, khóa/mở khóa, xóa tài khoản an toàn và thu hồi phiên đăng nhập.
- Ai gọi: Trang Quản lý Người dùng trên cổng Web Admin (`apps/web`).
- Tối ưu hóa nổi bật: Sử dụng truy vấn phẳng (Flat Querying) + Hash Table trên RAM và bộ nhớ đệm `_USERS_CACHE` (TTL 30s)
  để tránh N+1 query khi đính kèm thông tin nhà, mức độ ngủ đông và điều kiện cho phép xóa.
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

@router.get("", response_model=Union[UserPaginationOut, list[UserOut]])
@router.get("/", response_model=Union[UserPaginationOut, list[UserOut]])
async def list_users(
    page: Optional[int] = Query(default=None, ge=1, description="Số trang hiển thị"),
    page_size: Optional[int] = Query(default=10, ge=1, le=100, description="Số dòng mỗi trang"),
    search: Optional[str] = Query(default=None, description="Tìm theo số điện thoại, họ tên"),
    role: Optional[str] = Query(default=None, description="Bộ lọc vai trò"),
    status: Optional[str] = Query(default=None, description="Bộ lọc trạng thái (active, locked_auto, locked_admin)"),
    dormancy: Optional[str] = Query(default=None, description="Bộ lọc ngủ đông (active, remind_3m, lock_6m, eligible_delete_1y)"),
    include_elderly: bool = Query(default=True, description="Hiển thị cả người cao tuổi trong danh sách"),
    refresh: bool = Query(default=False, description="Bỏ qua cache và tải dữ liệu mới nhất từ DB"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    Tra cứu danh sách toàn bộ người dùng cho Admin với bộ lọc tìm kiếm, vai trò, trạng thái, mức ngủ đông và phân trang.

    - page, page_size: Nếu truyền `page` sẽ trả cấu trúc phân trang `UserPaginationOut`; nếu bỏ trống trả danh sách đầy đủ.
    - search, role, status, dormancy, include_elderly: Các tiêu chí lọc danh sách.
    - refresh: Đặt `True` để bỏ qua cache 30s và đọc mới từ PostgreSQL.
    Trả về: `UserPaginationOut` hoặc `list[UserOut]` kèm cờ `can_delete` & thông tin căn nhà gắn kết.
    """
    now = datetime.now(timezone.utc)
    now_ts = time.time()

    # 1. Trả về ngay lập tức từ Cache nếu còn hiệu lực và không yêu cầu refresh
    cached_data = _USERS_CACHE.get("data")
    cached_ts = _USERS_CACHE.get("timestamp", 0.0)
    cached_ttl = _USERS_CACHE.get("ttl", 30.0)

    if not refresh and cached_data is not None and (now_ts - cached_ts) < cached_ttl:
        user_outs = cached_data
    else:
        # 2. Flat Querying: Truy vấn phẳng độc lập, triệt tiêu hoàn toàn độ trễ của selectinload lồng nhau
        admin_count_res = await db.execute(
            select(func.count(User.id)).where(User.role == "admin", User.is_active == True)
        )
        admin_count = admin_count_res.scalar() or 0

        # Lấy trước dữ liệu các bảng liên kết
        users_res = await db.execute(select(User).order_by(User.created_at.desc()))
        users = list(users_res.scalars().all())

        houses_res = await db.execute(select(House.id, House.name, House.address, House.owner_id))
        houses_list = houses_res.all()

        members_res = await db.execute(
            select(HouseMember.user_id, HouseMember.house_id, HouseMember.role_in_house, HouseMember.status)
        )
        members_list = members_res.all()

        incidents_res = await db.execute(
            select(Device.owner_id)
            .join(Incident, Device.id == Incident.device_id)
            .where(Incident.is_acknowledged == False)
            .distinct()
        )
        owners_with_incidents = set(incidents_res.scalars().all())

        # Map nhanh bằng Hash Table trong bộ nhớ RAM
        houses_by_id = {h.id: h for h in houses_list}
        users_by_id = {u.id: u for u in users}
        owned_houses_by_owner: dict[Any, list] = {}
        for h in houses_list:
            owned_houses_by_owner.setdefault(h.owner_id, []).append(h)

        memberships_by_user: dict[Any, list] = {}
        owners_with_members = set()
        for m in members_list:
            memberships_by_user.setdefault(m.user_id, []).append(m)
            h = houses_by_id.get(m.house_id)
            if h and m.user_id != h.owner_id and m.status == "ACTIVE":
                owners_with_members.add(h.owner_id)

        user_outs = []
        for u in users:
            assigned_house = "Chưa gán nhà"
            role_title = "Thành viên gia đình"

            u_owned = owned_houses_by_owner.get(u.id, [])
            u_memberships = memberships_by_user.get(u.id, [])

            # Kỹ thuật 2: Structural Pattern Matching (match-case) Python 3.10+
            match u.role:
                case "admin":
                    assigned_house = "Toàn hệ thống (Root Admin)"
                    role_title = "Quản trị viên"
                case "doctor":
                    role_title = "Bác sĩ gia đình"
                    doctor_houses = [
                        f"{h.name} ({h.address})" if h.address else h.name
                        for m in u_memberships
                        if (h := houses_by_id.get(m.house_id)) and h.name
                    ]
                    doctor_houses.extend(
                        f"{h.name} ({h.address})" if h.address else h.name
                        for h in u_owned
                        if h.name and (f"{h.name} ({h.address})" if h.address else h.name) not in doctor_houses
                    )
                    assigned_house = f"Phụ trách y tế: {', '.join(doctor_houses)}" if doctor_houses else "Bác sĩ chuyên khoa dự phòng"
                case _ if u_owned:
                    house = u_owned[0]
                    assigned_house = f"{house.name} ({house.address or 'Chủ sở hữu'})"
                    role_title = "Chủ sở hữu hệ thống"
                case _ if u_memberships:
                    m = u_memberships[0]
                    h = houses_by_id.get(m.house_id)
                    assigned_house = f"{h.name} ({h.address or m.role_in_house})" if h else "Nhà của tôi"
                    role_title = "Thành viên gia đình"
                case _:
                    pass

            u_dormancy = get_user_dormancy_level(u, now)

            # Kỹ thuật 4 & 5: Kiểm tra nhanh bằng set O(1) và ngắt sớm tại C-level bằng next()
            guard_checks = (
                (u.id == current_user.id, "Không thể tự xóa tài khoản của chính mình."),
                (u.role == "admin" and admin_count <= 1, "Không thể xóa Quản trị viên cuối cùng của hệ thống."),
                (u.id in owners_with_members, "Căn nhà còn thành viên hoạt động. Vui lòng chuyển quyền Chủ hộ hoặc giải tán nhà trước khi xóa."),
                (u.id in owners_with_incidents, "Tài khoản đang có cảnh báo khẩn cấp chưa được xử lý."),
            )
            u_reason = next((msg for violated, msg in guard_checks if violated), None)
            # Kỹ thuật 3: Lập trình không phân nhánh (Branchless boolean)
            u_can_del = (u_reason is None)

            user_out = UserOut.model_validate(u)
            user_out.assigned_house = assigned_house
            user_out.role_title = role_title
            user_out.dormancy_level = u_dormancy
            user_out.can_delete = u_can_del
            user_out.cannot_delete_reason = u_reason
            user_outs.append(user_out)

        if include_elderly:
            # Bắt lỗi nạp danh sách hồ sơ người cao tuổi để tránh làm hỏng toàn bộ API danh sách user.
            try:
                eld_res = await db.execute(
                    select(
                        ElderlyProfile.id,
                        ElderlyProfile.full_name,
                        ElderlyProfile.emergency_contact_phone,
                        ElderlyProfile.avatar_url,
                        ElderlyProfile.created_at,
                        ElderlyProfile.updated_at,
                        ElderlyProfile.house_id,
                    )
                )
                eld_list = eld_res.all()
                for eld in eld_list:
                    if not eld.full_name or not eld.full_name.strip():
                        continue

                    h = houses_by_id.get(eld.house_id)
                    house_str = f"{h.name} ({h.address})" if (h and h.address) else (h.name if h else "Chưa có địa chỉ")
                    eld_phone = (eld.emergency_contact_phone or "").strip()
                    # Người cao tuổi ít dùng điện thoại riêng, ưu tiên lấy số điện thoại của Chủ nhà (người giám hộ chính)
                    if not eld_phone and h and h.owner_id:
                        owner = users_by_id.get(h.owner_id)
                        if owner and owner.phone:
                            eld_phone = owner.phone

                    if not eld_phone:
                        eld_phone = "Chưa có SĐT"

                    eld_out = UserOut(
                        id=eld.id,
                        phone=eld_phone, 
                        full_name=eld.full_name,
                        role="elderly",
                        role_title="Người cao tuổi",
                        is_active=True,
                        status="active",
                        avatar_url=eld.avatar_url,
                        preferred_language="vi",
                        language="vi",
                        font_size_mode="system",
                        custom_font_scale=2,
                        vibration_enabled=True,
                        created_at=eld.created_at,
                        updated_at=eld.updated_at,
                        last_login_at=eld.updated_at,
                        assigned_house=house_str,
                        dormancy_level="active",
                        can_delete=True,
                    )
                    user_outs.append(eld_out)
            except Exception as eld_err:
                logger.warning("[list_users] Lỗi nạp danh sách người cao tuổi: %s", eld_err)

        # Lưu cache cho các lượt truy vấn tiếp theo (phản hồi tức thì)
        _USERS_CACHE["data"] = user_outs
        _USERS_CACHE["timestamp"] = now_ts

    # Bộ lọc Tra cứu
    filtered = user_outs
    search_str = search if isinstance(search, str) else None
    if search_str and search_str.strip():
        kw = search_str.strip().lower()
        filtered = [
            u for u in filtered
            if (u.full_name and kw in u.full_name.lower())
            or (u.phone and kw in u.phone)
            or (u.assigned_house and kw in u.assigned_house.lower())
        ]

    # Kỹ thuật 1 & 4: Sử dụng Dictionary Lookup Table O(1) và kiểm tra bằng Set O(1)
    role_str = role if isinstance(role, str) else None
    if role_str and (r := role_str.strip().lower()) != "all":
        allowed_roles = ROLE_GROUPS.get(r, {r})
        filtered = [u for u in filtered if u.role.lower() in allowed_roles]

    status_str = status if isinstance(status, str) else None
    if status_str and (st := status_str.strip().lower()) != "all":
        filtered = [u for u in filtered if getattr(u, "status", "active") == st]

    dormancy_str = dormancy if isinstance(dormancy, str) else None
    if dormancy_str and (dm := dormancy_str.strip().lower()) != "all":
        filtered = [u for u in filtered if getattr(u, "dormancy_level", "active") == dm]

    # Phân trang nếu page được truyền vào
    page_val = page if isinstance(page, int) else None
    page_size_val = page_size if isinstance(page_size, int) else 10
    if page_val is not None:
        total = len(filtered)
        start = (page_val - 1) * page_size_val
        paged_items = filtered[start : start + page_size_val]
        total_pages = math.ceil(total / page_size_val) if total > 0 else 1
        return UserPaginationOut(
            items=paged_items,
            total=total,
            page=page_val,
            page_size=page_size_val,
            total_pages=total_pages,
        )

    return filtered


@router.post("", response_model=UserOut, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def create_user_by_admin(
    user_in: dict = Body(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Admin tạo tài khoản người dùng hoặc hồ sơ người cao tuổi mới trực tiếp."""
    from app.schemas.user import UserCreate
    phone = (user_in.get("phone") or "").strip()
    full_name = (user_in.get("full_name") or "").strip()
    role = (user_in.get("role") or "owner").strip().lower()
    # Chuẩn hóa vai trò user mặc định thành owner để đồng bộ phân quyền chủ hộ khi tạo tài khoản.
    if role == "user":
        role = "owner"

    # Chặn tạo tài khoản hoặc hồ sơ người cao tuổi khi thiếu họ tên với mã lỗi HTTP 400.
    if not full_name:
        raise HTTPException(status_code=400, detail="Thiếu họ tên người dùng")

    if role == "elderly":
        # Tạo hồ sơ người cao tuổi vào bảng elderly_profiles
        from app.models.house import House
        h_res = await db.execute(select(House).limit(1))
        default_house = h_res.scalar_one_or_none()

        # Chặn tạo hồ sơ người cao tuổi bằng lỗi 400 nếu hệ thống chưa có căn nhà mặc định nào.
        if not default_house:
            raise HTTPException(status_code=400, detail="Chưa có căn nhà nào trong hệ thống để gán người cao tuổi")

        eld = ElderlyProfile(
            house_id=default_house.id,
            full_name=full_name,
            emergency_contact_phone=phone or "+84905123456",
            birth_year=1948,
            gender="MALE",
            medical_history="Theo dõi sức khỏe định kỳ",
        )
        db.add(eld)
        await db.commit()
        await db.refresh(eld)

        await record_audit_log(
            db=db,
            event="TẠO HỒ SƠ NGƯỜI CAO TUỔI",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Admin tạo hồ sơ người cao tuổi [{eld.full_name}] - SĐT: {eld.emergency_contact_phone}",
            severity="low",
        )

        return UserOut(
            id=eld.id,
            phone=eld.emergency_contact_phone or phone,
            full_name=eld.full_name,
            role="elderly",
            role_title="Người cao tuổi",
            is_active=True,
            preferred_language="vi",
            language="vi",
            font_size_mode="system",
            custom_font_scale=2,
            vibration_enabled=True,
            created_at=eld.created_at,
            updated_at=eld.updated_at,
            assigned_house=f"{default_house.name} ({default_house.address})",
        )

    # Bắt buộc cung cấp số điện thoại đăng nhập khi tạo tài khoản thường, trả lỗi 400 nếu bỏ trống.
    if not phone:
        raise HTTPException(status_code=400, detail="Thiếu số điện thoại đăng nhập")

    existing = await crud_user.get_by_phone(db, phone=phone)

    # Chặn đăng ký trùng số điện thoại đã tồn tại trong hệ thống bằng lỗi HTTP 400.
    if existing:
        raise HTTPException(status_code=400, detail="Số điện thoại đã được đăng ký")

    password = user_in.get("password") or "12345678"
    user_create = UserCreate(
        full_name=full_name,
        phone=phone,
        password=password,
        role=role,
    )
    user = await crud_user.create(db, obj_in=user_create)
    await db.commit()
    await db.refresh(user)

    await record_audit_log(
        db=db,
        event="TẠO TÀI KHOẢN",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Admin tạo tài khoản [{user.full_name}] - SĐT: {user.phone}, Vai trò: {user.role}",
        severity="low",
    )

    invalidate_users_cache()
    user_out = UserOut.model_validate(user)
    user_out.assigned_house = user_in.get("assigned_house")

    return user_out


@router.get("/{user_id}/terminals", response_model=list[UserTerminalOut])
async def get_user_terminals_by_admin(
    user_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """5. Xem danh sách thiết bị đang đăng nhập của một tài khoản cụ thể."""
    from uuid import UUID
    # Bắt lỗi định dạng UUID của user_id trước khi truy vấn thiết bị đầu cuối, trả về HTTP 400.
    try:
        uid = UUID(user_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="User ID không hợp lệ")

    user = await crud_user.get_by_id(db, uid)
    # Kiểm tra tài khoản tồn tại trước khi lấy danh sách thiết bị đầu cuối, trả lỗi 404 nếu thiếu.
    if not user:
        raise HTTPException(status_code=404, detail="Không tìm thấy người dùng")

    return await crud_user_terminal.get_terminals_for_user(db, user=user)


@router.delete("/{user_id}/terminals/{terminal_id}")
async def revoke_user_terminal_by_admin(
    user_id: str,
    terminal_id: str,
    payload: dict = Body(default={}),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """5. Thu hồi quyền một thiết bị đầu cuối cụ thể."""
    from uuid import UUID
    # Bắt lỗi chuyển đổi UUID của user_id và terminal_id khi thu hồi thiết bị, trả lỗi HTTP 400.
    try:
        uid = UUID(user_id)
        t_uuid = UUID(terminal_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="ID không hợp lệ")

    user = await crud_user.get_by_id(db, uid)
    # Kiểm tra người dùng tồn tại trước khi thu hồi thiết bị đầu cuối, trả về HTTP 404 nếu không thấy.
    if not user:
        raise HTTPException(status_code=404, detail="Không tìm thấy người dùng")

    deleted = await crud_user_terminal.delete_terminal(db, user_id=uid, terminal_id=t_uuid)
    # Chặn ghi log thu hồi và trả về lỗi 404 khi thiết bị không tồn tại hoặc không thuộc người dùng.
    if not deleted:
        raise HTTPException(status_code=404, detail="Không tìm thấy thiết bị của người dùng này")

    reason = payload.get("reason") or "Thu hồi thiết bị bởi Quản trị viên"
    await record_audit_log(
        db=db,
        event="THU HỒI THIẾT BỊ ĐẦU CUỐI",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Admin đã thu hồi thiết bị [{terminal_id}] của tài khoản [{user.full_name}]. Lý do: {reason}",
        severity="medium",
        admin_id=str(current_user.id),
        action="REVOKE_TERMINAL",
        target_type="user_terminal",
        target_id=str(t_uuid),
        reason=reason,
        commit=False,
    )
    await db.commit()
    invalidate_users_cache()
    return {"message": "Đã thu hồi và xóa thiết bị thành công", "terminal_id": terminal_id}


@router.post("/{user_id}/logout-all")
async def logout_all_devices_by_admin(
    user_id: str,
    payload: dict = Body(default={}),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """5. Đăng xuất tất cả thiết bị (thu hồi token và gửi thông báo)."""
    from uuid import UUID
    from sqlalchemy import text
    # Bắt lỗi định dạng UUID của user_id khi đăng xuất toàn bộ thiết bị, trả về lỗi HTTP 400.
    try:
        uid = UUID(user_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="User ID không hợp lệ")

    user = await crud_user.get_by_id(db, uid)
    # Kiểm tra tài khoản tồn tại trước khi tăng token_version và xóa phiên thiết bị, trả 404 nếu thiếu.
    if not user:
        raise HTTPException(status_code=404, detail="Không tìm thấy người dùng")

    reason = payload.get("reason") or "Đăng xuất tất cả thiết bị để bảo mật tài khoản"
    user.token_version = (user.token_version or 1) + 1
    db.add(user)

    await db.execute(text("DELETE FROM user_terminals WHERE user_id = :uid"), {"uid": str(uid)})

    now = datetime.now(timezone.utc)
    notif = SystemNotification(
        title="Thông báo an ninh tài khoản",
        body=f"Tất cả phiên đăng nhập của bạn đã được đăng xuất bởi Quản trị viên vì lý do: {reason}. Vui lòng đăng nhập lại.",
        type="emergency",
        target_audience="all",
        status="published",
        published_at=now,
        created_by=current_user.id,
    )
    db.add(notif)

    await record_audit_log(
        db=db,
        event="ĐĂNG XUẤT TẤT CẢ THIẾT BỊ",
        user_name=f"{current_user.full_name} ({current_user.role})",
        details=f"Admin đã đăng xuất tất cả thiết bị của tài khoản [{user.full_name}]. Lý do: {reason}",
        severity="medium",
        admin_id=str(current_user.id),
        action="LOGOUT_ALL_DEVICES",
        target_type="user",
        target_id=str(user.id),
        reason=reason,
        commit=False,
    )
    await db.commit()
    invalidate_users_cache()
    return {"status": "success", "message": f"Đã đăng xuất toàn bộ thiết bị của tài khoản [{user.full_name}] thành công."}


@router.post("/{user_id}/status", response_model=UserOut)
@router.patch("/{user_id}/status", response_model=UserOut)
async def update_user_status_by_admin(
    user_id: str,
    payload: UserStatusUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    2. Khóa / Mở khóa tài khoản:
    - Bắt buộc nhập lý do (reason)
    - Lưu status, lock_reason, locked_at, locked_by
    - Khi khóa: tăng token_version để vô hiệu hóa token cũ
    - Kiểm tra ràng buộc không khóa Admin cuối hoặc tự khóa mình
    """
    from uuid import UUID
    # Bắt lỗi parse UUID của user_id trước khi khóa hoặc mở khóa tài khoản, trả về HTTP 400.
    try:
        uid = UUID(user_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="User ID không hợp lệ")

    user = await crud_user.get_by_id(db, uid)
    # Kiểm tra người dùng tồn tại trước khi thay đổi trạng thái khóa hoặc kích hoạt, trả lỗi 404.
    if not user:
        raise HTTPException(status_code=404, detail="Không tìm thấy người dùng")

    now = datetime.now(timezone.utc)
    target_name = user.full_name
    target_phone = user.phone or ""
    old_status = getattr(user, "status", "active")
    new_status = payload.status

    # Phân nhánh xử lý khóa tài khoản thủ công, vô hiệu hóa token và ghi lý do khóa bởi admin.
    if new_status == "locked_admin":
        can_lock, lock_err = await check_user_locking_guards(db, user, current_user)
        # Chặn hành vi tự khóa chính mình hoặc khóa admin cuối cùng bằng lỗi HTTP 400.
        if not can_lock:
            raise HTTPException(status_code=400, detail=lock_err)

        user.status = UserStatus.LOCKED_ADMIN
        user.is_active = False
        user.lock_reason = payload.reason
        user.locked_at = now
        user.locked_by = current_user.id
        user.lock_until = None
        user.token_version = (user.token_version or 1) + 1

        await record_audit_log(
            db=db,
            event="KHÓA TÀI KHOẢN THỦ CÔNG",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Admin đã khóa tài khoản [{target_name}] ({target_phone}). Lý do: {payload.reason}",
            severity="medium",
            admin_id=str(current_user.id),
            action="LOCK_USER_MANUAL",
            target_type="user",
            target_id=str(user.id),
            reason=payload.reason,
            old_value=old_status,
            new_value=new_status,
            commit=False,
        )
    else:
        user.status = UserStatus.ACTIVE
        user.is_active = True
        user.lock_reason = None
        user.locked_at = None
        user.locked_by = None
        user.lock_until = None
        user.failed_login_attempts = 0

        await record_audit_log(
            db=db,
            event="MỞ KHÓA TÀI KHOẢN",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Admin đã mở khóa tài khoản [{target_name}] ({target_phone}). Lý do: {payload.reason}",
            severity="medium",
            admin_id=str(current_user.id),
            action="UNLOCK_USER",
            target_type="user",
            target_id=str(user.id),
            reason=payload.reason,
            old_value=old_status,
            new_value=new_status,
            commit=False,
        )

    db.add(user)
    await db.commit()
    await db.refresh(user)

    invalidate_users_cache()
    user_out = UserOut.model_validate(user)
    user_out.dormancy_level = get_user_dormancy_level(user, now)
    can_del, r = await check_user_deletion_guards(db, user, current_user)
    user_out.can_delete = can_del
    user_out.cannot_delete_reason = r
    return user_out


@router.patch("/{user_id}", response_model=UserOut)
async def update_user_by_admin(
    user_id: str,
    update_data: dict = Body(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Admin cập nhật thông tin, vai trò hoặc mật khẩu tài khoản."""
    from uuid import UUID

    # Bắt lỗi định dạng UUID của user_id trước khi cập nhật thông tin tài khoản, trả về HTTP 400.
    try:
        uid = UUID(user_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="User ID không hợp lệ")

    user = await crud_user.get_by_id(db, uid)

    if user:
        has_password_change = "password" in update_data and update_data["password"]
        target_name = user.full_name
        target_phone = user.phone or ""

        # Kiểm tra có mật khẩu mới để băm trước khi lưu DB và ghi log đặt lại mật khẩu.
        if has_password_change:
            update_data["hashed_password"] = hash_password(update_data.pop("password"))

        updated_user = await crud_user.update(db, db_obj=user, obj_in=update_data)
        await db.commit()
        await db.refresh(updated_user)

        if has_password_change:
            await record_audit_log(
                db=db,
                event="ĐẶT LẠI MẬT KHẨU",
                user_name=f"{current_user.full_name} ({current_user.role})",
                details=f"Admin đã đặt lại mật khẩu cho tài khoản [{target_name}] ({target_phone})",
                severity="medium",
                admin_id=str(current_user.id),
                action="RESET_PASSWORD",
                target_type="user",
                target_id=str(user.id),
            )
        else:
            await record_audit_log(
                db=db,
                event="CẬP NHẬT TÀI KHOẢN",
                user_name=f"{current_user.full_name} ({current_user.role})",
                details=f"Admin cập nhật thông tin tài khoản [{target_name}] ({target_phone})",
                severity="low",
                admin_id=str(current_user.id),
                action="UPDATE_USER",
                target_type="user",
                target_id=str(user.id),
            )

        user_out = UserOut.model_validate(updated_user)
        user_out.assigned_house = update_data.get("assigned_house") or "Nhà của tôi"
        return user_out

    # Kiểm tra trong bảng elderly_profiles
    eld_res = await db.execute(select(ElderlyProfile).where(ElderlyProfile.id == uid))
    eld = eld_res.scalar_one_or_none()

    if eld:
        if "full_name" in update_data and update_data["full_name"]:
            eld.full_name = update_data["full_name"]

        # Kiểm tra có số điện thoại mới để đồng bộ vào trường liên hệ khẩn cấp của người cao tuổi.
        if "phone" in update_data and update_data["phone"]:
            eld.emergency_contact_phone = update_data["phone"]

        await db.commit()
        await db.refresh(eld)

        await record_audit_log(
            db=db,
            event="CẬP NHẬT HỒ SƠ NGƯỜI CAO TUỔI",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Admin cập nhật hồ sơ người cao tuổi [{eld.full_name}]",
            severity="low",
            admin_id=str(current_user.id),
            action="UPDATE_ELDERLY",
            target_type="elderly_profile",
            target_id=str(eld.id),
        )

        return UserOut(
            id=eld.id,
            phone=eld.emergency_contact_phone or "",
            full_name=eld.full_name,
            role="elderly",
            role_title="Người cao tuổi",
            is_active=True,
            preferred_language="vi",
            language="vi",
            font_size_mode="system",
            custom_font_scale=2,
            vibration_enabled=True,
            created_at=eld.created_at,
            updated_at=eld.updated_at,
            assigned_house=update_data.get("assigned_house") or "Nhà của tôi",
        )

    raise HTTPException(status_code=404, detail="Không tìm thấy người dùng")


@router.delete("/{user_id}")
async def delete_user_by_admin(
    user_id: str,
    reason: Optional[str] = Query(default=None, description="Lý do xóa tài khoản"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    7. Ràng buộc bắt buộc khi xóa tài khoản:
    - Không xóa Admin cuối; Admin không tự xóa mình
    - Không xóa Owner khi nhà còn thành viên hoạt động
    - Không xóa tài khoản đang có cảnh báo khẩn cấp chưa xử lý
    - Thao tác và log nằm trong cùng một transaction
    """
    from uuid import UUID

    # Bắt lỗi parse UUID của user_id trước khi thực hiện xóa tài khoản hoặc hồ sơ, trả lỗi 400.
    try:
        uid = UUID(user_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="User ID không hợp lệ")

    user = await crud_user.get_by_id(db, uid)

    # Kiểm tra tìm thấy tài khoản người dùng để áp dụng guard bảo vệ và xóa kèm audit log.
    if user:
        can_del, fail_reason = await check_user_deletion_guards(db, user, current_user)
        # Chặn xóa tài khoản nếu vi phạm guard như admin cuối, chủ hộ còn thành viên hoặc còn cảnh báo.
        if not can_del:
            raise HTTPException(status_code=400, detail=fail_reason)

        target_name = user.full_name
        target_phone = user.phone or ""
        del_reason = reason or "Xóa tài khoản theo yêu cầu quản trị viên"

        # Ghi log trong cùng transaction (commit=False)
        await record_audit_log(
            db=db,
            event="XÓA TÀI KHOẢN VĨNH VIỄN",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Admin đã xóa vĩnh viễn tài khoản [{target_name}] ({target_phone}). Lý do: {del_reason}",
            severity="high",
            admin_id=str(current_user.id),
            action="DELETE_USER",
            target_type="user",
            target_id=str(user.id),
            reason=del_reason,
            old_value=f"phone:{target_phone}, role:{user.role}",
            commit=False,
        )

        await db.execute(
            update(Incident).where(Incident.acknowledged_by == uid).values(acknowledged_by=None)
        )
        await crud_user.delete(db, uid)
        await db.commit()
        invalidate_users_cache()

        return {"message": "Đã xóa tài khoản thành công", "user_id": user_id}

    # Kiểm tra người cao tuổi
    eld_res = await db.execute(select(ElderlyProfile).where(ElderlyProfile.id == uid))
    eld = eld_res.scalar_one_or_none()

    if eld:
        target_name = eld.full_name
        del_reason = reason or "Xóa hồ sơ người cao tuổi"
        await record_audit_log(
            db=db,
            event="XÓA HỒ SƠ NGƯỜI CAO TUỔI",
            user_name=f"{current_user.full_name} ({current_user.role})",
            details=f"Admin đã xóa hồ sơ người cao tuổi [{target_name}]. Lý do: {del_reason}",
            severity="high",
            admin_id=str(current_user.id),
            action="DELETE_ELDERLY",
            target_type="elderly_profile",
            target_id=str(eld.id),
            reason=del_reason,
            commit=False,
        )

        await db.delete(eld)
        await db.commit()

        return {"message": "Đã xóa hồ sơ người cao tuổi thành công", "user_id": user_id}

    raise HTTPException(status_code=404, detail="Không tìm thấy đối tượng để xóa")
