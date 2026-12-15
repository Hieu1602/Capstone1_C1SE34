"""
TỔNG QUAN FILE: Kiểm thử bộ thiết bị dùng chung mã vạch (`app/services/device_kits.py`) trên PostgreSQL thật.

- Chỉ chạy khi có `KIT_TEST_DATABASE_URL` trỏ tới cơ sở dữ liệu TẠM; không bao giờ dùng `DATABASE_URL` thật.
- Nhóm test: mỗi mã một chủ, hai người quét cùng lúc, gỡ bộ cất dữ liệu cũ, xóa tài khoản giải phóng mã, không gắn nhầm nhà.
"""
import asyncio
import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

URL = os.getenv("KIT_TEST_DATABASE_URL", "")
CODE = "CAM_SN_22550A3009164"
MEMBERS = [
    {"device_id": "SECA_HUB_T1", "name": "E-Hub", "device_type": "EDGE_HUB"},
    {"device_id": CODE, "name": "Camera", "device_type": "CAMERA", "stream_url": "rtsp://cam/stream1"},
    {"device_id": "BLE_BAND_T1", "name": "Đồng hồ", "device_type": "SMARTBAND"},
]


@unittest.skipUnless(URL, "cần KIT_TEST_DATABASE_URL trỏ tới PostgreSQL tạm")
class DeviceKitTests(unittest.IsolatedAsyncioTestCase):
    """Mỗi test tự dọn các bảng liên quan trong cơ sở dữ liệu tạm."""

    async def asyncSetUp(self):
        import httpx
        from fastapi import FastAPI
        from sqlalchemy import text
        from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

        import app.models  # noqa: F401
        from app.api.deps import get_current_user
        from app.api.rest.endpoints.admin import users
        from app.api.rest.endpoints.care import devices
        from app.core.database import Base, get_db
        from app.services.redis import redis_service

        self.text = text
        self.engine = create_async_engine(URL)
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(text("CREATE TABLE IF NOT EXISTS audit_logs (event text, user_name text, ip_address text, severity text, details text,"
                                    " admin_id text, action text, target_type text, target_id text, reason text, old_value text, new_value text)"))
            await conn.execute(text("TRUNCATE users, houses, devices, device_kits, device_archives CASCADE"))
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)

        self.user = None
        app_ = FastAPI()
        app_.include_router(devices.router, prefix="/devices")
        app_.include_router(users.router, prefix="/users")

        async def db():
            async with self.session() as session:
                try:
                    yield session
                    await session.commit()
                except Exception:
                    await session.rollback()
                    raise

        async def me():
            return self.user

        app_.dependency_overrides[get_db] = db
        app_.dependency_overrides[get_current_user] = me
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app_), base_url="http://test")
        self.redis = patch.object(redis_service, "delete_key", new=AsyncMock())
        self.forgotten = self.redis.start()
        self.limit = patch.object(redis_service, "count_attempt", new=AsyncMock(return_value=1))
        self.limit.start()

    async def asyncTearDown(self):
        self.limit.stop()
        self.redis.stop()
        await self.http.aclose()
        await self.engine.dispose()

    async def add_user(self, name, role="member"):
        from app.core.security import hash_password
        from app.models.user import User

        async with self.session() as db:
            user = User(full_name=name, hashed_password=hash_password("Matkhau1!"), phone=f"09{uuid.uuid4().int % 10**8:08d}", role=role)
            db.add(user)
            await db.commit()
            return user

    async def as_(self, user):
        """Nạp lại user trong mỗi request giống dependency thật."""
        from app.models.user import User

        async with self.session() as db:
            self.user = await db.get(User, user.id)

    async def scalar(self, sql, **params):
        async with self.session() as db:
            return (await db.execute(self.text(sql), params)).scalar()

    async def new_kit(self):
        from app.services.device_kits import create_kit

        async with self.session() as db:
            kit = await create_kit(db, CODE, "Bộ SECA 01", MEMBERS)
            await db.commit()
            return kit

    async def claim(self, user, code=CODE):
        await self.as_(user)
        return await self.http.post("/devices/claim", json={"code": code})

    async def add_history(self):
        """Giả lập dữ liệu sức khỏe, sự cố và video của chủ hiện tại."""
        async with self.session() as db:
            for sql in (
                "INSERT INTO vital_signs (id, time, device_id, heart_rate) SELECT gen_random_uuid(), now(), id, 88 FROM devices WHERE device_type='SMARTBAND'",
                "INSERT INTO incidents (id, device_id, alert_type, alert_level, message, is_acknowledged) SELECT gen_random_uuid(), id, 'FALL_DETECTED', 'HIGH', 'Cụ A ngã', true FROM devices WHERE device_type='CAMERA'",
                "INSERT INTO camera_recordings (id, device_id, object_key, kind, started_at, duration, size_bytes) SELECT gen_random_uuid(), id, 'old.mp4', 'segment', now(), 10, 5 FROM devices WHERE device_type='CAMERA'",
            ):
                await db.execute(self.text(sql))
            await db.commit()

    async def test_one_code_one_owner_then_reusable_with_clean_history(self):
        kit = await self.new_kit()
        owner, stranger = await self.add_user("Chủ Một"), await self.add_user("Chủ Hai")
        first = await self.claim(owner)
        self.assertEqual(first.status_code, 201, first.text)
        self.assertEqual([d["device_type"] for d in first.json()["devices"]], ["EDGE_HUB", "CAMERA", "SMARTBAND"])
        self.assertEqual(len((await self.http.get("/devices")).json()), 3)
        await self.add_history()

        refused = await self.claim(stranger)
        self.assertEqual(refused.status_code, 409)
        self.assertNotIn("Chủ Một", refused.text)
        self.assertEqual((await self.http.get("/devices")).json(), [])
        camera_id = next(m["id"] for m in kit.members if m["device_type"] == "CAMERA")
        self.assertEqual((await self.http.delete(f"/devices/{camera_id}")).status_code, 403)

        await self.as_(owner)
        removed = await self.http.delete(f"/devices/{camera_id}")
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertEqual(len(removed.json()["removed_ids"]), 3)
        forgotten = {call.args[0] for call in self.forgotten.await_args_list}
        self.assertLessEqual({f"device:{camera_id}:vitals", "device:BLE_BAND_T1:vitals"}, forgotten)
        for table in ("devices", "vital_signs", "incidents", "camera_recordings"):
            self.assertEqual(await self.scalar(f"SELECT count(*) FROM {table}"), 0, table)
            self.assertGreater(await self.scalar("SELECT count(*) FROM device_archive_rows WHERE table_name=:t", t=table), 0, table)
        self.assertEqual(await self.scalar("SELECT data->>'heart_rate' FROM device_archive_rows WHERE table_name='vital_signs'"), "88")

        second = await self.claim(stranger)
        self.assertEqual(second.status_code, 201, second.text)
        # UUID giữ nguyên để camera/E-Hub không phải cấu hình lại; chủ mới không thấy gì của chủ cũ.
        devices = {d["device_type"]: d for d in (await self.http.get("/devices")).json()}
        self.assertEqual(devices["CAMERA"]["id"], camera_id)
        self.assertEqual(devices["CAMERA"]["config"]["stream_url"], "rtsp://cam/stream1")
        self.assertEqual(await self.scalar("SELECT count(*) FROM incidents"), 0)
        self.assertIsNotNone(await self.scalar("SELECT history_from FROM devices WHERE device_type='CAMERA'"))

    async def test_two_people_scanning_together_only_one_wins(self):
        from app.models.user import User
        from app.services.device_kits import KitError, claim

        await self.new_kit()
        people = [await self.add_user("Người Một"), await self.add_user("Người Hai")]

        async def attempt(person):
            async with self.session() as db:
                try:
                    await claim(db, CODE, await db.get(User, person.id))
                    await asyncio.sleep(0.2)
                    await db.commit()
                    return 201
                except KitError as exc:
                    await db.rollback()
                    return exc.status

        self.assertEqual(sorted(await asyncio.gather(*map(attempt, people))), [201, 409])
        self.assertEqual(await self.scalar("SELECT count(*) FROM devices"), 3)
        self.assertEqual(await self.scalar("SELECT count(*) FROM houses"), 1)

    async def test_account_deletion_archives_profile_and_frees_code(self):
        await self.new_kit()
        owner, other = await self.add_user("Chủ Một"), await self.add_user("Chủ Hai")
        self.assertEqual((await self.claim(owner)).status_code, 201)
        await self.add_history()
        async with self.session() as db:
            await db.execute(self.text("INSERT INTO elderly_profiles (id, house_id, full_name) SELECT gen_random_uuid(), id, 'Cụ A' FROM houses"))
            await db.commit()
        await self.as_(owner)
        gone = await self.http.request("DELETE", "/users/me", json={"password": "Matkhau1!"})
        self.assertEqual(gone.status_code, 200, gone.text)
        for table in ("devices", "houses", "elderly_profiles"):
            self.assertEqual(await self.scalar(f"SELECT count(*) FROM {table}"), 0, table)
        self.assertEqual(await self.scalar("SELECT data->>'full_name' FROM device_archive_rows WHERE table_name='elderly_profiles'"), "Cụ A")
        self.assertEqual((await self.claim(other)).status_code, 201)

    async def test_admin_deletion_also_archives_and_frees_code(self):
        await self.new_kit()
        owner, admin = await self.add_user("Chủ Một"), await self.add_user("Quản trị", role="admin")
        await self.claim(owner)
        await self.add_history()
        await self.as_(admin)
        gone = await self.http.delete(f"/users/{owner.id}")
        self.assertEqual(gone.status_code, 200, gone.text)
        self.assertEqual(await self.scalar("SELECT count(*) FROM device_archive_rows WHERE table_name='vital_signs'"), 1)
        self.assertEqual((await self.claim(await self.add_user("Chủ Hai"))).status_code, 201)

    async def test_former_owner_leaving_does_not_remove_transferred_devices(self):
        await self.new_kit()
        former, heir = await self.add_user("Chủ Cũ"), await self.add_user("Chủ Mới")
        await self.claim(former)
        async with self.session() as db:
            await db.execute(self.text("DELETE FROM house_members"))
            await db.execute(self.text("UPDATE houses SET owner_id=:u"), {"u": heir.id})
            await db.commit()
        await self.as_(former)
        gone = await self.http.request("DELETE", "/users/me", json={"password": "Matkhau1!"})
        self.assertEqual(gone.status_code, 200, gone.text)
        self.assertEqual(await self.scalar("SELECT count(*) FROM devices WHERE owner_id=:u", u=heir.id), 3)
        self.assertIsNotNone(await self.scalar("SELECT house_id FROM device_kits"))

    async def test_unclaimed_kit_signal_is_not_attached_to_someone_elses_house(self):
        from fastapi import HTTPException
        from app.crud.crud_vital import crud_vital

        await self.new_kit()
        neighbour = await self.add_user("Hàng Xóm")
        async with self.session() as db:
            await db.execute(self.text("INSERT INTO houses (id, name, owner_id, current_mode) VALUES (gen_random_uuid(), 'Nhà khác', :u, 'HOME')"), {"u": neighbour.id})
            await db.commit()
        async with self.session() as db:
            with self.assertRaises(HTTPException):
                await crud_vital.create(db, {"device_id": "BLE_BAND_T1", "heart_rate": 90})
        self.assertEqual(await self.scalar("SELECT count(*) FROM devices"), 0)

    async def test_existing_devices_become_claimed_kit_without_losing_history(self):
        from app.services.device_kits import create_kit

        owner, other = await self.add_user("Chủ Một"), await self.add_user("Chủ Hai")
        await self.as_(owner)
        added = await self.http.post("/devices", json={"device_id": CODE, "name": "Camera nhà", "device_type": "CAMERA"})
        self.assertEqual(added.status_code, 201, added.text)
        await self.add_history()
        async with self.session() as db:
            await create_kit(db, CODE, "Bộ SECA 01", MEMBERS)
            await db.commit()
        self.assertEqual(len((await self.http.get("/devices")).json()), 3)
        self.assertEqual(await self.scalar("SELECT count(*) FROM incidents"), 1)
        self.assertIsNone(await self.scalar("SELECT history_from FROM devices WHERE device_type='CAMERA'"))
        self.assertEqual((await self.claim(other)).status_code, 409)

    async def test_old_video_is_hidden_from_new_owner(self):
        from types import SimpleNamespace
        from fastapi import HTTPException, Response
        from app.api.rest.endpoints.camera import camera_archive, camera_hls

        claimed = datetime.now(timezone.utc) - timedelta(minutes=10)
        camera = SimpleNamespace(id=uuid.uuid4(), history_from=claimed)
        context = (SimpleNamespace(id=uuid.uuid4()), (camera, {}))
        old = claimed - timedelta(minutes=20)
        with patch("app.api.rest.endpoints.camera.camera.forward_camera", new=AsyncMock()) as edge:
            result = await camera_archive.coverage(old, claimed - timedelta(minutes=1), context, None)
            self.assertEqual(result, {"items": []})
            with self.assertRaises(HTTPException):
                await camera_hls.create_session(old, claimed - timedelta(minutes=1), Response(), context, None)
            edge.assert_not_awaited()
            # Cửa sổ vắt qua mốc nhận máy nhưng camera trả về đoạn cũ: không được cấp liên kết.
            edge.return_value = {"file": "SD_c_1_60s.mp4", "started_at": old.isoformat(), "duration": 60}
            with patch.object(camera_hls, "recordings", new=AsyncMock(return_value=[])), self.assertRaises(HTTPException):
                await camera_hls.create_session(old, claimed + timedelta(minutes=1), Response(), context, None)


if __name__ == "__main__":
    unittest.main()
