"""
TỔNG QUAN FILE: Hạ tầng kiểm thử End-to-End (E2E Harness & Fixtures) cho hệ thống Smart Elderly Care AI.

- Vai trò: Khởi tạo ứng dụng FastAPI E2E chạy qua ASGI (không cần bật server HTTP ngoài),
  kết nối PostgreSQL thực kết hợp Redis giả lập trong bộ nhớ (FakeRedis) và WebSocket giả lập (RecorderWS),
  đồng thời cung cấp hàm chạy contract test phía Frontend (Node.js & TypeScript compiler).
- Đối tượng được kiểm thử / Fixture chính:
  + FakeRedis & RecorderWS: Các lớp giả lập (test double) cho Redis cache và WebSocket broadcast.
  + E2EEntities: Dataclass lưu ID, tên và JWT token cho 2 bác sĩ, 2 tài khoản gia đình, 2 ngôi nhà, 3 bệnh nhân và 2 thiết bị.
  + Fixtures chính: `fake_redis`, `_reset_fake_redis_and_patch_service`, `e2e_app`, `e2e_entities`, `clean_schedule`, `client`, `ws_recorder`.
  + Helper chạy kiểm thử Frontend: `run_node_test`, `run_tsc_check`.
- Các nhóm test case: File cấu hình dùng chung (`conftest.py`) phục vụ toàn bộ 4 tầng kiểm thử E2E (`test_tier1_features.py` đến `test_tier4_scenarios.py`).
"""
from __future__ import annotations

import fnmatch
import json
import os
import subprocess
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from httpx import ASGITransport
from sqlalchemy import delete, or_, select

from app.api.rest.api import api_router
from app.api.websockets.vitals_ws import alert_clients, ws_router
from app.core import database as db_mod
from app.core.database import AsyncSessionFactory, engine, get_redis
from app.core.security import create_access_token
from app.main import (
    http_exception_handler,
    localize_api_messages,
    unhandled_exception_handler,
    validation_exception_handler,
)
from app.models.appointment import Appointment, AppointmentReminder
from app.models.device import Device
from app.models.elderly_profile import ElderlyProfile
from app.models.house import House, HouseMember
from app.models.incident import Incident
from app.models.user import User
from app.services.redis import redis_service

# Định nghĩa đường dẫn thư mục E2E và các thư mục frontend dùng để chạy contract test / kiểm tra TypeScript.
E2E_DIR = Path(__file__).resolve().parent
CLIENT_CONTRACTS_DIR = E2E_DIR / "client_contracts"
SMART_ELDERLY_ROOT = E2E_DIR.parents[2]  # d:\Capstone1_C1SE34\smart-elderly-care-ai
DOCTOR_WEB_DIR = SMART_ELDERLY_ROOT / "apps" / "doctor-web"
MOBILE_DIR = SMART_ELDERLY_ROOT / "apps" / "mobile"


class FakeRedis:
    """
    Lớp giả lập Redis bất đồng bộ (In-memory FakeRedis) phục vụ kiểm thử E2E.

    Hỗ trợ các thao tác cơ bản của `redis_service` gồm chuỗi (get/set/delete/keys/scan),
    danh sách (lpush/ltrim/lrange), tập hợp (sadd/srem/smembers) và hash (hset) hoàn toàn trong RAM.
    """

    def __init__(self) -> None:
        """Khởi tạo các kho lưu trữ giả lập trong bộ nhớ cho chuỗi, danh sách và tập hợp."""
        self._store: Dict[str, str] = {}
        self._lists: Dict[str, List[str]] = {}
        self._sets: Dict[str, set[str]] = {}

    async def get(self, key: str) -> Optional[str]:
        """Lấy giá trị chuỗi theo `key` từ kho lưu trữ giả lập (trả về None nếu không tồn tại)."""
        return self._store.get(key)

    async def set(self, key: str, value: str, ex: Optional[int] = None) -> bool:
        """Lưu giá trị chuỗi vào `key` (bỏ qua TTL `ex` trong bản giả lập tối giản) và trả về True."""
        self._store[key] = value
        return True

    async def delete(self, *keys: str) -> int:
        """Xóa một hoặc nhiều `keys` khỏi kho chuỗi/danh sách và trả về tổng số khóa đã xóa."""
        removed = 0
        for k in keys:
            if self._store.pop(k, None) is not None:
                removed += 1
            if self._lists.pop(k, None) is not None:
                removed += 1
        return removed

    async def keys(self, pattern: str = "*") -> List[str]:
        """Tìm và trả về danh sách các khóa chuỗi khớp mẫu wildcard `pattern` (dùng `fnmatch`)."""
        return [k for k in self._store if fnmatch.fnmatch(k, pattern)]

    async def scan(self, cursor: int = 0, match: str = "*", count: int = 100):
        """Mô phỏng lệnh SCAN của Redis, trả về con trỏ 0 cùng toàn bộ khóa khớp mẫu `match`."""
        return 0, await self.keys(match)

    async def lpush(self, key: str, *values: str) -> int:
        """Chèn các phần tử `values` vào đầu danh sách tại `key` và trả về độ dài mới của danh sách."""
        lst = self._lists.setdefault(key, [])
        for v in values:
            lst.insert(0, v)
        return len(lst)

    async def ltrim(self, key: str, start: int, stop: int) -> bool:
        """Cắt gọn danh sách tại `key`, chỉ giữ lại các phần tử trong đoạn `[start, stop]`."""
        if key in self._lists:
            self._lists[key] = self._lists[key][start : stop + 1]
        return True

    async def lrange(self, key: str, start: int, stop: int) -> List[str]:
        """Trả về danh sách con từ chỉ số `start` đến `stop` (hỗ trợ `stop = -1` để lấy tới cuối)."""
        lst = self._lists.get(key, [])
        return lst[start : (None if stop == -1 else stop + 1)]

    async def sadd(self, key: str, *values: str) -> int:
        """Thêm các phần tử vào tập hợp tại `key` và trả về số lượng phần tử thực sự được thêm mới."""
        s = self._sets.setdefault(key, set())
        before = len(s)
        s.update(values)
        return len(s) - before

    async def srem(self, key: str, *values: str) -> int:
        """Xóa các phần tử `values` khỏi tập hợp tại `key` và trả về số lượng phần tử đã bị xóa."""
        s = self._sets.get(key, set())
        before = len(s)
        for v in values:
            s.discard(v)
        return before - len(s)

    async def smembers(self, key: str) -> set[str]:
        """Trả về bản sao của tập hợp phần tử đang lưu tại `key`."""
        return set(self._sets.get(key, set()))

    async def hset(self, *args, **kwargs) -> int:
        """Giả lập lệnh ghi hash `HSET` của Redis, luôn trả về 1 để không làm gián đoạn luồng chạy."""
        return 1

    async def info(self) -> Dict[str, Any]:
        """Trả về thông tin trạng thái Redis giả lập phục vụ các endpoint kiểm tra sức khỏe hệ thống."""
        return {"used_memory_human": "1M", "connected_clients": 1, "redis_version": "fake-7.2"}

    async def dbsize(self) -> int:
        """Trả về tổng số khóa chuỗi hiện đang lưu trong FakeRedis."""
        return len(self._store)

    async def ping(self) -> bool:
        """Mô phỏng lệnh `PING` kiểm tra kết nối Redis, luôn trả về True."""
        return True

    def clear(self) -> None:
        """Xóa sạch toàn bộ dữ liệu chuỗi, danh sách và tập hợp để cô lập giữa các test case."""
        self._store.clear()
        self._lists.clear()
        self._sets.clear()


class RecorderWS:
    """
    Lớp WebSocket giả lập (test double) được đăng ký vào `vitals_ws.alert_clients`.

    Dùng để ghi lại toàn bộ sự kiện JSON mà backend broadcast ra WebSocket trong quá trình test,
    hoặc giả lập kết nối WebSocket bị đứt (`fail_on_send=True`) nhằm kiểm tra cơ chế tự dọn dẹp client chết.
    """

    def __init__(self, fail_on_send: bool = False) -> None:
        """Khởi tạo bộ ghi tin nhắn WebSocket với danh sách rỗng và tùy chọn giả lập lỗi khi gửi."""
        self.messages: List[dict] = []
        self.fail_on_send = fail_on_send

    async def send_text(self, data: str) -> None:
        """Nhận chuỗi JSON từ server broadcast, parse thành dict lưu vào `self.messages` hoặc ném lỗi nếu giả lập client chết."""
        # Kiểm tra cờ fail_on_send để giả lập lỗi RuntimeError của WebSocket chết khi kiểm thử cơ chế lọc client.
        if self.fail_on_send:
            raise RuntimeError("Simulated dead WS client")
        self.messages.append(json.loads(data))


@dataclass
class E2EEntities:
    """
    Dataclass lưu trữ toàn bộ thực thể mẫu (seed data) dùng chung trong một phiên kiểm thử E2E.

    Bao gồm thông tin và JWT token của 2 bác sĩ (`doctor`, `doctor2`), 2 người nhà (`family`, `family2`),
    2 ngôi nhà (`house`, `house2`), 3 bệnh nhân (`patient`, `patient2`, `patient3`) và 2 thiết bị (`device`, `device2`)
    để phục vụ kiểm thử đa tác nhân và cô lập dữ liệu giữa các hộ gia đình (multi-tenant).
    """

    doctor_id: uuid.UUID
    doctor_name: str
    doctor_token: str
    doctor2_id: uuid.UUID
    doctor2_name: str
    doctor2_token: str
    family_user_id: uuid.UUID
    family_token: str
    family2_user_id: uuid.UUID
    family2_token: str
    house_id: uuid.UUID
    house2_id: uuid.UUID
    patient_id: uuid.UUID
    patient_name: str
    patient2_id: uuid.UUID
    patient2_name: str
    patient3_id: uuid.UUID
    patient3_name: str
    device_id: uuid.UUID
    device2_id: uuid.UUID

    @property
    def doctor_headers(self) -> Dict[str, str]:
        """Trả về HTTP header Authorization chứa Bearer token của bác sĩ thứ nhất (phụ trách Nhà 1)."""
        return {"Authorization": f"Bearer {self.doctor_token}"}

    @property
    def doctor2_headers(self) -> Dict[str, str]:
        """Trả về HTTP header Authorization chứa Bearer token của bác sĩ thứ hai (phụ trách Nhà 2)."""
        return {"Authorization": f"Bearer {self.doctor2_token}"}

    @property
    def family_headers(self) -> Dict[str, str]:
        """Trả về HTTP header Authorization chứa Bearer token của người nhà thứ nhất (chủ Nhà 1)."""
        return {"Authorization": f"Bearer {self.family_token}"}

    @property
    def family2_headers(self) -> Dict[str, str]:
        """Trả về HTTP header Authorization chứa Bearer token của người nhà thứ hai (chủ Nhà 2)."""
        return {"Authorization": f"Bearer {self.family2_token}"}


def _build_e2e_app(fake_redis: FakeRedis) -> FastAPI:
    """
    Khởi tạo ứng dụng FastAPI dùng riêng cho kiểm thử E2E.

    Gắn đầy đủ middleware chuẩn hóa thông báo, exception handler, REST router `/api/v1`,
    WebSocket router `/ws`, và ghi đè dependency `get_redis` bằng `fake_redis`.
    """
    app = FastAPI(title="E2E SECA Backend")
    app.middleware("http")(localize_api_messages)
    app.add_exception_handler(HTTPException, http_exception_handler)
    app.add_exception_handler(RequestValidationError, validation_exception_handler)
    app.add_exception_handler(Exception, unhandled_exception_handler)
    app.include_router(api_router, prefix="/api/v1")
    app.include_router(ws_router, prefix="/ws")
    # Thay thế dependency get_redis thật bằng FakeRedis trong bộ nhớ.
    app.dependency_overrides[get_redis] = lambda: fake_redis
    return app


def run_node_test(
    test_file: str | Path,
    filter_pattern: Optional[str] = None,
    tz: str = "Asia/Ho_Chi_Minh",
) -> None:
    """
    Chạy file kiểm thử hợp đồng Frontend bằng `node --test` dưới múi giờ chỉ định.

    - `test_file`: Đường dẫn tới file `.test.cjs` cần chạy.
    - `filter_pattern`: Biểu thức regex lọc theo tên test case (`--test-name-pattern`), nếu cần chạy từng test cụ thể.
    - `tz`: Biến môi trường `TZ` (mặc định `Asia/Ho_Chi_Minh` tức UTC+7) để kiểm chứng logic ngày/giờ trên client.
    """
    cmd = ["node", "--test"]
    if filter_pattern:
        cmd.append(f"--test-name-pattern={filter_pattern}")
    cmd.append(str(test_file))
    # Chạy tiến trình con Node.js với giới hạn timeout 60 giây tại thư mục gốc smart-elderly-care-ai.
    proc = subprocess.run(
        cmd,
        cwd=str(SMART_ELDERLY_ROOT),
        env={**os.environ, "TZ": tz},
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=60,
    )
    if proc.returncode != 0:
        details = (proc.stdout or "") + "\n" + (proc.stderr or "")
        pytest.fail(f"Node contract check failed ({filter_pattern or test_file}):\n{details.strip()}")


def run_tsc_check(app_dir: Path) -> None:
    """
    Chạy lệnh kiểm tra kiểu TypeScript (`tsc --noEmit`) trong thư mục ứng dụng frontend (`doctor-web` hoặc `mobile`).

    Dùng làm cổng kiểm tra tĩnh (typecheck gate) bảo đảm mã nguồn TS biên dịch sạch không lỗi kiểu.
    """
    tsc_bin = app_dir / "node_modules" / ".bin" / ("tsc.cmd" if os.name == "nt" else "tsc")
    proc = subprocess.run(
        [str(tsc_bin), "--noEmit"],
        cwd=str(app_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=90,
    )
    if proc.returncode != 0:
        details = (proc.stdout or "") + "\n" + (proc.stderr or "")
        pytest.fail(f"TypeScript typecheck failed in {app_dir.name}:\n{details.strip()}")


@pytest.fixture(scope="session")
def fake_redis() -> FakeRedis:
    """Fixture phạm vi session cung cấp một thực thể `FakeRedis` dùng chung suốt đợt chạy test."""
    return FakeRedis()


@pytest.fixture(autouse=True)
def _reset_fake_redis_and_patch_service(fake_redis: FakeRedis, monkeypatch):
    """
    Fixture tự động chạy trước và sau mỗi test để xóa sạch `FakeRedis` và gắn mock client vào `redis_service`.

    Bảo đảm cache giữa các test case hoàn toàn độc lập và mọi lời gọi Redis bên trong backend đều đi qua `FakeRedis`.
    """
    fake_redis.clear()

    async def _client_override():
        """Hàm thay thế kết nối Redis thực bằng thể hiện FakeRedis dùng chung trong suốt mỗi bài kiểm thử E2E."""
        return fake_redis

    # Monkeypatch cả hàm tạo client của redis_service lẫn biến global _redis_client trong module database.
    monkeypatch.setattr(redis_service, "_client", _client_override)
    monkeypatch.setattr(db_mod, "_redis_client", fake_redis)
    yield
    fake_redis.clear()


@pytest.fixture(scope="session")
def e2e_app(fake_redis: FakeRedis) -> FastAPI:
    """Fixture phạm vi session khởi tạo đối tượng `FastAPI` đã cấu hình đầy đủ cho kiểm thử E2E."""
    return _build_e2e_app(fake_redis)


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def e2e_entities() -> AsyncGenerator[E2EEntities, None]:
    """
    Fixture bất đồng bộ phạm vi session khởi tạo dữ liệu mẫu thực tế trong PostgreSQL và dọn dẹp khi kết thúc.

    Tạo 2 bác sĩ, 2 người nhà, 2 hộ gia đình (`house1`, `house2`), 3 hồ sơ người cao tuổi và 2 thiết bị Edge Hub,
    sinh JWT access token hợp lệ cho từng tài khoản, rồi tự động xóa sạch toàn bộ dữ liệu test ở khối `finally`.
    """
    engine.echo = False
    tag = uuid.uuid4().hex[:8]
    doc1_id, doc2_id = uuid.uuid4(), uuid.uuid4()
    fam1_id, fam2_id = uuid.uuid4(), uuid.uuid4()
    house1_id, house2_id = uuid.uuid4(), uuid.uuid4()
    pat1_id, pat2_id, pat3_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    dev1_id, dev2_id = uuid.uuid4(), uuid.uuid4()

    doc1_name = f"BS. E2E Một {tag}"
    doc2_name = f"BS. E2E Hai {tag}"
    pat1_name = f"Cụ E2E Nguyễn Thị Hoa {tag}"
    pat2_name = f"Cụ E2E Trần Văn Bình {tag}"
    pat3_name = f"Cụ E2E Lê Minh Tâm {tag}"

    # Chèn các bản ghi người dùng, ngôi nhà, thành viên, hồ sơ người cao tuổi và thiết bị vào DB theo đúng thứ tự khóa ngoại.
    async with AsyncSessionFactory() as db:
        db.add_all(
            [
                User(id=doc1_id, full_name=doc1_name, phone=f"+8491{doc1_id.int % 10**7:07d}", hashed_password="e2e", role="doctor", fcm_token=None),
                User(id=doc2_id, full_name=doc2_name, phone=f"+8492{doc2_id.int % 10**7:07d}", hashed_password="e2e", role="doctor", fcm_token=None),
                User(id=fam1_id, full_name=f"Người Nhà E2E 1 {tag}", phone=f"+8493{fam1_id.int % 10**7:07d}", hashed_password="e2e", role="owner", fcm_token=None),
                User(id=fam2_id, full_name=f"Người Nhà E2E 2 {tag}", phone=f"+8494{fam2_id.int % 10**7:07d}", hashed_password="e2e", role="owner", fcm_token=None),
            ]
        )
        await db.flush()
        db.add_all(
            [
                House(id=house1_id, name=f"Nhà E2E 1 {tag}", owner_id=fam1_id),
                House(id=house2_id, name=f"Nhà E2E 2 {tag}", owner_id=fam2_id),
            ]
        )
        await db.flush()
        db.add_all(
            [
                HouseMember(house_id=house1_id, user_id=doc1_id, role_in_house="DOCTOR", status="ACTIVE"),
                HouseMember(house_id=house1_id, user_id=fam1_id, role_in_house="OWNER", status="ACTIVE", can_manage_records=True),
                HouseMember(house_id=house2_id, user_id=doc2_id, role_in_house="DOCTOR", status="ACTIVE"),
                HouseMember(house_id=house2_id, user_id=fam2_id, role_in_house="OWNER", status="ACTIVE", can_manage_records=True),
                ElderlyProfile(id=pat1_id, house_id=house1_id, full_name=pat1_name, birth_year=1945, gender="FEMALE"),
                ElderlyProfile(id=pat2_id, house_id=house1_id, full_name=pat2_name, birth_year=1942, gender="MALE"),
                ElderlyProfile(id=pat3_id, house_id=house2_id, full_name=pat3_name, birth_year=1940, gender="MALE"),
                Device(id=dev1_id, device_id=f"E2E_DEV1_{tag}", name="E2E Hub 1", device_type="EDGE_HUB", owner_id=fam1_id, house_id=house1_id, elderly_id=pat1_id),
                Device(id=dev2_id, device_id=f"E2E_DEV2_{tag}", name="E2E Hub 2", device_type="EDGE_HUB", owner_id=fam2_id, house_id=house2_id, elderly_id=pat3_id),
            ]
        )
        await db.commit()

    # Đóng gói toàn bộ ID và JWT token vào đối tượng E2EEntities để truyền cho các test case.
    entities = E2EEntities(
        doctor_id=doc1_id,
        doctor_name=doc1_name,
        doctor_token=create_access_token(doc1_id, token_version=1),
        doctor2_id=doc2_id,
        doctor2_name=doc2_name,
        doctor2_token=create_access_token(doc2_id, token_version=1),
        family_user_id=fam1_id,
        family_token=create_access_token(fam1_id, token_version=1),
        family2_user_id=fam2_id,
        family2_token=create_access_token(fam2_id, token_version=1),
        house_id=house1_id,
        house2_id=house2_id,
        patient_id=pat1_id,
        patient_name=pat1_name,
        patient2_id=pat2_id,
        patient2_name=pat2_name,
        patient3_id=pat3_id,
        patient3_name=pat3_name,
        device_id=dev1_id,
        device2_id=dev2_id,
    )
    # Bảo đảm xóa toàn bộ bản ghi E2E tạo ra trong PostgreSQL ở khối finally ngay cả khi test thất bại.
    try:
        yield entities
    finally:
        user_ids = [doc1_id, doc2_id, fam1_id, fam2_id]
        pat_ids = [pat1_id, pat2_id, pat3_id]
        house_ids = [house1_id, house2_id]
        dev_ids = [dev1_id, dev2_id]
        # Xóa theo thứ tự ngược lại của quan hệ khóa ngoại: Incident -> Reminder -> Appointment -> Device -> ElderlyProfile -> HouseMember -> House -> User.
        async with AsyncSessionFactory() as db:
            apt_subq = select(Appointment.id).where(
                or_(Appointment.patient_id.in_(pat_ids), Appointment.doctor_id.in_(user_ids), Appointment.house_id.in_(house_ids))
            )
            await db.execute(delete(Incident).where(or_(Incident.device_id.in_(dev_ids), Incident.acknowledged_by.in_(user_ids))))
            await db.execute(delete(AppointmentReminder).where(AppointmentReminder.appointment_id.in_(apt_subq)))
            await db.execute(delete(Appointment).where(or_(Appointment.patient_id.in_(pat_ids), Appointment.doctor_id.in_(user_ids), Appointment.house_id.in_(house_ids))))
            await db.execute(delete(Device).where(Device.id.in_(dev_ids)))
            await db.execute(delete(ElderlyProfile).where(ElderlyProfile.id.in_(pat_ids)))
            await db.execute(delete(HouseMember).where(HouseMember.house_id.in_(house_ids)))
            await db.execute(delete(House).where(House.id.in_(house_ids)))
            await db.execute(delete(User).where(User.id.in_(user_ids)))
            await db.commit()
        await engine.dispose()


@pytest_asyncio.fixture(loop_scope="session")
async def clean_schedule(e2e_entities: E2EEntities) -> AsyncGenerator[None, None]:
    """
    Fixture dọn dẹp sau mỗi test case: xóa toàn bộ lịch hẹn, lời nhắc và sự cố sinh ra cho các thực thể E2E.

    Giúp mỗi bài kiểm thử bắt đầu với bảng lịch hẹn và sự cố sạch sẽ mà không phải tạo lại User/House/Patient.
    """
    yield
    user_ids = [e2e_entities.doctor_id, e2e_entities.doctor2_id, e2e_entities.family_user_id, e2e_entities.family2_user_id]
    pat_ids = [e2e_entities.patient_id, e2e_entities.patient2_id, e2e_entities.patient3_id]
    house_ids = [e2e_entities.house_id, e2e_entities.house2_id]
    dev_ids = [e2e_entities.device_id, e2e_entities.device2_id]
    async with AsyncSessionFactory() as db:
        apt_subq = select(Appointment.id).where(
            or_(Appointment.patient_id.in_(pat_ids), Appointment.doctor_id.in_(user_ids), Appointment.house_id.in_(house_ids))
        )
        await db.execute(delete(Incident).where(or_(Incident.device_id.in_(dev_ids), Incident.acknowledged_by.in_(user_ids))))
        await db.execute(delete(AppointmentReminder).where(AppointmentReminder.appointment_id.in_(apt_subq)))
        await db.execute(delete(Appointment).where(or_(Appointment.patient_id.in_(pat_ids), Appointment.doctor_id.in_(user_ids), Appointment.house_id.in_(house_ids))))
        await db.commit()


@pytest_asyncio.fixture(loop_scope="session")
async def client(e2e_app: FastAPI) -> AsyncGenerator[httpx.AsyncClient, None]:
    """Fixture tạo `httpx.AsyncClient` gắn trực tiếp vào `e2e_app` qua ASGI transport để gọi HTTP API trong bộ nhớ."""
    async with httpx.AsyncClient(transport=ASGITransport(app=e2e_app), base_url="http://test") as ac:
        yield ac


@pytest.fixture
def ws_recorder():
    """
    Fixture đăng ký một `RecorderWS` vào `vitals_ws.alert_clients` để bắt mọi thông điệp WebSocket broadcast,
    và tự động gỡ ra trong khối `finally` sau khi test kết thúc nhằm tránh rò rỉ client giả lập.
    """
    rec = RecorderWS()
    alert_clients.append(rec)
    # Bảo đảm gỡ bỏ RecorderWS khỏi danh sách alert_clients ở khối finally sau khi test kết thúc tránh rò rỉ client giả lập.
    try:
        yield rec
    finally:
        if rec in alert_clients:
            alert_clients.remove(rec)
