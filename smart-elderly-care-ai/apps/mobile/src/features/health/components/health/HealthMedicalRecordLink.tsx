/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthMedicalRecordLink.tsx (apps/mobile/src/features/health/components/health)
 * ============================================================================
 * - Vai trò: Nút thẻ điều hướng nhanh từ trang chi tiết sinh hiệu sang Hồ sơ Bệnh án Điện tử (mã hóa AES-256).
 * - Ai gọi / Nơi sử dụng: `HealthDetailScreen`.
 * - Cách hoạt động: Render `TouchableOpacity` gồm icon y tế màu xanh, tiêu đề mô tả và mũi tên điều hướng;
 *   nhận `onPress` từ màn hình cha để mở `PatientMedicalRecordScreen`.
 */
// Component nút điều hướng đến Hồ sơ Bệnh án Điện tử chuẩn AES-256
import React from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Shadows } from '../../../../theme/colors';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';

/** Props đầu vào cho nút mở Hồ sơ Bệnh án Điện tử. */
interface HealthMedicalRecordLinkProps {
  onPress: () => void;
  isDarkMode?: boolean;
  colors?: any;
}

/**
 * Thẻ liên kết mở màn hình Hồ sơ Bệnh án Điện tử của người cao tuổi,
 * hiển thị tiêu đề chuẩn bảo mật AES-256 và tóm tắt nội dung bên trong.
 */
export const HealthMedicalRecordLink: React.FC<HealthMedicalRecordLinkProps> = ({
  onPress,
  isDarkMode = false,
  colors = {},
}) => {
  return (
    <TouchableOpacity
      style={[
        styles.recordLinkCard,
        isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
      ]}
      onPress={onPress}
      activeOpacity={0.8}
    >
      {/* Khối trái: icon bệnh án + tiêu đề và mô tả ngắn */}
      <View style={styles.recordLinkLeft}>
        <View style={styles.recordLinkIconCircle}>
          <Ionicons name="medical" size={20} color="#2563EB" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.recordLinkTitle, { color: colors.textPrimary }]}>
            Hồ Sơ Bệnh Án Điện Tử (Chuẩn AES-256)
          </Text>
          <Text style={[styles.recordLinkSub, { color: colors.textMuted }]}>
            Xem tiền sử tim mạch, huyết áp, đơn thuốc và nhật ký bác sĩ điều trị
          </Text>
        </View>
      </View>
      {/* Biểu tượng mũi tên báo hiệu có thể bấm để chuyển trang */}
      <Ionicons name="chevron-forward" size={18} color="#2563EB" />
    </TouchableOpacity>
  );
};

// Style cho thẻ liên kết hồ sơ bệnh án
const styles = StyleSheet.create({
  recordLinkCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
    ...Shadows.soft,
  },
  recordLinkLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 8,
  },
  recordLinkIconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  recordLinkTitle: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 2,
  },
  recordLinkSub: {
    fontSize: 11,
    lineHeight: 15,
  },
});

