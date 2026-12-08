"""Compatibility alias; canonical implementation lives in app.services.storage.aws_backup_service."""
import sys
from app.services.storage import aws_backup_service as _impl

sys.modules[__name__] = _impl
