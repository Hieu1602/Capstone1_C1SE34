"""
TỔNG QUAN FILE: crud_user.py (crud)
- Vai trò: Tầng truy xuất dữ liệu (CRUD Repository) cho bảng `users` (tài khoản người cao tuổi, người thân, bác sĩ và admin) kèm chuẩn hóa số điện thoại Việt Nam.
- Ai gọi / Nơi sử dụng: Các endpoint đăng nhập/đăng ký (`auth.py`), quản trị tài khoản (`admin_users.py`) và kiểm tra phiên.
- Luồng dữ liệu: Số điện thoại/username -> `normalize_phone` quy đổi dạng `+84`/`0`/`84` -> tìm hoặc tạo `User` với mật khẩu đã băm bcrypt.
"""

from typing import Optional
import re

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import noload

from app.core.security import hash_password
from app.models.user import User
from app.schemas.user import UserCreate


def normalize_phone(phone: str) -> str:
    """Chuẩn hóa chuỗi số điện thoại (loại bỏ khoảng trắng/dấu gạch, quy đổi đầu `0`/`84`/`0084` về chuẩn `+84`)."""
    value = re.sub(r"[\s().-]", "", phone or "")
    if not value:
        return ""
    if value.startswith("0084"):
        value = "+84" + value[4:]
    elif value.startswith("84"):
        value = "+" + value

    if value.startswith("+84"):
        national_number = value[3:]
        if national_number.startswith("0"):
            national_number = national_number[1:]
        return "+84" + national_number
    if value.startswith("0"):
        return "+84" + value[1:]
    return value


class CRUDUser:
    """Lớp CRUD quản lý truy vấn, tạo mới, cập nhật và xóa tài khoản người dùng (`User`)."""

    async def get_by_phone(self, db: AsyncSession, phone: str) -> Optional[User]:
        """Tìm tài khoản theo số điện thoại đa biến thể (`+84`/`0`/`84`) hoặc tên đăng nhập quản trị (`admin`/`admin123`)."""
        clean_phone = (phone or "").strip()
        # Hỗ trợ đăng nhập tài khoản quản trị hệ thống bằng username Admin123 hoặc admin
        if clean_phone.lower() in ("admin123", "admin", "root"):
            admin_result = await db.execute(
                select(User)
                .options(
                    noload(User.devices),
                    noload(User.terminals),
                    noload(User.login_histories),
                )
                .where(
                    (User.phone == "Admin123")
                    | (User.phone == clean_phone)
                    | (User.role == "admin")
                )
                .order_by(User.created_at.asc())
                .limit(1)
            )
            found_admin = admin_result.scalars().first()
            if found_admin:
                return found_admin

        normalized = normalize_phone(clean_phone)
        variants = {clean_phone, normalized}
        if normalized.startswith("+84"):
            variants.add("0" + normalized[3:])
            variants.add(normalized[3:])
            variants.add("84" + normalized[3:])
        elif clean_phone.startswith("0"):
            variants.add("+84" + clean_phone[1:])
            variants.add(clean_phone[1:])
            variants.add("84" + clean_phone[1:])

        result = await db.execute(
            select(User)
            .options(
                noload(User.devices),
                noload(User.terminals),
                noload(User.login_histories),
            )
            .where(User.phone.in_(variants))
            .limit(1)
        )
        return result.scalars().first()

    async def get_all(self, db: AsyncSession) -> list[User]:
        """Lấy toàn bộ danh sách người dùng sắp xếp theo thời gian tạo mới nhất."""
        result = await db.execute(
            select(User).options(noload(User.devices)).order_by(User.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_by_id(self, db: AsyncSession, user_id) -> Optional[User]:
        """Truy vấn thông tin một tài khoản theo `user_id` (tắt nạp các quan hệ nặng `devices`, `terminals`, `login_histories`)."""
        result = await db.execute(
            select(User)
            .options(
                noload(User.devices),
                noload(User.terminals),
                noload(User.login_histories),
            )
            .where(User.id == user_id)
            .limit(1)
        )
        return result.scalars().first()

    async def create(self, db: AsyncSession, obj_in: UserCreate) -> User:
        """Tạo mới tài khoản `User` (băm mật khẩu bằng bcrypt và giữ lại CCHN/chuyên khoa/nơi công tác nếu là bác sĩ)."""
        extra_fields = {}
        for f in ("cchn_number", "specialty", "workplace"):
            if hasattr(obj_in, f) and getattr(obj_in, f) is not None:
                extra_fields[f] = getattr(obj_in, f)

        db_obj = User(
            full_name=obj_in.full_name,
            phone=obj_in.phone,
            role=obj_in.role,
            hashed_password=hash_password(obj_in.password),
            **extra_fields,
        )
        db.add(db_obj)
        await db.flush()
        return db_obj

    async def get(self, db: AsyncSession, user_id) -> Optional[User]:
        """Alias ngắn của `get_by_id` dùng lấy thông tin người dùng theo `user_id`."""
        return await self.get_by_id(db, user_id)

    async def update(self, db: AsyncSession, db_obj: User, obj_in: dict) -> User:
        """Cập nhật các trường hồ sơ của `db_obj` từ dict `obj_in` (đồng bộ thêm `preferred_language` khi đổi `language`)."""
        if isinstance(obj_in, dict):
            if "language" in obj_in and "preferred_language" not in obj_in:
                obj_in["preferred_language"] = obj_in["language"]
        for field, value in obj_in.items():
            if hasattr(db_obj, field) and (value is not None or field == "avatar_url"):
                setattr(db_obj, field, value)
        await db.flush()
        await db.refresh(db_obj)
        return db_obj

    async def delete(self, db: AsyncSession, user_id) -> bool:
        """Xóa tài khoản người dùng theo `user_id`; trả về `True` nếu tìm thấy và xóa thành công, ngược lại `False`."""
        user = await self.get_by_id(db, user_id)
        if not user:
            return False
        # Cất riêng dữ liệu nhà/thiết bị trước khi xóa dây chuyền, và giải phóng mã vạch cho chủ mới.
        from app.services import device_kits
        await device_kits.archive_user(db, user.id)
        await db.delete(user)
        await db.flush()
        return True


crud_user = CRUDUser()
