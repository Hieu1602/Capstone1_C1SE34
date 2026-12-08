/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthOverallBanner.tsx (apps/mobile/src/features/health/components/health)
 * ============================================================================
 * - Vai trò: Banner tổng hợp trạng thái sức khỏe (bình thường hoặc cảnh báo) ở đầu màn hình Chi tiết sức khỏe.
 * - Ai gọi / Nơi sử dụng: `HealthDetailScreen`, nhận cấu hình tính sẵn từ `computeHealthTabConfig`.
 * - Cách hoạt động: Dựa trên cờ `bannerAlert` để chọn tông màu xanh an toàn hoặc đỏ cảnh báo
 *   (viền trái, nền vòng icon, màu chữ tiêu đề) kèm phụ đề diễn giải.
 */
// Component banner tóm tắt trạng thái sức khỏe tổng quan (bình thường hoặc cảnh báo)
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../../theme/colors';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';

/** Props cấu hình nội dung và trạng thái cảnh báo của banner tổng quan sức khỏe. */
interface HealthOverallBannerProps {
  bannerAlert: boolean;
  bannerIcon: keyof typeof Ionicons.glyphMap;
  bannerTitle: string;
  bannerSubtitle: string;
  isDarkMode?: boolean;
  colors?: any;
}

/**
 * Banner hiển thị đánh giá tổng quan tình trạng sinh tồn của người cao tuổi,
 * đổi viền và bảng màu tức thì khi `bannerAlert = true`.
 */
export const HealthOverallBanner: React.FC<HealthOverallBannerProps> = ({
  bannerAlert,
  bannerIcon,
  bannerTitle,
  bannerSubtitle,
  isDarkMode = false,
  colors = {},
}) => {
  return (
    <View
      style={[
        styles.overallCard,
        bannerAlert ? styles.overallCardAlert : styles.overallCardNormal,
        !bannerAlert && isDarkMode && { backgroundColor: colors.card },
      ]}
    >
      {/* Vòng tròn icon trạng thái: đỏ khi có cảnh báo, xanh lá khi ổn định */}
      <View
        style={[
          styles.overallIconCircle,
          { backgroundColor: bannerAlert ? '#FEE2E2' : '#E8FDF3' },
        ]}
      >
        <Ionicons
          name={bannerIcon}
          size={28}
          color={bannerAlert ? Colors.danger : Colors.success}
        />
      </View>
      {/* Tiêu đề đánh giá ngắn gọn và mô tả chi tiết mốc/khoảng thời gian */}
      <View style={{ flex: 1 }}>
        <Text
          style={[
            styles.overallTitle,
            { color: bannerAlert ? Colors.danger : Colors.success },
          ]}
        >
          {bannerTitle}
        </Text>
        <Text style={[styles.overallSubtitle, isDarkMode && { color: colors.textSecondary }]}>
          {bannerSubtitle}
        </Text>
      </View>
    </View>
  );
};

// Style cho banner trạng thái tổng quan (mức bình thường và mức cảnh báo)
const styles = StyleSheet.create({
  overallCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 16,
    marginBottom: 14,
    ...Shadows.soft,
  },
  overallCardNormal: {
    backgroundColor: '#FFFFFF',
    borderLeftWidth: 4,
    borderLeftColor: Colors.success,
  },
  overallCardAlert: {
    backgroundColor: '#FEF2F2',
    borderLeftWidth: 4,
    borderLeftColor: Colors.danger,
  },
  overallIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  overallTitle: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 3,
  },
  overallSubtitle: {
    fontSize: 12,
    color: '#64748B',
    lineHeight: 18,
  },
});

