"""
TỔNG QUAN FILE: test_appointments.py

- Vai trò:
  Bộ kiểm thử toàn diện (Unit test, ASGI API test và Integration test trên PostgreSQL thật) cho tính năng
  Quản lý Lịch hẹn & Tái khám (UC.0) giữa Bác sĩ, Bệnh nhân/Người nhà và hệ thống Thông báo hai chiều.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Schemas: `AppointmentCreate`, `AppointmentUpdate`, `AppointmentCancelRequest`, `AppointmentCompleteRequest`,
    cùng các Enum (`VisitTypeEnum`, `AppointmentStatusEnum`, `RecurrencePatternEnum`, `ReminderTypeEnum`).
  + CRUD & Services: `crud_appointment`, `crud_incident`, `ChatbotContextBuilder`,
    `AppointmentSchedulerService`, `appointment_notify` (`extract_appointment_id`, `format_vn_dt`,
    `broadcast_alert_ws`, `notify_doctor_appointment_confirmed`).
  + Mock sử dụng: `FakeRedis` (in-memory hỗ trợ `scan`/`delete`), `AsyncMock`/`MagicMock` giả lập SQLAlchemy
    `AsyncSession`, `_make_mock_apt` tạo đối tượng lịch hẹn `SimpleNamespace`, `httpx.ASGITransport` gọi FastAPI
    không qua mạng, và riêng bài test Section 7 sử dụng PostgreSQL thật kèm dọn dẹp theo thứ tự khóa ngoại (FK).

- Các nhóm test case chính:
  1. Baseline Schema & Logic: kiểm tra validation thời lượng (5..240 phút), lý do hủy, số lần lặp (1..12),
     enum trạng thái/tần suất, tính thời gian nhắc trước 24h/2h và kiểm tra không xung đột khác giờ.
  2. Chuẩn hóa Schema & Helpers: chuyển `HOME` -> `HOME_VISIT`, xóa bỏ `_APPOINTMENT_STORE` cũ, định dạng
     giờ Việt Nam UTC+7, trích xuất `APT:<uuid>` và loại bỏ WebSocket chết.
  3. CRUD Overlap, Scoping & Transition: ma trận kiểm tra trùng giờ (sát giờ CLINIC vs đệm ±60p cho HOME_VISIT),
     lọc quyền bác sĩ, từ chối UUID sai/thiếu hồ sơ, không sửa/hoàn tất lịch đã đóng.
  4. Đồng bộ hai chiều & Redis Cache: giữ thẻ `APT:`/`APPOINTMENT_REQUESTED` khi xác nhận sự cố, đồng bộ
     `INCIDENT_RESOLVED` và xóa cache Redis.
  5. Kiểm thử hồi quy Endpoint ASGI & Handler 422: kiểm tra toàn bộ API `/doctor/appointments`,
     `/patients/{id}/appointments`, `/incidents/acknowledge-all` và đảm bảo `main_app` trả 422 thay vì 500.
  6. ChatbotContextBuilder & AppointmentSchedulerService: lọc lịch hẹn theo nhà người dùng và phát nhắc lịch WS/FCM.
  7. Integration Test PostgreSQL thật: chạy trọn vòng đời tạo/dời/trùng/xác nhận/hoàn tất/hủy/xóa và dọn sạch DB.
"""

from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from typing import Dict, Optional
from unittest.mock import AsyncMock, MagicMock, patch
import uuid

from fastapi import FastAPI
import httpx
from pydantic import ValidationError
import pytest
from sqlalchemy import delete

from app.api.deps import get_current_user_optional
from app.api.rest.api import api_router
from app.api.websockets.vitals_ws import alert_clients
from app.core.database import AsyncSessionFactory, engine, get_db, get_redis
from app.crud import crud_doctor
from app.crud.crud_appointment import crud_appointment
from app.crud.crud_incident import crud_incident
from app.main import app as main_app
from app.models.appointment import Appointment, AppointmentReminder
from app.models.device import Device
from app.models.elderly_profile import ElderlyProfile
from app.models.house import House, HouseMember
from app.models.incident import Incident
from app.models.user import User
from app.schemas.appointment import (
    AppointmentCancelRequest,
    AppointmentCompleteRequest,
    AppointmentCreate,
    AppointmentStatusEnum,
    AppointmentUpdate,
    RecurrencePatternEnum,
    ReminderStatusEnum,
    ReminderTypeEnum,
    VisitTypeEnum,
)
from app.services.chatbot.context_builder import ChatbotContextBuilder
from app.services.notification.appointment_notify import (
    broadcast_alert_ws,
    extract_appointment_id,
    format_vn_dt,
    notify_doctor_appointment_confirmed,
)
from app.services.redis import redis_service
from app.services.scheduler.appointment_scheduler import AppointmentSchedulerService


class FakeRedis:
    """Bộ nhớ giả lập Redis trong RAM hỗ trợ `get`/`set`/`delete`/`scan` cho kiểm thử xóa cache."""

    # Khởi tạo kho lưu trữ từ điển trong bộ nhớ mô phỏng Redis cho kiểm thử
    def __init__(self):
        """Khởi tạo từ điển rỗng lưu cặp key-value chuỗi mô phỏng Redis."""
        self._store: Dict[str, str] = {}

    # Lấy giá trị chuỗi theo khóa từ bộ nhớ giả lập Redis bất đồng bộ
    async def get(self, key: str) -> Optional[str]:
        """Trả về giá trị chuỗi theo `key` hoặc `None` nếu không tồn tại."""
        return self._store.get(key)

    # Lưu cặp khóa và giá trị vào bộ nhớ giả lập Redis trong kiểm thử
    async def set(self, key: str, value: str, ex: Optional[int] = None) -> bool:
        """Ghi `value` vào `key` trong bộ nhớ giả (tham số TTL `ex` giữ cho khớp chữ ký)."""
        self._store[key] = value
        return True

    # Xóa một hoặc nhiều khóa khỏi bộ nhớ giả lập Redis và trả số lượng
    async def delete(self, *keys: str) -> int:
        """Xóa danh sách `keys` truyền vào và trả về tổng số khóa thực tế đã bị xóa."""
        deleted = 0
        for k in keys:
            if self._store.pop(k, None) is not None:
                deleted += 1
        return deleted

    # Tìm các khóa khớp mẫu ký tự đại diện trong bộ nhớ giả lập Redis
    async def scan(self, cursor: int = 0, match: str = "*", count: int = 100):
        """Quét toàn bộ khóa khớp mẫu glob `match` (dùng `fnmatch`) và trả cursor `0` báo hết trang."""
        import fnmatch
        matched = [k for k in list(self._store.keys()) if fnmatch.fnmatch(k, match)]
        return 0, matched


# Tạo đối tượng lịch hẹn giả lập phục vụ kiểm thử đơn vị hệ thống
def _make_mock_apt(
    *,
    apt_id: Optional[uuid.UUID] = None,
    doctor_id: Optional[uuid.UUID] = None,
    patient_id: Optional[uuid.UUID] = None,
    house_id: Optional[uuid.UUID] = None,
    status: str = "UPCOMING",
    visit_type: str = "HOME_VISIT",
    scheduled_at: Optional[datetime] = None,
    duration_minutes: int = 30,
    doctor_name: str = "BS. Trần Văn Minh",
    clinical_notes: Optional[str] = None,
    cancellation_reason: Optional[str] = None,
):
    """Helper dựng đối tượng lịch hẹn `SimpleNamespace` mô phỏng ORM `Appointment` với giá trị mặc định hợp lệ."""
    now = datetime.now(timezone.utc)
    return SimpleNamespace(
        id=apt_id or uuid.uuid4(),
        doctor_id=doctor_id,
        doctor=SimpleNamespace(full_name=doctor_name) if doctor_id else None,
        patient_id=patient_id or uuid.uuid4(),
        house_id=house_id,
        created_by=doctor_id,
        visit_type=visit_type,
        scheduled_at=scheduled_at or (now + timedelta(days=1)),
        duration_minutes=duration_minutes,
        location="Tại nhà",
        clinical_notes=clinical_notes,
        status=status,
        cancellation_reason=cancellation_reason,
        recurrence_pattern="NONE",
        parent_recurring_id=None,
        enable_speaker_reminder=True,
        reminders=[],
        created_at=now,
        updated_at=now,
    )


# ---------------------------------------------------------------------------
# 1. Existing Baseline Schema & Logic Tests (Preserved)
# ---------------------------------------------------------------------------


def test_appointment_create_valid():
    """Kiểm thử payload tạo lịch hẹn hợp lệ vượt qua kiểm tra schema `AppointmentCreate`."""
    future_time = datetime.now(timezone.utc) + timedelta(days=2)
    payload = {
        "patient_id": str(uuid.uuid4()),
        "patient_name": "Cụ Nguyễn Văn An",
        "scheduled_at": future_time.isoformat(),
        "duration_minutes": 45,
        "visit_type": "HOME_VISIT",
        "location": "Tại nhà (Khám tại gia)",
        "clinical_notes": "Đo huyết áp và kiểm tra đường huyết",
        "recurrence_pattern": "NONE",
        "recurrence_occurrences": 1,
    }
    model = AppointmentCreate.model_validate(payload)
    assert model.duration_minutes == 45
    assert model.visit_type == VisitTypeEnum.HOME_VISIT.value


def test_appointment_cancel_requires_reason():
    """Kiểm thử schema hủy lịch bắt buộc lý do có tối thiểu 3 ký tự sau khi cắt khoảng trắng."""
    with pytest.raises(ValidationError):
        AppointmentCancelRequest.model_validate({"cancellation_reason": "ab"})
    with pytest.raises(ValidationError):
        AppointmentCancelRequest.model_validate({"cancellation_reason": "   "})

    # Khoảng trắng hai đầu phải được tự động cắt bỏ (strip)
    valid = AppointmentCancelRequest.model_validate(
        {"cancellation_reason": "  Bệnh nhân có việc gia đình đột xuất  "}
    )
    assert valid.cancellation_reason == "Bệnh nhân có việc gia đình đột xuất"


def test_appointment_recurrence_occurrences_limit():
    """Kiểm thử giới hạn số lần lặp lịch định kỳ không vượt quá khoảng cho phép [1..12]."""
    future_time = datetime.now(timezone.utc) + timedelta(days=1)
    with pytest.raises(ValidationError):
        AppointmentCreate.model_validate({
            "patient_id": str(uuid.uuid4()),
            "scheduled_at": future_time.isoformat(),
            "recurrence_occurrences": 15,
        })


def test_appointment_update_schema():
    """Kiểm thử cập nhật từng phần (`AppointmentUpdate`) cho phép bỏ trống trường không sửa."""
    future_time = datetime.now(timezone.utc) + timedelta(days=5)
    update_data = AppointmentUpdate.model_validate({
        "scheduled_at": future_time.isoformat(),
        "clinical_notes": "Bác sĩ đổi lịch khám buổi chiều",
    })
    assert update_data.clinical_notes == "Bác sĩ đổi lịch khám buổi chiều"
    assert update_data.duration_minutes is None


def test_appointment_status_enum_values():
    """Kiểm thử các hằng số giá trị hợp lệ của `AppointmentStatusEnum`."""
    assert AppointmentStatusEnum.UPCOMING.value == "UPCOMING"
    assert AppointmentStatusEnum.COMPLETED.value == "COMPLETED"
    assert AppointmentStatusEnum.CANCELLED.value == "CANCELLED"


def test_appointment_recurrence_patterns():
    """Kiểm thử các mẫu lặp định kỳ được hỗ trợ trong `RecurrencePatternEnum`."""
    assert RecurrencePatternEnum.NONE.value == "NONE"
    assert RecurrencePatternEnum.WEEKLY.value == "WEEKLY"
    assert RecurrencePatternEnum.MONTHLY.value == "MONTHLY"
    assert RecurrencePatternEnum.QUARTERLY.value == "QUARTERLY"


def test_appointment_reminder_lead_time_calculation():
    """Kiểm thử phép tính mốc thời gian nhắc lịch trước 24 giờ và 2 giờ theo UTC."""
    scheduled = datetime(2026, 11, 15, 10, 0, 0, tzinfo=timezone.utc)
    t_24h = scheduled - timedelta(hours=24)
    t_2h = scheduled - timedelta(hours=2)

    assert t_24h == datetime(2026, 11, 14, 10, 0, 0, tzinfo=timezone.utc)
    assert t_2h == datetime(2026, 11, 15, 8, 0, 0, tzinfo=timezone.utc)


@pytest.mark.asyncio
async def test_same_day_different_hour_no_conflict():
    """Kiểm thử không báo xung đột khi DB không trả về lịch nào trùng trong ngày."""
    db = AsyncMock()
    res_mock = MagicMock()
    res_mock.all.return_value = []
    db.execute.return_value = res_mock

    conflict = await crud_appointment.check_conflict(
        db=db,
        start_time=datetime(2026, 11, 21, 9, 0, tzinfo=timezone.utc),
        duration_minutes=30,
        patient_id=uuid.uuid4(),
        doctor_id=uuid.uuid4(),
    )
    assert conflict is False


# ---------------------------------------------------------------------------
# 2. Schema Normalization, Legacy Store Retirement & Helper Tests
# ---------------------------------------------------------------------------


# Kiểm thử chuẩn hóa schema loại khám, thời lượng, yêu cầu hoàn tất và bỏ hẳn bộ nhớ đệm cũ.
def test_schema_visit_type_duration_and_complete_request():
    """
    Kiểm thử chuẩn hóa bí danh `visit_type` (`home` -> `HOME_VISIT`), biên thời lượng (5..240),
    `AppointmentCompleteRequest` và xác nhận đã gỡ bỏ bộ nhớ tạm `_APPOINTMENT_STORE` cũ.
    """
    future_time = datetime.now(timezone.utc) + timedelta(days=2)
    m_home = AppointmentCreate.model_validate({
        "patient_id": str(uuid.uuid4()),
        "scheduled_at": future_time.isoformat(),
        "duration_minutes": 10,
        "visit_type": "home",
        "recurrence_pattern": "weekly",
    })
    assert m_home.visit_type == VisitTypeEnum.HOME_VISIT.value
    assert m_home.duration_minutes == 10
    assert m_home.recurrence_pattern == RecurrencePatternEnum.WEEKLY.value

    m_tele = AppointmentCreate.model_validate({
        "patient_id": str(uuid.uuid4()),
        "scheduled_at": future_time.isoformat(),
        "visit_type": "telehealth",
    })
    assert m_tele.visit_type == VisitTypeEnum.TELEHEALTH.value

    # Thời lượng < 5 phút hoặc visit_type lạ phải ném ValidationError
    with pytest.raises(ValidationError):
        AppointmentCreate.model_validate({
            "patient_id": str(uuid.uuid4()),
            "scheduled_at": future_time.isoformat(),
            "duration_minutes": 4,
        })
    with pytest.raises(ValidationError):
        AppointmentCreate.model_validate({
            "patient_id": str(uuid.uuid4()),
            "scheduled_at": future_time.isoformat(),
            "visit_type": "INVALID_TYPE",
        })

    u_home = AppointmentUpdate.model_validate({"visit_type": "HOME", "duration_minutes": 5})
    assert u_home.visit_type == VisitTypeEnum.HOME_VISIT.value
    assert u_home.duration_minutes == 5

    c_empty = AppointmentCompleteRequest.model_validate({})
    assert c_empty.clinical_notes is None
    c_notes = AppointmentCompleteRequest.model_validate({"clinical_notes": "Sinh hiệu ổn định"})
    assert c_notes.clinical_notes == "Sinh hiệu ổn định"

    # Đảm bảo mã cũ lưu lịch hẹn trong RAM (_APPOINTMENT_STORE) đã bị xóa vĩnh viễn
    assert not hasattr(crud_doctor, "_APPOINTMENT_STORE")
    assert not hasattr(crud_doctor.crud_doctor, "delete_appointment")


# Kiểm thử định dạng ngày giờ Việt Nam và trích xuất UUID lịch hẹn
def test_format_vn_dt_and_extract_appointment_id():
    """Kiểm thử chuyển múi giờ UTC -> UTC+7 (`format_vn_dt`) và tách UUID từ thẻ `APT:<uuid>`."""
    assert format_vn_dt(None, "mặc định") == "mặc định"
    # 02:00 UTC tương ứng 09:00 giờ Việt Nam cùng ngày; 17:30 UTC là 00:30 ngày hôm sau
    assert format_vn_dt(datetime(2026, 11, 21, 2, 0)) == "09:00 ngày 21/11/2026"
    assert format_vn_dt(datetime(2026, 11, 21, 17, 30, tzinfo=timezone.utc)) == "00:30 ngày 22/11/2026"

    apt_id = str(uuid.uuid4())
    assert extract_appointment_id(f"APT:{apt_id}|PATIENT:{uuid.uuid4()}|BY_DOCTOR:{uuid.uuid4()}") == apt_id
    assert extract_appointment_id(apt_id) == apt_id
    assert extract_appointment_id("not-a-uuid") is None
    assert extract_appointment_id(None) is None


# Kiểm thử phát thông báo WebSocket tự động loại bỏ các kết nối đã đóng
@pytest.mark.asyncio
async def test_broadcast_alert_ws_prunes_dead_sockets():
    """Kiểm thử `broadcast_alert_ws` vẫn gửi tới socket sống và tự dọn socket lỗi khỏi `alert_clients`."""
    good_ws = AsyncMock()
    bad_ws = AsyncMock()
    bad_ws.send_text.side_effect = RuntimeError("closed")

    snapshot = list(alert_clients)
    alert_clients.clear()
    alert_clients.extend([bad_ws, good_ws])
    # Kiểm tra broadcast_alert_ws tự loại bỏ socket lỗi và luôn khôi phục danh sách alert_clients ban đầu trong khối finally.
    try:
        await broadcast_alert_ws({"type": "APPOINTMENT_DELETED", "appointment_id": "123"})
        good_ws.send_text.assert_awaited_once()
        assert bad_ws not in alert_clients
        assert good_ws in alert_clients
    finally:
        alert_clients.clear()
        alert_clients.extend(snapshot)


# ---------------------------------------------------------------------------
# 3. CRUD Overlap, Scoping & Status Transitions (Mocked DB)
# ---------------------------------------------------------------------------


# Kiểm thử ma trận kiểm tra xung đột giờ khám và quy tắc hai khung giờ sát nhau.
@pytest.mark.asyncio
async def test_check_conflict_overlap_and_back_to_back_matrix():
    """
    Kiểm thử ma trận kiểm tra trùng lịch `check_conflict`:
    - `CLINIC`: cho phép đặt sát giờ (09:30 sau 09:00-09:30), chặn nếu đè thời gian.
    - Chuẩn hóa múi giờ `+07:00` về UTC khi so sánh.
    - `HOME_VISIT`: áp dụng khoảng đệm di chuyển ±60 phút so với lịch khác.
    """
    existing_start = datetime(2026, 11, 21, 9, 0, tzinfo=timezone.utc)

    # Hàm giả lập truy vấn DB để kiểm tra xung đột giờ khám theo thời lượng và quy tắc đệm di chuyển.
    async def _run_check(
        cand_start: datetime,
        cand_dur: int,
        stored_dur: int = 30,
        stored_visit_type: str = "CLINIC",
        new_visit_type: str = "CLINIC",
    ) -> bool:
        """Dựng DB mock trả về 1 lịch đang có lúc 09:00 UTC rồi gọi `crud_appointment.check_conflict`."""
        db = AsyncMock()
        res_mock = MagicMock()
        res_mock.all.return_value = [(uuid.uuid4(), existing_start, stored_dur, stored_visit_type)]
        db.execute.return_value = res_mock
        return await crud_appointment.check_conflict(
            db=db,
            start_time=cand_start,
            duration_minutes=cand_dur,
            patient_id=uuid.uuid4(),
            doctor_id=uuid.uuid4(),
            visit_type=new_visit_type,
        )

    # CLINIC: Same day non-overlapping (14:00 vs 09:00)
    assert await _run_check(datetime(2026, 11, 21, 14, 0, tzinfo=timezone.utc), 30) is False
    # CLINIC: Back-to-back after (09:30 vs 09:00 30m) -> False
    assert await _run_check(datetime(2026, 11, 21, 9, 30, tzinfo=timezone.utc), 30) is False
    # CLINIC: Back-to-back before (08:30 30m vs 09:00) -> False
    assert await _run_check(datetime(2026, 11, 21, 8, 30, tzinfo=timezone.utc), 30) is False
    # CLINIC: Partial overlap (09:15 30m vs 09:00 30m) -> True
    assert await _run_check(datetime(2026, 11, 21, 9, 15, tzinfo=timezone.utc), 30) is True
    # CLINIC: Duration overlap (09:30 30m vs 09:00 60m) -> True
    assert await _run_check(datetime(2026, 11, 21, 9, 30, tzinfo=timezone.utc), 30, stored_dur=60) is True
    # Naive +07:00 equivalence: 16:00+07:00 == 09:00Z -> True
    vn_tz = timezone(timedelta(hours=7))
    assert await _run_check(datetime(2026, 11, 21, 16, 0, tzinfo=vn_tz), 30) is True

    # HOME_VISIT ±60m travel buffer rules: cách 30 phút bị chặn (True), cách đủ 60 phút thì hợp lệ (False)
    assert await _run_check(
        datetime(2026, 11, 21, 9, 30, tzinfo=timezone.utc), 30,
        stored_visit_type="HOME_VISIT", new_visit_type="CLINIC",
    ) is True
    assert await _run_check(
        datetime(2026, 11, 21, 8, 30, tzinfo=timezone.utc), 30,
        stored_visit_type="CLINIC", new_visit_type="HOME_VISIT",
    ) is True
    assert await _run_check(
        datetime(2026, 11, 21, 10, 0, tzinfo=timezone.utc), 30,
        stored_visit_type="HOME_VISIT", new_visit_type="HOME_VISIT",
    ) is False
    assert await _run_check(
        datetime(2026, 11, 21, 8, 0, tzinfo=timezone.utc), 30,
        stored_visit_type="HOME_VISIT", new_visit_type="HOME_VISIT",
    ) is False


# Kiểm thử phân quyền truy vấn CRUD lịch hẹn và xử lý lỗi dữ liệu
@pytest.mark.asyncio
async def test_crud_scoping_and_validation_errors():
    """
    Kiểm thử câu SQL lọc `get_appointments(status="ALL")`, bắt lỗi UUID/hồ sơ thiếu khi tạo lịch,
    và kiểm soát chuyển đổi trạng thái trong `update_appointment`/`mark_completed`.
    """
    db = AsyncMock()
    res_mock = MagicMock()
    res_mock.scalars.return_value.all.return_value = []
    db.execute.return_value = res_mock

    doc_id = uuid.uuid4()
    await crud_appointment.get_appointments(db=db, doctor_id=doc_id, status="ALL")
    stmt_sql = str(db.execute.call_args[0][0])
    # Khi status="ALL" thì câu SQL không được lọc theo status, và doctor_id không bị ghép IS NULL
    assert "appointments.doctor_id IS NULL" not in stmt_sql
    assert "appointments.status =" not in stmt_sql

    # Invalid patient UUID & missing ElderlyProfile raise ValueError
    bad_payload = AppointmentCreate(
        patient_id="not-a-uuid",
        scheduled_at=datetime.now(timezone.utc) + timedelta(days=1),
    )
    with pytest.raises(ValueError, match="ID bệnh nhân không hợp lệ"):
        await crud_appointment.create_appointment_series(db, bad_payload, doctor_id=doc_id)

    missing_res = MagicMock()
    missing_res.scalar_one_or_none.return_value = None
    db.execute.return_value = missing_res
    missing_payload = AppointmentCreate(
        patient_id=str(uuid.uuid4()),
        scheduled_at=datetime.now(timezone.utc) + timedelta(days=1),
    )
    with pytest.raises(ValueError, match="Không tìm thấy hồ sơ người cao tuổi"):
        await crud_appointment.create_appointment_series(db, missing_payload, doctor_id=doc_id)

    # update_appointment / mark_completed: trả None nếu không thấy bản ghi, ném ValueError nếu đã COMPLETED
    with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=None)):
        assert await crud_appointment.update_appointment(db, uuid.uuid4(), AppointmentUpdate()) is None
        assert await crud_appointment.mark_completed(db, uuid.uuid4()) is None

    completed_apt = _make_mock_apt(status="COMPLETED")
    with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=completed_apt)):
        with pytest.raises(ValueError, match="UPCOMING"):
            await crud_appointment.update_appointment(db, completed_apt.id, AppointmentUpdate())
        with pytest.raises(ValueError, match="hoàn tất"):
            await crud_appointment.mark_completed(db, completed_apt.id)

    upcoming_apt = _make_mock_apt(status="UPCOMING")
    with patch.object(crud_appointment, "get_by_id", AsyncMock(side_effect=[upcoming_apt, upcoming_apt])):
        await crud_appointment.mark_completed(db, upcoming_apt.id, clinical_notes="  Huyết áp 120/80  ")
        assert upcoming_apt.status == AppointmentStatusEnum.COMPLETED.value
        assert upcoming_apt.clinical_notes == "Huyết áp 120/80"


# ---------------------------------------------------------------------------
# 4. Two-Way Sync, Incidents & Redis Cache Invalidation
# ---------------------------------------------------------------------------


# Kiểm thử acknowledge sự cố vẫn bảo toàn thẻ metadata APT và APPOINTMENT_REQUESTED.
@pytest.mark.asyncio
async def test_crud_incident_acknowledge_preserves_apt_and_requested_tags():
    """Kiểm thử `crud_incident.acknowledge` thêm ghi chú xác nhận mà không xóa thẻ `USER:`/`APT:`/`APPOINTMENT_REQUESTED`."""
    apt_id = uuid.uuid4()
    user_id = uuid.uuid4()
    inc = SimpleNamespace(
        id=uuid.uuid4(),
        notes=f"USER:{user_id}|APPOINTMENT_REQUESTED|APT:{apt_id}",
        is_acknowledged=False,
        acknowledged_at=None,
        acknowledged_by=None,
    )
    db = AsyncMock()
    with patch.object(crud_incident, "get", AsyncMock(return_value=inc)):
        updated = await crud_incident.acknowledge(db, inc.id, notes="Gia đình đã xác nhận", acknowledged_by=user_id)
    assert f"USER:{user_id}" in updated.notes
    assert f"APT:{apt_id}" in updated.notes
    assert "APPOINTMENT_REQUESTED" in updated.notes


# Kiểm thử xác nhận lịch hẹn đồng bộ trạng thái sự cố và xóa cache Redis
@pytest.mark.asyncio
async def test_notify_doctor_appointment_confirmed_syncs_incident_id_and_cache():
    """
    Kiểm thử `notify_doctor_appointment_confirmed`:
    - Từ chối lịch không ở trạng thái `UPCOMING` (`ValueError`).
    - Khi xác nhận thành công: đánh dấu `old_inc.is_acknowledged = True`, xóa khóa `cache:incidents:*`
      trên `FakeRedis` và phát sự kiện WebSocket `INCIDENT_RESOLVED` kèm đúng `incident_id` và `appointment_id`.
    """
    apt_id = uuid.uuid4()
    doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    inc_id = uuid.uuid4()
    dev_id = uuid.uuid4()

    apt = _make_mock_apt(apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, status="UPCOMING")
    old_inc = SimpleNamespace(
        id=inc_id,
        alert_type="APPOINTMENT_SCHEDULED",
        notes=f"APT:{apt_id}|PATIENT:{pat_id}|NAME:Cụ An|BY_DOCTOR:{doc_id}",
        is_acknowledged=False,
        acknowledged_at=None,
        acknowledged_by=None,
    )
    eld = SimpleNamespace(id=pat_id, full_name="Cụ Nguyễn Văn An", house_id=house_id)

    # Test non-UPCOMING rejection first
    done_apt = _make_mock_apt(apt_id=apt_id, status="CANCELLED")
    db_err = AsyncMock()
    res_done = MagicMock()
    res_done.scalar_one_or_none.return_value = done_apt
    db_err.execute.return_value = res_done
    with pytest.raises(ValueError, match="UPCOMING"):
        await notify_doctor_appointment_confirmed(db_err, f"APT:{apt_id}|PATIENT:{pat_id}")

    # Test full happy path: chuẩn bị 6 kết quả execute tuần tự cho các truy vấn nội bộ
    db = AsyncMock()
    db.add = MagicMock()
    r1 = MagicMock(); r1.scalar_one_or_none.return_value = apt
    r2 = MagicMock(); r2.scalars.return_value.all.return_value = [old_inc]
    r3 = MagicMock(); r3.scalar_one_or_none.return_value = eld
    r4 = MagicMock(); r4.scalar_one_or_none.return_value = dev_id
    r5 = MagicMock(); r5.scalar_one_or_none.return_value = None
    r6 = MagicMock(); r6.scalar_one_or_none.return_value = apt
    db.execute.side_effect = [r1, r2, r3, r4, r5, r6]
    db.get.return_value = None

    fake_redis = FakeRedis()
    await fake_redis.set("cache:incidents:u_1", "[]")
    ws_messages: list[dict] = []

    # Hàm giả lập thu thập payload WebSocket phát ra khi xác nhận lịch hẹn để kiểm tra sự kiện INCIDENT_RESOLVED.
    async def _capture_ws(payload: dict):
        """Lưu lại các thông điệp WebSocket phát ra vào danh sách `ws_messages`."""
        ws_messages.append(payload)

    with (
        patch.object(redis_service, "_client", AsyncMock(return_value=fake_redis)),
        patch("app.services.notification.appointment_notify.broadcast_alert_ws", side_effect=_capture_ws),
    ):
        result = await notify_doctor_appointment_confirmed(
            db, f"APT:{apt_id}|PATIENT:{pat_id}|BY_DOCTOR:{doc_id}"
        )

    assert result.id == apt_id
    assert old_inc.is_acknowledged is True
    # Cache sự cố cũ phải bị xóa khỏi Redis để client tải lại trạng thái mới
    assert "cache:incidents:u_1" not in fake_redis._store
    resolved_msgs = [m for m in ws_messages if m.get("type") == "INCIDENT_RESOLVED"]
    assert len(resolved_msgs) == 1
    assert resolved_msgs[0]["incident_id"] == str(inc_id)
    assert resolved_msgs[0]["appointment_id"] == str(apt_id)


# ---------------------------------------------------------------------------
# 5. ASGI Endpoint Regression Tests (Mocked DB, Zero Remote Writes)
# ---------------------------------------------------------------------------


# Kiểm thử hồi quy ASGI các endpoint lịch hẹn về UUID, RBAC, tên bệnh nhân và đồng bộ vòng đời.
@pytest.mark.asyncio
async def test_endpoints_uuid_rbac_patient_name_and_lifecycle_sync():
    """
    Kiểm thử hồi quy luồng ASGI đầy đủ cho các endpoint bác sĩ, bệnh nhân và sự cố:
    1. Lỗi UUID (400), sai vai trò (403) và phạm vi `DEMO_DOCTOR_ID` khi chưa đăng nhập.
    2. API phía bệnh nhân chặn UUID sai (400) và thiếu hồ sơ (404).
    3. Xác nhận lịch kiểm tra đúng `patient_id` (400/404).
    4. Bác sĩ tạo lịch chuẩn hóa `HOME` -> `HOME_VISIT`, gắn `BY_DOCTOR:` và trả `patient_name` thật.
    5. Quyền sở hữu bác sĩ (403), chặn sửa/hoàn tất lịch đã đóng (400), đồng bộ `APPOINTMENT_COMPLETED`/`INCIDENT_RESOLVED`,
       và `DELETE` phát `APPOINTMENT_DELETED`.
    6. `acknowledge-all` bỏ qua `APPOINTMENT_REQUESTED` và chỉ xác nhận lời mời từ bác sĩ.
    """
    app = FastAPI()
    app.include_router(api_router, prefix="/api/v1")

    doc_id = uuid.uuid4()
    other_doc_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    house_id = uuid.uuid4()
    apt_id = uuid.uuid4()
    inc_id = uuid.uuid4()

    doctor_user = SimpleNamespace(id=doc_id, role="doctor", full_name="BS. Lê Minh", is_active=True)
    family_user = SimpleNamespace(id=uuid.uuid4(), role="member", full_name="Con Cả", is_active=True)
    eld = SimpleNamespace(id=pat_id, house_id=house_id, full_name="Cụ Trần Thị Lan")

    mock_db = AsyncMock()
    mock_db.add = MagicMock()
    state = {"current_user": doctor_user}
    app.dependency_overrides[get_db] = lambda: mock_db
    app.dependency_overrides[get_current_user_optional] = lambda: state["current_user"]

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        # 1. Invalid patient_id on GET /doctor/appointments -> 400
        res = await client.get("/api/v1/doctor/appointments?patient_id=not-a-uuid")
        assert res.status_code == 400

        # 2. Wrong role on GET /doctor/appointments -> 403
        state["current_user"] = family_user
        res_403 = await client.get("/api/v1/doctor/appointments")
        assert res_403.status_code == 403

        # 3. Unauthenticated GET /doctor/appointments -> scoped to DEMO_DOCTOR_ID
        state["current_user"] = None
        with patch.object(crud_appointment, "get_appointments", AsyncMock(return_value=[])) as m_get:
            res_anon = await client.get("/api/v1/doctor/appointments")
            assert res_anon.status_code == 200
            assert m_get.call_args.kwargs["doctor_id"] == uuid.UUID("b3333333-b4e1-4b08-b2d3-d949a0eb075c")

        # 4. Patient endpoints reject invalid UUID (400) & missing ElderlyProfile (404)
        state["current_user"] = family_user
        assert (await client.get("/api/v1/patients/1/appointments")).status_code == 400
        assert (
            await client.post(
                "/api/v1/patients/1/appointments",
                json={"patient_id": "1", "scheduled_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()},
            )
        ).status_code == 400

        mock_db.get.return_value = None
        assert (
            await client.post(
                f"/api/v1/patients/{uuid.uuid4()}/appointments",
                json={"patient_id": str(uuid.uuid4()), "scheduled_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()},
            )
        ).status_code == 404

        # 5. Confirm with mismatched patient_id -> 404; invalid patient_id -> 400
        apt_existing = _make_mock_apt(apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id)
        with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=apt_existing)):
            assert (await client.post(f"/api/v1/patients/bad-id/appointments/{apt_id}/confirm")).status_code == 400
            assert (await client.post(f"/api/v1/patients/{uuid.uuid4()}/appointments/{apt_id}/confirm")).status_code == 404

        # 6. Doctor POST /doctor/appointments: normalizes HOME, duration=10, tags BY_DOCTOR, real patient_name
        state["current_user"] = doctor_user
        created_apt = _make_mock_apt(
            apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id,
            visit_type="HOME_VISIT", duration_minutes=10, doctor_name="BS. Lê Minh",
        )
        mock_db.get.return_value = eld
        mock_db.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=uuid.uuid4()))
        with (
            patch.object(crud_appointment, "create_appointment_series", AsyncMock(return_value=(created_apt, 1, 2))),
            patch("app.api.rest.endpoints.doctor.doctor.broadcast_alert_ws", AsyncMock()) as m_ws,
            patch("app.api.rest.endpoints.doctor.doctor.send_appointment_fcm", AsyncMock()),
            patch("app.api.rest.endpoints.doctor.doctor._invalidate_incidents_cache_safe", AsyncMock()) as m_cache,
        ):
            res_post = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(pat_id),
                    "scheduled_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
                    "duration_minutes": 10,
                    "visit_type": "HOME",
                },
            )
            assert res_post.status_code == 201
            body = res_post.json()
            assert body["visit_type"] == "HOME_VISIT"
            assert body["duration_minutes"] == 10
            assert body["patient_name"] == "Cụ Trần Thị Lan"
            ws_arg = m_ws.call_args[0][0]
            assert f"BY_DOCTOR:{doc_id}" in ws_arg["data"]["notes"]
            m_cache.assert_awaited()

        # 7. Doctor PUT /complete /delete: ownership 403, non-UPCOMING 400, empty/notes complete, DELETE 404 vs 200 (APPOINTMENT_DELETED)
        other_apt = _make_mock_apt(apt_id=apt_id, doctor_id=other_doc_id, patient_id=pat_id)
        with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=other_apt)):
            assert (await client.put(f"/api/v1/doctor/appointments/{apt_id}", json={"location": "PK"})).status_code == 403

        done_apt = _make_mock_apt(apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, status="COMPLETED")
        with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=done_apt)):
            assert (await client.put(f"/api/v1/doctor/appointments/{apt_id}", json={"location": "PK"})).status_code == 400
            assert (await client.post(f"/api/v1/doctor/appointments/{apt_id}/complete")).status_code == 400

        # Complete with empty body & check APPOINTMENT_COMPLETED + INCIDENT_RESOLVED + real patient_name
        up_apt = _make_mock_apt(apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, status="UPCOMING")
        fin_apt = _make_mock_apt(apt_id=apt_id, doctor_id=doc_id, patient_id=pat_id, house_id=house_id, status="COMPLETED")
        rel_inc = SimpleNamespace(id=inc_id, is_acknowledged=False, acknowledged_at=None, acknowledged_by=None)
        mock_db.execute.return_value = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[rel_inc]))))
        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=up_apt)),
            patch.object(crud_appointment, "mark_completed", AsyncMock(return_value=fin_apt)),
            patch("app.api.rest.endpoints.doctor.doctor.broadcast_alert_ws", AsyncMock()) as m_ws_done,
            patch("app.api.rest.endpoints.doctor.doctor._invalidate_incidents_cache_safe", AsyncMock()) as m_cache_done,
        ):
            res_comp = await client.post(f"/api/v1/doctor/appointments/{apt_id}/complete")
            assert res_comp.status_code == 200
            assert res_comp.json()["patient_name"] == "Cụ Trần Thị Lan"
            assert rel_inc.is_acknowledged is True
            ws_types = [c[0][0]["type"] for c in m_ws_done.call_args_list]
            assert "APPOINTMENT_COMPLETED" in ws_types
            assert "INCIDENT_RESOLVED" in ws_types
            m_cache_done.assert_awaited()

        # DELETE missing / invalid UUID -> 404; valid -> 200 with APPOINTMENT_DELETED (not ALERT_NEW)
        assert (await client.delete("/api/v1/doctor/appointments/not-a-uuid")).status_code == 404
        with patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=None)):
            assert (await client.delete(f"/api/v1/doctor/appointments/{apt_id}")).status_code == 404

        mock_db.execute.return_value = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[]))))
        with (
            patch.object(crud_appointment, "get_by_id", AsyncMock(return_value=up_apt)),
            patch.object(crud_appointment, "delete_appointment", AsyncMock(return_value=True)),
            patch("app.api.rest.endpoints.doctor.doctor.broadcast_alert_ws", AsyncMock()) as m_ws_del,
            patch("app.api.rest.endpoints.doctor.doctor._invalidate_incidents_cache_safe", AsyncMock()) as m_cache_del,
        ):
            res_del = await client.delete(f"/api/v1/doctor/appointments/{apt_id}")
            assert res_del.status_code == 200
            del_payload = m_ws_del.call_args[0][0]
            assert del_payload["type"] == "APPOINTMENT_DELETED"
            assert del_payload["alert_type"] == "APPOINTMENT_DELETED"
            m_cache_del.assert_awaited()

        # 8. Incidents acknowledge-all skips APPOINTMENT_REQUESTED and triggers confirm for scheduled invite
        req_inc = SimpleNamespace(
            id=uuid.uuid4(),
            alert_type="APPOINTMENT_SCHEDULED",
            is_acknowledged=False,
            notes=f"PATIENT:{pat_id}|APPOINTMENT_REQUESTED|APT:{uuid.uuid4()}",
        )
        sched_apt_id = uuid.uuid4()
        sched_inc = SimpleNamespace(
            id=uuid.uuid4(),
            alert_type="APPOINTMENT_SCHEDULED",
            is_acknowledged=False,
            notes=f"APT:{sched_apt_id}|PATIENT:{pat_id}",
        )
        with (
            patch.object(crud_incident, "list", AsyncMock(return_value=[req_inc, sched_inc])),
            patch.object(crud_incident, "acknowledge_all", AsyncMock(return_value=2)),
            patch(
                "app.services.notification.appointment_notify.notify_doctor_appointment_confirmed",
                AsyncMock(),
            ) as m_confirm,
        ):
            res_ack_all = await client.post("/api/v1/incidents/acknowledge-all")
            assert res_ack_all.status_code == 200
            m_confirm.assert_awaited_once()
            assert m_confirm.call_args.kwargs["appointment_id"] == str(sched_apt_id)


@pytest.mark.asyncio
async def test_main_app_validation_handler_returns_422_on_value_error():
    """Kiểm thử handler lỗi validation của `app.main.app` trả về HTTP 422 chuẩn (không bị 500 khi serialize `ValueError`)."""
    mock_db = AsyncMock()
    doc_user = SimpleNamespace(id=uuid.uuid4(), role="doctor", full_name="BS. Test", is_active=True)
    pat_id = str(uuid.uuid4())
    apt_id = str(uuid.uuid4())
    future_iso = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()

    snapshot = dict(main_app.dependency_overrides)
    main_app.dependency_overrides[get_db] = lambda: mock_db
    main_app.dependency_overrides[get_current_user_optional] = lambda: doc_user
    # Gửi các payload lỗi schema tới main_app xác nhận trả HTTP 422 và luôn khôi phục dependency_overrides ở khối finally.
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main_app, raise_app_exceptions=False),
            base_url="http://test",
        ) as client:
            cases = [
                (
                    "POST",
                    "/api/v1/doctor/appointments",
                    {"patient_id": pat_id, "scheduled_at": future_iso, "visit_type": "SURGERY"},
                ),
                (
                    "POST",
                    "/api/v1/doctor/appointments",
                    {"patient_id": pat_id, "scheduled_at": future_iso, "recurrence_pattern": "DAILY"},
                ),
                (
                    "PUT",
                    f"/api/v1/doctor/appointments/{apt_id}",
                    {"visit_type": "BAD_TYPE"},
                ),
                (
                    "POST",
                    f"/api/v1/patients/{pat_id}/appointments",
                    {"patient_id": pat_id, "scheduled_at": future_iso, "visit_type": "BAD_TYPE"},
                ),
            ]
            for method, url, payload in cases:
                res = await client.request(method, url, json=payload)
                assert res.status_code == 422, f"{method} {url} returned {res.status_code}: {res.text}"
                body = res.json()
                assert "detail" in body
                assert isinstance(body.get("errors"), list) and len(body["errors"]) > 0
    finally:
        main_app.dependency_overrides.clear()
        main_app.dependency_overrides.update(snapshot)


# ---------------------------------------------------------------------------
# 6. Context Builder Scoping & Scheduler Dispatch
# ---------------------------------------------------------------------------


# Kiểm thử ChatbotContextBuilder chỉ lấy lịch hẹn thuộc nhà người dùng và định dạng giờ VN.
@pytest.mark.asyncio
async def test_context_builder_scopes_appointments_and_formats_vn_dt():
    """
    Kiểm thử `ChatbotContextBuilder.get_realtime_context`:
    - Nếu người dùng không có nhà/hồ sơ người cao tuổi, tuyệt đối không truy vấn bảng `appointments`.
    - Nếu có nhà, câu truy vấn lịch hẹn phải lọc theo `patient_id IN (...)` và `scheduled_at >=`,
      đồng thời định dạng giờ hiển thị sang giờ Việt Nam (UTC+7).
    """
    builder = ChatbotContextBuilder()
    user_no_house = uuid.uuid4()
    db_empty = AsyncMock()
    # crud_vital + crud_incident mocked; hm_res, ho_res, doc_res, doc_sys_res return empty
    db_empty.execute.return_value = MagicMock(
        scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[]))),
        scalar_one_or_none=MagicMock(return_value=None),
    )
    with (
        patch("app.services.chatbot.context_builder.crud_vital.get_current_for_user", AsyncMock(return_value=None)),
        patch("app.services.chatbot.context_builder.crud_incident.list", AsyncMock(return_value=[])),
    ):
        ctx_empty = await builder.get_realtime_context(db=db_empty, user_id=user_no_house)
    assert ctx_empty["appointment"] is None
    # Verify no Appointment query was issued when user has no house/elderly
    executed_sqls = [str(c[0][0]) for c in db_empty.execute.call_args_list]
    assert not any("FROM appointments" in s for s in executed_sqls)

    # When house + elderly exist, Appointment query must filter by patient_id/house_id and scheduled_at >= now
    user_with_house = uuid.uuid4()
    house_id = uuid.uuid4()
    elderly_id = uuid.uuid4()
    eld = SimpleNamespace(
        id=elderly_id, full_name="Cụ Ba", birth_year=1945, gender="MALE",
        medical_history="THA", emergency_contact_phone="0909",
    )
    future_apt = SimpleNamespace(
        scheduled_at=datetime(2026, 12, 1, 2, 0, tzinfo=timezone.utc),
        location="Tại nhà",
        visit_type="HOME_VISIT",
        clinical_notes="Nhịn ăn sáng",
    )
    db_scoped = AsyncMock()
    r_hm = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[house_id]))))
    r_ho = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[]))))
    r_prof = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[eld]))))
    r_doc1 = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
    r_doc2 = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
    r_apt = MagicMock(scalar_one_or_none=MagicMock(return_value=future_apt))
    db_scoped.execute.side_effect = [r_hm, r_ho, r_prof, r_doc1, r_doc2, r_apt]
    with (
        patch("app.services.chatbot.context_builder.crud_vital.get_current_for_user", AsyncMock(return_value=None)),
        patch("app.services.chatbot.context_builder.crud_incident.list", AsyncMock(return_value=[])),
    ):
        ctx_scoped = await builder.get_realtime_context(db=db_scoped, user_id=user_with_house)

    # 02:00 UTC -> 09:00 ngày 01/12/2026 theo giờ Việt Nam
    assert ctx_scoped["appointment"]["scheduled_at"] == "09:00 ngày 01/12/2026"
    apt_sql = str(db_scoped.execute.call_args_list[-1][0][0])
    assert "appointments.patient_id IN" in apt_sql
    assert "appointments.scheduled_at >=" in apt_sql


# Kiểm thử bộ lập lịch gửi nhắc hẹn WebSocket, FCM và đánh dấu đã gửi
@pytest.mark.asyncio
async def test_appointment_scheduler_dispatches_ws_fcm_and_marks_sent():
    """Kiểm thử `AppointmentSchedulerService._dispatch_reminder` phát `APPOINTMENT_REMINDER` WS + FCM và đánh dấu `SENT`."""
    scheduler = AppointmentSchedulerService()
    apt_id = uuid.uuid4()
    pat_id = uuid.uuid4()
    doc_id = uuid.uuid4()
    house_id = uuid.uuid4()
    apt = _make_mock_apt(
        apt_id=apt_id,
        doctor_id=doc_id,
        patient_id=pat_id,
        house_id=house_id,
        scheduled_at=datetime(2026, 12, 1, 2, 0, tzinfo=timezone.utc),
    )
    reminder = SimpleNamespace(
        id=uuid.uuid4(),
        appointment=apt,
        reminder_type=ReminderTypeEnum.BEFORE_24H.value,
        status=ReminderStatusEnum.PENDING.value,
        sent_at=None,
    )
    db = AsyncMock()
    db.execute.return_value = MagicMock(first=MagicMock(return_value=("Cụ Năm", house_id)))

    with (
        patch("app.services.scheduler.appointment_scheduler.broadcast_alert_ws", AsyncMock()) as m_ws,
        patch("app.services.scheduler.appointment_scheduler.send_appointment_fcm", AsyncMock()) as m_fcm,
    ):
        await scheduler._dispatch_reminder(db, reminder)

    assert reminder.status == ReminderStatusEnum.SENT.value
    assert reminder.sent_at is not None
    ws_payload = m_ws.call_args[0][0]
    assert ws_payload["type"] == "APPOINTMENT_REMINDER"
    assert "09:00 ngày 01/12/2026" in ws_payload["data"]["message"]
    m_fcm.assert_awaited_once()
    db.commit.assert_awaited()


# ---------------------------------------------------------------------------
# 7. Consolidated PostgreSQL Integration Test (Orphan-Free try/finally)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_postgres_full_appointment_lifecycle_and_conflict_cleanup():
    """
    Kiểm thử tích hợp toàn vẹn trên cơ sở dữ liệu PostgreSQL thật (không để lại bản ghi mồ côi):
    - Cùng ngày khác giờ (09:00 CLINIC 30p + 14:00 HOME->HOME_VISIT 30p) -> 201.
    - Lịch CLINIC sát giờ liền kề (09:30 sau 09:00-09:30) -> 201.
    - Quy tắc đệm di chuyển ±60p cho HOME_VISIT (14:30 CLINIC đụng 14:00 HOME_VISIT) -> 409.
    - Trùng khung giờ (09:15 và 09:45) -> 409.
    - `GET ?status=ALL`, `PUT` dời lịch (409 khi trùng, 200 khi trống), xác nhận hai chiều qua sự cố,
      `POST /complete` kèm ghi chú lâm sàng, `POST /cancel`, `DELETE` 200 rồi 404.
    - Khối `finally` dọn sạch toàn bộ dữ liệu theo đúng thứ tự ngược khóa ngoại (FK).
    """
    await engine.dispose()
    doc_id = uuid.uuid4()
    owner_id = uuid.uuid4()
    house_id = uuid.uuid4()
    elderly_id = uuid.uuid4()
    dev_id = uuid.uuid4()
    suffix = doc_id.hex[:8]

    # Tạo đầy đủ dữ liệu mẫu trong DB thật: bác sĩ, chủ hộ, nhà, phân công bác sĩ, hồ sơ người cao tuổi và thiết bị
    async with AsyncSessionFactory() as setup_db:
        doc_user = User(
            id=doc_id,
            full_name=f"BS Test {suffix}",
            hashed_password="x",
            phone=f"098{suffix[:7]}",
            role="doctor",
            is_active=True,
        )
        owner_user = User(
            id=owner_id,
            full_name=f"Family Test {suffix}",
            hashed_password="x",
            phone=f"097{suffix[:7]}",
            role="owner",
            is_active=True,
        )
        house = House(id=house_id, owner_id=owner_id, name=f"House {suffix}")
        hm_doc = HouseMember(
            house_id=house_id,
            user_id=doc_id,
            role_in_house="DOCTOR",
            status="ACTIVE",
            can_view_health=True,
        )
        elderly = ElderlyProfile(id=elderly_id, house_id=house_id, full_name="Cụ Test Đồng Bộ")
        device = Device(
            id=dev_id,
            device_id=f"TEST_DEV_{suffix}",
            name="Test Hub",
            device_type="EDGE_HUB",
            owner_id=owner_id,
            house_id=house_id,
            elderly_id=elderly_id,
        )
        setup_db.add_all([doc_user, owner_user, house, hm_doc, elderly, device])
        await setup_db.commit()

    app = FastAPI()
    app.include_router(api_router, prefix="/api/v1")
    fake_redis = FakeRedis()
    current_actor = {"user": doc_user}
    app.dependency_overrides[get_current_user_optional] = lambda: current_actor["user"]
    app.dependency_overrides[get_redis] = lambda: fake_redis

    day = datetime.now(timezone.utc).replace(hour=9, minute=0, second=0, microsecond=0) + timedelta(days=7)

    # Thực thi luồng tích hợp vòng đời lịch hẹn trên PostgreSQL thật và luôn dọn sạch bản ghi theo thứ tự FK ở finally.
    try:
        with patch.object(redis_service, "_client", AsyncMock(return_value=fake_redis)):
          async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # 1. Tạo lịch 09:00 CLINIC (30 phút)
            r1 = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(elderly_id),
                    "scheduled_at": day.isoformat(),
                    "duration_minutes": 30,
                    "visit_type": "CLINIC",
                },
            )
            assert r1.status_code == 201
            apt1_id = r1.json()["id"]
            assert r1.json()["visit_type"] == "CLINIC"
            assert r1.json()["patient_name"] == "Cụ Test Đồng Bộ"

            # 2. Tạo lịch cùng ngày khác giờ 14:00 HOME -> chuẩn hóa thành HOME_VISIT -> 201
            r2 = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(elderly_id),
                    "scheduled_at": day.replace(hour=14, minute=0).isoformat(),
                    "duration_minutes": 30,
                    "visit_type": "HOME",
                },
            )
            assert r2.status_code == 201
            apt2_id = r2.json()["id"]
            assert r2.json()["visit_type"] == "HOME_VISIT"

            # 3. Đặt lịch CLINIC sát giờ 09:30 (30 phút) ngay sau 09:00 CLINIC -> 201
            r3 = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(elderly_id),
                    "scheduled_at": day.replace(hour=9, minute=30).isoformat(),
                    "duration_minutes": 30,
                    "visit_type": "CLINIC",
                },
            )
            assert r3.status_code == 201
            apt3_id = r3.json()["id"]

            # 3b. Kiểm tra khoảng đệm ±60 phút của HOME_VISIT: 14:30 CLINIC bị chặn 409 vì đụng 14:00 HOME_VISIT
            r_home_buf = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(elderly_id),
                    "scheduled_at": day.replace(hour=14, minute=30).isoformat(),
                    "duration_minutes": 30,
                    "visit_type": "CLINIC",
                },
            )
            assert r_home_buf.status_code == 409

            # 4. Các khung giờ chồng chéo 09:15 và 09:45 -> 409 Conflict
            r_ov1 = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(elderly_id),
                    "scheduled_at": day.replace(hour=9, minute=15).isoformat(),
                    "duration_minutes": 30,
                    "visit_type": "CLINIC",
                },
            )
            assert r_ov1.status_code == 409

            r_ov2 = await client.post(
                "/api/v1/doctor/appointments",
                json={
                    "patient_id": str(elderly_id),
                    "scheduled_at": day.replace(hour=9, minute=45).isoformat(),
                    "duration_minutes": 30,
                    "visit_type": "CLINIC",
                },
            )
            assert r_ov2.status_code == 409

            # 5. Dời lịch apt2: chuyển về 09:15 bị trùng (409), chuyển sang 16:00 thành công (200)
            r_put_ov = await client.put(
                f"/api/v1/doctor/appointments/{apt2_id}",
                json={"scheduled_at": day.replace(hour=9, minute=15).isoformat()},
            )
            assert r_put_ov.status_code == 409

            r_put_ok = await client.put(
                f"/api/v1/doctor/appointments/{apt2_id}",
                json={"scheduled_at": day.replace(hour=16, minute=0).isoformat()},
            )
            assert r_put_ok.status_code == 200
            assert r_put_ok.json()["patient_name"] == "Cụ Test Đồng Bộ"

            # 6. Gia đình xác nhận lịch hai chiều thông qua thao tác acknowledge sự cố APPOINTMENT_SCHEDULED
            current_actor["user"] = owner_user
            inc_list = await client.get("/api/v1/incidents?limit=20")
            assert inc_list.status_code == 200
            matching_inc = next(
                (i for i in inc_list.json() if i["alert_type"] == "APPOINTMENT_SCHEDULED" and f"APT:{apt1_id}" in (i.get("notes") or "")),
                None,
            )
            assert matching_inc is not None
            r_ack = await client.post(f"/api/v1/incidents/{matching_inc['id']}/acknowledge")
            assert r_ack.status_code == 200

            # 7. Bác sĩ hoàn tất apt1 kèm ghi chú, hủy apt3, kiểm tra GET status=ALL và xóa apt2
            current_actor["user"] = doc_user
            r_comp = await client.post(
                f"/api/v1/doctor/appointments/{apt1_id}/complete",
                json={"clinical_notes": "Khám ổn định"},
            )
            assert r_comp.status_code == 200
            assert r_comp.json()["status"] == "COMPLETED"
            assert r_comp.json()["clinical_notes"] == "Khám ổn định"

            r_canc = await client.post(
                f"/api/v1/doctor/appointments/{apt3_id}/cancel",
                json={"cancellation_reason": "Bệnh nhân bận"},
            )
            assert r_canc.status_code == 200
            assert r_canc.json()["status"] == "CANCELLED"

            r_all = await client.get(f"/api/v1/doctor/appointments?status=ALL&patient_id={elderly_id}")
            assert r_all.status_code == 200
            assert len(r_all.json()) == 3

            r_del1 = await client.delete(f"/api/v1/doctor/appointments/{apt2_id}")
            assert r_del1.status_code == 200
            r_del2 = await client.delete(f"/api/v1/doctor/appointments/{apt2_id}")
            assert r_del2.status_code == 404
    finally:
        # Dọn dẹp triệt để theo thứ tự ngược phụ thuộc khóa ngoại để không sót bản ghi test nào
        app.dependency_overrides.clear()
        async with AsyncSessionFactory() as cleanup_db:
            await cleanup_db.execute(delete(Incident).where(Incident.device_id == dev_id))
            await cleanup_db.execute(delete(Appointment).where(Appointment.patient_id == elderly_id))
            await cleanup_db.execute(delete(Device).where(Device.id == dev_id))
            await cleanup_db.execute(delete(ElderlyProfile).where(ElderlyProfile.id == elderly_id))
            await cleanup_db.execute(delete(HouseMember).where(HouseMember.house_id == house_id))
            await cleanup_db.execute(delete(House).where(House.id == house_id))
            await cleanup_db.execute(delete(User).where(User.id.in_([doc_id, owner_id])))
            await cleanup_db.commit()
        await engine.dispose()
