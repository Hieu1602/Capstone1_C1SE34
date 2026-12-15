"""
TỔNG QUAN FILE: device_kits.py (services)
- Vai trò: Kích hoạt bộ thiết bị bằng mã vạch (mỗi mã một chủ nhà), gỡ bộ để mã dùng lại, và cất riêng dữ liệu chủ cũ.
- Ai gọi / Nơi sử dụng: `devices.py`, `camera.py`, luồng xóa tài khoản/giải tán nhà, `crud/vital/ingestion.py`.
- Luồng dữ liệu: gỡ = chép dữ liệu sang `device_archive_rows` -> xóa `devices` (kéo theo lịch sử) -> bỏ `house_id` của bộ;
  kích hoạt = chiếm bộ bằng UPDATE nguyên tử -> tạo lại `devices` trong nhà của người quét.
"""
import logging
import uuid
from datetime import datetime, timezone
from typing import Iterable, Optional

from sqlalchemy import delete, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.crud_house import crud_house
from app.models.device import Device
from app.models.device_config import DeviceConfig
from app.models.device_kit import DeviceArchive, DeviceKit
from app.models.house import House
from app.models.user import User
from app.schemas.house import HouseCreate

logger = logging.getLogger(__name__)

# Bảng lịch sử gắn với thiết bị, và hồ sơ người được chăm sóc gắn với nhà. Tên cố định, không lấy từ người dùng.
_DEVICE_TABLES = {
    "devices": "t.id",
    "device_configs": "t.device_id",
    "vital_signs": "t.device_id",
    "incidents": "t.device_id",
    "camera_recordings": "t.device_id",
}
_HOUSE_TABLES = {
    "houses": "t.id = :house",
    "elderly_profiles": "t.house_id = :house",
    "appointments": "t.house_id = :house OR t.patient_id IN (SELECT id FROM elderly_profiles WHERE house_id = :house)",
    "prescriptions": "t.patient_id IN (SELECT id FROM elderly_profiles WHERE house_id = :house)",
}


class KitError(Exception):
    """Từ chối kích hoạt; `status` là mã HTTP để endpoint trả về nguyên thông báo."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def normalize_code(code: str) -> str:
    """Chuẩn hóa mã vạch giống app để so khớp không phân biệt hoa thường."""
    return (code or "").strip().upper()


async def find_kit(db: AsyncSession, device_code: Optional[str]) -> Optional[DeviceKit]:
    """Tìm bộ chứa thiết bị theo mã vạch của bộ, mã phần cứng hoặc UUID của một thiết bị bên trong."""
    if not device_code:
        return None
    raw = str(device_code).strip()
    res = await db.execute(select(DeviceKit).where(or_(
        DeviceKit.code == raw.upper(),
        DeviceKit.members.contains([{"device_id": raw}]),
        DeviceKit.members.contains([{"id": raw.lower()}]),
    )).limit(1))
    return res.scalar_one_or_none()


async def archive_devices(db: AsyncSession, devices: Iterable[Device], reason: str, house: Optional[House] = None) -> None:
    """
    Cất riêng dữ liệu rồi xóa các thiết bị; bộ liên quan trở về trạng thái chưa có chủ. Không commit.

    - house: truyền vào khi cả nhà sắp bị xóa, để cất luôn hồ sơ người cao tuổi, lịch khám và đơn thuốc.
    """
    devices = list(devices)
    ids = [d.id for d in devices]
    if not ids and house is None:
        return
    former_house = house.id if house else devices[0].house_id
    former_owner = house.owner_id if house else devices[0].owner_id
    archive = DeviceArchive(former_owner_id=former_owner, former_house_id=former_house, reason=reason)
    db.add(archive)
    await db.flush()
    copy = "INSERT INTO device_archive_rows (archive_id, table_name, data) SELECT :archive, '{0}', to_jsonb(t) FROM {0} t WHERE {1}"
    if ids:
        for table, column in _DEVICE_TABLES.items():
            await db.execute(text(copy.format(table, f"{column} = ANY(:ids)")), {"archive": archive.id, "ids": ids})
    if house is not None:
        for table, condition in _HOUSE_TABLES.items():
            await db.execute(text(copy.format(table, condition)), {"archive": archive.id, "house": house.id})
    if ids:
        for device in devices:
            kit = await find_kit(db, str(device.id))
            if kit:
                await db.execute(update(DeviceKit).where(DeviceKit.id == kit.id).values(house_id=None, claimed_at=None))
        await db.execute(delete(Device).where(Device.id.in_(ids)).execution_options(synchronize_session="fetch"))
        await forget_cached_vitals(*ids, *(d.device_id for d in devices))


async def archive_house(db: AsyncSession, house: House, reason: str) -> None:
    """Cất toàn bộ dữ liệu của căn nhà sắp xóa và gỡ các thiết bị trong nhà."""
    devices = (await db.execute(select(Device).where(Device.house_id == house.id))).scalars().all()
    await archive_devices(db, devices, reason, house=house)


async def archive_user(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Cất dữ liệu và giải phóng mã vạch trước khi xóa tài khoản (tự xóa hoặc quản trị viên xóa). Không commit."""
    for house in (await db.execute(select(House).where(House.owner_id == user_id))).scalars().all():
        await archive_house(db, house, "ACCOUNT_DELETED")
    # Nhà đã chuyển cho người khác nhưng thiết bị còn ghi tên chủ cũ: trả về đúng chủ, không gỡ của họ.
    owner = select(House.owner_id).where(House.id == Device.house_id).scalar_subquery()
    await db.execute(update(Device).where(Device.owner_id == user_id, Device.house_id.is_not(None))
                     .values(owner_id=owner).execution_options(synchronize_session=False))
    personal = (await db.execute(select(Device).where(Device.owner_id == user_id))).scalars().all()
    await archive_devices(db, personal, "ACCOUNT_DELETED")


async def forget_cached_vitals(*keys) -> None:
    """Xóa sinh hiệu cuối còn trong Redis (giữ tới 24 giờ, khóa theo UUID hoặc mã thiết bị) của chủ cũ."""
    from app.services.redis import redis_service

    for key in keys:
        try:
            await redis_service.delete_key(f"device:{key}:vitals")
        except Exception as exc:
            logger.warning("[DeviceKit] Không xóa được cache sinh hiệu %s: %s", key, exc)


async def release(db: AsyncSession, device: Device, reason: str = "DEVICE_REMOVED") -> list[uuid.UUID]:
    """Gỡ thiết bị; nếu nằm trong một bộ thì gỡ cả bộ. Trả về UUID các thiết bị đã gỡ."""
    kit = await find_kit(db, str(device.id))
    devices = [device]
    if kit:
        member_ids = [uuid.UUID(m["id"]) for m in kit.members]
        devices = list((await db.execute(select(Device).where(Device.id.in_(member_ids)))).scalars().all())
    ids = [d.id for d in devices]
    await archive_devices(db, devices, reason)
    return ids


async def _house_for(db: AsyncSession, user: User) -> House:
    """Nhà nhận bộ: nhà mình làm chủ -> nhà mình được quyền quản lý thiết bị -> tạo nhà mới."""
    owned = await crud_house.get_by_owner(db, user.id)
    if owned:
        return owned[0]
    for house in await crud_house.get_user_houses(db, user.id):
        if (await crud_house.get_user_permissions(db, house, user)).get("can_manage_devices"):
            return house
    house = await crud_house.create(db, owner_id=user.id, obj_in=HouseCreate(name="Nhà của tôi"))
    if user.role in ("member", "caregiver", "user"):
        user.role = "owner"
    return house


async def claim(db: AsyncSession, code: str, user: User) -> tuple[DeviceKit, House]:
    """Kích hoạt bộ bằng mã vạch cho nhà của `user`. Ném `KitError` nếu không được; không commit."""
    if user.role == "doctor":
        raise KitError(403, "Tài khoản bác sĩ không thể kích hoạt bộ thiết bị.")
    kit = (await db.execute(select(DeviceKit).where(DeviceKit.code == normalize_code(code)))).scalar_one_or_none()
    if kit is None:
        raise KitError(404, "Mã này không thuộc bộ thiết bị nào.")
    taken = KitError(409, "Bộ thiết bị đã được kích hoạt. Nếu bạn là người nhà, hãy nhờ chủ nhà mời vào nhà.")
    if kit.house_id is not None:
        house = await db.get(House, kit.house_id)
        if house and house.owner_id == user.id:
            raise KitError(409, "Bộ thiết bị này đã có trong nhà của bạn.")
        raise taken

    house = await _house_for(db, user)
    now = datetime.now(timezone.utc)
    # UPDATE có điều kiện: hai người quét cùng lúc thì chỉ một người thắng.
    won = await db.execute(update(DeviceKit).where(DeviceKit.id == kit.id, DeviceKit.house_id.is_(None))
                           .values(house_id=house.id, claimed_at=now).execution_options(synchronize_session=False))
    if won.rowcount != 1:
        raise taken

    ids = [uuid.UUID(m["id"]) for m in kit.members]
    codes = [m["device_id"] for m in kit.members]
    leftovers = (await db.execute(select(Device).where(or_(Device.id.in_(ids), Device.device_id.in_(codes))))).scalars().all()
    # Thiết bị đang nằm trong một nhà (đăng ký lẻ trước đây): không được lấy của người ta.
    if any(d.house_id is not None for d in leftovers):
        raise taken
    if leftovers:
        stale = [d.id for d in leftovers]
        await db.execute(delete(Device).where(Device.id.in_(stale)).execution_options(synchronize_session="fetch"))

    for member in kit.members:
        device = Device(
            id=uuid.UUID(member["id"]), device_id=member["device_id"], name=member["name"],
            device_type=member["device_type"], sub_title=member.get("sub_title"), mac_address=member.get("mac_address"),
            status_text="Đang chờ kết nối", is_online=False,
            owner_id=house.owner_id, house_id=house.id, history_from=now,
        )
        db.add(device)
        await db.flush()
        db.add(DeviceConfig(device_id=device.id, stream_url=member.get("stream_url")))
    await db.flush()
    await db.refresh(kit)
    return kit, house


async def create_kit(db: AsyncSession, code: str, name: str, members: list[dict]) -> DeviceKit:
    """
    Khai báo bộ thiết bị. Thiết bị đã đăng ký thì giữ nguyên UUID và dữ liệu; bộ nhận luôn chủ hiện tại.
    Thiết bị chưa có thì được tạo vào nhà đó (hoặc chỉ ghi vào `members` nếu bộ chưa có chủ). Không commit.
    """
    code = normalize_code(code)
    if await find_kit(db, code):
        raise KitError(409, "Mã vạch này đã thuộc một bộ khác.")
    existing: dict[str, Device] = {}
    for member in members:
        if await find_kit(db, member["device_id"]):
            raise KitError(409, f"Thiết bị {member['device_id']} đã thuộc một bộ khác.")
        device = (await db.execute(select(Device).where(Device.device_id == member["device_id"]))).scalar_one_or_none()
        if device:
            existing[member["device_id"]] = device
    houses = {d.house_id for d in existing.values()}
    if len(houses) > 1 or houses == {None}:
        raise KitError(409, "Các thiết bị đang thuộc những nhà khác nhau hoặc chưa gán nhà.")
    house = await db.get(House, next(iter(houses))) if houses else None

    snapshot = []
    for member in members:
        device = existing.get(member["device_id"])
        if device is None and house is not None:
            device = Device(id=uuid.uuid4(), owner_id=house.owner_id, house_id=house.id, status_text="Đang chờ kết nối",
                            **{k: member.get(k) for k in ("device_id", "name", "device_type", "sub_title", "mac_address")})
            db.add(device)
            await db.flush()
            db.add(DeviceConfig(device_id=device.id, stream_url=member.get("stream_url")))
        stream_url = member.get("stream_url")
        if device is not None and stream_url is None:
            stream_url = (await db.execute(select(DeviceConfig.stream_url).where(DeviceConfig.device_id == device.id))).scalar()
        source = device if device is not None else None
        snapshot.append({
            "id": str(source.id if source is not None else uuid.uuid4()),
            "device_id": member["device_id"],
            "stream_url": stream_url,
            **{k: (getattr(source, k) if source is not None else member.get(k))
               for k in ("name", "device_type", "sub_title", "mac_address")},
        })
    kit = DeviceKit(code=code, name=name, members=snapshot, house_id=house.id if house else None,
                    claimed_at=func.now() if house else None)
    db.add(kit)
    await db.flush()
    return kit
