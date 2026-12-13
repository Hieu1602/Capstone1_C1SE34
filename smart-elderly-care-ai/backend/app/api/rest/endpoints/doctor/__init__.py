"""doctor package – Endpoint dành cho Bác sĩ gia đình."""

from app.api.rest.endpoints.doctor.doctor import router as doctor_router

__all__ = ["doctor_router"]
