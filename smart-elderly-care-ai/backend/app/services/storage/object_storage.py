"""
object_storage.py
Upload clip 5s / ảnh lên Cloud Object Storage (MinIO / AWS S3).
"""

import io
import logging
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)


class ObjectStorageService:
    """
    MinIO / S3 compatible object storage client.

    Usage:
        storage = ObjectStorageService()
        url = storage.upload_file(file_path, object_name)
    """

    # Khởi tạo cấu hình kết nối MinIO hoặc S3 từ thiết lập hệ thống.
    def __init__(self):
        from app.core.config import settings
        self.endpoint   = settings.MINIO_ENDPOINT
        self.access_key = settings.MINIO_ACCESS_KEY
        self.secret_key = settings.MINIO_SECRET_KEY
        self.bucket     = settings.MINIO_BUCKET_INCIDENTS
        self.secure     = settings.MINIO_SECURE
        self.region     = getattr(settings, "MINIO_REGION", "")
        self._client    = None

    # Tạo đường dẫn URL công khai cho tệp lưu trữ trên S3 hoặc MinIO.
    def _get_url(self, object_name: str) -> str:
        scheme = "https" if self.secure else "http"
        if "amazonaws.com" in self.endpoint:
            return f"{scheme}://{self.bucket}.{self.endpoint}/{object_name}"
        return f"{scheme}://{self.endpoint}/{self.bucket}/{object_name}"

    def initialize(self) -> None:
        """Khởi tạo Storage client (MinIO hoặc AWS S3) và đảm bảo bucket tồn tại."""
        try:
            from minio import Minio  # type: ignore
            kwargs = {
                "endpoint": self.endpoint,
                "access_key": self.access_key,
                "secret_key": self.secret_key,
                "secure": self.secure,
            }
            if self.region:
                kwargs["region"] = self.region
            self._client = Minio(**kwargs)
            if not self._client.bucket_exists(self.bucket):
                self._client.make_bucket(self.bucket)
                logger.info("[Storage] Bucket tạo mới: %s", self.bucket)
            logger.info("[Storage] Storage initialized: %s (bucket: %s)", self.endpoint, self.bucket)
        except ImportError:
            logger.warning("[Storage] minio-py chưa cài. Storage disabled.")
        except Exception as exc:  # noqa: BLE001
            logger.error("[Storage] Khởi tạo thất bại: %s", exc)

    def upload_file(
        self,
        file_path: str,
        object_name: Optional[str] = None,
        content_type: str = "video/mp4",
    ) -> Optional[str]:
        """
        Upload file lên MinIO bucket.

        Args:
            file_path: Đường dẫn file local
            object_name: Tên object trong bucket (mặc định là tên file)
            content_type: MIME type

        Returns:
            Public URL của object, hoặc None nếu lỗi
        """
        if self._client is None:
            self.initialize()
        if self._client is None:
            return None

        path = Path(file_path)
        if not path.exists():
            logger.error("[Storage] File không tồn tại: %s", file_path)
            return None

        obj_name = object_name or path.name

        try:
            self._client.fput_object(
                self.bucket,
                obj_name,
                file_path,
                content_type=content_type,
            )
            url = self._get_url(obj_name)
            logger.info("[Storage] Đã upload: %s → %s", file_path, url)
            return url
        except Exception as exc:  # noqa: BLE001
            logger.error("[Storage] Upload thất bại: %s", exc)
            return None

    def upload_bytes(
        self,
        data: bytes,
        object_name: str,
        content_type: str = "image/jpeg",
    ) -> Optional[str]:
        """
        Upload bytes trực tiếp (ảnh thumbnail từ memory).

        Returns:
            Public URL của object, hoặc None nếu lỗi
        """
        if self._client is None:
            self.initialize()
        if self._client is None:
            return None

        try:
            self._client.put_object(
                self.bucket,
                object_name,
                io.BytesIO(data),
                length=len(data),
                content_type=content_type,
            )
            url = self._get_url(object_name)
            return url
        except Exception as exc:  # noqa: BLE001
            logger.error("[Storage] Upload bytes thất bại: %s", exc)
            return None

    def get_presigned_url(
        self,
        object_name: str,
        expires_seconds: int = 3600,
    ) -> Optional[str]:
        """Tạo presigned URL tạm thời cho download."""
        if self._client is None:
            self.initialize()
        if self._client is None:
            return None

        from datetime import timedelta

        try:
            url = self._client.presigned_get_object(
                self.bucket, object_name,
                expires=timedelta(seconds=expires_seconds),
            )
            return url
        except Exception as exc:  # noqa: BLE001
            logger.error("[Storage] Presigned URL thất bại: %s", exc)
            return None


object_storage = ObjectStorageService()

