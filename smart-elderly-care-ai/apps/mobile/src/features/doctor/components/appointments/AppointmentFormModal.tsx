/**
 * TỔNG QUAN FILE: AppointmentFormModal.tsx (apps/mobile/src/features/doctor/components/appointments/AppointmentFormModal.tsx)
 * - Vai trò: Modal biểu mẫu cho Bác sĩ tạo mới hoặc chỉnh sửa lịch hẹn khám, cho phép chọn bệnh nhân,
 *   ngày/khung giờ (tự kiểm tra trùng lịch), hình thức khám (`HOME_VISIT`/`CLINIC`/`TELEHEALTH`), tần suất lặp và bật nhắc loa Edge.
 * - Nơi sử dụng: Màn hình Lịch khám Bác sĩ (`DoctorAppointmentsScreen`) và Danh sách Bệnh nhân (`DoctorPatientsScreen`).
 * - Luồng dữ liệu: Nhận state & setters từ màn hình cha -> đồng bộ ISO `scheduledAt` qua `syncScheduledAt` -> gọi `onSave`.
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View, ScrollView, TouchableOpacity, Modal,
  Switch, ActivityIndicator, KeyboardAvoidingView, Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText, LocalizedTextInput } from '../../../../i18n/LocalizedComponents';
import { useKeyboardHeight } from '../../../../hooks/useKeyboardHeight';
import { AppointmentItem } from '../types';
import { isSameLocalDay } from '../../utils/dateUtils';
import { appointmentModalStyles as styles } from './appointmentModals.styles';
import {
  pad2,
  DAYS_SHORT,
  STANDARD_EXAM_TYPES,
  getDefaultScheduledDate,
  ThemeProps,
  SectionTitle,
  PatientAvatarMini,
} from './AppointmentModalPrimitives';
import { ActiveFormPopover, AppointmentFormPopovers } from './AppointmentFormPopovers';

/** Props đầu vào cho modal biểu mẫu đặt/sửa lịch hẹn AppointmentFormModal. */
export interface AppointmentFormModalProps extends ThemeProps {
  /** Bật/tắt hiển thị modal biểu mẫu. */
  visible: boolean;
  /** `true` nếu đang chỉnh sửa lịch hẹn có sẵn, `false` nếu đang tạo lịch mới. */
  isEditing: boolean;
  /** Danh sách bệnh nhân phụ trách để chọn trong dropdown. */
  patients?: any[];
  /** Danh sách lịch hẹn hiện có dùng để kiểm tra trùng khung giờ (`isSlotBooked`). */
  appointments?: AppointmentItem[];
  /** ID lịch hẹn đang sửa (bỏ qua khỏi kiểm tra trùng slot với chính nó). */
  editingAppointmentId?: string | null;
  /** ID bệnh nhân được chọn. */
  patientId: string;
  /** Họ tên bệnh nhân được chọn. */
  patientName: string;
  /** Thời điểm khám dạng chuỗi ISO 8601. */
  scheduledAt: string;
  /** Lý do / loại khám (ví dụ `'Khám định kỳ'`). */
  examType: string;
  /** Hình thức khám: tại nhà (`HOME_VISIT`), phòng khám (`CLINIC`) hoặc từ xa (`TELEHEALTH`). */
  visitType?: 'HOME_VISIT' | 'CLINIC' | 'TELEHEALTH';
  /** Địa điểm khám (tự điền địa chỉ nhà bệnh nhân nếu là khám tại nhà). */
  location: string;
  /** Dặn dò bác sĩ gửi kèm lịch hẹn. */
  instructions: string;
  /** Cờ bật/tắt phát giọng nói nhắc lịch trên loa thiết bị Edge. */
  enableSpeaker: boolean;
  /** Chu kỳ lặp lại lịch hẹn (`NONE`, `WEEKLY`, `MONTHLY`, `QUARTERLY`). */
  recurrencePattern?: 'NONE' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY';
  /** Số lần lặp lại tối đa cho lịch định kỳ. */
  recurrenceOccurrences?: number;
  /** Cờ báo đang gửi API lưu lịch hẹn. */
  isSubmitting: boolean;
  /** Callback khi bác sĩ chọn một bệnh nhân từ danh sách. */
  onSelectPatient?: (patient: any) => void;
  /** Callback cập nhật tên bệnh nhân. */
  onChangePatientName: (val: string) => void;
  /** Callback cập nhật chuỗi ISO thời gian khám `scheduledAt`. */
  onChangeScheduledAt: (val: string) => void;
  /** Callback cập nhật lý do/loại khám. */
  onChangeExamType: (val: string) => void;
  /** Callback đổi hình thức khám (`HOME_VISIT`/`CLINIC`/`TELEHEALTH`). */
  onChangeVisitType?: (val: 'HOME_VISIT' | 'CLINIC' | 'TELEHEALTH') => void;
  /** Callback cập nhật địa điểm khám. */
  onChangeLocation: (val: string) => void;
  /** Callback cập nhật hướng dẫn/dặn dò. */
  onChangeInstructions: (val: string) => void;
  /** Callback bật/tắt nhắc lịch qua loa thông minh. */
  onToggleEnableSpeaker: (val: boolean) => void;
  /** Callback thay đổi tần suất lặp lại lịch khám. */
  onChangeRecurrencePattern?: (val: 'NONE' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY') => void;
  /** Callback thay đổi số kỳ lặp lại. */
  onChangeRecurrenceOccurrences?: (val: number) => void;
  /** Callback xác nhận lưu lịch hẹn lên máy chủ. */
  onSave: () => void;
  /** Callback đóng modal. */
  onClose: () => void;
}

const VISIT_TYPE_OPTIONS = [
  { key: 'HOME_VISIT' as const, label: 'Tại nhà', icon: 'home' },
  { key: 'CLINIC' as const, label: 'Phòng khám', icon: 'business' },
  { key: 'TELEHEALTH' as const, label: 'Từ xa', icon: 'videocam' },
];

const RECURRENCE_OPTIONS = [
  { key: 'NONE' as const, label: 'Không lặp' },
  { key: 'WEEKLY' as const, label: 'Hàng tuần' },
  { key: 'MONTHLY' as const, label: 'Hàng tháng' },
  { key: 'QUARTERLY' as const, label: 'Hàng quý' },
];

/**
 * Modal biểu mẫu tạo mới hoặc cập nhật lịch khám cho bác sĩ, hỗ trợ kiểm tra trùng slot và lịch tái khám định kỳ.
 *
 * @param props Dữ liệu biểu mẫu lịch khám, danh sách bệnh nhân/lịch hiện có và các callback cập nhật/lưu.
 * @returns Giao diện Modal đặt/sửa lịch hẹn khám bệnh.
 */
export const AppointmentFormModal: React.FC<AppointmentFormModalProps> = ({
  visible, isEditing, patients = [], appointments = [], editingAppointmentId = null, patientId, patientName, scheduledAt,
  examType, visitType = 'HOME_VISIT', location, instructions, enableSpeaker,
  recurrencePattern = 'NONE', recurrenceOccurrences = 1, isSubmitting,
  onSelectPatient, onChangePatientName, onChangeScheduledAt, onChangeExamType,
  onChangeVisitType, onChangeLocation, onChangeInstructions, onToggleEnableSpeaker,
  onChangeRecurrencePattern, onChangeRecurrenceOccurrences, onSave, onClose, isDarkMode, colors,
}) => {
  const insets = useSafeAreaInsets();
  const [activePopover, setActivePopover] = useState<ActiveFormPopover>('NONE');
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [customTimeInput, setCustomTimeInput] = useState('08:30');
  const [selectedDate, setSelectedDate] = useState<Date>(() => getDefaultScheduledDate(scheduledAt));
  const [selectedTimeSlot, setSelectedTimeSlot] = useState<string>('08:30');
  const [calendarViewDate, setCalendarViewDate] = useState<Date>(new Date());
  const [calendarPickerMode, setCalendarPickerMode] = useState<'DAY' | 'MONTH_YEAR'>('DAY');

  // Chuẩn hóa giờ phút từ chuỗi chọn (mặc định 08:30 nếu sai), ghép vào ngày hẹn và đồng bộ chuỗi ISO.
  const syncScheduledAt = (date: Date, timeSlot: string) => {
    const m = timeSlot.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    const parsedH = m ? Number(m[1]) : NaN;
    const parsedM = m ? Number(m[2]) : NaN;
    const hours = Number.isFinite(parsedH) ? parsedH : 8;
    const minutes = Number.isFinite(parsedM) ? parsedM : 30;
    const normSlot = `${pad2(hours)}:${pad2(minutes)}`;
    const target = new Date(date);
    target.setHours(hours, minutes, 0, 0);
    setSelectedDate(target);
    setSelectedTimeSlot(normSlot);
    setCustomTimeInput(normSlot);
    onChangeScheduledAt(target.toISOString());
  };

  // Tự động điền địa chỉ nhà của bệnh nhân vào ô địa điểm khám hoặc dùng chuỗi mặc định khám tại gia.
  const applyHomeLocation = (pat?: any) =>
    onChangeLocation(pat?.house_address ? `Tại nhà: ${pat.house_address}` : 'Tại nhà bệnh nhân (Khám tại gia)');

  // Khởi tạo lại ngày, khung giờ và ô nhập giờ tùy chỉnh từ scheduledAt mỗi khi mở modal form lịch hẹn.
  useEffect(() => {
    if (!visible) return;
    const d = getDefaultScheduledDate(scheduledAt);
    const time = scheduledAt && !isNaN(new Date(scheduledAt).getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '08:30';
    setSelectedDate(d);
    setCalendarViewDate(new Date(d.getFullYear(), d.getMonth(), 1));
    setSelectedTimeSlot(time);
    setCustomTimeInput(time);
    if (!scheduledAt) onChangeScheduledAt(d.toISOString());

    if (patients?.length > 0 && (!patientId || !patients.some((p) => String(p.id) === String(patientId)))) {
      const defaultPat = patients[0];
      onSelectPatient ? onSelectPatient(defaultPat) : onChangePatientName(defaultPat.name);
      if (visitType === 'HOME_VISIT') applyHomeLocation(defaultPat);
    }
    if (!examType) onChangeExamType('Khám định kỳ');
  }, [visible]);

  const selectedPatientObj = useMemo(() => patients.find((p) => String(p.id) === String(patientId)) || patients[0], [patients, patientId]);
  const formattedDateShort = `${DAYS_SHORT[selectedDate.getDay()]}, ${pad2(selectedDate.getDate())}/${pad2(selectedDate.getMonth() + 1)}/${selectedDate.getFullYear()}`;
  const isStandardExam = STANDARD_EXAM_TYPES.slice(0, 4).includes(examType);
  const isCustomExamType = !isStandardExam;
  const examTypeDisplay = isStandardExam ? examType : (examType ? `Khác: ${examType}` : 'Chọn lý do khám');

  // Dựng danh sách các ô ngày trong tháng đang mở kèm cờ hôm nay, ngày đã chọn và ngày quá khứ
  const calendarDays = useMemo(() => {
    const y = calendarViewDate.getFullYear(), m = calendarViewDate.getMonth();
    const firstDay = new Date(y, m, 1).getDay(), totalDays = new Date(y, m + 1, 0).getDate();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return Array.from({ length: firstDay + totalDays }, (_, idx) => {
      const dayNum = idx < firstDay ? -firstDay + idx + 1 : idx - firstDay + 1;
      const d = new Date(y, m, dayNum);
      return { date: d, current: idx >= firstDay, selected: idx >= firstDay && d.toDateString() === selectedDate.toDateString(), past: d < today };
    });
  }, [calendarViewDate, selectedDate]);

  // Kiểm tra khung giờ đặt khám có bị trùng lịch hẹn khác trong ngày cùng khoảng đệm thời gian không.
  const isSlotBooked = (slotStr: string): boolean => {
    const m = slotStr.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!m) return false;
    const slotMins = Number(m[1]) * 60 + Number(m[2]);
    return appointments.some((apt) => {
      // Bỏ qua lịch đã hủy, lịch đang sửa, lịch khác ngày hoặc sai định dạng giờ khi kiểm tra trùng slot.
      if (apt.status === 'CANCELLED') return false;
      if (editingAppointmentId && String(apt.id) === String(editingAppointmentId)) return false;
      if (!apt.scheduled_at || !isSameLocalDay(apt.scheduled_at, selectedDate)) return false;
      const d = new Date(apt.scheduled_at);
      if (isNaN(d.getTime())) return false;
      const aptMins = d.getHours() * 60 + d.getMinutes();
      const bufferMins =
        visitType === 'HOME_VISIT' || apt.visit_type === 'HOME_VISIT'
          ? 60
          : apt.duration_minutes || 30;
      return Math.abs(slotMins - aptMins) < bufferMins;
    });
  };

  // Kiểm tra khung giờ nhập vào đã trôi qua so với hiện tại nếu ngày chọn là hôm nay.
  const isSlotPast = (slotStr: string): boolean => {
    if (!isSameLocalDay(selectedDate, new Date())) return false;
    const m = slotStr.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!m) return false;
    const candidate = new Date(selectedDate);
    candidate.setHours(Number(m[1]), Number(m[2]), 0, 0);
    return candidate.getTime() <= Date.now();
  };

  const fieldBg = isDarkMode ? '#0F172A' : '#F8FAFC';

  const keyboardHeight = useKeyboardHeight();
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const sectionY = useRef<Record<string, number>>({});
  // Lưu tọa độ dọc của từng vùng nhập liệu trong form để phục vụ cuộn màn hình khi mở bàn phím.
  const trackSection = (key: string) => (e: any) => {
    sectionY.current[key] = e.nativeEvent.layout.y;
  };
  // Tự động cuộn form tới ô nhập liệu vừa chọn sau độ trễ bàn phím để tránh bị che khuất.
  const scrollToSection = (key: string) => () => {
    setTimeout(() => {
      const y = sectionY.current[key];
      if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
    }, 280);
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.sheetOverlay, Platform.OS === 'android' && keyboardHeight > 0 ? { paddingBottom: keyboardHeight } : null]}
      >
        <View style={[styles.sheetBox, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}>
          <View style={[styles.sheetHeader, { borderBottomColor: colors.border }]}>
            <View style={[styles.rowCenter, { gap: 8 }]}>
              <View style={styles.headerIconWrap}>
                <Ionicons name="calendar" size={18} color="#0284C7" />
              </View>
              <View>
                <LocalizedText style={[styles.sheetTitle, { color: colors.textPrimary }]}>
                  {isEditing ? 'Chỉnh Sửa Lịch Khám' : 'Đặt Lịch Tái Khám Mới'}
                </LocalizedText>
                <LocalizedText style={[styles.sheetSubtitle, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
                  {isEditing
                    ? 'Cập nhật thời gian & gửi yêu cầu xác nhận lại tới gia đình'
                    : 'Lập kế hoạch khám & gửi xác nhận tới người nhà'}
                </LocalizedText>
              </View>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={24} color="#94A3B8" />
            </TouchableOpacity>
          </View>

          <ScrollView ref={scrollRef} showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollBody} keyboardShouldPersistTaps="handled">
            {/* 1. Chọn Bệnh nhân */}
            <View style={styles.sectionBlock} onLayout={trackSection('patient')}>
              <SectionTitle icon="person" label="Chọn bệnh nhân (*)" />
              {patients?.length > 0 ? (
                <TouchableOpacity style={[styles.dropdownTrigger, { backgroundColor: fieldBg, borderColor: colors.border }]} activeOpacity={0.7} onPress={() => setActivePopover('PATIENT')}>
                  <View style={[styles.rowCenter, { flex: 1, gap: 10 }]}>
                    <PatientAvatarMini pat={selectedPatientObj} fallbackName={patientName} />
                    <View style={{ flex: 1 }}>
                      <LocalizedText style={[styles.dropdownValueText, { color: colors.textPrimary }]} numberOfLines={1}>
                        {selectedPatientObj?.name || patientName || 'Chọn bệnh nhân'}
                      </LocalizedText>
                      <LocalizedText style={styles.dropdownSubText} numberOfLines={1}>
                        {selectedPatientObj?.age ? `${selectedPatientObj.age} tuổi` : 'Người cao tuổi'}
                        {selectedPatientObj?.house_address ? ` • ${selectedPatientObj.house_address}` : ''}
                      </LocalizedText>
                    </View>
                  </View>
                  <Ionicons name="chevron-down" size={18} color="#94A3B8" />
                </TouchableOpacity>
              ) : (
                <LocalizedTextInput style={[styles.inputField, { color: colors.textPrimary, borderColor: colors.border }]} value={patientName} onChangeText={onChangePatientName} onFocus={scrollToSection('patient')} placeholder="Nhập tên bệnh nhân" placeholderTextColor="#94A3B8" />
              )}
            </View>

            {/* 2. Chọn Thời gian */}
            <View style={styles.sectionBlock}>
              <SectionTitle icon="time" label="Thời gian tái khám (*)" />
              <View style={styles.rowGap10}>
                {[
                  { icon: 'calendar-outline', label: 'Ngày khám', val: formattedDateShort, pop: 'DATE' as const },
                  { icon: 'time-outline', label: 'Giờ khám', val: selectedTimeSlot, pop: 'TIME' as const },
                ].map((box) => (
                  <TouchableOpacity key={box.label} style={[styles.dateTimeInputBox, { backgroundColor: fieldBg, borderColor: colors.border }]} activeOpacity={0.7} onPress={() => setActivePopover(box.pop)}>
                    <Ionicons name={box.icon as any} size={17} color="#0284C7" style={{ marginRight: 8 }} />
                    <View style={{ flex: 1 }}>
                      <LocalizedText style={styles.inputMiniLabel}>{box.label}</LocalizedText>
                      <LocalizedText style={[styles.dateTimeValueText, { color: colors.textPrimary }]}>{box.val}</LocalizedText>
                    </View>
                    <Ionicons name="chevron-down" size={15} color="#94A3B8" />
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* 3. Hình thức khám & Địa điểm */}
            <View style={styles.sectionBlock} onLayout={trackSection('location')}>
              <SectionTitle icon="medical" label="Hình thức & Địa điểm (*)" />
              <View style={[styles.pillSwitchContainer, { backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9' }]}>
                {VISIT_TYPE_OPTIONS.map((item) => {
                  const active = visitType === item.key;
                  return (
                    <TouchableOpacity
                      key={item.key}
                      style={[
                        styles.pillSwitchBtn,
                        active
                          ? { backgroundColor: '#2563EB', shadowColor: '#2563EB', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.25, shadowRadius: 4, elevation: 3 }
                          : { backgroundColor: 'transparent' },
                      ]}
                      onPress={() => {
                        onChangeVisitType?.(item.key);
                        if (item.key === 'HOME_VISIT') {
                          applyHomeLocation(selectedPatientObj);
                        } else if (item.key === 'TELEHEALTH') {
                          onChangeLocation('Tư vấn trực tuyến (Telehealth)');
                        } else {
                          onChangeLocation('Phòng khám Bác sĩ Gia đình SECA');
                        }
                      }}
                    >
                      <Ionicons
                        name={item.icon as any}
                        size={15}
                        color={active ? '#FFFFFF' : (isDarkMode ? '#94A3B8' : '#64748B')}
                        style={{ marginRight: 6 }}
                      />
                      <LocalizedText
                        style={{
                          color: active ? '#FFFFFF' : (isDarkMode ? '#94A3B8' : '#64748B'),
                          fontSize: 12,
                          fontWeight: active ? '700' : '600',
                        }}
                      >
                        {item.label}
                      </LocalizedText>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <LocalizedTextInput
                style={[styles.inputField, { marginTop: 10, color: colors.textPrimary, borderColor: colors.border }]}
                value={location}
                onChangeText={onChangeLocation}
                onFocus={scrollToSection('location')}
                placeholder="Địa chỉ nhà cụ hoặc phòng khám..."
                placeholderTextColor="#94A3B8"
              />
            </View>

            {/* 4. Chuyên khoa / Lý do khám */}
            <View style={styles.sectionBlock} onLayout={trackSection('exam')}>
              <SectionTitle icon="clipboard" label="Chuyên khoa / Lý do khám (*)" />
              <TouchableOpacity style={[styles.dropdownTrigger, { backgroundColor: fieldBg, borderColor: colors.border }]} activeOpacity={0.7} onPress={() => setActivePopover('EXAM')}>
                <LocalizedText style={[styles.dropdownValueText, { color: colors.textPrimary, flex: 1 }]} numberOfLines={1}>{examTypeDisplay}</LocalizedText>
                <Ionicons name="chevron-down" size={18} color="#94A3B8" />
              </TouchableOpacity>
              {(isCustomExamType || examType === 'Khác') && (
                <LocalizedTextInput style={[styles.inputField, { marginTop: 8, color: colors.textPrimary, borderColor: colors.border }]} value={examType === 'Khác' ? '' : examType} onChangeText={onChangeExamType} onFocus={scrollToSection('exam')} placeholder="Nhập lý do / chuyên khoa khám cụ thể..." placeholderTextColor="#94A3B8" />
              )}
            </View>

            {/* 5. Dặn dò chuẩn bị */}
            <View style={styles.sectionBlock} onLayout={trackSection('instructions')}>
              <SectionTitle icon="chatbubble-ellipses" label="Dặn dò chuẩn bị trước khám" />
              <LocalizedTextInput style={[styles.inputField, { height: 52, textAlignVertical: 'top', color: colors.textPrimary, borderColor: colors.border }]} multiline value={instructions} onChangeText={onChangeInstructions} onFocus={scrollToSection('instructions')} placeholder="Nhập lời dặn của bác sĩ nếu có..." placeholderTextColor="#94A3B8" />
            </View>

            {/* 6. Accordion: Tuỳ chọn nâng cao */}
            <View style={{ marginTop: 4, marginBottom: 8 }}>
              <TouchableOpacity style={[styles.accordionHeader, { backgroundColor: fieldBg, borderColor: colors.border }]} activeOpacity={0.7} onPress={() => setIsAdvancedOpen(!isAdvancedOpen)}>
                <LocalizedText style={[styles.accordionTitle, { color: colors.textPrimary }]}>⚙️ Tuỳ chọn nâng cao</LocalizedText>
                <Ionicons name={isAdvancedOpen ? 'chevron-up' : 'chevron-down'} size={18} color="#94A3B8" />
              </TouchableOpacity>

              {isAdvancedOpen && (
                <View style={[styles.accordionContent, { borderColor: colors.border, backgroundColor: isDarkMode ? '#0F1E33' : '#F8FAFC' }]}>
                  {!isEditing && (
                    <View style={{ marginBottom: 12 }}>
                      <LocalizedText style={[styles.subFieldLabel, { color: isDarkMode ? '#CBD5E1' : '#334155' }]}>Lịch khám định kỳ (Chu kỳ lặp):</LocalizedText>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {RECURRENCE_OPTIONS.map((item) => {
                          const active = recurrencePattern === item.key;
                          return (
                            <TouchableOpacity
                              key={item.key}
                              style={[styles.recurrenceOptionPill, active ? styles.activePill : { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}
                              onPress={() => {
                                onChangeRecurrencePattern?.(item.key);
                                if (item.key !== 'NONE' && recurrenceOccurrences < 2) {
                                  onChangeRecurrenceOccurrences?.(2);
                                }
                              }}
                            >
                              <LocalizedText style={{ fontSize: 11, color: active ? '#FFFFFF' : colors.textPrimary, fontWeight: active ? '700' : '500' }}>{item.label}</LocalizedText>
                            </TouchableOpacity>
                          );
                        })}
                      </View>

                      {recurrencePattern !== 'NONE' && (
                        <View style={[styles.occurrencesBox, { backgroundColor: isDarkMode ? '#1E293B' : '#EFF6FF' }]}>
                          <LocalizedText style={[styles.occurrencesLabel, { color: isDarkMode ? '#CBD5E1' : '#1E293B' }]}>Số đợt khám định kỳ tự động:</LocalizedText>
                          <View style={[styles.rowCenter, { gap: 10 }]}>
                            <TouchableOpacity style={styles.stepperBtn} onPress={() => onChangeRecurrenceOccurrences?.(Math.max(2, recurrenceOccurrences - 1))}>
                              <Ionicons name="remove" size={16} color="#0284C7" />
                            </TouchableOpacity>
                            <LocalizedText style={[styles.stepperValue, { color: colors.textPrimary }]}>{recurrenceOccurrences}</LocalizedText>
                            <TouchableOpacity style={styles.stepperBtn} onPress={() => onChangeRecurrenceOccurrences?.(Math.min(12, recurrenceOccurrences + 1))}>
                              <Ionicons name="add" size={16} color="#0284C7" />
                            </TouchableOpacity>
                          </View>
                        </View>
                      )}
                    </View>
                  )}

                  <View style={styles.rowCenter}>
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <View style={[styles.rowCenter, { gap: 6 }]}>
                        <Ionicons name="volume-high" size={16} color="#0284C7" />
                        <LocalizedText style={[styles.switchTitle, { color: colors.textPrimary }]}>Phát loa thông minh Hub AI</LocalizedText>
                      </View>
                      <LocalizedText style={[styles.switchSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
                        Tự động phát giọng nói nhắc nhở tại nhà bệnh nhân trước giờ khám 24h & 2h
                      </LocalizedText>
                    </View>
                    <Switch value={enableSpeaker} onValueChange={onToggleEnableSpeaker} trackColor={{ false: '#CBD5E1', true: '#2563EB' }} thumbColor="#FFFFFF" {...({ activeThumbColor: '#FFFFFF', activeTrackColor: '#2563EB' } as any)} />
                  </View>
                </View>
              )}
            </View>
          </ScrollView>

          <View style={[styles.modalFooter, { borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, 14), backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}>
            <TouchableOpacity style={[styles.btnAction, { borderColor: colors.border }]} onPress={onClose} activeOpacity={0.7}>
              <LocalizedText style={[styles.btnActionText, { color: isDarkMode ? '#CBD5E1' : '#64748B' }]}>Hủy</LocalizedText>
            </TouchableOpacity>
            <TouchableOpacity style={styles.btnSavePrimary} onPress={onSave} disabled={isSubmitting} activeOpacity={0.85}>
              {isSubmitting ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <View style={[styles.rowCenter, { gap: 6 }]}>
                  <Ionicons name="checkmark-sharp" size={18} color="#FFFFFF" />
                  <LocalizedText style={styles.btnSavePrimaryText}>{isEditing ? 'Cập nhật lịch khám' : 'Xác nhận tạo lịch'}</LocalizedText>
                </View>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>

      <AppointmentFormPopovers
        activePopover={activePopover}
        setActivePopover={setActivePopover}
        patients={patients}
        patientId={patientId}
        visitType={visitType}
        onSelectPatient={onSelectPatient}
        onChangePatientName={onChangePatientName}
        applyHomeLocation={applyHomeLocation}
        calendarViewDate={calendarViewDate}
        setCalendarViewDate={setCalendarViewDate}
        calendarPickerMode={calendarPickerMode}
        setCalendarPickerMode={setCalendarPickerMode}
        calendarDays={calendarDays}
        selectedDate={selectedDate}
        selectedTimeSlot={selectedTimeSlot}
        customTimeInput={customTimeInput}
        setCustomTimeInput={setCustomTimeInput}
        syncScheduledAt={syncScheduledAt}
        isSlotBooked={isSlotBooked}
        isSlotPast={isSlotPast}
        examType={examType}
        isCustomExamType={isCustomExamType}
        onChangeExamType={onChangeExamType}
        fieldBg={fieldBg}
        isDarkMode={isDarkMode}
        colors={colors}
      />
    </Modal>
  );
};
