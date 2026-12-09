/**
 * TỔNG QUAN FILE: index.ts (apps/web/src/types/index.ts)
 * - Vai trò: Khai báo toàn bộ TypeScript interfaces & type dùng chung trên Cổng Quản trị Hệ thống (Web Admin).
 * - Nơi sử dụng: Toàn bộ pages, components, API services và store trong `apps/web`.
 * - Nhóm kiểu chính: Người dùng & phân quyền (`User`, `UserRole`, `PermissionRule`), Bảo mật (`SecurityPolicy`, `ActiveSession`,
 *   `SecurityAuditLog`), Hạ tầng & Database (`ServiceHealth`, `SystemIncident`, `BackupItem`, `DatabaseStatus`) và IoT (`Device`, `DeviceConfig`).
 */

/** Vai trò tài khoản hợp lệ trên hệ thống (Web Admin, Doctor Portal và Mobile App). */
export type UserRole = 'admin' | 'doctor' | 'caregiver' | 'user' | 'elderly' | 'owner' | 'member';

/** Quy tắc phân quyền chi tiết theo vai trò và phân hệ chức năng. */
export interface PermissionRule {
  id: string;
  name: string;
  description: string;
  target_role: UserRole | 'all';
  module: 'camera' | 'vitals' | 'emergency' | 'devices' | 'members' | 'medical' | 'all';
  permissions: string[];
  is_active: boolean;
  color?: string;
  is_system?: boolean;
  member_count?: number;
  created_at?: string;
  updated_at?: string;
}

/** Hồ sơ người dùng quản trị kèm trạng thái khóa, độ ngủ đông và phiên bản token thu hồi JWT. */
export interface User {
  id: string;
  phone: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  status?: 'active' | 'locked_auto' | 'locked_admin';
  lock_reason?: string | null;
  locked_at?: string | null;
  lock_until?: string | null;
  token_version?: number;
  dormancy_level?: 'active' | 'remind_3m' | 'lock_6m' | 'eligible_delete_1y';
  can_delete?: boolean;
  cannot_delete_reason?: string | null;
  created_at?: string;
  updated_at?: string;
  last_login_at?: string;
  fcm_token?: string | null;
  assigned_house?: string;
  role_title?: string;
}

/** Chính sách bảo mật toàn hệ thống (xác thực, phiên, kiểm soát truy cập, bảo vệ dữ liệu). */
export interface SecurityPolicy {
  id: string;
  name: string;
  description: string;
  category: 'authentication' | 'session' | 'access_control' | 'data_protection';
  enabled: boolean;
  value?: string | number | null;
  is_immutable?: boolean;
}

/** Phiên đăng nhập đang hoạt động của tài khoản trong hệ thống. */
export interface ActiveSession {
  id: string;
  user_name: string;
  role: string;
  ip_address: string;
  device: string;
  login_time: string;
  last_active: string;
  status: 'active' | 'warning' | 'expired';
}

/** Bản ghi nhật ký kiểm toán bảo mật (Audit Log). */
export interface SecurityAuditLog {
  id: string;
  timestamp: string;
  event: string;
  user: string;
  ip: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  details: string;
}

/** Trạng thái sức khỏe vi dịch vụ hạ tầng (API, MQTT, Redis, AI Worker). */
export interface ServiceHealth {
  id: string;
  name: string;
  category: string;
  port: number | string;
  status: 'healthy' | 'degraded' | 'down';
  uptime: string;
  cpu_usage: number;
  memory_usage: number;
  latency_ms: number;
  connections: number;
  last_check: string;
  version?: string;
  description?: string;
}

export interface SystemIncident {
  id: string;
  timestamp: string;
  service: string;
  type: 'INFO' | 'ERROR' | 'WARNING' | 'CRITICAL';
  message: string;
  resolved: boolean;
  incident_status?: 'NEW' | 'ACKNOWLEDGED' | 'INVESTIGATING' | 'RESOLVED';
  ack_by?: string;
  ack_at?: string;
  resolution_note?: string;
}

export interface BackupItem {
  id: string;
  created_at: string;
  size_mb: number;
  type: string;
  storage: string;
  status: string;
  checksum?: string;
}

export interface DatabaseStatus {
  engine: string;
  database_name: string;
  status: string;
  port: number;
  size_pretty: string;
  active_connections: number;
  tables_count: number;
  rows_summary: {
    users: number;
    devices: number;
    vital_signs_timeseries: number;
    emergency_incidents: number;
  };
}

/** Phân loại phần cứng IoT hỗ trợ trong hệ thống Smart Elderly Care AI. */
export type DeviceType = 'CAMERA' | 'SMARTBAND' | 'EDGE_HUB' | 'SENSOR';

/** Cấu hình ngưỡng sinh hiệu, chế độ riêng tư và trạng thái đồng bộ MQTT của một thiết bị. */
export interface DeviceConfig {
  device_id: string;
  stream_url?: string;
  resolution?: string;
  is_sleep?: boolean;
  is_ai_protect?: boolean;
  has_two_way_audio?: boolean;
  hr_threshold_high?: number;
  hr_threshold_low?: number;
  spo2_threshold_low?: number;
  fall_impact_threshold?: number;
  immobility_seconds?: number;
  mqtt_topic?: string;
  config_version?: string;
  mqtt_ack_status?: 'SYNCED' | 'PENDING' | 'ERROR';
  doctor_approved_by?: string;
  clinical_reason?: string;
  assigned_elderly_id?: string;
  assigned_elderly_name?: string;
  guardrail_validated?: boolean;
  updated_at?: string;
}

/** Thực thể thiết bị IoT (Camera AI, Smartband, Edge Hub, Sensor) hiển thị trên giám sát. */
export interface Device {
  id: string;
  device_id: string;
  name: string;
  sub_title?: string;
  device_type: DeviceType;
  location?: string;
  is_online: boolean;
  status_text?: string;
  battery_level?: number | null;
  owner_id?: string;
  house_id?: string;
  elderly_name?: string;
  config?: DeviceConfig;
  last_heartbeat?: string;
  silent_failure?: boolean;
  failure_type?: 'NONE' | 'TIMEOUT_HEARTBEAT' | 'WIFI_DISCONNECTED' | 'BATTERY_CRITICAL';
  last_seen_seconds?: number;
}

// Chẩn đoán Redis, nhật ký kỹ thuật hệ thống, trạng thái các mô hình AI và chế độ báo động nhà
export interface SystemServiceStatus {
  name: string;
  status: 'healthy' | 'degraded' | 'down';
  latency_ms: number;
  port: number | string;
  version?: string;
  details?: string;
}

export interface RedisDiagnostics {
  connected: boolean;
  total_keys: number;
  used_memory_human: string;
  online_devices_count: number;
  uptime_in_days: number;
  redis_version: string;
  hit_rate?: number;
}

export interface SystemLog {
  id: string;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL';
  module: 'AUTH' | 'MQTT' | 'EDGE_AI' | 'DATABASE' | 'WEBSOCKET' | 'API';
  message: string;
  source_ip?: string;
  details?: Record<string, any>;
}

export interface AIModelStatus {
  id: string;
  name: string;
  category: 'VISION' | 'AUDIO' | 'BIOMETRIC' | 'LLM_AGENT';
  runtime_engine: 'RKNN / NPU' | 'ONNX Runtime' | 'TFLite' | 'Google Gemini Cloud';
  status: 'ACTIVE' | 'STANDBY' | 'DEGRADED';
  fps?: number;
  latency_ms: number;
  accuracy: number; // Percentage e.g. 98.4
  version: string;
  confidence_threshold: number;
  last_updated: string;
  memory_footprint_mb: number;
  description: string;
}

export interface SystemModeConfig {
  mode: 'HOME' | 'AWAY' | 'DISARM' | 'ALARM' | 'PRIVACY';
  is_mute_alarm: boolean;
  is_camera_privacy: boolean;
  mute_mode: string;
  duration_minutes: number;
}

// =============================================================================
// QUẢN LÝ THÔNG BÁO TOÀN HỆ THỐNG (SYSTEM NOTIFICATIONS & BROADCASTS)
// =============================================================================
export type NotificationType = 'info' | 'system_maintenance' | 'emergency' | 'health_tip' | 'feature_update';
export type TargetAudience = 'all' | 'caregivers' | 'doctors' | 'elderly';
export type NotificationStatus = 'draft' | 'scheduled' | 'published' | 'revoked';

export interface SystemNotification {
  id: string;
  title: string;
  body: string;
  type: NotificationType;
  target_audience: TargetAudience;
  status: NotificationStatus;
  scheduled_at?: string | null;
  published_at?: string | null;
  expires_at?: string | null;
  revoked_at?: string | null;
  revoke_reason?: string | null;
  delivered_count: number;
  read_count: number;
  failed_count?: number;
  secondary_approver?: string | null;
  is_correction?: boolean;
  original_notification_id?: string | null;
  quiet_hours_compliant?: boolean;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

// Payload tạo mới và cập nhật bản tin thông báo hệ thống
export interface CreateNotificationPayload {
  title: string;
  body: string;
  type: NotificationType;
  target_audience: TargetAudience;
  status?: 'draft' | 'scheduled' | 'published';
  scheduled_at?: string | null;
  expires_at?: string | null;
  secondary_approver?: string | null;
}

export interface UpdateNotificationPayload {
  title?: string;
  body?: string;
  type?: NotificationType;
  target_audience?: TargetAudience;
  status?: NotificationStatus;
  scheduled_at?: string | null;
  expires_at?: string | null;
  secondary_approver?: string | null;
}


