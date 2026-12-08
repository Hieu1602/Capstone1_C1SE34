"""
TỔNG QUAN FILE:
Bộ unit test cho hệ thống lưu trữ video ngoại tuyến (`VideoArchive`) và điều phối cảnh báo (`AlertDispatcher`).
Kiểm thử hàng đợi không chặn, xoay vòng đoạn 2s, backoff manifest khi mất mạng, giữ nguyên bằng chứng khi đầy đĩa/lỗi S3 và nén H.264 bằng FFmpeg.

Archive tests run without AWS credentials, camera hardware or external network.
"""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import numpy as np

from src.services.video_archive import VideoArchive
from src.services.alert_dispatcher import AlertDispatcher


# Lớp kiểm thử cơ chế đệm, mã hóa và tải lên lưu trữ video.
class ArchiveTests(unittest.TestCase):
    # Thiết lập biến môi trường, thư mục tạm và đối tượng VideoArchive cho kiểm thử.
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        env = {"CAMERA_DEVICE_ID": str(uuid4()), "VIDEO_METADATA_URL": "https://backend.example/api/v1/camera/archive",
               "VIDEO_INGEST_TOKEN": "x" * 32, "VIDEO_SPOOL_DIR": self.temp.name}
        self.env = patch.dict(os.environ, env)
        self.env.start()
        self.addCleanup(self.env.stop)
        self.archive = VideoArchive(fps=2)

    # Kiểm tra hàng đợi giới hạn dung lượng và đếm khung hình bị loại bỏ.
    def test_frame_queue_never_waits_for_upload(self):
        frame = np.zeros((8, 8, 3), dtype=np.uint8)
        with patch("src.services.video_archive.time.monotonic", side_effect=range(1, 30)):
            for _ in range(20):
                self.archive.submit(frame)
        self.assertEqual(self.archive.frames.qsize(), 8)
        self.assertEqual(self.archive.dropped_frames, 12)

    # Kiểm tra lấy mẫu lại khung hình giữ đúng độ dài đoạn video hai giây.
    def test_resampling_preserves_two_seconds(self):
        a, b = object(), object()
        with patch.object(self.archive, "_save") as save:
            self.archive._save_segment([(0, a), (1.5, b)], 100, 2)
        self.assertEqual(save.call_args.args, ([a, a, a, b], 100, 2, "segment", None))

    # Kiểm tra cắt đoạn video theo thời gian và lưu phần còn lại khi dừng.
    def test_recording_rotates_on_timestamp_and_flushes_partial_on_stop(self):
        frame = np.zeros((8, 8, 3), dtype=np.uint8)
        for offset in (0, 0.5, 1, 1.5, 2, 2.5):
            self.archive.frames.put((10 + offset, 100 + offset, frame))
        self.archive.stopping.set()
        with patch.object(self.archive, "_save") as save:
            self.archive._record()
        self.assertEqual([call.args[2] for call in save.call_args_list], [2, 1])
        self.assertEqual([call.args[1] for call in save.call_args_list], [100, 102])

    # Kiểm tra worker lưu số lần thử lại vào manifest khi tải lên thất bại.
    def test_worker_persists_backoff_after_failed_upload(self):
        self.archive._save([np.zeros((8, 8, 3), dtype=np.uint8)], time.time(), 0, "snapshot", str(uuid4()))
        path = next(Path(self.temp.name).glob("*.json"))
        # Hàm giả lập _deliver dừng vòng lặp sau một lượt và ném OSError offline để kiểm tra tăng biến attempt và backoff.
        def fail(manifest):
            self.archive.upload_stop.set()
            raise OSError("offline")
        with patch.object(self.archive, "_deliver", side_effect=fail):
            self.archive._upload()
        manifest = json.loads(path.read_text())
        self.assertEqual(manifest["attempt"], 1)
        self.assertGreater(manifest["next_retry"], time.time())

    # Kiểm tra worker vẫn gửi thành công tệp manifest có ký tự thừa ở cuối.
    def test_manifest_with_trailing_garbage_is_still_delivered(self):
        path = Path(self.temp.name) / "x.json"
        path.write_text('{"metadata": {}, "attempt": 0, "next_retry": 0}e}')
        # Hàm giả lập _deliver dừng vòng lặp sau khi xác nhận manifest ban đầu có số lần thử attempt bằng 0.
        def deliver(manifest):
            self.archive.upload_stop.set()
            self.assertEqual(manifest["attempt"], 0)
        with patch.object(self.archive, "_deliver", side_effect=deliver) as sent:
            self.archive._upload()
        sent.assert_called_once()

    # Kiểm tra lưu bằng chứng ảnh và video sự cố độc lập khi một phần lỗi.
    def test_evidence_types_are_persisted_independently(self):
        self.archive.incident(str(uuid4()), [np.zeros((8, 8, 3), dtype=np.uint8)])
        self.archive.stopping.set()
        with patch.object(self.archive, "_save", side_effect=[OSError("snapshot failed"), None]) as save:
            self.archive._record()
        self.assertEqual([call.args[3] for call in save.call_args_list], ["snapshot", "incident"])

    # Kiểm tra lỗi đầy dung lượng đĩa không làm mất các tệp bằng chứng đang chờ.
    def test_disk_full_does_not_delete_pending_evidence(self):
        marker = Path(self.temp.name) / "pending.mp4"
        marker.write_bytes(b"pending")
        self.archive.max_bytes = 1
        with self.assertRaises(OSError):
            self.archive._save([np.zeros((8, 8, 3), dtype=np.uint8)], time.time(), 0, "snapshot", str(uuid4()))
        self.assertEqual(marker.read_bytes(), b"pending")

    # Kiểm tra tệp manifest được giữ lại để thử lại khi gửi metadata thất bại.
    def test_uploaded_file_survives_metadata_failure_and_restart(self):
        self.archive._save([np.zeros((8, 8, 3), dtype=np.uint8)], time.time(), 0, "snapshot", str(uuid4()))
        manifest_path = next(Path(self.temp.name).glob("*.json"))
        manifest = json.loads(manifest_path.read_text())
        client = MagicMock()
        self.archive._client = client
        with patch("src.services.video_archive.urlopen", side_effect=OSError("offline")):
            with self.assertRaises(OSError):
                self.archive._deliver(manifest)
        self.assertTrue(manifest_path.exists())
        self.assertEqual(len(list(Path(self.temp.name).glob("*.jpg"))), 1)
        self.assertTrue(json.loads(manifest_path.read_text())["uploaded"])
        restored = VideoArchive(fps=2)
        restored._client = client
        response = MagicMock()
        response.__enter__.return_value.status = 200
        with patch("src.services.video_archive.urlopen", return_value=response):
            restored._deliver(json.loads(manifest_path.read_text()))
        client.upload_file.assert_called_once()
        self.assertEqual(list(Path(self.temp.name).iterdir()), [])

    # Kiểm tra lỗi tải S3 ngăn gửi metadata và giữ lại tệp để thử lại.
    def test_s3_failure_keeps_file_for_retry(self):
        self.archive._save([np.zeros((8, 8, 3), dtype=np.uint8)], time.time(), 0, "snapshot", str(uuid4()))
        path = next(Path(self.temp.name).glob("*.json"))
        self.archive._client = MagicMock()
        self.archive._client.upload_file.side_effect = OSError("offline")
        with patch("src.services.video_archive.urlopen") as post:
            with self.assertRaises(OSError):
                self.archive._deliver(json.loads(path.read_text()))
            post.assert_not_called()
        self.assertFalse(json.loads(path.read_text()).get("uploaded", False))
        self.assertTrue(list(Path(self.temp.name).glob("*.jpg")))

    # Kiểm tra bộ mã hóa tạo ra đoạn video H.264 hai giây phát được bằng FFmpeg.
    def test_encoder_produces_playable_two_second_h264(self):
        # Kiểm tra gói imageio_ffmpeg trước khi chạy bài kiểm thử mã hóa FFmpeg thật, tự động bỏ qua nếu chưa cài đặt.
        try:
            import imageio_ffmpeg
        except ImportError:
            self.skipTest("Install imageio-ffmpeg to run real encoder validation")
        executable = imageio_ffmpeg.get_ffmpeg_exe()
        run = subprocess.run
        # Hàm bọc subprocess.run chuyển lệnh ffmpeg giả lập thành thực thi ffmpeg thật để kiểm thử nén video H.264.
        def encode(command, **kwargs):
            return run([executable, *command[1:]], **kwargs)
        frame = np.zeros((32, 32, 3), dtype=np.uint8)
        with patch("src.services.video_archive.subprocess.run", side_effect=encode):
            self.archive._save([frame] * 4, time.time(), 2, "segment", None)
        path = next(Path(self.temp.name).glob("*.ts"))
        result = run([executable, "-i", str(path), "-f", "null", "-"], capture_output=True)
        self.assertEqual(result.returncode, 0)
        self.assertIn(b"Video: h264", result.stderr)
        self.assertIn(b"Duration: 00:00:02.00", result.stderr)


# Lớp kiểm thử bất đồng bộ việc điều phối cảnh báo và lưu bằng chứng sự cố.
class IncidentTests(unittest.IsolatedAsyncioTestCase):
    # Kiểm tra cảnh báo MQTT và bằng chứng sự cố ngã dùng chung ID tức thì.
    async def test_fall_evidence_and_mqtt_share_identity_without_waiting_for_s3(self):
        camera = MagicMock()
        camera.archive.device_id = str(uuid4())
        mqtt, ring = MagicMock(), MagicMock()
        speaker = MagicMock(speak=AsyncMock(), play_alert_sound=AsyncMock())
        decision = MagicMock()
        decision.alert_type.value = "FALL_DETECTED"
        decision.alert_level.value = "HIGH"
        dispatcher = AlertDispatcher(mqtt, speaker, ring, camera)
        await dispatcher.dispatch(decision)
        payload = mqtt.publish_alert.call_args.args[0]
        self.assertEqual(payload["device_id"], camera.archive.device_id)
        self.assertEqual(camera.archive.incident.call_args.args[0], payload["id"])
        ring.save_clip.assert_called_once()
        ring.save_incident_snapshots.assert_called_once()


if __name__ == "__main__":
    unittest.main()
