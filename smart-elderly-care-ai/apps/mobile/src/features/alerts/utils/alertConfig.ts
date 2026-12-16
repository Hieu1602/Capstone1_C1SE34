/**
 * TỔNG QUAN FILE: alertConfig.ts (apps/mobile/src/features/alerts/utils)
 * - Vai trò: Cấu hình giao diện (tiêu đề, badge, màu, icon) và bộ phân tích chuyên môn/lời khuyên y khoa cho mọi loại cảnh báo trên Mobile.
 * - Ai gọi / Nơi sử dụng: `AlertsListScreen`, `AlertDetailModal` và các thẻ thông báo trong `mobile`.
 * - Luồng dữ liệu: Tra cứu `ALERT_CONFIG_MAP` qua `getAlertConfig`, phân tích chỉ số lâm sàng qua `analyzeAlertDetails` và hiển thị thời gian thân thiện (`formatFriendlyTime`).
 */

import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../theme/colors';
import { getFallLabel, isNonElderlyFall, parseNotesEvidence } from './vitalAlertTitle';

/** Cấu hình hiển thị trực quan (tiêu đề, huy hiệu, biểu tượng và cờ nguy kịch) cho một loại cảnh báo. */
export interface AlertConfig {
  title: string;
  badgeText: string;
  badgeBg: string;
  badgeColor: string;
  iconName: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  iconBg: string;
  isCritical: boolean;
}

/** Bằng chứng âm thanh AI trích xuất từ metadata sự cố (đoạn .wav, từ khóa/câu nói thu được). */
export interface AudioEvidence {
  viLabel: string;
  category?: string;
  keyword?: string | null;
  transcript?: string | null;
  audioUrl?: string | null;
  confidence?: number | null;
}

/** Trích xuất bằng chứng âm thanh từ `item.notes` (tài liệu JSON) hoặc fallback regex trên `item.message`. */
export function extractAudioEvidence(item: any): AudioEvidence | null {
  if (!item) return null;
  const notesObj: any = parseNotesEvidence(item.notes);

  const audioNode =
    notesObj?.audio && typeof notesObj.audio === 'object'
      ? notesObj.audio
      : ['ACOUSTIC_DISTRESS', 'HELP_CALL_CHECK'].includes(item.alert_type) && notesObj && typeof notesObj === 'object'
      ? notesObj
      : null;

  const msg = String(item.message || '');
  const sourcesStr = Array.isArray(item.sources) ? item.sources.join(',') : String(item.sources || '');
  const audioMatch = msg.match(/Âm thanh xác nhận:\s*([^|(.]+)/i);
  const phraseMatch = msg.match(/Từ (?:ngữ thu được|khóa):\s*"([^"]+)"/i);

  const hasEvidence =
    Boolean(audioNode) ||
    sourcesStr.includes('audio_ai') ||
    sourcesStr.includes('yamnet_audio') ||
    Boolean(audioMatch) ||
    item.alert_type === 'ACOUSTIC_DISTRESS';

  if (!hasEvidence) return null;

  const category = audioNode?.category ? String(audioNode.category).toUpperCase() : undefined;
  const fallbackLabel = category === 'IMPACT' ? 'Tiếng va đập' : 'Tiếng kêu cứu';
  const viLabel = String(
    audioNode?.vi_label ||
      audioNode?.class_name ||
      (audioMatch ? audioMatch[1].trim() : '') ||
      fallbackLabel
  );

  return {
    viLabel,
    category,
    keyword: audioNode?.keyword || null,
    transcript: audioNode?.transcript || (phraseMatch ? phraseMatch[1].trim() : null),
    audioUrl: audioNode?.audio_url || item.audio_url || null,
    confidence: typeof audioNode?.confidence === 'number' ? audioNode.confidence : null,
  };
}

export const ALERT_CONFIG_MAP: Record<string, AlertConfig> = {
  LOW_BATTERY: {
    title: 'Vòng đeo sắp hết pin',
    badgeText: 'Pin yếu',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'battery-half',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  DEVICE_BATTERY_DEAD: {
    title: 'Vòng đeo đã hết pin',
    badgeText: 'Hết pin',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'battery-dead',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  DEVICE_OFFLINE: {
    title: 'Camera giám sát mất kết nối',
    badgeText: 'Mất kết nối',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'videocam-off',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  DEVICE_DISCONNECTED: {
    title: 'Thiết bị giám sát mất kết nối',
    badgeText: 'Mất kết nối',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'wifi-outline',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  DEVICE_ONLINE: {
    title: 'Camera giám sát đã trực tuyến',
    badgeText: 'Trực tuyến',
    badgeBg: '#DCFCE7',
    badgeColor: '#16A34A',
    iconName: 'checkmark-circle',
    iconColor: '#16A34A',
    iconBg: '#DCFCE7',
    isCritical: false,
  },
  FALL_DETECTED: {
    title: 'Phát hiện té ngã',
    badgeText: 'CỰC KỲ NGUY HIỂM',
    badgeBg: '#EF4444',
    badgeColor: '#FFFFFF',
    iconName: 'warning',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  HIGH_HEART_RATE: {
    title: 'Nhịp tim cao',
    badgeText: 'Cảnh báo tim',
    badgeBg: '#FFF7ED',
    badgeColor: '#EA580C',
    iconName: 'heart',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  LOW_HEART_RATE: {
    title: 'Nhịp tim thấp',
    badgeText: 'Nhịp tim chậm',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'heart-half',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  SUDDEN_HR_DROP: {
    title: 'Nhịp tim giảm đột ngột',
    badgeText: 'Loạn nhịp tim',
    badgeBg: '#FFF7ED',
    badgeColor: '#EA580C',
    iconName: 'heart',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  SUDDEN_HR_SPIKE: {
    title: 'Nhịp tim tăng đột ngột',
    badgeText: 'Loạn nhịp tim',
    badgeBg: '#FFF7ED',
    badgeColor: '#EA580C',
    iconName: 'heart',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  ARRHYTHMIA_SUSPECT: {
    title: 'Nhịp tim cao lặp lại',
    badgeText: 'Cảnh báo tim',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'heart',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  ARRHYTHMIA_RECURRENT: {
    title: 'Nhịp tim cao lặp lại',
    badgeText: 'Cảnh báo tim',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'heart',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  OUT_OF_RANGE_NO_PHONE: {
    title: 'Vòng đeo ngoài vùng kết nối',
    badgeText: 'Mất kết nối',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'wifi-outline',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  ACOUSTIC_DISTRESS: {
    title: 'Nghe thấy tiếng kêu cứu',
    badgeText: 'Âm thanh AI',
    badgeBg: '#F3E8FF',
    badgeColor: '#7C3AED',
    iconName: 'mic',
    iconColor: '#9333EA',
    iconBg: '#F3E8FF',
    isCritical: true,
  },
  PERSON_DETECTED: {
    title: 'Phát hiện chuyển động người',
    badgeText: 'Chuyển động',
    badgeBg: '#ECFDF5',
    badgeColor: '#059669',
    iconName: 'person',
    iconColor: '#10B981',
    iconBg: '#DCFCE7',
    isCritical: false,
  },
  ELDERLY_OUT_OF_VIEW: {
    title: 'Cụ ra khỏi khung hình camera',
    badgeText: 'NGOÀI VÙNG CAMERA',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'eye-off-outline',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  STRANGER_DETECTED: {
    title: 'Có người lạ trước camera',
    badgeText: 'NGƯỜI LẠ',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'person-remove-outline',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  HELP_CALL_CHECK: {
    title: 'Có tiếng gọi, nhờ bạn kiểm tra',
    badgeText: 'NHỜ KIỂM TRA',
    badgeBg: '#EFF6FF',
    badgeColor: '#2563EB',
    iconName: 'ear-outline',
    iconColor: '#2563EB',
    iconBg: '#DBEAFE',
    isCritical: false,
  },
  APPOINTMENT_SCHEDULED: {
    title: 'Lịch khám mới từ Bác sĩ',
    badgeText: 'Chờ gia đình xác nhận',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'calendar',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  APPOINTMENT_REQUESTED: {
    title: 'Yêu cầu lịch khám từ Gia đình',
    badgeText: 'Chờ Bác sĩ xác nhận',
    badgeBg: '#EFF6FF',
    badgeColor: '#2563EB',
    iconName: 'calendar',
    iconColor: '#2563EB',
    iconBg: '#DBEAFE',
    isCritical: false,
  },
  APPOINTMENT_CONFIRMED: {
    title: 'Lịch khám đã được xác nhận',
    badgeText: 'Đã xác nhận',
    badgeBg: '#DCFCE7',
    badgeColor: '#16A34A',
    iconName: 'checkmark-circle',
    iconColor: '#16A34A',
    iconBg: '#DCFCE7',
    isCritical: false,
  },
  APPOINTMENT_CANCELLED: {
    title: 'Lịch khám đã bị hủy',
    badgeText: 'Đã hủy',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'close-circle',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: false,
  },
  APPOINTMENT_RESCHEDULED: {
    title: 'Lịch khám đã được dời',
    badgeText: 'Dời lịch',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'calendar',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  APPOINTMENT_COMPLETED: {
    title: 'Đã hoàn tất buổi khám',
    badgeText: 'Hoàn tất',
    badgeBg: '#DCFCE7',
    badgeColor: '#16A34A',
    iconName: 'checkmark-done-circle',
    iconColor: '#16A34A',
    iconBg: '#DCFCE7',
    isCritical: false,
  },
  PRESCRIPTION_CREATED: {
    title: 'Đơn thuốc & Lịch uống thuốc mới',
    badgeText: 'Đơn thuốc mới',
    badgeBg: '#ECFDF5',
    badgeColor: '#059669',
    iconName: 'medkit',
    iconColor: '#059669',
    iconBg: '#D1FAE5',
    isCritical: false,
  },
  PRESCRIPTION_UPDATED: {
    title: 'Đơn thuốc đã được cập nhật',
    badgeText: 'Cập nhật thuốc',
    badgeBg: '#ECFDF5',
    badgeColor: '#059669',
    iconName: 'medkit',
    iconColor: '#059669',
    iconBg: '#D1FAE5',
    isCritical: false,
  },
  MEDICATION_REMINDER: {
    title: 'Nhắc lịch uống thuốc',
    badgeText: 'Uống thuốc',
    badgeBg: '#ECFDF5',
    badgeColor: '#059669',
    iconName: 'medical',
    iconColor: '#059669',
    iconBg: '#D1FAE5',
    isCritical: false,
  },
  PRESCRIPTION_DELETED: {
    title: 'Đơn thuốc đã được ngừng',
    badgeText: 'Ngừng thuốc',
    badgeBg: '#FEF2F2',
    badgeColor: '#DC2626',
    iconName: 'medkit',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: false,
  },
  MEDICAL_RECORD_UPDATED: {
    title: 'Hồ sơ bệnh án được cập nhật',
    badgeText: 'Bệnh án',
    badgeBg: '#EFF6FF',
    badgeColor: '#2563EB',
    iconName: 'document-text',
    iconColor: '#2563EB',
    iconBg: '#DBEAFE',
    isCritical: false,
  },
  DEVICE_CONFIG_UPDATED: {
    title: 'Ngưỡng sinh hiệu được cập nhật',
    badgeText: 'Cấu hình y tế',
    badgeBg: '#F3E8FF',
    badgeColor: '#7C3AED',
    iconName: 'options',
    iconColor: '#7C3AED',
    iconBg: '#F3E8FF',
    isCritical: false,
  },
  HOUSE_MEMBER_ADDED: {
    title: 'Đã được thêm vào căn nhà',
    badgeText: 'Thành viên mới',
    badgeBg: '#EFF6FF',
    badgeColor: '#2563EB',
    iconName: 'home',
    iconColor: '#2563EB',
    iconBg: '#DBEAFE',
    isCritical: false,
  },
  MEMBER_ADDED: {
    title: 'Thành viên mới gia nhập',
    badgeText: 'Thành viên mới',
    badgeBg: '#EFF6FF',
    badgeColor: '#2563EB',
    iconName: 'home',
    iconColor: '#2563EB',
    iconBg: '#DBEAFE',
    isCritical: false,
  },
  HOUSE_INVITE_PENDING: {
    title: 'Lời mời tham gia nhà',
    badgeText: 'Chờ bạn xác nhận',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'mail-unread',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  HOUSE_JOIN_REQUEST: {
    title: 'Yêu cầu vào nhà mới',
    badgeText: 'Cần duyệt',
    badgeBg: '#EFF6FF',
    badgeColor: '#2563EB',
    iconName: 'person-add',
    iconColor: '#2563EB',
    iconBg: '#DBEAFE',
    isCritical: false,
  },
  HOUSE_JOIN_APPROVED: {
    title: 'Đã duyệt vào nhà',
    badgeText: 'Đã duyệt',
    badgeBg: '#DCFCE7',
    badgeColor: '#16A34A',
    iconName: 'checkmark-circle',
    iconColor: '#16A34A',
    iconBg: '#DCFCE7',
    isCritical: false,
  },
  HOUSE_JOIN_REJECTED: {
    title: 'Yêu cầu vào nhà bị từ chối',
    badgeText: 'Từ chối',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'close-circle',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: false,
  },
  HOUSE_INVITE_REJECTED: {
    title: 'Lời mời vào nhà bị từ chối',
    badgeText: 'Từ chối',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'close-circle',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: false,
  },
  CRITICAL_TRIAD: {
    title: 'Sốt, tim nhanh và oxy máu thấp',
    badgeText: 'CỰC KỲ NGUY CẤP',
    badgeBg: '#EF4444',
    badgeColor: '#FFFFFF',
    iconName: 'alert-circle',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  EXERTION_HYPOXIA: {
    title: 'Oxy máu thấp kèm tim nhanh',
    badgeText: 'Cảnh báo hô hấp',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'pulse',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  FEVER_TACHYCARDIA: {
    title: 'Sốt kèm tim nhanh',
    badgeText: 'Cảnh báo sốt tim',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'thermometer',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  CARDIO_COLLAPSE: {
    title: 'Nhịp tim và oxy máu rất thấp',
    badgeText: 'CỰC KỲ NGUY HIỂM',
    badgeBg: '#EF4444',
    badgeColor: '#FFFFFF',
    iconName: 'heart-dislike',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  LOW_SPO2: {
    title: 'Oxy máu thấp',
    badgeText: 'Tụt SpO2',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'water',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  BRADYCARDIA: {
    title: 'Nhịp tim thấp',
    badgeText: 'Nhịp tim chậm',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'heart-half',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  HIGH_FEVER: {
    title: 'Thân nhiệt cao',
    badgeText: 'Sốt cao',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'thermometer',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: false,
  },
};

/** Kết quả đánh giá mức độ, bảng chỉ số bất thường, nguyên nhân gốc và khuyến nghị bác sĩ cho một cảnh báo. */
export interface AlertAssessment {
  severityLabel: string;
  severityColor: string;
  severityBg: string;
  metrics: { label: string; value: string; icon: string; status: 'danger' | 'warning' | 'normal' }[];
  rootCause: string;
  doctorAdvice: string;
}

/** Ảnh chụp nhanh các chỉ số sinh hiệu mới nhất dùng bổ sung ngữ cảnh khi mở chi tiết cảnh báo. */
export interface CurrentVitalsSnapshot {
  timestamp?: number | null;
  heart_rate?: number | null;
  spo2?: number | null;
  skin_temp_max?: number | null;
  bp_systolic?: number | null;
  bp_diastolic?: number | null;
}

/** Phân tích chi tiết mức độ, các chỉ số liên quan, nguyên nhân và hướng dẫn xử trí cho một sự cố cảnh báo. */
export function analyzeAlertDetails(item: any, currentVitals?: CurrentVitalsSnapshot | null): AlertAssessment {
  if (!item) {
    return {
      severityLabel: 'Thông tin',
      severityColor: '#2563EB',
      severityBg: '#EFF6FF',
      metrics: [],
      rootCause: 'Không có dữ liệu',
      doctorAdvice: 'Kiểm tra trạng thái thiết bị',
    };
  }

  const type = item.alert_type || '';
  const msg = item.message || '';
  const level = item.alert_level || 'MEDIUM';

  // 1. Phân loại mức độ
  let severityLabel = 'Theo dõi thường quy';
  let severityColor = '#2563EB';
  let severityBg = '#EFF6FF';

  if (level === 'CRITICAL' || (!item.alert_level && type === 'FALL_DETECTED') || type === 'CRITICAL_TRIAD' || type === 'CARDIO_COLLAPSE') {
    severityLabel = 'Khẩn cấp';
    severityColor = '#DC2626';
    severityBg = '#FEE2E2';
  } else if (level === 'HIGH' || type === 'FALL_DETECTED' || type === 'HIGH_HEART_RATE' || type === 'LOW_SPO2' || type === 'ACOUSTIC_DISTRESS') {
    severityLabel = 'Cần chú ý';
    severityColor = '#EA580C';
    severityBg = '#FFF7ED';
  } else if (level === 'MEDIUM' || type === 'LOW_BATTERY') {
    severityLabel = 'Lưu ý cần kiểm tra';
    severityColor = '#D97706';
    severityBg = '#FEF3C7';
  }

  // 2. Trích xuất chỉ số sinh tồn & ngưỡng cảnh báo từ message / item
  const hrMatch = msg.match(/(\d{2,3})\s*(?:bpm|nhịp\/phút)/i);
  const spo2Match = msg.match(/(?:SpO[2₂]|oxy)\s*(?:máu\s*)?(?:tụt(?:\s+sâu)?\s*)?\(?\s*(\d{2,3})\s*%|(\d{2,3})\s*%\s*(?:SpO[2₂]|oxy)/i);
  const tempMatch = msg.match(/(\d{2}(?:\.\d)?)\s*°?C/i);
  const hrThresholdMatch = msg.match(/(?:vượt|dưới|trên|ngưỡng(?:\s+an\s+toàn)?)\s*\(?\s*(\d{2,3})\s*(?:bpm|nhịp\/phút)/i);
  const spo2ThresholdMatch = msg.match(/(?:vượt|dưới|ngưỡng(?:\s+an\s+toàn)?)\s*\(?\s*(\d{2,3})\s*%/i);
  const hrThreshold = hrThresholdMatch ? parseInt(hrThresholdMatch[1], 10) : null;
  const spo2Threshold = spo2ThresholdMatch ? parseInt(spo2ThresholdMatch[1], 10) : null;

  const isFall = type === 'FALL_DETECTED' || type === 'AI_FALL_DETECTED';
  const hasNoWatch = /chưa có dữ liệu đồng hồ/i.test(msg);
  // Chỉ mượn chỉ số đang đo khi nó sát lúc té ngã và người ngã là người đeo đồng hồ.
  const gapMs = Math.abs(Number(currentVitals?.timestamp) - Date.parse(item.created_at || ''));
  const isWearerFall = isFall && !isNonElderlyFall(item.notes || item.note);
  const vitals = isWearerFall && !hasNoWatch && !(gapMs > 5 * 60 * 1000) ? currentVitals : null;

  const hrVal = item.heart_rate > 0
    ? Math.round(item.heart_rate)
    : hrMatch
    ? parseInt(hrMatch[1], 10)
    : vitals?.heart_rate != null && vitals.heart_rate > 0
    ? Math.round(vitals.heart_rate)
    : null;
  const spo2Val = item.spo2 > 0
    ? Math.round(item.spo2)
    : spo2Match
    ? parseInt(spo2Match[1] || spo2Match[2], 10)
    : vitals?.spo2 != null && vitals.spo2 > 0
    ? Math.round(vitals.spo2)
    : null;
  const tempVal = tempMatch
    ? parseFloat(tempMatch[1])
    : vitals?.skin_temp_max != null && vitals.skin_temp_max > 0
    ? Number(vitals.skin_temp_max.toFixed(1))
    : null;

  const metrics: { label: string; value: string; icon: string; status: 'danger' | 'warning' | 'normal' }[] = [];

  // Kiểm tra có giá trị nhịp tim hợp lệ để phân loại mức nguy hiểm, cảnh báo hay bình thường trên thẻ chỉ số.
  if (hrVal !== null) {
    metrics.push({
      label: 'Nhịp tim',
      value: `${hrVal} bpm`,
      icon: 'heart',
      status:
        hrVal >= 120 || hrVal < 50 || (level === 'CRITICAL' && ['HIGH_HEART_RATE', 'LOW_HEART_RATE', 'BRADYCARDIA'].includes(type))
          ? 'danger'
          : hrVal > 100 || type === 'LOW_HEART_RATE' || type === 'BRADYCARDIA' || type === 'HIGH_HEART_RATE'
          ? 'warning'
          : 'normal',
    });
  }

  // Khi có giá trị SpO2, thêm chỉ số kèm mức danger nếu dưới 90% hoặc warning nếu dưới 95%
  if (spo2Val !== null) {
    metrics.push({
      label: 'Oxy SpO2',
      value: `${spo2Val}%`,
      icon: 'water',
      status: spo2Val < 90 ? 'danger' : spo2Val < 95 ? 'warning' : 'normal',
    });
  }

  // Khi có giá trị thân nhiệt, thêm chỉ số kèm mức danger từ 38.5°C trở lên hoặc warning từ 37.5°C
  if (tempVal !== null) {
    metrics.push({
      label: 'Thân nhiệt',
      value: `${tempVal}°C`,
      icon: 'thermometer',
      status: tempVal >= 38.5 ? 'danger' : tempVal >= 37.5 ? 'warning' : 'normal',
    });
  }

  if (
    vitals?.bp_systolic != null &&
    vitals.bp_systolic > 0 &&
    vitals?.bp_diastolic != null &&
    vitals.bp_diastolic > 0
  ) {
    const sys = Math.round(vitals.bp_systolic);
    const dia = Math.round(vitals.bp_diastolic);
    metrics.push({
      label: 'Huyết áp',
      value: `${sys}/${dia} mmHg`,
      icon: 'pulse',
      status: sys >= 160 || sys < 90 || dia >= 100 || dia < 60 ? 'danger' : sys >= 140 || dia >= 90 ? 'warning' : 'normal',
    });
  }

  // Nói rõ đồng hồ không có số đo thay vì để trống, tránh hiểu nhầm là ứng dụng bị lỗi.
  if (isWearerFall && hrVal === null && spo2Val === null) {
    metrics.push({ label: 'Đồng hồ', value: 'Không có số đo', icon: 'watch-outline', status: 'warning' });
  }

  // Khi phát hiện té ngã, chèn mục Camera AI trạng thái danger vào danh sách chỉ số cảnh báo
  if (isFall) {
    metrics.push({
      label: 'Camera AI',
      value: getFallLabel(item.notes || item.note),
      icon: 'videocam',
      status: 'danger',
    });

    // Hiển thị thêm ô Âm thanh AI nếu sự cố có kèm bằng chứng âm thanh xác nhận
    const audioEvidence = extractAudioEvidence(item);
    if (audioEvidence) {
      const isImpact = String(audioEvidence.category || '').toUpperCase() === 'IMPACT';
      const spoken = audioEvidence.transcript || audioEvidence.keyword;
      metrics.push({
        label: 'Âm thanh AI',
        value: spoken ? `"${spoken}"` : audioEvidence.viLabel,
        icon: 'volume-high',
        status: isImpact ? 'warning' : 'danger',
      });
    }
  } else if (type === 'ELDERLY_OUT_OF_VIEW') {
    metrics.push({
      label: 'Camera AI',
      value: 'Ngoài tầm nhìn',
      icon: 'eye-off-outline',
      status: 'warning',
    });
  } else if (type === 'ACOUSTIC_DISTRESS' || type === 'HELP_CALL_CHECK') {
    const audioEvidence = extractAudioEvidence(item);
    const spoken = audioEvidence?.transcript || audioEvidence?.keyword;
    metrics.push({
      label: 'Âm thanh AI',
      value: spoken ? `"${spoken}"` : audioEvidence?.viLabel || 'Tiếng kêu cứu',
      icon: 'mic',
      status: type === 'HELP_CALL_CHECK' ? 'warning' : 'danger',
    });
  } else if (type === 'LOW_BATTERY' || type === 'DEVICE_BATTERY_DEAD') {
    metrics.push({
      label: 'Pin đồng hồ',
      value: type === 'DEVICE_BATTERY_DEAD' ? '0% (Hết pin)' : '≤ 20% (Yếu)',
      icon: 'battery-dead',
      status: 'warning',
    });
  }

  // 3. Đánh giá nguyên nhân & Hướng dẫn bác sĩ AI
  let rootCause = 'Hệ thống nhận diện chỉ số hoặc sự kiện vượt ngưỡng sinh lý an toàn thiết lập.';
  let doctorAdvice = 'Liên hệ với người cao tuổi hoặc đến kiểm tra trực tiếp để đảm bảo an toàn.';

  if (type === 'CRITICAL_TRIAD') {
    rootCause = 'Thân nhiệt cao, nhịp tim nhanh và oxy máu dưới 90% xuất hiện cùng lúc. Đây là dấu hiệu cần được nhân viên y tế đánh giá sớm.';
    doctorAdvice = 'Đến bên cụ ngay và gọi 115 nếu cụ khó thở, tím môi hoặc lơ mơ. Trong lúc chờ, cho cụ nằm đầu cao và nới rộng quần áo.';
  } else if (type === 'HIGH_HEART_RATE' || type === 'TACHYCARDIA') {
    const hrMeasuredText = hrVal !== null ? ` (${hrVal} bpm)` : '';
    const hrLimitText = hrThreshold !== null ? ` ${hrThreshold} bpm` : '';
    const isMild = hrVal !== null && hrVal < 125 && level !== 'CRITICAL';
    rootCause = isMild
      ? `Nhịp tim đo được${hrMeasuredText} vượt ngưỡng${hrLimitText}. Có thể chỉ là tạm thời do vừa vận động, ăn uống đồ nóng, đổi tư thế, lo lắng; cũng có thể do sốt hoặc thiếu nước.`
      : `Nhịp tim đo được${hrMeasuredText} vượt ngưỡng${hrLimitText}. Có thể do vận động, sốt, căng thẳng, thiếu nước hoặc vấn đề tim mạch; vòng đeo không xác định được nguyên nhân.`;
    doctorAdvice = 'Cho cụ ngồi nghỉ nơi thoáng, uống từng ngụm nước nhỏ và thở chậm. Nếu nhịp tim không giảm sau 15 phút, hãy liên hệ bác sĩ. Gọi 115 nếu cụ đau ngực, khó thở hoặc lơ mơ.';
  } else if (type === 'BRADYCARDIA' || type === 'LOW_HEART_RATE') {
    const hrMeasuredText = hrVal !== null ? ` (${hrVal} bpm)` : '';
    const hrLimitText = hrThreshold ?? 50;
    rootCause = `Nhịp tim đo được${hrMeasuredText} dưới ngưỡng ${hrLimitText} bpm. Có thể do đang ngủ sâu hoặc tác dụng của thuốc; nếu kèm choáng, mệt thì cần đi khám.`;
    doctorAdvice = 'Cho cụ nằm nghỉ và hỏi xem cụ có chóng mặt không, rồi đo lại. Gọi 115 nếu cụ ngất, lơ mơ, khó thở hoặc tái nhợt.';
  } else if (type === 'LOW_SPO2' || type === 'HYPOXIA') {
    const spo2MeasuredText = spo2Val !== null ? ` (${spo2Val}%)` : '';
    const spo2LimitText = spo2Threshold ?? 90;
    rootCause = `Oxy máu SpO2${spo2MeasuredText} dưới ngưỡng ${spo2LimitText}%. Có thể do vòng đeo lỏng, tay lạnh hoặc cử động; cũng có thể cụ đang thiếu oxy thật nên cần kiểm tra ngay.`;
    doctorAdvice = 'Cho cụ ngồi thẳng lưng ở nơi thoáng, chỉnh lại vòng đeo và đo lại. Gọi 115 nếu cụ khó thở, tím môi hoặc lơ mơ. Chỉ cho thở oxy khi bác sĩ đã chỉ định.';
  } else if (type === 'EXERTION_HYPOXIA') {
    rootCause = 'Nhịp tim trên 100 bpm trong khi oxy máu dưới 92%. Cơ thể có thể đang thiếu oxy, nhất là khi vừa gắng sức.';
    doctorAdvice = 'Cho cụ dừng vận động, ngồi tựa lưng và thở chậm. Gọi 115 nếu cụ vẫn khó thở, tím môi hoặc lơ mơ.';
  } else if (type === 'FEVER_TACHYCARDIA') {
    rootCause = 'Khi sốt, tim thường đập nhanh hơn bình thường. Vòng đeo chỉ đo nhiệt độ ở cổ tay nên cần đo lại bằng nhiệt kế.';
    doctorAdvice = 'Cho cụ nghỉ, uống nước và đo lại bằng nhiệt kế. Chỉ dùng thuốc hạ sốt theo chỉ định của bác sĩ.';
  } else if (type === 'HIGH_FEVER') {
    rootCause = 'Nhiệt độ đo ở cổ tay cao hơn bình thường. Trời nóng, đắp chăn hoặc vừa vận động cũng có thể làm số đo tăng.';
    doctorAdvice = 'Đo lại bằng nhiệt kế. Nếu đúng là sốt, cho cụ nghỉ, uống nước và liên hệ bác sĩ.';
  } else if (type === 'CARDIO_COLLAPSE') {
    rootCause = 'Nhịp tim và oxy máu cùng xuống rất thấp. Đây là dấu hiệu nguy hiểm, cần có người bên cạnh cụ ngay.';
    doctorAdvice = 'Đến bên cụ ngay. Nếu cụ không tỉnh táo hoặc khó thở, gọi 115 và làm theo hướng dẫn của nhân viên cấp cứu, kể cả ép tim khi cụ ngừng thở.';
  } else if (isFall) {
    const audioEvidence = extractAudioEvidence(item);
    if (audioEvidence) {
      const spoken = audioEvidence.transcript || audioEvidence.keyword;
      const audioDesc = spoken ? `${audioEvidence.viLabel} ("${spoken}")` : audioEvidence.viLabel;
      rootCause = `Camera ghi nhận dấu hiệu té ngã, kèm âm thanh: ${audioDesc}.`;
    } else {
      rootCause = 'Camera hoặc vòng đeo ghi nhận dấu hiệu té ngã. Xem nội dung cảnh báo để biết chi tiết.';
    }
    doctorAdvice = 'Đến kiểm tra ngay tại vị trí người ngã! Không vội vàng xốc nách đỡ họ đứng dậy ngay nếu nghi ngờ gãy xương đùi hoặc chấn thương cổ/lưng.';
  } else if (type === 'STRANGER_DETECTED') {
    rootCause = 'Camera thấy rõ một khuôn mặt không khớp người cao tuổi hay người thân nào đã đăng ký, trong lúc nhà ở chế độ Xa.';
    doctorAdvice = 'Xem camera ngay. Nếu là người quen, hãy thêm ảnh đại diện rõ mặt cho tài khoản của họ để lần sau camera nhận ra.';
  } else if (type === 'ELDERLY_OUT_OF_VIEW') {
    rootCause = 'Người cao tuổi đang được nhận diện khuôn mặt và theo dõi đã di chuyển ra ngoài vùng quan sát của camera.';
    doctorAdvice = 'Kiểm tra lại góc xoay camera hoặc quan sát các khu vực lân cận để đảm bảo người cao tuổi vẫn an toàn.';
  } else if (type === 'HELP_CALL_CHECK') {
    rootCause = 'Micro nghe tiếng giống lời gọi giúp đỡ nhưng camera không xác nhận được. Có thể cụ đang ở ngoài khung hình, cũng có thể là tiếng TV hoặc trẻ con.';
    doctorAdvice = 'Gọi hỏi thăm cụ hoặc nhờ người ở gần ghé xem. Nếu không liên lạc được, hãy đến kiểm tra; gọi 115 nếu cụ cần cấp cứu.';
  } else if (type === 'ACOUSTIC_DISTRESS') {
    rootCause = 'Micro của camera nghe thấy âm thanh giống tiếng kêu cứu, la hét hoặc rên đau.';
    doctorAdvice = 'Bật camera giám sát ngay lập tức hoặc gọi điện thoại trực tiếp cho cụ hoặc người nhà ở gần để xác minh tình huống khẩn cấp.';
  } else if (type === 'LOW_BATTERY' || type === 'DEVICE_BATTERY_DEAD') {
    rootCause = 'Vòng đeo sắp hết hoặc đã hết pin nên việc theo dõi sức khỏe có thể bị gián đoạn.';
    doctorAdvice = 'Sạc pin cho vòng đeo rồi đeo lại cho cụ.';
  } else if (type === 'DEVICE_OFFLINE' || type === 'DEVICE_DISCONNECTED') {
    rootCause = 'Camera mất kết nối mạng hoặc mất điện quá 5 phút nên tạm ngừng theo dõi hình ảnh và âm thanh.';
    doctorAdvice = 'Kiểm tra nguồn điện, Wi-Fi hoặc dây mạng của camera.';
  }

  return {
    severityLabel,
    severityColor,
    severityBg,
    metrics,
    rootCause,
    doctorAdvice,
  };
}

/** Giai đoạn của thông báo nhắc lịch uống thuốc: trước 15 phút (`PRE15`), đúng giờ (`ON_TIME`), hoặc nhắc lại sau 15 phút (`REPEAT`). */
export type MedicationReminderStage = 'PRE15' | 'ON_TIME' | 'REPEAT';

/** Xác định giai đoạn của thông báo `MEDICATION_REMINDER` từ `notes` hoặc `message`. */
export function getMedicationReminderStage(
  item?: { notes?: string | null; note?: string | null; message?: string | null } | null
): MedicationReminderStage {
  const notes = String(item?.notes || item?.note || '');
  const message = String(item?.message || '');
  if (notes.includes('PRE15') || message.startsWith('Sắp đến giờ uống thuốc')) {
    return 'PRE15';
  }
  if (notes.includes('REPEAT') || message.startsWith('Nhắc lại')) {
    return 'REPEAT';
  }
  return 'ON_TIME';
}

/** Trả về nhãn nút xác nhận chuẩn cho từng giai đoạn nhắc uống thuốc. */
export function getMedicationReminderActionLabel(
  item?: { notes?: string | null; note?: string | null; message?: string | null } | null
): 'Đã rõ' | 'Đã Uống Thuốc' {
  return getMedicationReminderStage(item) === 'PRE15' ? 'Đã rõ' : 'Đã Uống Thuốc';
}

/** Trả về cấu hình hiển thị (`AlertConfig`) tương ứng với `alertType`, có xử lý phân biệt té ngã mức cao và lịch khám chờ duyệt. */
export function getAlertConfig(alertType: string, notes?: string, message?: string, alertLevel?: string): AlertConfig {
  if (
    alertType === 'APPOINTMENT_REQUESTED' ||
    (alertType === 'APPOINTMENT_SCHEDULED' &&
      (notes?.includes('APPOINTMENT_REQUESTED') || message?.includes('đã đặt lịch khám')))
  ) {
    return ALERT_CONFIG_MAP.APPOINTMENT_REQUESTED;
  }

  if (alertType === 'AI_FALL_DETECTED' || alertType === 'FALL_DETECTED') {
    const config = { ...ALERT_CONFIG_MAP.FALL_DETECTED, title: getFallLabel(notes) };
    return alertLevel && alertLevel !== 'CRITICAL'
      ? { ...config, badgeText: 'MỨC CAO', badgeBg: '#EA580C', isCritical: false }
      : config;
  }

  if (alertType === 'MEDICATION_REMINDER') {
    const stage = getMedicationReminderStage({ notes, message });
    if (stage === 'PRE15') {
      return {
        ...ALERT_CONFIG_MAP.MEDICATION_REMINDER,
        title: 'Sắp đến giờ uống thuốc',
        badgeText: 'Sắp uống thuốc',
      };
    }
    if (stage === 'REPEAT') {
      return {
        ...ALERT_CONFIG_MAP.MEDICATION_REMINDER,
        title: 'Nhắc lại giờ uống thuốc',
        badgeText: 'Nhắc lại',
      };
    }
    return {
      ...ALERT_CONFIG_MAP.MEDICATION_REMINDER,
      title: 'Đến giờ uống thuốc',
    };
  }

  return (
    ALERT_CONFIG_MAP[alertType] || {
      title: alertType.replace(/_/g, ' '),
      badgeText: 'Thông báo',
      badgeBg: '#F1F5F9',
      badgeColor: '#64748B',
      iconName: 'notifications',
      iconColor: Colors.primary,
      iconBg: '#FFF4EC',
      isCritical: false,
    }
  );
}

/** Tìm họ tên người cao tuổi liên quan đến sự cố theo `patient_name`, thẻ `NAME:` trong `notes`, thiết bị hoặc hồ sơ bệnh nhân. */
export function resolveAlertPatientName(
  item: any,
  patientsList: any[] = [],
  devices: any[] = []
): string | null {
  // Chặn sớm bản ghi cảnh báo rỗng hoặc undefined trước khi truy xuất tên bệnh nhân từ trường patient_name và notes
  if (!item) return null;
  if (item.patient_name && String(item.patient_name).trim()) {
    return String(item.patient_name).trim();
  }
  const notes = item.notes || item.note || '';
  if (typeof notes === 'string' && notes.includes('NAME:')) {
    const fromNotes = notes.split('NAME:')[1]?.split('|')[0]?.trim();
    if (fromNotes) return fromNotes;
  }
  let elderlyId = item.elderly_id;
  if (!elderlyId && item.device_id && devices.length > 0) {
    const dev = devices.find(
      (d: any) => String(d.id) === String(item.device_id) || String(d.device_id) === String(item.device_id)
    );
    elderlyId = dev?.elderly_id;
    if (dev?.wearer_name) return String(dev.wearer_name).trim();
  }
  if (elderlyId && patientsList.length > 0) {
    const patient = patientsList.find(
      (p: any) => String(p.id) === String(elderlyId) || String(p.elderly_id) === String(elderlyId)
    );
    const name = patient?.name || patient?.full_name;
    if (name) return String(name).trim();
  }
  return null;
}

/** Chuyển đổi mốc thời gian cảnh báo sang chuỗi tương đối thân thiện (`Vừa xong`, `X phút trước`, `Hôm qua`, hoặc `HH:mm • DD/MM`). */
export function formatFriendlyTime(dateStr: string, translate: (key: string, count?: number) => string) {
  // Bắt lỗi định dạng ngày giờ không hợp lệ khi tính thời gian tương đối để fallback về chuỗi gốc
  try {
    const diffMs = Date.now() - new Date(dateStr).getTime();
    if (diffMs <= 60 * 1000) return translate('Vừa xong');
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 60) return translate('{{count}} phút trước', diffMin);
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return translate('{{count}} giờ trước', diffHour);
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) return translate('Hôm qua');
    if (diffDay < 7) return translate('{{count}} ngày trước', diffDay);

    const d = new Date(dateStr);
    // Hàm đệm số 0 ở đầu cho giờ, phút, ngày, tháng đủ hai chữ số khi định dạng mốc thời gian
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())} • ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
  } catch {
    return dateStr;
  }
}
