"""
TỔNG QUAN FILE: tapo_camera.py (edge/src/services/tapo_camera.py)
- Vai trò: Điểm vào (entry point) và lớp bọc tương thích ngược cho dịch vụ HTTP điều khiển Tapo Camera chạy trên thiết bị Edge.
- Ai gọi: Chạy trực tiếp từ dòng lệnh (`python -m src.services.tapo_camera` trên cổng 8090) hoặc được các module Edge khác import.
- Cách hoạt động: Re-export toàn bộ thành phần thực thi từ gói con `src.services.tapo` (`create_app`, `Recorder`,
  `CameraFallDetector`, `CameraAudioDetector`,...) và khởi chạy server `aiohttp.web` khi thực thi trực tiếp.
"""

import asyncio
import logging

from aiohttp import web

# Nhập và re-export các thành phần xử lý camera, detector AI và web server từ gói con src.services.tapo
from src.services.tapo import (
    AUDIO_FALL_WINDOW_SEC,
    PAGE,
    CameraAudioDetector,
    CameraFallDetector,
    Recorder,
    create_app,
    get_mqtt_client,
    recent_audio_event,
)

LOG = logging.getLogger(__name__)

# Danh sách symbol công khai phục vụ tương thích import cũ từ src.services.tapo_camera
__all__ = [
    "asyncio",
    "LOG",
    "PAGE",
    "Recorder",
    "AUDIO_FALL_WINDOW_SEC",
    "get_mqtt_client",
    "recent_audio_event",
    "CameraFallDetector",
    "CameraAudioDetector",
    "create_app",
]


# Điểm khởi chạy HTTP camera console trên cổng 8090 khi chạy trực tiếp bằng python -m
if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    web.run_app(create_app(), host="0.0.0.0", port=8090, access_log=None, shutdown_timeout=5)
