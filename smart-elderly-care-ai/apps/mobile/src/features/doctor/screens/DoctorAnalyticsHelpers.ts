/**
 * TỔNG QUAN FILE:
 * Hằng số tùy chọn ngày (`DAYS_OPTIONS`), bộ lọc chỉ số (`METRIC_FILTER_OPTIONS`) và hàm chuẩn hóa
 * dữ liệu bệnh nhân (`mapDoctorPatientItem`, `resolvePatientAvatarUrl`) cho màn hình phân tích Bác sĩ.
 */
// Chứa hằng số bộ lọc ngày, chỉ số sinh hiệu và hàm chuẩn hóa dữ liệu bệnh nhân cho màn hình phân tích.
import { BASE_URL } from '../../../services/api';
import { PatientOption } from '../components';

// Hằng số bộ lọc và hàm chuẩn hóa dữ liệu cho màn hình phân tích sức khỏe của bác sĩ
/** Các mốc số ngày thống kê khả dụng (7, 14, 30 ngày). */
export const DAYS_OPTIONS = [7, 14, 30] as const;

/** Tùy chọn lọc chỉ số sinh hiệu trên biểu đồ phân tích. */
export const METRIC_FILTER_OPTIONS = [
  { key: 'ALL' as const, label: 'Tất cả', icon: 'grid-outline' as const },
  { key: 'HR' as const, label: 'Nhịp tim', icon: 'heart' as const, color: '#EF4444' },
  { key: 'SPO2' as const, label: 'SpO₂', icon: 'water' as const, color: '#0284C7' },
  { key: 'BP' as const, label: 'Huyết áp', icon: 'speedometer' as const, color: '#10B981' },
  { key: 'TEMP' as const, label: 'Nhiệt độ', icon: 'thermometer' as const, color: '#F59E0B' },
] as const;

/** Chuyển đổi dữ liệu bệnh nhân từ API sang định dạng PatientOption cho bộ chọn. */
export function mapDoctorPatientItem(item: any, fallbackId?: string): PatientOption {
  return {
    id: String(item.id || fallbackId || ''),
    name: item.name || 'Bệnh nhân',
    age: item.age ?? 0,
    gender: item.gender ?? '',
    condition: item.conditions?.map((c: any) => c.name).join(', ') || item.medical_history || '',
    deviceId: item.device_id || '',
    houseName: item.house_name ? `${item.house_name}${item.house_address ? ` • ${item.house_address}` : ''}` : undefined,
    bloodPressure: item.blood_pressure,
    heartRate: item.heart_rate,
    spo2: item.spo2,
    healthStatus: item.health_status || 'NORMAL',
    lastUpdated: item.last_updated,
    avatarUrl: item.avatar_url || item.avatarUrl || null,
  };
}

/** Chuẩn hóa đường dẫn ảnh đại diện bệnh nhân từ tương đối sang URL đầy đủ. */
export function resolvePatientAvatarUrl(rawAvatar?: string | null): string | null {
  // Trả về null khi đường dẫn ảnh đại diện trống hoặc chỉ chứa khoảng trắng để tránh ghép URL lỗi.
  if (!rawAvatar || !rawAvatar.trim()) return null;
  if (rawAvatar.startsWith('http') || rawAvatar.startsWith('data:')) {
    return rawAvatar.trim();
  }
  return `${BASE_URL.replace(/\/api\/v1\/?$/, '')}${rawAvatar.startsWith('/') ? rawAvatar : `/${rawAvatar}`}`;
}
