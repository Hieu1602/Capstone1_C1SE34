/**
 * ============================================================================
 * TỔNG QUAN FILE: HomeScreenHeader.tsx (apps/mobile/src/features/home/screens)
 * ============================================================================
 * - Vai trò: Chứa 3 thành phần phần đầu của Trang chủ (`HomeScreen`):
 *   1. `HomeModeToast`: Hộp toast nổi báo kết quả chuyển chế độ an ninh hoặc lỗi.
 *   2. `HomeTopHeader`: Thanh tên ngôi nhà (bấm đổi nhà), nút chuyển Sáng/Tối, chuông thông báo chưa đọc và nút `+` thêm thiết bị.
 *   3. `HomeSecurityModesRow`: Hàng 3 nút chọn nhanh chế độ `Xa` (`AWAY`), `Ở nhà` (`HOME`) và `Tạm tắt / Snooze`.
 * - Ai gọi / Nơi sử dụng: `HomeScreen.tsx`.
 */
// Các thành phần phần đầu của màn hình Trang chủ: toast chế độ, header trên cùng và hàng chế độ an ninh
import React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { ModeToastState } from './HomeScreenHelpers';
import { styles } from './HomeScreen.styles';

/** Props cho thanh thông báo nổi (Toast) hiển thị phản hồi khi chuyển chế độ an ninh. */
interface HomeModeToastProps {
  modeToast: ModeToastState | null;
  isDarkMode: boolean;
  colors: any;
}

/** Toast thông báo nổi phản hồi khi chuyển đổi chế độ bảo vệ hoặc gặp lỗi */
export function HomeModeToast({ modeToast, isDarkMode, colors }: HomeModeToastProps) {
  // Ẩn hoàn toàn khung thông báo nổi trên header khi không có trạng thái toast cần hiển thị.
  if (!modeToast) return null;

  return (
    <View
      pointerEvents="none"
      style={[
        styles.modeToastContainer,
        {
          backgroundColor:
            modeToast.tone === 'error'
              ? isDarkMode ? '#450A0A' : '#FEF2F2'
              : modeToast.tone === 'away'
              ? isDarkMode ? '#1E293B' : '#FFF7ED'
              : isDarkMode ? '#064E3B' : '#ECFDF5',
          borderColor:
            modeToast.tone === 'error' ? '#EF4444' : modeToast.tone === 'away' ? '#F97316' : '#10B981',
        },
      ]}
    >
      <View style={styles.modeToastHeader}>
        <Ionicons
          name={modeToast.tone === 'error' ? 'alert-circle' : modeToast.tone === 'away' ? 'shield-checkmark' : 'home'}
          size={16}
          color={modeToast.tone === 'error' ? '#DC2626' : modeToast.tone === 'away' ? '#EA580C' : '#059669'}
        />
        <Text style={[styles.modeToastTitle, { color: colors.textPrimary }]}>{modeToast.title}</Text>
      </View>
      <Text style={[styles.modeToastBody, { color: colors.textSecondary }]}>{modeToast.body}</Text>
    </View>
  );
}

/** Props cho thanh tiêu đề trên cùng của Trang chủ gồm bộ chọn nhà và các nút chức năng. */
interface HomeTopHeaderProps {
  houseTitle: string;
  isDarkMode: boolean;
  colors: any;
  unreadCount: number;
  canManageDevices: boolean;
  onPressHouseTitle: () => void;
  onToggleTheme: () => void;
  onPressAlerts: () => void;
  onPressDevices: () => void;
}

/** Thanh header Trang chủ gồm bộ chọn ngôi nhà, nút Sáng/Tối, chuông cảnh báo và nút thêm thiết bị */
export function HomeTopHeader({
  houseTitle,
  isDarkMode,
  colors,
  unreadCount,
  canManageDevices,
  onPressHouseTitle,
  onToggleTheme,
  onPressAlerts,
  onPressDevices,
}: HomeTopHeaderProps) {
  return (
    <View style={styles.topHeader}>
      <TouchableOpacity style={styles.houseTitleRow} onPress={onPressHouseTitle} activeOpacity={0.7}>
        <Text style={[styles.houseTitleText, { color: colors.textPrimary }]}>{houseTitle}</Text>
        <Ionicons name="chevron-down" size={16} color={colors.textPrimary} style={{ marginLeft: 4 }} />
      </TouchableOpacity>

      <View style={styles.topRightActions}>
        <TouchableOpacity
          style={[styles.iconCircleBtn, { marginRight: 6 }, isDarkMode && { backgroundColor: colors.iconBg }]}
          onPress={onToggleTheme}
          activeOpacity={0.7}
          accessibilityLabel="Chuyển chế độ Sáng/Tối"
        >
          <Ionicons name={isDarkMode ? 'sunny-outline' : 'moon-outline'} size={22} color={isDarkMode ? '#F59E0B' : colors.textPrimary} />
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.iconCircleBtn, isDarkMode && { backgroundColor: colors.iconBg }]}
          onPress={onPressAlerts}
          activeOpacity={0.7}
        >
          <Ionicons name="notifications-outline" size={22} color={colors.textPrimary} />
          {unreadCount > 0 && <View style={styles.redBadgeDot} />}
        </TouchableOpacity>
        {canManageDevices && (
          <TouchableOpacity
            style={[styles.iconCircleBtn, { marginLeft: 8 }, isDarkMode && { backgroundColor: colors.iconBg }]}
            onPress={onPressDevices}
            activeOpacity={0.7}
            accessibilityLabel="Quản lý thiết bị"
          >
            <Ionicons name="add" size={26} color={colors.textPrimary} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

/** Props cho hàng nút chọn chế độ bảo vệ của ngôi nhà (Xa / Ở nhà / Tạm tắt). */
interface HomeSecurityModesRowProps {
  currentMode: string;
  isSnoozeActive: boolean;
  snoozeButtonLabel: string;
  isDarkMode: boolean;
  colors: any;
  onSelectHouseMode: (mode: 'AWAY' | 'HOME' | 'DISARM') => void;
  onPressSnoozeButton: () => void;
}

/** Hàng nút chuyển nhanh chế độ an ninh ngôi nhà: Xa, Ở nhà và Tạm tắt / Snooze */
export function HomeSecurityModesRow({
  currentMode,
  isSnoozeActive,
  snoozeButtonLabel,
  isDarkMode,
  colors,
  onSelectHouseMode,
  onPressSnoozeButton,
}: HomeSecurityModesRowProps) {
  // Cấu hình trạng thái hiển thị cho từng nút chế độ bảo vệ
  const modePills = [
    { key: 'AWAY', label: 'Xa', icon: 'exit-outline', activeColor: '#10B981', activeStyle: styles.modePillActiveAway, textColor: '#047857', isActive: currentMode === 'AWAY', onPress: () => onSelectHouseMode('AWAY') },
    { key: 'HOME', label: 'Ở nhà', icon: 'home', activeColor: '#3B82F6', activeStyle: styles.modePillActiveHome, textColor: '#1D4ED8', isActive: currentMode === 'HOME', onPress: () => onSelectHouseMode('HOME') },
    { key: 'DISARM', label: snoozeButtonLabel, icon: isSnoozeActive ? 'volume-mute' : 'notifications-off-outline', activeColor: isSnoozeActive ? '#F59E0B' : '#64748B', activeStyle: isSnoozeActive ? styles.modePillActiveSnooze : styles.modePillActiveDisarm, textColor: isSnoozeActive ? (isDarkMode ? '#FBBF24' : '#D97706') : '#475569', isActive: isSnoozeActive || currentMode === 'DISARM', onPress: onPressSnoozeButton },
  ];

  return (
    <View style={styles.modesRow}>
      {modePills.map((m) => (
        <TouchableOpacity
          key={m.key}
          style={[
            styles.modePill,
            m.isActive ? m.activeStyle : styles.modePillInactive,
            !m.isActive && isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
          ]}
          onPress={m.onPress}
          activeOpacity={0.75}
        >
          <View style={[styles.modeIconCircle, { backgroundColor: m.isActive ? m.activeColor : isDarkMode ? colors.surfaceSubtle : '#E2E8F0' }]}>
            <Ionicons name={m.icon as any} size={14} color={m.isActive ? '#FFF' : isDarkMode ? colors.textMuted : '#94A3B8'} />
          </View>
          <Text style={[styles.modePillText, { color: m.isActive ? m.textColor : isDarkMode ? colors.textMuted : '#94A3B8' }]} numberOfLines={1}>
            {m.label}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}
