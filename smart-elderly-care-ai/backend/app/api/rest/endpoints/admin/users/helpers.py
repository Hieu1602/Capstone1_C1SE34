"""
TỔNG QUAN FILE: helpers.py (backend/app/api/rest/endpoints/admin/users/helpers.py)
- Vai trò: Tập hợp các hàm dùng chung, bộ nhớ đệm In-Memory (`_USERS_CACHE`), hằng số mốc ngủ đông
  và các kiểm tra ràng buộc an toàn (Guards) cho phân hệ Quản trị Người dùng.
- Ai gọi: Các endpoint trong `admin/users/` (`admin.py`, `dormant.py`, `profile.py`).
- Chức năng chính: Tính mức độ ngủ đông, chặn xóa/khóa Admin cuối cùng hoặc Chủ hộ còn thành viên/cảnh báo,
  cắt vuông/nén ảnh đại diện thành Base64 lưu DB và phát WebSocket cập nhật realtime.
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

logger = logging.getLogger(__name__)


def get_avatar_dir() -> Path:
    """
    Xác định và tạo thư mục lưu trữ ảnh đại diện cục bộ tại `backend/static/avatars`.

    Trả về: Đối tượng `Path` trỏ tới thư mục lưu avatar (tự chuyển sang thư mục dự phòng nếu lỗi phân quyền).
    """
    # static directory is mounted at backend/static in main.py
    current_file = Path(__file__).resolve()
    backend_dir = None

    for p in [current_file.parent, *current_file.parents]:
        if (p / "static").exists() and (p / "app").exists():
            backend_dir = p
            break

    if not backend_dir:
        backend_dir = current_file.parents[6] if len(current_file.parents) > 5 else Path(".").resolve()

    avatar_dir = backend_dir / "static" / "avatars"

    # Bắt lỗi tạo thư mục lưu avatar chính để chuyển sang thư mục dự phòng static/avatars khi thiếu quyền.
    try:
        avatar_dir.mkdir(parents=True, exist_ok=True)

        return avatar_dir
    except Exception as e:
        logger.warning("[get_avatar_dir] Error creating %s: %s", avatar_dir, e)
        fallback = Path("static/avatars").resolve()
        fallback.mkdir(parents=True, exist_ok=True)

        return fallback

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


# Bộ nhớ đệm In-Memory tối ưu tốc độ phản hồi cho Admin Portal
_USERS_CACHE: dict[str, Any] = {
    "data": None,
    "timestamp": 0.0,
    "ttl": 30.0,  # 30 giây
}

def invalidate_users_cache():
    """Hủy cache danh sách người dùng khi có bất kỳ thay đổi nào (tạo, sửa, xóa, khóa/mở)."""
    _USERS_CACHE["data"] = None
    _USERS_CACHE["timestamp"] = 0.0


# Mốc cấu hình ngủ đông chuyển thành tuple tĩnh để tính toán O(1)
DORMANCY_THRESHOLDS = (
    (settings.DORMANT_DELETE_DAYS, "eligible_delete_1y"),
    (settings.DORMANT_LOCK_DAYS, "lock_6m"),
    (settings.DORMANT_REMIND_DAYS, "remind_3m"),
)

# Kỹ thuật 1 & 4: Lookup table & Set O(1) cho các nhóm vai trò
ROLE_GROUPS: dict[str, set[str]] = {
    "owner": {"user", "owner"},
    "member": {"member", "caregiver"},
}

# Kỹ thuật 1: Lookup table O(1) cho số ngày ngủ đông
DORMANT_DAYS_MAP: dict[str, int] = {
    "1y": settings.DORMANT_DELETE_DAYS,
    "6m": settings.DORMANT_LOCK_DAYS,
    "3m": settings.DORMANT_REMIND_DAYS,
}


def get_user_dormancy_level(user: User, now: datetime) -> str:
    """
    Xác định mức độ "ngủ đông" của tài khoản dựa trên số ngày không đăng nhập.

    - user: Tài khoản cần đánh giá (dùng `last_login_at`, nếu chưa đăng nhập thì dùng `created_at`).
    - now: Mốc thời gian hiện tại (UTC).
    Trả về: `'eligible_delete_1y'`, `'lock_6m'`, `'remind_3m'` hoặc `'active'`.
    """
    last_act = user.last_login_at or user.created_at
    if not last_act:
        return "active"
    days = (now - last_act).total_seconds() / 86400
    # Kỹ thuật 5: Generator ngắt sớm tại C-level với next()
    return next((lvl for th, lvl in DORMANCY_THRESHOLDS if days >= th), "active")


async def check_user_deletion_guards(db: AsyncSession, target_user: User, current_admin: User) -> tuple[bool, Optional[str]]:
    """
    Kiểm tra các điều kiện an toàn bắt buộc trước khi cho phép Admin xóa một tài khoản.

    - db: Phiên làm việc cơ sở dữ liệu.
    - target_user: Tài khoản sắp bị xóa.
    - current_admin: Tài khoản Admin đang thực hiện thao tác.
    Trả về: `(True, None)` nếu hợp lệ để xóa, hoặc `(False, lý_do_tiếng_Việt)` nếu bị chặn (ví dụ Admin cuối cùng, Chủ hộ còn thành viên hoặc còn cảnh báo chưa xác nhận).
    """
    # 1. Admin không tự xóa mình
    if target_user.id == current_admin.id:
        return False, "Không thể tự xóa tài khoản của chính mình."

    # 2. Không xóa Admin cuối cùng
    if target_user.role == "admin":
        admin_count_res = await db.execute(
            select(func.count(User.id)).where(User.role == "admin", User.is_active == True)
        )
        admin_count = admin_count_res.scalar() or 0
        if admin_count <= 1:
            return False, "Không thể xóa Quản trị viên cuối cùng của hệ thống."

    # 3. Không xóa Owner khi nhà còn thành viên hoạt động
    houses_res = await db.execute(select(House).where(House.owner_id == target_user.id))
    owned_houses = list(houses_res.scalars().all())
    for house in owned_houses:
        mem_res = await db.execute(
            select(func.count(HouseMember.id)).where(
                HouseMember.house_id == house.id,
                HouseMember.user_id != target_user.id,
                HouseMember.status == "ACTIVE"
            )
        )
        active_mems = mem_res.scalar() or 0
        if active_mems > 0:
            return False, f"Căn nhà [{house.name}] còn {active_mems} thành viên hoạt động. Vui lòng chuyển quyền Chủ hộ hoặc giải tán nhà trước khi xóa."

    # 4. Không xóa tài khoản đang có cảnh báo khẩn cấp chưa xử lý
    inc_res = await db.execute(
        select(Incident.id)
        .join(Device, Incident.device_id == Device.id)
        .where(
            Device.owner_id == target_user.id,
            Incident.is_acknowledged == False,
            Incident.alert_level != "SUPPRESSED",
        )
        .limit(1)
    )
    if inc_res.scalar_one_or_none():
        return False, "Tài khoản đang có cảnh báo khẩn cấp chưa được xử lý. Vui lòng xử lý cảnh báo trước."

    return True, None


async def check_user_locking_guards(db: AsyncSession, target_user: User, current_admin: User) -> tuple[bool, Optional[str]]:
    """
    Kiểm tra điều kiện an toàn trước khi khóa tài khoản (chặn tự khóa mình hoặc khóa Admin cuối cùng).

    - db: Phiên làm việc cơ sở dữ liệu.
    - target_user: Tài khoản sắp bị khóa.
    - current_admin: Admin đang thao tác.
    Trả về: `(True, None)` nếu được phép khóa, ngược lại `(False, lý_do)`.
    """
    if target_user.id == current_admin.id:
        return False, "Không thể tự khóa tài khoản của chính mình."
    if target_user.role == "admin":
        admin_count_res = await db.execute(
            select(func.count(User.id)).where(User.role == "admin", User.is_active == True)
        )
        admin_count = admin_count_res.scalar() or 0
        if admin_count <= 1:
            return False, "Không thể khóa Quản trị viên cuối cùng của hệ thống."
    return True, None


async def _broadcast_user_profile_update(user: User) -> None:
    """Phát sự kiện đồng bộ avatar/tên người dùng real-time tới các tab Web/App."""
    # Bọc toàn bộ luồng phát WebSocket cập nhật hồ sơ để lỗi broadcast không làm thất bại API lưu ảnh.
    try:
        import json as _json
        from app.api.websockets.vitals_ws import alert_clients
        if not alert_clients:
            return
        payload = _json.dumps({
            "type": "USER_PROFILE_UPDATED",
            "user_id": str(user.id),
            "avatar_url": user.avatar_url,
            "full_name": user.full_name,
        }, ensure_ascii=False)
        for c_ws in list(alert_clients):
            # Bắt lỗi gửi WebSocket cập nhật profile tới từng client và loại bỏ kết nối chết khỏi alert_clients.
            try:
                await c_ws.send_text(payload)
            except Exception:
                if c_ws in alert_clients:
                    alert_clients.remove(c_ws)
    except Exception:
        pass


async def _process_and_save_avatar(
    img_bytes: bytes,
    current_user: User,
    db: AsyncSession,
) -> User:
    """
    Cắt vuông, thu nhỏ 256x256, nén JPEG và lưu ảnh đại diện mới dưới dạng Base64 URI vào DB kèm phát WebSocket realtime.

    - img_bytes: Dữ liệu nhị phân của tệp ảnh tải lên.
    - current_user: Tài khoản cần cập nhật ảnh đại diện.
    - db: Phiên làm việc cơ sở dữ liệu.
    Trả về: Đối tượng `User` đã được cập nhật `avatar_url`.
    """
    # Chặn xử lý ảnh đại diện bị rỗng ngay đầu vào bằng lỗi HTTP 400.
    if not img_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tệp ảnh tải lên bị rỗng.",
        )

    avatar_dir = get_avatar_dir()

    # Xóa avatar cũ trong static/avatars nếu có
    if current_user.avatar_url and "/static/avatars/" in current_user.avatar_url:
        old_filename = current_user.avatar_url.split("/static/avatars/")[-1]
        old_path = avatar_dir / old_filename

        if old_path.exists():
            # Bỏ qua lỗi xóa tệp avatar cũ trên đĩa để quá trình lưu ảnh mới không bị gián đoạn.
            try:
                old_path.unlink()
            except Exception:
                pass

    timestamp = int(time.time())
    new_filename = f"user_{current_user.id}_{timestamp}.jpg"
    new_path = avatar_dir / new_filename

    # Tối ưu ảnh qua PIL (cắt vuông, nén JPG 384x384 chất lượng 85 để tiết kiệm dung lượng và đồng bộ đa thiết bị)
    base64_data_uri = None
    optimized_bytes = img_bytes

    # Bắt lỗi giải mã hoặc nén ảnh qua PIL để tránh crash khi ảnh lỗi định dạng.
    try:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = None
        img = Image.open(io.BytesIO(img_bytes))

        if img.mode in ("RGBA", "P"):
            img = img.convert("RGB")

        w, h = img.size
        min_dim = min(w, h)
        left = (w - min_dim) // 2
        top = (h - min_dim) // 2
        img = img.crop((left, top, left + min_dim, top + min_dim))
        img.thumbnail((256, 256))

        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=80)
        optimized_bytes = buf.getvalue()
        b64_str = base64.b64encode(optimized_bytes).decode("utf-8")
        base64_data_uri = f"data:image/jpeg;base64,{b64_str}"
    except Exception as e:
        logger.warning("[_process_and_save_avatar] PIL optimization failed: %s", e)

    # Lưu thêm bản tệp tĩnh cục bộ static/avatars
    try:
        with open(new_path, "wb") as f:
            f.write(optimized_bytes)
    except Exception as write_err:
        logger.warning("[_process_and_save_avatar] File write error: %s", write_err)

    if not base64_data_uri and len(img_bytes) <= 100000:
        b64_str = base64.b64encode(img_bytes).decode("utf-8")
        base64_data_uri = f"data:image/jpeg;base64,{b64_str}"

    # QUAN TRỌNG: Lưu Base64 data URI trực tiếp vào database.
    # Nhờ vậy, khi đăng nhập trên bất kỳ máy tính/thiết bị nào khác,
    # ứng dụng luôn hiển thị ảnh đại diện mới nhất mà không phụ thuộc file cục bộ hay IP server.
    current_user.avatar_url = base64_data_uri

    await db.commit()
    await db.refresh(current_user)
    await _broadcast_user_profile_update(current_user)

    return current_user

