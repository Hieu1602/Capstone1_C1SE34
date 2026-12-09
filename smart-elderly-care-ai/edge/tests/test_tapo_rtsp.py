"""
TỔNG QUAN FILE:
Bài kiểm thử tích hợp opt-in kết nối máy chủ RTSP thực (kích hoạt qua biến môi trường `TAPO_TEST_RTSP_URL`).
Xác nhận `CameraDriver` đọc được khung hình và `Recorder` ghi ra tệp MP4 hợp lệ.

Integration opt-in: TAPO_TEST_RTSP_URL trỏ tới RTSP test server, không camera thật.
"""
import asyncio
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import cv2

from src.drivers.camera import CameraDriver
from src.services.tapo_camera import Recorder


# Lớp kiểm thử tích hợp đọc và ghi luồng video từ máy chủ RTSP thực.
@unittest.skipUnless(os.getenv("TAPO_TEST_RTSP_URL"), "Cần RTSP test server")
class RTSPIntegration(unittest.IsolatedAsyncioTestCase):
    # Kiểm tra kết nối CameraDriver và nhận dữ liệu từ URL máy chủ RTSP thực.
    async def test_read_and_record(self):
        url = os.environ["TAPO_TEST_RTSP_URL"]
        with patch.dict(os.environ, {"TAPO_HOST": ""}):
            camera = CameraDriver({"source": url})
        camera.start()
        # Chờ camera RTSP kết nối tối đa 10 giây, kiểm tra khung hình, ghi thử MP4 và luôn dừng camera ở finally.
        try:
            for _ in range(100):
                if camera.is_connected():
                    break
                await asyncio.sleep(0.1)
            self.assertTrue(camera.is_connected())
            frame = camera.get_latest_frame()
            assert frame is not None
            self.assertEqual(frame.shape, (240, 320, 3))
            with tempfile.TemporaryDirectory() as directory:
                recorder = Recorder(url, Path(directory))
                name = recorder.start(2)
                assert recorder.task is not None
                await asyncio.wait_for(recorder.task, 25)
                self.assertIsNone(recorder.error)
                capture = cv2.VideoCapture(str(Path(directory) / name))
                # Mở tệp MP4 vừa ghi bằng OpenCV để xác nhận kích thước khung hình, số khung và luôn giải phóng capture ở finally.
                try:
                    ok, frame = capture.read()
                    self.assertTrue(ok)
                    self.assertEqual(frame.shape, (240, 320, 3))
                    self.assertGreater(capture.get(cv2.CAP_PROP_FRAME_COUNT), 10)
                finally:
                    capture.release()
        finally:
            await asyncio.to_thread(camera.stop)
