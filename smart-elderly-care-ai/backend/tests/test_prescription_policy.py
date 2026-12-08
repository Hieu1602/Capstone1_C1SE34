# Bộ kiểm thử phân quyền chỉnh sửa và truy cập đơn thuốc theo vai trò bác sĩ, chủ nhà và thành viên.
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services.prescription_policy import ensure_can_edit_prescriptions


# Kiểm tra người dùng không phải bác sĩ bị chặn quyền sửa đơn thuốc với lỗi 403.
@pytest.mark.parametrize("role", ["owner", "member", "caregiver", "admin"])
def test_non_doctors_cannot_edit_prescriptions(role):
    # Bị chặn ngay ở bước kiểm tra vai trò, trước khi chạm database
    with pytest.raises(HTTPException) as exc:
        asyncio.run(ensure_can_edit_prescriptions(None, SimpleNamespace(role=role, id="u1"), "x"))
    assert exc.value.status_code == 403


# Kiểm tra người dùng chưa đăng nhập bị từ chối quyền sửa đơn thuốc với lỗi 401.
def test_anonymous_cannot_edit_prescriptions():
    with pytest.raises(HTTPException) as exc:
        asyncio.run(ensure_can_edit_prescriptions(None, None, "x"))
    assert exc.value.status_code == 401


# Kiểm tra bác sĩ không thuộc gia đình của bệnh nhân bị chặn sửa đơn thuốc với lỗi 403.
@pytest.mark.asyncio
async def test_cross_house_doctor_cannot_edit_prescriptions():
    import uuid
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.services.prescription_policy import ensure_can_edit_prescriptions

    # Lớp DB giả lập hồ sơ bệnh nhân thuộc nhà khác nhưng người dùng không phải thành viên của nhà đó.
    class EmptyMemberDB:
        # Trả về hồ sơ người cao tuổi giả lập theo khóa chính khi kiểm thử trường hợp bác sĩ ngoài nhà.
        async def get(self, model, key):
            if getattr(model, "__name__", "") == "ElderlyProfile":
                return SimpleNamespace(id=key, house_id=uuid.uuid4())
            return None

        # Trả về kết quả truy vấn rỗng để giả lập người dùng không thuộc hộ gia đình nhằm kiểm tra lỗi 403.
        async def execute(self, stmt):
            return SimpleNamespace(scalar_one_or_none=lambda: None)

    doc = SimpleNamespace(id=uuid.uuid4(), role="doctor")
    with pytest.raises(HTTPException) as exc:
        await ensure_can_edit_prescriptions(EmptyMemberDB(), doc, str(uuid.uuid4()))
    assert exc.value.status_code == 403


# Kiểm tra phân quyền xem hồ sơ, yêu cầu quyền quản lý hồ sơ và chặn người ngoài nhà.
@pytest.mark.asyncio
async def test_house_member_access_and_manage_records_gate():
    import uuid
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.services.prescription_policy import ensure_can_access_patient

    house_id = uuid.uuid4()
    patient_id = uuid.uuid4()
    owner_id = uuid.uuid4()

    # Lớp DB giả lập trả về hồ sơ bệnh nhân, thông tin nhà và quyền thành viên tương ứng để kiểm thử.
    class HouseDB:
        # Lưu đối tượng thành viên giả lập vào DB kiểm thử để mô phỏng các mức quyền khác nhau trong nhà.
        def __init__(self, member_obj):
            self.member_obj = member_obj

        # Tra cứu giả lập bản ghi ElderlyProfile hoặc House theo tên model phục vụ kiểm thử phân quyền.
        async def get(self, model, key):
            name = getattr(model, "__name__", "")
            if name == "ElderlyProfile":
                return SimpleNamespace(id=patient_id, house_id=house_id)
            if name == "House":
                return SimpleNamespace(id=house_id, owner_id=owner_id)
            return None

        # Trả về đối tượng thành viên đã cấu hình để kiểm tra quyền đọc và chặn chỉnh sửa bằng lỗi 403.
        async def execute(self, stmt):
            return SimpleNamespace(scalar_one_or_none=lambda: self.member_obj)

    view_member = SimpleNamespace(id=uuid.uuid4(), role_in_house="MEMBER", can_manage_records=False)
    view_user = SimpleNamespace(id=uuid.uuid4(), role="member")
    db_view = HouseDB(view_member)

    # Read allowed for active member, manage_records denied with 403
    assert await ensure_can_access_patient(db_view, view_user, str(patient_id)) == patient_id
    with pytest.raises(HTTPException) as exc_manage:
        await ensure_can_access_patient(db_view, view_user, str(patient_id), require_manage_records=True)
    assert exc_manage.value.status_code == 403

    # Outsider denied with 403
    db_outsider = HouseDB(None)
    with pytest.raises(HTTPException) as exc_out:
        await ensure_can_access_patient(db_outsider, view_user, str(patient_id))
    assert exc_out.value.status_code == 403


# Kiểm tra ngăn chặn truy cập IDOR đơn thuốc chéo bệnh nhân và dọn dẹp cache Redis.
@pytest.mark.asyncio
async def test_cross_patient_rx_idor_and_redis_cleanup():
    import json
    import uuid
    from datetime import datetime, timedelta, timezone
    from app.crud.crud_doctor import crud_doctor
    from app.models.prescription import Prescription
    from app.schemas.doctor import PrescriptionUpdate
    from tests.test_e2e_medication_flow import FakeDB, FakeRedis

    fake_db = FakeDB()
    fake_redis = FakeRedis()
    patient_a = uuid.uuid4()
    patient_b = uuid.uuid4()

    rx = Prescription(
        id=uuid.uuid4(),
        patient_id=patient_a,
        medication_name="Panadol",
        dosage="1 viên",
        schedule_times_json=json.dumps(["08:00"]),
        status="ACTIVE",
    )
    fake_db.add(rx)

    vn_today = (datetime.now(timezone.utc) + timedelta(hours=7)).strftime("%Y-%m-%d")
    rkey = f"reminders:{patient_a}:{vn_today}"
    await fake_redis.set(
        rkey,
        json.dumps({
            "medications": [{"id": f"rx-med-{rx.id}-0800", "name": "Panadol", "taken": True}],
            "meals": [],
            "hydrations": [{"id": "hyd-keep", "time": "09:00", "done": False}],
        }),
    )

    # Cross-patient update / toggle / delete must fail cleanly
    assert await crud_doctor.update_prescription_db(fake_db, str(patient_b), str(rx.id), PrescriptionUpdate(dosage="2")) is None
    assert await crud_doctor.toggle_prescription_reminder_db(fake_db, str(patient_b), str(rx.id)) is None
    assert await crud_doctor.delete_prescription_db(fake_db, str(patient_b), str(rx.id), redis=fake_redis) is False

    # Same-patient delete clears rx-med-{rx.id}-* while keeping hydrations intact
    assert await crud_doctor.delete_prescription_db(fake_db, str(patient_a), str(rx.id), redis=fake_redis) is True
    cached = json.loads(await fake_redis.get(rkey))
    assert cached["medications"] == []
    assert len(cached["hydrations"]) == 1
    assert cached["hydrations"][0]["id"] == "hyd-keep"


# Kiểm tra đơn thuốc nhập theo ngày có hiệu lực đến cuối ngày theo múi giờ Việt Nam.
@pytest.mark.asyncio
async def test_date_only_prescription_inclusive_until_end_of_vn_day():
    import uuid
    from datetime import datetime, timedelta, timezone
    from types import SimpleNamespace
    from fastapi import BackgroundTasks
    from app.api.v1.endpoints.mobile.reminders import (
        MedicationItemIn,
        PrescriptionCreateIn,
        create_prescription,
    )
    from tests.test_e2e_medication_flow import FakeDB, FakeRedis

    fake_db = FakeDB()
    fake_redis = FakeRedis()
    patient_id = str(uuid.uuid4())
    doc = SimpleNamespace(id=uuid.uuid4(), full_name="BS. Minh", role="doctor")
    vn_today = (datetime.now(timezone.utc) + timedelta(hours=7)).strftime("%Y-%m-%d")

    payload = PrescriptionCreateIn(
        patient_id=patient_id,
        diagnosis="Cảm cúm",
        start_date=vn_today,
        end_date=vn_today,
        medications=[MedicationItemIn(name="Vitamin C", dose="1 viên", sessions=["EVENING"], time="20:00")],
    )
    res = await create_prescription(
        prescription_in=payload,
        background_tasks=BackgroundTasks(),
        current_user=doc,
        redis=fake_redis,
        db=fake_db,
    )
    assert res["status"] == "success"
    saved = next(iter(fake_db.prescriptions.values()))
    # 23:59:59 VN == 16:59:59 UTC on the same VN calendar day (must NOT expire at 07:00 VN / 00:00 UTC)
    end_vn = saved.end_date.astimezone(timezone(timedelta(hours=7)))
    assert end_vn.hour == 23 and end_vn.minute == 59
