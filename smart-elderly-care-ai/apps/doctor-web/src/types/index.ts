// src/types/index.ts
// Các kiểu dữ liệu cốt lõi cho Doctor Web Portal

// Thông tin tài khoản bác sĩ đang đăng nhập kèm chứng chỉ hành nghề (CCHN)
export interface DoctorUser {
  id: string;
  phone: string;
  full_name: string;
  role: 'doctor';
  avatar_url?: string;
  specialty?: string;
  workplace?: string;
  cchn_number?: string;
}

// Trạng thái sức khỏe tổng hợp và thẻ tóm tắt bệnh nhân trên danh sách bác sĩ
export type HealthStatus = 'NORMAL' | 'WARNING' | 'DANGER' | string;

export interface DoctorPatientCard {
  id: string;
  name: string;
  birth_year?: number;
  age: number;
  gender: string;
  avatar_url?: string | null;
  house_id: string;
  house_name: string;
  house_address?: string;
  medical_history?: string;
  emergency_contact_phone?: string;
  device_id?: string;
  is_online?: boolean;
  battery_level?: number;
  heart_rate?: number;
  spo2?: number;
  skin_temp_max?: number;
  blood_pressure?: string;
  blood_type?: string;
  health_status: HealthStatus;
  last_updated?: string;
}

// Bệnh lý nền, đơn thuốc hiện hành và payload kê đơn hàng loạt đồng bộ nhắc loa Edge
export interface ConditionItem {
  id: string;
  name: string;
  severity: 'danger' | 'warning' | 'info';
  note: string;
}

export interface PrescriptionItem {
  id: string;
  patient_id: string;
  medication_name: string;
  dosage: string;
  quantity?: string;
  frequency: string;
  schedule_times: string[];
  instructions: string;
  doctor_name: string;
  enable_speaker_reminder: boolean;
  created_at?: string;
  start_date?: string;
  end_date?: string;
  diagnosis?: string;
  /** Đơn do người nhà tự nhập trước khi khóa quyền – không phải chỉ định của bác sĩ */
  is_family_added?: boolean;
}

export interface BatchPrescriptionPayload {
  diagnosis: string;
  general_notes?: string;
  enable_speaker_reminder: boolean;
  start_date?: string;
  end_date?: string;
  medications: Array<{
    medication_name: string;
    dosage: string;
    quantity: string;
    frequency: string;
    schedule_times: string[];
    instructions: string;
  }>;
}

// Hồ sơ bệnh án chi tiết gồm chỉ số sinh hiệu, dị ứng, dinh dưỡng và ngưỡng cảnh báo
export interface DoctorPatientDetail {
  id: string;
  name?: string;
  age?: number;
  gender?: string;
  blood_type?: string;
  bmi?: number;
  avatar_url?: string;
  house_name?: string;
  house_address?: string;
  heart_rate?: number;
  spo2?: number;
  blood_pressure?: string;
  skin_temp_max?: number;
  is_online?: boolean;
  health_status?: HealthStatus;
  doctor_notes?: string;
  next_appointment?: string;
  drug_allergies?: string;
  food_allergies?: string;
  dietary_notes?: string;
  conditions?: ConditionItem[];
  prescriptions?: PrescriptionItem[];
  hr_threshold_low?: number;
  hr_threshold_high?: number;
  hr_critical_margin_low?: number;
  hr_critical_margin_high?: number;
  spo2_threshold_low?: number;
}

// Thông tin lịch khám, loại thao tác và nhật ký lịch sử thay đổi từng trường
export interface AppointmentItem {
  id: string;
  doctor_id?: string;
  doctor_name?: string;
  patient_id: string;
  patient_name: string;
  patient_avatar_url?: string | null;
  house_id?: string;
  visit_type?: 'CLINIC' | 'HOME' | 'HOME_VISIT' | 'TELEHEALTH' | string;
  scheduled_at: string;
  duration_minutes?: number;
  exam_type?: string;
  location?: string;
  status: 'UPCOMING' | 'CONFIRMED' | 'COMPLETED' | 'CANCELLED' | string;
  clinical_notes?: string;
  instructions?: string;
  cancellation_reason?: string;
  recurrence_pattern?: 'NONE' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | string;
  recurrence_occurrences?: number;
  enable_speaker_reminder?: boolean;
  created_by?: string | null;
  created_appointments?: AppointmentItem[] | null;
  created_at?: string;
  updated_at?: string;
  /** Thao tác gần nhất (ai, lúc nào) – có trong API danh sách */
  last_event?: AppointmentEvent | null;
}

export type AppointmentEventAction =
  | 'CREATED'
  | 'REQUESTED'
  | 'RESCHEDULED'
  | 'UPDATED'
  | 'CONFIRMED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'DELETED';

export interface AppointmentEvent {
  id: string;
  appointment_id: string;
  action: AppointmentEventAction | string;
  actor_id?: string | null;
  actor_name?: string | null;
  actor_role?: string | null;
  /** { field: [giá trị cũ, giá trị mới] } */
  changes?: Record<string, [unknown, unknown]> | null;
  note?: string | null;
  created_at: string;
}

// Chuỗi dữ liệu phân tích xu hướng sinh hiệu theo giờ, ngày và điểm ổn định nhịp tim
export interface TrendHourlyItem {
  time: string;
  heart_rate?: number;
  spo2?: number;
  bp?: string;
  skin_temp?: number;
}

export interface TrendItem {
  date: string;
  avg_heart_rate: number;
  avg_spo2: number;
  min_spo2?: number;
  min_heart_rate?: number;
  max_heart_rate?: number;
  avg_skin_temp?: number;
  steps?: number;
  hourly_records?: TrendHourlyItem[];
}

export interface AnalyticsData {
  daily_trends?: TrendItem[];
  hr_stability_score?: number;
  ai_summary?: string;
  avg_heart_rate?: number;
  min_heart_rate?: number;
  max_heart_rate?: number;
  avg_spo2?: number;
  min_spo2?: number;
  avg_skin_temp?: number;
  spo2_drops_count?: number;
}

// Lời mời tham gia hộ gia đình dành cho bác sĩ và nhật ký sự cố/cảnh báo y tế
export interface HouseInvite {
  id: string;
  house_id: string;
  house_name: string;
  inviter_name: string;
  message?: string;
  created_at?: string;
}

export interface Incident {
  id: string;
  device_id?: string;
  /** Bệnh nhân gắn với thiết bị phát cảnh báo (null với thiết bị cấp nhà như camera) */
  elderly_id?: string | null;
  house_id?: string | null;
  patient_name?: string | null;
  heart_rate?: number | null;
  spo2?: number | null;
  alert_type: string;
  alert_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | string;
  message: string;
  confidence?: number | null;
  sources?: string | null;
  video_clip_url?: string | null;
  thumbnail_url?: string | null;
  is_acknowledged: boolean;
  acknowledged_by?: string | null;
  acknowledged_by_name?: string | null;
  acknowledged_at?: string | null;
  note?: string | null;
  notes?: string | null;
  repeat_count?: number;
  repeat_badge?: string;
  created_at: string;
}


// Hồ sơ cá nhân bác sĩ, danh sách thiết bị đăng nhập và thông báo broadcast hệ thống
export interface DoctorProfileInfo {
  name: string;
  degree: string;
  specialty: string;
  hospital: string;
  department: string;
  phone: string;
  cchn_number: string;
  avatarUri?: string | null;
  gender?: string;
}

export interface DoctorTerminalItem {
  id: string | number;
  device_name?: string;
  device_type?: 'desktop' | 'mobile' | string;
  browser?: string;
  location?: string;
  is_current?: boolean;
  last_active?: string;
}

export interface SystemNotification {
  id: string;
  title: string;
  body: string;
  type: 'info' | 'system_maintenance' | 'emergency' | 'health_tip' | 'feature_update';
  target_audience: 'all' | 'caregivers' | 'doctors' | 'elderly';
  status: 'draft' | 'scheduled' | 'published' | 'revoked';
  scheduled_at?: string;
  published_at?: string;
  expires_at?: string;
  delivered_count?: number;
  read_count?: number;
  created_at: string;
}
