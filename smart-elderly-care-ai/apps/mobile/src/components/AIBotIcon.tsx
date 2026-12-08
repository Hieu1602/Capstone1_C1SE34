/**
 * TỔNG QUAN FILE: AIBotIcon.tsx (apps/mobile/src/components)
 * - Vai trò: Component hiển thị biểu tượng Robot Trợ lý AI 3D từ `assets/ai_operator_bot.png`, tái sử dụng ở Bottom Tab, màn hình chào và tin nhắn Bot.
 * - Ai gọi / Nơi sử dụng: Thanh điều hướng tab chính và màn hình Trợ lý AI (`mobile`).
 * - Luồng dữ liệu: Nhận `size` (mặc định 48px) và `focused` (phóng to nhẹ 1.08x khi tab đang chọn).
 */

import React, { memo } from 'react';
import { View, Image, StyleSheet } from 'react-native';

const BOT_IMAGE = require('../../assets/ai_operator_bot.png');

/**
 * Props cho component AIBotIcon:
 * @property {number}  [size=48]        - Kích thước vuông (width & height) tính theo pixel.
 * @property {boolean} [focused=false]  - Trạng thái tab đang được kích hoạt (để phóng to nhẹ).
 */
interface Props {
  size?: number;
  focused?: boolean;
}

// Hiển thị biểu tượng hình ảnh robot AI với kích thước tùy chỉnh và trạng thái focus.
function AIBotIconComponent({ size = 48, focused = false }: Props) {
  return (
    // Khung bao bọc icon: Cố định kích thước vuông và áp dụng hiệu ứng khi tab được focus
    <View style={[styles.wrapper, { width: size, height: size }, focused && styles.wrapperFocused]}>
      {/* Hình ảnh Robot AI lấy trực tiếp từ thư mục assets tập trung */}
      <Image
        source={BOT_IMAGE}
        style={{ width: size, height: size }}
        resizeMode="contain"
        fadeDuration={0}
      />
    </View>
  );
}

export default memo(AIBotIconComponent);

// ------------------------------------------------------------------------------
// Stylesheet
// ------------------------------------------------------------------------------
const styles = StyleSheet.create({
  // Canh giữa biểu tượng bên trong khung chứa
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Hiệu ứng phóng to nhẹ 1.08x tạo cảm giác nổi bật khi người dùng chọn tab AI
  wrapperFocused: {
    transform: [{ scale: 1.08 }],
  },
});

