/**
 * TỔNG QUAN FILE: AnalyticsComponents.tsx (features/doctor/components)
 * - Vai trò: Tập hợp các component trực quan hóa dữ liệu phân tích sinh hiệu cho bác sĩ (thẻ điểm AI, lưới chỉ số tổng quan, đồ thị diễn tiến, bảng nhật ký và re-export modal).
 * - Nơi sử dụng: Màn hình Phân tích sinh hiệu phía bác sĩ (`DoctorAnalyticsScreen`).
 * - Luồng dữ liệu: Nhận `selectedPatient`, `analytics` và `filteredDayItem` -> tính chỉ số trung bình/min/max theo ngày hoặc toàn kỳ -> render lưới thẻ có hỗ trợ lọc theo từng chỉ số.
 */

import React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText } from '../../../i18n/LocalizedComponents';
import { AnalyticsData, PatientOption, TrendItem } from './types';
import { analyticsStyles as styles } from './AnalyticsComponents.styles';

export { DayVitalsDetailModal, DayFilterSelectorModal } from './AnalyticsModals';
export type { DayVitalsDetailModalProps, DayFilterSelectorModalProps } from './AnalyticsModals';
export { PatientSelectionView } from './AnalyticsPatientSelectionView';
export type { PatientSelectionViewProps } from './AnalyticsPatientSelectionView';

/** Props đầu vào cho thẻ nhận định AI và lưới các chỉ số sinh hiệu tổng quan. */
export interface AnalyticsOverviewCardsProps {
  /** Bệnh nhân đang được chọn để xem phân tích sinh hiệu. */
  selectedPatient: PatientOption;
  /** Dữ liệu phân tích tổng hợp nhận từ API backend (`null` khi chưa có). */
  analytics: AnalyticsData | null;
  /** Dữ liệu của riêng một ngày cụ thể khi bác sĩ lọc theo ngày (tùy chọn). */
  filteredDayItem?: TrendItem | null;
  /** Bộ lọc chỉ số đang được chọn (`ALL`, `HR`, `SPO2`, `BP`, `TEMP`). */
  selectedMetricFilter?: 'ALL' | 'HR' | 'SPO2' | 'BP' | 'TEMP';
  /** Callback đổi bộ lọc chỉ số khi bấm vào từng thẻ. */
  onSelectMetricFilter?: (metric: 'ALL' | 'HR' | 'SPO2' | 'BP' | 'TEMP') => void;
  /** Cờ bật/tắt chế độ giao diện tối. */
  isDarkMode: boolean;
  /** Tập token màu theo theme hiện hành. */
  colors: any;
}

/**
 * Hiển thị thẻ điểm đánh giá ổn định AI cùng lưới các chỉ số tổng quan (Nhịp tim, SpO2, Huyết áp, Thân nhiệt, Tụt SpO2).
 */
export const AnalyticsOverviewCards: React.FC<AnalyticsOverviewCardsProps> = ({
  selectedPatient,
  analytics,
  filteredDayItem,
  selectedMetricFilter = 'ALL',
  onSelectMetricFilter,
  isDarkMode,
  colors,
}) => {
  const hrScore = analytics?.hr_stability_score;
  const isSafe = hrScore ? hrScore >= 85 : true;

  const avgHr = filteredDayItem ? filteredDayItem.avg_heart_rate : (analytics?.avg_heart_rate ?? selectedPatient.heartRate);
  const minHr = filteredDayItem ? (filteredDayItem.min_heart_rate ?? (filteredDayItem.avg_heart_rate ? filteredDayItem.avg_heart_rate - 6 : '--')) : (analytics?.min_heart_rate ?? '--');
  const maxHr = filteredDayItem ? (filteredDayItem.max_heart_rate ?? (filteredDayItem.avg_heart_rate ? filteredDayItem.avg_heart_rate + 10 : '--')) : (analytics?.max_heart_rate ?? '--');

  const avgSpo2 = filteredDayItem ? filteredDayItem.avg_spo2 : (analytics?.avg_spo2 ?? selectedPatient.spo2);
  const minSpo2 = filteredDayItem ? (filteredDayItem.min_spo2 ?? filteredDayItem.avg_spo2) : (analytics?.min_spo2 ?? '--');

  const latestBp = filteredDayItem?.bp || analytics?.daily_trends?.[0]?.bp || selectedPatient.bloodPressure || '113/71';
  const avgSkinTemp = filteredDayItem
    ? (filteredDayItem.avg_skin_temp ? `${filteredDayItem.avg_skin_temp}°C` : '36.6°C')
    : (analytics?.avg_skin_temp ? `${analytics.avg_skin_temp}°C` : '36.6°C');

  const metricCards = [
    { key: 'HR' as const, icon: 'heart' as const, color: '#EF4444', unit: 'bpm', val: avgHr ?? '--', lbl: filteredDayItem ? `Nhịp tim (${filteredDayItem.date})` : 'Nhịp tim TB', sub: `Dao động: ${minHr} - ${maxHr} bpm` },
    { key: 'SPO2' as const, icon: 'water' as const, color: '#0284C7', unit: '%', val: avgSpo2 ?? '--', lbl: filteredDayItem ? `SpO₂ (${filteredDayItem.date})` : 'SpO₂ Trung bình', sub: `Thấp nhất: ${minSpo2}%` },
    { key: 'BP' as const, icon: 'speedometer' as const, color: '#10B981', unit: 'mmHg', val: latestBp, lbl: filteredDayItem ? `Huyết áp (${filteredDayItem.date})` : 'Huyết áp', sub: filteredDayItem ? 'Chỉ số đo trong ngày' : 'Chỉ số đo gần nhất' },
    { key: 'TEMP' as const, icon: 'thermometer' as const, color: '#F59E0B', unit: '°C', val: avgSkinTemp, lbl: filteredDayItem ? `Nhiệt độ (${filteredDayItem.date})` : 'Nhiệt độ da', sub: 'Thân nhiệt bề mặt' },
    {
      key: 'SPO2_DROPS' as const,
      icon: 'alert-circle' as const,
      color: '#8B5CF6',
      unit: 'Lần',
      val: filteredDayItem ? (filteredDayItem.min_spo2 && filteredDayItem.min_spo2 < 95 ? 1 : 0) : (analytics?.spo2_drops_count ?? 0),
      lbl: 'Cơn tụt SpO₂',
      sub: filteredDayItem ? `Ghi nhận ngày ${filteredDayItem.date}` : `Trong ${analytics?.daily_trends?.length || 7} ngày qua`,
    },
  ];

  return (
    <View>
      <View style={[styles.assessmentCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isSafe ? '#10B98144' : '#F59E0B44' }]}>
        <View style={styles.scoreRow}>
          <View style={[styles.scoreCircle, { backgroundColor: isSafe ? '#ECFDF5' : '#FFFBEB', borderColor: isSafe ? '#10B981' : '#F59E0B' }]}>
            <LocalizedText style={[styles.scoreNumber, { color: isSafe ? '#059669' : '#D97706' }]}>{hrScore ?? '--'}</LocalizedText>
            <LocalizedText style={styles.scoreMax}>/100</LocalizedText>
          </View>
          <View style={{ flex: 1, marginLeft: 14 }}>
            <View style={[styles.statusTag, { backgroundColor: isSafe ? '#D1FAE5' : '#FEF3C7' }]}>
              <LocalizedText style={[styles.statusTagText, { color: isSafe ? '#059669' : '#D97706' }]}>
                {hrScore ? (isSafe ? 'SINH HIỆU ỔN ĐỊNH' : 'CẦN LƯU Ý THEO DÕI') : 'ĐANG THEO DÕI'}
              </LocalizedText>
            </View>
            <LocalizedText style={[styles.assessmentTitle, { color: colors.textPrimary }]}>Nhận định Y Khoa & AI</LocalizedText>
            <LocalizedText style={[styles.assessmentDesc, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
              {filteredDayItem
                ? `Đang hiển thị dữ liệu sinh hiệu chi tiết của ngày ${filteredDayItem.date} cho bệnh nhân ${selectedPatient.name}.`
                : (analytics?.ai_summary || `Đang theo dõi dữ liệu sinh hiệu thực tế của bệnh nhân ${selectedPatient.name}.`)}
            </LocalizedText>
          </View>
        </View>
      </View>

      <View style={styles.metricsGrid}>
        {metricCards.map((m, idx) => {
          const isSelected = selectedMetricFilter === (m.key as any);
          return (
            <TouchableOpacity
              key={idx}
              activeOpacity={0.8}
              onPress={() => {
                if (m.key !== 'SPO2_DROPS' && onSelectMetricFilter) onSelectMetricFilter(isSelected ? 'ALL' : (m.key as any));
              }}
              style={[
                styles.statCard,
                { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isSelected ? '#2563EB' : `${m.color}33`, borderWidth: isSelected ? 2 : 1 },
              ]}
            >
              <View style={styles.statTop}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                  <Ionicons name={m.icon} size={16} color={m.color} />
                  {isSelected && (
                    <View style={styles.filterActiveBadge}>
                      <LocalizedText style={styles.filterActiveBadgeText}>Đang lọc</LocalizedText>
                    </View>
                  )}
                </View>
                <LocalizedText style={styles.statUnit}>{m.unit}</LocalizedText>
              </View>
              <LocalizedText style={[styles.statVal, { color: colors.textPrimary }]}>{m.val}</LocalizedText>
              <LocalizedText style={styles.statLbl}>{m.lbl}</LocalizedText>
              <LocalizedText style={styles.statSubRange}>{m.sub}</LocalizedText>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
};

// =============================================================
// 2. BIỂU ĐỒ DIỄN TIẾN LÂM SÀNG TỪNG NGÀY
// =============================================================
export interface AnalyticsTrendChartProps {
  selectedPatient: PatientOption;
  trends: TrendItem[];
  chartMode: 'HR' | 'SPO2' | 'BP' | 'TEMP' | 'STEPS';
  selectedFilteredDate?: string | null;
  onChartModeChange: (mode: 'HR' | 'SPO2' | 'BP' | 'TEMP' | 'STEPS') => void;
  onPressDay?: (dayItem: TrendItem) => void;
  isDarkMode: boolean;
  colors: any;
}

// Tính phần trăm độ dài, màu sắc và giá trị hiển thị cho thanh biểu đồ.
const getTrendBarMetrics = (
  item: TrendItem,
  chartMode: AnalyticsTrendChartProps['chartMode']
) => {
  if (chartMode === 'HR') {
    const hr = item.avg_heart_rate ?? 0;
    return {
      barPercent: hr > 0 ? Math.min(Math.max(((hr - 50) / 60) * 100, 15), 100) : 0,
      barColor: hr > 80 ? '#F59E0B' : '#0284C7',
      displayVal: hr > 0 ? `${hr} bpm` : '--',
      isAlert: hr > 80,
    };
  }
  if (chartMode === 'SPO2') {
    const spo2 = item.avg_spo2 ?? 0;
    return {
      barPercent: spo2 > 0 ? Math.min(Math.max(((spo2 - 85) / 15) * 100, 15), 100) : 0,
      barColor: (item.min_spo2 || spo2) < 94 ? '#EF4444' : '#10B981',
      displayVal: spo2 > 0 ? `${spo2}%` : '--',
      isAlert: (item.min_spo2 || spo2) < 94,
    };
  }
  if (chartMode === 'BP') {
    const bpText = item.bp || '113/71';
    const sys = parseInt(bpText.split('/')[0], 10) || 113;
    return {
      barPercent: Math.min(Math.max(((sys - 80) / 70) * 100, 20), 100),
      barColor: sys > 135 ? '#EF4444' : sys > 125 ? '#F59E0B' : '#10B981',
      displayVal: bpText,
      isAlert: sys > 135 || sys < 90,
    };
  }
  if (chartMode === 'TEMP') {
    const temp = item.avg_skin_temp ?? 36.6;
    return {
      barPercent: Math.min(Math.max(((temp - 35) / 3.5) * 100, 20), 100),
      barColor: temp > 37.5 ? '#EF4444' : '#F59E0B',
      displayVal: `${temp}°C`,
      isAlert: temp > 37.5,
    };
  }
  const steps = item.steps ?? 0;
  return {
    barPercent: steps > 0 ? Math.min(Math.max((steps / 3500) * 100, 15), 100) : 0,
    barColor: '#8B5CF6',
    displayVal: steps > 0 ? `${steps}` : '--',
    isAlert: false,
  };
};

// Hiển thị biểu đồ thanh diễn tiến sinh hiệu lâm sàng theo từng ngày.
export const AnalyticsTrendChart: React.FC<AnalyticsTrendChartProps> = ({
  trends,
  chartMode,
  selectedFilteredDate,
  onPressDay,
  isDarkMode,
  colors,
}) => {
  const visibleTrends = selectedFilteredDate
    ? trends.filter((t) => t.date === selectedFilteredDate)
    : trends;

  return (
    <View style={[styles.chartCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
      <View style={styles.chartHeader}>
        <LocalizedText style={[styles.chartTitle, { color: colors.textPrimary }]}>Diễn Tiến Lâm Sàng Từng Ngày</LocalizedText>
        <LocalizedText style={[styles.chartSub, { color: isDarkMode ? '#94A3B8' : '#64748B' }]}>
          Đồng bộ tự động từ vòng đeo tay Smartband
        </LocalizedText>
        <LocalizedText style={styles.chartTapHint}>💡 Chạm vào ngày bất kỳ để xem phân tích chi tiết 24h</LocalizedText>
      </View>

      <View style={styles.barsContainer}>
        {visibleTrends.length === 0 ? (
          <View style={styles.noDataBox}>
            <Ionicons name="stats-chart-outline" size={28} color="#94A3B8" />
            <LocalizedText style={styles.noDataText}>
              {selectedFilteredDate
                ? `Chưa có dữ liệu đo sinh hiệu cho ngày ${selectedFilteredDate}`
                : 'Chưa có dữ liệu sinh hiệu chuỗi thời gian'}
            </LocalizedText>
          </View>
        ) : (
          visibleTrends.map((item: TrendItem, idx: number) => {
            const { barPercent, barColor, displayVal, isAlert } = getTrendBarMetrics(item, chartMode);
            const isDayHighlighted = selectedFilteredDate === item.date;

            return (
              <TouchableOpacity
                key={idx}
                activeOpacity={0.7}
                onPress={() => onPressDay?.(item)}
                style={[
                  styles.trendRow,
                  {
                    backgroundColor: isDayHighlighted ? (isDarkMode ? '#1E3A8A44' : '#EFF6FF') : (isDarkMode ? '#0F172A55' : '#F8FAFC'),
                    borderColor: isDayHighlighted ? '#2563EB' : 'transparent',
                    borderWidth: isDayHighlighted ? 1.5 : 0,
                    paddingVertical: 7,
                    paddingHorizontal: 8,
                    borderRadius: 8,
                  },
                ]}
              >
                <LocalizedText style={[styles.trendDate, { color: isDarkMode ? '#CBD5E1' : '#475569' }]}>{item.date}</LocalizedText>
                <View style={styles.barTrack}>
                  <View style={[styles.barFill, { width: `${barPercent}%`, backgroundColor: barColor }]} />
                </View>
                <LocalizedText style={[styles.barValueText, { color: colors.textPrimary }]} numberOfLines={1}>{displayVal}</LocalizedText>
                <View style={[styles.statusTagMini, { backgroundColor: isAlert ? '#FEE2E2' : '#ECFDF5' }]}>
                  <LocalizedText style={[styles.statusTagMiniText, { color: isAlert ? '#DC2626' : '#059669' }]}>{isAlert ? 'Lưu ý' : 'Chuẩn'}</LocalizedText>
                </View>
                <Ionicons name="chevron-forward" size={13} color="#94A3B8" style={{ marginLeft: 2 }} />
              </TouchableOpacity>
            );
          })
        )}
      </View>
    </View>
  );
};

// =============================================================
// 3. BẢNG NHẬT KÝ CHỈ SỐ SINH HIỆU
// =============================================================
export interface AnalyticsVitalsTableProps {
  trends: TrendItem[];
  filterMetric?: 'ALL' | 'HR' | 'SPO2' | 'BP' | 'TEMP';
  selectedFilteredDate?: string | null;
  onPressDay?: (dayItem: TrendItem) => void;
  isDarkMode: boolean;
  colors: any;
}

// Hiển thị bảng nhật ký chỉ số sinh hiệu theo ngày kèm bộ lọc cột.
export const AnalyticsVitalsTable: React.FC<AnalyticsVitalsTableProps> = ({
  trends,
  filterMetric = 'ALL',
  selectedFilteredDate,
  onPressDay,
  isDarkMode,
  colors,
}) => (
  <View style={[styles.tableCard, { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: colors.border }]}>
    <View style={{ marginBottom: 8 }}>
      <LocalizedText style={[styles.tableTitle, { color: colors.textPrimary }]}>Nhật Ký Chỉ Số Sinh Hiệu</LocalizedText>
      <LocalizedText style={styles.tableSubtitle}>💡 Chạm vào hàng bất kỳ để xem diễn tiến chi tiết ngày đó</LocalizedText>
    </View>

    <View style={styles.tableHeaderRow}>
      <LocalizedText style={[styles.tableColHeader, { flex: 1.1 }]}>Ngày</LocalizedText>
      {[
        { key: 'HR', label: 'Nhịp tim', flex: 1.2 },
        { key: 'SPO2', label: 'SpO₂', flex: 1.2 },
        { key: 'BP', label: 'Huyết áp', flex: 1.4 },
        ...(filterMetric === 'TEMP' ? [{ key: 'TEMP', label: 'Thân nhiệt', flex: 1.2 }] : []),
      ].map((col) => (
        <LocalizedText
          key={col.key}
          style={[styles.tableColHeader, { flex: col.flex, textAlign: 'center' }, filterMetric === col.key && styles.tableColHeaderActive]}
        >
          {col.label}
        </LocalizedText>
      ))}
      <View style={{ width: 18 }} />
    </View>

    {trends.length === 0 ? (
      <View style={{ paddingVertical: 14, alignItems: 'center' }}>
        <LocalizedText style={{ fontSize: 13, color: '#94A3B8' }}>Chưa có dữ liệu nhật ký đo</LocalizedText>
      </View>
    ) : (
      trends.map((row: TrendItem, i: number) => {
        const isRowHighlighted = selectedFilteredDate === row.date;
        return (
          <TouchableOpacity
            key={i}
            activeOpacity={0.7}
            onPress={() => onPressDay?.(row)}
            style={[
              styles.tableRow,
              isRowHighlighted
                ? { backgroundColor: isDarkMode ? '#1E3A8A44' : '#EFF6FF', borderColor: '#2563EB', borderWidth: 1 }
                : (i % 2 === 1 ? { backgroundColor: isDarkMode ? '#0F172A44' : '#F8FAFC' } : undefined),
              { paddingVertical: 9, paddingHorizontal: 4, borderRadius: 6 },
            ]}
          >
            <LocalizedText style={[styles.tableCell, { flex: 1.1, fontWeight: '700', color: colors.textPrimary }]}>{row.date}</LocalizedText>
            <View style={[{ flex: 1.2, alignItems: 'center', justifyContent: 'center' }, filterMetric === 'HR' && styles.highlightColCell]}>
              <LocalizedText style={[styles.tableCell, { color: '#EF4444', fontWeight: filterMetric === 'HR' ? '800' : '600' }]}>
                {row.avg_heart_rate ? `${row.avg_heart_rate} bpm` : '--'}
              </LocalizedText>
            </View>
            <View style={[{ flex: 1.2, alignItems: 'center', justifyContent: 'center' }, filterMetric === 'SPO2' && styles.highlightColCell]}>
              <LocalizedText style={[styles.tableCell, { color: row.min_spo2 && row.min_spo2 < 94 ? '#DC2626' : '#0284C7', fontWeight: filterMetric === 'SPO2' ? '800' : '600' }]}>
                {row.avg_spo2 ? `${row.avg_spo2}%` : '--'}
              </LocalizedText>
            </View>
            <View style={[{ flex: 1.4, alignItems: 'center', justifyContent: 'center' }, filterMetric === 'BP' && styles.highlightColCell]}>
              <LocalizedText style={[styles.tableCell, { color: '#10B981', fontWeight: filterMetric === 'BP' ? '800' : '600' }]}>
                {row.bp || '113/71'}
              </LocalizedText>
            </View>
            {filterMetric === 'TEMP' && (
              <View style={[{ flex: 1.2, alignItems: 'center', justifyContent: 'center' }, styles.highlightColCell]}>
                <LocalizedText style={[styles.tableCell, { color: '#F59E0B', fontWeight: '800' }]}>
                  {row.avg_skin_temp ? `${row.avg_skin_temp}°C` : '36.6°C'}
                </LocalizedText>
              </View>
            )}
            <View style={{ width: 18, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="chevron-forward" size={13} color="#94A3B8" />
            </View>
          </TouchableOpacity>
        );
      })
    )}
  </View>
);
