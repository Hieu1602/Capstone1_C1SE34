"""admin package – Endpoint dành cho Cổng Quản trị Hệ thống (Admin Portal)."""

from app.api.rest.endpoints.admin.infrastructure import router as admin_infrastructure_router
from app.api.rest.endpoints.admin.monitoring import router as admin_monitoring_router
from app.api.rest.endpoints.admin.notifications import router as admin_notifications_router
from app.api.rest.endpoints.admin.security import router as admin_security_router
from app.api.rest.endpoints.admin.users import router as admin_users_router

__all__ = [
    "admin_users_router",
    "admin_security_router",
    "admin_monitoring_router",
    "admin_infrastructure_router",
    "admin_notifications_router",
]
