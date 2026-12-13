/**
 * TỔNG QUAN FILE:
 * Tập hợp 4 popover nổi phục vụ biểu mẫu đặt/sửa lịch hẹn khám của Bác sĩ:
 * chọn bệnh nhân, chọn ngày trên lịch tháng, chọn khung giờ trống và chọn loại hình khám.
 */
// Các popover nổi chọn bệnh nhân, ngày khám, khung giờ tùy chỉnh và loại hình khám cho form lịch hẹn.
import React from 'react';
import { View, ScrollView, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText, LocalizedTextInput, LocalizedAlert } from '../../../../i18n/LocalizedComponents';
import { appointmentModalStyles as styles } from './appointmentModals.styles';
import {
  DAYS_SHORT,
  STANDARD_EXAM_TYPES,
  TIME_GROUPS,
  ThemeProps,
  PatientAvatarMini,
  PopoverCard,
} from './AppointmentModalPrimitives';

export type ActiveFormPopover = 'NONE' | 'PATIENT' | 'DATE' | 'TIME' | 'EXAM';

interface CalendarDayItem {
  date: Date;
  current: boolean;
  selected: boolean;
  past: boolean;
}

interface AppointmentFormPopoversProps extends ThemeProps {
  activePopover: ActiveFormPopover;
  setActivePopover: (p: ActiveFormPopover) => void;
  patients: any[];
  patientId: string;
  visitType: 'HOME_VISIT' | 'CLINIC' | 'TELEHEALTH';
  onSelectPatient?: (patient: any) => void;
  onChangePatientName: (val: string) => void;
  applyHomeLocation: (pat?: any) => void;
  calendarViewDate: Date;
  setCalendarViewDate: (d: Date) => void;
  calendarPickerMode: 'DAY' | 'MONTH_YEAR';
  setCalendarPickerMode: React.Dispatch<React.SetStateAction<'DAY' | 'MONTH_YEAR'>>;
  calendarDays: CalendarDayItem[];
  selectedDate: Date;
  selectedTimeSlot: string;
  customTimeInput: string;
  setCustomTimeInput: (v: string) => void;
  syncScheduledAt: (date: Date, timeSlot: string) => void;
  isSlotBooked: (slotStr: string) => boolean;
  isSlotPast: (slotStr: string) => boolean;
  examType: string;
  isCustomExamType: boolean;
  onChangeExamType: (val: string) => void;
  fieldBg: string;
}

// Hiển thị các popover chọn bệnh nhân, ngày, giờ và loại khám trong form
export const AppointmentFormPopovers: React.FC<AppointmentFormPopoversProps> = ({
  activePopover,
  setActivePopover,
  patients,
  patientId,
  visitType,
  onSelectPatient,
  onChangePatientName,
  applyHomeLocation,
  calendarViewDate,
  setCalendarViewDate,
  calendarPickerMode,
  setCalendarPickerMode,
  calendarDays,
  selectedDate,
  selectedTimeSlot,
  customTimeInput,
  setCustomTimeInput,
  syncScheduledAt,
  isSlotBooked,
  isSlotPast,
  examType,
  isCustomExamType,
  onChangeExamType,
  fieldBg,
  isDarkMode,
  colors,
}) => (
  <>
    {/* POPOVER 1: Chọn Bệnh Nhân */}
    <PopoverCard visible={activePopover === 'PATIENT'} title="Chọn Bệnh Nhân" onClose={() => setActivePopover('NONE')} isDarkMode={isDarkMode} colors={colors}>
      <ScrollView style={{ maxHeight: 260 }} showsVerticalScrollIndicator={false}>
        {patients.map((pat) => {
          const isSelected = String(pat.id) === String(patientId);
          return (
            <TouchableOpacity
              key={String(pat.id)}
              style={[styles.popoverOptionRow, { backgroundColor: isSelected ? (isDarkMode ? '#0F2942' : '#F0F9FF') : 'transparent' }]}
              onPress={() => {
                onSelectPatient ? onSelectPatient(pat) : onChangePatientName(pat.name);
                if (visitType === 'HOME_VISIT') applyHomeLocation(pat);
                setActivePopover('NONE');
              }}
            >
              <PatientAvatarMini pat={pat} bg={isSelected ? '#0284C7' : '#94A3B8'} />
              <View style={{ flex: 1, marginLeft: 10 }}>
                <LocalizedText style={{ fontSize: 12.5, color: isSelected ? '#0284C7' : colors.textPrimary, fontWeight: isSelected ? '700' : '500' }}>{pat.name}</LocalizedText>
                <LocalizedText style={styles.dropdownSubText}>
                  {pat.age ? `${pat.age} tuổi` : 'Người cao tuổi'}{pat.house_address ? ` • ${pat.house_address}` : ''}
                </LocalizedText>
              </View>
              {isSelected && <Ionicons name="checkmark-circle" size={18} color="#0284C7" />}
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </PopoverCard>

    {/* POPOVER 2: Chọn Ngày Khám */}
    <PopoverCard
      visible={activePopover === 'DATE'}
      title={`Tháng ${calendarViewDate.getMonth() + 1}/${calendarViewDate.getFullYear()}`}
      titleNode={
        <TouchableOpacity
          style={[styles.rowCenter, { gap: 5, paddingVertical: 4, paddingHorizontal: 8, borderRadius: 8, backgroundColor: isDarkMode ? '#0F2942' : '#EFF6FF' }]}
          activeOpacity={0.75}
          onPress={() => setCalendarPickerMode((prev) => (prev === 'DAY' ? 'MONTH_YEAR' : 'DAY'))}
        >
          <LocalizedText style={[styles.popoverTitle, { color: '#0284C7' }]}>
            {`Tháng ${calendarViewDate.getMonth() + 1}/${calendarViewDate.getFullYear()}`}
          </LocalizedText>
          <Ionicons name={calendarPickerMode === 'MONTH_YEAR' ? 'caret-up' : 'caret-down'} size={13} color="#0284C7" />
        </TouchableOpacity>
      }
      onClose={() => { setCalendarPickerMode('DAY'); setActivePopover('NONE'); }}
      isDarkMode={isDarkMode}
      colors={colors}
      headerRight={
        calendarPickerMode === 'DAY' ? (
          <View style={[styles.rowCenter, { gap: 8 }]}>
            {[-1, 1].map((delta) => (
              <TouchableOpacity key={delta} style={styles.calendarNavBtn} onPress={() => setCalendarViewDate(new Date(calendarViewDate.getFullYear(), calendarViewDate.getMonth() + delta, 1))}>
                <Ionicons name={delta < 0 ? 'chevron-back' : 'chevron-forward'} size={18} color="#0284C7" />
              </TouchableOpacity>
            ))}
          </View>
        ) : (
          <TouchableOpacity onPress={() => setCalendarPickerMode('DAY')} hitSlop={8}>
            <LocalizedText style={{ fontSize: 12, fontWeight: '700', color: '#0284C7' }}>Quay lại</LocalizedText>
          </TouchableOpacity>
        )
      }
    >
      {calendarPickerMode === 'MONTH_YEAR' ? (
        <View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <TouchableOpacity
              style={styles.calendarNavBtn}
              onPress={() => setCalendarViewDate(new Date(calendarViewDate.getFullYear() - 1, calendarViewDate.getMonth(), 1))}
            >
              <Ionicons name="chevron-back" size={16} color="#0284C7" />
            </TouchableOpacity>
            <LocalizedText style={{ fontSize: 14, fontWeight: '800', color: colors.textPrimary }}>
              Năm {calendarViewDate.getFullYear()}
            </LocalizedText>
            <TouchableOpacity
              style={styles.calendarNavBtn}
              onPress={() => setCalendarViewDate(new Date(calendarViewDate.getFullYear() + 1, calendarViewDate.getMonth(), 1))}
            >
              <Ionicons name="chevron-forward" size={16} color="#0284C7" />
            </TouchableOpacity>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingBottom: 10 }}>
            {[2024, 2025, 2026, 2027, 2028, 2029].map((yr) => {
              const activeYr = calendarViewDate.getFullYear() === yr;
              return (
                <TouchableOpacity
                  key={yr}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 14,
                    backgroundColor: activeYr ? '#0284C7' : (isDarkMode ? '#0F172A' : '#F1F5F9'),
                  }}
                  onPress={() => setCalendarViewDate(new Date(yr, calendarViewDate.getMonth(), 1))}
                >
                  <LocalizedText style={{ fontSize: 12, fontWeight: '700', color: activeYr ? '#FFFFFF' : colors.textPrimary }}>
                    {yr}
                  </LocalizedText>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {Array.from({ length: 12 }, (_, mIdx) => {
              const activeMonth = calendarViewDate.getMonth() === mIdx;
              return (
                <TouchableOpacity
                  key={mIdx}
                  style={{
                    width: '22.8%',
                    paddingVertical: 10,
                    borderRadius: 10,
                    alignItems: 'center',
                    backgroundColor: activeMonth ? '#0284C7' : (isDarkMode ? '#0F172A' : '#F8FAFC'),
                    borderWidth: 1,
                    borderColor: activeMonth ? '#0284C7' : colors.border,
                  }}
                  onPress={() => {
                    setCalendarViewDate(new Date(calendarViewDate.getFullYear(), mIdx, 1));
                    setCalendarPickerMode('DAY');
                  }}
                >
                  <LocalizedText style={{ fontSize: 12.5, fontWeight: activeMonth ? '800' : '600', color: activeMonth ? '#FFFFFF' : colors.textPrimary }}>
                    T{mIdx + 1}
                  </LocalizedText>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : (
        <>
          <View style={styles.calendarWeekRow}>
            {DAYS_SHORT.map((d) => <LocalizedText key={d} style={styles.calendarWeekText}>{d}</LocalizedText>)}
          </View>
          <View style={styles.calendarGrid}>
            {calendarDays.map((dayItem, idx) => (
              <TouchableOpacity
                key={idx}
                style={[styles.calendarCell, dayItem.selected && { backgroundColor: '#0284C7' }]}
                disabled={!dayItem.current || dayItem.past}
                onPress={() => { syncScheduledAt(dayItem.date, selectedTimeSlot); setCalendarPickerMode('DAY'); setActivePopover('NONE'); }}
              >
                <LocalizedText style={{ fontSize: 12, color: !dayItem.current ? '#CBD5E1' : dayItem.past ? '#94A3B8' : dayItem.selected ? '#FFFFFF' : colors.textPrimary, fontWeight: dayItem.selected ? '800' : '600' }}>
                  {dayItem.date.getDate()}
                </LocalizedText>
              </TouchableOpacity>
            ))}
          </View>
        </>
      )}
      <TouchableOpacity style={styles.calendarCloseBtn} onPress={() => { setCalendarPickerMode('DAY'); setActivePopover('NONE'); }}>
        <LocalizedText style={{ color: '#0284C7', fontWeight: '700', fontSize: 12 }}>Đóng</LocalizedText>
      </TouchableOpacity>
    </PopoverCard>

    {/* POPOVER 3: Chọn Giờ Khám */}
    <PopoverCard visible={activePopover === 'TIME'} title="Chọn Khung Giờ Khám" onClose={() => setActivePopover('NONE')} isDarkMode={isDarkMode} colors={colors}>
      <ScrollView style={{ maxHeight: 340 }} showsVerticalScrollIndicator={false}>
        {TIME_GROUPS.map((group) => (
          <View key={group.title} style={{ marginBottom: 14 }}>
            <View style={[styles.rowCenter, { gap: 6, marginBottom: 8 }]}>
              <Ionicons name={group.icon as any} size={15} color="#2563EB" />
              <LocalizedText style={{ fontSize: 12.5, fontWeight: '700', color: isDarkMode ? '#93C5FD' : '#1D4ED8' }}>
                {group.title}
              </LocalizedText>
            </View>
            <View style={styles.timeSlotGrid}>
              {group.slots.map((slot) => {
                const active = selectedTimeSlot === slot;
                const booked = isSlotBooked(slot);
                const past = isSlotPast(slot);
                const unavailable = booked || past;
                return (
                  <TouchableOpacity
                    key={slot}
                    disabled={unavailable}
                    style={[
                      styles.timeSlotBtn,
                      unavailable
                        ? {
                            backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9',
                            borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                            opacity: 0.55,
                          }
                        : active
                        ? { backgroundColor: '#2563EB', borderColor: '#2563EB' }
                        : { backgroundColor: fieldBg, borderColor: colors.border },
                    ]}
                    onPress={() => {
                      syncScheduledAt(selectedDate, slot);
                      setCustomTimeInput(slot);
                      setActivePopover('NONE');
                    }}
                  >
                    <LocalizedText
                      style={{
                        fontSize: 12,
                        color: unavailable ? '#94A3B8' : active ? '#FFFFFF' : colors.textPrimary,
                        fontWeight: active ? '700' : '500',
                        textDecorationLine: unavailable ? 'line-through' : 'none',
                      }}
                    >
                      {slot}
                    </LocalizedText>
                    {unavailable && (
                      <LocalizedText style={{ fontSize: 9.5, color: booked ? '#DC2626' : '#64748B', fontWeight: '700', marginTop: 1 }}>
                        {booked ? 'Đã kín' : 'Đã qua'}
                      </LocalizedText>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        ))}
      </ScrollView>
      <View style={[styles.customTimeRow, { borderTopColor: colors.border, marginTop: 4 }]}>
        <LocalizedTextInput
          style={[styles.inputField, { flex: 1, paddingVertical: 6, fontSize: 12, color: colors.textPrimary, borderColor: colors.border }]}
          value={customTimeInput}
          onChangeText={setCustomTimeInput}
          placeholder="HH:mm (vd: 08:15)"
          placeholderTextColor="#94A3B8"
          maxLength={5}
        />
        <TouchableOpacity
          style={styles.btnConfirmSmall}
          onPress={() => {
            const trimmed = customTimeInput.trim();
            // Chặn chuỗi giờ nhập tay sai định dạng HH:mm và cảnh báo bác sĩ nhập lại đúng khung 24 giờ.
            if (trimmed && !/^([01]?\d|2[0-3]):([0-5]\d)$/.test(trimmed)) {
              LocalizedAlert.alert('Giờ không hợp lệ', 'Vui lòng nhập giờ theo định dạng HH:mm (00:00 - 23:59).');
              return;
            }
            // Chặn đặt lịch vào khung giờ đã qua trong ngày hôm nay và yêu cầu chọn thời gian tương lai.
            if (trimmed && isSlotPast(trimmed)) {
              LocalizedAlert.alert('Khung giờ đã qua', 'Vui lòng chọn khung giờ ở tương lai.');
              return;
            }
            // Chặn chọn khung giờ đã có lịch khám khác để tránh trùng lịch bác sĩ và hiển thị cảnh báo.
            if (trimmed && isSlotBooked(trimmed)) {
              LocalizedAlert.alert('Khung giờ đã kín', 'Khung giờ này đã có lịch khám khác. Vui lòng chọn giờ khác.');
              return;
            }
            if (trimmed) syncScheduledAt(selectedDate, trimmed);
            setActivePopover('NONE');
          }}
        >
          <LocalizedText style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>Xác nhận</LocalizedText>
        </TouchableOpacity>
      </View>
    </PopoverCard>

    {/* POPOVER 4: Chọn Chuyên Khoa */}
    <PopoverCard visible={activePopover === 'EXAM'} title="Chuyên Khoa / Lý Do Khám" onClose={() => setActivePopover('NONE')} isDarkMode={isDarkMode} colors={colors}>
      {STANDARD_EXAM_TYPES.map((type) => {
        const isSelected = type === 'Khác' ? isCustomExamType : examType === type;
        return (
          <TouchableOpacity
            key={type}
            style={[styles.popoverOptionRow, { backgroundColor: isSelected ? (isDarkMode ? '#0F2942' : '#F0F9FF') : 'transparent' }]}
            onPress={() => {
              onChangeExamType(type === 'Khác' ? (isCustomExamType && examType !== 'Khác' ? examType : 'Khác') : type);
              setActivePopover('NONE');
            }}
          >
            <LocalizedText style={{ fontSize: 12.5, color: isSelected ? '#0284C7' : colors.textPrimary, fontWeight: isSelected ? '700' : '500', flex: 1 }}>{type}</LocalizedText>
            {isSelected && <Ionicons name="checkmark-circle" size={18} color="#0284C7" />}
          </TouchableOpacity>
        );
      })}
    </PopoverCard>
  </>
);
