"""
TỔNG QUAN FILE: api.py (backend/app/api/rest/api.py)
- Vai trò: Bộ định tuyến trung tâm (Master Router) gom toàn bộ các nhóm API REST dưới tiền tố `/api/v1`
  của hệ thống Smart Elderly Care AI.
- Ai gọi: Được `app.main` gắn vào ứng dụng FastAPI ngay khi khởi động server.
- Cấu trúc nhóm route:
  1. Camera & Lưu trữ Video (`/camera`, `/camera/archive`).
  2. Cổng Quản trị Web Admin (`/users`, `/security`, `/system`, `/admin/*`).
  3. Xác thực, Bác sĩ & Chăm sóc Gia đình (`/auth`, `/houses`, `/devices`, `/vitals`, `/incidents`, `/doctor`, `/chatbot`,...).
"""

from fastapi import APIRouter

from app.api.rest.endpoints.admin.infrastructure import router as admin_infrastructure_router
from app.api.rest.endpoints.admin.monitoring import router as admin_monitoring_router
from app.api.rest.endpoints.admin.notifications import router as admin_notifications_router
from app.api.rest.endpoints.admin.security import router as admin_security_router
from app.api.rest.endpoints.admin.users import router as admin_users_router
from app.api.rest.endpoints.auth.auth import router as auth_router
from app.api.rest.endpoints.camera.camera import router as camera_router
from app.api.rest.endpoints.camera.camera_archive import router as camera_archive_router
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
from app.api.rest.endpoints.doctor.doctor import router as doctor_router

api_router = APIRouter()

# Camera & Lưu trữ Video
api_router.include_router(camera_router, prefix="/camera", tags=["Camera"])
api_router.include_router(camera_archive_router, prefix="/camera/archive", tags=["Camera"])

# ------------------------------------------------------------------------------
# 1. CỔNG QUẢN TRỊ HỆ THỐNG (ADMIN)
# ------------------------------------------------------------------------------
api_router.include_router(admin_users_router,          prefix="/users",                tags=["[WEB ADMIN] 1. Quản lý người dùng"])
api_router.include_router(admin_users_router,          prefix="/admin/users",          tags=["[WEB ADMIN] 1. Quản lý người dùng (Alias)"])

api_router.include_router(admin_security_router,       prefix="/security",             tags=["[WEB ADMIN] 2. Quản lý bảo mật hệ thống"])
api_router.include_router(admin_security_router,       prefix="/admin/security",       tags=["[WEB ADMIN] 2. Quản lý bảo mật hệ thống (Alias)"])

api_router.include_router(admin_monitoring_router,     prefix="/system",               tags=["[WEB ADMIN] 3. Giám sát hoạt động hệ thống"])
api_router.include_router(admin_monitoring_router,     prefix="/admin/monitoring",     tags=["[WEB ADMIN] 3. Giám sát hoạt động hệ thống (Alias)"])

api_router.include_router(admin_infrastructure_router, prefix="/system",               tags=["[WEB ADMIN] 4. Quản lý hạ tầng"])
api_router.include_router(admin_infrastructure_router, prefix="/admin/infrastructure", tags=["[WEB ADMIN] 4. Quản lý hạ tầng (Alias)"])

api_router.include_router(admin_notifications_router,  prefix="/admin/notifications",  tags=["[WEB ADMIN] 5. Quản lý thông báo toàn hệ thống"])
api_router.include_router(admin_notifications_router,  prefix="/system-notifications", tags=["[WEB ADMIN] 5. Quản lý thông báo toàn hệ thống (Alias)"])

# ------------------------------------------------------------------------------
# 2. XÁC THỰC, BÁC SĨ & CHĂM SÓC GIA ĐÌNH (AUTH / DOCTOR / CARE)
# ------------------------------------------------------------------------------
api_router.include_router(auth_router,               prefix="/auth",               tags=["[MOBILE APP] Xác thực & Tài khoản"])
api_router.include_router(houses_router,             prefix="/houses",             tags=["[MOBILE APP] Không gian nhà & Gia đình"])
api_router.include_router(houses_router,             prefix="/households",         tags=["[MOBILE APP] Không gian nhà & Gia đình (Households Alias)"])
api_router.include_router(device_groups_router,      prefix="/device-groups",      tags=["[MOBILE APP] Phân vùng & Phòng"])
api_router.include_router(devices_router,            prefix="/devices",            tags=["[MOBILE APP] Thiết bị IoT & Camera AI"])
api_router.include_router(vitals_router,             prefix="/vitals",             tags=["[MOBILE APP] Sinh hiệu thời gian thực"])
api_router.include_router(incidents_router,          prefix="/incidents",          tags=["[MOBILE APP] Cảnh báo khẩn cấp & Té ngã"])
api_router.include_router(incidents_router,          prefix="/notifications",      tags=["[MOBILE APP] Cảnh báo (Notifications Alias)"])
api_router.include_router(notification_reads_router, prefix="/notification-reads", tags=["[MOBILE APP] Trạng thái đã đọc thông báo"])
api_router.include_router(reminders_router,          prefix="/reminders",          tags=["[MOBILE APP] Nhắc nhở uống thuốc"])
api_router.include_router(reminders_router,          prefix="/mobile/reminders",   tags=["[MOBILE APP] Nhắc nhở uống thuốc (Mobile Alias)"])
api_router.include_router(patients_router,           prefix="/patients",           tags=["[MOBILE APP] Hồ sơ bệnh án người cao tuổi"])
api_router.include_router(doctor_router,             prefix="/doctor",             tags=["[MOBILE APP] Bác sĩ gia đình"])
api_router.include_router(reports_router,            prefix="/reports",            tags=["[MOBILE APP] Báo cáo sức khỏe tổng hợp"])
api_router.include_router(chatbot_router,            prefix="/chatbot",            tags=["[MOBILE APP] Trợ lý AI Y khoa (RAG)"])
api_router.include_router(emergency_router,          prefix="/emergency",          tags=["[MOBILE APP] Phát tín hiệu SOS khẩn cấp"])
api_router.include_router(emergency_router,          prefix="/mobile/emergency",   tags=["[MOBILE APP] Phát tín hiệu SOS khẩn cấp (Alias)"])
api_router.include_router(support_router,            prefix="/support",            tags=["[MOBILE APP] CSKH 24/7 & Hướng dẫn sử dụng"])
