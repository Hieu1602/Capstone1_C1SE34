"""
TỔNG QUAN FILE: test_camera_hls.py

- Vai trò:
  Kiểm thử luồng phát lại video lưu trữ qua giao thức HLS (HTTP Live Streaming) của camera,
  bao gồm cấp phát JWT ticket phiên xem, sinh danh sách phát M3U8, kiểm tra lại quyền khi tải
  từng phân đoạn `.ts`, và chuẩn hóa timestamp luồng MPEG-TS bằng ffmpeg.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Module mục tiêu: `app.api.rest.endpoints.camera.camera_hls` (router HLS và hàm `transport_stream`).
  + Mock sử dụng: FastAPI `dependency_overrides` (`get_db`, `viewer`), `httpx.ASGITransport` làm client
    gọi API không qua mạng thật, `AsyncMock`/`MagicMock` giả lập DB, `crud_user.get`, hàm kiểm tra quyền
    `access`, `video_storage.client` (S3) và `subprocess.run` (ffmpeg).

- Các nhóm test case chính:
  1. `HlsTests`: Sinh manifest `.m3u8` đủ segment + `#EXT-X-DISCONTINUITY`, tính mốc `end` theo segment
     mới nhất, kiểm tra lại quyền khi tải `.ts`, từ chối ticket hết hạn/sai/user bị thu hồi (401),
     phát hiện thay đổi lưu trữ giữa phiên (409), lỗi `NoSuchKey` từ S3 (404), giới hạn khung thời gian (400).
  2. `MediaTests`: Chuẩn hóa timestamp MPEG-TS bằng `-output_ts_offset`, từ chối sai kích thước (`ValueError`)
     và luôn đóng `Body` stream S3 sau khi đọc.
"""

import io
import time
import unittest
from datetime import datetime, timezone, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
from fastapi import FastAPI

from app.api.rest.endpoints.camera import camera_hls as hls


# Bộ test bất đồng bộ cho phiên phát HLS, manifest M3U8 và phân đoạn .ts.
class HlsTests(unittest.IsolatedAsyncioTestCase):
    """Bộ kiểm thử bất đồng bộ cho phiên phát HLS, manifest M3U8 và phân đoạn `.ts`."""

    # Thiết lập ứng dụng FastAPI giả lập, danh sách segment mẫu và các mock kiểm tra quyền truy cập.
    async def asyncSetUp(self):
        """Khởi tạo FastAPI test app, 3 segment mẫu trên S3 giả và mock kiểm tra quyền user."""
        self.device = SimpleNamespace(id=uuid4())
        self.user = SimpleNamespace(id=uuid4())
        self.start = datetime.now(timezone.utc) - timedelta(minutes=5)
        # Tạo 3 phân đoạn video TS mẫu dài 2 giây mỗi đoạn, nối tiếp nhau từ mốc self.start
        self.rows = [SimpleNamespace(id=uuid4(), device_id=self.device.id, kind="segment",
                                    started_at=self.start + timedelta(seconds=i * 2), duration=2,
                                    object_key=f"test/{i}.ts", size_bytes=188) for i in range(3)]
        self.db = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: self.rows)),
                                  get=AsyncMock(return_value=self.rows[0]))
        app = FastAPI()
        app.include_router(hls.router, prefix="/camera/archive/hls")
        app.dependency_overrides[hls.get_db] = lambda: self.db
        app.dependency_overrides[hls.viewer] = lambda: (self.user, (self.device, {}))
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        # Bật patch cho crud_user.get và access để có thể kiểm soát kết quả phân quyền ở từng test
        self.user_patch = patch.object(hls.crud_user, "get", AsyncMock(return_value=self.user))
        self.access_patch = patch.object(hls, "access", AsyncMock(return_value=(self.device, {})))
        self.user_patch.start()
        self.access_patch.start()

    # Đóng HTTP client và gỡ các mock patch sau mỗi test case.
    async def asyncTearDown(self):
        """Giải phóng HTTP client bất đồng bộ và gỡ bỏ patch phân quyền sau mỗi bài test."""
        await self.client.aclose()
        self.user_patch.stop()
        self.access_patch.stop()

    # Helper gọi endpoint khởi tạo phiên HLS và trả về JSON session.
    async def session(self):
        """Gọi API `GET /camera/archive/hls` trong cửa sổ 30 phút để lấy ticket và danh sách item."""
        response = await self.client.get("/camera/archive/hls", params={
            "start": self.start.isoformat(), "end": (self.start + timedelta(minutes=30)).isoformat()})
        self.assertEqual(response.status_code, 200)
        return response.json()

    # Kiểm tra manifest M3U8 chứa đủ các phân đoạn, thẻ discontinuity, endlist và thời hạn ticket.
    async def test_manifest_contains_all_segments_and_discontinuities(self):
        """Kiểm thử manifest M3U8 có đủ 3 thẻ `#EXTINF`, 2 thẻ discontinuity, `#EXT-X-ENDLIST` và `no-store`."""
        session = await self.session()
        response = await self.client.get(session["path"])
        self.assertEqual(response.status_code, 200)
        # 3 segment nên phải có 3 dòng #EXTINF và 2 thẻ #EXT-X-DISCONTINUITY ngăn giữa chúng
        self.assertEqual(response.text.count("#EXTINF:2.000000"), 3)
        self.assertEqual(response.text.count("#EXT-X-DISCONTINUITY"), 2)
        self.assertIn("#EXT-X-ENDLIST", response.text)
        self.assertIn("no-store", response.headers["cache-control"])
        self.assertEqual(len(session["items"]), 3)
        # Thời hạn ticket tối thiểu 1 giờ (> 3500 giây kể từ hiện tại)
        self.assertGreater(session["expires_at"], time.time() + 3500)

    # Kiểm tra mốc kết thúc trong JWT ticket khớp với thời điểm kết thúc của segment mới nhất.
    async def test_session_ends_at_latest_segment_to_allow_live_archive_growth(self):
        """Kiểm thử claim `end` trong JWT ticket khớp chính xác thời điểm kết thúc của segment cuối cùng."""
        session = await self.session()
        ticket = session["path"].split("ticket=", 1)[1]
        claims = hls.jwt.decode(ticket, hls.settings.SECRET_KEY, algorithms=[hls.settings.ALGORITHM])
        expected_end = self.rows[-1].started_at + timedelta(seconds=self.rows[-1].duration)
        self.assertEqual(datetime.fromisoformat(claims["end"]), expected_end)

    # Kiểm tra tải segment .ts luôn xác thực lại quyền và từ chối segment sai thiết bị, ngoài khung giờ hoặc sai loại.
    async def test_media_rechecks_permissions_and_rejects_foreign_or_outside_window(self):
        """Kiểm thử endpoint tải `.ts` phải kiểm tra lại quyền `access` và trả 404 nếu segment không hợp lệ."""
        session = await self.session()
        query = session["path"].split("?", 1)[1]
        with patch.object(hls, "transport_stream", return_value=b"x" * 188) as read:
            response = await self.client.get(f"/camera/archive/hls/{self.rows[0].id}.ts?{query}")
            self.assertEqual(response.status_code, 200)
            read.assert_called_once()
            # Đảm bảo đã gọi lại hls.access chứ không chỉ tin vào JWT ticket
            hls.access.assert_awaited()
            read.reset_mock()
            # Lần lượt làm sai device_id (camera khác), started_at (ngoài khung giờ) và kind (không phải segment)
            for field, value in (("device_id", uuid4()), ("started_at", self.start - timedelta(seconds=1)), ("kind", "incident")):
                original = getattr(self.rows[0], field)
                setattr(self.rows[0], field, value)
                response = await self.client.get(f"/camera/archive/hls/{self.rows[0].id}.ts?{query}")
                self.assertEqual(response.status_code, 404)
                setattr(self.rows[0], field, original)
            # Khi bị từ chối 404 thì tuyệt đối không đọc dữ liệu từ S3
            read.assert_not_called()

    # Kiểm tra từ chối 401 với ticket sai, ticket hết hạn hoặc tài khoản người dùng đã bị xóa/thu hồi.
    async def test_invalid_expired_ticket_and_revoked_user_cannot_read(self):
        """Kiểm thử trả về HTTP 401 với ticket giả mạo, ticket hết hạn hoặc user không còn tồn tại."""
        session = await self.session()
        ticket = session["path"].split("ticket=", 1)[1]
        claims = hls.jwt.decode(ticket, hls.settings.SECRET_KEY, algorithms=[hls.settings.ALGORITHM])
        # Tự ký lại ticket với exp lùi 10 giây về quá khứ để mô phỏng ticket hết hạn
        claims["exp"] = int(time.time()) - 10
        expired = hls.jwt.encode(claims, hls.settings.SECRET_KEY, algorithm=hls.settings.ALGORITHM)
        for token in ("invalid", expired):
            response = await self.client.get("/camera/archive/hls/manifest.m3u8", params={"ticket": token})
            self.assertEqual(response.status_code, 401)
        # Giả lập tài khoản đã bị xóa/vô hiệu hóa trong DB -> truy cập manifest bị chặn 401
        hls.crud_user.get.return_value = None
        self.assertEqual((await self.client.get(session["path"])).status_code, 401)

    # Kiểm tra trả về 409 nếu dữ liệu lưu trữ bị thay đổi giữa lúc tạo session và đọc manifest.
    async def test_changed_archive_is_not_silently_mapped_to_wrong_timestamps(self):
        """Kiểm thử trả 409 Conflict khi danh sách segment bị thay đổi làm lệch fingerprint của phiên."""
        session = await self.session()
        # Xóa bớt 1 segment sau khi đã cấp session -> fingerprint không còn khớp -> 409
        self.rows.pop()
        self.assertEqual((await self.client.get(session["path"])).status_code, 409)

    # Kiểm tra trả về 404 khi file segment không còn tồn tại trên S3.
    async def test_missing_s3_segment_returns_not_found(self):
        """Kiểm thử bắt `ClientError(NoSuchKey)` từ S3 và trả về 404 với thông báo rõ ràng."""
        session = await self.session()
        ticket = session["path"].split("?", 1)[1]
        missing = hls.ClientError(
            {"Error": {"Code": "NoSuchKey", "Message": "missing"},
             "ResponseMetadata": {"HTTPStatusCode": 404}},
            "GetObject",
        )
        with patch.object(hls, "transport_stream", side_effect=missing):
            response = await self.client.get(f"/camera/archive/hls/{self.rows[0].id}.ts?{ticket}")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["detail"], "Recording no longer exists in storage")

    # Kiểm tra giới hạn khoảng thời gian truy vấn tối đa và lọc đúng device_id trong câu SQL.
    async def test_time_window_and_device_query_are_bounded(self):
        """Kiểm thử chặn khoảng thời gian truy vấn quá 1 giờ (400) và câu SQL có lọc theo `device_id`."""
        # Yêu cầu khung thời gian 2 giờ -> phải bị từ chối 400 trước khi chạm DB
        response = await self.client.get("/camera/archive/hls", params={
            "start": self.start.isoformat(), "end": (self.start + timedelta(hours=2)).isoformat()})
        self.assertEqual(response.status_code, 400)
        self.db.execute.assert_not_called()
        # Khi khung thời gian hợp lệ, câu truy vấn biên dịch phải chứa UUID của thiết bị
        await self.session()
        query = self.db.execute.call_args.args[0].compile()
        self.assertIn(self.device.id, query.params.values())


# Bộ test xử lý luồng nhị phân MPEG-TS và đóng stream S3 sau khi đọc.
class MediaTests(unittest.TestCase):
    """Bộ kiểm thử đơn vị hàm `transport_stream` chuẩn hóa MPEG-TS và quản lý vòng đời stream S3."""

    # Kiểm tra chuẩn hóa offset timestamp bằng ffmpeg và đảm bảo luồng body được đóng lại.
    def test_ts_timestamps_are_normalized_and_body_is_closed(self):
        """Kiểm thử truyền đúng `-output_ts_offset` cho ffmpeg và luôn gọi `close()` trên S3 `Body`."""
        body = io.BytesIO(b"x" * 188)
        client = MagicMock()
        client.get_object.return_value = {"Body": body, "ContentLength": 188}
        with patch.object(hls.video_storage, "client", return_value=client), patch.object(hls.subprocess, "run", return_value=SimpleNamespace(stdout=b"normalized")) as remux:
            self.assertEqual(hls.transport_stream("camera/clip.ts", 188, 4), b"normalized")
            command = remux.call_args.args[0]
            # Xác minh tham số offset giây (4) được truyền đúng cho lệnh ffmpeg
            self.assertEqual(command[command.index("-output_ts_offset") + 1], "4")
        self.assertTrue(body.closed)

    # Kiểm tra báo lỗi ValueError khi kích thước file S3 không khớp và vẫn đóng stream body.
    def test_bad_size_is_rejected_and_body_is_closed(self):
        """Kiểm thử ném `ValueError` khi `ContentLength` S3 khác kích thước mong đợi và vẫn đóng `Body`."""
        body = io.BytesIO(b"x")
        client = MagicMock()
        client.get_object.return_value = {"Body": body, "ContentLength": 1}
        with patch.object(hls.video_storage, "client", return_value=client):
            with self.assertRaises(ValueError):
                hls.transport_stream("camera/clip.ts", 188)
        # Đảm bảo không rò rỉ socket/stream ngay cả khi hàm ném ngoại lệ
        self.assertTrue(body.closed)
