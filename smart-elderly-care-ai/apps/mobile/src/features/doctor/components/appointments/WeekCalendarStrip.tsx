/**
 * TỔNG QUAN FILE: WeekCalendarStrip.tsx (apps/mobile/src/features/doctor/components/appointments/WeekCalendarStrip.tsx)
 * - Vai trò: Thanh chọn ngày theo tuần (T2..CN) kèm Modal xem nhanh lịch cả tháng và chấm màu trạng thái lịch hẹn.
 * - Nơi sử dụng: Màn hình Quản lý Lịch Khám của Bác sĩ (`DoctorAppointmentsScreen`) trong `apps/mobile`.
 * - Luồng dữ liệu: Nhận `appointments` và `selectedDate` -> gom chấm màu theo ngày (`dotsByYMD`) -> gọi `onSelectDate` khi chọn ngày.
 */
import React, { useMemo, useState, useEffect } from 'react';
import { View, TouchableOpacity, Modal } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../../i18n/LocalizedComponents';
import { AppointmentItem } from '../types';
import {
  toLocalYMD,
  isTodayLocal,
  isSameLocalDay,
  getLocalToday,
} from '../../utils/dateUtils';
import { appointmentComponentStyles as styles } from './appointmentComponents.styles';

/** Nhãn viết tắt các ngày trong tuần bắt đầu từ Thứ 2. */
const WEEKDAY_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

/**
 * Tìm ngày Thứ Hai đầu tuần của ngày `baseDate` (giờ đặt về `00:00:00`).
 *
 * @param baseDate Ngày mốc bất kỳ cần tính ngày Thứ Hai đầu tuần.
 * @returns Đối tượng `Date` là Thứ Hai của tuần chứa `baseDate`.
 */
const getWeekMonday = (baseDate: Date) => {
  const d = new Date(baseDate);
  d.setHours(0, 0, 0, 0);
  const currentDay = d.getDay();
  const mondayOffset = currentDay === 0 ? -6 : 1 - currentDay;
  d.setDate(d.getDate() + mondayOffset);
  return d;
};

/**
 * Tính độ lệch số tuần của `targetDate` so với tuần hiện tại (`0` là tuần này, `-1` là tuần trước, `+1` là tuần sau).
 *
 * @param targetDate Ngày mục tiêu cần tính khoảng cách tuần.
 * @returns Số nguyên biểu thị độ lệch tuần so với hôm nay.
 */
const getWeekOffsetFromToday = (targetDate: Date) => {
  const todayMonday = getWeekMonday(getLocalToday());
  const targetMonday = getWeekMonday(targetDate);
  return Math.round((targetMonday.getTime() - todayMonday.getTime()) / (7 * 24 * 60 * 60 * 1000));
};

/** Props đầu vào cho component dải lịch tuần WeekCalendarStrip. */
export interface WeekCalendarStripProps {
  /** Ngày đang được chọn để lọc danh sách lịch khám (`null` nếu hiển thị tất cả). */
  selectedDate: Date | null;
  /** Callback cập nhật ngày được chọn khi bác sĩ bấm một ô ngày. */
  onSelectDate: (d: Date | null) => void;
  /** Danh sách lịch khám dùng để vẽ chấm màu trạng thái (vàng: sắp tới, xanh: xong, đỏ: hủy). */
  appointments: AppointmentItem[];
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors: any;
}

/**
 * Thanh chọn ngày theo tuần kèm modal xem lịch tháng và chấm màu đánh dấu trạng thái ca khám.
 *
 * @param props Ngày đang chọn, danh sách lịch hẹn và cấu hình giao diện sáng/tối.
 * @returns Dải lịch tuần tương tác kèm nút mở popup lịch tháng.
 */
export const WeekCalendarStrip: React.FC<WeekCalendarStripProps> = ({
  selectedDate,
  onSelectDate,
  appointments,
  isDarkMode,
  colors,
}) => {
  const [weekOffset, setWeekOffset] = useState(0);
  const [monthModalVisible, setMonthModalVisible] = useState(false);
  const [calendarViewDate, setCalendarViewDate] = useState<Date>(() => new Date());

  // Tạo mảng 7 ngày trong tuần bắt đầu từ Thứ Hai dựa theo độ lệch tuần weekOffset
  const weekDays = useMemo(() => {
    const today = getLocalToday();
    const anchor = new Date(today);
    anchor.setDate(today.getDate() + weekOffset * 7);
    const monday = getWeekMonday(anchor);

    return WEEKDAY_LABELS.map((label, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      return {
        date: d,
        label,
        dayNum: d.getDate(),
        monthNum: d.getMonth() + 1,
        dateYMD: toLocalYMD(d),
        isToday: isTodayLocal(d),
      };
    });
  }, [weekOffset]);

  // Đồng bộ lại độ lệch tuần hiển thị trên thanh lịch mỗi khi ngày đang chọn thay đổi từ ngoài.
  useEffect(() => {
    if (!selectedDate) return;
    setWeekOffset(getWeekOffsetFromToday(selectedDate));
  }, [selectedDate]);

  // Gom mã màu chấm trạng thái lịch hẹn (sắp khám, hoàn thành, đã hủy) theo từng ngày YYYY-MM-DD
  const dotsByYMD = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const a of appointments) {
      if (!a.scheduled_at) continue;
      const key = toLocalYMD(a.scheduled_at);
      const list = (map[key] ||= []);
      // Thêm tối đa một chấm màu vàng đại diện cho ngày có lịch hẹn sắp tới hoặc đã xác nhận.
      if ((a.status === 'UPCOMING' || a.status === 'CONFIRMED') && !list.includes('#F59E0B')) list.push('#F59E0B');
      // Thêm tối đa một chấm màu xanh lá biểu thị ngày có lịch hẹn đã hoàn thành khám.
      if (a.status === 'COMPLETED' && !list.includes('#10B981')) list.push('#10B981');
      // Thêm tối đa một chấm màu đỏ đánh dấu ngày có lịch hẹn đã bị hủy trong tuần.
      if (a.status === 'CANCELLED' && !list.includes('#EF4444')) list.push('#EF4444');
    }
    return map;
  }, [appointments]);

  // Truy xuất danh sách mã màu chấm trạng thái lịch hẹn tương ứng với một ngày cụ thể trên lịch.
  const getDotsForDate = (dateObj: Date) => dotsByYMD[toLocalYMD(dateObj)] || [];

  // Chuyển thanh tuần đến tuần chứa ngày vừa chọn trong modal tháng, cập nhật ngày và đóng modal.
  const jumpToDateWeek = (targetDate: Date) => {
    setWeekOffset(getWeekOffsetFromToday(targetDate));
    onSelectDate(targetDate);
    setMonthModalVisible(false);
  };

  // Tạo ma trận ô ngày trong tháng cho popup lịch tháng kèm dấu chấm trạng thái lịch hẹn
  const monthCalendarDays = useMemo(() => {
    const y = calendarViewDate.getFullYear();
    const m = calendarViewDate.getMonth();
    const firstDayRaw = new Date(y, m, 1).getDay();
    const firstDay = firstDayRaw === 0 ? 6 : firstDayRaw - 1;
    const totalDays = new Date(y, m + 1, 0).getDate();
    return Array.from({ length: firstDay + totalDays }, (_, idx) => {
      const dayNum = idx - firstDay + 1;
      const d = new Date(y, m, dayNum);
      const isCurrent = idx >= firstDay;
      return {
        date: d,
        current: isCurrent,
        selected: isCurrent && selectedDate ? isSameLocalDay(d, selectedDate) : false,
        isToday: isCurrent && isTodayLocal(d),
        dots: isCurrent ? getDotsForDate(d) : [],
      };
    });
  }, [calendarViewDate, selectedDate, dotsByYMD]);

  // Định dạng chuỗi nhãn khoảng ngày đầu tuần - cuối tuần (dd/mm - dd/mm) trên thanh điều hướng
  const weekRangeLabel = useMemo(() => {
    if (weekDays.length < 7) return '';
    const first = weekDays[0];
    const last = weekDays[6];
    return `${String(first.dayNum).padStart(2, '0')}/${String(first.monthNum).padStart(2, '0')} - ${String(last.dayNum).padStart(2, '0')}/${String(last.monthNum).padStart(2, '0')}`;
  }, [weekDays]);

  const weekNavBtnStyle = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    minHeight: 34,
    paddingHorizontal: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: isDarkMode ? '#334155' : '#E2E8F0',
    backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
  };
  const weekNavTextStyle = { fontSize: 11, fontWeight: '600' as const, color: colors.textPrimary };

  return (
    <View style={styles.weekStripWrapper}>
      <View style={styles.weekStripHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0 }}>
          <TouchableOpacity
            onPress={() => {
              setCalendarViewDate(selectedDate ? new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1) : new Date());
              setMonthModalVisible(true);
            }}
            hitSlop={8}
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF',
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <Ionicons name="calendar-outline" size={16} color="#2563EB" />
          </TouchableOpacity>
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <LocalizedText style={[styles.weekStripTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              {weekOffset === 0 ? 'Lịch tuần này' : weekOffset < 0 ? `Tuần trước (${Math.abs(weekOffset)})` : `Tuần sau (+${weekOffset})`}
            </LocalizedText>
            <LocalizedText style={{ fontSize: 11, color: isDarkMode ? '#94A3B8' : '#64748B', fontWeight: '600' }} numberOfLines={1}>
              {weekRangeLabel}
            </LocalizedText>
          </View>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <TouchableOpacity onPress={() => setWeekOffset((w) => w - 1)} style={weekNavBtnStyle}>
            <Ionicons name="chevron-back" size={13} color={colors.textPrimary} />
            <LocalizedText style={weekNavTextStyle}>Tuần trước</LocalizedText>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              setWeekOffset(0);
              onSelectDate(null);
            }}
            style={{
              justifyContent: 'center',
              minHeight: 34,
              paddingHorizontal: 8,
              borderRadius: 8,
              backgroundColor: weekOffset === 0 && !selectedDate ? '#2563EB' : (isDarkMode ? '#1E293B' : '#EFF6FF'),
              borderWidth: 1,
              borderColor: weekOffset === 0 && !selectedDate ? '#2563EB' : '#BFDBFE',
            }}
          >
            <LocalizedText style={{ fontSize: 11, fontWeight: '700', color: weekOffset === 0 && !selectedDate ? '#FFFFFF' : '#2563EB' }}>
              Tuần này
            </LocalizedText>
          </TouchableOpacity>

          <TouchableOpacity onPress={() => setWeekOffset((w) => w + 1)} style={weekNavBtnStyle}>
            <LocalizedText style={weekNavTextStyle}>Tuần sau</LocalizedText>
            <Ionicons name="chevron-forward" size={13} color={colors.textPrimary} />
          </TouchableOpacity>
        </View>
      </View>

      {selectedDate && (
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 8,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: isDarkMode ? '#1E3A8A' : '#DBEAFE',
            backgroundColor: isDarkMode ? '#0F172A' : '#EFF6FF',
          }}
        >
          <LocalizedText style={{ fontSize: 11.5, fontWeight: '600', color: isDarkMode ? '#93C5FD' : '#1E40AF' }}>
            Đang lọc ngày {String(selectedDate.getDate()).padStart(2, '0')}/{String(selectedDate.getMonth() + 1).padStart(2, '0')}
          </LocalizedText>
          <TouchableOpacity onPress={() => onSelectDate(null)} hitSlop={{ top: 8, bottom: 8, left: 10, right: 10 }}>
            <LocalizedText style={{ fontSize: 11.5, fontWeight: '700', color: isDarkMode ? '#60A5FA' : '#2563EB' }}>
              Xem tất cả
            </LocalizedText>
          </TouchableOpacity>
        </View>
      )}

      <Modal visible={monthModalVisible} transparent animationType="fade" onRequestClose={() => setMonthModalVisible(false)}>
        <TouchableOpacity
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 20 }}
          activeOpacity={1}
          onPress={() => setMonthModalVisible(false)}
        >
          <View
            style={{ width: '100%', maxWidth: 360, borderRadius: 16, padding: 16, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }}
            onStartShouldSetResponder={() => true}
          >
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <TouchableOpacity
                onPress={() => setCalendarViewDate(new Date(calendarViewDate.getFullYear(), calendarViewDate.getMonth() - 1, 1))}
                style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: isDarkMode ? '#0F172A' : '#EFF6FF', justifyContent: 'center', alignItems: 'center' }}
              >
                <Ionicons name="chevron-back" size={18} color="#2563EB" />
              </TouchableOpacity>
              <LocalizedText style={{ fontSize: 14.5, fontWeight: '800', color: colors.textPrimary }}>
                Tháng {calendarViewDate.getMonth() + 1}/{calendarViewDate.getFullYear()}
              </LocalizedText>
              <TouchableOpacity
                onPress={() => setCalendarViewDate(new Date(calendarViewDate.getFullYear(), calendarViewDate.getMonth() + 1, 1))}
                style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: isDarkMode ? '#0F172A' : '#EFF6FF', justifyContent: 'center', alignItems: 'center' }}
              >
                <Ionicons name="chevron-forward" size={18} color="#2563EB" />
              </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginBottom: 6 }}>
              {WEEKDAY_LABELS.map((d) => (
                <LocalizedText key={d} style={{ width: 36, textAlign: 'center', fontSize: 11, fontWeight: '700', color: '#64748B' }}>{d}</LocalizedText>
              ))}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {monthCalendarDays.map((dayItem, idx) => (
                <TouchableOpacity
                  key={idx}
                  disabled={!dayItem.current}
                  onPress={() => jumpToDateWeek(dayItem.date)}
                  style={{
                    width: '14.28%',
                    height: 40,
                    justifyContent: 'center',
                    alignItems: 'center',
                    borderRadius: 8,
                    backgroundColor: dayItem.selected ? '#2563EB' : dayItem.isToday ? (isDarkMode ? '#1E3A8A' : '#EFF6FF') : 'transparent',
                  }}
                >
                  <LocalizedText
                    style={{
                      fontSize: 12.5,
                      fontWeight: dayItem.selected || dayItem.isToday ? '800' : '600',
                      color: !dayItem.current ? 'transparent' : dayItem.selected ? '#FFFFFF' : dayItem.isToday ? '#2563EB' : colors.textPrimary,
                    }}
                  >
                    {dayItem.current ? dayItem.date.getDate() : ''}
                  </LocalizedText>
                  {dayItem.dots.length > 0 && (
                    <View style={{ flexDirection: 'row', gap: 2, marginTop: 1 }}>
                      {dayItem.dots.slice(0, 3).map((dc, di) => (
                        <View key={di} style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: dayItem.selected ? '#FFFFFF' : dc }} />
                      ))}
                    </View>
                  )}
                </TouchableOpacity>
              ))}
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 }}>
              <TouchableOpacity
                onPress={() => {
                  setWeekOffset(0);
                  onSelectDate(null);
                  setMonthModalVisible(false);
                }}
              >
                <LocalizedText style={{ color: '#2563EB', fontWeight: '700', fontSize: 12 }}>Về tuần này</LocalizedText>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setMonthModalVisible(false)}>
                <LocalizedText style={{ color: '#64748B', fontWeight: '700', fontSize: 12 }}>Đóng</LocalizedText>
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>

      <View style={styles.weekDaysRow}>
        {weekDays.map((item) => {
          const isSelected = selectedDate ? isSameLocalDay(item.date, selectedDate) : false;
          const dots = getDotsForDate(item.date);
          return (
            <TouchableOpacity
              key={item.label}
              activeOpacity={0.8}
              onPress={() => onSelectDate(isSelected ? null : item.date)}
              style={[
                styles.dayCard,
                isSelected
                  ? styles.dayCardSelected
                  : {
                      backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                      borderColor: item.isToday ? '#2563EB' : (isDarkMode ? '#334155' : '#E2E8F0'),
                    },
              ]}
            >
              <LocalizedText
                style={[
                  styles.dayLabelText,
                  isSelected
                    ? { color: '#BFDBFE', fontWeight: '700' }
                    : { color: isDarkMode ? '#94A3B8' : '#64748B' },
                ]}
              >
                {item.label}
              </LocalizedText>
              <LocalizedText
                style={[
                  styles.dayNumText,
                  isSelected
                    ? { color: '#FFFFFF', fontWeight: '800' }
                    : { color: colors.textPrimary, fontWeight: item.isToday ? '800' : '600' },
                ]}
              >
                {item.dayNum}
              </LocalizedText>

              <View style={styles.dotsRow}>
                {dots.length > 0 ? (
                  dots.map((dotColor, idx) => (
                    <View
                      key={idx}
                      style={[
                        styles.statusDotSmall,
                        { backgroundColor: isSelected ? '#FFFFFF' : dotColor },
                      ]}
                    />
                  ))
                ) : (
                  <View style={[styles.statusDotSmall, { backgroundColor: 'transparent' }]} />
                )}
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
};
