"""care package – Chăm sóc gia đình, nhà ở, thiết bị IoT, sinh hiệu, sự cố, nhắc thuốc, AI & hỗ trợ."""

from app.api.rest.endpoints.care.chatbot import router as chatbot_router
from app.api.rest.endpoints.care.device_groups import router as device_groups_router
from app.api.rest.endpoints.care.devices import router as devices_router
from app.api.rest.endpoints.care.emergency import router as emergency_router
from app.api.rest.endpoints.care.houses import router as houses_router
from app.api.rest.endpoints.care.incidents import router as incidents_router
from app.api.rest.endpoints.care.notification_reads import router as notification_reads_router
from app.api.rest.endpoints.care.patients import router as patients_router
from app.api.rest.endpoints.care.reminders import router as reminders_router
from app.api.rest.endpoints.care.reports import router as reports_router
from app.api.rest.endpoints.care.support import router as support_router
from app.api.rest.endpoints.care.vitals import router as vitals_router

__all__ = [
    "chatbot_router",
    "device_groups_router",
    "devices_router",
    "emergency_router",
    "houses_router",
    "incidents_router",
    "notification_reads_router",
    "patients_router",
    "reminders_router",
    "reports_router",
    "support_router",
    "vitals_router",
]
