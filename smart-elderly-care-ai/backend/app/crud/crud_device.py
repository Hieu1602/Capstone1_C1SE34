"""
TỔNG QUAN FILE: crud_device.py (crud)
- Vai trò: Tầng truy xuất dữ liệu (CRUD Repository) cho thiết bị IoT (`Device`) và cấu hình ngưỡng đi kèm (`DeviceConfig`).
- Ai gọi / Nơi sử dụng: Các REST endpoint quản lý thiết bị (`devices.py`), giám sát hệ thống và dịch vụ xử lý heartbeat từ Edge Hub/BLE.
- Luồng dữ liệu: Tra cứu thiết bị theo UUID/`device_id`/địa chỉ MAC (nạp sẵn quan hệ house/group/config/elderly) -> lọc theo quyền nhà & quyền xem camera -> tạo mới/cập nhật cấu hình/cập nhật heartbeat.
"""

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Union
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.device import Device
from app.models.device_config import DeviceConfig
from app.models.house import HouseMember
from app.schemas.device import (
    DeviceConfigBase,
    DeviceConfigUpdate,
    DeviceCreate,
    DeviceUpdate,
)

# Cấu hình nạp quan hệ liên kết mặc định cho Device (DRY)
DEVICE_EAGER_LOADS = (
    selectinload(Device.config),
    selectinload(Device.group),
    selectinload(Device.house),
    selectinload(Device.elderly),
)


def _apply_device_filters(
    query,
    house_id: Optional[UUID] = None,
    device_type: Optional[str] = None,
    group_id: Optional[UUID] = None,
    is_online: Optional[bool] = None,
):
    """Áp dụng các bộ lọc động cho truy vấn thiết bị (Tách logic lặp lại từ lần 3 - Rule DRY)."""
    if house_id is not None:
        query = query.where(Device.house_id == house_id)
    if device_type is not None:
        query = query.where(Device.device_type == device_type.upper())
    if group_id is not None:
        query = query.where(Device.group_id == group_id)
    if is_online is not None:
        query = query.where(Device.is_online == is_online)
    return query


class CRUDDevice:
    """Lớp đóng gói toàn bộ thao tác truy vấn, lọc phân quyền và cập nhật thiết bị IoT cùng cấu hình ngưỡng."""

    async def get_by_id(
        self, db: AsyncSession, id: UUID
    ) -> Optional[Device]:
        """Truy vấn một thiết bị theo UUID khóa chính và nạp sẵn `config`, `group`, `house`, `elderly`."""
        result = await db.execute(
            select(Device).options(*DEVICE_EAGER_LOADS).where(Device.id == id)
        )
        return result.scalar_one_or_none()

    async def get_by_device_id(
        self, db: AsyncSession, device_id: str
    ) -> Optional[Device]:
        """Truy vấn thiết bị theo mã chuỗi định danh (`device_id`) kèm nạp sẵn các quan hệ liên quan."""
        result = await db.execute(
            select(Device).options(*DEVICE_EAGER_LOADS).where(Device.device_id == device_id)
        )
        return result.scalar_one_or_none()

    async def get_by_device_id_or_mac(
        self, db: AsyncSession, device_id: str, mac_address: Optional[str] = None
    ) -> Optional[Device]:
        """Tra cứu thiết bị theo device_id hoặc đối soát chéo theo địa chỉ MAC."""
        conditions = [Device.device_id == device_id]
        if mac_address:
            clean_mac = mac_address.replace(":", "").replace("-", "").upper()
            conditions.append(Device.mac_address == mac_address)
            conditions.append(Device.device_id == f"CAM_MAC_{clean_mac}")
            if len(clean_mac) == 12:
                formatted_colon = ":".join(clean_mac[i:i+2] for i in range(0, 12, 2))
                formatted_dash = "-".join(clean_mac[i:i+2] for i in range(0, 12, 2))
                conditions.append(Device.mac_address == formatted_colon)
                conditions.append(Device.mac_address == formatted_dash)

        if device_id.startswith("CAM_MAC_"):
            raw_mac = device_id.replace("CAM_MAC_", "").replace(":", "").replace("-", "").upper()
            conditions.append(Device.mac_address == raw_mac)
            if len(raw_mac) == 12:
                formatted_colon = ":".join(raw_mac[i:i+2] for i in range(0, 12, 2))
                formatted_dash = "-".join(raw_mac[i:i+2] for i in range(0, 12, 2))
                conditions.append(Device.mac_address == formatted_colon)
                conditions.append(Device.mac_address == formatted_dash)

        result = await db.execute(
            select(Device).options(*DEVICE_EAGER_LOADS).where(or_(*conditions))
        )
        return result.scalar_one_or_none()

    async def get_by_id_or_device_id(
        self, db: AsyncSession, id_or_device_id: str
    ) -> Optional[Device]:
        """
        Tìm kiếm thiết bị linh hoạt theo UUID hoặc mã định danh chuỗi (SECA_001, BLE_BAND_001).
        """
        # Thử tra cứu thiết bị theo UUID khóa chính và fallback tìm theo mã device_id chuỗi nếu ép kiểu lỗi
        try:
            device = await self.get_by_id(db, UUID(id_or_device_id))
            if device:
                return device
        except (ValueError, TypeError):
            pass
        return await self.get_by_device_id(db, id_or_device_id)

    async def get_by_owner(
        self,
        db: AsyncSession,
        owner_id: UUID,
        house_id: Optional[UUID] = None,
        device_type: Optional[str] = None,
        group_id: Optional[UUID] = None,
        is_online: Optional[bool] = None,
    ) -> List[Device]:
        """
        Lấy danh sách thiết bị có hỗ trợ lọc linh hoạt theo loại thiết bị, nhóm phòng và trạng thái online.
        """
        query = select(Device).options(*DEVICE_EAGER_LOADS).where(Device.owner_id == owner_id)
        query = _apply_device_filters(query, house_id, device_type, group_id, is_online)
        result = await db.execute(query.order_by(Device.created_at.asc()))
        return list(result.scalars().all())

    async def get_all(
        self,
        db: AsyncSession,
        house_id: Optional[UUID] = None,
        device_type: Optional[str] = None,
        group_id: Optional[UUID] = None,
        is_online: Optional[bool] = None,
    ) -> List[Device]:
        """Lấy toàn bộ thiết bị trong toàn hệ thống (dành cho Admin)."""
        query = select(Device).options(*DEVICE_EAGER_LOADS)
        query = _apply_device_filters(query, house_id, device_type, group_id, is_online)
        result = await db.execute(query.order_by(Device.created_at.asc()))
        return list(result.scalars().all())

    async def get_by_user(
        self,
        db: AsyncSession,
        user_id: UUID,
        is_admin: bool = False,
        house_id: Optional[UUID] = None,
        device_type: Optional[str] = None,
        group_id: Optional[UUID] = None,
        is_online: Optional[bool] = None,
    ) -> List[Device]:
        """
        Lấy danh sách thiết bị:
        - Admin: lấy toàn bộ thiết bị trong hệ thống.
        - User / Caregiver / Doctor: lấy các thiết bị do user sở hữu HOẶC thuộc các căn nhà user là thành viên.
        """
        if is_admin:
            return await self.get_all(
                db,
                house_id=house_id,
                device_type=device_type,
                group_id=group_id,
                is_online=is_online,
            )

        from app.models.device import DeviceType

        # Căn nhà có quyền xem camera & các căn nhà là thành viên chung (đã kích hoạt)
        camera_allowed_houses = select(HouseMember.house_id).where(
            HouseMember.user_id == user_id,
            HouseMember.can_view_camera == True,
            HouseMember.status == "ACTIVE",
        )
        member_houses_subq = select(HouseMember.house_id).where(
            HouseMember.user_id == user_id,
            HouseMember.status == "ACTIVE",
        )
        query = (
            select(Device)
            .options(*DEVICE_EAGER_LOADS)
            .where(
                or_(
                    Device.owner_id == user_id,
                    and_(
                        Device.device_type == DeviceType.CAMERA,
                        Device.house_id.in_(camera_allowed_houses),
                    ),
                    and_(
                        Device.device_type != DeviceType.CAMERA,
                        Device.house_id.in_(member_houses_subq),
                    ),
                )
            )
        )
        query = _apply_device_filters(query, house_id, device_type, group_id, is_online)
        result = await db.execute(query.order_by(Device.created_at.asc()))
        return list(result.scalars().all())

    async def create(
        self, db: AsyncSession, owner_id: UUID, obj_in: DeviceCreate
    ) -> Device:
        """
        Đăng ký thiết bị mới và tự động tạo cấu hình mặc định (DeviceConfig).
        """
        data = obj_in.model_dump(exclude={"config"})
        device = Device(
            owner_id=owner_id,
            **data,
        )
        db.add(device)
        await db.flush()
        await db.refresh(device)

        # Tạo DeviceConfig
        config_data = obj_in.config.model_dump() if obj_in.config else {}
        config = DeviceConfig(
            device_id=device.id,
            **config_data,
        )
        db.add(config)
        await db.flush()

        return await self.get_by_id(db, device.id)  # type: ignore

    async def update(
        self, db: AsyncSession, device: Device, obj_in: DeviceUpdate
    ) -> Device:
        """Cập nhật các trường thông tin được phép thay đổi của `device` vào CSDL và tải lại bản ghi đầy đủ."""
        update_data = obj_in.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(device, field, value)
        await db.flush()
        await db.commit()
        refreshed = await self.get_by_id(db, device.id)
        return refreshed or device

    async def update_config(
        self,
        db: AsyncSession,
        device: Device,
        config_in: Union[DeviceConfigBase, DeviceConfigUpdate, Dict[str, Any]],
    ) -> DeviceConfig:
        """Cập nhật cấu hình ngưỡng cảnh báo cho `device` (hoặc tự tạo bản ghi `DeviceConfig` mới nếu thiết bị chưa có)."""
        config = device.config
        if not config:
            config = DeviceConfig(device_id=device.id)
            db.add(config)
            await db.flush()

        if isinstance(config_in, dict):
            update_data = config_in
        else:
            update_data = config_in.model_dump(exclude_unset=True)

        for field, value in update_data.items():
            if hasattr(config, field):
                setattr(config, field, value)

        await db.flush()
        await db.refresh(config)
        return config

    async def delete(
        self, db: AsyncSession, db_obj: Device
    ) -> None:
        """Xóa một bản ghi thiết bị `db_obj` khỏi cơ sở dữ liệu."""
        await db.delete(db_obj)
        await db.flush()

    async def update_heartbeat(
        self,
        db: AsyncSession,
        device_id: str,
        battery_level: Optional[int] = None,
        status_text: Optional[str] = None,
    ) -> None:
        """Cập nhật trạng thái trực tuyến (`is_online=True`), thời điểm heartbeat, mức pin và thông điệp trạng thái cho thiết bị."""
        device = await self.get_by_device_id(db, device_id)
        if device:
            device.is_online = True
            device.last_heartbeat = datetime.now(timezone.utc)
            if battery_level is not None:
                device.battery_level = battery_level
            if status_text is not None:
                device.status_text = status_text
            await db.flush()


crud_device = CRUDDevice()
