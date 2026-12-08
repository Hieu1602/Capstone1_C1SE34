/**
 * TỔNG QUAN FILE:
 * Hằng số ngày/giờ khám (`DAYS_SHORT`, `STANDARD_EXAM_TYPES`, `TIME_GROUPS`), hàm định dạng và
 * các component nền (`SectionTitle`, `PatientAvatarMini`, `PopoverCard`) cho modal lịch hẹn Bác sĩ.
 */
// Chứa hằng số khung giờ, hàm định dạng ngày giờ, ẩn số điện thoại và các component nền cho modal lịch hẹn.
import React from 'react';
import { View, TouchableOpacity, Modal, KeyboardAvoidingView, Platform, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../../i18n/LocalizedComponents';
import { useKeyboardHeight } from '../../../../hooks/useKeyboardHeight';
import { getPatientAvatarUrl } from '../types';
import { appointmentModalStyles as styles } from './appointmentModals.styles';

// Các hằng số và component nguyên thủy dùng chung cho modal lịch hẹn bác sĩ
/** Định dạng số có 2 chữ số (thêm số 0 ở đầu nếu nhỏ hơn 10). */
export const pad2 = (n: number) => String(n).padStart(2, '0');
/** Nhãn viết tắt các ngày trong tuần bắt đầu từ Chủ nhật. */
export const DAYS_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
/** Danh sách các loại hình khám chuẩn trong modal đặt lịch. */
export const STANDARD_EXAM_TYPES = ['Khám định kỳ', 'Tái khám', 'Khám tổng quát', 'Xét nghiệm', 'Khác'];
/** Các khung giờ khám chia theo buổi sáng, chiều, tối. */
export const TIME_GROUPS = [
  {
    title: 'Buổi sáng (Morning)',
    icon: 'sunny-outline',
    slots: ['07:30', '08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30'],
  },
  {
    title: 'Buổi chiều (Afternoon)',
    icon: 'partly-sunny-outline',
    slots: ['13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00'],
  },
  {
    title: 'Buổi tối (Evening)',
    icon: 'moon-outline',
    slots: ['17:30', '18:00', '18:30', '19:00', '19:30', '20:00'],
  },
];

/** Định dạng chuỗi thời gian ISO sang dạng HH:mm - DD/MM/YYYY. */
export const formatModalDateTime = (dateStr?: string) => {
  if (!dateStr) return '--:--';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${time} - ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
};

/** Chuyển mã loại khám sang tên hiển thị tiếng Việt. */
export const formatModalExamType = (type?: string) =>
  !type
    ? 'Khám sức khỏe định kỳ'
    : type === 'CLINIC'
      ? 'Khám tại phòng khám'
      : type === 'TELEHEALTH'
        ? 'Tư vấn từ xa'
        : type === 'HOME_VISIT'
          ? 'Khám bệnh tại nhà'
          : type;

/** Ẩn bớt số điện thoại để bảo vệ quyền riêng tư khi hiển thị. */
export const maskPhoneNumber = (phone?: string) => {
  const clean = phone?.trim() || '';
  return !clean ? 'Đã bảo mật' : clean.length <= 4 ? '***' : `${clean.slice(0, 3)}****${clean.slice(-3)}`;
};

/** Lấy ngày hẹn mặc định (dùng ngày đã đặt nếu hợp lệ, hoặc 08:30 sáng ngày mai). */
export const getDefaultScheduledDate = (scheduledAt?: string) => {
  if (scheduledAt && !isNaN(new Date(scheduledAt).getTime())) return new Date(scheduledAt);
  const t = new Date();
  t.setDate(t.getDate() + 1);
  t.setHours(8, 30, 0, 0);
  return t;
};

/** Props giao diện sáng/tối truyền vào các component modal. */
export interface ThemeProps {
  isDarkMode: boolean;
  colors: any;
}

/** Tiêu đề mục kèm biểu tượng nhỏ màu xanh. */
export const SectionTitle: React.FC<{ icon: string; label: string }> = ({ icon, label }) => (
  <View style={styles.sectionHeaderRow}>
    <Ionicons name={icon as any} size={15} color="#0284C7" />
    <LocalizedText style={styles.fieldLabelPrimary}>{label}</LocalizedText>
  </View>
);

/** Ảnh đại diện thu nhỏ của bệnh nhân (hoặc chữ cái đầu nếu chưa có ảnh). */
export const PatientAvatarMini: React.FC<{ pat?: any; fallbackName?: string; bg?: string }> = ({
  pat,
  fallbackName,
  bg = '#0284C7',
}) => {
  const rawAvatar =
    pat?.avatar_url ||
    (pat?.name?.includes('Nguyễn Văn A') ? '/static/faces/fc51dc68-3ea2-4394-ac4b-906364ae425d.jpg' : undefined);
  return (
    <View style={[styles.patientAvatarMini, { backgroundColor: bg }]}>
      {rawAvatar ? (
        <Image source={{ uri: getPatientAvatarUrl(rawAvatar)! }} style={styles.avatarFull} resizeMode="cover" />
      ) : (
        <LocalizedText style={styles.patientAvatarMiniText}>
          {(pat?.name || fallbackName || 'C')[0]?.toUpperCase()}
        </LocalizedText>
      )}
    </View>
  );
};

/** Thẻ popover nổi dùng để chọn ngày, giờ, bệnh nhân hoặc loại khám. */
export const PopoverCard: React.FC<
  ThemeProps & {
    visible: boolean;
    title: string;
    titleNode?: React.ReactNode;
    onClose: () => void;
    headerRight?: React.ReactNode;
    children: React.ReactNode;
  }
> = ({ visible, title, titleNode, onClose, isDarkMode, colors, headerRight, children }) => (
  <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <TouchableOpacity style={styles.popoverBackdrop} activeOpacity={1} onPress={onClose}>
      <View
        style={[styles.popoverCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
        onStartShouldSetResponder={() => true}
      >
        <View style={styles.popoverHeader}>
          {titleNode || <LocalizedText style={[styles.popoverTitle, { color: colors.textPrimary }]}>{title}</LocalizedText>}
          {headerRight || (
            <TouchableOpacity onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={20} color="#94A3B8" />
            </TouchableOpacity>
          )}
        </View>
        {children}
      </View>
    </TouchableOpacity>
  </Modal>
);

/** Hộp thoại modal chuẩn có hỗ trợ tránh bàn phím trên iOS/Android. */
export const DialogModal: React.FC<
  ThemeProps & {
    visible: boolean;
    onClose: () => void;
    icon: string;
    iconBg: string;
    iconColor: string;
    title: string;
    cardStyle?: any;
    children: React.ReactNode;
  }
> = ({ visible, onClose, icon, iconBg, iconColor, title, isDarkMode, colors, cardStyle, children }) => {
  const keyboardHeight = useKeyboardHeight();
  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.dialogOverlay, Platform.OS === 'android' && keyboardHeight > 0 ? { paddingBottom: keyboardHeight + 12 } : null]}
      >
        <View
          style={[
            cardStyle || styles.dialogBox,
            { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border },
          ]}
        >
          <View style={styles.dialogHeader}>
            <View style={styles.rowCenter}>
              <View style={[styles.iconCircle, { backgroundColor: iconBg }]}>
                <Ionicons name={icon as any} size={20} color={iconColor} />
              </View>
              <LocalizedText style={[styles.dialogTitle, { color: colors.textPrimary }]}>{title}</LocalizedText>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={22} color="#94A3B8" />
            </TouchableOpacity>
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};
