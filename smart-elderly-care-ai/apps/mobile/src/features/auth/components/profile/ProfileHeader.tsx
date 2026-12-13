/**
 * TỔNG QUAN FILE: ProfileHeader.tsx (features/auth/components/profile)
 * - Vai trò: Thanh tiêu đề trên cùng của tab Menu / Hồ sơ gồm chữ "Menu" và 2 nút tròn truy cập nhanh Tìm kiếm & Cài đặt.
 * - Nơi sử dụng: Màn hình Hồ sơ / Menu (`ProfileScreen`).
 * - Luồng dữ liệu: Nhận theme (`isDarkMode`, `colors`) và callback `onPressSearch`, `onPressSettings` từ màn hình cha.
 */

import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import React from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/** Props của thanh tiêu đề màn Menu. */
interface ProfileHeaderProps {
  /** Bật/tắt giao diện Dark Mode. */
  isDarkMode: boolean;
  /** Bảng màu theme hiện tại. */
  colors: any;
  /** Callback mở modal tìm kiếm tính năng (nếu không truyền sẽ fallback về `onPressSettings`). */
  onPressSearch?: () => void;
  /** Callback mở màn hình cài đặt. */
  onPressSettings: () => void;
}

/**
 * Hiển thị tiêu đề "Menu" cùng 2 nút tròn truy cập nhanh Tìm kiếm và Cài đặt.
 */
export const ProfileHeader: React.FC<ProfileHeaderProps> = ({
  isDarkMode,
  colors,
  onPressSearch,
  onPressSettings,
}) => {
  return (
    <View style={styles.fbHeaderRow}>
      <Text style={[styles.fbHeaderTitle, isDarkMode && { color: colors.textPrimary }]}>
        Menu
      </Text>

      {/* Cụm nút hành động bên phải: Tìm kiếm và Cài đặt */}
      <View style={styles.fbHeaderActionIcons}>
        <TouchableOpacity
          style={[styles.fbHeaderCircleBtn, isDarkMode && { backgroundColor: colors.card }]}
          onPress={onPressSearch || onPressSettings}
          activeOpacity={0.7}
        >
          <Ionicons
            name="search"
            size={20}
            color={isDarkMode ? colors.textPrimary : '#1E293B'}
          />
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.fbHeaderCircleBtn, isDarkMode && { backgroundColor: colors.card }]}
          onPress={onPressSettings}
          activeOpacity={0.7}
        >
          <Ionicons
            name="settings-sharp"
            size={20}
            color={isDarkMode ? colors.textPrimary : '#1E293B'}
          />
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  fbHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
    paddingHorizontal: 2,
  },
  fbHeaderTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.5,
  },
  fbHeaderActionIcons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  fbHeaderCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

