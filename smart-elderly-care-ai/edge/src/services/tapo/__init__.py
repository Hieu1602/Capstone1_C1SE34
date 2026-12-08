"""tapo package – Dịch vụ camera Tapo (templates, recorder, detectors, aiohttp app)."""

from src.services.tapo.app import create_app
from src.services.tapo.detectors import (
    AUDIO_FALL_WINDOW_SEC,
    CameraAudioDetector,
    CameraFallDetector,
    get_mqtt_client,
    recent_audio_event,
)
from src.services.tapo.recorder import Recorder
from src.services.tapo.templates import PAGE

__all__ = [
    "PAGE",
    "Recorder",
    "AUDIO_FALL_WINDOW_SEC",
    "get_mqtt_client",
    "recent_audio_event",
    "CameraFallDetector",
    "CameraAudioDetector",
    "create_app",
]
