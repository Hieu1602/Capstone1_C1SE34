"""camera package – Điều khiển camera, lưu trữ video S3 và phát HLS."""

from app.api.rest.endpoints.camera.camera import router as camera_router
from app.api.rest.endpoints.camera.camera_archive import router as camera_archive_router
from app.api.rest.endpoints.camera.camera_hls import router as camera_hls_router

__all__ = ["camera_router", "camera_archive_router", "camera_hls_router"]
