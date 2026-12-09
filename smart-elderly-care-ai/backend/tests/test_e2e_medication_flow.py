"""
TỔNG QUAN FILE: test_e2e_medication_flow.py

- Vai trò:
  Bộ kiểm thử End-to-End (E2E) gồm 49 test case theo 4 tầng kiểm thử (4 Tiers trong `TEST_INFRA.md`)
  cho luồng Kê đơn thuốc (Bác sĩ) -> Đồng bộ nhắc uống thuốc theo buổi (Mobile) -> Đánh dấu đã uống/chưa uống.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Endpoints mục tiêu (trên `app.main.app`):
    - Bác sĩ: `POST .../prescriptions/batch`, `GET/PUT/DELETE .../prescriptions`.
    - Người bệnh/Mobile: `GET /api/v1/reminders/today`, `GET /api/v1/mobile/reminders/today`,
      `PUT /api/v1/reminders/{dose_id}/toggle`.
  + Mock sử dụng:
    - `FakeRedis`: giả lập Redis trong RAM hỗ trợ `get`/`set`/`delete`.
    - `FakeDB` & `MockResult`: giả lập `AsyncSession` SQLAlchemy xử lý truy vấn `ElderlyProfile`,
      `House`, `HouseMember`, `Prescription` (lọc theo `patient_id`, `status`, `start_date`, `end_date`)
      hoàn toàn trong bộ nhớ, đảm bảo cô lập tuyệt đối không chạm DB/Redis thật.
    - `httpx.AsyncClient(transport=ASGITransport(app=app))` cùng JWT hợp lệ từ `create_access_token`.

- Các nhóm test case chính (49 Test Cases):
  1. TIER 1 - Feature Coverage (20 tests):
     CRUD đơn thuốc (F1), phân chia buổi `MORNING`/`NOON`/`EVENING` & định dạng `dose_id` + alias route (F2),
     toggle trạng thái uống thuốc & bộ đếm (F3), trạng thái rỗng sạch không dữ liệu giả (F4).
  2. TIER 2 - Boundary & Corner Cases (20 tests):
     Biên ngày bắt đầu/kết thúc (hôm nay, nghịch đảo, hết hạn hôm qua, bắt đầu ngày mai), danh sách giờ rỗng / 12 cữ,
     tiếng Việt có dấu & ký tự đặc biệt, ranh giới giờ 10:59/11:00/13:59/14:00/00:00, ID sai/chéo bệnh nhân/toggle liên tiếp 5 lần.
  3. TIER 3 - Pairwise Cross-Feature Interactions (4 tests):
     Gộp nhiều đơn nhiều buổi, bác sĩ sửa đơn giữa lúc bệnh nhân đang uống, tạo 3 uống 2, xóa đơn làm biến mất lịch nhắc.
  4. TIER 4 - Real-World Clinical Scenarios (5 tests):
     Phác đồ tăng huyết áp 30 ngày, đợt kháng sinh 7 ngày (đang dùng vs hết hạn), bác sĩ đổi giờ uống song song với bệnh nhân,
     cô lập dữ liệu nhiều bệnh nhân và tính idempotent khi mạng retry.
"""

from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx
import pytest
from httpx import ASGITransport, AsyncClient

from app.api.deps import get_current_user, get_current_user_optional
from app.core.database import get_db, get_redis
from app.core.security import create_access_token
from app.crud.crud_doctor import _CLINICAL_STORE, crud_doctor
from app.main import app
from app.models.elderly_profile import ElderlyProfile
from app.models.house import House, HouseMember
from app.models.prescription import Prescription
from app.models.user import User


# ==============================================================================
# In-Memory Fast Redis Mock for Isolation
# ==============================================================================
class FakeRedis:
    """Bộ nhớ giả lập Redis trong RAM hỗ trợ các hàm bất đồng bộ `get`/`set`/`delete`."""

    # Khởi tạo bộ lưu trữ từ điển trong bộ nhớ để giả lập Redis cho test.
    def __init__(self):
        """Khởi tạo từ điển lưu trữ cặp khóa-giá trị rỗng."""
        self._store: Dict[str, str] = {}

    # Lấy giá trị chuỗi theo khóa từ bộ nhớ giả lập Redis bất đồng bộ.
    async def get(self, key: str) -> Optional[str]:
        """Trả về chuỗi lưu tại `key` hoặc `None` nếu chưa tồn tại."""
        return self._store.get(key)

    # Lưu cặp khóa và giá trị vào từ điển giả lập Redis bất đồng bộ.
    async def set(self, key: str, value: str, ex: Optional[int] = None) -> bool:
        """Ghi `value` theo `key` vào bộ nhớ giả (giữ tham số `ex` tương thích chữ ký Redis)."""
        self._store[key] = value
        return True

    # Xóa khóa khỏi bộ nhớ giả lập Redis và trả về số lượng đã xóa.
    async def delete(self, key: str) -> int:
        """Xóa `key` khỏi kho giả lập; trả về 1 nếu có tồn tại, ngược lại trả về 0."""
        return 1 if self._store.pop(key, None) is not None else 0

    # Xóa toàn bộ dữ liệu đang lưu trong từ điển giả lập Redis.
    def clear(self):
        """Dọn sạch toàn bộ khóa tạm sau mỗi test case."""
        self._store.clear()


# ==============================================================================
# In-Memory Database Session Mock for Isolation
# ==============================================================================
class MockResult:
    """Đối tượng kết quả truy vấn giả lập khớp giao diện `Result` của SQLAlchemy (`scalars`/`all`/`scalar_one_or_none`)."""

    # Khởi tạo kết quả truy vấn giả lập chứa danh sách bản ghi cho test SQLAlchemy.
    def __init__(self, items: Any):
        """Chuẩn hóa dữ liệu truyền vào (`list`, phần tử đơn hoặc `None`) thành danh sách nội bộ."""
        self._items = items if isinstance(items, list) else ([items] if items is not None else [])

    # Trả về chính đối tượng MockResult để mô phỏng phương thức scalars của SQLAlchemy.
    def scalars(self):
        """Mô phỏng `.scalars()` bằng cách trả về chính đối tượng kết quả hiện tại."""
        return self

    # Trả về bản sao danh sách tất cả phần tử trong kết quả truy vấn giả lập.
    def all(self) -> List[Any]:
        """Trả về bản sao danh sách toàn bộ bản ghi khớp truy vấn."""
        return list(self._items)

    # Trả về phần tử đầu tiên của kết quả giả lập hoặc None nếu danh sách rỗng.
    def scalar_one_or_none(self) -> Optional[Any]:
        """Trả về phần tử đầu tiên hoặc `None` nếu không có bản ghi nào."""
        return self._items[0] if self._items else None

    # Trả về giá trị đơn đầu tiên trong kết quả giả lập hoặc None nếu rỗng.
    def scalar(self) -> Optional[Any]:
        """Trả về giá trị vô hướng đầu tiên hoặc `None` nếu rỗng."""
        return self._items[0] if self._items else None


class FakeDB:
    """Bộ giả lập `AsyncSession` trong RAM xử lý các truy vấn `Prescription`, `ElderlyProfile` và `House`."""

    # Khởi tạo kho đơn thuốc giả và house_id mặc định phục vụ kiểm thử E2E.
    def __init__(self):
        """Khởi tạo từ điển lưu đơn thuốc theo UUID và `default_house_id` dùng chung."""
        self.prescriptions: Dict[str, Prescription] = {}
        self.default_house_id = uuid.uuid4()

    # Trả về đối tượng ElderlyProfile hoặc House giả theo khóa chính trong kiểm thử.
    async def get(self, model: Any, key: Any) -> Optional[Any]:
        """Mô phỏng `session.get(Model, pk)` cho `ElderlyProfile` và `House`."""
        if model is ElderlyProfile and key is not None:
            return ElderlyProfile(id=key, house_id=self.default_house_id, full_name="Cụ Test")
        if model is House and key is not None:
            return House(id=key, owner_id=uuid.uuid4())
        return None

    # Gán UUID, thời gian mặc định và lưu đơn thuốc giả vào bộ nhớ.
    def add(self, obj: Any):
        """Tự điền `id`, `created_at`, `updated_at` cho `Prescription` mới và lưu vào `self.prescriptions`."""
        if isinstance(obj, Prescription):
            if not obj.id:
                obj.id = uuid.uuid4()
            if not obj.created_at:
                obj.created_at = datetime.now(timezone.utc)
            if not obj.updated_at:
                obj.updated_at = datetime.now(timezone.utc)
            self.prescriptions[str(obj.id)] = obj

    # Giả lập thao tác flush bất đồng bộ không làm gì trên FakeDB.
    async def flush(self):
        """Giả lập `await db.flush()` (không thao tác I/O thật)."""
        pass

    # Giả lập thao tác commit bất đồng bộ không làm gì trên FakeDB.
    async def commit(self):
        """Giả lập `await db.commit()` (dữ liệu đã lưu trực tiếp trong RAM)."""
        pass

    # Giả lập thao tác rollback bất đồng bộ không làm gì trên FakeDB.
    async def rollback(self):
        """Giả lập `await db.rollback()`."""
        pass

    # Giả lập thao tác đóng phiên kết nối bất đồng bộ trên FakeDB.
    async def close(self):
        """Giả lập `await db.close()`."""
        pass

    # Điền id và dấu thời gian mặc định khi làm mới đối tượng Prescription giả.
    async def refresh(self, obj: Any):
        """Bảo đảm `Prescription` có đủ `id` và mốc thời gian sau khi tạo/cập nhật."""
        if isinstance(obj, Prescription):
            if not obj.id:
                obj.id = uuid.uuid4()
            if not obj.created_at:
                obj.created_at = datetime.now(timezone.utc)
            if not obj.updated_at:
                obj.updated_at = datetime.now(timezone.utc)

    # Xóa đơn thuốc khỏi từ điển lưu trữ giả dựa trên id đối tượng.
    async def delete(self, obj: Any):
        """Xóa `Prescription` khỏi bộ nhớ RAM theo `obj.id`."""
        if isinstance(obj, Prescription):
            self.prescriptions.pop(str(obj.id), None)

    # Phân tích chuỗi truy vấn SQL giả lập để trả về kết quả MockResult tương ứng.
    async def execute(self, stmt: Any) -> MockResult:
        """
        Biên dịch câu lệnh SQLAlchemy thành chuỗi để định tuyến mô phỏng truy vấn trên `FakeDB`:
        - `elderly_profiles`: trả ID mục tiêu.
        - `house_members`: trả quyền bác sĩ `ACTIVE` có `can_manage_records=True`.
        - `prescriptions`: lọc theo `id`, `patient_id`, `status`, khoảng `start_date`/`end_date` và sắp xếp.
        """
        stmt_str = str(stmt).lower()
        params = stmt.compile().params if hasattr(stmt, "compile") else {}

        # 1. Truy vấn ElderlyProfile
        if "from elderly_profiles" in stmt_str:
            target_id = params.get("id_1") or params.get("id")
            if target_id:
                return MockResult([target_id])
            return MockResult([uuid.uuid4()])

        # 2. Truy vấn House / HouseMember
        if "from house_members" in stmt_str:
            hid = params.get("house_id_1") or self.default_house_id
            uid = params.get("user_id_1") or uuid.uuid4()
            return MockResult([
                HouseMember(
                    id=uuid.uuid4(),
                    house_id=hid,
                    user_id=uid,
                    role_in_house="DOCTOR",
                    status="ACTIVE",
                    can_manage_records=True,
                )
            ])
        if "from houses" in stmt_str:
            return MockResult([])

        # 3. Truy vấn Prescription
        if "from prescriptions" in stmt_str:
            # Tìm đơn thuốc theo ID cụ thể (kèm kiểm tra phạm vi patient_id nếu có)
            if "prescriptions.id = " in stmt_str:
                rx_id = params.get("id_1") or params.get("id")
                pat_id = params.get("patient_id_1") or params.get("patient_id")
                rx = self.prescriptions.get(str(rx_id)) if rx_id else None
                if rx and pat_id and str(rx.patient_id) != str(pat_id):
                    rx = None
                return MockResult([rx] if rx else [])

            # Lọc danh sách đơn thuốc theo patient_id, status và khoảng hiệu lực start_date / end_date
            pat_id = params.get("patient_id_1") or params.get("patient_id")
            status_filter = params.get("status_1") or params.get("status")
            start_date_max = params.get("start_date_1")
            end_date_min = params.get("end_date_1")

            matches: List[Prescription] = []
            for rx in self.prescriptions.values():
                if pat_id and str(rx.patient_id) != str(pat_id):
                    continue
                if status_filter and rx.status != status_filter:
                    continue
                # Chuẩn hóa tzinfo về UTC trước khi so sánh start_date <= ngưỡng ngày hiện tại
                if start_date_max:
                    rx_start = rx.start_date
                    if rx_start:
                        if rx_start.tzinfo is None:
                            rx_start = rx_start.replace(tzinfo=timezone.utc)
                        if rx_start > start_date_max:
                            continue
                # Chuẩn hóa tzinfo về UTC trước khi so sánh end_date >= ngưỡng ngày hiện tại
                if end_date_min:
                    rx_end = rx.end_date
                    if rx_end:
                        if rx_end.tzinfo is None:
                            rx_end = rx_end.replace(tzinfo=timezone.utc)
                        if rx_end < end_date_min:
                            continue
                matches.append(rx)

            if "desc" in stmt_str:
                matches.sort(
                    key=lambda x: x.created_at or datetime.min.replace(tzinfo=timezone.utc),
                    reverse=True,
                )
            else:
                matches.sort(
                    key=lambda x: x.created_at or datetime.min.replace(tzinfo=timezone.utc)
                )

            return MockResult(matches)

        return MockResult([])


# ==============================================================================
# Pytest Fixtures
# ==============================================================================
@pytest.fixture
def fake_redis() -> FakeRedis:
    """Fixture tạo `FakeRedis` sạch cho mỗi test case và xóa dữ liệu sau khi chạy xong."""
    redis = FakeRedis()
    yield redis
    redis.clear()


# Fixture pytest khởi tạo FakeDB và dọn sạch đơn thuốc sau khi chạy test.
@pytest.fixture
def fake_db() -> FakeDB:
    """Fixture cung cấp `FakeDB` độc lập cho mỗi test case và dọn sạch đơn thuốc khi kết thúc."""
    db = FakeDB()
    yield db
    db.prescriptions.clear()


# Fixture pytest tạo thực thể bác sĩ mẫu đang hoạt động để kiểm thử.
@pytest.fixture
def doctor_user() -> User:
    """Fixture tạo thực thể `User` đóng vai trò bác sĩ đang hoạt động (`role="doctor"`)."""
    return User(
        id=uuid.uuid4(),
        full_name="BS. Trần Văn Minh",
        phone="0901234567",
        role="doctor",
        is_active=True,
    )


# Fixture pytest tạo header HTTP chứa access token JWT hợp lệ cho bác sĩ.
@pytest.fixture
def doctor_headers(doctor_user: User) -> Dict[str, str]:
    """Fixture tạo header `Authorization: Bearer <jwt>` hợp lệ cho `doctor_user`."""
    token = create_access_token(subject=str(doctor_user.id), token_version=1)
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }


# Fixture pytest cấu hình AsyncClient FastAPI với FakeRedis và FakeDB ghi đè.
@pytest.fixture
async def client(
    fake_redis: FakeRedis, fake_db: FakeDB, doctor_user: User
) -> AsyncGenerator[AsyncClient, None]:
    """
    Fixture cung cấp `httpx.AsyncClient` gắn thẳng vào `app` FastAPI:
    - Dọn sạch `_CLINICAL_STORE` trước và sau mỗi test.
    - Ghi đè `get_redis`, `get_db`, `get_current_user`, `get_current_user_optional` bằng bản giả lập.
    """
    # Xóa sạch bộ nhớ lâm sàng nội bộ trước khi chạy test
    _CLINICAL_STORE.clear()

    # Ghi đè các dependency của FastAPI để cô lập hoàn toàn khỏi DB/Redis thật
    app.dependency_overrides[get_redis] = lambda: fake_redis
    app.dependency_overrides[get_db] = lambda: fake_db
    app.dependency_overrides[get_current_user] = lambda: doctor_user
    app.dependency_overrides[get_current_user_optional] = lambda: doctor_user

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as ac:
        yield ac

    # Khôi phục dependency overrides và dọn sạch bộ nhớ tạm sau test
    app.dependency_overrides.clear()
    _CLINICAL_STORE.clear()


# ==============================================================================
# TIER 1: FEATURE COVERAGE (20 Tests)
# ==============================================================================

# --- F1: Doctor Prescription Creation & Management ---


@pytest.mark.anyio
async def test_tier1_create_single_medication_prescription(client: AsyncClient, doctor_headers: Dict[str, str]):
    """1. [Tier 1 - F1] Tạo đơn thuốc hợp lệ gồm 1 thuốc thành công (201) và trả về ID khác rỗng."""
    patient_id = str(uuid.uuid4())
    payload = {
        "diagnosis": "Tăng huyết áp vô căn",
        "medications": [
            {
                "medication_name": "Amlodipine 5mg",
                "dosage": "1 viên/lần",
                "quantity": "30 viên",
                "frequency": "Hàng ngày",
                "schedule_times": ["08:00"],
                "instructions": "Uống sau ăn sáng",
            }
        ],
    }
    response = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json=payload,
        headers=doctor_headers,
    )
    assert response.status_code == 201
    data = response.json()
    assert isinstance(data, list)
    assert len(data) == 1
    item = data[0]
    assert item["medication_name"] == "Amlodipine 5mg"
    assert item["dosage"] == "1 viên/lần"
    assert item["id"] is not None and item["id"] != "None"


@pytest.mark.anyio
async def test_tier1_create_batch_medications_prescription(client: AsyncClient, doctor_headers: Dict[str, str]):
    """2. [Tier 1 - F1] Tạo đơn hàng loạt 3 thuốc cùng lúc đều được lưu và cấp 3 UUID tách biệt."""
    patient_id = str(uuid.uuid4())
    payload = {
        "diagnosis": "Đa bệnh lý nội khoa",
        "medications": [
            {"medication_name": "Amlodipine 5mg", "dosage": "1 viên", "schedule_times": ["08:00"]},
            {"medication_name": "Metformin 500mg", "dosage": "1 viên", "schedule_times": ["12:00"]},
            {"medication_name": "Losartan 50mg", "dosage": "1 viên", "schedule_times": ["20:00"]},
        ],
    }
    response = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json=payload,
        headers=doctor_headers,
    )
    assert response.status_code == 201
    items = response.json()
    assert len(items) == 3
    ids = {it["id"] for it in items}
    assert len(ids) == 3  # Đảm bảo 3 thuốc có 3 ID riêng biệt


@pytest.mark.anyio
async def test_tier1_prescription_all_fields_retained(client: AsyncClient, doctor_headers: Dict[str, str]):
    """3. [Tier 1 - F1] Bảo toàn đầy đủ các trường tên thuốc, liều lượng, số lượng, tần suất, giờ uống, hướng dẫn, chẩn đoán và loa nhắc."""
    patient_id = str(uuid.uuid4())
    payload = {
        "diagnosis": "Rối loạn lipid máu",
        "general_notes": "Kiêng mỡ động vật, tái khám sau 30 ngày",
        "enable_speaker_reminder": True,
        "medications": [
            {
                "medication_name": "Atorvastatin 20mg",
                "dosage": "1 viên",
                "quantity": "30 viên",
                "frequency": "Mỗi tối",
                "schedule_times": ["21:00"],
                "instructions": "Uống trước khi đi ngủ",
            }
        ],
    }
    response = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json=payload,
        headers=doctor_headers,
    )
    assert response.status_code == 201
    item = response.json()[0]
    assert item["medication_name"] == "Atorvastatin 20mg"
    assert item["dosage"] == "1 viên"
    assert item["quantity"] == "30 viên"
    assert item["frequency"] == "Mỗi tối"
    assert item["schedule_times"] == ["21:00"]
    assert "Uống trước khi đi ngủ" in item["instructions"]
    assert item["diagnosis"] == "Rối loạn lipid máu"
    assert item["enable_speaker_reminder"] is True


@pytest.mark.anyio
async def test_tier1_update_existing_prescription(client: AsyncClient, doctor_headers: Dict[str, str]):
    """4. [Tier 1 - F1] Bác sĩ cập nhật liều dùng, giờ uống và hướng dẫn của đơn thuốc đã tạo."""
    patient_id = str(uuid.uuid4())
    create_res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Amlodipine 5mg", "dosage": "5mg", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    rx_id = create_res.json()[0]["id"]

    update_res = await client.put(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_id}",
        json={"dosage": "10mg", "schedule_times": ["08:00", "20:00"], "instructions": "Tăng liều theo dõi huyết áp"},
        headers=doctor_headers,
    )
    assert update_res.status_code == 200
    updated_item = update_res.json()
    assert updated_item["dosage"] == "10mg"
    assert updated_item["schedule_times"] == ["08:00", "20:00"]
    assert updated_item["instructions"] == "Tăng liều theo dõi huyết áp"


@pytest.mark.anyio
async def test_tier1_delete_prescription(client: AsyncClient, doctor_headers: Dict[str, str]):
    """5. [Tier 1 - F1] Bác sĩ xóa đơn thuốc và xác nhận đơn biến mất khỏi danh sách hiện hành."""
    patient_id = str(uuid.uuid4())
    create_res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc tạm thời", "dosage": "1 gói", "schedule_times": ["09:00"]}]},
        headers=doctor_headers,
    )
    rx_id = create_res.json()[0]["id"]

    del_res = await client.delete(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_id}",
        headers=doctor_headers,
    )
    assert del_res.status_code == 200

    list_res = await client.get(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions",
        headers=doctor_headers,
    )
    assert list_res.status_code == 200
    remaining_ids = [it["id"] for it in list_res.json()]
    assert rx_id not in remaining_ids


# --- F2: Daily Reminders Sync & Session Grouping ---


@pytest.mark.anyio
async def test_tier1_sync_morning_dose_session(client: AsyncClient, doctor_headers: Dict[str, str]):
    """6. [Tier 1 - F2] Cữ thuốc trước 11:00 được phân loại đúng vào buổi `MORNING`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc sáng", "dosage": "1 viên", "schedule_times": ["08:15"]}]},
        headers=doctor_headers,
    )
    res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert res.status_code == 200
    doses = res.json()["medications"]
    assert len(doses) == 1
    assert doses[0]["session"] == "MORNING"
    assert doses[0]["time"] == "08:15"


@pytest.mark.anyio
async def test_tier1_sync_noon_dose_session(client: AsyncClient, doctor_headers: Dict[str, str]):
    """7. [Tier 1 - F2] Cữ thuốc trong khung 11:00–13:59 được phân loại vào buổi `NOON`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc trưa", "dosage": "1 gói", "schedule_times": ["12:30"]}]},
        headers=doctor_headers,
    )
    res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert res.status_code == 200
    doses = res.json()["medications"]
    assert len(doses) == 1
    assert doses[0]["session"] == "NOON"
    assert doses[0]["time"] == "12:30"


@pytest.mark.anyio
async def test_tier1_sync_evening_dose_session(client: AsyncClient, doctor_headers: Dict[str, str]):
    """8. [Tier 1 - F2] Cữ thuốc từ 14:00 trở đi được phân loại vào buổi `EVENING`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc tối", "dosage": "1 viên", "schedule_times": ["18:45"]}]},
        headers=doctor_headers,
    )
    res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert res.status_code == 200
    doses = res.json()["medications"]
    assert len(doses) == 1
    assert doses[0]["session"] == "EVENING"
    assert doses[0]["time"] == "18:45"


@pytest.mark.anyio
async def test_tier1_deterministic_dose_id_format(client: AsyncClient, doctor_headers: Dict[str, str]):
    """9. [Tier 1 - F2] Mã `dose_id` sinh ra có tính xác định theo mẫu `rx-med-{prescription_id}-{hhmm}`."""
    patient_id = str(uuid.uuid4())
    post_res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc kiểm tra ID", "dosage": "1 viên", "schedule_times": ["09:30"]}]},
        headers=doctor_headers,
    )
    rx_id = post_res.json()[0]["id"]

    res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose = res.json()["medications"][0]
    expected_prefix = f"rx-med-{rx_id}-0930"
    assert dose["id"] == expected_prefix
    assert re.match(r"^rx-med-[0-9a-fA-F-]+-\d{4}$", dose["id"])


@pytest.mark.anyio
async def test_tier1_route_alias_parity(client: AsyncClient, doctor_headers: Dict[str, str]):
    """10. [Tier 1 - F2] Hai đường dẫn `/api/v1/mobile/reminders/today` và `/api/v1/reminders/today` trả dữ liệu giống hệt nhau."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc Parity", "dosage": "1 viên", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    res_base = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    res_mobile = await client.get(f"/api/v1/mobile/reminders/today?patient_id={patient_id}")

    assert res_base.status_code == 200
    assert res_mobile.status_code == 200
    assert res_base.json() == res_mobile.json()


# --- F3: Dose Intake Completion & State Toggle ---


@pytest.mark.anyio
async def test_tier1_toggle_dose_taken(client: AsyncClient, doctor_headers: Dict[str, str]):
    """11. [Tier 1 - F3] Đánh dấu đã uống thuốc chuyển `taken=True` và ghi nhận thời điểm `takenAt`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc uống", "dosage": "1 viên", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    rem_res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose_id = rem_res.json()["medications"][0]["id"]

    toggle_res = await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")
    assert toggle_res.status_code == 200
    body = toggle_res.json()
    assert body["taken"] is True
    assert body["takenAt"] is not None


@pytest.mark.anyio
async def test_tier1_untoggle_dose_taken(client: AsyncClient, doctor_headers: Dict[str, str]):
    """12. [Tier 1 - F3] Bấm toggle lần thứ 2 đảo ngược lại `taken=False` và xóa `takenAt` về `None`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc uống", "dosage": "1 viên", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    rem_res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose_id = rem_res.json()["medications"][0]["id"]

    # Lần toggle 1: đánh dấu đã uống
    await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")
    # Lần toggle 2: hoàn tác về chưa uống
    t2 = await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")
    assert t2.status_code == 200
    body = t2.json()
    assert body["taken"] is False
    assert body["takenAt"] is None


@pytest.mark.anyio
async def test_tier1_today_endpoint_reflects_toggle(client: AsyncClient, doctor_headers: Dict[str, str]):
    """13. [Tier 1 - F3] Sau khi toggle, gọi lại `GET .../reminders/today` phản ánh ngay trạng thái đã uống."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc kiểm tra reflect", "dosage": "1 viên", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    r_initial = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose_id = r_initial.json()["medications"][0]["id"]

    await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")

    r_after = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    med = r_after.json()["medications"][0]
    assert med["taken"] is True
    assert med["takenAt"] is not None


@pytest.mark.anyio
async def test_tier1_completed_medications_count_updates(client: AsyncClient, doctor_headers: Dict[str, str]):
    """14. [Tier 1 - F3] Bộ đếm `completed_medications` tăng chính xác trên tổng `total_medications`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "medications": [
                {"medication_name": "Thuốc 1", "dosage": "1 viên", "schedule_times": ["08:00"]},
                {"medication_name": "Thuốc 2", "dosage": "1 viên", "schedule_times": ["12:00"]},
            ]
        },
        headers=doctor_headers,
    )
    r1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert r1.json()["total_medications"] == 2
    assert r1.json()["completed_medications"] == 0

    dose1_id = r1.json()["medications"][0]["id"]
    await client.put(f"/api/v1/reminders/{dose1_id}/toggle?patient_id={patient_id}")

    r2 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert r2.json()["total_medications"] == 2
    assert r2.json()["completed_medications"] == 1


@pytest.mark.anyio
async def test_tier1_independent_dose_toggling(client: AsyncClient, doctor_headers: Dict[str, str]):
    """15. [Tier 1 - F3] Đánh dấu cữ A không làm thay đổi trạng thái của cữ B."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "medications": [
                {"medication_name": "Dose A", "dosage": "1 viên", "schedule_times": ["08:00"]},
                {"medication_name": "Dose B", "dosage": "1 viên", "schedule_times": ["20:00"]},
            ]
        },
        headers=doctor_headers,
    )
    init_res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    doses = init_res.json()["medications"]
    dose_a_id = doses[0]["id"]
    dose_b_id = doses[1]["id"]

    # Chỉ toggle cữ A
    await client.put(f"/api/v1/reminders/{dose_a_id}/toggle?patient_id={patient_id}")

    after_res = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    med_map = {m["id"]: m for m in after_res.json()["medications"]}
    assert med_map[dose_a_id]["taken"] is True
    assert med_map[dose_b_id]["taken"] is False


# --- F4: Clean Empty States & Zero Fake Data ---


@pytest.mark.anyio
async def test_tier1_empty_state_new_patient(client: AsyncClient):
    """16. [Tier 1 - F4] Bệnh nhân mới chưa có đơn thuốc nhận danh sách rỗng `[]` và các bộ đếm bằng 0."""
    new_patient_id = str(uuid.uuid4())
    res = await client.get(f"/api/v1/reminders/today?patient_id={new_patient_id}")
    assert res.status_code == 200
    data = res.json()
    assert data["total_medications"] == 0
    assert data["completed_medications"] == 0
    assert data["medications"] == []


@pytest.mark.anyio
async def test_tier1_empty_state_no_fake_data(client: AsyncClient):
    """17. [Tier 1 - F4] Phản hồi khi không có đơn tuyệt đối không chứa tên thuốc mẫu/giả cứng (Panadol, Aspirin...)."""
    new_patient_id = str(uuid.uuid4())
    res = await client.get(f"/api/v1/reminders/today?patient_id={new_patient_id}")
    raw_text = res.text.lower()
    forbidden_fakes = ["panadol", "paracetamol", "aspirin", "demo drug", "mock dose"]
    for fake in forbidden_fakes:
        assert fake not in raw_text


@pytest.mark.anyio
async def test_tier1_empty_state_doctor_prescriptions_list(client: AsyncClient):
    """18. [Tier 1 - F4] Trường `doctor_prescriptions` là mảng rỗng khi bệnh nhân chưa có đơn đang hiệu lực."""
    new_patient_id = str(uuid.uuid4())
    res = await client.get(f"/api/v1/reminders/today?patient_id={new_patient_id}")
    data = res.json()
    assert data.get("doctor_prescriptions") == []


@pytest.mark.anyio
async def test_tier1_empty_state_toggle_nonexistent_dose(client: AsyncClient):
    """19. [Tier 1 - F4] Gọi toggle với mã `dose_id` không tồn tại trả về HTTP 404."""
    patient_id = str(uuid.uuid4())
    res = await client.put(f"/api/v1/reminders/nonexistent-dose-uuid-999/toggle?patient_id={patient_id}")
    assert res.status_code == 404


@pytest.mark.anyio
async def test_tier1_empty_state_patient_not_found(client: AsyncClient, doctor_headers: Dict[str, str]):
    """20. [Tier 1 - F4] Truy vấn đơn thuốc của bệnh nhân không có đơn nào trả về danh sách rỗng `[]` (200)."""
    unknown_id = str(uuid.uuid4())
    res = await client.get(f"/api/v1/doctor/patients/{unknown_id}/prescriptions", headers=doctor_headers)
    assert res.status_code == 200
    assert res.json() == []


# ==============================================================================
# TIER 2: BOUNDARY & CORNER CASES (20 Tests)
# ==============================================================================

# --- F1 Boundaries ---


@pytest.mark.anyio
async def test_tier2_prescription_start_date_today_end_date_today(client: AsyncClient, doctor_headers: Dict[str, str]):
    """21. [Tier 2 - F1] Đơn thuốc chỉ có hiệu lực đúng 1 ngày hôm nay (00:00 -> 23:59) vẫn sinh đủ cữ nhắc."""
    patient_id = str(uuid.uuid4())
    today_now = datetime.now(timezone.utc)
    today_start = today_now.replace(hour=0, minute=0, second=0)
    today_end = today_now.replace(hour=23, minute=59, second=59)

    res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": today_start.isoformat(),
            "end_date": today_end.isoformat(),
            "medications": [{"medication_name": "Thuốc 1 ngày", "dosage": "1 viên", "schedule_times": ["09:00"]}],
        },
        headers=doctor_headers,
    )
    assert res.status_code == 201

    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem.json()["medications"]) == 1


@pytest.mark.anyio
async def test_tier2_prescription_end_date_before_start_date(client: AsyncClient, doctor_headers: Dict[str, str]):
    """22. [Tier 2 - F1] Khoảng ngày nghịch đảo (`end_date < start_date`) được xử lý an toàn, không sinh cữ hôm nay."""
    patient_id = str(uuid.uuid4())
    tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
    yesterday = datetime.now(timezone.utc) - timedelta(days=1)

    res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": tomorrow.isoformat(),
            "end_date": yesterday.isoformat(),
            "medications": [{"medication_name": "Thuốc nghịch đảo", "dosage": "1 viên", "schedule_times": ["08:00"]}],
        },
        headers=doctor_headers,
    )
    assert res.status_code == 201
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert rem.status_code == 200
    assert len(rem.json()["medications"]) == 0


@pytest.mark.anyio
async def test_tier2_empty_schedule_times_list(client: AsyncClient, doctor_headers: Dict[str, str]):
    """23. [Tier 2 - F1] Đơn thuốc có `schedule_times: []` được lưu và xử lý an toàn không gây lỗi 500."""
    patient_id = str(uuid.uuid4())
    res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc không hẹn giờ", "dosage": "1 viên", "schedule_times": []}]},
        headers=doctor_headers,
    )
    assert res.status_code == 201
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert rem.status_code == 200


@pytest.mark.anyio
async def test_tier2_maximum_schedule_times(client: AsyncClient, doctor_headers: Dict[str, str]):
    """24. [Tier 2 - F1] Đơn thuốc chia 12 cữ uống mỗi giờ từ 06:00 đến 17:00 giữ nguyên thứ tự và đủ 12 mốc."""
    patient_id = str(uuid.uuid4())
    twelve_times = [f"{h:02d}:00" for h in range(6, 18)]  # Từ 06:00 đến 17:00
    res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc 12 cữ", "dosage": "10ml", "schedule_times": twelve_times}]},
        headers=doctor_headers,
    )
    assert res.status_code == 201
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    doses = rem.json()["medications"]
    assert len(doses) == 12
    returned_times = [d["time"] for d in doses]
    assert returned_times == twelve_times


@pytest.mark.anyio
async def test_tier2_special_characters_in_medication_fields(client: AsyncClient, doctor_headers: Dict[str, str]):
    """25. [Tier 2 - F1] Bảo toàn nguyên vẹn Unicode tiếng Việt, phân số `½` và ký tự đặc biệt (`&`, `!`, `#`)."""
    patient_id = str(uuid.uuid4())
    complex_name = "Thuốc hạ áp tiếng Việt & đái tháo đường (Hasan 500mg)"
    complex_dosage = "1½ viên/ngày (sáng 1v, chiều ½v)"
    complex_instructions = "Uống sau ăn 15 phút. Tuyệt đối không dùng chung với rượu bia & nước ép bưởi chùm! (Lưu ý đặc biệt: #123)"
    res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "medications": [
                {
                    "medication_name": complex_name,
                    "dosage": complex_dosage,
                    "schedule_times": ["08:00"],
                    "instructions": complex_instructions,
                }
            ]
        },
        headers=doctor_headers,
    )
    assert res.status_code == 201
    item = res.json()[0]
    assert item["medication_name"] == complex_name
    assert item["dosage"] == complex_dosage
    assert complex_instructions in item["instructions"]


# --- F2 Boundaries ---


@pytest.mark.anyio
async def test_tier2_boundary_time_10_59_morning(client: AsyncClient, doctor_headers: Dict[str, str]):
    """26. [Tier 2 - F2] Biên thời gian 10:59 (< 11:00) vẫn thuộc buổi `MORNING`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "T1059", "dosage": "1", "schedule_times": ["10:59"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert rem.json()["medications"][0]["session"] == "MORNING"


@pytest.mark.anyio
async def test_tier2_boundary_time_11_00_noon(client: AsyncClient, doctor_headers: Dict[str, str]):
    """27. [Tier 2 - F2] Biên thời gian đúng 11:00 chuyển sang buổi `NOON`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "T1100", "dosage": "1", "schedule_times": ["11:00"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert rem.json()["medications"][0]["session"] == "NOON"


@pytest.mark.anyio
async def test_tier2_boundary_time_13_59_noon(client: AsyncClient, doctor_headers: Dict[str, str]):
    """28. [Tier 2 - F2] Biên thời gian 13:59 (< 14:00) vẫn thuộc buổi `NOON`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "T1359", "dosage": "1", "schedule_times": ["13:59"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert rem.json()["medications"][0]["session"] == "NOON"


@pytest.mark.anyio
async def test_tier2_boundary_time_14_00_evening(client: AsyncClient, doctor_headers: Dict[str, str]):
    """29. [Tier 2 - F2] Biên thời gian đúng 14:00 (>= 14:00) chuyển sang buổi `EVENING`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "T1400", "dosage": "1", "schedule_times": ["14:00"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert rem.json()["medications"][0]["session"] == "EVENING"


@pytest.mark.anyio
async def test_tier2_midnight_dose_00_00(client: AsyncClient, doctor_headers: Dict[str, str]):
    """30. [Tier 2 - F2] Mốc nửa đêm `00:00` xử lý bình thường, thuộc `MORNING` và `dose_id` kết thúc bằng `0000`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "T0000", "dosage": "1", "schedule_times": ["00:00"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose = rem.json()["medications"][0]
    assert dose["time"] == "00:00"
    assert dose["session"] == "MORNING"
    assert dose["id"].endswith("0000")


# --- F3 Boundaries ---


@pytest.mark.anyio
async def test_tier2_toggle_with_malformed_dose_id(client: AsyncClient):
    """31. [Tier 2 - F3] Chuỗi `dose_id` sai định dạng bị từ chối bằng HTTP 404."""
    patient_id = str(uuid.uuid4())
    res = await client.put(f"/api/v1/reminders/malformed-id-not-found/toggle?patient_id={patient_id}")
    assert res.status_code == 404


@pytest.mark.anyio
async def test_tier2_toggle_wrong_patient_id(client: AsyncClient, doctor_headers: Dict[str, str]):
    """32. [Tier 2 - F3] Bệnh nhân B cố toggle cữ thuốc của bệnh nhân A không được làm thay đổi trạng thái của A."""
    patient_a = str(uuid.uuid4())
    patient_b = str(uuid.uuid4())

    await client.post(
        f"/api/v1/doctor/patients/{patient_a}/prescriptions/batch",
        json={"medications": [{"medication_name": "Thuốc A", "dosage": "1", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    rem_a = await client.get(f"/api/v1/reminders/today?patient_id={patient_a}")
    dose_a_id = rem_a.json()["medications"][0]["id"]

    # Bệnh nhân B thử toggle cữ thuốc thuộc về bệnh nhân A
    toggle_res = await client.put(f"/api/v1/reminders/{dose_a_id}/toggle?patient_id={patient_b}")
    # Xác nhận trạng thái uống thuốc của bệnh nhân A vẫn là False (không bị ghi đè chéo)
    rem_a_check = await client.get(f"/api/v1/reminders/today?patient_id={patient_a}")
    assert rem_a_check.json()["medications"][0]["taken"] is False


@pytest.mark.anyio
async def test_tier2_rapid_sequential_toggles(client: AsyncClient, doctor_headers: Dict[str, str]):
    """33. [Tier 2 - F3] Nhấn toggle liên tiếp 5 lần (lẻ) cho kết quả cuối cùng nhất quán là `taken=True`."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Rapid", "dosage": "1", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose_id = rem.json()["medications"][0]["id"]

    # 5 lần toggle: 1->True, 2->False, 3->True, 4->False, 5->True
    for _ in range(5):
        await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")

    final_rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert final_rem.json()["medications"][0]["taken"] is True


@pytest.mark.anyio
async def test_tier2_toggle_with_missing_query_param(client: AsyncClient, doctor_headers: Dict[str, str]):
    """34. [Tier 2 - F3] Thiếu query parameter `patient_id` khi gọi toggle không được gây lỗi 500."""
    res = await client.put("/api/v1/reminders/rx-med-sample-0800/toggle")
    assert res.status_code in (200, 404, 422)
    assert res.status_code != 500


@pytest.mark.anyio
async def test_tier2_intake_timestamp_in_iso_or_hhmm_format(client: AsyncClient, doctor_headers: Dict[str, str]):
    """35. [Tier 2 - F3] Trường `takenAt` trả về đúng định dạng giờ `HH:MM` hoặc chuẩn ngày ISO."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Timestamp Test", "dosage": "1", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose_id = rem.json()["medications"][0]["id"]

    res = await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")
    taken_at = res.json()["takenAt"]
    assert taken_at is not None
    # Khớp với định dạng HH:MM hoặc chuỗi ngày tháng ISO-8601
    assert re.match(r"^\d{2}:\d{2}$", taken_at) or re.match(r"^\d{4}-\d{2}-\d{2}", taken_at)


# --- F4 Boundaries ---


@pytest.mark.anyio
async def test_tier2_prescription_expired_yesterday(client: AsyncClient, doctor_headers: Dict[str, str]):
    """36. [Tier 2 - F4] Đơn thuốc đã kết thúc từ hôm qua tạo ra 0 cữ thuốc cho lịch hôm nay."""
    patient_id = str(uuid.uuid4())
    start_dt = datetime.now(timezone.utc) - timedelta(days=10)
    end_dt = datetime.now(timezone.utc) - timedelta(days=1)

    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": start_dt.isoformat(),
            "end_date": end_dt.isoformat(),
            "medications": [{"medication_name": "Thuốc đã hết hạn", "dosage": "1", "schedule_times": ["08:00"]}],
        },
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem.json()["medications"]) == 0


@pytest.mark.anyio
async def test_tier2_prescription_starts_tomorrow(client: AsyncClient, doctor_headers: Dict[str, str]):
    """37. [Tier 2 - F4] Đơn thuốc bắt đầu từ ngày mai tạo ra 0 cữ thuốc trong lịch hôm nay."""
    patient_id = str(uuid.uuid4())
    start_dt = datetime.now(timezone.utc) + timedelta(days=1)
    end_dt = datetime.now(timezone.utc) + timedelta(days=7)

    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": start_dt.isoformat(),
            "end_date": end_dt.isoformat(),
            "medications": [{"medication_name": "Thuốc ngày mai bắt đầu", "dosage": "1", "schedule_times": ["08:00"]}],
        },
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem.json()["medications"]) == 0


@pytest.mark.anyio
async def test_tier2_prescription_starts_today_00_00(client: AsyncClient, doctor_headers: Dict[str, str]):
    """38. [Tier 2 - F4] Đơn bắt đầu từ `00:00` hôm nay có hiệu lực ngay lập tức trong ngày."""
    patient_id = str(uuid.uuid4())
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0)
    end_dt = today_start + timedelta(days=7)

    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": today_start.isoformat(),
            "end_date": end_dt.isoformat(),
            "medications": [{"medication_name": "Thuốc bắt đầu hôm nay", "dosage": "1", "schedule_times": ["08:00"]}],
        },
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem.json()["medications"]) == 1


@pytest.mark.anyio
async def test_tier2_prescription_ends_today_23_59(client: AsyncClient, doctor_headers: Dict[str, str]):
    """39. [Tier 2 - F4] Đơn kết thúc lúc `23:59:59` hôm nay vẫn hiển thị đủ cữ trong ngày cuối cùng."""
    patient_id = str(uuid.uuid4())
    start_dt = datetime.now(timezone.utc) - timedelta(days=7)
    today_end = datetime.now(timezone.utc).replace(hour=23, minute=59, second=59)

    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": start_dt.isoformat(),
            "end_date": today_end.isoformat(),
            "medications": [{"medication_name": "Thuốc kết thúc hôm nay", "dosage": "1", "schedule_times": ["08:00"]}],
        },
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem.json()["medications"]) == 1


@pytest.mark.anyio
async def test_tier2_multiple_prescriptions_one_expired_one_active(client: AsyncClient, doctor_headers: Dict[str, str]):
    """40. [Tier 2 - F4] Khi có 1 đơn đã hết hạn và 1 đơn đang hiệu lực, lịch hôm nay chỉ hiển thị đơn đang hiệu lực."""
    patient_id = str(uuid.uuid4())
    # Đơn cũ đã hết hạn hôm qua
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": (datetime.now(timezone.utc) - timedelta(days=10)).isoformat(),
            "end_date": (datetime.now(timezone.utc) - timedelta(days=1)).isoformat(),
            "medications": [{"medication_name": "Thuốc cũ", "dosage": "1", "schedule_times": ["08:00"]}],
        },
        headers=doctor_headers,
    )
    # Đơn mới đang có hiệu lực 5 ngày
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "start_date": datetime.now(timezone.utc).isoformat(),
            "end_date": (datetime.now(timezone.utc) + timedelta(days=5)).isoformat(),
            "medications": [{"medication_name": "Thuốc mới", "dosage": "1", "schedule_times": ["12:00"]}],
        },
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    doses = rem.json()["medications"]
    assert len(doses) == 1
    assert doses[0]["name"] == "Thuốc mới"


# ==============================================================================
# TIER 3: PAIRWISE CROSS-FEATURE INTERACTIONS (4 Tests)
# ==============================================================================


@pytest.mark.anyio
async def test_tier3_pairwise_multi_prescription_multi_session(client: AsyncClient, doctor_headers: Dict[str, str]):
    """41. [Tier 3 - Pairwise] Tổng hợp chính xác các cữ từ nhiều đơn thuốc vào đủ 3 buổi Sáng/Trưa/Tối."""
    patient_id = str(uuid.uuid4())
    # Đơn 1: uống buổi Sáng và Trưa
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Rx 1", "dosage": "1v", "schedule_times": ["08:00", "12:00"]}]},
        headers=doctor_headers,
    )
    # Đơn 2: uống buổi Tối
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Rx 2", "dosage": "1v", "schedule_times": ["20:00"]}]},
        headers=doctor_headers,
    )
    rem = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    doses = rem.json()["medications"]
    assert len(doses) == 3

    sessions = {d["session"] for d in doses}
    assert sessions == {"MORNING", "NOON", "EVENING"}


@pytest.mark.anyio
async def test_tier3_pairwise_create_update_toggle_cycle(client: AsyncClient, doctor_headers: Dict[str, str]):
    """42. [Tier 3 - Pairwise] Bác sĩ kê đơn -> Mobile đánh dấu đã uống -> Bác sĩ sửa hướng dẫn -> Cữ vẫn giữ `taken=True`."""
    patient_id = str(uuid.uuid4())
    create_res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Amlodipine", "dosage": "5mg", "schedule_times": ["08:00"], "instructions": "Uống sau ăn"}]},
        headers=doctor_headers,
    )
    rx_id = create_res.json()[0]["id"]

    rem1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose_id = rem1.json()["medications"][0]["id"]

    # Mobile đánh dấu đã uống
    await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")

    # Bác sĩ cập nhật thêm hướng dẫn dùng thuốc
    await client.put(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_id}",
        json={"instructions": "Uống sau ăn no với nhiều nước"},
        headers=doctor_headers,
    )

    # Mobile kiểm tra lại: hướng dẫn đã cập nhật mà trạng thái đã uống không bị mất
    rem2 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose = rem2.json()["medications"][0]
    assert dose["taken"] is True
    assert dose["instructions"] == "Uống sau ăn no với nhiều nước"


@pytest.mark.anyio
async def test_tier3_pairwise_batch_create_and_multi_dose_toggle(client: AsyncClient, doctor_headers: Dict[str, str]):
    """43. [Tier 3 - Pairwise] Kê hàng loạt 3 thuốc rồi đánh dấu uống 2 thuốc cho tỷ lệ hoàn thành 2/3."""
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "medications": [
                {"medication_name": "Med 1", "dosage": "1", "schedule_times": ["08:00"]},
                {"medication_name": "Med 2", "dosage": "1", "schedule_times": ["12:00"]},
                {"medication_name": "Med 3", "dosage": "1", "schedule_times": ["20:00"]},
            ]
        },
        headers=doctor_headers,
    )
    rem1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    doses = rem1.json()["medications"]

    # Đánh dấu hoàn thành 2 trên 3 cữ thuốc
    await client.put(f"/api/v1/reminders/{doses[0]['id']}/toggle?patient_id={patient_id}")
    await client.put(f"/api/v1/reminders/{doses[1]['id']}/toggle?patient_id={patient_id}")

    rem2 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert rem2.json()["total_medications"] == 3
    assert rem2.json()["completed_medications"] == 2


@pytest.mark.anyio
async def test_tier3_pairwise_delete_prescription_clears_reminders(client: AsyncClient, doctor_headers: Dict[str, str]):
    """44. [Tier 3 - Pairwise] Khi bác sĩ xóa đơn thuốc đang chạy, các cữ nhắc liên quan biến mất ngay khỏi lịch hôm nay."""
    patient_id = str(uuid.uuid4())
    create_res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Rx To Delete", "dosage": "1", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    rx_id = create_res.json()[0]["id"]

    rem1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem1.json()["medications"]) == 1

    # Bác sĩ xóa đơn thuốc
    await client.delete(f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_id}", headers=doctor_headers)

    rem2 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem2.json()["medications"]) == 0
    assert rem2.json()["total_medications"] == 0


# ==============================================================================
# TIER 4: REAL-WORLD CLINICAL SCENARIOS (5 Tests)
# ==============================================================================


@pytest.mark.anyio
async def test_tier4_elderly_hypertension_daily_regimen(client: AsyncClient, doctor_headers: Dict[str, str]):
    """
    45. [Tier 4 - Clinical] Phác đồ điều trị tăng huyết áp 30 ngày cho người cao tuổi
    (Amlodipine 5mg buổi sáng, Losartan 50mg buổi tối):
    kiểm tra buổi sáng chưa uống, uống thuốc sáng, kiểm tra buổi trưa giữ nguyên trạng thái,
    uống thuốc tối và hoàn tất 100% cuối ngày.
    """
    patient_id = str(uuid.uuid4())
    start_date = datetime.now(timezone.utc)
    end_date = start_date + timedelta(days=30)

    # 1. Bác sĩ kê phác đồ tăng huyết áp 30 ngày
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "diagnosis": "Tăng huyết áp nguyên phát độ 2",
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "medications": [
                {
                    "medication_name": "Amlodipine 5mg",
                    "dosage": "1 viên",
                    "schedule_times": ["08:00"],
                    "instructions": "Uống sau ăn sáng",
                },
                {
                    "medication_name": "Losartan 50mg",
                    "dosage": "1 viên",
                    "schedule_times": ["20:00"],
                    "instructions": "Uống sau ăn tối",
                },
            ],
        },
        headers=doctor_headers,
    )

    # 2. Kiểm tra lịch vào buổi sáng (chưa uống cữ nào)
    morning_check = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    doses = morning_check.json()["medications"]
    assert len(doses) == 2
    assert morning_check.json()["completed_medications"] == 0

    amlo_dose = next(d for d in doses if "Amlodipine" in d["name"])
    losartan_dose = next(d for d in doses if "Losartan" in d["name"])

    # 3. Bệnh nhân uống Amlodipine buổi sáng
    t1 = await client.put(f"/api/v1/reminders/{amlo_dose['id']}/toggle?patient_id={patient_id}")
    assert t1.json()["taken"] is True

    # 4. Kiểm tra lại vào buổi trưa: Amlodipine đã uống, Losartan vẫn chưa uống
    midday_check = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert midday_check.json()["completed_medications"] == 1
    m_doses = {d["id"]: d for d in midday_check.json()["medications"]}
    assert m_doses[amlo_dose["id"]]["taken"] is True
    assert m_doses[losartan_dose["id"]]["taken"] is False

    # 5. Buổi tối: bệnh nhân uống nốt Losartan
    t2 = await client.put(f"/api/v1/reminders/{losartan_dose['id']}/toggle?patient_id={patient_id}")
    assert t2.json()["taken"] is True

    # 6. Tổng kết cuối ngày: đạt 2/2 (100%)
    final_check = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert final_check.json()["completed_medications"] == 2
    assert final_check.json()["total_medications"] == 2


@pytest.mark.anyio
async def test_tier4_acute_antibiotic_treatment_course(client: AsyncClient, doctor_headers: Dict[str, str]):
    """
    46. [Tier 4 - Clinical] Đợt kháng sinh cấp tính 7 ngày (Amoxicillin 500mg, 3 lần/ngày):
    sinh đủ 3 cữ khi đang trong liệu trình và biến mất hoàn toàn sau khi đợt thuốc kết thúc.
    """
    patient_id = str(uuid.uuid4())
    start_dt = datetime.now(timezone.utc)
    end_dt = start_dt + timedelta(days=7)

    # 1. Đợt kháng sinh 7 ngày đang hiệu lực -> có đủ 3 cữ sáng/trưa/tối
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "diagnosis": "Nhiễm khuẩn đường hô hấp trên cấp tính",
            "start_date": start_dt.isoformat(),
            "end_date": end_dt.isoformat(),
            "medications": [
                {
                    "medication_name": "Amoxicillin 500mg",
                    "dosage": "1 viên",
                    "schedule_times": ["08:00", "13:00", "19:00"],
                    "instructions": "Uống sau ăn, uống đủ 7 ngày",
                }
            ],
        },
        headers=doctor_headers,
    )
    rem_active = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert len(rem_active.json()["medications"]) == 3

    # 2. Mô phỏng đợt kháng sinh đã kết thúc từ 7 ngày trước -> không còn nhắc uống
    exp_patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{exp_patient_id}/prescriptions/batch",
        json={
            "diagnosis": "Đợt kháng sinh đã kết thúc",
            "start_date": (datetime.now(timezone.utc) - timedelta(days=14)).isoformat(),
            "end_date": (datetime.now(timezone.utc) - timedelta(days=7)).isoformat(),
            "medications": [
                {"medication_name": "Amoxicillin 500mg", "dosage": "1 viên", "schedule_times": ["08:00", "13:00", "19:00"]}
            ],
        },
        headers=doctor_headers,
    )
    rem_expired = await client.get(f"/api/v1/reminders/today?patient_id={exp_patient_id}")
    assert len(rem_expired.json()["medications"]) == 0


@pytest.mark.anyio
async def test_tier4_concurrent_doctor_adjustment_and_patient_intake(
    client: AsyncClient, doctor_headers: Dict[str, str]
):
    """
    47. [Tier 4 - Clinical] Bệnh nhân uống cữ sáng, bác sĩ đổi giờ cữ tối (19:00 -> 20:00):
    trạng thái đã uống cữ sáng vẫn bảo toàn và cữ tối cập nhật sang mốc giờ mới.
    """
    patient_id = str(uuid.uuid4())
    create_res = await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={
            "medications": [
                {"medication_name": "Thuốc A", "dosage": "1", "schedule_times": ["08:00"]},
                {"medication_name": "Thuốc B", "dosage": "1", "schedule_times": ["19:00"]},
            ]
        },
        headers=doctor_headers,
    )
    rx_b_id = create_res.json()[1]["id"]

    # Bệnh nhân uống thuốc A buổi sáng
    rem1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    dose_a_id = rem1.json()["medications"][0]["id"]
    await client.put(f"/api/v1/reminders/{dose_a_id}/toggle?patient_id={patient_id}")

    # Bác sĩ điều chỉnh giờ uống thuốc B từ 19:00 sang 20:00
    await client.put(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/{rx_b_id}",
        json={"schedule_times": ["20:00"]},
        headers=doctor_headers,
    )

    # Kiểm tra thuốc A vẫn giữ đã uống, thuốc B hiển thị giờ mới 20:00
    rem2 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    med_map = {m["name"]: m for m in rem2.json()["medications"]}
    assert med_map["Thuốc A"]["taken"] is True
    assert med_map["Thuốc B"]["time"] == "20:00"


@pytest.mark.anyio
async def test_tier4_multiple_patients_isolation(client: AsyncClient, doctor_headers: Dict[str, str]):
    """
    48. [Tier 4 - Clinical] Cô lập dữ liệu giữa Bệnh nhân A và Bệnh nhân B:
    đơn thuốc và thao tác uống thuốc của bệnh nhân A không bao giờ rò rỉ sang bệnh nhân B.
    """
    patient_a = str(uuid.uuid4())
    patient_b = str(uuid.uuid4())

    # Bệnh nhân A: Metformin lúc 08:00
    await client.post(
        f"/api/v1/doctor/patients/{patient_a}/prescriptions/batch",
        json={"medications": [{"medication_name": "Metformin 500mg", "dosage": "1 viên", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )
    # Bệnh nhân B: Aspirin lúc 09:00
    await client.post(
        f"/api/v1/doctor/patients/{patient_b}/prescriptions/batch",
        json={"medications": [{"medication_name": "Aspirin 81mg", "dosage": "1 viên", "schedule_times": ["09:00"]}]},
        headers=doctor_headers,
    )

    # Bệnh nhân A đánh dấu đã uống thuốc
    rem_a = await client.get(f"/api/v1/reminders/today?patient_id={patient_a}")
    dose_a_id = rem_a.json()["medications"][0]["id"]
    await client.put(f"/api/v1/reminders/{dose_a_id}/toggle?patient_id={patient_a}")

    # Đối chiếu trạng thái của từng bệnh nhân hoàn toàn độc lập
    rem_a_final = await client.get(f"/api/v1/reminders/today?patient_id={patient_a}")
    rem_b_final = await client.get(f"/api/v1/reminders/today?patient_id={patient_b}")

    assert rem_a_final.json()["medications"][0]["taken"] is True
    assert rem_b_final.json()["medications"][0]["taken"] is False
    assert rem_a_final.json()["medications"][0]["name"] == "Metformin 500mg"
    assert rem_b_final.json()["medications"][0]["name"] == "Aspirin 81mg"


@pytest.mark.anyio
async def test_tier4_failover_and_idempotent_sync(client: AsyncClient, doctor_headers: Dict[str, str]):
    """
    49. [Tier 4 - Clinical] Mô phỏng mạng chập chờn gửi lặp request GET/PUT:
    hệ thống trả kết quả nhất quán, không nhân bản cữ thuốc.
    """
    patient_id = str(uuid.uuid4())
    await client.post(
        f"/api/v1/doctor/patients/{patient_id}/prescriptions/batch",
        json={"medications": [{"medication_name": "Idempotent Med", "dosage": "1", "schedule_times": ["08:00"]}]},
        headers=doctor_headers,
    )

    # 3 lần GET liên tiếp mô phỏng retry khi mạng yếu
    r1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    r2 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    r3 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")

    assert len(r1.json()["medications"]) == 1
    assert len(r2.json()["medications"]) == 1
    assert len(r3.json()["medications"]) == 1
    assert r1.json() == r2.json() == r3.json()

    dose_id = r1.json()["medications"][0]["id"]
    # Đánh dấu đã uống và kiểm tra lại bằng GET để xác nhận tính xác định
    t1 = await client.put(f"/api/v1/reminders/{dose_id}/toggle?patient_id={patient_id}")
    assert t1.json()["taken"] is True
    after_t1 = await client.get(f"/api/v1/reminders/today?patient_id={patient_id}")
    assert after_t1.json()["medications"][0]["taken"] is True
