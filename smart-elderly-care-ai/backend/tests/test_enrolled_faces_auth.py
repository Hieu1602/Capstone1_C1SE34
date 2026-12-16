"""
TỔNG QUAN FILE: Bộ kiểm thử xác thực và phân quyền API lấy danh sách khuôn mặt đã đăng ký (`/patients/enrolled-faces`).

- Vai trò: Đảm bảo endpoint đồng bộ khuôn mặt cho camera AI (Edge AI) chỉ trả về vector đặc trưng sinh trắc học
  (`face_embedding`) cho thiết bị camera sở hữu Bearer token hợp lệ và thuộc đúng hộ gia đình (`house_id`).
- Đối tượng được kiểm thử / Fixture chính:
  + Router `app.api.rest.endpoints.care.patients.router` (gắn vào FastAPI test app).
  + Lớp test `EnrolledFacesAuthTests` kế thừa `unittest.IsolatedAsyncioTestCase`, sử dụng `asyncSetUp`/`asyncTearDown`
    để mock DB session (`self.db`), biến môi trường `VIDEO_INGEST_TOKENS`, và `httpx.AsyncClient`.
- Các nhóm test case:
  1. `test_rejects_missing_or_wrong_token`: Từ chối HTTP 401 khi thiếu token, sai token hoặc `device_id` không khớp token.
  2. `test_valid_camera_gets_only_its_house`: Camera hợp lệ nhận HTTP 200 với dữ liệu embedding và truy vấn DB lọc theo đúng `house_id`.
"""
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI

from app.api.rest.endpoints.care import patients


class EnrolledFacesAuthTests(unittest.IsolatedAsyncioTestCase):
    """Lớp kiểm thử bất đồng bộ cho cơ chế xác thực Bearer token và cô lập dữ liệu theo hộ gia đình của endpoint khuôn mặt."""

    async def asyncSetUp(self):
        """Thiết lập camera giả, hồ sơ bệnh nhân mẫu, DB mock, FastAPI app và biến môi trường token trước mỗi test."""
        # Tạo camera giả (thuộc 1 house_id riêng) và 1 hồ sơ người cao tuổi có vector face_embedding dạng JSON.
        self.camera = SimpleNamespace(id=uuid4(), device_type="CAMERA", house_id=uuid4())
        profile = SimpleNamespace(id=uuid4(), full_name="Cụ A", avatar_url=None, face_embedding="[0.1, 0.2]")
        # Giả lập phiên DB: db.get trả về camera, db.execute trả về danh sách hồ sơ [profile].
        self.db = SimpleNamespace(get=AsyncMock(return_value=self.camera), execute=AsyncMock(
            return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [profile]))))
        # Khởi tạo FastAPI tối giản chỉ gắn router patients và ghi đè dependency get_db.
        app = FastAPI()
        app.include_router(patients.router, prefix="/patients")
        app.dependency_overrides[patients.get_db] = lambda: self.db
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        # Cấu hình token hợp lệ cho camera thông qua biến môi trường VIDEO_INGEST_TOKENS.
        self.token = "t" * 32
        self.env = patch.dict(os.environ, {"VIDEO_INGEST_TOKENS": json.dumps({str(self.camera.id): self.token})})
        self.env.start()

    async def asyncTearDown(self):
        """Khôi phục biến môi trường gốc và đóng kết nối `httpx.AsyncClient` sau khi hoàn tất mỗi test."""
        self.env.stop()
        await self.http.aclose()

    async def get(self, headers=None, device_id=None):
        """Hàm phụ trợ gửi GET tới `/patients/enrolled-faces` kèm tham số `device_id` và HTTP headers."""
        return await self.http.get("/patients/enrolled-faces", params={"device_id": str(device_id or self.camera.id)}, headers=headers or {})

    async def test_rejects_missing_or_wrong_token(self):
        """Kiểm tra API trả về 401 khi thiếu header Authorization, sai token hoặc token không khớp `device_id`, đồng thời không truy vấn danh sách hồ sơ."""
        # Lần lượt gọi API với 3 trường hợp lỗi xác thực: không header, sai token, và đúng token nhưng device_id khác.
        self.assertEqual((await self.get()).status_code, 401)
        self.assertEqual((await self.get({"Authorization": "Bearer " + "x" * 32})).status_code, 401)
        self.assertEqual((await self.get({"Authorization": f"Bearer {self.token}"}, uuid4())).status_code, 401)
        # Bảo đảm từ chối sớm ở bước xác thực nên câu lệnh truy vấn danh sách bệnh nhân chưa bao giờ được chạy.
        self.db.execute.assert_not_called()

    async def test_valid_camera_gets_only_its_house(self):
        """Kiểm tra camera có token hợp lệ nhận HTTP 200 kèm `face_embedding` đã giải mã và câu SQL lọc đúng `house_id` của camera."""
        response = await self.get({"Authorization": f"Bearer {self.token}"})
        # Xác nhận trạng thái 200 và vector embedding trả về đã được parse thành mảng float.
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()[0]["face_embedding"], [0.1, 0.2])
        # Biên dịch câu lệnh SQLAlchemy đã truyền vào db.execute để kiểm tra điều kiện lọc chứa đúng house_id của camera.
        query = str(self.db.execute.call_args.args[0].compile(compile_kwargs={"literal_binds": True}))
        self.assertIn(self.camera.house_id.hex, query.replace("-", ""))

    async def test_relatives_are_active_members_of_same_house(self):
        """Người thân: cần token camera; SQL chỉ lấy thành viên ACTIVE, cùng nhà và không phải bác sĩ."""
        url, params = "/patients/enrolled-relatives", {"device_id": str(self.camera.id)}
        self.assertEqual((await self.http.get(url, params=params)).status_code, 401)
        self.db.execute.assert_not_called()

        user = SimpleNamespace(id=uuid4(), full_name="Con B", avatar_url="data:image/jpeg;base64,AA==")
        self.db.execute.return_value = SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [user]))
        response = await self.http.get(url, params=params, headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(response.headers["X-House-Mode"], "HOME")
        self.assertEqual(response.json(), [{"user_id": str(user.id), "full_name": "Con B", "face_image": user.avatar_url}])
        query = str(self.db.execute.call_args.args[0].compile(compile_kwargs={"literal_binds": True}))
        self.assertEqual(query.replace("-", "").count(self.camera.house_id.hex), 2)
        for condition in ("house_members.status = 'ACTIVE'", "'doctor'", "users.is_active IS"):
            self.assertIn(condition, query)


if __name__ == "__main__":
    unittest.main()
