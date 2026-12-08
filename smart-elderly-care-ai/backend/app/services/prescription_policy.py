"""
prescription_policy.py – Chỉ BÁC SĨ đang phụ trách bệnh nhân mới được thêm / sửa / xóa đơn thuốc.
Chủ nhà, người nhà, người chăm sóc chỉ được xem (đơn thuốc là chỉ định y khoa).
"""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.elderly_profile import ElderlyProfile
from app.models.house import HouseMember

FAMILY_VIEW_ONLY_DETAIL = "Chỉ bác sĩ phụ trách mới được thêm, sửa hoặc xóa đơn thuốc. Người nhà chỉ được xem."
NOT_ASSIGNED_DETAIL = "Bạn không phải bác sĩ phụ trách bệnh nhân này nên không thể thay đổi đơn thuốc."


# Kiểm tra vai trò người dùng có phải là bác sĩ kê đơn không.
def is_prescriber_role(role) -> bool:
    return str(role or "").lower() == "doctor"


async def _get_patient_and_membership(
    db: AsyncSession, user, elderly_id: str
) -> tuple[uuid.UUID, ElderlyProfile, object, object]:
    """Kiểm tra UUID bệnh nhân, tìm hồ sơ và tư cách thành viên trong căn nhà."""
    # Chặn truy cập với mã HTTP 401 nếu người dùng chưa đăng nhập khi tra cứu bệnh nhân
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Chưa xác thực.")
    # Chuyển đổi elderly_id sang UUID và trả về lỗi HTTP 400 nếu định dạng ID không hợp lệ
    try:
        patient_uuid = uuid.UUID(str(elderly_id))
    except (ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID bệnh nhân không hợp lệ.")
    profile = await db.get(ElderlyProfile, patient_uuid)
    # Trả về lỗi HTTP 404 nếu không tìm thấy hồ sơ người cao tuổi tương ứng trong database
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Không tìm thấy hồ sơ người cao tuổi.")
    from app.models.house import House

    house = await db.get(House, profile.house_id) if getattr(profile, "house_id", None) else None
    member = (
        await db.execute(
            select(HouseMember).where(
                HouseMember.house_id == profile.house_id,
                HouseMember.user_id == user.id,
                HouseMember.status == "ACTIVE",
            )
        )
    ).scalar_one_or_none()
    return patient_uuid, profile, house, member


async def ensure_can_edit_prescriptions(db: AsyncSession, user, elderly_id: str) -> uuid.UUID:
    """Trả về UUID bệnh nhân nếu người dùng là bác sĩ thuộc nhà của bệnh nhân; ngược lại 403/404."""
    # Trả về HTTP 401 nếu người dùng chưa xác thực trước khi kiểm tra quyền sửa đơn thuốc
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Chưa xác thực.")
    # Chặn bằng HTTP 403 đối với người nhà hoặc vai trò không phải bác sĩ kê đơn thuốc
    if not is_prescriber_role(getattr(user, "role", None)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=FAMILY_VIEW_ONLY_DETAIL)
    patient_uuid, _, _, member = await _get_patient_and_membership(db, user, elderly_id)
    # Trả về HTTP 403 nếu người thao tác không phải admin và không thuộc nhà của bệnh nhân
    if (getattr(user, "role", "") or "").lower() != "admin" and not member:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NOT_ASSIGNED_DETAIL)
    return patient_uuid


async def ensure_can_access_patient(
    db: AsyncSession,
    user,
    elderly_id: str,
    require_manage_records: bool = False,
) -> uuid.UUID:
    """Cho phép admin, chủ nhà hoặc thành viên ACTIVE trong nhà truy cập hồ sơ bệnh nhân."""
    patient_uuid, _, house, member = await _get_patient_and_membership(db, user, elderly_id)
    if (getattr(user, "role", "") or "").lower() == "admin":
        return patient_uuid
    # Cho phép chủ sở hữu căn nhà truy cập trực tiếp hồ sơ bệnh nhân mà không cần kiểm tra bản ghi thành viên.
    if house is not None and getattr(house, "owner_id", None) == user.id:
        return patient_uuid
    # Chặn người dùng không phải thành viên ACTIVE của căn nhà truy cập hồ sơ bệnh nhân bằng lỗi HTTP 403.
    if not member:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bạn không có quyền truy cập hồ sơ bệnh nhân này.",
        )
    # Kiểm tra quyền quản lý hồ sơ của thành viên khi thao tác yêu cầu quyền chỉnh sửa hoặc quản lý lịch.
    if require_manage_records:
        role_in_house = (getattr(member, "role_in_house", "") or "").upper()
        # Từ chối bằng lỗi HTTP 403 nếu thành viên chưa được cấp quyền quản lý hoặc không giữ vai trò OWNER, CAREGIVER, DOCTOR.
        if not (getattr(member, "can_manage_records", False) or role_in_house in ("OWNER", "CAREGIVER", "DOCTOR")):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Tài khoản Thành viên chưa được cấp quyền quản lý lịch.",
            )
    return patient_uuid


async def resolve_accessible_patient_id(
    db: AsyncSession,
    user,
    patient_id: str | None,
    require_manage_records: bool = False,
) -> uuid.UUID | None:
    """Xác thực patient_id được truyền hoặc chọn hồ sơ đầu tiên trong nhà của user."""
    # Chặn yêu cầu chưa xác thực bằng lỗi HTTP 401 trước khi phân giải mã bệnh nhân truy cập được.
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Chưa xác thực.")
    raw = str(patient_id).strip() if patient_id is not None else ""
    if raw:
        return await ensure_can_access_patient(db, user, raw, require_manage_records=require_manage_records)

    from sqlalchemy import or_
    from app.models.house import House

    member_filter = (
        (HouseMember.user_id == user.id)
        & (HouseMember.status == "ACTIVE")
    )
    house_ids_res = await db.execute(
        select(House.id)
        .outerjoin(HouseMember, HouseMember.house_id == House.id)
        .where(or_(House.owner_id == user.id, member_filter))
    )
    house_ids = list({hid for hid in house_ids_res.scalars().all() if hid is not None})
    if not house_ids:
        return None
    first_pid = (
        await db.execute(
            select(ElderlyProfile.id)
            .where(ElderlyProfile.house_id.in_(house_ids))
            .order_by(ElderlyProfile.created_at.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if first_pid and require_manage_records:
        return await ensure_can_access_patient(db, user, str(first_pid), require_manage_records=True)
    return first_pid


async def family_added_map(db: AsyncSession, prescriptions) -> dict:
    """
    {rx_id: True} cho các đơn được tạo bởi tài khoản KHÔNG phải bác sĩ (dữ liệu cũ, trước khi khóa quyền).
    Đơn không có doctor_id (dữ liệu demo) coi như của bác sĩ.
    """
    from app.models.user import User

    creator_ids = {rx.doctor_id for rx in prescriptions if getattr(rx, "doctor_id", None)}
    if not creator_ids:
        return {}
    rows = (await db.execute(select(User.id, User.role).where(User.id.in_(list(creator_ids))))).all()
    roles = {uid: role for uid, role in rows}
    return {
        str(rx.id): True
        for rx in prescriptions
        if getattr(rx, "doctor_id", None) in roles and not is_prescriber_role(roles[rx.doctor_id])
    }
