"""
TỔNG QUAN FILE:
- Vai trò: Bộ kiểm thử phân quyền chỉnh sửa đơn thuốc, truy cập hồ sơ bệnh nhân theo hộ gia đình, chống lỗ hổng IDOR chéo bệnh nhân, dọn dẹp cache Redis khi xóa đơn thuốc và xử lý mốc hết hạn theo múi giờ Việt Nam (UTC+7).
- Đối tượng kiểm thử / Mock sử dụng: Kiểm thử `ensure_can_edit_prescriptions`, `ensure_can_access_patient`, `crud_doctor` (`update_prescription_db`, `toggle_prescription_reminder_db`, `delete_prescription_db`) và endpoint `create_prescription`; sử dụng `SimpleNamespace`, lớp DB giả lập nội bộ (`EmptyMemberDB`, `HouseDB`), `FakeDB` và `FakeRedis` (từ `tests.test_e2e_medication_flow`), cùng `BackgroundTasks`.
- Các nhóm test case:
  1. Chặn người không phải bác sĩ (`403`) và người dùng ẩn danh (`401`) sửa đơn thuốc.
  2. Chặn bác sĩ khác nhà (`403`) và kiểm tra phân quyền thành viên trong nhà (`can_manage_records` / người ngoài nhà).
  3. Chống IDOR chéo bệnh nhân khi sửa/bật tắt/xóa đơn thuốc và dọn đúng khóa thuốc trong Redis mà giữ nguyên nhắc uống nước.
  4. Xử lý ngày kết thúc dạng date-only kéo dài tới `23:59:59` giờ Việt Nam.
"""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.services.prescription_policy import ensure_can_edit_prescriptions


@pytest.mark.parametrize("role", ["owner", "member", "caregiver", "admin"])
def test_non_doctors_cannot_edit_prescriptions(role):
    """Kiểm tra người dùng có vai trò không phải bác sĩ bị chặn quyền chỉnh sửa đơn thuốc với mã lỗi 403."""
    # Bị chặn ngay ở bước kiểm tra vai trò, trước khi chạm database.
    with pytest.raises(HTTPException) as exc:
        asyncio.run(ensure_can_edit_prescriptions(None, SimpleNamespace(role=role, id="u1"), "x"))
    # Khẳng định trả về mã 403 (Forbidden).
    assert exc.value.status_code == 403


def test_anonymous_cannot_edit_prescriptions():
    """Kiểm tra người dùng chưa đăng nhập (None) bị từ chối quyền sửa đơn thuốc với mã lỗi 401."""
    # Gọi hàm chính sách với current_user=None.
    with pytest.raises(HTTPException) as exc:
        asyncio.run(ensure_can_edit_prescriptions(None, None, "x"))
    # Khẳng định trả về mã 401 (Unauthorized).
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_cross_house_doctor_cannot_edit_prescriptions():
    """Kiểm tra bác sĩ không thuộc gia đình (house) của bệnh nhân bị chặn sửa đơn thuốc với mã lỗi 403."""
    import uuid
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.services.prescription_policy import ensure_can_edit_prescriptions

    class EmptyMemberDB:
        """Lớp DB giả lập hồ sơ bệnh nhân thuộc một nhà nhưng không có bản ghi thành viên tương ứng."""

        async def get(self, model, key):
            """Trả về hồ sơ `ElderlyProfile` giả lập theo khóa chính khi kiểm thử bác sĩ ngoài nhà."""
            if getattr(model, "__name__", "") == "ElderlyProfile":
                return SimpleNamespace(id=key, house_id=uuid.uuid4())
            return None

        async def execute(self, stmt):
            """Trả về kết quả truy vấn rỗng (None) để mô phỏng bác sĩ không thuộc hộ gia đình."""
            return SimpleNamespace(scalar_one_or_none=lambda: None)

    # Giả lập tài khoản có role='doctor' nhưng không nằm trong nhà của bệnh nhân.
    doc = SimpleNamespace(id=uuid.uuid4(), role="doctor")
    with pytest.raises(HTTPException) as exc:
        await ensure_can_edit_prescriptions(EmptyMemberDB(), doc, str(uuid.uuid4()))
    # Khẳng định bị chặn bằng lỗi 403.
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_house_member_access_and_manage_records_gate():
    """Kiểm tra thành viên bình thường được phép xem hồ sơ, bị chặn thao tác quản lý hồ sơ nếu thiếu quyền và chặn người ngoài nhà."""
    import uuid
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.services.prescription_policy import ensure_can_access_patient

    house_id = uuid.uuid4()
    patient_id = uuid.uuid4()
    owner_id = uuid.uuid4()

    class HouseDB:
        """Lớp DB giả lập trả về thông tin bệnh nhân, căn nhà và bản ghi thành viên tùy theo cấu hình đầu vào."""

        def __init__(self, member_obj):
            """Lưu đối tượng thành viên giả lập để trả về khi truy vấn quyền thành viên trong nhà."""
            self.member_obj = member_obj

        async def get(self, model, key):
            """Tra cứu giả lập bản ghi `ElderlyProfile` hoặc `House` theo tên model."""
            name = getattr(model, "__name__", "")
            if name == "ElderlyProfile":
                return SimpleNamespace(id=patient_id, house_id=house_id)
            if name == "House":
                return SimpleNamespace(id=house_id, owner_id=owner_id)
            return None

        async def execute(self, stmt):
            """Trả về đối tượng thành viên đã cấu hình (hoặc None đối với người ngoài nhà)."""
            return SimpleNamespace(scalar_one_or_none=lambda: self.member_obj)

    # Tạo thành viên chỉ có quyền xem (can_manage_records=False).
    view_member = SimpleNamespace(id=uuid.uuid4(), role_in_house="MEMBER", can_manage_records=False)
    view_user = SimpleNamespace(id=uuid.uuid4(), role="member")
    db_view = HouseDB(view_member)

    # Thành viên đang hoạt động được phép xem hồ sơ, nhưng bị từ chối 403 nếu yêu cầu quyền manage_records.
    assert await ensure_can_access_patient(db_view, view_user, str(patient_id)) == patient_id
    with pytest.raises(HTTPException) as exc_manage:
        await ensure_can_access_patient(db_view, view_user, str(patient_id), require_manage_records=True)
    assert exc_manage.value.status_code == 403

    # Người ngoài nhà (member_obj=None) bị từ chối ngay cả quyền xem với lỗi 403.
    db_outsider = HouseDB(None)
    with pytest.raises(HTTPException) as exc_out:
        await ensure_can_access_patient(db_outsider, view_user, str(patient_id))
    assert exc_out.value.status_code == 403


@pytest.mark.asyncio
async def test_cross_patient_rx_idor_and_redis_cleanup():
    """Kiểm tra ngăn chặn sửa/bật-tắt/xóa đơn thuốc chéo bệnh nhân (IDOR) và dọn sạch mục thuốc trong Redis khi xóa đúng chủ."""
    import json
    import uuid
    from datetime import datetime, timedelta, timezone
    from app.crud.crud_doctor import crud_doctor
    from app.models.prescription import Prescription
    from app.schemas.doctor import PrescriptionUpdate
    from tests.test_e2e_medication_flow import FakeDB, FakeRedis

    # Khởi tạo FakeDB và FakeRedis với một đơn thuốc thuộc về patient_a.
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

    # Nạp sẵn cache nhắc nhở hôm nay (giờ VN) có cả thuốc gắn với đơn rx và nhắc nhở uống nước.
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

    # Thao tác cập nhật / bật-tắt / xóa dùng nhầm patient_b đều phải thất bại an toàn (None / False).
    assert await crud_doctor.update_prescription_db(fake_db, str(patient_b), str(rx.id), PrescriptionUpdate(dosage="2")) is None
    assert await crud_doctor.toggle_prescription_reminder_db(fake_db, str(patient_b), str(rx.id)) is None
    assert await crud_doctor.delete_prescription_db(fake_db, str(patient_b), str(rx.id), redis=fake_redis) is False

    # Xóa đúng patient_a -> thành công, xóa mục rx-med-{rx.id}-* nhưng vẫn giữ nguyên danh sách uống nước (hydrations).
    assert await crud_doctor.delete_prescription_db(fake_db, str(patient_a), str(rx.id), redis=fake_redis) is True
    cached = json.loads(await fake_redis.get(rkey))
    assert cached["medications"] == []
    assert len(cached["hydrations"]) == 1
    assert cached["hydrations"][0]["id"] == "hyd-keep"


@pytest.mark.asyncio
async def test_date_only_prescription_inclusive_until_end_of_vn_day():
    """Kiểm tra đơn thuốc truyền ngày dạng YYYY-MM-DD có hiệu lực trọn vẹn đến 23:59 theo múi giờ Việt Nam."""
    import uuid
    from datetime import datetime, timedelta, timezone
    from types import SimpleNamespace
    from fastapi import BackgroundTasks
    from app.api.rest.endpoints.care.reminders import (
        MedicationItemIn,
        PrescriptionCreateIn,
        create_prescription,
    )
    from tests.test_e2e_medication_flow import FakeDB, FakeRedis

    # Chuẩn bị FakeDB, FakeRedis, bác sĩ và ngày hiện tại theo giờ Việt Nam (UTC+7).
    fake_db = FakeDB()
    fake_redis = FakeRedis()
    patient_id = str(uuid.uuid4())
    doc = SimpleNamespace(id=uuid.uuid4(), full_name="BS. Minh", role="doctor")
    vn_today = (datetime.now(timezone.utc) + timedelta(hours=7)).strftime("%Y-%m-%d")

    # Tạo payload đơn thuốc bắt đầu và kết thúc cùng ngày vn_today với giờ uống buổi tối 20:00.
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
    # Khẳng định tạo đơn thành công và thời điểm end_date khi đổi sang giờ VN đạt 23:59 (không bị hết hạn lúc 07:00 VN / 00:00 UTC).
    assert res["status"] == "success"
    saved = next(iter(fake_db.prescriptions.values()))
    # 23:59:59 VN == 16:59:59 UTC trong cùng ngày dương lịch VN (không được hết hạn lúc 07:00 VN / 00:00 UTC).
    end_vn = saved.end_date.astimezone(timezone(timedelta(hours=7)))
    assert end_vn.hour == 23 and end_vn.minute == 59
