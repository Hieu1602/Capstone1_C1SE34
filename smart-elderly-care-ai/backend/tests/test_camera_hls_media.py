"""
TỔNG QUAN FILE: test_camera_hls_media.py

- Vai trò:
  Kiểm thử tích hợp (integration test) quá trình ghép nối, chuyển đổi và phát lại luồng HLS
  qua HTTP cục bộ khi dữ liệu lưu trữ pha trộn giữa các phân đoạn MP4 cũ (legacy) và TS mới.
  Đảm bảo ffmpeg có thể giải mã liên tục 8 giây video và tua (seek) tới các mốc thời gian mà không bị lỗi timestamp.

- Đối tượng được kiểm thử / Mock sử dụng:
  + Module mục tiêu: `app.api.rest.endpoints.camera.camera_hls` (`transport_stream`, `manifest`, `fingerprint`).
  + Công cụ thật & Mock: dùng `imageio_ffmpeg` + `subprocess.run` để tạo video mẫu 4 màu (red, green, blue, yellow)
    và remux bằng ffmpeg thật; mock S3 `video_storage.client` bằng `io.BytesIO`; dùng `ThreadingHTTPServer`
    cục bộ kèm độ trễ 50ms để mô phỏng tải HLS qua HTTP.

- Các nhóm test case chính:
  1. `MediaIntegrationTests.test_mixed_archive_plays_eight_seconds_and_seeks_without_bad_timestamps`:
     Tạo 4 đoạn video dài 2 giây (tổng 8 giây, 120 khung hình ở 15fps), xen kẽ chuẩn hóa 1 lần (MP4->TS)
     và 2 lần (MP4->TS->TS), sinh tệp `manifest.m3u8` thật từ API, phục vụ qua HTTP và kiểm tra giải mã + seek.
"""
import asyncio
import functools
import io
import subprocess
import tempfile
import threading
import time
import unittest
from datetime import datetime, timezone, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

from app.api.rest.endpoints.camera import camera_hls as hls


# Lớp kiểm thử tích hợp phát và tua luồng HLS kết hợp nhiều đoạn video
class MediaIntegrationTests(unittest.TestCase):
    """Bộ kiểm thử tích hợp phát và tua luồng HLS kết hợp các đoạn MP4 cũ và MPEG-TS."""

    # Kiểm thử phát 8 giây và tua luồng HLS ghép MP4 với TS không lỗi
    def test_mixed_archive_plays_eight_seconds_and_seeks_without_bad_timestamps(self):
        """
        Kiểm thử tạo playlist HLS thật từ hỗn hợp segment MP4/TS, phát đủ 8s và seek chính xác khung hình.

        Luồng kiểm thử:
        1. Nếu môi trường thiếu `imageio_ffmpeg`, tự động skip test.
        2. Tạo 4 clip MP4 2 giây với 4 màu (red, green, blue, yellow) bằng ffmpeg ở 15fps (30 frame/clip).
        3. Chuyển đổi sang MPEG-TS bằng `hls.transport_stream` với `output_ts_offset = index * 2`;
           các clip lẻ được remux thêm một lượt như định dạng TS mới.
        4. Gọi `hls.manifest(...)` tạo tệp `manifest.m3u8` thật trong thư mục tạm.
        5. Khởi chạy `ThreadingHTTPServer` phục vụ playlist/segment qua HTTP và dùng ffmpeg đọc toàn bộ
           (120 frame) cũng như tua tới giây thứ 5 (màu xanh dương) và giây thứ 1 (màu đỏ).
        """
        # Kiểm tra nhập thư viện imageio_ffmpeg và bỏ qua bài test tích hợp HLS nếu môi trường chưa cài đặt ffmpeg.
        try:
            import imageio_ffmpeg
        except ImportError:
            self.skipTest("imageio_ffmpeg is not installed")
        executable = imageio_ffmpeg.get_ffmpeg_exe()
        run = subprocess.run
        rows = []
        start = datetime(2026, 10, 28, tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory(prefix="hls-check-") as directory:
            root = Path(directory)
            # Tạo 4 phân đoạn video 2s tương ứng mốc 0s (red), 2s (green), 4s (blue), 6s (yellow)
            for index, color in enumerate(("red", "green", "blue", "yellow")):
                source = root / f"source-{index}.mp4"
                run([executable, "-v", "error", "-f", "lavfi", "-i", f"color=c={color}:s=64x64:r=15",
                     "-t", "2", "-c:v", "libx264", "-bf", "0", "-g", "30", "-pix_fmt", "yuv420p", str(source)], check=True, timeout=20)
                payload = source.read_bytes()
                client = MagicMock()
                client.get_object.return_value = {"Body": io.BytesIO(payload), "ContentLength": len(payload)}
                # Dùng mock S3 trả về bytes MP4 và ủy quyền subprocess.run tới ffmpeg thật của imageio_ffmpeg
                with patch.object(hls.video_storage, "client", return_value=client), patch.object(
                    hls.subprocess, "run", side_effect=lambda command, **kwargs: run([executable, *command[1:]], **kwargs)
                ):
                    converted = hls.transport_stream("camera/old.mp4", len(payload), index * 2)
                # Với các segment chỉ số lẻ, chuyển tiếp thêm một lượt qua TS để mô phỏng dữ liệu mới
                if index % 2:
                    client.get_object.return_value = {"Body": io.BytesIO(converted), "ContentLength": len(converted)}
                    with patch.object(hls.video_storage, "client", return_value=client), patch.object(
                        hls.subprocess, "run", side_effect=lambda command, **kwargs: run([executable, *command[1:]], **kwargs)
                    ):
                        converted = hls.transport_stream("camera/new.ts", len(converted), index * 2)
                row = SimpleNamespace(id=uuid4(), duration=2, started_at=start + timedelta(seconds=index * 2))
                rows.append(row)
                (root / f"{row.id}.ts").write_bytes(converted)
            # Gọi hàm manifest() thật của API HLS với DB giả chứa 4 row vừa tạo
            db = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: rows)))
            response = asyncio.run(hls.manifest("test", ({"fingerprint": hls.fingerprint(rows)}, uuid4(), start, start + timedelta(minutes=30)), db))  # type: ignore
            (root / "manifest.m3u8").write_bytes(response.body)

            # Lớp HTTP handler cục bộ phục vụ tệp manifest.m3u8 và các phân đoạn TS có độ trễ nhỏ để test phát HLS.
            class Handler(SimpleHTTPRequestHandler):
                """HTTP handler cục bộ tắt log console và thêm độ trễ nhẹ mô phỏng mạng."""

                # Ghi đè phương thức log_message để tắt nhật ký HTTP mặc định giúp đầu ra kiểm thử tích hợp HLS gọn gàng.
                def log_message(self, format, *args):
                    """Bỏ qua toàn bộ log HTTP truy cập để output pytest sạch sẽ."""
                    pass

                # Thêm độ trễ 50ms trước khi phục vụ tệp HLS nhằm mô phỏng tải mạng khi kiểm tra ffmpeg phát và tua.
                def do_GET(self):
                    """Chờ 50ms mô phỏng độ trễ mạng trước khi phục vụ tệp HLS qua GET."""
                    time.sleep(0.05)
                    super().do_GET()

            server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=directory))
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            # Chạy ffmpeg đọc và tua luồng HLS qua HTTP cục bộ rồi luôn tắt ThreadingHTTPServer an toàn trong khối finally.
            try:
                url = f"http://127.0.0.1:{server.server_port}/manifest.m3u8"
                # Phát toàn bộ playlist ra rawvideo RGB24: 8 giây * 15 fps = 120 khung hình (64x64x3 bytes/khung)
                result = run([executable, "-v", "error", "-i", url, "-an", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], capture_output=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stderr.decode())
                self.assertEqual(len(result.stdout) // (64 * 64 * 3), 120)
                # Kiểm tra tua tới giây 5 (nằm trong segment 4-6s màu blue: RGB ~ (0,0,255)) và giây 1 (segment 0-2s màu red: RGB ~ (255,0,0))
                for position, expected in ((5, (0, 0, 255)), (1, (255, 0, 0))):
                    result = run([executable, "-v", "error", "-ss", str(position), "-i", url, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], capture_output=True, timeout=30)
                    self.assertEqual(result.returncode, 0, result.stderr.decode())
                    self.assertEqual(len(result.stdout), 64 * 64 * 3)
                    # Cho phép sai số nhỏ (<10) do nén H.264/chuyển đổi màu YUV420p -> RGB24
                    for actual, wanted in zip(result.stdout[:3], expected):
                        self.assertLess(abs(actual - wanted), 10)
            finally:
                server.shutdown()
                server.server_close()
                worker.join(timeout=5)
