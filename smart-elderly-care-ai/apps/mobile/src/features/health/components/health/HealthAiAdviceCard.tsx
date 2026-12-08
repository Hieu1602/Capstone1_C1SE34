/**
 * ============================================================================
 * TỔNG QUAN FILE: HealthAiAdviceCard.tsx (apps/mobile/src/features/health/components/health)
 * ============================================================================
 * - Vai trò: Thẻ hiển thị đoạn phân tích / lời khuyên chăm sóc sức khỏe sinh ra bởi Bác sĩ AI.
 * - Ai gọi / Nơi sử dụng: Màn hình `HealthDetailScreen` khi hiển thị đánh giá chỉ số cho người nhà.
 * - Cách hoạt động: Render hộp nền vàng ấm (hoặc nền tối `isDarkMode`) cùng icon tia sáng và chuỗi `aiAdvice`.
 */
// Component thẻ hiển thị lời khuyên sức khỏe từ Bác sĩ AI
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Shadows } from '../../../../theme/colors';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';

/** Props đầu vào gồm nội dung lời khuyên từ AI và cờ giao diện tối. */
interface HealthAiAdviceCardProps {
  aiAdvice: string;
  isDarkMode?: boolean;
}

/**
 * Thẻ hiển thị nội dung tư vấn từ Bác sĩ AI trên màn hình chi tiết sức khỏe,
 * tự đổi bảng màu nền/viền khi bật Dark Mode.
 */
export const HealthAiAdviceCard: React.FC<HealthAiAdviceCardProps> = ({
  aiAdvice,
  isDarkMode = false,
}) => {
  return (
    <View
      style={[
        styles.aiAdviceCard,
        isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
      ]}
    >
      {/* Tiêu đề mục Lời khuyên Bác sĩ AI */}
      <View style={styles.aiAdviceHeader}>
        <Ionicons name="sparkles" size={18} color="#D97706" />
        <Text style={styles.aiAdviceTitle}>Lời khuyên Bác sĩ AI</Text>
      </View>
      {/* Nội dung phân tích và gợi ý chăm sóc */}
      <Text style={[styles.aiAdviceBody, isDarkMode && { color: '#CBD5E1' }]}>
        {aiAdvice}
      </Text>
    </View>
  );
};

// Style cho thẻ lời khuyên Bác sĩ AI
const styles = StyleSheet.create({
  aiAdviceCard: {
    backgroundColor: '#FFFBEB',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#FDE68A',
    padding: 16,
    marginBottom: 14,
    ...Shadows.soft,
  },
  aiAdviceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  aiAdviceTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#B45309',
  },
  aiAdviceBody: {
    fontSize: 12,
    color: '#78350F',
    lineHeight: 19,
  },
});

