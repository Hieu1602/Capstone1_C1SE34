/**
 * TỔNG QUAN FILE: HealthSensorStatusCard.tsx (apps/mobile/src/features/health/components/health/HealthSensorStatusCard.tsx)
 * - Vai trò: Thẻ hiển thị trạng thái kết nối & mức pin của vòng tay thông minh BLE và trạng thái nhận diện âm thanh YAMNet.
 * - Nơi sử dụng: Màn hình Chi tiết Sức khỏe (`HealthDetailScreen`) trong `apps/mobile`.
 * - Luồng dữ liệu: Đọc chuỗi `batteryDisplay` và `acousticStatus` -> tự phân loại pin (chưa gắn / cạn 0% / yếu <=20% / bình thường) -> đổi màu badge.
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../../theme/colors';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';

/** Props đầu vào cho thẻ trạng thái cảm biến HealthSensorStatusCard. */
interface HealthSensorStatusCardProps {
  /** Chuỗi phần trăm pin hoặc trạng thái kết nối vòng đeo tay (ví dụ: `'85%'`, `'--'`, `'Chưa gán'`). */
  batteryDisplay: string;
  /** Trạng thái mô tả môi trường âm thanh nhận diện từ Edge YAMNet (ví dụ: `'Yên tĩnh'`). */
  acousticStatus: string;
  /** Cờ bật/tắt giao diện tối. */
  isDarkMode?: boolean;
  /** Bảng token màu từ `useTheme()`. */
  colors?: any;
}

/**
 * Hiển thị thẻ 2 dòng theo dõi pin vòng đeo tay thông minh BLE và trạng thái cảm biến âm thanh môi trường YAMNet.
 *
 * @param props Dữ liệu pin vòng đeo tay, trạng thái âm thanh và cấu hình giao diện.
 * @returns Thẻ trạng thái cảm biến phần cứng trên màn hình sức khỏe.
 */
export const HealthSensorStatusCard: React.FC<HealthSensorStatusCardProps> = ({
  batteryDisplay,
  acousticStatus,
  isDarkMode = false,
  colors = {},
}) => {
  // Đọc phần trăm pin an toàn để gắn ngưỡng pin yếu (<= 20%), cạn pin (0%) hoặc chưa gắn thiết bị
  const isUnassigned =
    !batteryDisplay ||
    batteryDisplay.includes('Chưa gán') ||
    batteryDisplay === '--' ||
    batteryDisplay.toLowerCase().includes('ngoại tuyến');
  const isDead = !isUnassigned && (batteryDisplay === '0%' || batteryDisplay === '0');
  const isLow = !isUnassigned && !isDead && parseInt(batteryDisplay, 10) <= 20;

  return (
    <View
      style={[
        styles.statusSectionCard,
        isDarkMode && { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
      ]}
    >
      <Text style={[styles.sectionHeading, isDarkMode && { color: colors.textPrimary }]}>
        Trạng thái cảm biến & Môi trường
      </Text>

      {/* Dòng 1: Trạng thái vòng đeo tay BLE (màu icon và badge đổi theo trạng thái kết nối/pin) */}
      <View style={styles.statusRowItem}>
        <View
          style={[
            styles.statusIconBox,
            isUnassigned
              ? { backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9' }
              : isDead
                ? { backgroundColor: '#FEE2E2' }
                : isLow
                  ? { backgroundColor: '#FEF3C7' }
                  : isDarkMode
                    ? { backgroundColor: 'rgba(255, 122, 0, 0.15)' }
                    : undefined,
          ]}
        >
          <Ionicons
            name={isDead ? 'battery-dead' : isLow ? 'battery-half' : 'watch-outline'}
            size={20}
            color={isUnassigned ? '#94A3B8' : isDead ? '#DC2626' : isLow ? '#D97706' : Colors.primary}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.statusItemTitle, isDarkMode && { color: colors.textPrimary }]}>
            Vòng tay thông minh BLE
          </Text>
          <Text style={[styles.statusItemSub, isDarkMode && { color: colors.textSecondary }]}>
            {isUnassigned
              ? 'Chưa gắn vòng đeo tay cho hồ sơ này'
              : `Pin: ${batteryDisplay} • ${isDead ? 'Cạn pin ngắt kết nối' : isLow ? 'Sắp hết pin' : 'Kết nối liên tục'}`}
          </Text>
        </View>
        <View
          style={
            isUnassigned
              ? [styles.offlineBadge, isDarkMode && { backgroundColor: '#1E293B' }]
              : isDead
                ? styles.deadBadge
                : isLow
                  ? styles.lowBadge
                  : styles.onlineBadge
          }
        >
          <View
            style={
              isUnassigned
                ? styles.offlineDot
                : isDead
                  ? styles.deadDot
                  : isLow
                    ? styles.lowDot
                    : styles.onlineDot
            }
          />
          <Text
            style={
              isUnassigned
                ? styles.offlineText
                : isDead
                  ? styles.deadText
                  : isLow
                    ? styles.lowText
                    : styles.onlineText
            }
          >
            {isUnassigned ? 'Chưa gắn' : isDead ? 'Hết pin' : isLow ? 'Pin yếu' : 'Đang đo'}
          </Text>
        </View>
      </View>

      <View style={[styles.divider, isDarkMode && { backgroundColor: colors.border }]} />

      {/* Dòng 2: Trạng thái mô hình nhận diện âm thanh môi trường YAMNet trên Edge Hub */}
      <View style={styles.statusRowItem}>
        <View
          style={[
            styles.statusIconBox,
            { backgroundColor: isDarkMode ? 'rgba(37, 99, 235, 0.15)' : '#EFF6FF' },
          ]}
        >
          <Ionicons name="mic-outline" size={20} color="#2563EB" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.statusItemTitle, isDarkMode && { color: colors.textPrimary }]}>
            Nhận diện âm thanh YAMNet
          </Text>
          <Text style={[styles.statusItemSub, isDarkMode && { color: colors.textSecondary }]}>
            Môi trường: {acousticStatus}
          </Text>
        </View>
        <View style={styles.safeBadge}>
          <Ionicons name="checkmark-circle" size={14} color={Colors.success} />
          <Text style={styles.safeText}>An toàn</Text>
        </View>
      </View>
    </View>
  );
};

// Nhóm style cho thẻ trạng thái cảm biến và các badge mức pin/kết nối
const styles = StyleSheet.create({
  statusSectionCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    ...Shadows.soft,
  },
  sectionHeading: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 12,
  },
  statusRowItem: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statusIconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#FFF7ED',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  statusItemTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  statusItemSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  onlineBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: Colors.success,
    marginRight: 4,
  },
  onlineText: {
    fontSize: 11,
    color: '#15803D',
    fontWeight: '700',
  },
  divider: {
    height: 1,
    backgroundColor: '#F1F5F9',
    marginVertical: 12,
  },
  safeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    gap: 4,
  },
  safeText: {
    fontSize: 11,
    color: '#15803D',
    fontWeight: '700',
  },
  deadBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  deadDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#DC2626',
    marginRight: 4,
  },
  deadText: {
    fontSize: 11,
    color: '#DC2626',
    fontWeight: '700',
  },
  lowBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  lowDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#D97706',
    marginRight: 4,
  },
  lowText: {
    fontSize: 11,
    color: '#D97706',
    fontWeight: '700',
  },
  offlineBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  offlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#94A3B8',
    marginRight: 4,
  },
  offlineText: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '700',
  },
});

