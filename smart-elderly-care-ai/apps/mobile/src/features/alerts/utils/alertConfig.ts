/**
 * TỔNG QUAN FILE: alertConfig.ts (apps/mobile/src/features/alerts/utils)
 * - Vai trò: Cấu hình giao diện (tiêu đề, badge, màu, icon) và bộ phân tích chuyên môn/lời khuyên y khoa cho mọi loại cảnh báo trên Mobile.
 * - Ai gọi / Nơi sử dụng: `AlertsListScreen`, `AlertDetailModal` và các thẻ thông báo trong `mobile`.
 * - Luồng dữ liệu: Tra cứu `ALERT_CONFIG_MAP` qua `getAlertConfig`, phân tích chỉ số lâm sàng qua `analyzeAlertDetails` và hiển thị thời gian thân thiện (`formatFriendlyTime`).
 */

import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../theme/colors';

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
  let notesObj: any = null;
  // Bắt lỗi JSON.parse nếu notes là chuỗi tự do cũ để không làm sập luồng hiển thị cảnh báo.
  try {
    notesObj = typeof item.notes === 'string' ? JSON.parse(item.notes) : item.notes;
  } catch {
    notesObj = null;
  }

  const audioNode =
    notesObj?.audio && typeof notesObj.audio === 'object'
      ? notesObj.audio
      : item.alert_type === 'ACOUSTIC_DISTRESS' && notesObj && typeof notesObj === 'object'
      ? notesObj
      : null;

  const msg = String(item.message || '');
  const sourcesStr = Array.isArray(item.sources) ? item.sources.join(',') : String(item.sources || '');
  const audioMatch = msg.match(/Âm thanh xác nhận:\s*([^|(]+)/i);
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
    title: 'Pin vòng đeo tay yếu (≤ 20%)',
    badgeText: 'Pin yếu',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'battery-half',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
    isCritical: false,
  },
  DEVICE_BATTERY_DEAD: {
    title: 'Vòng đeo tay đã hết pin (0%)',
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
    title: 'CẢNH BÁO TÉ NGÃ KHẨN CẤP',
    badgeText: 'CỰC KỲ NGUY HIỂM',
    badgeBg: '#EF4444',
    badgeColor: '#FFFFFF',
    iconName: 'warning',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  HIGH_HEART_RATE: {
    title: 'Nhịp tim tăng cao bất thường',
    badgeText: 'Cảnh báo tim',
    badgeBg: '#FFF7ED',
    badgeColor: '#EA580C',
    iconName: 'heart',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  LOW_HEART_RATE: {
    title: 'Nhịp tim quá thấp bất thường',
    badgeText: 'Nhịp tim chậm',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'heart-half',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  SUDDEN_HR_DROP: {
    title: 'Cảnh báo nhịp tim tụt đột ngột',
    badgeText: 'Loạn nhịp tim',
    badgeBg: '#FFF7ED',
    badgeColor: '#EA580C',
    iconName: 'heart',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  SUDDEN_HR_SPIKE: {
    title: 'Cảnh báo nhịp tim tăng vọt đột ngột',
    badgeText: 'Loạn nhịp tim',
    badgeBg: '#FFF7ED',
    badgeColor: '#EA580C',
    iconName: 'heart',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  ACOUSTIC_DISTRESS: {
    title: 'Phát hiện âm thanh kêu cứu',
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
    title: 'Rời khỏi tầm nhìn camera',
    badgeText: 'NGOÀI VÙNG CAMERA',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'eye-off-outline',
    iconColor: '#D97706',
    iconBg: '#FEF3C7',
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
    title: 'BÁO ĐỘNG ĐỎ: Tam chứng nguy kịch',
    badgeText: 'CỰC KỲ NGUY CẤP',
    badgeBg: '#EF4444',
    badgeColor: '#FFFFFF',
    iconName: 'alert-circle',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  EXERTION_HYPOXIA: {
    title: 'Thiếu oxy gắng sức (Quá tải tim phổi)',
    badgeText: 'Cảnh báo hô hấp',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'pulse',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  FEVER_TACHYCARDIA: {
    title: 'Sốt cao kèm nhịp tim nhanh',
    badgeText: 'Cảnh báo sốt tim',
    badgeBg: '#FEF3C7',
    badgeColor: '#D97706',
    iconName: 'thermometer',
    iconColor: '#EA580C',
    iconBg: '#FFEDD5',
    isCritical: false,
  },
  CARDIO_COLLAPSE: {
    title: 'Nguy cơ trụy tim mạch cấp',
    badgeText: 'CỰC KỲ NGUY HIỂM',
    badgeBg: '#EF4444',
    badgeColor: '#FFFFFF',
    iconName: 'heart-dislike',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  LOW_SPO2: {
    title: 'Nồng độ Oxy trong máu giảm thấp',
    badgeText: 'Tụt SpO2',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'water',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  BRADYCARDIA: {
    title: 'Nhịp tim quá thấp bất thường',
    badgeText: 'Nhịp tim chậm',
    badgeBg: '#FEE2E2',
    badgeColor: '#DC2626',
    iconName: 'heart-half',
    iconColor: '#DC2626',
    iconBg: '#FEE2E2',
    isCritical: true,
  },
  HIGH_FEVER: {
    title: 'Thân nhiệt sốt cao bất thường',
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
    severityLabel = 'Khẩn cấp - Cực kỳ nguy hiểm';
    severityColor = '#DC2626';
    severityBg = '#FEE2E2';
  } else if (level === 'HIGH' || type === 'FALL_DETECTED' || type === 'HIGH_HEART_RATE' || type === 'LOW_SPO2' || type === 'ACOUSTIC_DISTRESS') {
    severityLabel = 'Cảnh báo mức độ cao';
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
  const vitals = isFall && !hasNoWatch ? currentVitals : null;

  const hrVal = hrMatch
    ? parseInt(hrMatch[1], 10)
    : vitals?.heart_rate != null && vitals.heart_rate > 0
    ? Math.round(vitals.heart_rate)
    : null;
  const spo2Val = spo2Match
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
        hrVal >= 120 || hrVal < 50 || (level === 'CRITICAL' && (type === 'LOW_HEART_RATE' || type === 'BRADYCARDIA'))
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

  // Khi phát hiện té ngã, chèn mục Camera AI trạng thái danger vào danh sách chỉ số cảnh báo
  if (isFall) {
    metrics.push({
      label: 'Camera AI',
      value: 'Phát hiện té ngã',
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
  } else if (type === 'ACOUSTIC_DISTRESS') {
    const audioEvidence = extractAudioEvidence(item);
    const spoken = audioEvidence?.transcript || audioEvidence?.keyword;
    metrics.push({
      label: 'Âm thanh AI',
      value: spoken ? `"${spoken}"` : audioEvidence?.viLabel || 'Tiếng kêu cứu',
      icon: 'mic',
      status: 'danger',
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
    rootCause = 'Hội chứng tam chứng nguy kịch: Thân nhiệt sốt cao kết hợp nhịp tim nhanh và độ bão hòa oxy máu SpO2 tụt thấp dưới 90%. Đây là dấu hiệu nghi ngờ nhiễm trùng cấp hoặc suy hô hấp tuần hoàn cấp.';
    doctorAdvice = 'GỌI CẤP CỨU 115 NGAY LẬP TỨC. Cho cụ nằm đầu cao 30-45 độ, nới rộng khuy áo, cho thở oxy nếu có sẵn tại nhà và chườm khăn ấm vào trán/nách/bẹn.';
  } else if (type === 'HIGH_HEART_RATE' || type === 'TACHYCARDIA') {
    const hrMeasuredText = hrVal !== null ? ` (${hrVal} bpm)` : '';
    const hrLimitText = hrThreshold !== null ? ` (> ${hrThreshold} bpm)` : '';
    const isMild = hrVal !== null && hrVal < 125 && level !== 'CRITICAL';
    rootCause = isMild
      ? `Nhịp tim đo được${hrMeasuredText} vượt ngưỡng an toàn${hrLimitText}. Có thể do yếu tố sinh lý tạm thời (vừa ăn uống đồ nóng, vận động nhẹ, thay đổi tư thế đột ngột, lo âu) hoặc sốt, mất nước.`
      : `Nhịp tim đo được${hrMeasuredText} vượt ngưỡng an toàn${hrLimitText} trong lúc người cao tuổi không vận động thể lực. Nguyên nhân có thể do sốt, lo âu căng thẳng, mất nước hoặc rối loạn dẫn truyền tim.`;
    doctorAdvice = 'Cho cụ ngồi nghỉ tĩnh tại nơi thoáng khí, uống một ly nước ấm từng ngụm nhỏ, hướng dẫn hít thở sâu chậm. Nếu nhịp tim không giảm sau 15 phút, liên hệ bác sĩ tim mạch.';
  } else if (type === 'BRADYCARDIA' || type === 'LOW_HEART_RATE') {
    const hrMeasuredText = hrVal !== null ? ` (${hrVal} bpm)` : '';
    const hrLimitText = hrThreshold ?? 50;
    rootCause = `Nhịp tim đo được${hrMeasuredText} giảm xuống dưới ngưỡng an toàn (< ${hrLimitText} bpm), làm giảm cung lượng tim và lưu lượng máu lên não. Nguy cơ choáng váng, ngất xỉu hoặc ngừng tim.`;
    doctorAdvice = 'Đỡ cụ nằm nghỉ trên giường, kê cao chân nhẹ nhàng. Hỏi thăm tri giác, nếu cụ lơ mơ, khó thở hoặc tái nhợt thì cần gọi hỗ trợ y tế khẩn cấp.';
  } else if (type === 'LOW_SPO2' || type === 'HYPOXIA') {
    const spo2MeasuredText = spo2Val !== null ? ` (${spo2Val}%)` : '';
    const spo2LimitText = spo2Threshold ?? 90;
    rootCause = `Nồng độ oxy trong máu SpO2${spo2MeasuredText} dưới ngưỡng an toàn (< ${spo2LimitText}%). Thường do tắc nghẽn đường thở, co thắt phế quản, viêm phổi hoặc suy giảm thông khí.`;
    doctorAdvice = 'Đỡ cụ ngồi thẳng lưng, kiểm tra đường thở xem có đờm nhớt hoặc dị vật không. Mở cửa sổ đón không khí sạch, cho thở oxy lưu lượng 2-3 lít/phút nếu có chỉ định.';
  } else if (type === 'EXERTION_HYPOXIA') {
    rootCause = 'Hiện tượng thiếu oxy khi gắng sức: Tim đập nhanh gắng sức (>100 bpm) kèm SpO2 giảm nhanh (<92%), chứng tỏ tim phổi không đáp ứng kịp nhu cầu oxy.';
    doctorAdvice = 'Yêu cầu cụ dừng ngay mọi hoạt động vận động, ngồi nghỉ ngơi có điểm tựa vững chắc, hít thở đều qua mũi và thở ra từ từ qua miệng.';
  } else if (type === 'FEVER_TACHYCARDIA') {
    rootCause = 'Thân nhiệt sốt kích ứng làm tăng tần số nhịp tim sinh lý. Cứ mỗi độ C tăng thêm, tim thường đập nhanh hơn 8-10 nhịp/phút.';
    doctorAdvice = 'Cho cụ uống nhiều nước (nước lọc, oresol hoặc nước cam), chườm ấm các vị trí mạch lớn, dùng thuốc hạ sốt theo chỉ định của bác sĩ gia đình.';
  } else if (type === 'CARDIO_COLLAPSE') {
    rootCause = 'Tụt nhịp tim kết hợp tụt oxy máu: Cảnh báo suy tuần hoàn hoặc trụy tim mạch nghiêm trọng.';
    doctorAdvice = 'CỰC KỲ KHẨN CẤP: Gọi xe cấp cứu 115 ngay. Kiểm tra mạch cảnh và nhịp thở của cụ. Sẵn sàng ép tim ngoài lồng ngực nếu cụ bất tỉnh mất mạch.';
  } else if (isFall) {
    const audioEvidence = extractAudioEvidence(item);
    if (audioEvidence) {
      const spoken = audioEvidence.transcript || audioEvidence.keyword;
      const audioDesc = spoken ? `${audioEvidence.viLabel} ("${spoken}")` : audioEvidence.viLabel;
      rootCause = `Camera AI phát hiện té ngã thực tế kết hợp xác nhận âm thanh (${audioDesc}).`;
    } else {
      rootCause = 'Camera AI phát hiện té ngã thực tế kết hợp sinh hiệu bất thường từ đồng hồ theo dõi.';
    }
    doctorAdvice = 'Đến kiểm tra ngay tại vị trí cụ ngã! Không vội vàng xốc nách đỡ cụ đứng dậy ngay nếu nghi ngờ gãy xương đùi hoặc chấn thương cổ/lưng.';
  } else if (type === 'ELDERLY_OUT_OF_VIEW') {
    rootCause = 'Người cao tuổi đang được nhận diện khuôn mặt và theo dõi đã di chuyển ra ngoài vùng quan sát của camera.';
    doctorAdvice = 'Kiểm tra lại góc xoay camera hoặc quan sát các khu vực lân cận để đảm bảo người cao tuổi vẫn an toàn.';
  } else if (type === 'ACOUSTIC_DISTRESS') {
    rootCause = 'Hệ thống AI phân tích và nhận diện tín hiệu âm thanh có tần số tương ứng tiếng kêu cứu, la hét hoặc rên rỉ đau đớn.';
    doctorAdvice = 'Bật camera giám sát ngay lập tức hoặc gọi điện thoại trực tiếp cho cụ hoặc người nhà ở gần để xác minh tình huống khẩn cấp.';
  } else if (type === 'LOW_BATTERY' || type === 'DEVICE_BATTERY_DEAD') {
    rootCause = 'Vòng đeo tay BLE thông minh sắp hoặc đã cạn kiệt dung lượng pin, có nguy cơ làm gián đoạn theo dõi sinh tồn liên tục.';
    doctorAdvice = 'Cắm sạc ngay cho vòng đeo tay để không bỏ sót các biến cố sức khỏe của cụ già.';
  } else if (type === 'DEVICE_OFFLINE' || type === 'DEVICE_DISCONNECTED') {
    rootCause = 'Camera AI giám sát (tích hợp hình ảnh và âm thanh) bị mất kết nối mạng hoặc nguồn điện quá 5 phút. Hệ thống tự chuyển sang chế độ theo dõi bằng các cảm biến còn lại.';
    doctorAdvice = 'Kiểm tra lại nguồn điện, Wi-Fi hoặc dây mạng tại khu vực đặt camera để khôi phục giám sát hình ảnh và âm thanh.';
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
