"""Compatibility alias; canonical implementation lives in app.services.storage.aws_backup_service."""
# TỔNG QUAN FILE: Alias giữ tương thích cho các đường dẫn import cũ `app.services.aws_backup_service`.
# - Mã nguồn thực tế nằm ở: `backend/app/services/storage/aws_backup_service.py`.
# - File này re-export tường minh các thành phần công khai để IDE đọc hiểu kiểu tĩnh, đồng thời
#   ánh xạ module sang bản gốc lúc chạy (`sys.modules[__name__] = _impl`).
import importlib
import sys
# Re-export tường minh để bộ kiểm tra kiểu tĩnh (Pyrefly/Pylance) nhận diện thuộc tính
from app.services.storage.aws_backup_service import (
    BACKUP_TABLES,
    SCHEDULE_REDIS_KEY,
    AWSBackupService,
    aws_backup_service,
)

# Lấy đúng module object thay vì instance AWSBackupService bị shadow trong storage/__init__.py
_impl = importlib.import_module("app.services.storage.aws_backup_service")

__all__ = [
    "BACKUP_TABLES",
    "SCHEDULE_REDIS_KEY",
    "AWSBackupService",
    "aws_backup_service",
]

sys.modules[__name__] = _impl
