"""
TỔNG QUAN FILE: crud_house.py (crud)
- Vai trò: Tầng truy xuất dữ liệu (CRUD Repository) cho Ngôi nhà (`House`) và Thành viên gia đình / Bác sĩ (`HouseMember`) cùng quyền hạn chi tiết.
- Ai gọi / Nơi sử dụng: Các endpoint quản lý hộ gia đình (`houses.py`), phân quyền camera/lịch hẹn/hồ sơ và `crud_device.py`.
- Luồng dữ liệu: Tạo/lấy nhà theo chủ sở hữu hoặc thành viên -> nạp quan hệ `devices`/`device_groups`/`members` -> thêm/gỡ thành viên và kiểm tra quyền thao tác.
"""

from typing import Optional
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.security import get_password_hash
from app.models.house import House, HouseMember
from app.models.user import User
from app.schemas.house import (
    HouseCreate,
    HouseMemberCreate,
    HouseMemberPermissionsUpdate,
    HouseUpdate,
)


class CRUDHouse:
    """Lớp CRUD quản lý vòng đời ngôi nhà (`House`), nhóm thiết bị và phân quyền thành viên (`HouseMember`)."""

    async def get_by_id(self, db: AsyncSession, id: UUID) -> Optional[House]:
        """Truy vấn chi tiết một ngôi nhà theo UUID kèm `device_groups`, `devices` và danh sách `members`."""
        result = await db.execute(
            select(House)
            .options(
                selectinload(House.device_groups),
                selectinload(House.devices),
                selectinload(House.members).selectinload(HouseMember.user),
            )
            .where(House.id == id)
        )
        return result.scalar_one_or_none()

    async def get_by_owner(self, db: AsyncSession, owner_id: UUID, load_relations: bool = False) -> list[House]:
        """Lấy danh sách các căn nhà do tài khoản `owner_id` sở hữu (tùy chọn nạp sẵn thiết bị và nhóm phòng)."""
        query = select(House).where(House.owner_id == owner_id)
        if load_relations:
            query = query.options(
                selectinload(House.device_groups),
                selectinload(House.devices),
            )
        result = await db.execute(query)
        return list(result.scalars().all())

    async def get_user_houses(self, db: AsyncSession, user_id: UUID) -> list[House]:
        """Lấy toàn bộ căn nhà mà `user_id` là chủ sở hữu hoặc là thành viên đang hoạt động (`ACTIVE`)."""
        member_houses_subq = select(HouseMember.house_id).where(HouseMember.user_id == user_id, HouseMember.status == "ACTIVE")
        result = await db.execute(
            select(House)
            .where(
                or_(
                    House.owner_id == user_id,
                    House.id.in_(member_houses_subq),
                )
            )
            .order_by(House.address.desc().nullslast(), House.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_or_create_default_house(self, db: AsyncSession, owner_id: UUID) -> Optional[House]:
        """Lấy căn nhà đầu tiên của `owner_id`; chỉ tự động tạo nhà mặc định nếu tài khoản là Admin, tránh gán nhầm hộ cho member/doctor mới."""
        houses = await self.get_by_owner(db, owner_id)
        if houses:
            return houses[0]

        # Kiểm tra xem user có phải là thành viên nhà nào không
        user_houses = await self.get_user_houses(db, owner_id)
        if user_houses:
            return user_houses[0]

        # Lấy thông tin user
        stmt_user = select(User).where(User.id == owner_id)
        res_u = await db.execute(stmt_user)
        user_obj = res_u.scalar_one_or_none()

        # Nếu không phải admin, không tự động tạo nhà và không gán vào nhà của người khác
        if not user_obj or user_obj.role != "admin":
            return None

        default_house = House(
            owner_id=owner_id,
            name="Nhà của tôi",
            address=None,
            current_mode="HOME",
        )
        db.add(default_house)
        await db.flush()
        await db.refresh(default_house)

        membership = HouseMember(
            house_id=default_house.id,
            user_id=owner_id,
            role_in_house="OWNER",
            permissions="ADMIN",
            can_view_health=True,
            can_view_camera=True,
            can_handle_emergency=True,
            can_manage_devices=True,
            can_manage_records=True,
        )
        db.add(membership)
        await db.flush()

        return default_house

    # Tạo mới bản ghi ngôi nhà và thêm chủ sở hữu vào danh sách thành viên
    async def create(self, db: AsyncSession, owner_id: UUID, obj_in: HouseCreate) -> House:
        house = House(
            owner_id=owner_id,
            **obj_in.model_dump(),
        )
        db.add(house)
        await db.flush()
        await db.refresh(house)

        membership = HouseMember(
            house_id=house.id,
            user_id=owner_id,
            role_in_house="OWNER",
            permissions="ADMIN",
            can_view_health=True,
            can_view_camera=True,
            can_handle_emergency=True,
            can_manage_devices=True,
            can_manage_records=True,
        )
        db.add(membership)
        await db.flush()

        return house

    # Cập nhật chế độ hoạt động hiện tại của ngôi nhà và làm mới bản ghi
    async def update_mode(self, db: AsyncSession, house: House, mode: str) -> House:
        house.current_mode = mode
        await db.flush()
        await db.refresh(house)
        return house

    # Cập nhật các trường thông tin thay đổi của ngôi nhà vào cơ sở dữ liệu
    async def update(self, db: AsyncSession, house: House, obj_in: HouseUpdate) -> House:
        update_data = obj_in.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(house, field, value)
        await db.flush()
        await db.refresh(house)
        return house

    # ==========================================================================
    # QUẢN LÝ THÀNH VIÊN VÀ PHÂN QUYỀN RBAC (HOUSE MEMBERS)
    # ==========================================================================

    async def get_members(self, db: AsyncSession, house_id: UUID) -> list[HouseMember]:
        """Liệt kê toàn bộ thành viên trong căn nhà, load kèm thông tin tài khoản user."""
        result = await db.execute(
            select(HouseMember)
            .options(selectinload(HouseMember.user))
            .where(HouseMember.house_id == house_id)
            .order_by(HouseMember.joined_at.asc())
        )
        return list(result.scalars().all())

    async def get_member_by_id(
        self, db: AsyncSession, house_id: UUID, member_id: UUID
    ) -> Optional[HouseMember]:
        """Tìm thành viên theo member_id hoặc user_id trong căn nhà."""
        result = await db.execute(
            select(HouseMember)
            .options(selectinload(HouseMember.user))
            .where(
                HouseMember.house_id == house_id,
                or_(HouseMember.id == member_id, HouseMember.user_id == member_id),
            )
        )
        return result.scalar_one_or_none()

    async def get_member_by_user(
        self, db: AsyncSession, house_id: UUID, user_id: UUID
    ) -> Optional[HouseMember]:
        """Tìm bản ghi thành viên theo user_id."""
        result = await db.execute(
            select(HouseMember)
            .options(selectinload(HouseMember.user))
            .where(HouseMember.house_id == house_id, HouseMember.user_id == user_id)
        )
        return result.scalar_one_or_none()

    get_member = get_member_by_user

    async def add_member(
        self,
        db: AsyncSession,
        house: House,
        obj_in: HouseMemberCreate,
    ) -> HouseMember:
        """
        Thêm thành viên mới (hoặc Bác sĩ) vào căn nhà qua Số điện thoại và cấp quyền ban đầu.
        Nếu số điện thoại chưa có tài khoản, tự động tạo tài khoản giữ chỗ để người thân có thể đăng nhập sau.
        """
        from app.crud.crud_user import crud_user

        phone = obj_in.phone_number.strip().replace(" ", "").replace("-", "")
        user = await crud_user.get_by_phone(db, phone=phone)

        # Chặn mời thành viên với lỗi HTTP 404 nếu số điện thoại chưa đăng ký tài khoản trong hệ thống
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Số điện thoại {phone} chưa được đăng ký tài khoản trong hệ thống. Vui lòng tạo tài khoản trước khi mời vào nhà.",
            )

        # Chặn chủ nhà tự mời chính mình vào căn nhà đang sở hữu bằng lỗi HTTP 400 Bad Request
        if house.owner_id == user.id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Bạn không thể tự mời chính mình vào căn nhà này.",
            )

        # Kiểm tra xem đã là thành viên chưa
        existing = await self.get_member_by_user(db, house.id, user.id)
        is_doctor = (getattr(user, "role", "") == "doctor" or "bác sĩ" in (obj_in.role_in_house or "").lower() or (obj_in.role or "").lower() == "doctor")
        role_label = "DOCTOR" if is_doctor else (obj_in.role_in_house or "MEMBER")

        # Kiểm tra bản ghi thành viên đã tồn tại để chặn mời trùng người ACTIVE hoặc gửi lại lời mời mới
        if existing:
            # Chặn mời lại bằng lỗi HTTP 400 nếu tài khoản đã là thành viên ACTIVE của căn nhà này
            if existing.status == "ACTIVE":
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Tài khoản số điện thoại {phone} đã là thành viên của căn nhà này.",
                )
            existing.status = "PENDING_MEMBER_CONFIRM"
            existing.role_in_house = role_label
            existing.permissions = obj_in.permissions or "VIEW"
            existing.can_view_health = True if obj_in.can_view_health is None else obj_in.can_view_health
            existing.can_view_camera = True if obj_in.can_view_camera is None else obj_in.can_view_camera
            existing.can_handle_emergency = True if obj_in.can_handle_emergency is None else obj_in.can_handle_emergency
            existing.can_manage_devices = bool(obj_in.can_manage_devices)
            existing.can_manage_records = bool(obj_in.can_manage_records) or is_doctor
            await db.flush()
            await db.refresh(existing)
            return (await self.get_member_by_id(db, house.id, existing.id)) or existing

        new_member = HouseMember(
            house_id=house.id,
            user_id=user.id,
            role_in_house=role_label,
            permissions=obj_in.permissions or "VIEW",
            status="PENDING_MEMBER_CONFIRM",
            can_view_health=True if obj_in.can_view_health is None else obj_in.can_view_health,
            can_view_camera=True if obj_in.can_view_camera is None else obj_in.can_view_camera,
            can_handle_emergency=True if obj_in.can_handle_emergency is None else obj_in.can_handle_emergency,
            can_manage_devices=bool(obj_in.can_manage_devices),
            can_manage_records=bool(obj_in.can_manage_records) or is_doctor,
        )
        db.add(new_member)
        await db.flush()
        await db.refresh(new_member)

        # Load kèm relation user
        return (await self.get_member_by_id(db, house.id, new_member.id)) or new_member

    async def update_member_permissions(
        self,
        db: AsyncSession,
        house: House,
        member_id: UUID,
        obj_in: HouseMemberPermissionsUpdate,
    ) -> HouseMember:
        """
        Chủ nhà (Owner) cập nhật quyền hạn hoặc vai trò cho thành viên.
        Không cho phép tước quyền của Chủ nhà chính.
        """
        member = await self.get_member_by_id(db, house_id=house.id, member_id=member_id)
        # Trả về lỗi HTTP 404 nếu thành viên không tồn tại hoặc chưa ở trạng thái ACTIVE trước khi đổi quyền
        if not member or member.status != "ACTIVE":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Không tìm thấy thành viên này trong căn nhà.",
            )

        # Nếu là chủ nhà (Owner), luôn giữ toàn quyền
        if member.user_id == house.owner_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Không thể giới hạn quyền hạn của Chủ sở hữu căn nhà.",
            )

        update_data = obj_in.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            if value is not None and hasattr(member, field):
                setattr(member, field, value)

        await db.flush()
        await db.refresh(member)
        return (await self.get_member_by_id(db, house.id, member.id)) or member

    async def remove_member(
        self,
        db: AsyncSession,
        house: House,
        member_id: UUID,
    ) -> bool:
        """Xóa thành viên khỏi căn nhà. Không thể xóa Chủ sở hữu."""
        member = await self.get_member_by_id(db, house_id=house.id, member_id=member_id)
        # Trả về lỗi HTTP 404 Not Found khi không tìm thấy bản ghi thành viên cần xóa khỏi căn nhà
        if not member:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Không tìm thấy thành viên cần xóa.",
            )

        # Chặn xóa chủ sở hữu căn nhà bằng lỗi HTTP 400 nhằm bảo vệ quyền quản trị cao nhất
        if member.user_id == house.owner_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Không thể xóa Chủ sở hữu khỏi căn nhà.",
            )

        await db.delete(member)
        await db.flush()
        return True

    async def get_user_permissions(
        self,
        db: AsyncSession,
        house: House,
        user: User,
    ) -> dict:
        """
        Kiểm tra quyền hạn thực tế của user trong căn nhà:
        - Admin hoặc Chủ sở hữu: Toàn quyền (True trên mọi hành động)
        - Thành viên: Theo cờ boolean được cấp trong bảng house_members
        """
        if user.role == "admin" or house.owner_id == user.id:
            return {
                "house_id": house.id,
                "user_id": user.id,
                "is_owner": True,
                "role_in_house": "OWNER",
                "can_view_health": True,
                "can_view_camera": True,
                "can_handle_emergency": True,
                "can_manage_devices": True,
                "can_manage_records": True,
            }

        member = await self.get_member_by_user(db, house_id=house.id, user_id=user.id)
        if not member or getattr(member, "status", "ACTIVE") != "ACTIVE":
            return {
                "house_id": house.id,
                "user_id": user.id,
                "is_owner": False,
                "role_in_house": "NONE",
                "can_view_health": False,
                "can_view_camera": False,
                "can_handle_emergency": False,
                "can_manage_devices": False,
                "can_manage_records": False,
            }

        return {
            "house_id": house.id,
            "user_id": user.id,
            "is_owner": False,
            "role_in_house": member.role_in_house,
            "can_view_health": member.can_view_health,
            "can_view_camera": member.can_view_camera,
            "can_handle_emergency": member.can_handle_emergency,
            "can_manage_devices": member.can_manage_devices,
            "can_manage_records": member.can_manage_records,
        }


crud_house = CRUDHouse()
