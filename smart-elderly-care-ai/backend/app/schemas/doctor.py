"""
TỔNG QUAN FILE: doctor.py (backend/app/schemas/doctor.py)
- Vai trò: Định nghĩa các Pydantic Schema (khuôn dữ liệu vào/ra có kiểm tra hợp lệ) cho phân hệ Bác sĩ Gia đình:
  thẻ tóm tắt & hồ sơ chi tiết bệnh nhân, đơn thuốc đơn/đa thuốc, cập nhật bệnh án, thống kê sinh hiệu và ngưỡng cảnh báo.
- Nơi sử dụng: Các endpoint trong `endpoints/doctor/doctor.py` và `crud_doctor.py` để FastAPI kiểm tra request và format response JSON.
- Lưu ý cho người mới: Các lớp `*Create`/`*Update` dùng cho dữ liệu client gửi lên (có rule validate như ngưỡng HR/SpO2),
  còn các lớp không hậu tố (`DoctorPatientCard`, `PrescriptionItem`,...) dùng làm cấu trúc JSON trả về.
"""

from datetime import datetime
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field
from app.schemas.patient import MedicalCondition


class DoctorPatientCard(BaseModel):
    """
    Schema trả về dữ liệu tóm tắt của một bệnh nhân cao tuổi trên danh sách bệnh nhân của Bác sĩ.
    Bao gồm thông tin định danh cơ bản, căn nhà, thiết bị đeo và các chỉ số sinh hiệu mới nhất.
    """
    # Thông tin định danh cơ bản của người cao tuổi và căn nhà trực thuộc
    id: str
    name: str
    birth_year: Optional[int] = None
    age: Optional[int] = None
    gender: Optional[str] = None
    house_id: str
    house_name: str = ""
    house_address: Optional[str] = None
    medical_history: Optional[str] = None
    emergency_contact_phone: Optional[str] = None
    avatar_url: Optional[str] = None
    has_face_enrolled: bool = False
    # Trạng thái thiết bị đeo gắn kèm và các chỉ số sinh hiệu mới nhất
    device_id: Optional[str] = None
    device_name: Optional[str] = None
    is_online: bool = False
    battery_level: Optional[int] = None
    heart_rate: Optional[int] = None
    spo2: Optional[int] = None
    skin_temp_max: Optional[float] = None
    blood_pressure: Optional[str] = None
    blood_type: Optional[str] = None
    bmi: Optional[float] = None
    health_status: str = "NORMAL"  # NORMAL | WARNING | DANGER
    last_updated: Optional[str] = None


class DoctorPatientDetail(DoctorPatientCard):
    """
    Schema hồ sơ y tế chi tiết của bệnh nhân (kế thừa từ `DoctorPatientCard`),
    bổ sung bệnh lý nền, dị ứng, nhân trắc học, vận động thời gian thực và 3 ngưỡng cảnh báo cá nhân hóa.
    """
    # Danh sách bệnh lý nền, dị ứng, nhân trắc học và ghi chú chuyên môn
    conditions: List[MedicalCondition] = Field(default_factory=list)
    drug_allergies: Optional[str] = None
    food_allergies: Optional[str] = None
    dietary_notes: Optional[str] = None
    doctor_notes: Optional[str] = None
    blood_type: Optional[str] = None
    height_cm: Optional[int] = None
    weight_kg: Optional[int] = None
    bmi: Optional[float] = None
    next_appointment: Optional[str] = None
    prescriptions_count: int = 0
    # Dữ liệu vận động realtime từ vòng đeo (cache Redis) – đồng bộ với App Người nhà
    steps: Optional[int] = None
    activity_state: Optional[str] = None
    # Ngưỡng cảnh báo cá nhân hóa hiện hành dùng để đồng bộ với Mobile App và Edge
    hr_threshold_low: Optional[int] = 50
    hr_threshold_high: Optional[int] = 120
    spo2_threshold_low: Optional[int] = 90
    hr_critical_margin_low: Optional[int] = 5
    hr_critical_margin_high: Optional[int] = 20


class PrescriptionItem(BaseModel):
    """
    Schema biểu diễn một mục thuốc trong đơn thuốc trả về cho Bác sĩ và Gia đình.
    Bao gồm tên thuốc, liều dùng, khung giờ nhắc uống trong ngày và cờ bật/tắt nhắc loa thiết bị Edge.
    """
    # Thông tin thuốc, liều lượng, lịch uống trong ngày và trạng thái nhắc loa Edge
    id: str
    patient_id: str
    medication_name: str
    dosage: str
    quantity: Optional[str] = None
    frequency: str = "Hàng ngày"
    schedule_times: List[str] = Field(default_factory=list)
    instructions: str = ""
    doctor_name: Optional[str] = None
    diagnosis: Optional[str] = "Đơn thuốc điều trị"
    general_notes: Optional[str] = None
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    status: str = "ACTIVE"
    enable_speaker_reminder: bool = True
    created_at: Optional[str] = None
    # True nếu đơn do người nhà tự thêm (dữ liệu cũ) – không phải chỉ định của bác sĩ
    is_family_added: bool = False


class PrescriptionCreate(BaseModel):
    """Schema dữ liệu đầu vào khi bác sĩ tạo một mục đơn thuốc mới."""
    medication_name: str
    dosage: str
    quantity: Optional[str] = None
    frequency: Optional[str] = "Hàng ngày"
    schedule_times: Optional[List[str]] = None
    instructions: Optional[str] = None
    diagnosis: Optional[str] = "Đơn thuốc điều trị"
    general_notes: Optional[str] = None
    start_date: Optional[datetime] = None
    end_date: Optional[datetime] = None
    enable_speaker_reminder: bool = True


class PrescriptionUpdate(BaseModel):
    """Schema dữ liệu đầu vào khi cập nhật một mục đơn thuốc (mọi trường đều tùy chọn)."""
    medication_name: Optional[str] = None
    dosage: Optional[str] = None
    quantity: Optional[str] = None
    frequency: Optional[str] = None
    schedule_times: Optional[List[str]] = None
    instructions: Optional[str] = None
    diagnosis: Optional[str] = None
    general_notes: Optional[str] = None
    start_date: Optional[datetime] = None
    end_date: Optional[datetime] = None
    status: Optional[str] = None
    enable_speaker_reminder: Optional[bool] = None


class MedicationItemCreate(BaseModel):
    """Schema mô tả từng loại thuốc thành phần nằm trong một toa thuốc kê hàng loạt."""
    medication_name: str
    quantity: Optional[str] = None
    dosage: str
    frequency: Optional[str] = "Hàng ngày"
    schedule_times: Optional[List[str]] = Field(default_factory=list)
    instructions: Optional[str] = None


class BatchPrescriptionCreate(BaseModel):
    """Schema đầu vào cho API kê cùng lúc một toa gồm nhiều loại thuốc (`medications`)."""
    diagnosis: Optional[str] = None
    general_notes: Optional[str] = None
    enable_speaker_reminder: bool = True
    start_date: Optional[datetime] = None
    end_date: Optional[datetime] = None
    medications: List[MedicationItemCreate]


class DoctorMedicalRecordUpdate(BaseModel):
    """Schema đầu vào để bác sĩ cập nhật ghi chú chuyên môn, bệnh lý nền, dị ứng và chỉ số cơ thể của bệnh nhân."""
    doctor_notes: Optional[str] = None
    next_appointment: Optional[str] = None
    conditions: Optional[List[MedicalCondition]] = None
    drug_allergies: Optional[str] = None
    food_allergies: Optional[str] = None
    dietary_notes: Optional[str] = None
    blood_type: Optional[str] = None
    height_cm: Optional[int] = None
    weight_kg: Optional[int] = None


class DoctorVitalsAnalytics(BaseModel):
    """Schema trả về kết quả phân tích chuỗi thời gian nhịp tim, SpO2 và xu hướng theo ngày từ TimescaleDB."""
    patient_id: str
    patient_name: str
    days: int = 7
    avg_heart_rate: Optional[float] = None
    min_heart_rate: Optional[int] = None
    max_heart_rate: Optional[int] = None
    avg_spo2: Optional[float] = None
    min_spo2: Optional[int] = None
    avg_skin_temp: Optional[float] = None
    hr_stability_score: Optional[int] = None
    spo2_drops_count: Optional[int] = None
    daily_trends: List[Dict[str, Any]] = Field(default_factory=list)


class ThresholdsUpdate(BaseModel):
    """
    Schema đầu vào để bác sĩ cập nhật ngưỡng cảnh báo an toàn (chỉ các trường khác None mới được ghi đè).
    Giới hạn lâm sàng: nhịp tim cao 90..160 bpm, nhịp tim thấp 40..80 bpm, SpO2 thấp 85..98%.
    """
    # Giới hạn validate an toàn lâm sàng: HR cao 90-160, HR thấp 40-80, SpO2 thấp 85-98
    hr_threshold_high: Optional[int] = Field(None, ge=90, le=160)
    hr_threshold_low: Optional[int] = Field(None, ge=40, le=80)
    hr_critical_margin_high: Optional[int] = Field(None, ge=5, le=40)
    hr_critical_margin_low: Optional[int] = Field(None, ge=5, le=40)
    spo2_threshold_low: Optional[int] = Field(None, ge=85, le=98)


