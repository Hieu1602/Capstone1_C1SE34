/**
 * TỔNG QUAN FILE: AppointmentModals.tsx (features/doctor/components)
 * - Vai trò: Tập hợp các modal thao tác lịch khám cho bác sĩ trên Mobile (Hủy lịch hẹn, Hoàn tất ca khám, Chi tiết ca khám và re-export `AppointmentFormModal`).
 * - Nơi sử dụng: Màn hình Quản lý Lịch khám và Dashboard Bác sĩ trên Mobile App.
 * - Luồng dữ liệu: Nhận lịch hẹn mục tiêu `appointment` và callback xử lý -> validate lý do hủy tối thiểu 3 ký tự hoặc dặn dò hoàn tất -> gọi `onConfirm`.
 */

import React, { useState, useEffect } from 'react';
import { View, TouchableOpacity, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText, LocalizedTextInput } from '../../../i18n/LocalizedComponents';
import { formatGenderVN } from '../../../utils/formatters';
import { AppointmentItem, PatientCardData } from './types';
import { formatAppointmentDateTimeLabel } from '../utils/dateUtils';
import { appointmentModalStyles as styles } from './appointments/appointmentModals.styles';
import {
  ThemeProps,
  DialogModal,
  formatModalDateTime,
  formatModalExamType,
  maskPhoneNumber,
} from './appointments/AppointmentModalPrimitives';

export { AppointmentFormModal } from './appointments/AppointmentFormModal';
export type { AppointmentFormModalProps } from './appointments/AppointmentFormModal';

const CANCEL_SUGGESTIONS = [
  'Bệnh nhân có việc đột xuất',
  'Bác sĩ có ca mổ khẩn cấp',
  'Chuyển viện điều trị chuyên khoa',
  'Sức khỏe ổn định, hoãn tái khám',
];

/** Props đầu vào cho modal hủy lịch hẹn khám bệnh trên Mobile Bác sĩ. */
export interface AppointmentCancelModalProps extends ThemeProps {
  /** Cờ bật/tắt hiển thị modal hủy lịch. */
  visible: boolean;
  /** Thông tin lịch hẹn đang được chọn để hủy (`null` khi đóng). */
  appointment: AppointmentItem | null;
  /** Cờ báo request hủy lịch đang chạy (khóa nút xác nhận). */
  isSubmitting: boolean;
  /** Callback xác nhận hủy lịch kèm chuỗi `reason` hợp lệ. */
  onConfirm: (reason: string) => void;
  /** Callback đóng modal và đặt lại form lý do. */
  onClose: () => void;
}

/**
 * Modal cho phép bác sĩ nhập hoặc chọn gợi ý lý do hủy lịch hẹn khám (bắt buộc tối thiểu 3 ký tự).
 */
export const AppointmentCancelModal: React.FC<AppointmentCancelModalProps> = ({
  visible, appointment, isSubmitting, onConfirm, onClose, isDarkMode, colors,
}) => {
  const [reason, setReason] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Xóa trắng lý do hủy lịch và thông báo lỗi mỗi khi mở modal hoặc đổi lịch hẹn.
  useEffect(() => {
    // Chỉ reset lý do hủy và thông báo lỗi khi modal hủy lịch vừa được mở hiển thị.
    if (visible) {
      setReason('');
      setErrorMsg('');
    }
  }, [visible, appointment?.id]);

  /** Đặt lại lý do nhập, xóa thông báo lỗi và đóng modal hủy lịch. */
  const handleClose = () => {
    setReason('');
    setErrorMsg('');
    onClose();
  };
  /** Kiểm tra lý do hủy đạt tối thiểu 3 ký tự trước khi gọi `onConfirm(trimmed)`. */
  const handleConfirm = () => {
    const trimmed = reason.trim();
    // Chặn xác nhận hủy lịch khi lý do sau cắt khoảng trắng ngắn hơn 3 ký tự và hiện lỗi.
    if (trimmed.length < 3) return setErrorMsg('Vui lòng nhập lý do hủy lịch khám (tối thiểu 3 ký tự).');
    setErrorMsg('');
    onConfirm(trimmed);
  };

  // Ngừng render modal hủy lịch khám nếu chưa có dữ liệu lịch hẹn được chọn.
  if (!appointment) return null;

  return (
    <DialogModal visible={visible} onClose={handleClose} icon="close-circle" iconBg="#FEE2E2" iconColor="#EF4444" title="Hủy Lịch Hẹn Khám" isDarkMode={isDarkMode} colors={colors}>
      <View style={[styles.infoCard, { backgroundColor: isDarkMode ? '#0F172A88' : '#F8FAFC', borderColor: colors.border }]}>
        <LocalizedText style={[styles.infoPatient, { color: colors.textPrimary }]}>{appointment.patient_name}</LocalizedText>
        <LocalizedText style={[styles.infoTime, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
          📅 {formatModalDateTime(appointment.scheduled_at)} • 🩺 {formatModalExamType(appointment.exam_type || appointment.visit_type)}
        </LocalizedText>
      </View>

      <LocalizedText style={styles.fieldLabelPrimary}>Lý do hủy lịch (*) :</LocalizedText>
      <LocalizedTextInput
        style={[styles.inputReason, { color: colors.textPrimary, borderColor: errorMsg ? '#EF4444' : colors.border, backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF' }]}
        multiline
        value={reason}
        onChangeText={(t) => { setReason(t); if (errorMsg) setErrorMsg(''); }}
        placeholder="VD: Bệnh nhân có việc gia đình đột xuất / Đã nhập viện điều trị..."
        placeholderTextColor="#94A3B8"
      />

      <View style={styles.quickSuggestionsRow}>
        {CANCEL_SUGGESTIONS.map((sug) => (
          <TouchableOpacity
            key={sug}
            style={[styles.quickPill, { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9', borderColor: reason === sug ? '#EF4444' : isDarkMode ? '#475569' : '#CBD5E1' }]}
            onPress={() => { setReason(sug); if (errorMsg) setErrorMsg(''); }}
          >
            <LocalizedText style={{ fontSize: 11, fontWeight: '500', color: reason === sug ? '#DC2626' : isDarkMode ? '#CBD5E1' : '#475569' }}>{sug}</LocalizedText>
          </TouchableOpacity>
        ))}
      </View>

      {errorMsg ? <LocalizedText style={styles.errorText}>{errorMsg}</LocalizedText> : null}
      <LocalizedText style={[styles.noticeText, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
        ℹ️ Việc hủy lịch sẽ tự động hủy các chuông/thông báo nhắc nhở đã lên lịch cho người nhà bệnh nhân.
      </LocalizedText>

      <View style={styles.dialogFooterRow}>
        <TouchableOpacity style={[styles.btnAction, { flex: 1, borderColor: colors.border }]} onPress={handleClose} disabled={isSubmitting}>
          <LocalizedText style={[styles.btnActionText, { color: isDarkMode ? '#CBD5E1' : '#64748B' }]}>Quay lại</LocalizedText>
        </TouchableOpacity>
        <TouchableOpacity style={styles.btnDangerConfirm} onPress={handleConfirm} disabled={isSubmitting}>
          {isSubmitting ? <ActivityIndicator size="small" color="#FFFFFF" /> : <LocalizedText style={styles.btnWhiteText}>Xác nhận hủy</LocalizedText>}
        </TouchableOpacity>
      </View>
    </DialogModal>
  );
};

// =============================================================
// 3. MODAL XÁC NHẬN ĐÃ KHÁM XONG
// =============================================================
export interface AppointmentCompleteModalProps extends ThemeProps {
  visible: boolean;
  appointment: AppointmentItem | null;
  isSubmitting: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

// Modal xác nhận đã hoàn tất ca khám cho bệnh nhân được chọn.
export const AppointmentCompleteModal: React.FC<AppointmentCompleteModalProps> = ({
  visible, appointment, isSubmitting, onConfirm, onClose, isDarkMode, colors,
}) => {
  // Ngừng render modal xác nhận đã khám xong khi không có thông tin lịch hẹn hợp lệ.
  if (!appointment) return null;
  const subCol = { color: isDarkMode ? '#94A3B8' : '#64748B' };

  return (
    <DialogModal visible={visible} onClose={onClose} icon="checkmark-circle" iconBg="#D1FAE5" iconColor="#059669" title="Xác Nhận Đã Khám Xong" isDarkMode={isDarkMode} colors={colors}>
      <View style={[styles.infoCard, { backgroundColor: isDarkMode ? '#0F172A88' : '#F8FAFC', borderColor: colors.border }]}>
        <LocalizedText style={[styles.infoPatient, { color: colors.textPrimary }]}>{appointment.patient_name}</LocalizedText>
        <LocalizedText style={[styles.infoTime, subCol]}>📅 Thời gian: {formatModalDateTime(appointment.scheduled_at)}</LocalizedText>
        <LocalizedText style={[styles.infoTime, subCol]}>🩺 Chuyên khoa: {formatModalExamType(appointment.exam_type || appointment.visit_type)}</LocalizedText>
        {appointment.location ? <LocalizedText style={[styles.infoTime, subCol]}>📍 Địa điểm: {appointment.location}</LocalizedText> : null}
      </View>

      <LocalizedText style={[styles.confirmPrompt, { color: colors.textPrimary }]}>Bác sĩ xác nhận đã hoàn tất khám cho bệnh nhân?</LocalizedText>
      <LocalizedText style={[styles.confirmDesc, subCol]}>Trạng thái lịch hẹn sẽ được chuyển sang "ĐÃ KHÁM XONG" và đóng tất lại nhắc nhở.</LocalizedText>

      <View style={styles.dialogFooterRow}>
        <TouchableOpacity style={[styles.btnAction, { flex: 1, borderColor: colors.border }]} onPress={onClose} disabled={isSubmitting}>
          <LocalizedText style={[styles.btnActionText, { color: isDarkMode ? '#CBD5E1' : '#64748B' }]}>Quay lại</LocalizedText>
        </TouchableOpacity>
        <TouchableOpacity style={styles.btnSuccessConfirm} onPress={onConfirm} disabled={isSubmitting}>
          {isSubmitting ? <ActivityIndicator size="small" color="#FFFFFF" /> : <LocalizedText style={styles.btnWhiteText}>Xác nhận hoàn tất</LocalizedText>}
        </TouchableOpacity>
      </View>
    </DialogModal>
  );
};

// =============================================================
// 4. MODAL CHI TIẾT LỊCH HẸN KHÁM (BANNER TRANG CHỦ)
// =============================================================
export interface AppointmentDetailModalProps extends ThemeProps {
  visible: boolean;
  appointment: AppointmentItem | null;
  patientInfo?: PatientCardData | null;
  onClose: () => void;
  onReschedule: () => void;
  onStartExam: (patientId: string) => void;
  formatAptTime: (dateStr?: string) => string;
}

// Modal hiển thị thông tin chi tiết lịch hẹn cùng nút dời lịch hoặc bắt đầu khám.
export const AppointmentDetailModal: React.FC<AppointmentDetailModalProps> = ({
  visible, appointment, patientInfo, onClose, onReschedule, onStartExam, isDarkMode, colors,
}) => {
  // Ngừng render modal chi tiết lịch hẹn nếu đối tượng lịch hẹn đang rỗng hoặc chưa chọn.
  if (!appointment) return null;
  const cleanNotes = (appointment.instructions || appointment.clinical_notes || '')
    .replace(/\[ĐÃ XÁC NHẬN ĐÓN TIẾP\]/g, '')
    .trim();
  const rows = [
    { icon: 'person-outline', label: 'Bệnh nhân:', val: `${appointment.patient_name || 'Bệnh nhân'}${patientInfo ? ` (${patientInfo.age ? `${patientInfo.age} tuổi` : ''}${patientInfo.gender ? ` • ${formatGenderVN(patientInfo.gender)}` : ''})` : ''}` },
    { icon: 'time-outline', label: 'Thời gian & Hình thức:', val: `${formatAppointmentDateTimeLabel(appointment.scheduled_at)} • ${appointment.visit_type === 'CLINIC' ? 'Tại phòng khám' : appointment.visit_type === 'TELEHEALTH' ? 'Tư vấn từ xa' : 'Khám tại nhà'}` },
    { icon: 'location-outline', label: 'Địa chỉ khám:', val: appointment.location || patientInfo?.house_address || 'Nhà riêng bệnh nhân' },
    { icon: 'call-outline', label: 'Số điện thoại người nhà:', val: maskPhoneNumber(patientInfo?.emergency_contact_phone) },
    { icon: 'document-text-outline', label: 'Dặn dò y tế / Ghi chú:', val: cleanNotes || 'Khám sức khỏe định kỳ.' },
  ];

  return (
    <DialogModal visible={visible} onClose={onClose} icon="calendar" iconBg="#EFF6FF" iconColor="#2563EB" title="Chi tiết lịch hẹn khám" isDarkMode={isDarkMode} colors={colors} cardStyle={styles.detailCard}>
      <View style={{ gap: 12, marginBottom: 18 }}>
        {rows.map((row, idx) => (
          <View key={idx} style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
            <Ionicons name={row.icon as any} size={18} color="#2563EB" style={{ marginRight: 10, marginTop: 2 }} />
            <View style={{ flex: 1 }}>
              <LocalizedText style={{ fontSize: 12, fontWeight: '600', color: isDarkMode ? '#94A3B8' : '#64748B' }}>{row.label}</LocalizedText>
              <LocalizedText style={[styles.infoPatient, { color: colors.textPrimary }]}>{row.val}</LocalizedText>
            </View>
          </View>
        ))}
      </View>

      <View style={styles.dialogFooterRow}>
        <TouchableOpacity style={[styles.btnAction, { flex: 1, borderColor: colors.border }]} activeOpacity={0.8} onPress={onReschedule}>
          <Ionicons name="calendar-outline" size={16} color={isDarkMode ? '#E2E8F0' : '#475569'} style={{ marginRight: 4 }} />
          <LocalizedText style={[styles.btnActionText, { color: isDarkMode ? '#E2E8F0' : '#475569' }]}>Đổi lịch</LocalizedText>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.btnDangerConfirm, { backgroundColor: '#2563EB' }]} activeOpacity={0.85} onPress={() => onStartExam(appointment.patient_id)}>
          <Ionicons name="medkit" size={16} color="#FFFFFF" style={{ marginRight: 4 }} />
          <LocalizedText style={styles.btnWhiteText}>Bắt đầu khám</LocalizedText>
        </TouchableOpacity>
      </View>
    </DialogModal>
  );
};
