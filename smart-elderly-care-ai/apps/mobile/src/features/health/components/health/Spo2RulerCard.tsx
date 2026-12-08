/**
 * ============================================================================
 * TỔNG QUAN FILE: Spo2RulerCard.tsx (apps/mobile/src/features/health/components/health)
 * ============================================================================
 * - Vai trò: Thẻ thước đo độ bão hòa oxy máu SpO2 (thang 90%–100%) nằm toàn chiều rộng
 *   dưới lưới 2 thẻ mini trong `HealthTrendsCard`.
 * - Ai gọi / Nơi sử dụng: `HealthTrendsCard`.
 * - Cách hoạt động: Lấy cấu hình badge từ `getSpo2BadgeConfig`, định vị mũi tên kim chỉ theo `spo2PinPercent`
 *   trên 2 vùng màu cảnh báo/an toàn và hiển thị mốc chuẩn >= 95%.
 */
// Thẻ hiển thị chỉ số oxy máu SpO2 kèm thước đo ngang ngưỡng 90-100 phần trăm và huy hiệu cảnh báo.
import React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../../theme/colors';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import { getSpo2BadgeConfig } from './healthTrendsHelpers';
import { healthTrendsStyles as styles } from './healthTrendsStyles';

/** Props đầu vào cho thẻ thước đo chỉ số SpO2 hiện tại. */
interface Spo2RulerCardProps {
  isDarkMode: boolean;
  colors: any;
  hasSpO2: boolean;
  spo2Value: number | null;
  spo2PinPercent: number;
  minSpO2: number;
  onPress: () => void;
}

// Các mốc vạch chia cố định trên thước đo từ 90% đến 100%, nhấn mạnh mốc chuẩn 95%.
const SPO2_RULER_TICKS = [
  { label: '90%', isStandard: false },
  { label: '92%', isStandard: false },
  { label: '95% (Chuẩn)', isStandard: true },
  { label: '98%', isStandard: false },
  { label: '100%', isStandard: false },
] as const;

/**
 * Thẻ hiển thị chỉ số SpO2 hiện tại kèm thanh thước đo ngang 2 vùng (cảnh báo / an toàn) và huy hiệu đánh giá.
 */
export function Spo2RulerCard({
  isDarkMode,
  colors,
  hasSpO2,
  spo2Value,
  spo2PinPercent,
  minSpO2,
  onPress,
}: Spo2RulerCardProps) {
  // Tính màu nền, icon và nhãn trạng thái SpO2 dựa trên ngưỡng minSpO2 cài đặt của bệnh nhân
  const badge = getSpo2BadgeConfig(hasSpO2, spo2Value, isDarkMode, minSpO2);

  return (
    <TouchableOpacity
      style={[styles.spo2GaugeCard, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}
      activeOpacity={0.8}
      onPress={onPress}
    >
      {/* Hàng trên: icon giọt nước + tiêu đề và badge phần trăm hiện tại */}
      <View style={styles.spo2CardTop}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, marginRight: 8 }}>
          <View style={styles.spo2IconCircle}>
            <Ionicons name="water" size={16} color="#0284C7" />
          </View>
          <Text style={[styles.spo2CardTitle, isDarkMode && { color: colors.textPrimary }]} numberOfLines={1}>
            Chỉ số Oxy máu SpO₂
          </Text>
        </View>
        <View style={[styles.spo2BadgeGreen, { backgroundColor: badge.bg }]}>
          <Ionicons name={badge.iconName} size={13} color={badge.iconColor} />
          <Text
            style={[styles.spo2BadgeGreenText, { color: badge.textColor }]}
            numberOfLines={1}
          >
            {badge.label}
          </Text>
        </View>
      </View>

      {/* Thước đo ngang SpO2 từ 90% đến 100% */}
      <View style={styles.rulerContainer}>
        <View style={styles.rulerTrackBg}>
          <View style={styles.rulerZoneWarning} />
          <View style={styles.rulerZoneSafe} />
          {hasSpO2 && (
            <View style={[styles.rulerMarkerPin, { left: `${spo2PinPercent}%` }]}>
              <View style={styles.rulerPointerArrow} />
              <View style={styles.rulerPointerDot} />
            </View>
          )}
        </View>

        {/* Các mốc số cố định trên thước đo chuẩn y tế */}
        <View style={styles.rulerTicksRow}>
          {SPO2_RULER_TICKS.map((tick) => (
            <Text
              key={tick.label}
              style={[
                styles.rulerTickText,
                tick.isStandard
                  ? { fontWeight: '700', color: Colors.primary }
                  : isDarkMode && { color: colors.textSecondary },
              ]}
            >
              {tick.label}
            </Text>
          ))}
        </View>
      </View>

      {/* Dòng ghi chú chân thẻ giải thích ngưỡng SpO2 an toàn */}
      <View style={styles.spo2FooterRow}>
        <Ionicons
          name={hasSpO2 ? 'shield-checkmark-outline' : 'information-circle-outline'}
          size={14}
          color={hasSpO2 ? '#15803D' : '#64748B'}
        />
        <Text style={[styles.spo2FooterNote, isDarkMode && { color: colors.textSecondary }]}>
          {hasSpO2
            ? 'Ngưỡng an toàn ≥ 95% • Nồng độ oxy bão hoà duy trì tối ưu'
            : 'Chưa ghi nhận dữ liệu đo SpO₂ từ vòng đeo tay'}
        </Text>
      </View>
    </TouchableOpacity>
  );
}
