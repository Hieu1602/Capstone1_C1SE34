"""
TỔNG QUAN FILE:
- Vai trò: Bộ kiểm thử tự động cho phân hệ Đơn thuốc và Động cơ Nhắc nhở Hàng ngày (Milestone 1), xác minh lưu trữ đơn thuốc, phân buổi sáng/trưa/tối, đồng bộ hai chiều, route alias cho mobile và đánh dấu đã uống thuốc.
- Đối tượng kiểm thử / Mock sử dụng: Gửi HTTP request bất đồng bộ qua `httpx.AsyncClient` + `httpx.ASGITransport` tới ứng dụng FastAPI gắn `api_router`; sử dụng `FakeRedis` (định nghĩa trong file), `FakeDB` (từ `tests.test_e2e_medication_flow`) và bác sĩ `User(role="doctor")` giả lập thông qua `app.dependency_overrides`, cùng `engine.dispose()` để đóng pool giữa các event loop.
- Các nhóm test case:
  1. Tạo hàng loạt đơn thuốc (batch) và truy vấn lại từ CSDL.
  2. Lấy nhắc nhở trong ngày qua route gốc `/reminders/today` và route alias `/mobile/reminders/today`.
  3. Phân nhóm buổi tự động (`MORNING`, `NOON`, `EVENING`) và định dạng mã liều `rx-med-*`.
  4. Bật/tắt trạng thái đã uống (`taken`, `takenAt`) qua `/toggle` và đồng bộ số liều hoàn thành.
  5. Trạng thái rỗng sạch (zero fake data) khi bệnh nhân chưa có đơn thuốc.
  6. Loại trừ đơn thuốc đã hết hạn khỏi danh sách nhắc nhở hôm nay.
  7. Vòng đời đơn thuốc của bác sĩ: tạo đơn lẻ, cập nhật, bật/tắt loa nhắc và xóa.
"""

from datetime import datetime, timedelta, timezone
from typing import Dict, Any, Optional
import uuid
import pytest
from fastapi import FastAPI
import httpx
from sqlalchemy import select, delete

from app.api.rest.api import api_router
from app.core.database import AsyncSessionFactory, engine, get_db, get_redis
from app.models.user import User
from app.models.house import House
from app.models.elderly_profile import ElderlyProfile
from app.models.prescription import Prescription
from app.schemas.doctor import (
    BatchPrescriptionCreate,
    MedicationItemCreate,
    PrescriptionCreate,
    PrescriptionUpdate,
)
from app.crud.crud_doctor import crud_doctor


class FakeRedis:
    """Bộ giả lập Redis lưu trữ trong bộ nhớ (RAM) giúp kiểm thử nhanh và ổn định mà không cần Redis thật."""

    def __init__(self):
        """Khởi tạo từ điển lưu trữ cặp khóa-giá trị chuỗi trong bộ nhớ cho FakeRedis."""
        self._store: Dict[str, str] = {}

    async def get(self, key: str) -> Optional[str]:
        """Lấy giá trị chuỗi theo khóa từ kho lưu trữ Redis giả lập (trả về None nếu không có)."""
        return self._store.get(key)

    async def set(self, key: str, value: str, ex: Optional[int] = None) -> bool:
        """Lưu cặp khóa và giá trị vào kho lưu trữ Redis giả lập và trả về True."""
        self._store[key] = value
        return True

    async def delete(self, key: str) -> bool:
        """Xóa khóa khỏi kho giả lập; trả về True nếu khóa tồn tại trước khi xóa."""
        return self._store.pop(key, None) is not None

    def clear(self):
        """Xóa sạch toàn bộ dữ liệu đang lưu trong từ điển của FakeRedis."""
        self._store.clear()


@pytest.fixture
def fake_redis():
    """Fixture Pytest khởi tạo và cung cấp một thực thể `FakeRedis` mới cho từng test case."""
    # Trả về kho Redis giả lập độc lập trong RAM.
    return FakeRedis()


@pytest.fixture(autouse=True)
async def cleanup_db_connections():
    """Fixture tự động đóng sạch connection pool của SQLAlchemy `engine` trước và sau mỗi test để tránh xung đột event loop."""
    # Giải phóng pool trước khi test chạy và dọn lại sau khi test kết thúc.
    await engine.dispose()
    yield
    await engine.dispose()


@pytest.fixture
def test_app(fake_redis):
    """Fixture tạo ứng dụng FastAPI sạch đã gắn `api_router`, tiêm `FakeDB`/`FakeRedis` và bác sĩ giả lập qua dependency_overrides."""
    from app.api.deps import get_current_user
    from app.core.database import get_db
    from app.models.user import User
    from tests.test_e2e_medication_flow import FakeDB

    # Khởi tạo FakeDB và tài khoản bác sĩ giả lập để vượt qua kiểm tra quyền bác sĩ.
    fake_db = FakeDB()
    doctor_user = User(
        id=uuid.uuid4(),
        full_name="BS. Test",
        phone="0900000001",
        role="doctor",
        is_active=True,
    )
    app = FastAPI(title="Test SECA Backend")
    app.include_router(api_router, prefix="/api/v1")
    # Ghi đè các dependency thật bằng phiên bản giả lập trong suốt vòng đời một test.
    app.dependency_overrides[get_redis] = lambda: fake_redis
    app.dependency_overrides[get_db] = lambda: fake_db
    app.dependency_overrides[get_current_user] = lambda: doctor_user
    yield app
    app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# 1. Test Batch Prescription Creation & DB Persistence
# ---------------------------------------------------------------------------

@pytest.mark.anyio
async def test_batch_prescription_creation_and_persistence(test_app, fake_redis):
    """Kiểm tra tạo hàng loạt đơn thuốc qua endpoint batch và đọc lại danh sách đã lưu từ CSDL."""
    # Chuẩn bị ID bệnh nhân ngẫu nhiên và khoảng hiệu lực 30 ngày kể từ hiện tại (UTC).
    patient_id = str(uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()
    end_iso = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # 1. Chuẩn bị payload và gửi POST tạo đơn thuốc gồm 2 loại thuốc.
        payload = {
            "diagnosis": "Tăng huyết áp vô căn",
            "general_notes": "Uống sau ăn sáng và tối",
            "enable_speaker_reminder": True,
            "start_date": now_iso,
            "end_date": end_iso,
            "medications": [
                {
                    "medication_name": "Amlodipine 5mg",
                    "dosage": "1 viên/lần",
                    "quantity": "30 viên",
                    "frequency": "Hàng ngày",
                    "schedule_times": ["08:00"],
                    "instructions": "Uống sau ăn 15 phút",
                },
                {
                    "medication_name": "Losartan 50mg",
                    "dosage": "1 viên/lần",
                    "quantity": "30 viên",
                    "frequency": "Hàng ngày",
                    "schedule_times": ["20:00"],
                    "instructions": "Uống trước khi đi ngủ",
                },
            ],
        }

        res = await client.post(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
            json=payload,
        )
        # Khẳng định trả về HTTP 201 và lưu đủ 2 thuốc với đúng tên cùng khung giờ uống.
        assert res.status_code == 201
        created_items = res.json()
        assert len(created_items) == 2
        assert created_items[0]["medication_name"] == "Amlodipine 5mg"
        assert created_items[1]["medication_name"] == "Losartan 50mg"
        assert created_items[0]["schedule_times"] == ["08:00"]
        assert created_items[1]["schedule_times"] == ["20:00"]

        # 2. Gọi GET truy vấn lại danh sách đơn thuốc của bệnh nhân để xác nhận dữ liệu bền vững.
        res_get = await client.get(f"/api/v1/doctor/patients/{patient_id}/prescriptions")
        assert res_get.status_code == 200
        rx_list = res_get.json()
        assert len(rx_list) == 2
        names = [r["medication_name"] for r in rx_list]
        assert "Amlodipine 5mg" in names
        assert "Losartan 50mg" in names


# ---------------------------------------------------------------------------
# 2. Test Retrieving Daily Reminders & Route Alias
# ---------------------------------------------------------------------------

@pytest.mark.anyio
async def test_retrieving_daily_reminders_and_route_alias(test_app, fake_redis):
    """Kiểm tra lấy lịch nhắc nhở trong ngày qua cả route gốc và route alias `/mobile/reminders/today` cho ra cùng kết quả."""
    # Chuẩn bị bệnh nhân và đơn thuốc có hiệu lực 10 ngày.
    patient_id = str(uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()
    end_iso = (datetime.now(timezone.utc) + timedelta(days=10)).isoformat()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # Kê đơn 1 loại thuốc uống lúc 08:30 (thuộc buổi MORNING).
        await client.post(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
            json={
                "diagnosis": "Đái tháo đường type 2",
                "enable_speaker_reminder": True,
                "start_date": now_iso,
                "end_date": end_iso,
                "medications": [
                    {
                        "medication_name": "Metformin 500mg",
                        "dosage": "1 viên/lần",
                        "quantity": "60 viên",
                        "frequency": "Hàng ngày",
                        "schedule_times": ["08:30"],
                        "instructions": "Uống trong bữa ăn",
                    }
                ],
            },
        )

        # 1. Gọi route gốc /api/v1/reminders/today và kiểm tra thông tin liều thuốc.
        res1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
        assert res1.status_code == 200
        data1 = res1.json()
        assert data1["total_medications"] == 1
        assert data1["medications"][0]["name"] == "Metformin 500mg"
        assert data1["medications"][0]["time"] == "08:30"
        assert data1["medications"][0]["session"] == "MORNING"
        assert data1["medications"][0]["taken"] is False

        # 2. Gọi route alias /api/v1/mobile/reminders/today và khẳng định trả về cùng ID liều thuốc.
        res2 = await client.get(f"/api/v1/mobile/reminders/today?patient_id={patient_id}")
        assert res2.status_code == 200
        data2 = res2.json()
        assert data2["total_medications"] == 1
        assert data2["medications"][0]["id"] == data1["medications"][0]["id"]
        assert data2["medications"][0]["name"] == "Metformin 500mg"


# ---------------------------------------------------------------------------
# 3. Test Session Grouping (MORNING, NOON, EVENING)
# ---------------------------------------------------------------------------

@pytest.mark.anyio
async def test_session_grouping_morning_noon_evening(test_app, fake_redis):
    """Kiểm tra hệ thống tự động phân nhóm buổi uống thuốc MORNING (<11h), NOON (11h..13h59) và EVENING (>=14h)."""
    patient_id = str(uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()
    end_iso = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # Kê đơn gồm 3 loại thuốc tương ứng 3 khung giờ sáng, trưa và tối.
        await client.post(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
            json={
                "diagnosis": "Đa bệnh lý người cao tuổi",
                "enable_speaker_reminder": True,
                "start_date": now_iso,
                "end_date": end_iso,
                "medications": [
                    {
                        "medication_name": "Thuốc Sáng",
                        "dosage": "1 viên",
                        "schedule_times": ["07:00"],  # < 11:00 -> MORNING
                    },
                    {
                        "medication_name": "Thuốc Trưa",
                        "dosage": "1 viên",
                        "schedule_times": ["12:30"],  # 11:00 <= t < 14:00 -> NOON
                    },
                    {
                        "medication_name": "Thuốc Tối",
                        "dosage": "1 viên",
                        "schedule_times": ["19:30"],  # >= 14:00 -> EVENING
                    },
                ],
            },
        )

        # Gọi API lấy nhắc nhở hôm nay và kiểm tra bản đồ buổi uống + quy tắc sinh ID từng liều.
        res = await client.get(f"/api/v1/mobile/reminders/today?patient_id={patient_id}")
        assert res.status_code == 200
        data = res.json()
        assert data["total_medications"] == 3

        session_map = {m["name"]: m["session"] for m in data["medications"]}
        assert session_map["Thuốc Sáng"] == "MORNING"
        assert session_map["Thuốc Trưa"] == "NOON"
        assert session_map["Thuốc Tối"] == "EVENING"

        # Khẳng định mỗi ID đều bắt đầu bằng "rx-med-" và chứa chuỗi giờ bỏ dấu hai chấm (vd 0700).
        for m in data["medications"]:
            assert m["id"].startswith("rx-med-")
            assert m["time"].replace(":", "") in m["id"]


# ---------------------------------------------------------------------------
# 4. Test Toggle Dose Taken State (PUT /toggle)
# ---------------------------------------------------------------------------

@pytest.mark.anyio
async def test_toggling_dose_taken_state_and_taken_at(test_app, fake_redis):
    """Kiểm tra quy trình bật/tắt trạng thái đã uống (`taken` và `takenAt`) qua route gốc và route alias mobile."""
    patient_id = str(uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # Kê đơn thuốc buổi tối Atorvastatin 10mg.
        await client.post(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
            json={
                "diagnosis": "Hạ mỡ máu",
                "medications": [
                    {
                        "medication_name": "Atorvastatin 10mg",
                        "dosage": "1 viên",
                        "schedule_times": ["21:00"],
                    }
                ],
            },
        )

        # Lấy lịch nhắc nhở hôm nay và xác nhận ban đầu thuốc chưa được uống (taken=False, takenAt=None).
        res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
        assert res.status_code == 200
        med = res.json()["medications"][0]
        dose_id = med["id"]
        assert med["taken"] is False
        assert med["takenAt"] is None

        # 1. Đánh dấu đã uống qua PUT /api/v1/reminders/{id}/toggle và kiểm tra taken=True, có dấu thời gian takenAt.
        put_res = await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")
        assert put_res.status_code == 200
        put_data = put_res.json()
        assert put_data["status"] == "success"
        assert put_data["reminder_id"] == dose_id
        assert put_data["taken"] is True
        assert put_data["takenAt"] is not None

        # 2. Kiểm tra GET /mobile/reminders/today phản ánh đồng bộ taken=True, đúng takenAt và completed_medications=1.
        res_after = await client.get(f"/api/v1/mobile/reminders/today?patient_id={patient_id}")
        assert res_after.status_code == 200
        med_after = res_after.json()["medications"][0]
        assert med_after["taken"] is True
        assert med_after["takenAt"] == put_data["takenAt"]
        assert res_after.json()["completed_medications"] == 1

        # 3. Toggle lần hai qua route alias /mobile/reminders/{id}/toggle để bỏ đánh dấu đã uống.
        untoggle_res = await client.put(f"/api/v1/mobile/reminders/{dose_id}/toggle?patient_id={patient_id}")
        assert untoggle_res.status_code == 200
        untoggle_data = untoggle_res.json()
        assert untoggle_data["taken"] is False
        assert untoggle_data["takenAt"] is None

        # 4. Kiểm tra lại trạng thái sau khi bỏ đánh dấu về 0 liều hoàn thành.
        res_final = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
        assert res_final.json()["medications"][0]["taken"] is False
        assert res_final.json()["completed_medications"] == 0


# ---------------------------------------------------------------------------
# 5. Test Clean Empty State (Zero Fake Data)
# ---------------------------------------------------------------------------

@pytest.mark.anyio
async def test_empty_state_when_patient_has_no_prescriptions(test_app, fake_redis):
    """Kiểm tra bệnh nhân mới chưa có đơn thuốc phải nhận trạng thái rỗng sạch hoàn toàn, không sinh dữ liệu giả."""
    # Gọi GET hôm nay cho một patient_id hoàn toàn mới chưa từng kê đơn.
    fresh_patient_id = str(uuid.uuid4())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        res = await client.get(f"/api/v1/mobile/reminders/today?patient_id={fresh_patient_id}")
        assert res.status_code == 200
        data = res.json()
        # Khẳng định mọi bộ đếm bằng 0 và các mảng medications/meals/hydrations/doctor_prescriptions đều rỗng.
        assert data["total_medications"] == 0
        assert data["completed_medications"] == 0
        assert data["medications"] == []
        assert data["meals"] == []
        assert data["hydrations"] == []
        assert data["doctor_prescriptions"] == []


# ---------------------------------------------------------------------------
# 6. Test Expired Prescriptions Excluded from Today
# ---------------------------------------------------------------------------

@pytest.mark.anyio
async def test_expired_prescriptions_excluded_from_today(test_app, fake_redis):
    """Kiểm tra các đơn thuốc đã hết hạn trước ngày hôm nay bị loại bỏ khỏi danh sách nhắc nhở trong ngày."""
    patient_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    yesterday = now - timedelta(days=1)
    ten_days_ago = now - timedelta(days=10)
    next_week = now + timedelta(days=7)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # 1. Tạo đơn thuốc đã hết hạn từ hôm qua (Kháng sinh Augmentin 1g).
        await client.post(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
            json={
                "diagnosis": "Đợt cấp viêm phế quản",
                "start_date": ten_days_ago.isoformat(),
                "end_date": yesterday.isoformat(),
                "medications": [
                    {
                        "medication_name": "Kháng sinh Augmentin 1g",
                        "dosage": "1 viên",
                        "schedule_times": ["08:00"],
                    }
                ],
            },
        )

        # 2. Tạo đơn thuốc dài hạn vẫn còn hiệu lực tới tuần sau (Canxi D3).
        await client.post(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
            json={
                "diagnosis": "Bổ sung vi chất",
                "start_date": ten_days_ago.isoformat(),
                "end_date": next_week.isoformat(),
                "medications": [
                    {
                        "medication_name": "Canxi D3",
                        "dosage": "1 viên",
                        "schedule_times": ["09:00"],
                    }
                ],
            },
        )

        # Lấy nhắc nhở hôm nay và khẳng định chỉ giữ lại Canxi D3, loại bỏ thuốc đã hết hạn.
        res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
        assert res.status_code == 200
        data = res.json()
        # Chỉ có Canxi D3 còn hiệu lực xuất hiện trong ngày hôm nay.
        assert data["total_medications"] == 1
        assert data["medications"][0]["name"] == "Canxi D3"
        med_names = [m["name"] for m in data["medications"]]
        assert "Kháng sinh Augmentin 1g" not in med_names


# ---------------------------------------------------------------------------
# 7. Test Doctor Prescription Update, Toggle Reminder & Delete
# ---------------------------------------------------------------------------

@pytest.mark.anyio
async def test_doctor_prescription_lifecycle(test_app, fake_redis):
    """Kiểm tra đầy đủ vòng đời CRUD một đơn thuốc của bác sĩ: tạo đơn lẻ, cập nhật, bật/tắt loa nhắc và xóa."""
    patient_id = str(uuid.uuid4())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=test_app), base_url="http://test") as client:
        # 1. Tạo mới một đơn thuốc đơn lẻ qua POST /prescriptions và kiểm tra mã 201.
        create_res = await client.post(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions",
            json={
                "medication_name": "Gliclazide 30mg",
                "dosage": "1 viên",
                "quantity": "30 viên",
                "frequency": "Hàng ngày",
                "schedule_times": ["07:30"],
                "instructions": "Trước ăn sáng",
                "diagnosis": "Hạ đường huyết",
                "enable_speaker_reminder": True,
            },
        )
        assert create_res.status_code == 201
        rx_item = create_res.json()
        rx_id = rx_item["id"]

        # 2. Cập nhật liều dùng và hướng dẫn uống qua PUT rồi kiểm tra giá trị mới.
        up_res = await client.put(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_id}",
            json={"dosage": "2 viên", "instructions": "Uống trước ăn sáng 30 phút"},
        )
        assert up_res.status_code == 200
        assert up_res.json()["dosage"] == "2 viên"
        assert up_res.json()["instructions"] == "Uống trước ăn sáng 30 phút"

        # 3. Đảo trạng thái bật/tắt loa nhắc qua PATCH .../toggle-reminder (từ True sang False).
        tog_res = await client.patch(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_id}/toggle-reminder"
        )
        assert tog_res.status_code == 200
        assert tog_res.json()["enable_speaker_reminder"] is False

        # 4. Xóa đơn thuốc qua DELETE và khẳng định success=True.
        del_res = await client.delete(
            f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_id}"
        )
        assert del_res.status_code == 200
        assert del_res.json()["success"] is True

        # 5. Truy vấn lại danh sách đơn thuốc để khẳng định đã trống hoàn toàn.
        list_res = await client.get(f"/api/v1/doctor/patients/{patient_id}/prescriptions")
        assert list_res.status_code == 200
        assert len(list_res.json()) == 0
