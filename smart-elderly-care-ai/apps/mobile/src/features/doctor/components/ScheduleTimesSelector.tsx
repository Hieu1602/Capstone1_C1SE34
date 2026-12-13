/**
 * TỔNG QUAN FILE: ScheduleTimesSelector.tsx (apps/mobile/src/features/doctor/components/ScheduleTimesSelector.tsx)
 * - Vai trò: Bộ chọn nhiều khung giờ uống thuốc trong ngày cho Bác sĩ kê đơn (chọn nhanh Sáng/Trưa/Chiều/Tối
 *   hoặc tự nhập giờ tùy chỉnh `HH:mm` trên cả Web lẫn Mobile).
 * - Nơi sử dụng: Các modal kê/sửa đơn thuốc (`PatientDetailModals.tsx`,...) trong phân hệ Bác sĩ (`apps/mobile`).
 * - Luồng dữ liệu: Nhận chuỗi giờ ngăn cách bởi dấu phẩy (`value`, ví dụ `"08:00, 20:00"`) -> thêm/xóa & sắp xếp tăng dần -> trả về qua `onChange`.
 */

import React, { useState, useMemo } from 'react';
import { View, Text, TouchableOpacity, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { patientDetailModalStyles as styles } from './PatientDetailModals.styles';

/** Props đầu vào cho component chọn khung giờ uống thuốc ScheduleTimesSelector. */
export interface ScheduleTimesSelectorProps {
  /** Chuỗi các mốc giờ uống thuốc cách nhau bởi dấu phẩy (ví dụ `"08:00, 12:00"`). */
  value?: string;
  /** Callback trả về chuỗi mốc giờ mới sau khi bác sĩ thêm hoặc xóa giờ. */
  onChange: (val: string) => void;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors: any;
  /** Nhãn tiêu đề hiển thị phía trên bộ chọn giờ (mặc định `'Giờ uống thuốc'`). */
  label?: string;
}

const TIME_PRESETS = [
  { label: 'Sáng', time: '08:00', icon: 'sunny-outline' },
  { label: 'Trưa', time: '12:00', icon: 'partly-sunny-outline' },
  { label: 'Chiều', time: '17:30', icon: 'cloud-outline' },
  { label: 'Tối', time: '20:00', icon: 'moon-outline' },
];

/**
 * Tách chuỗi giờ phút `"HH:mm"` thành cặp số `{ h, m }` hợp lệ trong khoảng 0..23 và 0..59.
 *
 * @param t Chuỗi giờ phút cần phân tích (nếu sai định dạng sẽ trả mặc định `09:00`).
 * @returns Object `{ h, m }` đã kẹp biên hợp lệ.
 */
const parseHourMin = (t: string) => {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(t.trim());
  if (!m) return { h: 9, m: 0 };
  return { h: Math.min(23, Math.max(0, Number(m[1]))), m: Math.min(59, Math.max(0, Number(m[2]))) };
};

/**
 * Định dạng số giờ và phút thành chuỗi chuẩn `"HH:mm"` (có số 0 ở đầu nếu dưới 10).
 *
 * @param h Giá trị giờ.
 * @param m Giá trị phút.
 * @returns Chuỗi thời gian chuẩn `"HH:mm"`.
 */
const formatHM = (h: number, m: number) =>
  `${String((h + 24) % 24).padStart(2, '0')}:${String((m + 60) % 60).padStart(2, '0')}`;

/**
 * Bộ chọn khung giờ uống thuốc hỗ trợ chọn nhanh 4 buổi trong ngày hoặc nhập giờ tùy chỉnh.
 *
 * @param props Giá trị chuỗi giờ hiện tại, hàm `onChange` và thông số theme.
 * @returns Khối giao diện các chip chọn giờ uống thuốc.
 */
export const ScheduleTimesSelector: React.FC<ScheduleTimesSelectorProps> = ({
  value = '',
  onChange,
  isDarkMode,
  colors,
  label = 'Giờ uống thuốc',
}) => {
  const [customInput, setCustomInput] = useState('09:00');
  const [showCustomInput, setShowCustomInput] = useState(false);

  // Tách chuỗi giờ uống thuốc cách nhau bởi dấu phẩy thành mảng khung giờ sạch để đánh dấu nút chọn
  const selectedTimes: string[] = useMemo(
    () => (value ? value.split(',').map((t) => t.trim()).filter(Boolean) : []),
    [value]
  );

  // Thêm hoặc bỏ khung giờ uống thuốc mẫu khỏi danh sách đang chọn rồi sắp xếp tăng dần.
  const togglePreset = (timeStr: string) => {
    const next = selectedTimes.includes(timeStr)
      ? selectedTimes.filter((t) => t !== timeStr)
      : [...selectedTimes, timeStr].sort();
    onChange(next.join(', '));
  };

  // Xóa một mốc giờ uống thuốc khỏi danh sách đã chọn và trả về chuỗi ngăn cách bởi dấu phẩy.
  const removeTime = (timeStr: string) => onChange(selectedTimes.filter((t) => t !== timeStr).join(', '));

  // Kiểm tra định dạng giờ HH:mm hợp lệ (0–23 giờ, 0–59 phút) và thêm mốc giờ mới nếu chưa trùng.
  const addCustomTime = () => {
    const match = /^(\d{1,2}):(\d{1,2})$/.exec(customInput.trim());
    if (!match) return;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h > 23 || m > 59) return;
    const formatted = formatHM(h, m);
    if (!selectedTimes.includes(formatted)) onChange([...selectedTimes, formatted].sort().join(', '));
    setShowCustomInput(false);
  };

  const { h, m } = parseHourMin(customInput);

  return (
    <View style={{ marginVertical: 4 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <Text style={styles.subFieldLabel}>{label}</Text>
        {selectedTimes.length > 0 && (
          <Text style={{ fontSize: 11, color: '#0284C7', fontWeight: '700' }}>Đã chọn {selectedTimes.length} cữ</Text>
        )}
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
        {TIME_PRESETS.map((p) => {
          const isSelected = selectedTimes.includes(p.time);
          return (
            <TouchableOpacity
              key={p.time}
              style={[
                styles.timePresetChip,
                {
                  backgroundColor: isSelected ? (isDarkMode ? '#0369A1' : '#0284C7') : isDarkMode ? '#1E293B' : '#F1F5F9',
                  borderColor: isSelected ? '#0284C7' : isDarkMode ? '#334155' : '#CBD5E1',
                },
              ]}
              onPress={() => togglePreset(p.time)}
              activeOpacity={0.7}
            >
              <Ionicons
                name={p.icon as any}
                size={13}
                color={isSelected ? '#FFFFFF' : isDarkMode ? '#94A3B8' : '#64748B'}
                style={{ marginRight: 4 }}
              />
              <Text style={[styles.timePresetChipText, { color: isSelected ? '#FFFFFF' : isDarkMode ? '#E2E8F0' : '#334155' }]}>
                {p.label} {p.time}
              </Text>
            </TouchableOpacity>
          );
        })}

        <TouchableOpacity
          style={[
            styles.timePresetChip,
            { backgroundColor: isDarkMode ? '#1E293B' : '#F8FAFC', borderColor: '#0284C7', borderStyle: 'dashed' },
          ]}
          onPress={() => {
            if (!showCustomInput) setCustomInput('09:00');
            setShowCustomInput(!showCustomInput);
          }}
          activeOpacity={0.7}
        >
          <Ionicons name="time-outline" size={14} color="#0284C7" style={{ marginRight: 4 }} />
          <Text style={[styles.timePresetChipText, { color: '#0284C7', fontWeight: '700' }]}>Giờ khác</Text>
        </TouchableOpacity>
      </View>

      {showCustomInput && (
        <View
          style={{
            borderWidth: 1,
            borderColor: '#BAE6FD',
            backgroundColor: isDarkMode ? '#0F172A' : '#F0F9FF',
            borderRadius: 10,
            padding: 10,
            marginBottom: 8,
            gap: 8,
          }}
        >
          {Platform.OS === 'web' ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {React.createElement('input', {
                type: 'time',
                value: customInput,
                onChange: (e: any) => setCustomInput(e.target.value || '09:00'),
                style: {
                  flex: 1,
                  minWidth: 110,
                  height: 38,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: `1px solid ${isDarkMode ? '#334155' : '#CBD5E1'}`,
                  backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                  color: isDarkMode ? '#F8FAFC' : '#0F172A',
                  fontSize: 13,
                  fontWeight: 600,
                },
              })}
              <TouchableOpacity
                style={{ backgroundColor: '#0284C7', paddingHorizontal: 14, height: 38, justifyContent: 'center', borderRadius: 8 }}
                onPress={addCustomTime}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>Thêm giờ</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ paddingHorizontal: 10, height: 38, justifyContent: 'center', borderRadius: 8 }}
                onPress={() => setShowCustomInput(false)}
              >
                <Text style={{ color: '#64748B', fontSize: 12.5, fontWeight: '600' }}>Hủy</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <TouchableOpacity
                    style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                    onPress={() => setCustomInput(formatHM(h - 1, m))}
                  >
                    <Text style={{ fontWeight: '700', color: colors.textPrimary }}>−</Text>
                  </TouchableOpacity>
                  <Text style={{ fontSize: 15, fontWeight: '800', minWidth: 26, textAlign: 'center', color: colors.textPrimary }}>
                    {String(h).padStart(2, '0')}
                  </Text>
                  <TouchableOpacity
                    style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                    onPress={() => setCustomInput(formatHM(h + 1, m))}
                  >
                    <Text style={{ fontWeight: '700', color: colors.textPrimary }}>+</Text>
                  </TouchableOpacity>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: '#0284C7' }}>:</Text>
                  <TouchableOpacity
                    style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                    onPress={() => setCustomInput(formatHM(h, m - 5))}
                  >
                    <Text style={{ fontWeight: '700', color: colors.textPrimary }}>−</Text>
                  </TouchableOpacity>
                  <Text style={{ fontSize: 15, fontWeight: '800', minWidth: 26, textAlign: 'center', color: colors.textPrimary }}>
                    {String(m).padStart(2, '0')}
                  </Text>
                  <TouchableOpacity
                    style={[styles.miniTimeBtn, { borderColor: colors.border, backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF' }]}
                    onPress={() => setCustomInput(formatHM(h, m + 5))}
                  >
                    <Text style={{ fontWeight: '700', color: colors.textPrimary }}>+</Text>
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  style={{ backgroundColor: '#0284C7', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 }}
                  onPress={addCustomTime}
                >
                  <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>Thêm</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      )}

      {selectedTimes.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
          {selectedTimes.map((t) => (
            <View
              key={t}
              style={[styles.selectedTimeBadge, { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF', borderColor: '#38BDF8' }]}
            >
              <Ionicons name="alarm-outline" size={13} color="#0284C7" style={{ marginRight: 4 }} />
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0284C7', marginRight: 4 }}>{t}</Text>
              <TouchableOpacity onPress={() => removeTime(t)} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
                <Ionicons name="close-circle" size={14} color="#EF4444" />
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : (
        <Text style={{ fontSize: 11, color: '#94A3B8', fontStyle: 'italic' }}>
          * Chọn các cữ uống thuốc ở trên hoặc nhấn "+ Giờ khác"
        </Text>
      )}
    </View>
  );
};
