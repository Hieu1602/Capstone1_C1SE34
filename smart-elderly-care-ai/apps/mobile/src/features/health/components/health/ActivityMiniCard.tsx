/**
 * ============================================================================
 * TỔNG QUAN FILE: ActivityMiniCard.tsx (apps/mobile/src/features/health/components/health)
 * ============================================================================
 * - Vai trò: Thẻ mini thứ hai trong lưới "Xu hướng sinh hiệu hôm nay", tóm tắt tỷ lệ thời gian
 *   Đi lại / Ngồi / Nghỉ ngơi của người cao tuổi.
 * - Ai gọi / Nơi sử dụng: `HealthTrendsCard` (`features/health/components/HealthTrendsCard.tsx`).
 * - Cách hoạt động: Dựng thanh tiến trình xếp chồng 3 đoạn màu (xanh ngọc / xanh dương / tím),
 *   kèm chú thích phần trăm và nhãn tóm tắt thời gian vận động; khi chưa có dữ liệu hiển thị thanh xám rỗng.
 */
// Thẻ tóm tắt tỷ lệ đi lại, ngồi và nghỉ ngơi bằng thanh tiến trình xếp chồng và chú thích.
import React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import { healthTrendsStyles as styles } from './healthTrendsStyles';
import type { TodayActivityStats } from './healthTrendsHelpers';

/** Props đầu vào cho thẻ tóm tắt tỷ lệ hoạt động thể chất trong ngày. */
interface ActivityMiniCardProps {
  isDarkMode: boolean;
  colors: any;
  hasAnyData: boolean;
  activityStats?: TodayActivityStats;
  onPress: () => void;
}

/**
 * Thẻ nhỏ hiển thị thanh tiến trình tỷ lệ Đi lại / Ngồi / Nghỉ và điều hướng xem chi tiết vận động.
 */
export function ActivityMiniCard({
  isDarkMode,
  colors,
  hasAnyData,
  activityStats,
  onPress,
}: ActivityMiniCardProps) {
  // Chỉ render màu phần trăm thực tế khi thiết bị có dữ liệu sinh hiệu lẫn thống kê vận động hợp lệ
  const showData = Boolean(hasAnyData && activityStats?.hasData);
  const segments = [
    { key: 'walk', label: 'Đi lại', percent: activityStats?.walkPct ?? 0, color: '#10B981' },
    { key: 'sit', label: 'Ngồi', percent: activityStats?.sitPct ?? 0, color: '#0284C7' },
    { key: 'rest', label: 'Nghỉ', percent: activityStats?.restPct ?? 0, color: '#8B5CF6' },
  ];

  return (
    <TouchableOpacity
      style={[styles.miniChartCard, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}
      activeOpacity={0.8}
      onPress={onPress}
    >
      {/* Tiêu đề thẻ + icon vận động */}
      <View style={styles.miniCardTop}>
        <Text style={[styles.miniCardTitle, isDarkMode && { color: colors.textPrimary }]}>
          Vận động &amp; Sinh hoạt
        </Text>
        <Ionicons name="body" size={15} color="#0284C7" />
      </View>

      {/* Stacked progress bar */}
      <View style={[styles.stackedBarTrack, isDarkMode && { backgroundColor: colors.surfaceSubtle }]}>
        {showData ? (
          segments.map((seg) =>
            seg.percent > 0 ? (
              <View
                key={seg.key}
                style={[styles.stackedSegment, { flex: seg.percent, backgroundColor: seg.color }]}
              />
            ) : null
          )
        ) : (
          <View
            style={[
              styles.stackedSegment,
              { flex: 100, backgroundColor: isDarkMode ? '#334155' : '#E2E8F0' },
            ]}
          />
        )}
      </View>

      {/* Chú thích stacked bar */}
      <View style={styles.stackedLegendGrid}>
        {segments.map((seg) => (
          <View key={seg.key} style={styles.legendItem}>
            <View
              style={[
                styles.legendDot,
                { backgroundColor: showData ? seg.color : '#94A3B8' },
              ]}
            />
            <Text style={[styles.legendText, isDarkMode && { color: colors.textSecondary }]}>
              {showData ? `${seg.label} ${seg.percent}%` : `${seg.label} --`}
            </Text>
          </View>
        ))}
      </View>

      {/* Dòng tóm tắt tổng thời lượng Vận động vs Nghỉ ngơi ở đáy thẻ */}
      <View style={[styles.activitySummaryCard, isDarkMode && { backgroundColor: colors.surfaceSubtle }]}>
        <Text style={[styles.activitySummaryText, isDarkMode && { color: colors.textSecondary }]}>
          {showData ? (
            <>
              Vận động: <Text style={styles.boldGreen}>{activityStats?.activeLabel}</Text> | Nghỉ:{' '}
              <Text style={styles.boldBlue}>{activityStats?.restLabel}</Text>
            </>
          ) : (
            'Chưa ghi nhận vận động'
          )}
        </Text>
      </View>
    </TouchableOpacity>
  );
}
