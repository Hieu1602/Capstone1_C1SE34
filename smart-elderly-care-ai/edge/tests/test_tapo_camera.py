"""
TỔNG QUAN FILE:
Bộ unit test cho dịch vụ camera Tapo (`tapo_camera`) không cần phần cứng camera thật.
Kiểm thử mã hóa thông tin RTSP, khung hình quá hạn (stale frame), throttling AI, dọn tệp ghi cũ, xác thực HTTP, snapshot, MJPEG, PTZ và truy vấn lịch sử SD.

Kiểm thử không cần camera thật: auth, API, stale frames và ghi lỗi.
"""
import asyncio
import aiohttp
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import BasicAuth
from aiohttp.test_utils import TestClient, TestServer
import numpy as np

from src.drivers.camera import CameraDriver
from src.drivers.tapo import rtsp_url
from src.services.tapo_camera import Recorder, create_app


# Lớp kiểm thử cấu hình RTSP, khung hình cũ, giới hạn FPS và dọn dẹp bản ghi camera
class ConfigurationTests(unittest.TestCase):
    # Kiểm tra mã hóa thông tin đăng nhập thành phần URL RTSP.
    def test_credential_encoding(self):
        with patch.dict(os.environ, {"TAPO_HOST": "192.168.1.4", "TAPO_USERNAME": "a@b",
                                     "TAPO_PASSWORD": "p:/?#%", "TAPO_STREAM": "stream2"}):
            self.assertEqual(rtsp_url(), "rtsp://a%40b:p%3A%2F%3F%23%25@192.168.1.4:554/stream2")

    # Kiểm tra camera không trả về khung hình quá hạn và báo mất kết nối.
    def test_stale_frame_is_not_returned(self):
        with patch.dict(os.environ, {}, clear=True):
            camera = CameraDriver({})
        camera._frame = np.zeros((8, 8, 3), dtype=np.uint8)
        camera._updated = time.monotonic() - 6
        self.assertIsNone(camera.get_latest_frame())
        self.assertFalse(camera.is_connected())
        camera._updated = time.monotonic()
        frame = camera.get_latest_frame()
        assert frame is not None
        frame[:] = 255
        self.assertFalse(camera._frame.any())

    # Kiểm tra tính toán khoảng thời gian suy luận theo FPS của bộ phát hiện ngã.
    def test_fall_detector_throttling(self):
        from src.services.tapo_camera import CameraFallDetector
        with patch.dict(os.environ, {"AI_INFERENCE_FPS": "4"}):
            detector = CameraFallDetector(None, None)
            self.assertEqual(detector.inference_fps, 4.0)
            self.assertAlmostEqual(detector.inference_interval, 0.25)

    # Kiểm tra xóa các tệp video ghi hình cũ vượt quá thời gian lưu trữ.
    def test_cleanup_old_recordings_by_age(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            dir_path = Path(tmp_dir)
            rec = Recorder("rtsp://mock", dir_path)
            
            old_file = dir_path / "old.mp4"
            old_file.write_bytes(b"data1")
            past_time = time.time() - (50 * 3600)
            os.utime(old_file, (past_time, past_time))
            
            new_file = dir_path / "new.mp4"
            new_file.write_bytes(b"data2")
            
            deleted = rec.cleanup_old_recordings(retention_hours=48)
            self.assertEqual(deleted, 1)
            self.assertFalse(old_file.exists())
            self.assertTrue(new_file.exists())

    # Clip/ảnh/ghi âm của cảnh báo giữ 30 ngày và bị xóa sau cùng khi đầy dung lượng.
    def test_cleanup_keeps_alert_evidence_longer(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            rec = Recorder("rtsp://mock", Path(tmp_dir))

            def make(name, days):
                path = Path(tmp_dir) / name
                path.write_bytes(b"x" * 60)
                stamp = time.time() - days * 86400
                os.utime(path, (stamp, stamp))
                return path

            evidence = make("bf9eae43-9331-4a59-9098-449edfbd8285.mp4", 5)
            kept = [evidence, make("63471b25ed834cfe8f635d04a73e796e.jpg", 5), make("audio_322c966952a3.wav", 5)]
            expired = [make("SD_c_1797391320_51s.mp4", 5), make("7c0f7deeb817496f9b013d4f791aa2ea.mp4", 31), make("audio_1.wav", 31)]
            self.assertEqual(rec.cleanup_old_recordings(retention_hours=48), 3)
            self.assertTrue(all(p.exists() for p in kept))
            self.assertFalse(any(p.exists() for p in expired))

            newer_normal = make("SD_new.mp4", 0)
            rec.cleanup_old_recordings(retention_hours=48, max_bytes=80)
            self.assertTrue(evidence.exists())
            self.assertFalse(newer_normal.exists())

    # Kiểm tra xóa tệp ghi hình cũ nhất khi tổng dung lượng vượt giới hạn.
    def test_cleanup_old_recordings_by_size(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            dir_path = Path(tmp_dir)
            rec = Recorder("rtsp://mock", dir_path)
            
            f1 = dir_path / "f1.mp4"
            f1.write_bytes(b"x" * 60)
            t1 = time.time() - 200
            os.utime(f1, (t1, t1))
            
            f2 = dir_path / "f2.mp4"
            f2.write_bytes(b"y" * 60)
            t2 = time.time() - 100
            os.utime(f2, (t2, t2))
            
            deleted = rec.cleanup_old_recordings(retention_hours=1000, max_bytes=80)
            self.assertEqual(deleted, 1)
            self.assertFalse(f1.exists())
            self.assertTrue(f2.exists())


# Lớp kiểm thử bất đồng bộ các API HTTP điều khiển và stream camera Tapo.
class APITests(unittest.IsolatedAsyncioTestCase):
    # Kiểm tra ánh xạ chế độ ngày đêm và từ chối giá trị không hợp lệ.
    async def test_day_night_mapping_and_validation(self):
        for requested, tapo_value in (("day", "off"), ("night", "on"), ("auto", "auto")):
            self.control.call.reset_mock()
            self.control.call.side_effect = lambda method, *args, result=tapo_value: result if method == "getDayNightMode" else {"error_code": 0}
            response = await self.client.post('/video-mode', json={'mode': requested}, auth=self.auth)
            self.assertEqual(response.status, 200)
            self.assertEqual(await response.json(), {'mode': requested})
            self.assertEqual(self.control.call.call_args_list[0].args, ('setDayNightMode', tapo_value))
        self.control.call.reset_mock()
        self.assertEqual((await self.client.post('/video-mode', json={'mode': 'invalid'}, auth=self.auth)).status, 400)
        self.control.call.assert_not_called()

    # Nhấn giữ để nói: giải mã bản thu thành 16kHz rồi nhận dạng; file hỏng/mô hình chưa có phải báo lỗi rõ.
    async def test_speaker_transcribe_decodes_recording(self):
        import io, wave
        from src.services.tapo import app as tapo_app
        buf = io.BytesIO()
        with wave.open(buf, 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000)
            w.writeframes(b'\x00\x10' * 8000)
        audio = {'Content-Type': 'audio/mp4'}
        spotter = Mock(ready=True)
        spotter.transcribe_waveform.return_value = (None, 'mẹ ơi')
        detector = Mock(close=AsyncMock())
        detector.classifier._keyword_spotter = spotter
        with patch.object(tapo_app, 'CameraAudioDetector', return_value=detector), \
                patch.dict(os.environ, {'CAMERA_HTTP_USERNAME': 'viewer', 'CAMERA_HTTP_PASSWORD': 'secret'}):
            app = create_app(self.camera, self.control, self.recorder)
        client = TestClient(TestServer(app))
        await client.start_server()
        try:
            response = await client.post('/speaker/transcribe', data=buf.getvalue(), headers=audio, auth=self.auth)
            self.assertEqual((response.status, await response.json()), (200, {'text': 'Mẹ ơi'}))
            self.assertAlmostEqual(len(spotter.transcribe_waveform.call_args.args[0]), 16000, delta=50)
            self.assertEqual((await client.post('/speaker/transcribe', data=b'junk', headers=audio, auth=self.auth)).status, 422)
            self.assertEqual((await client.post('/speaker/transcribe', data=buf.getvalue(), auth=self.auth)).status, 415)
            spotter.ready = False
            self.assertEqual((await client.post('/speaker/transcribe', data=buf.getvalue(), headers=audio, auth=self.auth)).status, 503)
        finally:
            await client.close()

    async def test_same_reminder_from_two_servers_plays_once(self):
        """Hai máy chủ gửi cùng câu nhắc: chỉ phát một lần; người thân chủ động nói (force) luôn được phát; phát hỏng thì gửi lại được."""
        import base64
        calls = []
        fail = [True]

        class Resp:
            status = 200
            async def __aenter__(self): return self
            async def __aexit__(self, *a): return False
            def __await__(self):
                async def me(): return self
                return me().__await__()
            async def json(self, **k): return {}
            async def text(self): return ''

        class Session(Resp):
            def get(self, *a, **k): return Resp()
            def put(self, *a, **k): return Resp()
            def delete(self, *a, **k): return Resp()
            def post(self, *a, **k):
                if fail[0]: raise OSError('loa hong')
                calls.append(k['params'])
                return Resp()

        body = {'audio_b64': base64.b64encode(b'mp3').decode(), 'dst': 'x'}
        real_session = aiohttp.ClientSession
        async def send(**extra):
            return await self.client.post('/speaker/play', json={**body, **extra}, auth=self.auth)
        with patch.object(aiohttp, 'ClientSession', lambda *a, **k: Session()), \
                patch('src.drivers.tapo.discover_tapo_host', return_value=None):
            self.assertGreaterEqual((await send()).status, 500)
            fail[0] = False
            self.assertEqual((await send()).status, 200)
            again = base64.b64encode(b'MP3').decode()  # cùng câu, TTS trả nội dung khác nhưng cùng độ dài
            self.assertTrue((await (await send(audio_b64=again)).json()).get('duplicate'))
            self.assertEqual(len(calls), 1)
            await send(force=True)
            self.assertEqual(len(calls), 2)
        self.assertIs(aiohttp.ClientSession, real_session)

    async def test_two_readers_of_one_camera_collapse_to_one(self):
        """Camera mặc định đổi IP trùng với driver trong pool: chỉ giữ 1 luồng đọc (Tapo chỉ cho 2 phiên RTSP)."""
        from src.services.tapo import app as tapo_app
        detector = Mock(close=AsyncMock(), get_active_driver_fn=None)
        self.camera.source = "rtsp://u:p@10.0.0.6:554/stream1"
        saved = "rtsp://u:p@10.0.0.9:554/stream1"  # IP cũ còn lưu trong hệ thống
        pooled = Mock(source=saved)
        pooled.is_connected.return_value = True
        pooled.get_latest_frame.return_value = np.zeros((32, 32, 3), dtype=np.uint8)
        with patch.object(tapo_app, 'CameraDriver', return_value=pooled) as made, \
                patch.dict(os.environ, {'CAMERA_HTTP_USERNAME': 'viewer', 'CAMERA_HTTP_PASSWORD': 'secret'}):
            app = create_app(self.camera, self.control, self.recorder, detector)
            client = TestClient(TestServer(app))
            await client.start_server()
            try:
                await client.get('/snapshot.jpg', params={'src': saved}, auth=self.auth)
                self.assertIs(detector.get_active_driver_fn(), pooled)
                pooled.source = self.camera.source  # driver tự dò ra IP mới, trùng camera mặc định
                self.assertIs(detector.get_active_driver_fn(), self.camera)
                await asyncio.sleep(0.1)
                pooled.stop.assert_called_once()
                await client.get('/snapshot.jpg', params={'src': saved}, auth=self.auth)
                self.assertEqual(made.call_count, 1)
            finally:
                await client.close()

    # Kiểm tra thay đổi kích thước luồng MJPEG theo chất lượng mà không phóng to.
    async def test_quality_resizes_real_jpeg_without_upscaling(self):
        self.camera.get_latest_frame.return_value = np.zeros((1080, 1920, 3), dtype=np.uint8)
        for preset, expected_height in (("1080p", 1080), ("720p", 720), ("auto", 720)):
            response = await self.client.get('/live.mjpg', params={'quality': preset}, auth=self.auth)
            headers = await response.content.readuntil(b'\r\n\r\n')
            length = int(headers.split(b'Content-Length: ')[1].split(b'\r\n')[0])
            frame = await response.content.readexactly(length)
            response.close()
            import cv2
            decoded = cv2.imdecode(np.frombuffer(frame, dtype=np.uint8), cv2.IMREAD_COLOR)
            self.assertEqual(decoded.shape[:2], (expected_height, round(expected_height * 16 / 9)))
        self.camera.get_latest_frame.return_value = np.zeros((32, 32, 3), dtype=np.uint8)
        response = await self.client.get('/live.mjpg', params={'quality': '1080p'}, auth=self.auth)
        headers = await response.content.readuntil(b'\r\n\r\n')
        length = int(headers.split(b'Content-Length: ')[1].split(b'\r\n')[0])
        decoded = cv2.imdecode(np.frombuffer(await response.content.readexactly(length), dtype=np.uint8), cv2.IMREAD_COLOR)
        response.close()
        self.assertEqual(decoded.shape[:2], (32, 32))
        self.assertEqual((await self.client.get('/live.mjpg', params={'quality': 'invalid'}, auth=self.auth)).status, 400)

    # Khởi tạo client kiểm thử và các mock cho camera, điều khiển, bộ ghi hình.
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.camera = Mock()
        self.camera.is_connected.return_value = True
        self.camera.get_latest_frame.return_value = np.zeros((32, 32, 3), dtype=np.uint8)
        self.control = Mock()
        self.control.call.return_value = {"ok": True}
        self.recorder = Recorder("rtsp://127.0.0.1:1/stream1", Path(self.temp.name))
        with patch.dict(os.environ, {"CAMERA_HTTP_USERNAME": "viewer", "CAMERA_HTTP_PASSWORD": "secret"}):
            app = create_app(self.camera, self.control, self.recorder)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.auth = BasicAuth("viewer", "secret")

    # Đóng client HTTP và dọn dẹp thư mục tạm sau khi kiểm thử kết thúc.
    async def asyncTearDown(self):
        await self.client.close()
        self.temp.cleanup()

    # Kiểm tra yêu cầu xác thực trên các endpoint bảo vệ trừ đường dẫn healthz.
    async def test_authentication(self):
        self.assertEqual((await self.client.get("/healthz")).status, 200)
        for path in ("/", "/snapshot.jpg", "/live.mjpg", "/recordings", "/info"):
            self.assertEqual((await self.client.get(path)).status, 401)
        self.assertEqual((await self.client.get("/status", auth=self.auth)).status, 200)

    # Kiểm tra trả về ảnh JPEG snapshot và mã lỗi 503 khi thiếu khung hình.
    async def test_snapshot_and_unavailable(self):
        response = await self.client.get("/snapshot.jpg", auth=self.auth)
        self.assertEqual(response.status, 200)
        self.assertTrue((await response.read()).startswith(b"\xff\xd8"))
        self.camera.get_latest_frame.return_value = None
        self.assertEqual((await self.client.get("/snapshot.jpg", auth=self.auth)).status, 503)

    # Kiểm tra endpoint snapshot chờ khung hình mới sau khi camera kết nối lại.
    async def test_snapshot_waits_for_frame_after_reconnect(self):
        self.camera.get_latest_frame.return_value = None
        self.camera.get_frame_id.return_value = 4
        self.camera.wait_for_frame.side_effect = [
            (None, 4),
            (np.zeros((32, 32, 3), dtype=np.uint8), 5),
        ]
        response = await self.client.get("/snapshot.jpg", auth=self.auth)
        self.assertEqual(response.status, 200)
        self.assertTrue((await response.read()).startswith(b"\xff\xd8"))

    # Kiểm tra luồng video MJPEG trả về khung multipart hợp lệ qua HTTP.
    async def test_mjpeg(self):
        response = await self.client.get("/live.mjpg", auth=self.auth)
        self.assertEqual(response.status, 200)
        self.assertIn(b"--frame", await response.content.read(128))
        response.close()

    # Kiểm tra kiểm duyệt tham số điều khiển PTZ, chuyển động và chế độ riêng tư.
    async def test_control_validation(self):
        response = await self.client.post("/ptz", json={"x": 10, "y": -10}, auth=self.auth)
        self.assertEqual(response.status, 200)
        self.control.call.assert_called_with("moveMotor", 10, -10)
        for data in ({"x": 31}, {"x": True}, {"x": "10"}):
            self.assertEqual((await self.client.post("/ptz", json=data, auth=self.auth)).status, 400)
        self.assertEqual((await self.client.post("/motion", json={"enabled": "false"}, auth=self.auth)).status, 400)
        self.assertEqual((await self.client.post("/privacy", json={"enabled": True}, auth=self.auth)).status, 200)
        self.control.call.assert_called_with("setPrivacyMode", True)
        self.control.call.side_effect = RuntimeError("secret-password")
        response = await self.client.get("/info", auth=self.auth)
        self.assertEqual(response.status, 502)
        self.assertNotIn("secret-password", await response.text())

    # Kiểm tra kiểm duyệt thời lượng ghi hình và xử lý lỗi khi khởi chạy FFmpeg.
    async def test_recording_failure_and_validation(self):
        self.assertEqual((await self.client.post("/recordings", json={"seconds": 0}, auth=self.auth)).status, 400)
        release = asyncio.Event()
        # Hàm giả lập bất đồng bộ chờ tín hiệu release rồi ném OSError mô phỏng thiếu FFmpeg khi gọi endpoint tạo bản ghi.
        async def fail_start(*args, **kwargs):
            await release.wait()
            raise OSError("FFmpeg unavailable")
        with patch("src.services.tapo_camera.asyncio.create_subprocess_exec", side_effect=fail_start):
            response = await self.client.post("/recordings", json={"seconds": 1}, auth=self.auth)
            self.assertEqual(response.status, 202)
            self.assertEqual((await self.client.post("/recordings", json={"seconds": 1}, auth=self.auth)).status, 409)
            release.set()
            assert self.recorder.task is not None
            await asyncio.wait_for(self.recorder.task, 10)
        self.assertIsNotNone(self.recorder.error)
        self.assertEqual(list(Path(self.temp.name).iterdir()), [])
        self.assertEqual((await self.client.get("/recordings/not-a-recording.mp4", auth=self.auth)).status, 404)
        # Video quay trước mốc `since` (thời chủ cũ) không được liệt kê và không tải được.
        for name in ("SD_c_1000_60s.mp4", "SD_c_5000_60s.mp4"):
            (self.recorder.directory / name).write_bytes(b"mp4")
        files = (await (await self.client.get("/recordings?since=3000", auth=self.auth)).json())["files"]
        self.assertIn("SD_c_5000_60s.mp4", files)
        self.assertNotIn("SD_c_1000_60s.mp4", files)
        self.assertEqual((await self.client.get("/recordings/SD_c_1000_60s.mp4?since=3000", auth=self.auth)).status, 404)
        self.assertEqual((await self.client.get("/recordings/SD_c_5000_60s.mp4?since=3000", auth=self.auth)).status, 200)
        snap = Path(self.temp.name) / "fall_snap.jpg"
        snap.write_bytes(b"\xff\xd8\xff\xe0")
        resp = await self.client.get("/recordings/fall_snap.jpg", auth=self.auth)
        self.assertEqual(resp.status, 200)

    # Kiểm tra truy vấn phiên lưu trữ khớp đúng tệp ghi hình SD cục bộ.
    async def test_sd_coverage_filters_dates_and_archive_session_uses_local_hit(self):
        # Local SD_ file uses time.localtime in filename and half-open [st, st+dur)
        st = 1_700_000_000
        dt_str = time.strftime("%Y-%m-%d_%H-%M-%S", time.localtime(st))
        local_mp4 = Path(self.temp.name) / f"SD_{dt_str}_60s.mp4"
        local_mp4.write_bytes(b"\x00" * 2048)
        from datetime import datetime, timezone
        target_iso = datetime.fromtimestamp(st + 10, tz=timezone.utc).isoformat()
        res = await self.client.get("/archive/session", params={"start": target_iso}, auth=self.auth)
        self.assertEqual(res.status, 200)
        body = await res.json()
        self.assertEqual(body["file"], local_mp4.name)
        self.assertEqual(body["duration"], 60)

        # Coverage filters out unrelated dates and merges adjacent segments
        fake_cl = Mock()
        fake_cl.getRecordingsList.return_value = [
            {"0": {"date": "20231101"}},
            {"1": {"date": "20231114"}},
        ]
        fake_cl.getRecordings.return_value = [
            {"0": {"startTime": str(st), "endTime": str(st + 30)}},
            {"1": {"startTime": str(st + 32), "endTime": str(st + 60)}},
        ]
        fake_pytapo = Mock(Tapo=Mock(return_value=fake_cl))
        with patch.dict("sys.modules", {"pytapo": fake_pytapo}):
            cov = await self.client.get(
                "/coverage",
                params={
                    "start": datetime.fromtimestamp(st - 60, tz=timezone.utc).isoformat(),
                    "end": datetime.fromtimestamp(st + 120, tz=timezone.utc).isoformat(),
                },
                auth=self.auth,
            )
            self.assertEqual(cov.status, 200)
            items = (await cov.json())["items"]
            self.assertEqual(len(items), 1)
            self.assertEqual(
                int(datetime.fromisoformat(items[0]["end"]).timestamp()) - int(datetime.fromisoformat(items[0]["start"]).timestamp()),
                60,
            )
            fake_cl.getRecordings.assert_called_once_with("20231114")


if __name__ == "__main__":
    unittest.main()
