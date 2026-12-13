"""
TỔNG QUAN FILE: test_appointments_audit.py

- Vai trò:
  Bộ kiểm thử kiểm toán độc lập (isolated audit suite, không kết nối AWS DB thật) cho các bản vá
  R3/R4 của luồng Lịch hẹn, Nhắc nhở giọng nói và Đồng bộ sự cố.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Endpoints & Services: `/doctor/appointments`, `/patients/{id}/appointments*`, `/incidents/*`,
    `crud_appointment`, `crud_incident`, `notify_doctor_appointment_confirmed`,
    và `VoiceReminderSchedulerService._get_redis_safe`.
  + Mock sử dụng: `_make_apt` tạo lịch hẹn `SimpleNamespace`, `_build_test_app` dựng FastAPI app cô lập
    với `dependency_overrides` (`get_db`, `get_current_user`, `get_current_user_optional`),
    `AsyncMock`/`MagicMock` giả lập SQLAlchemy `AsyncSession`, WebSocket, FCM, và `warnings.catch_warnings`
    để bắt `RuntimeWarning` từ coroutine bị bỏ quên.

- Các nhóm test case chính:
  1. Chặn thời gian quá khứ (`scheduled_at <= now`) ở cả CRUD lẫn API bác sĩ/bệnh nhân (400).
  2. Ánh xạ nhãn thông báo bác sĩ: ưu tiên `exam_type` hoặc tên tiếng Việt, không lộ mã enum thô `HOME_VISIT`/`CLINIC`.
  3. Chuỗi lịch định kỳ (`created_appointments`): lưu `exam_type`, `instructions`, `created_by` và giữ tương thích trường `id`.
  4. Kiểm soát phân công bác sĩ - hộ gia đình (403 nếu chưa phân công) và guard `doctor_id` cho Admin (400/201).
  5. Đồng bộ sự cố `APPOINTMENT_RESCHEDULED` khi xác nhận lịch và bỏ qua `HOUSE_INVITE_PENDING` / `APPOINTMENT_REQUESTED`.
  6. `VoiceReminderSchedulerService._get_redis_safe()` await sạch sẽ, không phát `RuntimeWarning`.
  7. Endpoint phía bệnh nhân (`/busy-slots` ẩn PII, dời/hủy lịch theo quyền người tạo và RBAC thành viên gia đình),
     cập nhật/hoàn tất lịch đã `CONFIRMED`, điền `elderly_id` khi liệt kê sự cố và lọc nhiễu ở analytics bác sĩ.
"""

from datetime import datetime, timedelta, timezone
import gc
from types import SimpleNamespace
from typing import Any, Optional, cast
from unittest.mock import AsyncMock, MagicMock, patch
import uuid
import warnings

from fastapi import FastAPI
import httpx
import pytest

from app.api.deps import get_current_user, get_current_user_optional
from app.api.rest.api import api_router
from app.core.database import get_db
from app.crud import crud_house
from app.crud.crud_appointment import crud_appointment
from app.crud.crud_incident import crud_incident
from app.models.appointment import Appointment
from app.models.elderly_profile import ElderlyProfile
from app.models.house import House
from app.models.incident import Incident
from app.schemas.appointment import AppointmentCreate, AppointmentUpdate
from app.services.notification.appointment_notify import notify_doctor_appointment_confirmed
from app.services.scheduler.voice_reminder_scheduler import VoiceReminderSchedulerService


# Tạo dữ liệu lịch hẹn giả lập có các trường mở rộng cho bộ kiểm thử
def _make_apt(
    *,
    apt_id: Optional[uuid.UUID] = None,
    doctor_id: Optional[uuid.UUID] = None,
    patient_id: Optional[uuid.UUID] = None,
    house_id: Optional[uuid.UUID] = None,
    created_by: Optional[uuid.UUID] = None,
    visit_type: str = "HOME_VISIT",
    scheduled_at: Optional[datetime] = None,
    duration_minutes: int = 30,
    exam_type: Optional[str] = None,
    instructions: Optional[str] = None,
    clinical_notes: Optional[str] = None,
    status: str = "UPCOMING",
    recurrence_pattern: str = "NONE",
    parent_recurring_id: Optional[uuid.UUID] = None,
    doctor_name: str = "BS. Trần Văn Minh",
):
    """Helper dựng đối tượng lịch hẹn `SimpleNamespace` có đủ các trường mở rộng (`exam_type`, `instructions`, `created_by`)."""
    now = datetime.now(timezone.utc)
    return SimpleNamespace(
        id=apt_id or uuid.uuid4(),
        doctor_id=doctor_id,
        doctor=SimpleNamespace(full_name=doctor_name) if doctor_id else None,
        patient_id=patient_id or uuid.uuid4(),
        house_id=house_id,
        created_by=created_by,
        visit_type=visit_type,
        scheduled_at=scheduled_at or (now + timedelta(days=1)),
        duration_minutes=duration_minutes,
        location="Tại nhà",
        exam_type=exam_type,
        instructions=instructions,
        clinical_notes=clinical_notes,
        status=status,
        cancellation_reason=None,
        recurrence_pattern=recurrence_pattern,
        parent_recurring_id=parent_recurring_id,
        enable_speaker_reminder=True,
        reminders=[],
        created_at=now,
        updated_at=now,
    )


# Khởi tạo ứng dụng FastAPI kiểm thử với ghi đè DB và người dùng giả lập
def _build_test_app(mock_db: AsyncMock, state: dict) -> FastAPI:
    """Tạo FastAPI app gắn `api_router` và override `get_db`, `get_current_user`, `get_current_user_optional` theo `state["user"]`."""
    app = FastAPI()
    app.include_router(api_router, prefix="/api/v1")
    app.dependency_overrides[get_db] = lambda: mock_db
    app.dependency_overrides[get_current_user] = lambda: state["user"]
    app.dependency_overrides[get_current_user_optional] = lambda: state["user"]
    return app


# ---------------------------------------------------------------------------
# 1. Past-Date Rejection (CRUD + HTTP)
# ---------------------------------------------------------------------------


# Kiểm thử từ chối tạo mới và cập nhật lịch hẹn với mốc thời gian trong quá khứ.
@pytest.mark.asyncio
async def test_create_and_update_reject_past_scheduled_at():
    """
    Kiểm thử từ chối lịch hẹn có `scheduled_at` ở quá khứ hoặc đúng thời điểm hiện tại (`<= now`).

    Kiểm tra ở cả tầng CRUD (`create_appointment_series`, `update_appointment`) lẫn 3 HTTP endpoint
    `POST /doctor/appointments`, `PUT /doctor/appointments/{id}` và `POST /patients/{id}/appointments` (trả 400).
    """
    db = AsyncMock()
    past = datetime.now(timezone.utc) - timedelta(minutes=10)
    now_eq = datetime.now(timezone.utc)

    # Tầng CRUD: tạo mới ở quá khứ hoặc hiện tại đều phải ném ValueError yêu cầu mốc tương lai
    with pytest.raises(ValueError, match="tương lai"):
        await crud_appointment.create_appointment_series(
            db,
            AppointmentCreate(patient_id=str(uuid.uuid4()), scheduled_at=past),
            doctor_id=uuid.uuid4(),
        )

    with pytest.raises(ValueError, match="tương lai"):
        await crud_appointment.create_appointment_series(
            db,
            AppointmentCreate(patient_id=str(uuid.uuid4()), scheduled_at=now_eq),
            doctor_id=uuid.uuid4(),
        )

    upcoming = _make_apt(doctor_id=uuid.uuid4(), status="UPCOMING")
    with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=upcoming)):
        with pytest.raises(ValueError, match="tương lai"):
            await crud_appointment.update_appointment(
                db, upcoming.id, AppointmentUpdate(scheduled_at=past)
            )

    # Tầng HTTP endpoint: bác sĩ và gia đình gửi thời gian quá khứ đều bị chặn HTTP 400
    doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. A", is_active=True)
    fam_user = SimpleNamespace(id=uuid.uuid4(), role="owner", full_name="Chủ hộ", is_active=True)
    eld = SimpleNamespace(id=pat_id, house_id=house_id, full_name="Cụ An")
    house = SimpleNamespace(id=house_id, owner_id=fam_user.id)

    mock_db = AsyncMock()
    mock_db.get.side_effect = lambda model, _id: eld if model is ElderlyProfile else (house if model is House else None)
    mock_db.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=house_id))
    state = {"user": doc_user}
    app = _build_test_app(mock_db, state)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        r_doc_post = await client.post(
            "/api/v1/doctor/appointments",
            json={"patient_id": str(pat_id), "scheduled_at": past.isoformat()},
        )
        assert r_doc_post.status_code == 400
        assert "tương lai" in r_doc_post.json()["detail"].lower()

        with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=_make_apt(apt_id=upcoming.id, doctor_id=doc_id, patient_id=pat_id))):
            r_doc_put = await client.put(
                f"/api/v1/doctor/appointments/{upcoming.id}",
                json={"scheduled_at": past.isoformat()},
            )
            assert r_doc_put.status_code == 400
            assert "tương lai" in r_doc_put.json()["detail"].lower()

        state["user"] = fam_user
        mock_db.execute.return_value = MagicMock(
            scalar_one_or_none=MagicMock(return_value=SimpleNamespace(id=doc_id, full_name="BS. A"))
        )
        r_pat_post = await client.post(
            f"/api/v1/patients/{pat_id}/appointments",
            json={"patient_id": str(pat_id), "scheduled_at": past.isoformat()},
        )
        assert r_pat_post.status_code == 400
        assert "tương lai" in r_pat_post.json()["detail"].lower()


# ---------------------------------------------------------------------------
# 2. Doctor Notification Label Mapping (Never Raw Enum Codes)
# ---------------------------------------------------------------------------


# Kiểm thử thông báo tạo lịch dùng đúng tên loại khám hoặc nhãn tiếng Việt, không lộ mã enum.
@pytest.mark.asyncio
async def test_doctor_create_notification_uses_exam_type_or_vietnamese_visit_type():
    """
    Kiểm thử nội dung thông báo tạo lịch (Incident DB, WebSocket và FCM) hiển thị nhãn tiếng Việt tự nhiên:
    - Nếu có `exam_type`: ưu tiên hiển thị `exam_type`.
    - Nếu thiếu `exam_type`: ánh xạ `HOME_VISIT` -> `"Khám bệnh tại nhà"`, `CLINIC` -> `"Khám tại phòng khám"`.
    - Tuyệt đối không rò rỉ chuỗi enum thô `HOME_VISIT` hoặc `CLINIC` tới người dùng.
    """
    doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    dev_id = uuid.uuid4()
    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Minh", is_active=True)
    eld = SimpleNamespace(id=pat_id, house_id=house_id, full_name="Cụ Bình")

    cases = [
        ("HOME_VISIT", None, "Khám bệnh tại nhà"),
        ("CLINIC", None, "Khám tại phòng khám"),
        ("CLINIC", "Đo huyết áp định kỳ", "Đo huyết áp định kỳ"),
    ]

    for visit_type, exam_type, expected_label in cases:
        mock_db = AsyncMock()
        added_objs = []
        mock_db.add = MagicMock(side_effect=lambda obj: added_objs.append(obj))
        mock_db.get.return_value = eld
        # execute #1: kiểm tra phân công bác sĩ-hộ gia đình -> house_id; execute #2: _resolve_device_id -> dev_id
        mock_db.execute.side_effect = [
            MagicMock(scalar_one_or_none=MagicMock(return_value=house_id)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=dev_id)),
        ]
        created_apt = _make_apt(
            doctor_id=doc_id,
            patient_id=pat_id,
            house_id=house_id,
            created_by=doc_id,
            visit_type=visit_type,
            exam_type=exam_type,
            doctor_name="BS. Minh",
        )
        app = _build_test_app(mock_db, {"user": doc_user})
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            with (
                patch.object(crud_appointment, "create_appointment_series", AsyncMock(return_value=(created_apt, 1, 2))),
                patch("app.api.rest.endpoints.doctor.doctor.broadcast_alert_ws", AsyncMock()) as m_ws,
                patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()) as m_fcm,
                patch("app.api.rest.endpoints.doctor.doctor._invalidate_incidents_cache_safe", AsyncMock()),
            ):
                payload = {
                    "patient_id": str(pat_id),
                    "scheduled_at": (datetime.now(timezone.utc) + timedelta(days=2)).isoformat(),
                    "visit_type": visit_type,
                }
                # Kiểm tra nếu tham số exam_type khác None thì gắn thêm vào payload tạo lịch để kiểm thử nhãn thông báo tiếng Việt.
                if exam_type is not None:
                    payload["exam_type"] = exam_type
                res = await client.post("/api/v1/doctor/appointments", json=payload)

        assert res.status_code == 201
        inc_msg = next(o.message for o in added_objs if isinstance(o, Incident))
        ws_msg = m_ws.call_args[0][0]["data"]["message"]
        fcm_body = m_fcm.call_args.kwargs["body"]
        # Cả 3 kênh Incident, WebSocket và FCM đều phải chứa nhãn dễ đọc và không lộ mã enum thô
        for text in (inc_msg, ws_msg, fcm_body):
            assert expected_label in text
            assert "HOME_VISIT" not in text
            assert "CLINIC" not in text


# ---------------------------------------------------------------------------
# 3. Persistence & Response of exam_type, instructions, created_by, created_appointments
# ---------------------------------------------------------------------------


# Kiểm thử chuỗi lịch định kỳ lưu đầy đủ thông tin buổi khám và trả danh sách created_appointments.
@pytest.mark.asyncio
async def test_recurring_series_persists_exam_fields_and_returns_created_appointments():
    """
    Kiểm thử tạo chuỗi lịch hẹn lặp (`WEEKLY`, `recurrence_occurrences=2`):
    - Phần 3a (tầng CRUD): chuẩn hóa cắt khoảng trắng ở `exam_type`/`instructions` và lưu xuống cả lịch gốc lẫn lịch con.
    - Phần 3b (tầng HTTP): `POST /doctor/appointments` trả về cả trường `id` gốc (tương thích ngược) lẫn danh sách
      `created_appointments` chứa đầy đủ lịch gốc và các lịch con (và mỗi item con có `created_appointments=None`).
    """
    doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    eld = SimpleNamespace(id=pat_id, house_id=house_id, full_name="Cụ Lan")

    # 3a. Verify CRUD layer persists exam_type & instructions on root + child ORM objects
    added_models = []

    # Hàm giả lập db.add tự gán UUID và danh sách reminders rỗng cho Appointment mới nhằm theo dõi ORM được tạo.
    def _track_add(obj):
        """Lưu các đối tượng ORM được gọi qua `db.add` và gán sẵn `id`/`reminders` giả cho `Appointment`."""
        if isinstance(obj, Appointment) and not getattr(obj, "id", None):
            obj.id = uuid.uuid4()
            obj.doctor = None
            obj.reminders = []
        added_models.append(obj)

    crud_db = AsyncMock()
    crud_db.add = MagicMock(side_effect=_track_add)
    crud_db.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=eld)),  # Tra cứu ElderlyProfile
        MagicMock(all=MagicMock(return_value=[])),  # Kiểm tra trùng giờ lịch gốc
        MagicMock(all=MagicMock(return_value=[])),  # Kiểm tra trùng giờ lịch con
    ]
    with patch.object(crud_appointment, "get_by_id", AsyncMock(side_effect=lambda _db, aid: next(o for o in added_models if isinstance(o, Appointment) and o.id == aid))):
        root_orm, total_created, _ = await crud_appointment.create_appointment_series(
            crud_db,
            AppointmentCreate(
                patient_id=str(pat_id),
                scheduled_at=datetime.now(timezone.utc) + timedelta(days=3),
                visit_type="CLINIC",
                exam_type="  Khám tim mạch  ",
                instructions="  Nhịn ăn sáng  ",
                recurrence_pattern="WEEKLY",
                recurrence_occurrences=2,
            ),
            doctor_id=doc_id,
            created_by=doc_id,
        )

    apts = [o for o in added_models if isinstance(o, Appointment)]
    assert total_created == 2
    assert len(apts) == 2
    assert root_orm.exam_type == "Khám tim mạch"
    assert apts[0].instructions == "Nhịn ăn sáng"
    assert apts[1].exam_type == "Khám tim mạch"
    assert apts[1].instructions == "Nhịn ăn sáng"
    assert apts[1].parent_recurring_id == apts[0].id

    # 3b. Verify POST /doctor/appointments returns top-level id + created_appointments list
    root_id = uuid.uuid4()
    child_id = uuid.uuid4()
    root_ns = _make_apt(
        apt_id=root_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        created_by=doc_id,
        visit_type="CLINIC",
        exam_type="Khám tim mạch",
        instructions="Nhịn ăn sáng",
        recurrence_pattern="WEEKLY",
    )
    child_ns = _make_apt(
        apt_id=child_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        created_by=doc_id,
        visit_type="CLINIC",
        scheduled_at=root_ns.scheduled_at + timedelta(days=7),
        exam_type="Khám tim mạch",
        instructions="Nhịn ăn sáng",
        recurrence_pattern="WEEKLY",
        parent_recurring_id=root_id,
    )

    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Lan", is_active=True)
    mock_db = AsyncMock()
    mock_db.add = MagicMock()
    mock_db.get.return_value = eld
    mock_db.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=house_id)),  # Kiểm tra bác sĩ được phân công vào nhà
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),      # _resolve_device_id theo house
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),      # _resolve_device_id fallback
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[child_ns])))),  # Truy vấn lịch con
    ]
    app = _build_test_app(mock_db, {"user": doc_user})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        with (
            patch.object(crud_appointment, "create_appointment_series", AsyncMock(return_value=(root_ns, 2, 4))),
            patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()),
        ):
            res = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(pat_id),
                    "scheduled_at": root_ns.scheduled_at.isoformat(),
                    "visit_type": "CLINIC",
                    "exam_type": "Khám tim mạch",
                    "instructions": "Nhịn ăn sáng",
                    "recurrence_pattern": "WEEKLY",
                    "recurrence_occurrences": 2,
                },
            )

    assert res.status_code == 201
    body = res.json()
    assert body["id"] == str(root_id)
    assert body["exam_type"] == "Khám tim mạch"
    assert body["instructions"] == "Nhịn ăn sáng"
    assert body["created_by"] == str(doc_id)
    assert isinstance(body["created_appointments"], list)
    assert [item["id"] for item in body["created_appointments"]] == [str(root_id), str(child_id)]
    # Tránh đệ quy lồng nhau: phần tử bên trong created_appointments không chứa created_appointments con
    assert all(item["created_appointments"] is None for item in body["created_appointments"])
    assert body["created_appointments"][1]["exam_type"] == "Khám tim mạch"


# ---------------------------------------------------------------------------
# 4. Doctor-Household Assignment & Admin Doctor Guard
# ---------------------------------------------------------------------------


# Kiểm thử phân quyền bác sĩ phụ trách hộ gia đình và điều kiện doctor_id khi admin đặt lịch.
@pytest.mark.asyncio
async def test_post_doctor_appointments_enforces_assignment_and_admin_doctor_guard():
    """
    Kiểm thử quy tắc gán bác sĩ khi tạo lịch qua `POST /doctor/appointments`:
    - Bác sĩ chưa được phân công vào nhà (hoặc người cao tuổi chưa thuộc nhà nào) -> chặn 403.
    - Bác sĩ đã được phân công -> 201.
    - Admin tạo lịch: thiếu cả `doctor_id` lẫn bác sĩ hộ gia đình -> 400; `doctor_id` không tồn tại -> 400;
      chỉ định `doctor_id` hợp lệ hoặc nhà đã có bác sĩ -> 201 và lưu `created_by=admin_id`.
    """
    doc_id = uuid.uuid4()
    admin_id = uuid.uuid4()
    target_doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    eld = SimpleNamespace(id=pat_id, house_id=house_id, full_name="Cụ Hòa")
    eld_no_house = SimpleNamespace(id=pat_id, house_id=None, full_name="Cụ Không Nhà")

    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Hòa", is_active=True)
    admin_user = SimpleNamespace(id=admin_id, role="admin", full_name="Admin", is_active=True)
    future_iso = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()

    mock_db = AsyncMock()
    mock_db.add = MagicMock()
    state = {"user": doc_user}
    app = _build_test_app(mock_db, state)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # Unassigned doctor (house_id exists, query returns None) -> 403
        mock_db.get.return_value = eld
        mock_db.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
        r_unassigned = await client.post(
            "/api/v1/doctor/appointments",
            json={"patient_id": str(pat_id), "scheduled_at": future_iso},
        )
        assert r_unassigned.status_code == 403

        # Unassigned doctor (elderly has no house_id) -> 403
        mock_db.get.return_value = eld_no_house
        r_no_house = await client.post(
            "/api/v1/doctor/appointments",
            json={"patient_id": str(pat_id), "scheduled_at": future_iso},
        )
        assert r_no_house.status_code == 403

        # Assigned doctor -> 201
        mock_db.get.return_value = eld
        mock_db.execute.side_effect = [
            MagicMock(scalar_one_or_none=MagicMock(return_value=house_id)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
        ]
        created_doc = _make_apt(doctor_id=doc_id, patient_id=pat_id, house_id=house_id, created_by=doc_id)
        with (
            patch.object(crud_appointment, "create_appointment_series", AsyncMock(return_value=(created_doc, 1, 2))),
            patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()),
        ):
            r_assigned = await client.post(
                "/api/v1/doctor/appointments",
                json={"patient_id": str(pat_id), "scheduled_at": future_iso},
            )
            assert r_assigned.status_code == 201

        # Admin without doctor_id and no household doctor -> 400
        state["user"] = admin_user
        mock_db.execute.side_effect = None
        mock_db.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
        r_admin_missing = await client.post(
            "/api/v1/doctor/appointments",
            json={"patient_id": str(pat_id), "scheduled_at": future_iso},
        )
        assert r_admin_missing.status_code == 400

        # Admin with invalid doctor_id -> 400
        r_admin_bad_doc = await client.post(
            "/api/v1/doctor/appointments",
            json={"patient_id": str(pat_id), "scheduled_at": future_iso, "doctor_id": str(target_doc_id)},
        )
        assert r_admin_bad_doc.status_code == 400

        # Admin with valid doctor_id -> 201 using target_doc_id
        mock_db.execute.side_effect = [
            MagicMock(scalar_one_or_none=MagicMock(return_value=target_doc_id)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
        ]
        created_admin = _make_apt(doctor_id=target_doc_id, patient_id=pat_id, house_id=house_id, created_by=admin_id)
        with (
            patch.object(crud_appointment, "create_appointment_series", AsyncMock(return_value=(created_admin, 1, 2))) as m_create,
            patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()),
        ):
            r_admin_ok = await client.post(
                "/api/v1/doctor/appointments",
                json={"patient_id": str(pat_id), "scheduled_at": future_iso, "doctor_id": str(target_doc_id)},
            )
            assert r_admin_ok.status_code == 201
            assert m_create.call_args.kwargs["doctor_id"] == target_doc_id
            assert m_create.call_args.kwargs["created_by"] == admin_id

        # Admin without doctor_id, household has assigned doctor -> 201
        mock_db.execute.side_effect = [
            MagicMock(scalar_one_or_none=MagicMock(return_value=target_doc_id)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
        ]
        with (
            patch.object(crud_appointment, "create_appointment_series", AsyncMock(return_value=(created_admin, 1, 2))) as m_create_hh,
            patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()),
        ):
            r_admin_hh = await client.post(
                "/api/v1/doctor/appointments",
                json={"patient_id": str(pat_id), "scheduled_at": future_iso},
            )
            assert r_admin_hh.status_code == 201
            assert m_create_hh.call_args.kwargs["doctor_id"] == target_doc_id


# ---------------------------------------------------------------------------
# 5. APPOINTMENT_RESCHEDULED Confirmation & Incident Ack Sync
# ---------------------------------------------------------------------------


# Kiểm thử xác nhận lịch đã dời giờ đồng bộ xác nhận luôn sự cố APPOINTMENT_RESCHEDULED.
@pytest.mark.asyncio
async def test_rescheduled_appointment_confirm_and_incident_ack_sync():
    """
    Kiểm thử đồng bộ xác nhận cho sự cố loại `APPOINTMENT_RESCHEDULED`:
    - `notify_doctor_appointment_confirmed` truy vấn cả `APPOINTMENT_SCHEDULED` lẫn `APPOINTMENT_RESCHEDULED`
      để đánh dấu đã xác nhận và phát sự kiện WebSocket `INCIDENT_RESOLVED`.
    - Các endpoint `/incidents/{id}/acknowledge` và `/incidents/acknowledge-all` phía gia đình tự kích hoạt
      `notify_doctor_appointment_confirmed` cho `APPOINTMENT_RESCHEDULED` (nhưng bỏ qua `APPOINTMENT_REQUESTED`).
    """
    apt_id = uuid.uuid4()
    doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    inc_id = uuid.uuid4()
    dev_id = uuid.uuid4()
    fam_user = SimpleNamespace(id=uuid.uuid4(), role="owner", full_name="Người nhà", is_active=True)

    apt = _make_apt(apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, status="UPCOMING")
    resched_inc = SimpleNamespace(
        id=inc_id,
        alert_type="APPOINTMENT_RESCHEDULED",
        notes=f"APT:{apt_id}|PATIENT:{pat_id}|BY_DOCTOR:{doc_id}",
        is_acknowledged=False,
        acknowledged_at=None,
        acknowledged_by=None,
    )
    eld = SimpleNamespace(id=pat_id, full_name="Cụ Phúc", house_id=house_id)

    db = AsyncMock()
    db.add = MagicMock()
    db.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=apt)),
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[resched_inc])))),
        MagicMock(scalar_one_or_none=MagicMock(return_value=eld)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=dev_id)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=apt)),
    ]
    db.get.return_value = None

    ws_msgs = []
    with (
        patch("app.services.notification.appointment_notify._invalidate_incidents_cache_safe", AsyncMock()),
        patch("app.services.notification.appointment_notify.broadcast_alert_ws", AsyncMock(side_effect=lambda p: ws_msgs.append(p))),
    ):
        await notify_doctor_appointment_confirmed(db, str(apt_id), ack_user=cast(Any, fam_user))

    assert resched_inc.is_acknowledged is True
    assert resched_inc.acknowledged_by == fam_user.id
    # Kiểm tra câu SQL truy vấn sự cố liên quan phải dùng IN ('APPOINTMENT_SCHEDULED', 'APPOINTMENT_RESCHEDULED')
    inc_stmt = db.execute.call_args_list[1][0][0]
    inc_query_sql = str(inc_stmt.compile(compile_kwargs={"literal_binds": False}))
    inc_params = str(inc_stmt.compile().params)
    assert "incidents.alert_type IN" in inc_query_sql
    assert "APPOINTMENT_SCHEDULED" in inc_params
    assert "APPOINTMENT_RESCHEDULED" in inc_params
    assert any(m.get("type") == "INCIDENT_RESOLVED" and m.get("incident_id") == str(inc_id) for m in ws_msgs)

    # Verify incidents.py acknowledge & acknowledge-all trigger confirm for APPOINTMENT_RESCHEDULED
    ack_inc = SimpleNamespace(
        id=inc_id,
        device_id=dev_id,
        alert_type="APPOINTMENT_RESCHEDULED",
        alert_level="LOW",
        message="Bác sĩ đã dời lịch",
        is_acknowledged=True,
        acknowledged_at=datetime.now(timezone.utc),
        acknowledged_by=fam_user.id,
        acknowledged_by_name="Người nhà",
        detected_at=datetime.now(timezone.utc),
        created_at=datetime.now(timezone.utc),
        video_url=None,
        notes=f"APT:{apt_id}|PATIENT:{pat_id}|BY_DOCTOR:{doc_id}",
    )
    unack_resched = SimpleNamespace(
        id=uuid.uuid4(),
        alert_type="APPOINTMENT_RESCHEDULED",
        is_acknowledged=False,
        notes=f"APT:{apt_id}|PATIENT:{pat_id}|BY_DOCTOR:{doc_id}",
    )
    unack_requested = SimpleNamespace(
        id=uuid.uuid4(),
        alert_type="APPOINTMENT_RESCHEDULED",
        is_acknowledged=False,
        notes=f"PATIENT:{pat_id}|APPOINTMENT_REQUESTED|APT:{uuid.uuid4()}",
    )

    api_db = AsyncMock()
    app = _build_test_app(api_db, {"user": fam_user})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        with (
            patch.object(crud_incident, "acknowledge", AsyncMock(return_value=ack_inc)),
            patch.object(crud_incident, "get", AsyncMock(return_value=ack_inc)),
            patch(
                "app.services.notification.appointment_notify.notify_doctor_appointment_confirmed",
                AsyncMock(),
            ) as m_conf_single,
        ):
            r_one = await client.post(f"/api/v1/incidents/{inc_id}/acknowledge")
            assert r_one.status_code == 200
            m_conf_single.assert_awaited_once()
            assert m_conf_single.call_args.kwargs["appointment_id"] == str(apt_id)

        with (
            patch.object(crud_incident, "list", AsyncMock(return_value=[unack_requested, unack_resched])),
            patch.object(crud_incident, "acknowledge_all", AsyncMock(return_value=2)),
            patch(
                "app.services.notification.appointment_notify.notify_doctor_appointment_confirmed",
                AsyncMock(),
            ) as m_conf_all,
        ):
            r_all = await client.post("/api/v1/incidents/acknowledge-all")
            assert r_all.status_code == 200
            m_conf_all.assert_awaited_once()
            assert m_conf_all.call_args.kwargs["appointment_id"] == str(apt_id)


# ---------------------------------------------------------------------------
# 6. VoiceReminderSchedulerService._get_redis_safe() Zero RuntimeWarning
# ---------------------------------------------------------------------------


# Kiểm thử _get_redis_safe của VoiceReminderSchedulerService await sạch sẽ không phát RuntimeWarning.
@pytest.mark.asyncio
async def test_voice_reminder_get_redis_safe_awaits_cleanly_without_runtime_warning():
    """
    Kiểm thử `VoiceReminderSchedulerService._get_redis_safe()` await coroutine `get_redis()` đúng cách
    cả khi thành công lẫn khi gặp lỗi ngoại lệ, và `gc.collect()` không ghi nhận bất kỳ `RuntimeWarning` nào.
    """
    svc = VoiceReminderSchedulerService()
    fake_redis = object()

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with patch(
            "app.services.scheduler.voice_reminder_scheduler.get_redis",
            new=AsyncMock(return_value=fake_redis),
        ):
            got = await svc._get_redis_safe()
        with patch(
            "app.services.scheduler.voice_reminder_scheduler.get_redis",
            new=AsyncMock(side_effect=RuntimeError("redis offline")),
        ):
            got_err = await svc._get_redis_safe()
        gc.collect()

    assert got is fake_redis
    assert got_err is None
    runtime_warnings = [w for w in caught if issubclass(w.category, RuntimeWarning)]
    assert runtime_warnings == [], f"Unexpected RuntimeWarning: {[str(w.message) for w in runtime_warnings]}"


# ---------------------------------------------------------------------------
# 7. Patients R3 Endpoints: busy-slots, family PUT reschedule, family POST cancel
# ---------------------------------------------------------------------------


# Kiểm thử endpoint /patients/*/busy-slots ẩn PII cùng quyền dời và hủy lịch từ phía gia đình.
@pytest.mark.asyncio
async def test_patients_busy_slots_pii_free_and_family_reschedule_cancel_guards():
    """
    Kiểm thử bộ API lịch hẹn phía người bệnh/gia đình:
    - 7a: `/busy-slots` chỉ trả về các trường ẩn danh (`id`, `scheduled_at`, `duration_minutes`, `visit_type`, `kind`, `is_own`),
          chặn người lạ không thuộc hộ gia đình (403).
    - 7b: Chặn gia đình tự ý sửa/hủy lịch do bác sĩ tạo (403).
    - 7c: Cho phép gia đình dời lịch tự tạo (200), báo 409 khi trùng giờ và 400 khi chọn quá khứ.
    - 7d: Cho phép gia đình hủy lịch tự tạo (200), tự xác nhận sự cố liên quan và báo cho bác sĩ qua WS/FCM.
    """
    fam_id = uuid.uuid4()
    other_fam_id = uuid.uuid4()
    doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    apt_id = uuid.uuid4()

    fam_user = SimpleNamespace(id=fam_id, role="owner", full_name="Con Gái", is_active=True)
    stranger_user = SimpleNamespace(id=other_fam_id, role="member", full_name="Người Lạ", is_active=True)
    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Nam", is_active=True)
    eld = SimpleNamespace(id=pat_id, house_id=house_id, full_name="Cụ Thọ")
    house = SimpleNamespace(id=house_id, owner_id=fam_id)

    mock_db = AsyncMock()
    mock_db.add = MagicMock()
    mock_db.get.side_effect = lambda model, _id: eld if model is ElderlyProfile else (house if model is House else None)
    state = {"user": fam_user}
    app = _build_test_app(mock_db, state)

    slot_time = datetime.now(timezone.utc) + timedelta(days=2)
    other_apt_id = uuid.uuid4()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # 7a. busy-slots trả về dữ liệu tối giản không chứa tên hay thông tin cá nhân bệnh nhân khác
        mock_db.execute.side_effect = [
            MagicMock(scalar_one_or_none=MagicMock(return_value=doc_user)),
            MagicMock(all=MagicMock(return_value=[(other_apt_id, slot_time, 45, "HOME_VISIT", "UPCOMING", doc_id, uuid.uuid4())])),
        ]
        r_slots = await client.get(f"/api/v1/patients/{pat_id}/appointments/busy-slots")
        assert r_slots.status_code == 200
        slots = r_slots.json()
        assert len(slots) == 1
        assert set(slots[0].keys()) == {"id", "scheduled_at", "duration_minutes", "visit_type", "kind", "is_own"}
        assert slots[0]["id"] == str(other_apt_id)
        assert slots[0]["duration_minutes"] == 45
        assert slots[0]["visit_type"] == "HOME_VISIT"

        # Người ngoài không thuộc thành viên hộ gia đình -> 403 Forbidden
        state["user"] = stranger_user
        with patch.object(crud_house.crud_house, "get_member_by_user", AsyncMock(return_value=None)):
            r_slots_403 = await client.get(f"/api/v1/patients/{pat_id}/appointments/busy-slots")
            assert r_slots_403.status_code == 403

        # 7b. PUT dời lịch & POST hủy lịch chặn các lịch hẹn do bác sĩ tạo với mã 403
        state["user"] = fam_user
        doctor_created_apt = _make_apt(
            apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, created_by=doc_id
        )
        new_future = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=doctor_created_apt)):
            assert (
                await client.put(
                    f"/api/v1/patients/{pat_id}/appointments/{apt_id}",
                    json={"scheduled_at": new_future},
                )
            ).status_code == 403
            assert (
                await client.post(
                    f"/api/v1/patients/{pat_id}/appointments/{apt_id}/cancel",
                    json={"cancellation_reason": "Muốn hủy"},
                )
            ).status_code == 403

        # 7c. PUT dời lịch trên lịch do gia đình tạo -> 200, trùng khung giờ -> 409, quá khứ -> 400
        family_created_apt = _make_apt(
            apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, created_by=fam_id
        )
        updated_apt = _make_apt(
            apt_id=apt_id,
            doctor_id=doc_id,
            patient_id=pat_id,
            house_id=house_id,
            created_by=fam_id,
            scheduled_at=datetime.fromisoformat(new_future),
            clinical_notes="Đổi sang buổi chiều",
        )
        mock_db.execute.side_effect = None
        mock_db.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=family_created_apt)),
            patch.object(crud_appointment, "update_appointment", AsyncMock(return_value=updated_apt)),
            patch("app.services.notification.appointment_notify.broadcast_alert_ws", AsyncMock()) as m_ws_put,
            patch("app.services.notification.appointment_notify.send_appointment_fcm", AsyncMock()) as m_fcm_put,
        ):
            r_put_ok = await client.put(
                f"/api/v1/patients/{pat_id}/appointments/{apt_id}",
                json={"scheduled_at": new_future, "clinical_notes": "Đổi sang buổi chiều"},
            )
            assert r_put_ok.status_code == 200
            assert r_put_ok.json()["clinical_notes"] == "Đổi sang buổi chiều"
            assert m_ws_put.call_args[0][0]["type"] == "APPOINTMENT_RESCHEDULED"
            m_fcm_put.assert_awaited_once()

        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=family_created_apt)),
            patch.object(
                crud_appointment,
                "update_appointment",
                AsyncMock(side_effect=ValueError("Khung giờ này đã có lịch khám khác.")),
            ),
        ):
            r_put_409 = await client.put(
                f"/api/v1/patients/{pat_id}/appointments/{apt_id}",
                json={"scheduled_at": new_future},
            )
            assert r_put_409.status_code == 409

        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=family_created_apt)),
            patch.object(
                crud_appointment,
                "update_appointment",
                AsyncMock(side_effect=ValueError("Thời gian hẹn phải ở tương lai")),
            ),
        ):
            r_put_400 = await client.put(
                f"/api/v1/patients/{pat_id}/appointments/{apt_id}",
                json={"scheduled_at": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()},
            )
            assert r_put_400.status_code == 400

        # 7d. POST hủy lịch do gia đình tạo -> 200, tự acknowledge sự cố và báo bác sĩ
        cancelled_apt = _make_apt(
            apt_id=apt_id,
            doctor_id=doc_id,
            patient_id=pat_id,
            house_id=house_id,
            created_by=fam_id,
            status="CANCELLED",
        )
        cancelled_apt.cancellation_reason = "Bận đột xuất"
        rel_inc = SimpleNamespace(id=uuid.uuid4(), is_acknowledged=False, acknowledged_at=None, acknowledged_by=None)
        mock_db.execute.return_value = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[rel_inc]))))
        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=family_created_apt)),
            patch.object(crud_appointment, "cancel_appointment", AsyncMock(return_value=cancelled_apt)),
            patch("app.services.notification.appointment_notify.broadcast_alert_ws", AsyncMock()) as m_ws_cancel,
            patch("app.services.notification.appointment_notify.send_appointment_fcm", AsyncMock()) as m_fcm_cancel,
        ):
            r_cancel_ok = await client.post(
                f"/api/v1/patients/{pat_id}/appointments/{apt_id}/cancel",
                json={"cancellation_reason": "Bận đột xuất"},
            )
            assert r_cancel_ok.status_code == 200
            assert r_cancel_ok.json()["status"] == "CANCELLED"
            assert r_cancel_ok.json()["cancellation_reason"] == "Bận đột xuất"
            assert rel_inc.is_acknowledged is True
            assert m_ws_cancel.call_args[0][0]["type"] == "APPOINTMENT_CANCELLED"
            m_fcm_cancel.assert_awaited_once()


# Kiểm thử bác sĩ có thể cập nhật và hoàn tất lịch hẹn đã xác nhận
@pytest.mark.asyncio
async def test_doctor_can_update_and_complete_confirmed_appointment():
    """Kiểm thử lịch ở trạng thái `CONFIRMED` vẫn cho phép bác sĩ cập nhật giờ (`PUT`) và đánh dấu `COMPLETED`."""
    doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    apt_id = uuid.uuid4()
    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Minh", is_active=True)

    confirmed_apt = _make_apt(
        apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, status="CONFIRMED"
    )
    completed_apt = _make_apt(
        apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, status="COMPLETED"
    )
    future_time = (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()

    mock_db = AsyncMock()
    mock_db.execute.return_value = MagicMock(
        scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[]))),
        scalar_one_or_none=MagicMock(return_value=None),
    )
    mock_db.get.return_value = SimpleNamespace(id=pat_id, full_name="Cụ An", house_id=house_id)
    app = _build_test_app(mock_db, {"user": doc_user})

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=confirmed_apt)),
            patch.object(crud_appointment, "update_appointment", AsyncMock(return_value=confirmed_apt)),
            patch("app.api.rest.endpoints.doctor.doctor._resolve_patient_info", AsyncMock(return_value=("Cụ An", house_id))),
            patch("app.api.rest.endpoints.doctor.doctor._resolve_device_id", AsyncMock(return_value=None)),
            patch("app.api.rest.endpoints.doctor.doctor.broadcast_alert_ws", AsyncMock()),
            patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()),
        ):
            r_put = await client.put(
                f"/api/v1/doctor/appointments/{apt_id}",
                json={"scheduled_at": future_time, "clinical_notes": "Dời lịch đã xác nhận"},
            )
            assert r_put.status_code == 200

        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=confirmed_apt)),
            patch.object(crud_appointment, "mark_completed", AsyncMock(return_value=completed_apt)),
            patch("app.api.rest.endpoints.doctor.doctor._resolve_patient_info", AsyncMock(return_value=("Cụ An", house_id))),
            patch("app.api.rest.endpoints.doctor.doctor.broadcast_alert_ws", AsyncMock()),
        ):
            r_comp = await client.post(
                f"/api/v1/doctor/appointments/{apt_id}/complete",
                json={"clinical_notes": "Khám xong"},
            )
            assert r_comp.status_code == 200
            assert r_comp.json()["status"] == "COMPLETED"


# Kiểm thử xác nhận sự cố bỏ qua lời mời nhà và không kích hoạt xác nhận
@pytest.mark.anyio
async def test_acknowledge_all_skips_house_invite_and_doctor_ack_skips_family_confirm():
    """
    Kiểm thử hai quy tắc bảo vệ khi acknowledge sự cố:
    1. `crud_incident.acknowledge_all` loại trừ sự cố `HOUSE_INVITE_PENDING` khỏi câu SQL cập nhật.
    2. Khi chính bác sĩ gọi `acknowledge_incident` trên thông báo lịch hẹn, không được tự kích hoạt
       `notify_doctor_appointment_confirmed` thay cho gia đình.
    """
    import uuid
    from app.api.rest.endpoints.care.incidents import acknowledge_incident

    doc_id = uuid.uuid4()
    db = AsyncMock()
    db.get.return_value = SimpleNamespace(id=doc_id, role="doctor")
    exec_res = MagicMock()
    exec_res.fetchall.return_value = []
    exec_res.rowcount = 1
    db.execute.return_value = exec_res

    await crud_incident.acknowledge_all(db, current_user_id=doc_id)
    update_sql = str(
        db.execute.call_args_list[-1].args[0].compile(compile_kwargs={"literal_binds": True})
    )
    assert "HOUSE_INVITE_PENDING" in update_sql

    inc_id = uuid.uuid4()
    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Minh", phone="0909")
    sched_inc = SimpleNamespace(
        id=inc_id,
        device_id=uuid.uuid4(),
        alert_type="APPOINTMENT_SCHEDULED",
        alert_level="LOW",
        message="Lịch khám mới",
        notes=f"APT:{uuid.uuid4()}",
        is_acknowledged=True,
        acknowledged_by=doc_id,
        acknowledged_by_name="BS. Minh",
        acknowledged_at=datetime.now(timezone.utc),
    )
    mock_confirm = AsyncMock()
    with (
        patch.object(crud_incident, "acknowledge", AsyncMock(return_value=sched_inc)),
        patch("app.services.notification.appointment_notify.notify_doctor_appointment_confirmed", mock_confirm),
    ):
        bg = SimpleNamespace(add_task=lambda *a, **kw: None)
        res = await acknowledge_incident(
            incident_id=inc_id,
            background_tasks=cast(Any, bg),
            ack=None,
            note=None,
            db=db,
            current_user=cast(Any, doc_user),
        )
    assert res.id == inc_id
    mock_confirm.assert_not_awaited()


# Kiểm thử danh sách sự cố điền elderly_id và xác nhận giữ nguyên thẻ PATIENT
@pytest.mark.asyncio
async def test_incident_list_hydrates_elderly_id_and_ack_preserves_patient_tag():
    """
    Kiểm thử `crud_incident.list` tự điền `elderly_id` từ thiết bị của nhà, và `crud_incident.acknowledge`
    giữ nguyên toàn bộ thẻ hệ thống (`USER:`, `PATIENT:`) khi nối thêm ghi chú mới.
    """
    doc_id = uuid.uuid4()
    house_id = uuid.uuid4()
    dev_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    inc_id = uuid.uuid4()

    inc = SimpleNamespace(
        id=inc_id,
        device_id=dev_id,
        elderly_id=None,
        alert_type="HIGH_HEART_RATE_CRITICAL",
        alert_level="CRITICAL",
        message="Nhịp tim cao",
        notes=f"USER:{doc_id}|PATIENT:{pat_id}",
        is_acknowledged=False,
        acknowledged_at=None,
        acknowledged_by=None,
        created_at=datetime.now(timezone.utc),
    )

    list_db = AsyncMock()
    list_db.get.return_value = SimpleNamespace(id=doc_id, role="doctor")
    list_db.execute.side_effect = [
        MagicMock(fetchall=MagicMock(return_value=[(house_id,)])),
        MagicMock(fetchall=MagicMock(return_value=[(dev_id,)])),
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[inc])))),
        MagicMock(fetchall=MagicMock(return_value=[(dev_id, pat_id, house_id)])),
    ]
    rows = await crud_incident.list(list_db, current_user_id=doc_id)
    assert len(rows) == 1
    assert getattr(rows[0], "elderly_id", None) == pat_id

    ack_db = AsyncMock()
    with patch.object(crud_incident, "get", AsyncMock(return_value=inc)):
        updated = await crud_incident.acknowledge(
            ack_db,
            incident_id=inc_id,
            notes="Đã kiểm tra an toàn",
            acknowledged_by=doc_id,
        )
    assert updated is inc
    assert updated.is_acknowledged is True
    assert f"USER:{doc_id}" in (updated.notes or "")
    assert f"PATIENT:{pat_id}" in (updated.notes or "")
    assert "Đã kiểm tra an toàn" in (updated.notes or "")


# Kiểm thử phân tích sự cố bác sĩ giữ cảnh báo cao và lọc nhiễu lịch hẹn
@pytest.mark.asyncio
async def test_incident_list_doctor_analytics_keeps_high_alerts_and_excludes_schedule_noise():
    """
    Kiểm thử chế độ `target_role="doctor_analytics"` trong `crud_incident.list` giữ lại các cảnh báo
    sinh hiệu nguy hiểm (`HIGH_HEART_RATE`, `ARRHYTHMIA_SUSPECT`) và lọc bỏ nhiễu thông báo hành chính
    (`APPOINTMENT_SCHEDULED`, `PRESCRIPTION_CREATED`) ngay trong câu SQL.
    """
    doc_id = uuid.uuid4()
    house_id = uuid.uuid4()
    dev_id = uuid.uuid4()
    now = datetime.now(timezone.utc)
    high_hr_1 = SimpleNamespace(
        id=uuid.uuid4(),
        device_id=dev_id,
        elderly_id=None,
        alert_type="HIGH_HEART_RATE",
        alert_level="HIGH",
        message="Nhịp tim cao 1",
        notes=None,
        is_acknowledged=True,
        created_at=now,
    )
    high_hr_2 = SimpleNamespace(
        id=uuid.uuid4(),
        device_id=dev_id,
        elderly_id=None,
        alert_type="ARRHYTHMIA_SUSPECT",
        alert_level="HIGH",
        message="Loạn nhịp",
        notes=None,
        is_acknowledged=True,
        created_at=now - timedelta(minutes=5),
    )

    analytics_db = AsyncMock()
    analytics_db.get.return_value = SimpleNamespace(id=doc_id, role="doctor")
    analytics_db.execute.side_effect = [
        MagicMock(fetchall=MagicMock(return_value=[(house_id,)])),
        MagicMock(fetchall=MagicMock(return_value=[(dev_id,)])),
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[high_hr_1, high_hr_2])))),
        MagicMock(fetchall=MagicMock(return_value=[(dev_id, None, house_id)])),
    ]
    rows = await crud_incident.list(
        analytics_db,
        current_user_id=doc_id,
        target_role="doctor_analytics",
        limit=500,
    )
    assert len(rows) == 2
    select_sql = str(analytics_db.execute.call_args_list[2].args[0].compile(compile_kwargs={"literal_binds": True}))
    assert "APPOINTMENT_SCHEDULED" in select_sql
    assert "PRESCRIPTION_CREATED" in select_sql


# Kiểm thử bác sĩ xác nhận lịch và phân quyền thành viên gia đình theo vai trò
@pytest.mark.asyncio
async def test_doctor_confirm_and_family_member_rbac():
    """
    Kiểm thử luồng xác nhận hai chiều và phân quyền thành viên gia đình (`can_manage_records`):
    1. Bác sĩ xác nhận lịch do gia đình đề nghị -> 200 `CONFIRMED`, phát WS `confirmed_by_role="doctor"` và gửi FCM về hộ gia đình.
    2. Thành viên chỉ xem (`can_manage_records=False`) đọc được `/busy-slots` (200) nhưng bị chặn 403 khi đặt/hủy/xác nhận lịch.
    3. Thành viên chăm sóc (`can_manage_records=True`) được phép đặt lịch (201).
    """
    doc_id = uuid.uuid4()
    owner_id = uuid.uuid4()
    viewer_member_id = uuid.uuid4()
    caregiver_member_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    apt_id = uuid.uuid4()

    app = FastAPI()
    app.include_router(api_router, prefix="/api/v1")

    doc_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Nam", is_active=True)
    viewer_user = SimpleNamespace(id=viewer_member_id, role="member", full_name="Con Thứ", is_active=True)
    caregiver_user = SimpleNamespace(id=caregiver_member_id, role="member", full_name="Người Chăm", is_active=True)

    eld = SimpleNamespace(id=pat_id, house_id=house_id, full_name="Cụ Thọ")
    house = SimpleNamespace(id=house_id, owner_id=owner_id)
    fam_apt = _make_apt(
        apt_id=apt_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        created_by=caregiver_member_id,
        status="UPCOMING",
    )
    confirmed_apt = _make_apt(
        apt_id=apt_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        created_by=caregiver_member_id,
        status="CONFIRMED",
    )

    mock_db = AsyncMock()
    mock_db.add = MagicMock()
    mock_db.execute.return_value = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[]))))
    state = {"user": doc_user}
    app.dependency_overrides[get_db] = lambda: mock_db
    app.dependency_overrides[get_current_user_optional] = lambda: state["user"]

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # 1. Bác sĩ xác nhận lịch hẹn gia đình tạo -> 200 & CONFIRMED
        mock_db.get.return_value = house
        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=fam_apt)),
            patch.object(crud_appointment, "confirm_appointment", AsyncMock(return_value=confirmed_apt)),
            patch("app.api.rest.endpoints.doctor.doctor._resolve_patient_info", AsyncMock(return_value=("Cụ Thọ", house_id))),
            patch("app.api.rest.endpoints.doctor.doctor._resolve_device_id", AsyncMock(return_value=None)),
            patch("app.api.rest.endpoints.doctor.doctor.broadcast_alert_ws", AsyncMock()) as m_ws,
            patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()) as m_fcm,
        ):
            r_conf = await client.post(f"/api/v1/doctor/appointments/{apt_id}/confirm")
            assert r_conf.status_code == 200
            assert r_conf.json()["status"] == "CONFIRMED"
            assert m_ws.await_args_list[0].args[0]["type"] == "APPOINTMENT_CONFIRMED"
            assert m_ws.await_args_list[0].args[0]["confirmed_by_role"] == "doctor"
            assert m_fcm.await_args is not None
            assert m_fcm.await_args.kwargs["target_house_id"] == house_id

        # 2. Thành viên chỉ xem (can_manage_records=False) đọc busy-slots (200), bị chặn POST/cancel/confirm (403)
        state["user"] = viewer_user
        viewer_membership = SimpleNamespace(
            status="ACTIVE", role_in_house="MEMBER", permissions="VIEW", can_view_health=True, can_manage_records=False
        )
        mock_db.get.side_effect = [eld, house, eld, house, house, house]
        with (
            patch.object(crud_house.crud_house, "get_member_by_user", AsyncMock(return_value=viewer_membership)),
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=fam_apt)),
        ):
            # Đọc busy-slots -> 200 (sau _resolve_assigned_doctor)
            with patch(
                "app.api.rest.endpoints.care.patients._resolve_assigned_doctor",
                AsyncMock(return_value=(None, None)),
            ):
                r_read = await client.get(f"/api/v1/patients/{pat_id}/appointments/busy-slots")
                assert r_read.status_code == 200

            # Đặt lịch mới -> 403
            future_iso = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
            r_post = await client.post(
                f"/api/v1/patients/{pat_id}/appointments",
                json={"patient_id": str(pat_id), "scheduled_at": future_iso, "visit_type": "HOME_VISIT"},
            )
            assert r_post.status_code == 403

            # Hủy và xác nhận lịch -> 403
            r_cancel = await client.post(f"/api/v1/patients/{pat_id}/appointments/{apt_id}/cancel", json={"cancellation_reason": "Bận"})
            assert r_cancel.status_code == 403
            r_fam_conf = await client.post(f"/api/v1/patients/{pat_id}/appointments/{apt_id}/confirm")
            assert r_fam_conf.status_code == 403

        # 3. Thành viên chăm sóc (can_manage_records=True) được phép đặt lịch (201)
        state["user"] = caregiver_user
        caregiver_membership = SimpleNamespace(
            status="ACTIVE", role_in_house="CAREGIVER", permissions="EDIT", can_view_health=True, can_manage_records=True
        )
        mock_db.get.side_effect = [eld, house]
        with (
            patch.object(crud_house.crud_house, "get_member_by_user", AsyncMock(return_value=caregiver_membership)),
            patch("app.api.rest.endpoints.care.patients._resolve_assigned_doctor", AsyncMock(return_value=(doc_id, "BS. Nam"))),
            patch.object(crud_appointment, "create_appointment_series", AsyncMock(return_value=(fam_apt, 1, 2))),
            patch("app.services.notification.appointment_notify.broadcast_alert_ws", AsyncMock()),
            patch("app.services.notification.appointment_notify.send_appointment_fcm", AsyncMock()),
        ):
            r_ok = await client.post(
                f"/api/v1/patients/{pat_id}/appointments",
                json={"patient_id": str(pat_id), "scheduled_at": future_iso, "visit_type": "HOME_VISIT"},
            )
            assert r_ok.status_code == 201


# Kiểm thử bác sĩ hoặc gia đình dời lịch đặt lại trạng thái chờ xác nhận
@pytest.mark.asyncio
async def test_doctor_reschedule_resets_confirmation_for_family_reconfirm():
    """
    Kiểm thử khi một bên dời lịch đã `CONFIRMED`, hệ thống tự đưa trạng thái về `UPCOMING`,
    gỡ nhãn `[ĐÃ XÁC NHẬN ĐÓN TIẾP]` và chuyển quyền xác nhận (`created_by`) sang phía bên kia để xác nhận lại.
    """
    doc_id = uuid.uuid4()
    fam_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    apt_id = uuid.uuid4()
    new_time = datetime.now(timezone.utc) + timedelta(days=3)

    apt = _make_apt(
        apt_id=apt_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        created_by=fam_id,
        status="CONFIRMED",
        clinical_notes="[ĐÃ XÁC NHẬN ĐÓN TIẾP] [Yêu cầu lịch khám] Đau đầu",
    )
    apt.instructions = "[ĐÃ XÁC NHẬN ĐÓN TIẾP] Chuẩn bị sổ khám"

    mock_db = AsyncMock()
    mock_db.execute.return_value = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[]))))

    with (
        patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=apt)),
        patch.object(crud_appointment, "check_conflict", AsyncMock(return_value=False)),
        patch.object(crud_appointment, "_create_reminders_for_appointment", AsyncMock(return_value=2)),
    ):
        updated = await crud_appointment.update_appointment(
            mock_db,
            apt_id,
            AppointmentUpdate(scheduled_at=new_time),
            reset_confirmation=True,
            new_created_by=doc_id,
            doctor_rescheduled=True,
        )

    assert updated is not None
    assert updated.status == "UPCOMING"
    assert updated.created_by == doc_id
    assert updated.clinical_notes == "[BS dời lịch] Đau đầu"
    assert updated.instructions == "Chuẩn bị sổ khám"

    # Lịch đã xác nhận cho phép gia đình gửi PUT dời giờ và đảo created_by về fam_id để bác sĩ xác nhận lại
    app = FastAPI()
    app.include_router(api_router, prefix="/api/v1")
    fam_user = SimpleNamespace(id=fam_id, role="owner", full_name="Con Cả", is_active=True)
    house = SimpleNamespace(id=house_id, owner_id=fam_id)
    confirmed_doc_apt = _make_apt(
        apt_id=apt_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        created_by=doc_id,
        status="CONFIRMED",
        clinical_notes="[ĐÃ XÁC NHẬN ĐÓN TIẾP] Khám định kỳ",
    )
    reopened_apt = _make_apt(
        apt_id=apt_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        created_by=fam_id,
        status="UPCOMING",
        scheduled_at=new_time + timedelta(days=1),
        clinical_notes="Xin dời sang ngày mai",
    )
    api_db = AsyncMock()
    api_db.get.return_value = house
    api_db.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
    app.dependency_overrides[get_db] = lambda: api_db
    app.dependency_overrides[get_current_user_optional] = lambda: fam_user
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=confirmed_doc_apt)),
            patch.object(crud_appointment, "update_appointment", AsyncMock(return_value=reopened_apt)) as m_upd,
            patch("app.services.notification.appointment_notify.broadcast_alert_ws", AsyncMock()),
            patch("app.services.notification.appointment_notify.send_appointment_fcm", AsyncMock()),
        ):
            r_re = await client.put(
                f"/api/v1/patients/{pat_id}/appointments/{apt_id}",
                json={"scheduled_at": (new_time + timedelta(days=1)).isoformat(), "clinical_notes": "Xin dời sang ngày mai"},
            )
            assert r_re.status_code == 200
            assert m_upd.await_args is not None
            assert m_upd.await_args.kwargs["reset_confirmation"] is True
            assert m_upd.await_args.kwargs["new_created_by"] == fam_id
            assert r_re.json()["status"] == "UPCOMING"
            assert r_re.json()["created_by"] == str(fam_id)

