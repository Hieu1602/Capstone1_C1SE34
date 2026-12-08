// AppointmentComponents.tsx
// Tập hợp các Component hiển thị thông tin Lịch khám:
// 1. AppointmentStatsSummary: Thống kê 4 ô & bộ lọc trạng thái (Tổng, Sắp tới, Đã khám, Đã hủy)
// 2. WeekCalendarStrip: Dải chọn 7 ngày trong tuần nằm ngang kèm chấm trạng thái ca khám
// 3. AppointmentCard: Thẻ hiển thị lịch hẹn theo dòng thời gian (Vertical Timeline)

import React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import { appointmentComponentStyles as styles } from './appointments/appointmentComponents.styles';

export { WeekCalendarStrip } from './appointments/WeekCalendarStrip';
export type { WeekCalendarStripProps } from './appointments/WeekCalendarStrip';
export { AppointmentCard } from './appointments/AppointmentCard';
export type { AppointmentCardProps } from './appointments/AppointmentCard';

type FilterTab = 'ALL' | 'UPCOMING' | 'COMPLETED' | 'CANCELLED';

// =============================================================
// 1. THỐNG KÊ LỊCH HẸN & BỘ LỌC (AppointmentStatsSummary)
// =============================================================
export interface AppointmentStatsSummaryProps {
  totalCount: number;
  upcomingCount: number;
  completedCount: number;
  cancelledCount?: number;
  filterTab: FilterTab;
  onFilterChange: (tab: FilterTab) => void;
  isDarkMode: boolean;
  colors: any;
}

// Hiển thị 4 thẻ thống kê số lượng lịch hẹn và dải nút lọc trạng thái.
export const AppointmentStatsSummary: React.FC<AppointmentStatsSummaryProps> = ({
  totalCount,
  upcomingCount,
  completedCount,
  cancelledCount = 0,
  filterTab,
  onFilterChange,
  isDarkMode,
}) => {
  const stats = [
    { key: 'total', tab: 'ALL' as const, icon: 'calendar', color: '#2563EB', bg: '#EFF6FF', border: '#3B82F633', label: 'Tổng lịch', count: totalCount },
    { key: 'upcoming', tab: 'UPCOMING' as const, icon: 'time', color: '#D97706', bg: '#FFFBEB', border: '#F59E0B33', label: 'Sắp tới', count: upcomingCount },
    { key: 'completed', tab: 'COMPLETED' as const, icon: 'checkmark-circle', color: '#059669', bg: '#ECFDF5', border: '#10B98133', label: 'Đã khám', count: completedCount },
    { key: 'cancelled', tab: 'CANCELLED' as const, icon: 'close-circle', color: '#DC2626', bg: '#FEF2F2', border: '#EF444433', label: 'Đã hủy', count: cancelledCount },
  ];

  const filterTabs: { key: FilterTab; label: string }[] = [
    { key: 'ALL', label: `Tất cả (${totalCount})` },
    { key: 'UPCOMING', label: `Sắp tới (${upcomingCount})` },
    { key: 'COMPLETED', label: `Đã khám (${completedCount})` },
    { key: 'CANCELLED', label: `Đã hủy (${cancelledCount})` },
  ];

  return (
    <View style={styles.statsSummaryWrap}>
      <View style={styles.summaryGrid}>
        {stats.map((s) => (
          <TouchableOpacity
            key={s.key}
            activeOpacity={0.8}
            onPress={() => onFilterChange(s.tab)}
            style={[
              styles.summaryCard,
              {
                backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                borderColor: filterTab === s.tab ? s.color : s.border,
              },
            ]}
          >
            <View style={[styles.statIconBox, { backgroundColor: s.bg }]}>
              <Ionicons name={s.icon as any} size={15} color={s.color} />
            </View>
            <LocalizedText style={[styles.statNumber, { color: s.color }]} numberOfLines={1}>
              {s.count}
            </LocalizedText>
            <LocalizedText
              style={[styles.statLabel, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}
              numberOfLines={1}
            >
              {s.label}
            </LocalizedText>
          </TouchableOpacity>
        ))}
      </View>

      <View style={styles.filterRow}>
        {filterTabs.map((tab) => {
          const active = filterTab === tab.key;
          const activeBg = tab.key === 'CANCELLED' ? '#DC2626' : '#2563EB';
          return (
            <TouchableOpacity
              key={tab.key}
              onPress={() => onFilterChange(tab.key)}
              activeOpacity={0.8}
              style={[
                styles.filterChip,
                active
                  ? { backgroundColor: activeBg }
                  : { backgroundColor: isDarkMode ? '#334155' : '#EEF2F6' },
              ]}
            >
              <LocalizedText
                numberOfLines={1}
                style={[
                  styles.filterChipText,
                  active
                    ? { color: '#FFFFFF', fontWeight: '700' }
                    : { color: isDarkMode ? '#CBD5E1' : '#64748B' },
                ]}
              >
                {tab.label}
              </LocalizedText>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
};
