"""
TỔNG QUAN FILE: video_storage.py (services/storage)
- Vai trò: Cung cấp tên bucket và boto3 S3 client dùng chung (cache `@lru_cache`) cho kiểm tra metadata video archive và ký presigned URL phát lại riêng tư.
- Ai gọi / Nơi sử dụng: Các endpoint lưu trữ/phát video camera (`camera_archive.py`, `camera_hls.py`...).
- Luồng dữ liệu: Đọc biến môi trường `VIDEO_S3_BUCKET`/`AWS_*` -> ưu tiên session theo `AWS_PROFILE`, sau đó access key môi trường hoặc IAM role mặc định.
"""
import os
from functools import lru_cache
from typing import Any

import boto3  # type: ignore
from botocore.config import Config  # type: ignore

# Khai báo bí danh kiểu Any để tránh cảnh báo quá tải `boto3.client` từ Pyrefly nhưng vẫn giữ nguyên lệnh gọi runtime.
_boto3_client: Any = boto3.client


def bucket():
    """Trả về tên bucket S3 lưu trữ video sự cố và lưu trữ camera từ biến môi trường `VIDEO_S3_BUCKET`."""
    return os.getenv("VIDEO_S3_BUCKET", "elderly-care-incidents-c1se34")


@lru_cache(maxsize=1)
def client():
    """Khởi tạo và lưu cache một `boto3` S3 client chuẩn SigV4 theo profile AWS, biến môi trường hoặc IAM role."""
    region = os.getenv("VIDEO_S3_REGION", "ap-southeast-2")
    cfg = Config(
        signature_version="s3v4",
        connect_timeout=5,
        read_timeout=10,
        retries={"mode": "standard", "total_max_attempts": 3},
    )
    endpoint_url = os.getenv("AWS_S3_ENDPOINT") or os.getenv("S3_ENDPOINT_URL")
    if endpoint_url and not endpoint_url.startswith("http"):
        endpoint_url = f"https://{endpoint_url}"

    # 1. Thử dùng profile AWS (mặc định elderly-care theo cấu hình camera)
    profile = os.getenv("AWS_PROFILE") or os.getenv("VIDEO_AWS_PROFILE") or "elderly-care"
    # Thử khởi tạo S3 client bằng AWS profile cấu hình trước, bỏ qua nếu không có profile để rơi về khóa môi trường.
    try:
        session = boto3.Session(profile_name=profile)
        if session.get_credentials():
            return session.client("s3", region_name=region, endpoint_url=endpoint_url, config=cfg)
    except Exception:
        pass

    # 2. Thử dùng credentials từ biến môi trường nếu có
    access_key = os.getenv("AWS_ACCESS_KEY_ID")
    secret_key = os.getenv("AWS_SECRET_ACCESS_KEY")
    session_token = os.getenv("AWS_SESSION_TOKEN")
    if access_key and secret_key:
        return _boto3_client(
            "s3",
            region_name=region,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            aws_session_token=session_token,
            endpoint_url=endpoint_url,
            config=cfg,
        )

    # 3. Chuỗi xác thực mặc định của boto3 (IAM role / default profile)
    return _boto3_client("s3", region_name=region, endpoint_url=endpoint_url, config=cfg)
