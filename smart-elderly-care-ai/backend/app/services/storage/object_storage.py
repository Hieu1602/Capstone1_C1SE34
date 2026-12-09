"""
TỔNG QUAN FILE: object_storage.py (services/storage)
- Vai trò: Dịch vụ upload video clip 5 giây, ảnh thumbnail hoặc byte stream lên AWS S3 / Object Storage và tạo URL ký sẵn (presigned URL).
- Ai gọi / Nơi sử dụng: `mqtt_handlers.py` và các endpoint cần lưu/truy xuất tệp media sự cố trên S3.
- Luồng dữ liệu: Đọc cấu hình S3 từ `settings` -> khởi tạo `boto3` client qua `initialize()` -> thực thi `upload_file`, `upload_bytes` (mã hóa AES256) hoặc `get_presigned_url`.
"""

import logging
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)


class ObjectStorageService:
    """
    Client lưu trữ đối tượng trên AWS S3 (sử dụng boto3).

    Usage:
        storage = ObjectStorageService()
        url = storage.upload_file(file_path, object_name)
    """

    def __init__(self):
        """Nạp cấu hình S3 (`endpoint`, `access_key`, `secret_key`, `bucket`, `region`) từ đối tượng `settings`."""
        from app.core.config import settings
        self.endpoint   = settings.AWS_S3_ENDPOINT
        self.access_key = settings.AWS_ACCESS_KEY_ID
        self.secret_key = settings.AWS_SECRET_ACCESS_KEY
        self.bucket     = settings.AWS_S3_BUCKET_INCIDENTS
        self.secure     = settings.AWS_S3_SECURE
        self.region     = getattr(settings, "AWS_REGION", "ap-southeast-2")
        self._client    = None

    def _get_url(self, object_name: str) -> str:
        """Tạo URL công khai tới đối tượng `object_name` theo cấu hình S3 AWS chuẩn hoặc endpoint tùy chỉnh (MinIO)."""
        scheme = "https" if self.secure else "http"
        if self.endpoint:
            ep = self.endpoint.removeprefix("https://").removeprefix("http://")
            if "amazonaws.com" in ep:
                return f"{scheme}://{self.bucket}.{ep}/{object_name}"
            return f"{scheme}://{ep}/{self.bucket}/{object_name}"
        region_part = f".{self.region}" if self.region else ""
        return f"https://{self.bucket}.s3{region_part}.amazonaws.com/{object_name}"

    def initialize(self) -> None:
        """Khởi tạo `boto3.client('s3')` dựa trên endpoint và khóa truy cập đã cấu hình."""
        # Khởi tạo boto3 S3 client kèm endpoint và thông tin xác thực, ghi log lỗi nếu thiếu thư viện hoặc cấu hình sai.
        try:
            import boto3

            kwargs = {"region_name": self.region or "ap-southeast-2"}
            if self.endpoint:
                ep = self.endpoint
                if not ep.startswith("http"):
                    ep = f"{'https' if self.secure else 'http'}://{ep}"
                kwargs["endpoint_url"] = ep
            if self.access_key and self.secret_key:
                kwargs["aws_access_key_id"] = self.access_key
                kwargs["aws_secret_access_key"] = self.secret_key
            self._client = boto3.client("s3", **kwargs)
            logger.info("[Storage] AWS S3 initialized (bucket: %s)", self.bucket)
        except Exception as exc:  # noqa: BLE001
            logger.error("[Storage] Khởi tạo S3 thất bại: %s", exc)

    def upload_file(
        self,
        file_path: str,
        object_name: Optional[str] = None,
        content_type: str = "video/mp4",
    ) -> Optional[str]:
        """Tải một tệp từ đường dẫn local `file_path` lên bucket S3 kèm mã hóa AES256.

        Tham số:
            file_path: Đường dẫn file trên ổ đĩa backend.
            object_name: Tên key lưu trên bucket (mặc định dùng tên file gốc).
            content_type: Chuỗi MIME type của file (`"video/mp4"`, `"image/jpeg"`...).
        Trả về:
            URL công khai của file vừa upload hoặc `None` nếu thất bại/không tồn tại.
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

        # Tải tệp từ ổ đĩa lên S3 với mã hóa AES-256, ghi log lỗi và trả None nếu upload thất bại.
        try:
            self._client.upload_file(
                file_path,
                self.bucket,
                obj_name,
                ExtraArgs={"ContentType": content_type, "ServerSideEncryption": "AES256"},
            )
            url = self._get_url(obj_name)
            logger.info("[Storage] Đã upload: %s -> %s", file_path, url)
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
        Upload bytes trực tiếp (ảnh thumbnail từ memory) lên AWS S3.

        Returns:
            URL của object, hoặc None nếu lỗi
        """
        if self._client is None:
            self.initialize()
        if self._client is None:
            return None

        # Đẩy trực tiếp dữ liệu bytes như ảnh thumbnail lên S3 mã hóa AES-256, trả None nếu gặp lỗi kết nối.
        try:
            self._client.put_object(
                Bucket=self.bucket,
                Key=object_name,
                Body=data,
                ContentType=content_type,
                ServerSideEncryption="AES256",
            )
            return self._get_url(object_name)
        except Exception as exc:  # noqa: BLE001
            logger.error("[Storage] Upload bytes thất bại: %s", exc)
            return None

    def get_presigned_url(
        self,
        object_name: str,
        expires_seconds: int = 3600,
    ) -> Optional[str]:
        """Tạo presigned URL tạm thời cho download từ AWS S3."""
        if self._client is None:
            self.initialize()
        if self._client is None:
            return None

        # Tạo presigned URL có thời hạn để tải tệp riêng tư từ S3, ghi log lỗi và trả None nếu ký URL thất bại.
        try:
            return self._client.generate_presigned_url(
                "get_object",
                Params={"Bucket": self.bucket, "Key": object_name},
                ExpiresIn=expires_seconds,
            )
        except Exception as exc:  # noqa: BLE001
            logger.error("[Storage] Presigned URL thất bại: %s", exc)
            return None


object_storage = ObjectStorageService()
