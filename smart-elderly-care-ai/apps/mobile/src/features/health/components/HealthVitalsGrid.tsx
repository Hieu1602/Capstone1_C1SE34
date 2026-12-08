/**
 * TỔNG QUAN FILE: HealthVitalsGrid.tsx (apps/mobile/src/features/health/components/HealthVitalsGrid.tsx)
 * - Vai trò: Hiển thị lưới 2x2 gồm 4 thẻ chỉ số sinh tồn chính (Nhịp tim, SpO2, Vận động/Bước chân, Tư thế YOLO-Pose)
 *   và cho phép chạm vào từng thẻ để làm nổi bật (Highlight) chỉ số cần theo dõi.
 * - Nơi sử dụng: Màn hình Chi tiết Sức khỏe (`HealthDetailScreen`) trong `apps/mobile` (Tác giả gốc: Phan Nguyễn Giáng My).
 * - Luồng dữ liệu: Nhận cấu hình `card1..card4` từ màn hình cha -> render 4 thẻ -> gọi `setHighlightedMetric` khi người dùng chạm.
 */

import React from 'react';
import { View, StyleSheet, TouchableOpacity, Dimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { Colors, Shadows } from '../../../theme/colors';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

/** Cấu trúc dữ liệu cấu hình hiển thị cho mỗi thẻ chỉ số sinh hiệu. */
export interface VitalCardConfig {
  /** Tên nhãn chỉ số (ví dụ: Nhịp tim, Oxy máu SpO2). */
  label: string;
  /** Giá trị đo hiện tại đã định dạng thành chuỗi. */
  value: string;
  /** Đơn vị đo đi kèm (ví dụ: bpm, %, bước). */
  unit: string;
  /** Nhãn trạng thái đánh giá (ví dụ: Bình thường, Cảnh báo). */
  status: string;
  /** Màu chữ của huy hiệu trạng thái. */
  statusColor: string;
  /** Màu nền của huy hiệu trạng thái. */
  statusBg: string;
  /** Chuỗi mô tả khoảng tham chiếu an toàn. */
  range: string;
  /** Tên icon Ionicons minh họa cho chỉ số. */
  icon: keyof typeof Ionicons.glyphMap;
  /** Màu biểu tượng icon. */
  iconColor: string;
  /** Màu nền khung tròn chứa icon. */
  iconBg: string;
}

/** Props đầu vào cho lưới 4 thẻ chỉ số HealthVitalsGrid. */
interface HealthVitalsGridProps {
  /** Dữ liệu cấu hình thẻ chỉ số thứ 1 (Nhịp tim). */
  card1: VitalCardConfig;
  /** Dữ liệu cấu hình thẻ chỉ số thứ 2 (Nồng độ Oxy máu SpO2). */
  card2: VitalCardConfig;
  /** Dữ liệu cấu hình thẻ chỉ số thứ 3 (Bước chân / Vận động). */
  card3: VitalCardConfig;
  /** Dữ liệu cấu hình thẻ chỉ số thứ 4 (Tư thế / Trạng thái camera AI). */
  card4: VitalCardConfig;
  /** Tên thẻ chỉ số hiện đang được chọn làm nổi bật (`null` nếu không chọn thẻ nào). */
  highlightedMetric: string | null;
  /** Callback cập nhật thẻ đang làm nổi bật khi người dùng chạm vào thẻ. */
  setHighlightedMetric: (val: string | null) => void;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors: any;
}

/**
 * Lưới 2x2 hiển thị 4 thẻ chỉ số sinh hiệu chính và hỗ trợ chạm để làm nổi bật thẻ đang quan tâm.
 *
 * @param props Dữ liệu 4 thẻ chỉ số, trạng thái highlight và bảng màu giao diện.
 * @returns Khối lưới gồm 4 thẻ chỉ số sinh hiệu.
 */
export const HealthVitalsGrid: React.FC<HealthVitalsGridProps> = React.memo(({
  card1,
  card2,
  card3,
  card4,
  highlightedMetric,
  setHighlightedMetric,
  isDarkMode,
  colors,
}) => {
  return (
    <View style={styles.vitalsGrid}>
      {/* Thẻ 1: Nhịp tim */}
      <TouchableOpacity
        style={[
          styles.vitalBox,
          isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
          highlightedMetric === 'heartRate' && styles.vitalBoxHighlighted,
        ]}
        activeOpacity={0.8}
        onPress={() => setHighlightedMetric(highlightedMetric === 'heartRate' ? null : 'heartRate')}
      >
        <View style={styles.vitalBoxHeader}>
          <View style={[styles.vitalIconWrapper, { backgroundColor: card1.iconBg }]}>
            <Ionicons name={card1.icon} size={20} color={card1.iconColor} />
          </View>
          <View style={[styles.vitalStatusTag, { backgroundColor: card1.statusBg }]}>
            <Text style={[styles.vitalStatusText, { color: card1.statusColor }]}>
              {card1.status}
            </Text>
          </View>
        </View>
        <Text style={[styles.vitalBoxLabel, isDarkMode && { color: colors.textSecondary }]}>{card1.label}</Text>
        <View style={styles.vitalValRow}>
          <Text style={[styles.vitalValNumber, isDarkMode && { color: colors.textPrimary }]}>
            {card1.value}
          </Text>
          {Boolean(card1.unit) && (
            <Text style={[styles.vitalValUnit, isDarkMode && { color: colors.textSecondary }]}>{card1.unit}</Text>
          )}
        </View>
        <Text style={styles.vitalNormalRange}>{card1.range}</Text>
      </TouchableOpacity>

      {/* Thẻ 2: SpO2 */}
      <TouchableOpacity
        style={[
          styles.vitalBox,
          isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
          highlightedMetric === 'spo2' && styles.vitalBoxHighlighted,
        ]}
        activeOpacity={0.8}
        onPress={() => setHighlightedMetric(highlightedMetric === 'spo2' ? null : 'spo2')}
      >
        <View style={styles.vitalBoxHeader}>
          <View style={[styles.vitalIconWrapper, { backgroundColor: card2.iconBg }]}>
            <Ionicons name={card2.icon} size={20} color={card2.iconColor} />
          </View>
          <View style={[styles.vitalStatusTag, { backgroundColor: card2.statusBg }]}>
            <Text style={[styles.vitalStatusText, { color: card2.statusColor }]}>
              {card2.status}
            </Text>
          </View>
        </View>
        <Text style={[styles.vitalBoxLabel, isDarkMode && { color: colors.textSecondary }]}>{card2.label}</Text>
        <View style={styles.vitalValRow}>
          <Text style={[styles.vitalValNumber, isDarkMode && { color: colors.textPrimary }]}>{card2.value}</Text>
          {Boolean(card2.unit) && (
            <Text style={[styles.vitalValUnit, isDarkMode && { color: colors.textSecondary }]}>{card2.unit}</Text>
          )}
        </View>
        <Text style={styles.vitalNormalRange}>{card2.range}</Text>
      </TouchableOpacity>

      {/* Thẻ 3: Vận động & Bước chân */}
      <TouchableOpacity
        style={[
          styles.vitalBox,
          isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
          highlightedMetric === 'steps' && styles.vitalBoxHighlighted,
        ]}
        activeOpacity={0.8}
        onPress={() => setHighlightedMetric(highlightedMetric === 'steps' ? null : 'steps')}
      >
        <View style={styles.vitalBoxHeader}>
          <View style={[styles.vitalIconWrapper, { backgroundColor: card3.iconBg }]}>
            <Ionicons name={card3.icon} size={20} color={card3.iconColor} />
          </View>
          <View style={[styles.vitalStatusTag, { backgroundColor: card3.statusBg }]}>
            <Text style={[styles.vitalStatusText, { color: card3.statusColor }]}>
              {card3.status}
            </Text>
          </View>
        </View>
        <Text style={[styles.vitalBoxLabel, isDarkMode && { color: colors.textSecondary }]}>{card3.label}</Text>
        <View style={styles.vitalValRow}>
          <Text
            style={[
              styles.vitalValNumber,
              isDarkMode && { color: colors.textPrimary },
              card3.value.length > 6 && { fontSize: 16 },
            ]}
          >
            {card3.value}
          </Text>
          {Boolean(card3.unit) && (
            <Text style={[styles.vitalValUnit, isDarkMode && { color: colors.textSecondary }]}>{card3.unit}</Text>
          )}
        </View>
        <Text style={styles.vitalNormalRange}>{card3.range}</Text>
      </TouchableOpacity>

      {/* Thẻ 4: Trạng thái vận động */}
      <TouchableOpacity
        style={[
          styles.vitalBox,
          isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
          highlightedMetric === 'activity' && styles.vitalBoxHighlighted,
        ]}
        activeOpacity={0.8}
        onPress={() => setHighlightedMetric(highlightedMetric === 'activity' ? null : 'activity')}
      >
        <View style={styles.vitalBoxHeader}>
          <View style={[styles.vitalIconWrapper, { backgroundColor: card4.iconBg }]}>
            <Ionicons name={card4.icon} size={20} color={card4.iconColor} />
          </View>
          <View style={[styles.vitalStatusTag, { backgroundColor: card4.statusBg }]}>
            <Text style={[styles.vitalStatusText, { color: card4.statusColor }]}>
              {card4.status}
            </Text>
          </View>
        </View>
        <Text style={[styles.vitalBoxLabel, isDarkMode && { color: colors.textSecondary }]}>{card4.label}</Text>
        <View style={styles.vitalValRow}>
          <Text
            style={[
              styles.vitalValNumber,
              isDarkMode && { color: colors.textPrimary },
              card4.value.length > 8 && { fontSize: 16 },
            ]}
          >
            {card4.value}
          </Text>
        </View>
        <Text style={styles.vitalNormalRange}>{card4.range}</Text>
      </TouchableOpacity>
    </View>
  );
});

const styles = StyleSheet.create({
  vitalsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 14,
  },
  vitalBox: {
    width: (SCREEN_WIDTH - 44) / 2,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    ...Shadows.soft,
  },
  vitalBoxHighlighted: {
    borderColor: Colors.primary,
    borderWidth: 1.5,
  },
  vitalBoxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  vitalIconWrapper: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vitalStatusTag: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  vitalStatusText: {
    fontSize: 10,
    fontWeight: '700',
  },
  vitalBoxLabel: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 4,
  },
  vitalValRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    marginBottom: 4,
  },
  vitalValNumber: {
    fontSize: 24,
    fontWeight: '800',
    color: '#0F172A',
  },
  vitalValUnit: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  vitalNormalRange: {
    fontSize: 10,
    color: '#94A3B8',
  },
});

export default HealthVitalsGrid;

