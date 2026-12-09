/**
 * TỔNG QUAN FILE: ProfileUserCard.tsx (features/auth/components/profile)
 * - Vai trò: Thẻ hồ sơ tóm tắt ở đầu tab Menu hiển thị ảnh đại diện, tên, huy hiệu vai trò (Chủ hộ / Bác sĩ gia đình / Thành viên / Tài khoản mới) và nút Thêm thành viên hoặc Tham gia nhà.
 * - Nơi sử dụng: Màn hình Menu / Hồ sơ người dùng (`ProfileScreen`).
 * - Luồng dữ liệu: Đồng bộ quyền `fetchMyPermissions` & thông tin nhà `fetchHouseFromBackend` -> xác định huy hiệu và màu sắc -> kích hoạt callback `onPressProfile`, `onPressAddMember`, `onPressJoinHouse`.
 */

import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import React, { useEffect } from 'react';
import { View, TouchableOpacity, StyleSheet, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../../theme/colors';
import { useAuthStore } from '../../../../store/useAuthStore';
import { useVitalStore } from '../../../../store/useVitalStore';

/** Props của thẻ người dùng ở đầu màn hình Menu. */
interface ProfileUserCardProps {
  /** Tên hiển thị của người dùng. */
  displayName: string;
  /** Đường dẫn ảnh đại diện (null nếu dùng icon mặc định). */
  avatarUri: string | null;
  /** Bật/tắt giao diện Dark Mode. */
  isDarkMode: boolean;
  /** Bảng màu theme hiện tại. */
  colors: any;
  /** Mở modal xem và chỉnh sửa thông tin cá nhân. */
  onPressProfile: () => void;
  /** Mở luồng thêm thành viên (hiển thị với Chủ hộ). */
  onPressAddMember?: () => void;
  /** Mở luồng nhập mã mời tham gia nhà (hiển thị khi chưa liên kết nhà). */
  onPressJoinHouse?: () => void;
  /** Nhãn vai trò truyền từ ngoài (nếu có sẽ ưu tiên hiển thị). */
  roleBadgeText?: string;
}

/**
 * Thẻ hồ sơ nhanh hiển thị ảnh đại diện, tên, huy hiệu vai trò (Chủ hộ / Bác sĩ / Thành viên / Tài khoản mới)
 * và nút hành động phụ tương ứng (Thêm thành viên hoặc Tham gia nhà).
 */
export const ProfileUserCard: React.FC<ProfileUserCardProps> = ({
  displayName,
  avatarUri,
  isDarkMode,
  colors,
  onPressProfile,
  onPressAddMember,
  onPressJoinHouse,
  roleBadgeText: propRoleText,
}) => {
  const { permissions, userRole, role, fetchMyPermissions, household_id, has_house } = useAuthStore();
  const { house, fetchHouseFromBackend } = useVitalStore();

  // Đồng bộ quyền hạn và thông tin căn nhà mới nhất khi thẻ được mount
  useEffect(() => {
    fetchMyPermissions?.();
    fetchHouseFromBackend?.();
  }, []);

  // Kiểm tra người dùng đã thuộc về một căn nhà hợp lệ hay chưa
  const hasLinkedHouse = Boolean(
    (house?.id && house?.hasHouse !== false && house?.name && house.name.trim() !== '') ||
    (household_id && has_house) ||
    (permissions?.role_in_house && permissions?.role_in_house !== 'NEW_USER' && permissions?.role_in_house !== 'NONE')
  );

  // Xác định vai trò: Chủ hộ (Owner/Admin) hoặc Bác sĩ gia đình (Doctor)
  const isOwner =
    permissions?.is_owner === true ||
    permissions?.role_in_house === 'OWNER' ||
    userRole === 'admin' ||
    role === 'admin' ||
    userRole === 'owner' ||
    role === 'owner';

  const isDoctor =
    userRole === 'doctor' ||
    role === 'doctor' ||
    permissions?.role_in_house === 'DOCTOR';

  const isActuallyInHouse = hasLinkedHouse && permissions?.role_in_house !== 'NEW_USER' && permissions?.role_in_house !== 'NONE';

  // Chuỗi nhãn, icon và phối màu cho huy hiệu vai trò
  const resolvedRoleText =
    propRoleText ||
    (isOwner
      ? 'Chủ hộ'
      : isDoctor
      ? 'Bác sĩ gia đình'
      : isActuallyInHouse
      ? 'Thành viên'
      : 'Tài khoản mới');

  const roleIcon: keyof typeof Ionicons.glyphMap = isOwner
    ? 'ribbon'
    : isDoctor
    ? 'medkit'
    : isActuallyInHouse
    ? 'people'
    : 'sparkles';

  const roleColor = isOwner ? '#D97706' : isDoctor ? '#2563EB' : isActuallyInHouse ? '#EA580C' : '#64748B';
  const roleBg = isOwner
    ? isDarkMode
      ? 'rgba(217, 119, 6, 0.2)'
      : '#FEF3C7'
    : isDoctor
    ? isDarkMode
      ? 'rgba(37, 99, 235, 0.2)'
      : '#EFF6FF'
    : isActuallyInHouse
    ? isDarkMode
      ? 'rgba(234, 88, 12, 0.15)'
      : '#FFF7ED'
    : isDarkMode
    ? 'rgba(100, 116, 139, 0.2)'
    : '#F1F5F9';

  return (
    <View
      style={[
        styles.fbProfileCard,
        isDarkMode && {
          backgroundColor: colors.card,
          borderColor: colors.border,
        },
      ]}
    >
      {/* Hàng thông tin chính: avatar, họ tên, badge vai trò và mũi tên mở hồ sơ */}
      <TouchableOpacity
        style={styles.fbProfileInfoRow}
        activeOpacity={0.8}
        onPress={onPressProfile}
      >
        <View style={styles.fbAvatarCircle}>
          {avatarUri ? (
            <Image source={{ uri: avatarUri }} style={styles.fbAvatarImg} />
          ) : (
            <Ionicons name="person" size={26} color="#FFFFFF" />
          )}
        </View>
        <View style={styles.fbNameContainer}>
          <Text
            style={[
              styles.fbProfileName,
              isDarkMode && { color: colors.textPrimary },
            ]}
          >
            {displayName}
          </Text>
          <View style={[styles.fbRoleBadgeRow, { backgroundColor: roleBg }]}>
            <Ionicons name={roleIcon} size={11} color={roleColor} />
            <Text style={[styles.fbRoleBadgeText, { color: roleColor }]}>
              {resolvedRoleText}
            </Text>
          </View>
        </View>
        <View style={styles.fbProfileRightBadge}>
          <Ionicons name="chevron-forward" size={20} color="#64748B" />
        </View>
      </TouchableOpacity>

      {/* Hàng hành động phụ theo vai trò: Chủ hộ thêm thành viên, tài khoản mới nhập mã tham gia nhà */}
      {isOwner && Boolean(onPressAddMember) ? (
        <>
          <View
            style={[
              styles.fbCardDivider,
              isDarkMode && { backgroundColor: colors.border },
            ]}
          />

          <TouchableOpacity
            style={styles.fbSubActionRow}
            activeOpacity={0.7}
            onPress={onPressAddMember}
          >
            <View style={styles.fbPlusCircleBtn}>
              <Ionicons name="add" size={20} color="#FFFFFF" />
            </View>
            <Text
              style={[
                styles.fbSubActionText,
                isDarkMode && { color: colors.textPrimary },
              ]}
            >
              Thêm thành viên
            </Text>
          </TouchableOpacity>
        </>
      ) : !hasLinkedHouse && Boolean(onPressJoinHouse || onPressAddMember) ? (
        <>
          <View
            style={[
              styles.fbCardDivider,
              isDarkMode && { backgroundColor: colors.border },
            ]}
          />

          <TouchableOpacity
            style={styles.fbSubActionRow}
            activeOpacity={0.7}
            onPress={onPressJoinHouse || onPressAddMember}
          >
            <View style={[styles.fbPlusCircleBtn, { backgroundColor: '#4F46E5' }]}>
              <Ionicons name="link-outline" size={18} color="#FFFFFF" />
            </View>
            <Text
              style={[
                styles.fbSubActionText,
                { color: '#4F46E5', fontWeight: '700' },
              ]}
            >
              Nhập mã / Liên kết tham gia nhà
            </Text>
          </TouchableOpacity>
        </>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  fbProfileCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#64748B',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  fbProfileInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 12,
  },
  fbAvatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  fbAvatarImg: {
    width: 48,
    height: 48,
    borderRadius: 24,
  },
  fbNameContainer: {
    flex: 1,
    marginLeft: 12,
    justifyContent: 'center',
  },
  
  fbRoleBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
    backgroundColor: '#FFF7ED',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  fbRoleBadgeText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#EA580C',
  },
  fbProfileName: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
  },
  fbProfileRightBadge: {
    padding: 4,
  },
  fbCardDivider: {
    height: 1,
    backgroundColor: '#F1F5F9',
    marginBottom: 10,
  },
  fbSubActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  fbPlusCircleBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#475569',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fbSubActionText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
});

