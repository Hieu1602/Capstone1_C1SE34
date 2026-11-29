import { BASE_URL } from '../../../services/api';
import { PatientOption } from '../components';

export const DAYS_OPTIONS = [7, 14, 30] as const;

export const METRIC_FILTER_OPTIONS = [
  { key: 'ALL' as const, label: 'Tất cả', icon: 'grid-outline' as const },
  { key: 'HR' as const, label: 'Nhịp tim', icon: 'heart' as const, color: '#EF4444' },
  { key: 'SPO2' as const, label: 'SpO₂', icon: 'water' as const, color: '#0284C7' },
  { key: 'BP' as const, label: 'Huyết áp', icon: 'speedometer' as const, color: '#10B981' },
  { key: 'TEMP' as const, label: 'Nhiệt độ', icon: 'thermometer' as const, color: '#F59E0B' },
] as const;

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

export function resolvePatientAvatarUrl(rawAvatar?: string | null): string | null {
  if (!rawAvatar || !rawAvatar.trim()) return null;
  if (rawAvatar.startsWith('http') || rawAvatar.startsWith('data:')) {
    return rawAvatar.trim();
  }
  return `${BASE_URL.replace(/\/api\/v1\/?$/, '')}${rawAvatar.startsWith('/') ? rawAvatar : `/${rawAvatar}`}`;
}
