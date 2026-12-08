"""Endpoint đồng bộ khuôn mặt chỉ trả dữ liệu sinh trắc học cho camera có token hợp lệ, cùng nhà."""
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI

from app.api.rest.endpoints.care import patients


# Lớp kiểm thử xác thực và phân quyền API lấy danh sách khuôn mặt đã đăng ký.
class EnrolledFacesAuthTests(unittest.IsolatedAsyncioTestCase):
    # Thiết lập camera giả, database mock và AsyncClient cho mỗi test xác thực khuôn mặt.
    async def asyncSetUp(self):
        self.camera = SimpleNamespace(id=uuid4(), device_type="CAMERA", house_id=uuid4())
        profile = SimpleNamespace(id=uuid4(), full_name="Cụ A", avatar_url=None, face_embedding="[0.1, 0.2]")
        self.db = SimpleNamespace(get=AsyncMock(return_value=self.camera), execute=AsyncMock(
            return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [profile]))))
        app = FastAPI()
        app.include_router(patients.router, prefix="/patients")
        app.dependency_overrides[patients.get_db] = lambda: self.db
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.token = "t" * 32
        self.env = patch.dict(os.environ, {"VIDEO_INGEST_TOKENS": json.dumps({str(self.camera.id): self.token})})
        self.env.start()

    # Dừng biến môi trường mock và đóng AsyncClient sau khi kết thúc mỗi test case.
    async def asyncTearDown(self):
        self.env.stop()
        await self.http.aclose()

    # Gửi yêu cầu GET tới endpoint danh sách khuôn mặt kèm device_id và headers tùy chọn.
    async def get(self, headers=None, device_id=None):
        return await self.http.get("/patients/enrolled-faces", params={"device_id": str(device_id or self.camera.id)}, headers=headers or {})

    # Kiểm tra API từ chối mã 401 khi thiếu token, sai token hoặc sai device_id.
    async def test_rejects_missing_or_wrong_token(self):
        self.assertEqual((await self.get()).status_code, 401)
        self.assertEqual((await self.get({"Authorization": "Bearer " + "x" * 32})).status_code, 401)
        self.assertEqual((await self.get({"Authorization": f"Bearer {self.token}"}, uuid4())).status_code, 401)
        self.db.execute.assert_not_called()

    # Kiểm tra camera hợp lệ nhận đúng embedding và truy vấn lọc theo đúng house_id.
    async def test_valid_camera_gets_only_its_house(self):
        response = await self.get({"Authorization": f"Bearer {self.token}"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()[0]["face_embedding"], [0.1, 0.2])
        query = str(self.db.execute.call_args.args[0].compile(compile_kwargs={"literal_binds": True}))
        self.assertIn(self.camera.house_id.hex, query.replace("-", ""))


if __name__ == "__main__":
    unittest.main()
