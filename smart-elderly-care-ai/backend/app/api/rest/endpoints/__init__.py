"""
endpoints package – Cấu trúc API Endpoints phân nhóm theo domain nghiệp vụ:
1. admin/  : Quản trị hệ thống (Users, Security, Monitoring, Infrastructure, System Notifications)
2. auth/   : Xác thực & phiên đăng nhập dùng chung mọi nền tảng
3. camera/ : Điều khiển camera, lưu trữ video & phát HLS
4. doctor/ : Nghiệp vụ Bác sĩ gia đình
5. care/   : Không gian nhà, thiết bị IoT, sinh hiệu, cảnh báo, nhắc thuốc, bệnh án, báo cáo, chatbot & CSKH
"""

from app.api.rest.endpoints import admin, auth, camera as camera_pkg, care, doctor as doctor_pkg

# Re-exports trực tiếp từng module để tương thích gọi ngắn
from app.api.rest.endpoints.admin import (
    infrastructure,
    monitoring,
    notifications,
    security,
    users,
)
from app.api.rest.endpoints.auth import auth as auth_module
from app.api.rest.endpoints.camera import camera, camera_archive, camera_hls
from app.api.rest.endpoints.care import (
    chatbot,
    device_groups,
    devices,
    emergency,
    houses,
    incidents,
    notification_reads,
    patients,
    reminders,
    reports,
    support,
    vitals,
)
from app.api.rest.endpoints.doctor import doctor

system = monitoring

__all__ = [
    "admin",
    "auth",
    "camera_pkg",
    "care",
    "doctor_pkg",
    "auth_module",
    "camera",
    "camera_archive",
    "camera_hls",
    "chatbot",
    "device_groups",
    "devices",
    "doctor",
    "emergency",
    "houses",
    "incidents",
    "notification_reads",
    "patients",
    "reminders",
    "reports",
    "support",
    "vitals",
    "infrastructure",
    "monitoring",
    "notifications",
    "security",
    "users",
    "system",
]
