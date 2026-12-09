"""
TỔNG QUAN FILE: patient.py (schemas)
- Vai trò: Định nghĩa Pydantic DTO cho Hồ sơ Bệnh án Người cao tuổi (`MedicalCondition`, `PatientMedicalRecordOut/Update`, `ElderlyProfileCreate`, `FaceEnrollResponse`).
- Ai gọi / Nơi sử dụng: Các endpoint `/patients/*`, `/elderly/*` đồng bộ với Mobile App (`PatientMedicalRecordScreen`) và `doctor-web`.
- Luồng dữ liệu: Validate bệnh lý nền, chỉ số cơ thể (chiều cao, cân nặng, BMI, nhóm máu), dị ứng và kết quả đăng ký khuôn mặt AI.
"""

from typing import List, Optional
from pydantic import BaseModel, Field


class MedicalCondition(BaseModel):
    """Schema mô tả một bệnh lý nền kèm mức độ cảnh báo và ghi chú lâm sàng."""
    id: str
    name: str
    severity: str = "warning"  # warning | danger | info
    note: str = ""


class PatientMedicalRecordOut(BaseModel):
    """Schema trả về toàn bộ hồ sơ bệnh án người cao tuổi gồm BMI, bệnh lý nền, dị ứng và bác sĩ phụ trách."""
    id: str
    name: str = ""
    birth_year: str = ""
    age: int = 0
    gender: str = ""
    blood_type: str = ""
    height_cm: int = 0
    weight_kg: int = 0
    bmi: Optional[float] = None
    conditions: List[MedicalCondition] = Field(default_factory=list)
    drug_allergies: str = ""
    food_allergies: str = ""
    dietary_notes: str = ""
    doctor_name: str = ""
    doctor_phone: str = ""
    doctor_specialty: str = ""
    hospital: str = ""
    next_appointment: str = ""
    doctor_avatar_url: Optional[str] = None
    avatar_url: Optional[str] = None
    has_face_enrolled: bool = False


class ElderlyProfileCreate(BaseModel):
    """Schema tạo mới hồ sơ người cao tuổi kèm năm sinh, thể trạng và liên hệ khẩn cấp."""
    full_name: str
    birth_year: Optional[int] = None
    gender: Optional[str] = "Nam"
    blood_type: Optional[str] = None
    height_cm: Optional[int] = None
    weight_kg: Optional[int] = None
    medical_history: Optional[str] = None
    emergency_contact_phone: Optional[str] = None
    avatar_url: Optional[str] = None


class FaceEnrollResponse(BaseModel):
    """Schema phản hồi kết quả đăng ký vector khuôn mặt AI cho người cao tuổi."""
    success: bool
    message: str
    elderly_id: str
    full_name: str
    avatar_url: str
    has_face_enrolled: bool = True


class PatientMedicalRecordUpdate(BaseModel):
    """Schema cập nhật từng phần thông tin thể chất, bệnh lý nền, dị ứng và bác sĩ phụ trách."""
    name: Optional[str] = None
    birth_year: Optional[str] = None
    age: Optional[int] = None
    gender: Optional[str] = None
    blood_type: Optional[str] = None
    height_cm: Optional[int] = None
    weight_kg: Optional[int] = None
    conditions: Optional[List[MedicalCondition]] = None
    drug_allergies: Optional[str] = None
    food_allergies: Optional[str] = None
    dietary_notes: Optional[str] = None
    doctor_name: Optional[str] = None
    doctor_phone: Optional[str] = None
    doctor_specialty: Optional[str] = None
    hospital: Optional[str] = None
    next_appointment: Optional[str] = None
    doctor_avatar_url: Optional[str] = None
