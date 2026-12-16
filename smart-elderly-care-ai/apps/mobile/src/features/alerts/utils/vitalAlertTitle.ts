/**
 * TỔNG QUAN FILE: vitalAlertTitle.ts (apps/mobile/src/features/alerts/utils)
 * - Vai trò: Tiêu đề cảnh báo sinh hiệu cho thông báo trên điện thoại, khớp `alert_title` ở backend và `ALERT_CONFIG_MAP`.
 * - Tách khỏi `alertConfig.ts` để `services/websocket.ts` không phải nạp theme và icon.
 */

export const VITAL_ALERT_LABELS: Record<string, string> = {
  HIGH_HEART_RATE: 'Nhịp tim cao',
  LOW_HEART_RATE: 'Nhịp tim thấp',
  SUDDEN_HR_SPIKE: 'Nhịp tim tăng đột ngột',
  SUDDEN_HR_DROP: 'Nhịp tim giảm đột ngột',
  ARRHYTHMIA_SUSPECT: 'Nhịp tim cao lặp lại',
  ARRHYTHMIA_RECURRENT: 'Nhịp tim cao lặp lại',
  CRITICAL_TRIAD: 'Sốt, tim nhanh và oxy máu thấp',
  EXERTION_HYPOXIA: 'Oxy máu thấp kèm tim nhanh',
  FEVER_TACHYCARDIA: 'Sốt kèm tim nhanh',
  CARDIO_COLLAPSE: 'Nhịp tim và oxy máu rất thấp',
  LOW_SPO2: 'Oxy máu thấp',
  HIGH_FEVER: 'Thân nhiệt cao',
  FALL_DETECTED: 'Phát hiện té ngã',
  AI_FALL_DETECTED: 'Phát hiện té ngã',
  ACOUSTIC_DISTRESS: 'Nghe thấy tiếng kêu cứu',
  OUT_OF_RANGE_NO_PHONE: 'Vòng đeo ngoài vùng kết nối',
  ELDERLY_OUT_OF_VIEW: 'Cụ ra khỏi khung hình camera',
  STRANGER_DETECTED: 'Có người lạ trước camera',
  HELP_CALL_CHECK: 'Có tiếng gọi, nhờ bạn kiểm tra',
};

const FALL_LABELS: Record<string, string> = {
  elderly: 'Người cao tuổi té ngã',
  relative: 'Người thân té ngã',
  guest: 'Khách té ngã',
};

/** Tên sự cố té ngã theo người bị ngã; camera không phân biệt được thì gọi chung. */
export function getFallLabel(notes?: string | null): string {
  const role = /"person_role":\s*"(\w+)"/.exec(notes || '')?.[1];
  return FALL_LABELS[role || ''] || 'Phát hiện té ngã';
}

/** Người ngã là khách/người thân: số đo đồng hồ là của người cao tuổi nên không gán cho họ. */
export function isNonElderlyFall(notes?: string | null): boolean {
  return /"person_role":\s*"(?:guest|relative)"/.test(notes || '');
}

/** Phần bằng chứng JSON trong `notes`; backend có thể nối thêm ghi chú xử lý ở các dòng sau. */
export function parseNotesEvidence(notes: unknown): any {
  if (typeof notes !== 'string') return notes ?? null;
  try {
    return JSON.parse(notes.split('\n')[0]);
  } catch {
    return null;
  }
}

/** Số giây chờ người nhà xác nhận trước khi tự gọi, khớp `FALL_ESCALATION_DELAYS` ở backend (1/2/3 nguồn đồng thuận). */
export function getFallCallDelay(notes?: string | null): number {
  const agreed = Number(/"sources_agreed":\s*([123])/.exec(notes || '')?.[1] || 1);
  return [15, 10, 5][agreed - 1];
}

const HEART_RATE_TYPES = ['HIGH_HEART_RATE', 'LOW_HEART_RATE', 'SUDDEN_HR_SPIKE', 'SUDDEN_HR_DROP', 'ARRHYTHMIA_SUSPECT', 'ARRHYTHMIA_RECURRENT'];

/** Nhịp tim vượt ngưỡng nhưng chưa tới mức khẩn cấp: chỉ báo nhẹ, không hú còi, không đếm ngược, không tự gọi. */
export function isMildHeartRateAlert(alertType: string, alertLevel?: string | null): boolean {
  return HEART_RATE_TYPES.includes(alertType) && Boolean(alertLevel) && alertLevel !== 'CRITICAL';
}

/** Trả về tiêu đề phân biệt mức khẩn cấp với mức cần chú ý; té ngã thì nêu ai té. */
export function getVitalAlertTitle(alertType: string, alertLevel?: string, notes?: string | null): string {
  let label = alertType.includes('FALL_DETECTED')
    ? getFallLabel(notes)
    : VITAL_ALERT_LABELS[alertType] || 'Có cảnh báo cần kiểm tra';
  if (alertType === 'HELP_CALL_CHECK') return `👂 ${label}`;
  if (alertLevel !== 'CRITICAL') return `⚠️ ${label}`;
  if (alertType === 'HIGH_HEART_RATE') label = 'Nhịp tim rất cao';
  if (alertType === 'LOW_HEART_RATE') label = 'Nhịp tim rất thấp';
  return `🚨 Khẩn cấp: ${label}`;
}
