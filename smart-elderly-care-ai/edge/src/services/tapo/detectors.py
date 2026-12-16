"""
TỔNG QUAN FILE: detectors.py (edge/src/services/tapo)
- Vai trò: Bộ phát hiện té ngã AI trên luồng camera Tapo (`CameraFallDetector`), phát hiện âm thanh bất thường và kết nối gửi cảnh báo qua MQTT (`get_mqtt_client`).
- Ai gọi / Nơi sử dụng: `create_app` trong `edge/src/services/tapo/app.py`.
- Luồng dữ liệu: Đồng bộ khuôn mặt bệnh nhân từ Backend (`sync_enrolled_faces`), suy luận tư thế trên frame camera -> kết hợp âm thanh trong cửa sổ `AUDIO_FALL_WINDOW_SEC` -> phát cảnh báo MQTT & ghi clip.
"""

import asyncio
from collections import deque
from datetime import datetime, timezone
import hmac
import json
import logging
import os
from pathlib import Path
import re
import signal
import subprocess
import threading
from typing import Any, Callable, Optional
import uuid
import time
from urllib.parse import urlparse
import wave

from aiohttp import BasicAuth, web
import cv2
import numpy as np

from src.drivers.camera import CameraDriver
from src.drivers.tapo import TapoControl, rtsp_url

LOG = logging.getLogger(__name__)


def _save_audio_wav(waveform, path: Path, sample_rate: int = 16000) -> bool:
    """Lưu mảng PCM float32 16kHz thành file WAV 16-bit mono làm bằng chứng âm thanh."""
    if waveform is None:
        return False
    # Bắt lỗi chuyển đổi hoặc ghi file WAV trên đĩa để không làm gián đoạn luồng AI.
    try:
        arr = np.asarray(waveform, dtype=np.float32)
        if arr.ndim > 1:
            arr = arr.mean(axis=1)
        arr = arr.reshape(-1)
        if arr.size == 0:
            return False
        path.parent.mkdir(parents=True, exist_ok=True)
        pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16)
        with wave.open(str(path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(pcm16.tobytes())
        return True
    except Exception as exc:
        LOG.warning("Không thể lưu file âm thanh bằng chứng %s: %s", path, exc)
        return False


def get_mqtt_client():
    """Khởi tạo MQTT Client kết nối đến EMQX để gửi cảnh báo té ngã."""
    # Bắt lỗi khởi tạo hoặc kết nối tới MQTT broker để trả về None, giữ dịch vụ camera vẫn khởi động được.
    try:
        from src.services.mqtt_client import MQTTClient
        host = os.getenv("MQTT_BROKER_HOST", "127.0.0.1")
        port = int(os.getenv("MQTT_BROKER_PORT", "1883"))
        device_id = os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main"))
        client = MQTTClient({
            "broker_host": host,
            "broker_port": port,
            "username": os.getenv("MQTT_USERNAME", "backend"),
            "password": os.getenv("MQTT_PASSWORD", "mqtt_secure_pass_123"),
            "client_id": f"camera-ai-{uuid.uuid4().hex[:6]}",
            "topics": {
                "telemetry": f"care/{device_id}/telemetry",
                "alert": f"care/{device_id}/alert",
                "heartbeat": f"care/{device_id}/heartbeat",
            },
        })
        client.connect()
        return client
    except Exception:
        return None




AUDIO_FALL_WINDOW_SEC = 10.0  # va đập xảy ra lúc ngã, camera xác nhận sau >= 1.0s nằm thấp
# Chờ đủ lâu để mất dấu vài giây (quay lưng, bị che) không thành thông báo; nhắc lại tối đa 10 phút/lần.
# Thời gian nằm sàn sau ngã: dưới 10s chỉ đánh giá, 10-14s báo HIGH, từ 15s báo CRITICAL (backend đếm ngược gọi cấp cứu).
FLOOR_ALERT_SEC = 10.0
FLOOR_CRITICAL_SEC = 15.0
FLOOR_LOST_SEC = 60.0
OUT_OF_VIEW_GRACE_SEC = float(os.getenv("OUT_OF_VIEW_GRACE_SEC", "15.0"))
OUT_OF_VIEW_COOLDOWN_SEC = float(os.getenv("OUT_OF_VIEW_COOLDOWN_SEC", "600.0"))
STRANGER_COOLDOWN_SEC = float(os.getenv("STRANGER_COOLDOWN_SEC", "600.0"))
STRANGER_MIN_HITS = 6  # ~3 giây liên tục thấy rõ mặt lạ


def recent_audio_event(audio_detector, at: float):
    """Sự kiện âm thanh mạnh nhất trong AUDIO_FALL_WINDOW_SEC giây trước thời điểm xác nhận ngã."""
    events = [e for e in getattr(audio_detector, "recent_events", ()) if 0 <= at - e.timestamp <= AUDIO_FALL_WINDOW_SEC]
    return max(events, key=lambda e: e.confidence) if events else None


class CameraFallDetector:
    """Giám sát và nhận diện té ngã AI trực tiếp trên luồng camera kết hợp Face Re-ID hồ sơ bệnh án."""

    def __init__(self, camera_driver, recorder, detector=None, mqtt=None):
        """Khởi tạo bộ phát hiện té ngã trên camera với driver, recorder, detector, FaceReIDManager và kết nối MQTT."""
        self.camera = camera_driver
        self.recorder = recorder
        self.detector = detector
        self.mqtt = mqtt
        self.enabled = os.getenv("FALL_DETECTION_ENABLED", "true").lower() in ("1", "true", "yes")
        self.last_fall_time = 0.0
        self._last_fall_elderly = False
        self.fall_count = 0
        self.latest_clip = None
        self.latest_result = None
        self._last_pose_result = None
        self._last_pose_time = 0.0
        self.auto_tracking_enabled = False
        self.on_track_ptz: Optional[Callable[[int, int], Any]] = None
        self.on_fall_alert: Optional[Callable[[], Any]] = None
        self.audio_detector: Any = None
        self._last_ptz_track_time = 0.0
        self._tracked_elderly: dict[str, dict[str, Any]] = {}
        self._last_out_of_view_alert: dict[str, float] = {}
        self._last_stranger_alert = float("-inf")
        self.house_away = False  # nhà bật chế độ Xa; cập nhật mỗi 60s cùng danh sách người thân
        self.get_active_driver_fn = None
        self.frame_buffer = deque(maxlen=125)  # Lưu tối đa 125 khung hình gần nhất
        self._frame_times = deque(maxlen=125)  # Mốc monotonic từng khung hình để tính FPS thực tế khi xuất clip
        self.inference_fps = max(1.0, float(os.getenv("AI_INFERENCE_FPS", "25.0")))
        self.inference_interval = 1.0 / self.inference_fps
        self._last_infer_time = 0.0
        self._last_heartbeat_time = 0.0
        self._open_falls: dict[str, dict[str, Any]] = {}
        self.task = None
        self.sync_task = None

        # Khởi tạo Face Re-ID Manager kết nối hồ sơ bệnh án
        cache_file = os.getenv("FACE_CACHE_FILE")
        if not cache_file:
            candidates = [
                Path(__file__).resolve().parents[3] / "config" / "enrolled_faces.json",
                Path("/app/config/enrolled_faces.json"),
                Path("config/enrolled_faces.json"),
            ]
            for p in candidates:
                if p.exists():
                    cache_file = str(p)
                    break
            if not cache_file:
                cache_file = str(candidates[0])

        # Bắt lỗi nạp mô hình FaceReIDManager để gán None, giúp hệ thống phát hiện té ngã vẫn hoạt động bình thường.
        try:
            from src.ai.vision.face_reid import FaceReIDManager
            self.face_manager = FaceReIDManager(cache_file=cache_file)
        except Exception as e:
            LOG.warning("[FaceReID] Không thể nạp FaceReIDManager: %s", e)
            self.face_manager = None

        self.backend_url = os.getenv("BACKEND_URL") or "http://backend:8000"

    def _sync_relatives(self, base_url: str, query: str, token: str) -> None:
        """Đồng bộ ảnh đại diện người thân; lỗi ở đây không được ảnh hưởng hồ sơ người cao tuổi."""
        import urllib.request
        try:
            req = urllib.request.Request(
                f"{base_url}/api/v1/patients/enrolled-relatives{query}",
                headers={"User-Agent": "TapoCameraFaceReID/1.0", "Authorization": f"Bearer {token}"},
            )
            with urllib.request.urlopen(req, timeout=15) as response:
                people = json.loads(response.read().decode("utf-8"))
                self.house_away = response.headers.get("X-House-Mode") == "AWAY"
            if isinstance(people, list):
                self.face_manager.set_relatives(people)
        except Exception as e:
            LOG.warning("[FaceReID] Không đồng bộ được ảnh người thân: %s", e)

    def sync_enrolled_faces(self):
        """Đồng bộ khuôn mặt từ hồ sơ bệnh án qua Backend API."""
        if not self.face_manager:
            return
        # Bắt lỗi mạng hoặc giải mã dữ liệu khi đồng bộ khuôn mặt bệnh nhân từ Backend nhằm tránh văng luồng nền.
        try:
            import urllib.request
            from urllib.parse import quote
            # Endpoint yêu cầu token ingest riêng của camera (cùng token với video archive).
            cam_id, token = os.getenv("CAMERA_DEVICE_ID", ""), os.getenv("VIDEO_INGEST_TOKEN", "")
            # Kiểm tra thiếu CAMERA_DEVICE_ID hoặc VIDEO_INGEST_TOKEN để bỏ qua đồng bộ khuôn mặt, tránh gọi API backend bị từ chối xác thực.
            if not cam_id or not token:
                LOG.warning("[FaceReID] Thiếu CAMERA_DEVICE_ID/VIDEO_INGEST_TOKEN; bỏ qua đồng bộ khuôn mặt.")
                return
            query = f"?device_id={quote(cam_id)}"
            urls = [
                f"{self.backend_url}/api/v1/patients/enrolled-faces{query}",
                f"http://127.0.0.1:8000/api/v1/patients/enrolled-faces{query}",
                f"http://backend:8000/api/v1/patients/enrolled-faces{query}",
            ]
            for url in urls:
                # Bắt lỗi kết nối hoặc HTTP timeout khi gọi từng URL danh sách khuôn mặt để tự động chuyển sang địa chỉ backend dự phòng.
                try:
                    req = urllib.request.Request(url, headers={"User-Agent": "TapoCameraFaceReID/1.0", "Authorization": f"Bearer {token}"})
                    with urllib.request.urlopen(req, timeout=15) as response:  # endpoint truy vấn RDS ~3s
                        if response.status == 200:
                            data = json.loads(response.read().decode("utf-8"))
                            base_url = url.rsplit("/api/v1/", 1)[0]
                            img_origins = [base_url]
                            for env_key in ("CLOUD_BACKEND_URL", "EXPO_PUBLIC_API_URL"):
                                env_val = os.getenv(env_key, "").strip()
                                if env_val:
                                    parsed = urlparse(env_val)
                                    if parsed.scheme and parsed.netloc:
                                        origin = f"{parsed.scheme}://{parsed.netloc}"
                                        if origin not in img_origins:
                                            img_origins.append(origin)
                            active_ids = {str(item.get("elderly_id")) for item in data if item.get("elderly_id")} if isinstance(data, list) else set()
                            if isinstance(data, list):
                                stale_ids = [k for k in list(self.face_manager.enrolled_elderly.keys()) if k not in active_ids]
                                for sk in stale_ids:
                                    self.face_manager.enrolled_elderly.pop(sk, None)
                                if stale_ids:
                                    self.face_manager.save_cache()
                                    LOG.info("[FaceReID] Đã xóa %d khuôn mặt cũ không còn trong DB.", len(stale_ids))
                            count = 0
                            for item in data:
                                eid = item.get("elderly_id")
                                name = item.get("full_name")
                                emb = item.get("face_embedding")
                                avatar = item.get("avatar_url")
                                face_image = item.get("face_image")
                                if not (eid and name):
                                    continue
                                known = self.face_manager.enrolled_elderly.get(eid)
                                cache_key = avatar or ""
                                if known and known["name"] == name and known["avatar_url"] == cache_key:
                                    count += 1  # Ảnh hồ sơ không đổi: giữ embedding, không tải/tính lại mỗi 60s
                                    continue
                                enrolled_from_img = False
                                img_bytes = None
                                img_source = face_image or avatar
                                if isinstance(img_source, str) and img_source.startswith("data:image") and "," in img_source:
                                    try:
                                        import base64
                                        img_bytes = base64.b64decode(img_source.split(",", 1)[1])
                                    except Exception as err:
                                        LOG.warning("[FaceReID] Không giải mã được ảnh base64 của %s: %s", name, err)
                                if img_bytes is None and isinstance(avatar, str) and avatar and not avatar.startswith("data:image"):
                                    candidate_urls = (
                                        [avatar]
                                        if avatar.startswith("http")
                                        else [f"{orig}{avatar if avatar.startswith('/') else '/' + avatar}" for orig in img_origins]
                                    )
                                    for img_url in candidate_urls:
                                        # Thử tải ảnh đại diện bệnh nhân qua từng backend origin (local trước, cloud dự phòng).
                                        try:
                                            img_req = urllib.request.Request(img_url, headers={"User-Agent": "TapoCameraFaceReID/1.0"})
                                            with urllib.request.urlopen(img_req, timeout=10) as img_resp:
                                                if img_resp.status == 200:
                                                    img_bytes = img_resp.read()
                                                    break
                                        except Exception as err:
                                            LOG.warning("[FaceReID] Không tải được ảnh hồ sơ %s (%s): %s", name, img_url, err)
                                if img_bytes:
                                    try:
                                        import numpy as np
                                        arr = np.frombuffer(img_bytes, dtype=np.uint8)
                                        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                                        if img is not None:
                                            enrolled_from_img = self.face_manager.enroll_from_image(eid, name, img, cache_key)
                                    except Exception as err:
                                        LOG.warning("[FaceReID] Lỗi trích xuất khuôn mặt hồ sơ %s: %s", name, err)
                                # Embedding từ backend là HOG; không trộn vào không gian SFace.
                                if not enrolled_from_img and emb and self.face_manager.model == "hog":
                                    self.face_manager.enroll_elderly(eid, name, emb, cache_key)
                                    enrolled_from_img = True
                                if enrolled_from_img:
                                    count += 1
                            if count > 0:
                                LOG.info("[FaceReID] Đã đồng bộ %d khuôn mặt từ hồ sơ bệnh án (%s).", count, url)
                            elif isinstance(data, list) and len(data) > 0:
                                LOG.warning("[FaceReID] Nhận %d hồ sơ từ %s nhưng không đăng ký được khuôn mặt nào.", len(data), url)
                            self._sync_relatives(base_url, query, token)
                            return
                except Exception:
                    continue
        except Exception as e:
            LOG.debug("[FaceReID] Không thể đồng bộ từ Backend: %s", e)

    # Nạp mô hình PoseDetector và khởi chạy vòng lặp phát hiện té ngã bất đồng bộ.
    def start(self):
        if self.task and not self.task.done():
            return
        if self.detector is None:
            # Bắt lỗi nạp mô hình YOLOv8-Pose (RKNN/ONNX) để camera vẫn phát live bình thường dù AI phát hiện ngã chưa sẵn sàng.
            try:
                from src.ai.vision.pose_detector import PoseDetector
                root = Path(__file__).resolve().parents[2]
                onnx_p = str(root / "ai" / "vision" / "models" / "yolov8n-pose.onnx")
                rknn_p = str(root / "ai" / "vision" / "models" / "yolov8n-pose.rknn")
                cache_file_str = str(self.face_manager.cache_file) if self.face_manager else None
                self.detector = PoseDetector({
                    "model_path": rknn_p,
                    "fallback_model": onnx_p,
                    "confidence_threshold": float(os.getenv("POSE_CONF_THRESHOLD", "0.35")),
                    "face_blurring": False,
                    "fall_detection": {
                        "horizontal_ratio_threshold": 0.5,
                        "consecutive_frames": 3,
                        "drop_velocity_threshold": float(os.getenv("FALL_DROP_VELOCITY", "0.55")),
                        "fallen_angle_threshold": float(os.getenv("FALL_ANGLE_THRESHOLD", "55.0")),
                        "aspect_ratio_threshold": float(os.getenv("FALL_ASPECT_RATIO", "1.25")),
                        "min_fallen_duration": float(os.getenv("FALL_MIN_DURATION", "1.0")),
                        # Tắt model ML khung hình: ~74 ms/frame nhưng chỉ thêm 1/175 video ngã (GMDCSA-24 + ImViA).
                        "classifier_model": "",
                        "face_cache_file": cache_file_str,
                    },
                })
                if self.face_manager is not None:
                    # Dùng chung 1 manager để hồ sơ vừa đồng bộ được tracker nhận diện ngay, không chờ restart.
                    self.detector.tracker.face_manager = self.face_manager
                self.detector.load_model()
            except Exception as e:
                LOG.warning("PoseDetector chưa sẵn sàng (%s); camera tiếp tục hoạt động.", e)
        if self.mqtt is None and os.getenv("MQTT_BROKER_HOST"):
            self.mqtt = get_mqtt_client()
        self.task = asyncio.create_task(self._loop())
        # Đồng bộ danh sách khuôn mặt bệnh nhân định kỳ (mỗi 60s)
        self.sync_task = asyncio.create_task(self._sync_loop())

    # Vòng lặp bất đồng bộ định kỳ đồng bộ danh sách khuôn mặt đã đăng ký.
    async def _sync_loop(self):
        while True:
            # Bắt CancelledError để thoát vòng lặp đồng bộ khuôn mặt và tạm nghỉ 15 giây trước khi thử lại nếu gặp sự cố.
            try:
                await asyncio.to_thread(lambda: None)
                # urllib + SFace chặn luồng: chạy ngoài event loop để không treo stream camera.
                await asyncio.to_thread(self.sync_enrolled_faces)
                await asyncio.sleep(60.0)
            except asyncio.CancelledError:
                break
            except Exception:
                await asyncio.sleep(15.0)

    # Vòng lặp bất đồng bộ liên tục đọc frame camera để kiểm tra té ngã.
    async def _loop(self):
        last_frame_id = -1
        while True:
            # Bắt CancelledError để dừng vòng lặp nhận diện ngã và giữ tác vụ không sập khi đọc frame hoặc suy luận AI lỗi.
            try:
                await asyncio.sleep(0.003)
                active_cam = self.get_active_driver_fn() if self.get_active_driver_fn else self.camera
                cam_connected = bool(active_cam and hasattr(active_cam, "is_connected") and active_cam.is_connected())
                if self.mqtt and getattr(self.mqtt, "is_connected", False) and (time.monotonic() - getattr(self, "_last_heartbeat_time", 0.0)) >= 30.0:
                    self._last_heartbeat_time = time.monotonic()
                    try:
                        ctx = self._sensor_context(cam_connected=cam_connected)
                        self.mqtt.publish_heartbeat({
                            "camera_device_id": os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main")),
                            "status": "unknown_offline" if ctx["camera_state"] == "UNKNOWN_OFFLINE" else "online",
                            **ctx,
                        })
                    except Exception:
                        pass
                if not active_cam:
                    continue
                if hasattr(active_cam, "get_frame_id"):
                    cur_id = active_cam.get_frame_id()
                    if isinstance(cur_id, int) and cur_id == last_frame_id:
                        continue
                if hasattr(active_cam, "get_latest_frame_with_id"):
                    frame, frame_id = active_cam.get_latest_frame_with_id()
                    if frame is None or frame_id == last_frame_id:
                        continue
                    last_frame_id = frame_id
                else:
                    frame = active_cam.get_latest_frame()
                    if frame is None:
                        continue
                self.frame_buffer.append(frame.copy())
                self._frame_times.append(time.monotonic())
                if self.detector is None:
                    continue
                now = time.monotonic()
                if (now - self._last_infer_time) < self.inference_interval:
                    continue
                self._last_infer_time = now
                res = await asyncio.to_thread(self.detector.detect, frame)
                if res and getattr(res, "bounding_boxes", None):
                    self.latest_result = res
                    self._last_pose_result = res
                    self._last_pose_time = time.monotonic()
                    if self.auto_tracking_enabled and self.on_track_ptz is not None:
                        await self._track_person_ptz(res, frame)
                elif self._last_pose_result is not None and (time.monotonic() - self._last_pose_time) <= 0.5:
                    # Giữ khung xương gần nhất tối đa 0.5s khi YOLO rớt 1-4 frame để tránh nhấp nháy ẩn hiện.
                    self.latest_result = self._last_pose_result
                else:
                    self.latest_result = res
                if self.enabled and res:
                    self.check_elderly_out_of_view(res, frame=frame)
                    self.check_stranger(res, frame)
                    if res.is_fall_detected:
                        await self._on_fall(res, frame)
                    await self._check_unrecovered_floor(res)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                LOG.error("Lỗi trong vòng lặp nhận diện té ngã: %s", exc)

    def _sensor_context(self, cam_connected: Optional[bool] = None) -> dict[str, Any]:
        """Trả về trạng thái ON / OFF_BY_USER / UNKNOWN_OFFLINE của Camera Vision và Mic YAMNet."""
        cam_enabled = bool(getattr(self, "enabled", True))
        if cam_connected is None:
            active_cam = self.get_active_driver_fn() if getattr(self, "get_active_driver_fn", None) else getattr(self, "camera", None)
            cam_connected = bool(active_cam.is_connected()) if (active_cam and hasattr(active_cam, "is_connected")) else True
        if not cam_enabled:
            cam_active = False
            cam_state = "OFF_BY_USER"
        elif not cam_connected:
            cam_active = False
            cam_state = "UNKNOWN_OFFLINE"
        else:
            cam_active = True
            cam_state = "ON"
        ad = getattr(self, "audio_detector", None)
        if ad is None:
            audio_active = False
            audio_state = "UNKNOWN_OFFLINE"
        elif not getattr(ad, "enabled", False):
            audio_active = False
            audio_state = "OFF_BY_USER"
        elif getattr(ad, "classifier", None) is None or not getattr(ad, "receiving", True):
            audio_active = False
            audio_state = "UNKNOWN_OFFLINE"
        else:
            audio_active = True
            audio_state = "ON"
        return {
            "camera_active": cam_active,
            "camera_state": cam_state,
            "audio_active": audio_active,
            "audio_state": audio_state,
        }

    def person_in_view(self) -> bool:
        """Camera đang thấy người (kể cả người vừa ngã bị mất dấu khi nằm); 5s dung sai vì khung xương hay rớt vài khung."""
        return bool(self._open_falls) or time.monotonic() - self._last_pose_time <= 5.0

    def _person_role(self, track: Any, is_elderly: Optional[bool] = None) -> Optional[str]:
        """`elderly` / `relative` / `guest`; None khi nhà chưa đăng ký khuôn mặt người cao tuổi nên không phân biệt được."""
        if getattr(track, "is_elderly", False) if is_elderly is None else is_elderly:
            return "elderly"
        if getattr(track, "relative_id", None):
            return "relative"
        return "guest" if getattr(self.face_manager, "enrolled_elderly", None) else None

    @staticmethod
    def _fall_message(role: Optional[str], name: Optional[str]) -> str:
        """Câu báo ngã; chỉ người cao tuổi mới dùng mẫu "Phát hiện X té ngã" mà app/web đọc thành tên bệnh nhân."""
        if role == "elderly" and name:
            return f"🚨 CẢNH BÁO TÉ NGÃ: Phát hiện {name} té ngã!"
        if role == "relative" and name:
            return f"🚨 CẢNH BÁO TÉ NGÃ: Camera thấy người thân {name.removeprefix('Người thân: ')} té ngã!"
        if role == "guest":
            return "🚨 CẢNH BÁO TÉ NGÃ: Camera thấy khách (chưa nhận diện được khuôn mặt) té ngã!"
        return "🚨 CẢNH BÁO TÉ NGÃ: Phát hiện người té ngã tại camera an ninh!"

    async def _check_unrecovered_floor(self, res: Any, now: Optional[float] = None) -> None:
        """Gửi cập nhật cùng event_id khi người ngã chưa đứng dậy: 10s mức HIGH, 15s mức CRITICAL."""
        if not self.mqtt:
            return
        now = time.time() if now is None else now
        tracks = getattr(res, "tracks", None) or []
        for t in tracks:
            ev_id = getattr(t, "active_fall_event_id", None)
            if not ev_id:
                continue
            fall = self._open_falls.setdefault(ev_id, {
                "start": getattr(t, "floor_enter_time", None) or now - float(getattr(t, "unrecovered_floor_sec", 0.0) or 0.0),
                "track_id": t.track_id,
                "sent": None,
            })
            role = self._person_role(t)
            # Nằm sàn hay che khuất mặt: giữ người đã nhận ra trước đó thay vì đổi thành khách/không rõ.
            if role in ("elderly", "relative") or fall.get("role") not in ("elderly", "relative"):
                fall.update(role=role, name=getattr(t, "person_name", None), patient_id=getattr(t, "elderly_id", None))
            fall.update(
                posture=getattr(getattr(t, "posture_state", None), "value", "FALLEN"),
                immobile=float(getattr(t, "immobile_duration_sec", 0.0) or 0.0),
            )
        open_ids = {getattr(t, "active_fall_event_id", None) for t in tracks}
        upright = [
            t for t in tracks
            if getattr(getattr(t, "posture_state", None), "value", "") in ("STANDING", "SITTING", "DRINKING")
        ]
        for ev_id, fall in list(self._open_falls.items()):
            elapsed = now - fall["start"]
            if ev_id not in open_ids:
                # Đã đứng dậy (cùng track, hoặc camera cấp track mới cho người đang đứng), hoặc mất dấu quá lâu.
                if elapsed > FLOOR_LOST_SEC or any(t.track_id >= fall["track_id"] for t in upright):
                    del self._open_falls[ev_id]
                    continue
                # Còn lại: camera hay mất dấu người đang nằm, nên vẫn tính tiếp thời gian.
            elif fall["posture"] == "RECOVERING":
                continue
            level = "CRITICAL" if elapsed >= FLOOR_CRITICAL_SEC else "HIGH" if elapsed >= FLOOR_ALERT_SEC else None
            if level is None or fall["sent"] in (level, "CRITICAL"):
                continue
            fall["sent"] = level
            payload = {
                "id": ev_id,
                "device_id": os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main")),
                "alert_type": "FALL_DETECTED",
                "alert_level": level,
                "timestamp": now,
                "update_floor_duration": True,
                "unrecovered_floor_sec": round(elapsed, 1),
                "immobile_sec": round(fall["immobile"], 1),
                "message": self._fall_message(fall["role"], fall["name"]),
                "patient_name": fall["name"],
                "notes": json.dumps({
                    "patient_id": fall["patient_id"],
                    "patient_name": fall["name"],
                    "person_role": fall["role"],
                    "sensor_context": self._sensor_context(),
                    "vision": {
                        "posture_state": fall["posture"],
                        "unrecovered_floor_sec": round(elapsed, 1),
                        "immobile_sec": round(fall["immobile"], 1),
                    },
                }, ensure_ascii=False),
            }
            try:
                self.mqtt.publish_alert(payload)
                LOG.warning("[CAMERA AI] Chưa đứng dậy %.1fs sau ngã (ID=%s) -> báo mức %s.", elapsed, ev_id, level)
            except Exception as exc:
                LOG.warning("Lỗi gửi cập nhật thời gian nằm sàn: %s", exc)

    def _attach_evidence(self, event_id: str, payload: dict, frame: Any = None, with_clip: bool = True) -> None:
        """Gắn ảnh và clip hiện trường vào cảnh báo; thiếu bằng chứng vẫn phải báo được."""
        try:
            frames = list(self.frame_buffer)
            frame = frame if frame is not None else (frames[-1] if frames else None)
            thumb = self.recorder.directory / f"{event_id}.jpg"
            if frame is not None and cv2.imwrite(str(thumb), frame, [cv2.IMWRITE_JPEG_QUALITY, 90]):
                payload["thumbnail_url"], payload["thumbnail_path"] = f"/recordings/{thumb.name}", str(thumb)
            if with_clip and frames:
                clip = self.recorder.directory / f"{event_id}.mp4"
                payload["video_clip_url"] = f"/recordings/{clip.name}"
                # Nén clip mất vài giây: làm ở luồng riêng để không giữ chậm cảnh báo.
                fps = self._compute_buffer_fps(list(self._frame_times))
                threading.Thread(target=self._save_clip, args=(frames, clip, fps), daemon=True).start()
        except Exception as exc:
            LOG.warning("Không lưu được ảnh/clip bằng chứng %s: %s", event_id, exc)

    def check_elderly_out_of_view(self, res: Any, now: Optional[float] = None, frame: Any = None) -> Optional[dict]:
        """Chế độ Xa: báo khi người cao tuổi đang được nhận diện rời khỏi khung hình camera."""
        if not self.enabled or res is None:
            return None
        current_now = time.monotonic() if now is None else now
        tracks = getattr(res, "tracks", None) or []
        seen_ids: set[str] = set()
        for tr in tracks:
            eid = getattr(tr, "elderly_id", None)
            if getattr(tr, "is_elderly", False) and eid:
                eid_str = str(eid)
                seen_ids.add(eid_str)
                self._tracked_elderly[eid_str] = {
                    "name": getattr(tr, "person_name", None) or "Người cao tuổi",
                    "last_seen": current_now,
                    "face_sim": float(getattr(tr, "face_similarity", 0.0) or 0.0),
                    "frame": frame,  # khung hình cuối còn thấy cụ, dùng làm ảnh bằng chứng
                }

        emitted: Optional[dict] = None
        for eid_str, info in list(self._tracked_elderly.items()):
            if eid_str in seen_ids:
                continue
            if (current_now - info["last_seen"]) < OUT_OF_VIEW_GRACE_SEC:
                continue
            del self._tracked_elderly[eid_str]
            if not self.house_away:
                continue
            last_alert = self._last_out_of_view_alert.get(eid_str, float("-inf"))
            if (current_now - last_alert) < OUT_OF_VIEW_COOLDOWN_SEC:
                continue
            self._last_out_of_view_alert[eid_str] = current_now
            name = info["name"]
            payload = {
                "id": str(uuid.uuid4()),
                "device_id": os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main")),
                "alert_type": "ELDERLY_OUT_OF_VIEW",
                "alert_level": "MEDIUM",
                "confidence": round(info["face_sim"], 2) if info["face_sim"] > 0 else 1.0,
                "timestamp": time.time(),
                "message": f"👤 {name} đã đi ra khỏi tầm nhìn camera",
                "sources": ["camera", "face_reid"],
                "notes": json.dumps(
                    {
                        "patient_id": eid_str,
                        "patient_name": name,
                        "event": "out_of_camera_view",
                    },
                    ensure_ascii=False,
                ),
            }
            if info["frame"] is not None:
                # Clip lúc này chỉ còn phòng trống nên chỉ kèm ảnh.
                self._attach_evidence(payload["id"], payload, info["frame"], with_clip=False)
            emitted = payload
            LOG.info("[FaceReID] %s", payload["message"])
            if self.mqtt:
                try:
                    self.mqtt.publish_alert(payload)
                except Exception as exc:
                    LOG.warning("[FaceReID] Không thể gửi thông báo rời tầm nhìn camera: %s", exc)
        return emitted

    def check_stranger(self, res: Any, frame: Any, now: Optional[float] = None) -> None:
        """Chế độ Xa: báo khi thấy rõ một khuôn mặt khác hẳn người cao tuổi và người thân đã đăng ký."""
        current_now = time.monotonic() if now is None else now
        if (
            not self.house_away
            or not self.mqtt
            or not getattr(self.face_manager, "enrolled_elderly", None)
            or current_now - self._last_stranger_alert < STRANGER_COOLDOWN_SEC
            or not any(getattr(t, "stranger_hits", 0) >= STRANGER_MIN_HITS for t in getattr(res, "tracks", None) or [])
        ):
            return
        self._last_stranger_alert = current_now
        event_id = uuid.uuid4().hex
        payload = {
            "id": event_id,
            "device_id": os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main")),
            "alert_type": "STRANGER_DETECTED",
            "alert_level": "HIGH",
            "timestamp": time.time(),
            "message": "Camera thấy người lạ",
            "sources": ["camera", "face_reid"],
            "notes": json.dumps({"event": "stranger"}),
        }
        self._attach_evidence(event_id, payload, frame)
        try:
            archive = getattr(self.camera, "archive", None)
            if archive:
                archive.incident(event_id, list(self.frame_buffer))
        except Exception as exc:
            LOG.warning("Không đẩy được ảnh người lạ lên kho lưu trữ: %s", exc)
        try:
            self.mqtt.publish_alert(payload)
            LOG.warning("[FaceReID] Chế độ Xa: thấy người lạ (ID=%s).", event_id)
        except Exception as exc:
            LOG.warning("[FaceReID] Không gửi được cảnh báo người lạ: %s", exc)

    async def _track_person_ptz(self, res, frame):
        """Tính độ lệch tâm người được theo dõi và xoay PTZ camera bám theo."""
        now = time.monotonic()
        if (now - self._last_ptz_track_time) < 0.8 or frame is None:
            return
        bboxes = getattr(res, "bounding_boxes", None) or []
        if not bboxes:
            return
        h_img, w_img = frame.shape[:2]
        if w_img <= 0 or h_img <= 0:
            return
        # Ưu tiên bám người cao tuổi đã nhận diện; nếu không có thì bám người có khung lớn nhất.
        target_box = None
        tracks = getattr(res, "tracks", None) or []
        for tr in tracks:
            if getattr(tr, "is_elderly", False) and getattr(tr, "bbox", None):
                target_box = tr.bbox
                break
        if target_box is None:
            target_box = max(bboxes, key=lambda b: max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]))
        cx = (target_box[0] + target_box[2]) * 0.5
        cy = (target_box[1] + target_box[3]) * 0.5
        err_x = (cx / w_img) - 0.5
        err_y = (cy / h_img) - 0.5
        dx = max(-15, min(15, round(err_x * 30))) if abs(err_x) > 0.14 else 0
        dy = max(-12, min(12, round(-err_y * 25))) if abs(err_y) > 0.16 else 0
        if dx == 0 and dy == 0:
            return
        ptz_cb = self.on_track_ptz
        if ptz_cb is None:
            return
        self._last_ptz_track_time = now
        # Bắt lỗi gửi lệnh xoay motor PTZ khi bám theo đối tượng để tránh làm dừng vòng lặp nhận diện té ngã.
        try:
            await asyncio.to_thread(ptz_cb, dx, dy)
        except Exception as exc:
            LOG.debug("[AutoTrack] PTZ move failed: %s", exc)

    # Xử lý sự kiện phát hiện té ngã, chống lặp cảnh báo và định danh đối tượng.
    async def _on_fall(self, res, current_frame):
        now = time.time()

        # 1. Định danh đối tượng té ngã qua Face Re-ID hồ sơ bệnh án trước khi tính cooldown/gửi cảnh báo
        tracks = getattr(res, "tracks", None) or []
        fallen = [
            t for t in tracks
            if getattr(t, "is_fall_alerted", False)
            or getattr(getattr(t, "posture_state", None), "value", str(getattr(t, "posture_state", ""))) in ("FALLEN", "FALLING")
        ]
        # Cú ngã chưa báo xếp trước (người nằm sẵn đã có sự kiện riêng), rồi ưu tiên người cao tuổi.
        fallen.sort(key=lambda t: (bool(getattr(t, "active_fall_event_id", None)), not getattr(t, "is_elderly", False)))
        fallen_track = fallen[0] if fallen else (tracks[0] if tracks else None)

        patient_id = getattr(fallen_track, "elderly_id", None) if fallen_track else None
        patient_name = getattr(fallen_track, "person_name", None) if fallen_track else None
        face_sim = getattr(fallen_track, "face_similarity", 0.0) if fallen_track else 0.0
        is_elderly = getattr(fallen_track, "is_elderly", False) if fallen_track else False

        # Thử nhận diện khuôn mặt trực tiếp từ frame hiện tại nếu track chưa nhận diện được
        if not is_elderly and self.face_manager and current_frame is not None:
            # Bắt lỗi cắt khuôn mặt từ keypoints và nhận diện Face Re-ID trực tiếp để fallback an toàn sang cảnh báo chưa rõ danh tính.
            try:
                from src.ai.vision.face_reid import extract_face_roi, extract_head_bbox_roi
                candidates = []
                if fallen_track is not None:
                    kps_t = getattr(fallen_track, "keypoints", None) or []
                    roi = extract_face_roi(current_frame, kps_t) if kps_t else None
                    if roi is None and self.face_manager.model == "sface" and getattr(fallen_track, "bbox", None):
                        roi = extract_head_bbox_roi(current_frame, fallen_track.bbox)
                    if roi is not None:
                        candidates.append(roi)
                elif hasattr(res, "keypoints") and res.keypoints:
                    for kps in res.keypoints:
                        kps_tuples = [
                            (float(p.x), float(p.y), float(p.confidence)) if hasattr(p, "confidence")
                            else (float(p[0]), float(p[1]), float(p[2]) if len(p) > 2 else 1.0)
                            for p in kps
                        ]
                        roi = extract_face_roi(current_frame, kps_tuples)
                        if roi is not None:
                            candidates.append(roi)
                for face_roi in candidates:
                    e_id, name, score = self.face_manager.identify_face(face_roi)
                    if e_id and score >= self.face_manager.similarity_threshold:
                        patient_id = e_id
                        patient_name = name
                        face_sim = score
                        is_elderly = True
                        if fallen_track is not None:  # bản tin nằm sàn sau đó cũng phải đúng người
                            fallen_track.elderly_id, fallen_track.person_name = e_id, name
                            fallen_track.is_elderly, fallen_track.face_similarity = True, score
                            fallen_track.relative_id, fallen_track.relative_similarity = None, 0.0
                        break
            except Exception as e:
                LOG.debug("[FaceReID] Lỗi trích xuất khuôn mặt trực tiếp: %s", e)

        # Chống lặp 10s, nhưng cú ngã của khách/người thân không được che cú ngã của người cao tuổi ngay sau đó.
        if now - self.last_fall_time < 10.0 and (self._last_fall_elderly or not is_elderly):
            return
        self.last_fall_time = now
        self._last_fall_elderly = bool(is_elderly)
        self.fall_count += 1
        event_id = uuid.uuid4().hex
        if fallen_track is not None:
            fallen_track.active_fall_event_id = event_id
        unrec_sec = float(getattr(fallen_track, "unrecovered_floor_sec", 0.0) or 0.0) if fallen_track else 0.0
        immob_sec = float(getattr(fallen_track, "immobile_duration_sec", 0.0) or 0.0) if fallen_track else 0.0
        posture_str = (
            getattr(getattr(fallen_track, "posture_state", None), "value", str(getattr(fallen_track, "posture_state", "FALLEN")))
            if fallen_track
            else "FALLEN"
        )
        LOG.warning(">>> [CAMERA AI] Phát hiện té ngã! ID: %s <<<", event_id)

        # Định dạng thông báo cảnh báo rõ ràng (không đưa % thô gây hiểu nhầm lên thanh thông báo; điểm số vẫn lưu trong notes)
        person_role = self._person_role(fallen_track, is_elderly)
        fall_msg = self._fall_message(person_role, patient_name)

        # 2. Lưu ảnh chụp hiện trường tại khoảnh khắc ngã
        thumb_name = f"{event_id}.jpg"
        thumb_path = self.recorder.directory / thumb_name
        # Bắt lỗi ghi ảnh snapshot khoảnh khắc té ngã xuống đĩa để không cản trở việc lưu clip và gửi cảnh báo MQTT.
        try:
            cv2.imwrite(str(thumb_path), current_frame, [cv2.IMWRITE_JPEG_QUALITY, 90])
        except Exception as e:
            LOG.warning("Không thể lưu ảnh snapshot ngã: %s", e)

        # 3. Cắt và lưu video clip sự cố từ bộ đệm RAM theo đúng tốc độ khung hình thực tế
        frames = list(self.frame_buffer)
        clip_fps = self._compute_buffer_fps(list(self._frame_times))
        clip_name = f"{event_id}.mp4"
        clip_path = self.recorder.directory / clip_name
        self.latest_clip = clip_name
        await asyncio.to_thread(self._save_clip, frames, clip_path, clip_fps)

        # 4. Đám mây video archive (AWS S3)
        cloud_thumb = None
        cloud_video = None

        archive = getattr(self.camera, "archive", None)
        if archive:
            # Bắt lỗi tải đoạn video sự cố lên archive đám mây để đảm bảo cảnh báo té ngã qua MQTT vẫn gửi kịp thời.
            try:
                archive.incident(event_id, frames)
            except Exception as e:
                LOG.warning("Lỗi đẩy incident sang video archive: %s", e)

        if self.mqtt:
            self._send_alert(
                event_id=event_id,
                confidence=getattr(res, "confidence", 0.9),
                timestamp=now,
                clip_name=clip_name,
                clip_path=clip_path,
                thumb_name=thumb_name,
                thumb_path=thumb_path,
                cloud_video=cloud_video,
                cloud_thumb=cloud_thumb,
                message=fall_msg,
                patient_id=patient_id,
                patient_name=patient_name,
                face_sim=face_sim,
                is_patient_matched=is_elderly,
                person_role=person_role,
                unrecovered_floor_sec=unrec_sec,
                immobile_sec=immob_sec,
                posture_state=posture_str,
            )

    @staticmethod
    def _compute_buffer_fps(times: list[float]) -> float:
        """Tính FPS thực tế của các frame trong buffer để clip phát đúng tốc độ 1x."""
        if len(times) >= 2:
            span = times[-1] - times[0]
            if span > 0.2:
                return max(1.0, min(30.0, (len(times) - 1) / span))
        return 15.0

    # Dùng FFmpeg nén danh sách khung hình thô thành tệp video H.264 MP4.
    def _save_clip(self, frames, path: Path, fps: float = 15.0):
        if not frames:
            return
        h, w = frames[0].shape[:2]
        fps_str = f"{fps:.2f}"
        # Bắt lỗi hoặc timeout khi nén clip té ngã bằng FFmpeg để tự động dự phòng sang ghi MP4 qua OpenCV.
        try:
            subprocess.run([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
                "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}",
                "-r", fps_str, "-i", "pipe:0", "-an", "-c:v", "libx264",
                "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                "-f", "mp4", str(path)
            ], input=b"".join(f.tobytes() for f in frames), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15, check=True)
        except Exception:
            # Bắt lỗi khi ghi tệp video ngã bằng phương án dự phòng OpenCV VideoWriter nhằm tránh làm gián đoạn luồng xử lý sự cố.
            try:
                fourcc = cv2.VideoWriter_fourcc(*'mp4v')  # type: ignore[attr-defined]
                writer = cv2.VideoWriter(str(path), fourcc, fps, (w, h))
                for f in frames:
                    writer.write(f)
                writer.release()
            except Exception as e:
                LOG.error("Không thể ghi file video ngã: %s", e)

    # Đóng gói thông tin ngã, khuôn mặt, âm thanh xác nhận và gửi cảnh báo MQTT.
    def _send_alert(
        self,
        event_id,
        confidence,
        timestamp,
        clip_name,
        clip_path,
        thumb_name=None,
        thumb_path=None,
        cloud_video=None,
        cloud_thumb=None,
        message=None,
        patient_id=None,
        patient_name=None,
        face_sim=None,
        is_patient_matched=False,
        person_role=None,
        unrecovered_floor_sec: float = 0.0,
        immobile_sec: float = 0.0,
        posture_state: str = "FALLEN",
    ):
        if not self.mqtt:
            return
        # Bắt lỗi đóng gói thông tin Face Re-ID, âm thanh và đẩy cảnh báo té ngã lên MQTT để bảo vệ vòng lặp AI.
        try:
            notes_dict = {
                "patient_id": patient_id,
                "patient_name": patient_name,
                "face_similarity": round(float(face_sim), 2) if face_sim else None,
                "is_patient_matched": bool(is_patient_matched),
                "person_role": person_role,
                "sensor_context": self._sensor_context(),
                "vision": {
                    "posture_state": posture_state,
                    "unrecovered_floor_sec": round(float(unrecovered_floor_sec), 1),
                    "immobile_sec": round(float(immobile_sec), 1),
                },
            }
            sources = ["camera", "face_reid"]
            audio = recent_audio_event(getattr(self, "audio_detector", None), timestamp)
            if audio is not None:
                # Tiếng va đập / kêu cứu ngay trước khi xác nhận ngã: nguồn xác nhận độc lập với camera.
                from src.ai.audio.sound_classifier import CLASS_VI_LABELS
                sources.append("audio_ai")
                vi_label = CLASS_VI_LABELS.get(audio.class_name, audio.class_name)
                keyword = getattr(audio, "keyword", None)
                transcript = getattr(audio, "transcript", None)
                audio_url = getattr(audio, "audio_url", None)
                audio_path = getattr(audio, "audio_path", None)
                if not audio_url and getattr(audio, "audio_snapshot", None) is not None and getattr(self, "recorder", None):
                    wav_name = f"{event_id}.wav"
                    wav_path = self.recorder.directory / wav_name
                    if _save_audio_wav(audio.audio_snapshot, wav_path):
                        audio_url = f"/recordings/{wav_name}"
                        audio_path = str(wav_path)
                        audio.audio_url = audio_url
                        audio.audio_path = audio_path
                notes_dict["audio"] = {
                    "class_name": audio.class_name,
                    "vi_label": vi_label,
                    "category": audio.category,
                    "confidence": round(float(audio.confidence), 2),
                    "seconds_before": round(timestamp - audio.timestamp, 1),
                    "keyword": keyword,
                    "transcript": transcript,
                    "audio_url": audio_url,
                }
                evidence_suffix = ""
                if transcript:
                    evidence_suffix = f' (Từ ngữ thu được: "{transcript}")'
                elif keyword:
                    evidence_suffix = f' (Từ khóa: "{keyword}")'
                message = f"{message or 'Phát hiện té ngã (Camera AI)!'} | Âm thanh xác nhận: {vi_label}{evidence_suffix}"
            else:
                audio_url = None
                audio_path = None
            payload = {
                "id": event_id,
                "device_id": os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main")),
                "alert_type": "FALL_DETECTED",
                "alert_level": "CRITICAL",
                "confidence": float(confidence),
                "timestamp": timestamp,
                "message": message or "Phát hiện té ngã (Camera AI)!",
                "thumbnail_url": cloud_thumb or (f"/recordings/{thumb_name}" if thumb_name else None),
                "thumbnail_path": str(thumb_path) if thumb_path else None,
                "video_clip_url": cloud_video or f"/recordings/{clip_name}",
                "clip_path": str(clip_path),
                "sources": sources,
                "notes": json.dumps(notes_dict, ensure_ascii=False),
            }
            if audio_url:
                payload["audio_url"] = audio_url
            if audio_path:
                payload["audio_path"] = audio_path
            if patient_id:
                payload["patient_id"] = patient_id
            if patient_name:
                payload["patient_name"] = patient_name
            self.mqtt.publish_alert(payload)
            LOG.info("Đã gửi cảnh báo té ngã MQTT kèm video & Face Re-ID: %s (Người: %s)", clip_name, patient_name or "Chưa rõ")
            # Không tự hú còi tại Edge; Backend chỉ bật còi sau khi xác nhận té ngã (kèm sinh hiệu hoặc âm thanh).
        except Exception as e:
            LOG.error("Lỗi gửi MQTT cảnh báo té ngã: %s", e)

    # Hủy các tác vụ phát hiện ngã, đồng bộ khuôn mặt và ngắt kết nối MQTT.
    async def close(self):
        for t in (self.task, self.sync_task):
            if t and not t.done():
                t.cancel()
                await asyncio.gather(t, return_exceptions=True)
        if self.mqtt:
            # Bắt mọi lỗi khi ngắt kết nối MQTT lúc tắt bộ phát hiện té ngã để tiến trình đóng dịch vụ hoàn tất sạch.
            try:
                self.mqtt.disconnect()
            except Exception:
                pass


AUDIO_LOST_SEC = 30.0


class CameraAudioDetector:
    """Phân tích âm thanh RTSP camera theo thời gian thực bằng YAMNet (Va đập & Kêu cứu)."""

    # Khởi tạo bộ phát hiện âm thanh camera với cấu hình bật tắt và bộ đếm.
    def __init__(self, camera_driver, fall_detector=None):
        self.camera = camera_driver
        self.fall_detector = fall_detector
        self.enabled = os.getenv("AUDIO_DETECTION_ENABLED", "true").lower() in ("1", "true", "yes")
        self.last_event_time = 0.0
        self.standalone_cooldown_sec = float(os.getenv("AUDIO_STANDALONE_COOLDOWN_SEC", "120"))
        self._standalone_scream_hits: list[float] = []
        self.event_count = 0
        self.last_class: str | None = None
        self.last_category: str | None = None
        self.last_confidence: float | None = None
        # Sự kiện âm thanh gần đây (cả khi bị debounce) để camera dùng xác nhận té ngã.
        self.recent_events: deque = deque(maxlen=20)
        self._last_chunk_at = time.monotonic()
        self._deaf_warned_at = float("-inf")
        self.task = None
        self._proc = None
        self.classifier = None
        # Bắt lỗi nạp mô hình âm thanh YAMNet để đặt classifier thành None, giúp ứng dụng camera tiếp tục chạy không gián đoạn.
        try:
            from src.ai.audio.sound_classifier import SoundClassifier
            thresh = float(os.getenv("YAMNET_CONFIDENCE_THRESHOLD", "0.25"))
            self.classifier = SoundClassifier({"alert_confidence_threshold": thresh})
            self.classifier.load_model()
        except Exception as e:
            LOG.warning("[YAMNet] Không thể nạp SoundClassifier: %s", e)
            self.classifier = None

    # Khởi tạo tác vụ bất đồng bộ chạy vòng lặp phân tích âm thanh camera.
    def start(self):
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._loop())

    @property
    def receiving(self) -> bool:
        """False khi quá AUDIO_LOST_SEC giây không có tiếng nào từ camera (dù hình vẫn chạy)."""
        return time.monotonic() - self._last_chunk_at < AUDIO_LOST_SEC

    def _warn_if_deaf(self, cam) -> None:
        """Ghi log mỗi 5 phút khi camera còn hình mà không gửi tiếng, để lỗi không bị im lặng bỏ qua."""
        now = time.monotonic()
        if self.receiving or now - self._deaf_warned_at < 300 or not cam.is_connected():
            return
        self._deaf_warned_at = now
        LOG.error("[Audio] Camera có hình nhưng KHÔNG gửi âm thanh %.0f giây: không nghe được tiếng kêu cứu. "
                  "Hãy khởi động lại camera.", now - self._last_chunk_at)

    # Vòng lặp bất đồng bộ giám sát và phân loại luồng âm thanh từ camera.
    async def _loop(self):
        import numpy as np
        from src.ai.audio.sound_classifier import CLASS_VI_LABELS

        while True:
            # Bắt CancelledError để thoát vòng lặp âm thanh YAMNet và nghỉ 1 giây thử lại khi đọc hoặc phân loại chunk gặp lỗi.
            try:
                if not self.enabled or not self.classifier:
                    self._last_chunk_at = time.monotonic()  # vừa bật lại thì tính từ lúc bật
                    await asyncio.sleep(1.0)
                    continue

                # Nghe đúng camera đang có hình, giống bộ phát hiện té ngã.
                active_fn = getattr(self.fall_detector, "get_active_driver_fn", None)
                cam = active_fn() if active_fn else self.camera
                pop_fn = getattr(cam, "pop_audio_chunk", None)
                raw = pop_fn() if pop_fn else None
                if not raw:
                    if pop_fn:
                        self._warn_if_deaf(cam)
                    await asyncio.sleep(0.15)
                    continue
                self._last_chunk_at = time.monotonic()

                waveform = np.frombuffer(raw, dtype=np.float32)
                # Toàn bộ luật lọc báo giả nằm trong SoundClassifier.classify_emergency.
                event = await asyncio.to_thread(self.classifier.classify_emergency, waveform)
                if event is not None:
                    # Lưu sẵn đoạn WAV bằng chứng trước khi đưa vào recent_events (phục vụ cả khi đang debounce)
                    if getattr(event, "audio_snapshot", None) is not None and self.fall_detector is not None:
                        rec = getattr(self.fall_detector, "recorder", None)
                        if rec is not None:
                            audio_name = f"audio_{uuid.uuid4().hex[:12]}.wav"
                            audio_path = rec.directory / audio_name
                            if await asyncio.to_thread(_save_audio_wav, event.audio_snapshot, audio_path):
                                event.audio_url = f"/recordings/{audio_name}"
                                event.audio_path = str(audio_path)
                    self.recent_events.append(event)
                    await self._handle_audio_event(event, CLASS_VI_LABELS)
            except asyncio.CancelledError:
                break
            except Exception:
                await asyncio.sleep(1.0)

    # Kết thúc tiến trình con âm thanh một cách an toàn hoặc buộc dừng.
    async def _terminate_proc(self):
        if self._proc and self._proc.returncode is None:
            # Bắt lỗi hoặc timeout 2 giây khi dừng mềm tiến trình con âm thanh để ép buộc kết thúc bằng lệnh kill().
            try:
                self._proc.terminate()
                await asyncio.wait_for(self._proc.wait(), timeout=2.0)
            except Exception:
                # Bắt ngoại lệ khi ép dừng tiến trình con âm thanh bằng kill() phòng trường hợp tiến trình đã tự thoát trước đó.
                try:
                    self._proc.kill()
                except Exception:
                    pass
        self._proc = None

    # Xử lý sự kiện âm thanh phát hiện được: lọc chặt cảnh báo độc lập để tránh spam thông báo giả.
    async def _handle_audio_event(self, event, vi_labels: dict, now: float | None = None):
        now = time.time() if now is None else now
        keyword = getattr(event, "keyword", None)
        transcript = getattr(event, "transcript", None)

        # Tiếng va đập gửi ở chế độ fusion_only (cooldown 15s) để Backend ghép với Đồng hồ/Camera; không ghi DB đơn lẻ.
        if event.category == "IMPACT":
            last_imp = getattr(self, "last_impact_time", 0.0)
            if now - last_imp < 15.0:
                return
            self.last_impact_time = now
            mqtt = getattr(self.fall_detector, "mqtt", None)
            if mqtt:
                vi_desc = vi_labels.get(event.class_name, event.class_name)
                sensor_ctx = (
                    self.fall_detector._sensor_context()
                    if hasattr(self.fall_detector, "_sensor_context")
                    else {"camera_active": bool(getattr(self.fall_detector, "enabled", False)), "audio_active": True}
                )
                try:
                    mqtt.publish_alert({
                        "id": str(uuid.uuid4()),
                        "device_id": os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main")),
                        "alert_type": "ACOUSTIC_IMPACT",
                        "alert_level": "MEDIUM",
                        "fusion_only": True,
                        "confidence": float(event.confidence),
                        "timestamp": now,
                        "message": f"Phát hiện tiếng va đập mạnh: {vi_desc}",
                        "sources": ["yamnet_audio"],
                        "notes": json.dumps({
                            "category": "IMPACT",
                            "class_name": event.class_name,
                            "vi_label": vi_desc,
                            "keyword": keyword,
                            "transcript": transcript,
                            "audio_url": getattr(event, "audio_url", None),
                            "sensor_context": sensor_ctx,
                        }, ensure_ascii=False),
                        **({"audio_url": event.audio_url} if getattr(event, "audio_url", None) else {}),
                        **({"audio_path": event.audio_path} if getattr(event, "audio_path", None) else {}),
                    })
                except Exception as exc:
                    LOG.debug("[YAMNet] Lỗi gửi ACOUSTIC_IMPACT fusion_only: %s", exc)
            return

        # Cảnh báo âm thanh độc lập chỉ phát khi bắt được từ khóa khẩn cấp tiếng Việt HOẶC tiếng hét mạnh lặp >= 2 lần trong 6s
        if not keyword:
            if event.class_name == "Screaming" and float(event.confidence) >= 0.75:
                hits = getattr(self, "_standalone_scream_hits", [])
                hits = [t for t in hits if now - t <= 6.0] + [now]
                self._standalone_scream_hits = hits
                if len(hits) < 2:
                    LOG.info("[YAMNet] Ghi nhận 1 nhịp Screaming (%.2f) vào recent_events, chờ lặp lại trước khi gửi cảnh báo độc lập.", float(event.confidence))
                    return
                self._standalone_scream_hits = []
            else:
                LOG.info("[YAMNet] Giữ %s (%.2f) để đối chiếu té ngã, không gửi thông báo độc lập.", event.class_name, float(event.confidence))
                return

        # Đang có người nằm sàn thì tiếng kêu là bằng chứng xác nhận, không để lần kêu trước đó chặn lại.
        cooldown = 5.0 if getattr(self.fall_detector, "_open_falls", None) else getattr(self, "standalone_cooldown_sec", 120.0)
        if now - self.last_event_time < cooldown:
            return
        self.last_event_time = now
        self.event_count += 1
        self.last_class = event.class_name
        self.last_category = event.category
        self.last_confidence = round(float(event.confidence), 3)

        vi_desc = vi_labels.get(event.class_name, event.class_name)
        cat_label = "Kêu cứu"
        msg = f"Cảnh báo âm thanh ({cat_label}): {vi_desc}"
        if transcript:
            msg += f' — Từ ngữ thu được: "{transcript}"'
        elif keyword:
            msg += f' — Từ khóa: "{keyword}"'
        LOG.warning("[YAMNet] %s", msg)

        event_id = str(uuid.uuid4())
        mqtt = getattr(self.fall_detector, "mqtt", None)
        if mqtt:
            sensor_ctx = (
                self.fall_detector._sensor_context()
                if hasattr(self.fall_detector, "_sensor_context")
                else {"camera_active": bool(getattr(self.fall_detector, "enabled", False)), "audio_active": True}
            )
            payload = {
                "id": event_id,
                "device_id": os.getenv("CAMERA_DEVICE_ID", os.getenv("DEVICE_ID", "camera-main")),
                "alert_type": "ACOUSTIC_DISTRESS",
                "alert_level": "HIGH",
                "confidence": float(event.confidence),
                "timestamp": now,
                "message": msg,
                "sources": ["yamnet_audio"],
                "notes": json.dumps({
                    "category": event.category,
                    "class_name": event.class_name,
                    "vi_label": vi_desc,
                    "keyword": keyword,
                    "transcript": transcript,
                    "audio_url": getattr(event, "audio_url", None),
                    "sensor_context": sensor_ctx,
                    # Không thấy ai thì backend gửi lời nhờ kiểm tra nhẹ nhàng, vì cụ có thể đang ở ngoài khung hình.
                    "person_in_view": self.fall_detector.person_in_view() if hasattr(self.fall_detector, "person_in_view") else None,
                }, ensure_ascii=False),
            }
            if getattr(event, "audio_url", None):
                payload["audio_url"] = event.audio_url
            if getattr(event, "audio_path", None):
                payload["audio_path"] = event.audio_path
            # Kèm ảnh và clip của đúng lúc nghe tiếng kêu để người nhận tự kiểm chứng.
            if hasattr(self.fall_detector, "_attach_evidence"):
                self.fall_detector._attach_evidence(event_id, payload)
            # Bắt lỗi phát cảnh báo âm thanh bất thường qua MQTT để tác vụ lưu clip và ảnh bằng chứng phía sau vẫn chạy.
            try:
                mqtt.publish_alert(payload)
            except Exception as e:
                LOG.error("[YAMNet] Lỗi gửi MQTT alert: %s", e)

    # Hủy tác vụ phân tích âm thanh và kết thúc tiến trình con đang chạy.
    async def close(self):
        if self.task and not self.task.done():
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        await self._terminate_proc()

