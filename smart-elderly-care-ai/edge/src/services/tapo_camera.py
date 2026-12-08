"""HTTP camera service: MJPEG/JPEG, MP4 và pytapo; chạy bằng python -m."""

import asyncio
import logging

from aiohttp import web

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


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    web.run_app(create_app(), host="0.0.0.0", port=8090, access_log=None, shutdown_timeout=5)
