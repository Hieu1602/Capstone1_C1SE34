/**
 * TỔNG QUAN FILE: ProfileSettingsAccordion.tsx (features/auth/components/profile)
 * - Vai trò: Khối accordion có thể mở rộng/thu gọn mục "Cài đặt và quyền riêng tư" (Thông báo & Âm thanh, Cỡ chữ, Giao diện Sáng/Tối, Trung tâm bảo mật, Đổi mật khẩu).
 * - Nơi sử dụng: Màn hình Menu / Hồ sơ người dùng (`ProfileScreen`).
 * - Luồng dữ liệu: Nhận cờ `isExpanded` và các callback mở modal/màn hình cài đặt con từ `ProfileScreen`.
 */

import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import React from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { CameraFaceConsentRow } from './CameraFaceConsentRow';

/** Props của khối accordion Cài đặt và quyền riêng tư. */
interface ProfileSettingsAccordionProps {
  /** Trạng thái đang mở rộng hay thu gọn danh sách mục cài đặt. */
  isExpanded: boolean;
  /** Chuyển đổi trạng thái mở/đóng accordion. */
  onToggle: () => void;
  /** Bật/tắt giao diện Dark Mode. */
  isDarkMode: boolean;
  /** Bảng màu theme hiện tại. */
  colors: any;
  /** Mở cài đặt thông báo & âm thanh. */
  onOpenNotifications: () => void;
  /** Callback tùy chọn mở cài đặt cỡ chữ. */
  onOpenFontSize?: () => void;
  /** Mở cài đặt chế độ giao diện Sáng / Tối. */
  onOpenAppearance: () => void;
  /** Mở Trung tâm bảo mật (2FA, quản lý thiết bị, nhật ký đăng nhập). */
  onOpenSecurityCenter: () => void;
  /** Mở modal đổi mật khẩu tài khoản. */
  onOpenChangePassword: () => void;
}

/**
 * Thẻ accordion "Cài đặt và quyền riêng tư" gồm các mục:
 * Thông báo & Âm thanh, Giao diện Sáng/Tối, Trung tâm bảo mật và Đổi mật khẩu.
 */
export const ProfileSettingsAccordion: React.FC<ProfileSettingsAccordionProps> = ({
  isExpanded,
  onToggle,
  isDarkMode,
  colors,
  onOpenNotifications,
  onOpenFontSize,
  onOpenAppearance,
  onOpenSecurityCenter,
  onOpenChangePassword,
}) => {
  return (
    <View
      style={[
        styles.fbAccordionCard,
        isDarkMode && {
          backgroundColor: colors.card,
          borderColor: colors.border,
        },
      ]}
    >
      {/* Header accordion: bấm để mở rộng hoặc thu gọn */}
      <TouchableOpacity
        style={styles.fbAccordionHeader}
        activeOpacity={0.7}
        onPress={onToggle}
      >
        <View style={styles.fbAccordionHeaderLeft}>
          <Ionicons
            name="settings-outline"
            size={24}
            color={isDarkMode ? colors.textPrimary : '#0F172A'}
          />
          <Text
            style={[
              styles.fbAccordionTitle,
              isDarkMode && { color: colors.textPrimary },
            ]}
          >
            Cài đặt và quyền riêng tư
          </Text>
        </View>
        <Ionicons
          name={isExpanded ? 'chevron-up' : 'chevron-down'}
          size={20}
          color="#64748B"
        />
      </TouchableOpacity>

      {/* Danh sách các tùy chọn cài đặt khi accordion đang mở */}
      {isExpanded && (
        <View style={styles.fbAccordionBody}>
          {/* Cài đặt thông báo & Âm thanh */}
          <TouchableOpacity
            style={styles.fbAccordionSubRow}
            activeOpacity={0.7}
            onPress={onOpenNotifications}
          >
            <View
              style={[
                styles.fbSubIconBox,
                { backgroundColor: '#FEF3C7' },
              ]}
            >
              <Ionicons
                name="notifications-outline"
                size={18}
                color="#D97706"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.fbSubRowTitle,
                  isDarkMode && { color: colors.textPrimary },
                ]}
              >
                Cài đặt thông báo & Âm thanh
              </Text>
              <Text style={styles.fbSubRowSub}>
                Chuông, rung, thông báo đẩy
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color="#CBD5E1" />
          </TouchableOpacity>

          <View
            style={[
              styles.fbSubDivider,
              isDarkMode && { backgroundColor: colors.border },
            ]}
          />


          {/* Chế độ Sáng / Tối */}
          <TouchableOpacity
            style={styles.fbAccordionSubRow}
            activeOpacity={0.7}
            onPress={onOpenAppearance}
          >
            <View
              style={[
                styles.fbSubIconBox,
                { backgroundColor: '#F1F5F9' },
              ]}
            >
              <Ionicons
                name="contrast-outline"
                size={18}
                color="#475569"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.fbSubRowTitle,
                  isDarkMode && { color: colors.textPrimary },
                ]}
              >
                Chế độ giao diện Sáng / Tối
              </Text>
              <Text style={styles.fbSubRowSub}>
                {isDarkMode
                  ? 'Đang dùng Giao diện Tối'
                  : 'Đang dùng Giao diện Sáng'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color="#CBD5E1" />
          </TouchableOpacity>

          <View
            style={[
              styles.fbSubDivider,
              isDarkMode && { backgroundColor: colors.border },
            ]}
          />

          {/* Trung tâm bảo mật */}
          <TouchableOpacity
            style={styles.fbAccordionSubRow}
            activeOpacity={0.7}
            onPress={onOpenSecurityCenter}
          >
            <View
              style={[
                styles.fbSubIconBox,
                { backgroundColor: '#F0FDF4' },
              ]}
            >
              <Ionicons
                name="shield-checkmark-outline"
                size={18}
                color="#16A34A"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.fbSubRowTitle,
                  isDarkMode && { color: colors.textPrimary },
                ]}
              >
                Trung tâm bảo mật
              </Text>
              <Text style={styles.fbSubRowSub}>
                Xác thực 2 bước, quản lý thiết bị & đăng nhập
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color="#CBD5E1" />
          </TouchableOpacity>

          <View
            style={[
              styles.fbSubDivider,
              isDarkMode && { backgroundColor: colors.border },
            ]}
          />

          {/* Đồng ý cho camera nhận ra mình qua ảnh đại diện (không bắt buộc) */}
          <CameraFaceConsentRow isDarkMode={isDarkMode} colors={colors} />

          <View
            style={[
              styles.fbSubDivider,
              isDarkMode && { backgroundColor: colors.border },
            ]}
          />

          {/* Đổi mật khẩu */}
          <TouchableOpacity
            style={styles.fbAccordionSubRow}
            activeOpacity={0.7}
            onPress={onOpenChangePassword}
          >
            <View
              style={[
                styles.fbSubIconBox,
                { backgroundColor: '#FEE2E2' },
              ]}
            >
              <Ionicons
                name="lock-closed-outline"
                size={18}
                color="#EF4444"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.fbSubRowTitle,
                  isDarkMode && { color: colors.textPrimary },
                ]}
              >
                Đổi mật khẩu tài khoản
              </Text>
              <Text style={styles.fbSubRowSub}>
                Cập nhật mã bảo mật đăng nhập
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color="#CBD5E1" />
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  fbAccordionCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
  },
  fbAccordionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  fbAccordionHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  fbAccordionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
  },
  fbAccordionBody: {
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  fbAccordionSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    gap: 12,
  },
  fbSubIconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fbSubRowTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  fbSubRowSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  fbSubDivider: {
    height: 1,
    backgroundColor: '#F1F5F9',
    marginLeft: 46,
  },
});

