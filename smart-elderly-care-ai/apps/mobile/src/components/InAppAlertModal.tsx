/**
 * TỔNG QUAN FILE: InAppAlertModal.tsx (mobile/components)
 * - Vai trò: Hộp thoại thông báo chuẩn nội bộ ứng dụng Mobile (thay thế `window.alert`/`Alert` mặc định trên Android, iOS & Expo Web),
 *   hỗ trợ đầy đủ Dark/Light Theme và co giãn cỡ chữ theo `useThemeStore`.
 * - Nơi sử dụng: Render toàn cục tại root App để hiển thị các thông báo từ `useInAppAlertStore`.
 * - Luồng dữ liệu: Lắng nghe `visible` và `alertData` từ `useInAppAlertStore` -> áp dụng biểu tượng/màu theo `type` (`error`, `success`, `warning`, `info`) -> gọi `hideAlert` rồi chạy `btn.onPress`.
 */

import React from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useInAppAlertStore, AlertButton, AlertType } from '../store/useInAppAlertStore';
import { useThemeStore } from '../store/useThemeStore';

/** Cấu hình biểu tượng và màu sắc theo loại thông báo nội bộ (`error`, `success`, `warning`, `info`). */
interface TypeConfig {
  icon: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  badgeBgLight: string;
  badgeBgDark: string;
  defaultBtnBg: string;
}

const TYPE_CONFIGS: Record<AlertType, TypeConfig> = {
  error: {
    icon: 'alert-circle',
    iconColor: '#EF4444',
    badgeBgLight: '#FEF2F2',
    badgeBgDark: 'rgba(239, 68, 68, 0.16)',
    defaultBtnBg: '#EF4444',
  },
  success: {
    icon: 'checkmark-circle',
    iconColor: '#10B981',
    badgeBgLight: '#ECFDF5',
    badgeBgDark: 'rgba(16, 185, 129, 0.16)',
    defaultBtnBg: '#10B981',
  },
  warning: {
    icon: 'warning',
    iconColor: '#F59E0B',
    badgeBgLight: '#FFFBEB',
    badgeBgDark: 'rgba(245, 158, 11, 0.16)',
    defaultBtnBg: '#EA580C',
  },
  info: {
    icon: 'information-circle',
    iconColor: '#0284C7',
    badgeBgLight: '#EFF6FF',
    badgeBgDark: 'rgba(56, 189, 248, 0.16)',
    defaultBtnBg: '#FF7A00',
  },
};

/**
 * Modal hiển thị hộp thoại thông báo/xác nhận tùy chỉnh đồng bộ giao diện Sáng / Tối trên cả Expo Web và React Native.
 */
export const InAppAlertModal: React.FC = () => {
  const { visible, alertData, hideAlert } = useInAppAlertStore();
  const isDarkMode = useThemeStore((s) => s.isDarkMode);
  const fontScale = useThemeStore((s) => s.fontScale);

  // Không render modal thông báo nội bộ khi trạng thái ẩn hoặc thiếu dữ liệu nội dung cảnh báo.
  if (!visible || !alertData) {
    return null;
  }

  const { title, message, buttons = [], type = 'info', cancelable = true } = alertData;
  const config = TYPE_CONFIGS[type] || TYPE_CONFIGS.info;
  const infoIconColor = type === 'info' && isDarkMode ? '#38BDF8' : config.iconColor;
  const badgeBg = isDarkMode ? config.badgeBgDark : config.badgeBgLight;

  const palette = isDarkMode
    ? {
        backdrop: 'rgba(2, 6, 23, 0.76)',
        cardBg: '#1E293B',
        cardBorder: '#334155',
        title: '#F8FAFC',
        message: '#CBD5E1',
        cancelBg: '#0F172A',
        cancelBorder: '#334155',
        cancelText: '#CBD5E1',
      }
    : {
        backdrop: 'rgba(15, 23, 42, 0.60)',
        cardBg: '#FFFFFF',
        cardBorder: '#E2E8F0',
        title: '#0F172A',
        message: '#475569',
        cancelBg: '#F1F5F9',
        cancelBorder: '#E2E8F0',
        cancelText: '#475569',
      };

  /**
   * Đóng modal thông báo trước rồi mới thực thi callback `btn.onPress` (sau 50ms) để tránh xung đột đóng/mở modal liên tiếp.
   * @param btn Cấu hình nút hành động mà người dùng vừa bấm.
   */
  const handleButtonPress = (btn: AlertButton) => {
    hideAlert();
    if (btn.onPress) {
      setTimeout(() => {
        btn.onPress?.();
      }, 50);
    }
  };

  const handleDismiss = () => {
    if (cancelable !== false) {
      hideAlert();
    }
  };

  // Chỉ xếp ngang khi có đúng 2 nút ngắn; 3+ nút hoặc nhãn dài tự xếp dọc để tránh bóp chữ
  const useRowLayout =
    buttons.length === 2 && buttons.every((b) => (b.text || '').trim().length <= 16);

  const scaledTitleSize = Math.round(18 * fontScale);
  const scaledMessageSize = Math.round(14 * fontScale);

  return (
    <Modal
      transparent
      visible={visible}
      animationType="fade"
      onRequestClose={handleDismiss}
      statusBarTranslucent
    >
      <Pressable
        style={[styles.backdrop, { backgroundColor: palette.backdrop }]}
        onPress={handleDismiss}
      >
        <Pressable
          style={[
            styles.card,
            {
              backgroundColor: palette.cardBg,
              borderColor: palette.cardBorder,
            },
          ]}
          onPress={(e) => e.stopPropagation()}
        >
          {/* Icon Badge */}
          <View style={[styles.iconBadge, { backgroundColor: badgeBg }]}>
            <Ionicons name={config.icon} size={28} color={infoIconColor} />
          </View>

          {/* Tiêu đề */}
          <Text
            style={[
              styles.title,
              {
                color: palette.title,
                fontSize: scaledTitleSize,
                lineHeight: Math.round(scaledTitleSize * 1.35),
              },
            ]}
          >
            {title}
          </Text>

          {/* Nội dung thông báo */}
          {message ? (
            <Text
              style={[
                styles.message,
                {
                  color: palette.message,
                  fontSize: scaledMessageSize,
                  lineHeight: Math.round(scaledMessageSize * 1.43),
                },
              ]}
            >
              {message}
            </Text>
          ) : null}

          {/* Cụm nút hành động */}
          <View
            style={[
              styles.buttonGroup,
              useRowLayout ? styles.buttonGroupRow : styles.buttonGroupCol,
            ]}
          >
            {buttons.map((btn, index) => {
              const isCancel = btn.style === 'cancel';
              const isDestructive = btn.style === 'destructive';

              let btnBg = config.defaultBtnBg;
              let btnBorderColor = 'transparent';
              let textColor = '#FFFFFF';

              if (isCancel) {
                btnBg = palette.cancelBg;
                btnBorderColor = palette.cancelBorder;
                textColor = palette.cancelText;
              } else if (isDestructive) {
                btnBg = '#EF4444';
                textColor = '#FFFFFF';
              }

              return (
                <TouchableOpacity
                  key={index}
                  style={[
                    styles.button,
                    useRowLayout && styles.buttonFlex,
                    {
                      backgroundColor: btnBg,
                      borderColor: btnBorderColor,
                      borderWidth: isCancel ? 1 : 0,
                    },
                  ]}
                  activeOpacity={0.82}
                  onPress={() => handleButtonPress(btn)}
                >
                  <Text style={[styles.buttonText, { color: textColor }]}>
                    {btn.text || 'Đồng ý'}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    zIndex: 999999,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 24,
    paddingTop: 24,
    paddingBottom: 20,
    paddingHorizontal: 22,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.24,
    shadowRadius: 24,
    elevation: 14,
    borderWidth: 1,
  },
  iconBadge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 14,
  },
  title: {
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 6,
  },
  message: {
    fontWeight: '400',
    textAlign: 'center',
    marginBottom: 20,
    paddingHorizontal: 4,
  },
  buttonGroup: {
    width: '100%',
  },
  buttonGroupCol: {
    flexDirection: 'column',
    gap: 10,
  },
  buttonGroupRow: {
    flexDirection: 'row',
    gap: 10,
  },
  button: {
    minHeight: 46,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  buttonFlex: {
    flex: 1,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
  },
});

export default InAppAlertModal;
