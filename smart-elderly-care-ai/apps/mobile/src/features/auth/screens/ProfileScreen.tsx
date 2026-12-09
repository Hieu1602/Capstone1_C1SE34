/**
 * TỔNG QUAN FILE: ProfileScreen.tsx (apps/mobile/src/features/auth/screens)
 * - Vai trò: Màn hình Menu / Cá nhân hiển thị thẻ người dùng, lưới lối tắt chức năng, tìm kiếm nhanh Menu (`MenuSearchModal`), accordion Trợ giúp/Cài đặt và tham gia hộ gia đình bằng mã mời.
 * - Ai gọi / Nơi sử dụng: Tab Cá nhân / Menu trong Bottom Tab Navigator của `apps/mobile`.
 * - Luồng dữ liệu: Dùng hook `useProfileManager` kết nối `useAuthStore`, `useVitalStore` và `householdApi` để mở các modal quản lý hồ sơ, bảo mật & cài đặt.
 */

import React, { useEffect, useState, useMemo } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
} from 'react-native';
import { useVitalStore } from '../../../store/useVitalStore';
import { householdApi } from '../../../services/api';
import { HouseJoinCodeModal } from '../../house/components/house';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { SUPPORT_HOTLINE_NUMBER } from '../../../services/emergency';
import { useProfileManager } from '../hooks/useProfileManager';
import { useAuthStore } from '../../../store/useAuthStore';
import {
  ProfileHeader,
  ProfileUserCard,
  ProfileQuickGrid,
  ProfileHelpAccordion,
  ProfileSettingsAccordion,
  LogoutConfirmModal,
  CustomerSupportModal,
  AvatarPickerModal,
  ChangePasswordModal,
  ProfileInfoModal,
  SecurityCenterModal,
  MenuSearchModal,
  SearchableMenuItem,
} from '../components/profile';
import {
  FontSizeSettingsModal,
  NotificationSettingsModal,
  AppearanceSettingsModal,
} from '../components/settings';

/**
 * Màn hình tab Menu/Cá nhân của ứng dụng, kết nối hook `useProfileManager`
 * để điều phối các modal cài đặt, hồ sơ cá nhân, tìm kiếm nhanh và tham gia nhà.
 */
export default function ProfileScreen({ navigation, route }: any) {
  const mgr = useProfileManager(navigation, route);
  const [isSearchVisible, setIsSearchVisible] = useState(false);
  const [isJoinCodeModalVisible, setIsJoinCodeModalVisible] = useState(false);
  const { userRole, role, permissions } = useAuthStore();

  /** Gửi yêu cầu tham gia nhà bằng mã mời và đồng bộ lại thông tin nhà + quyền hạn. */
  const handleJoinHouse = async (inputCode: string) => {
    await householdApi.joinHouse(inputCode);
    await useVitalStore.getState().fetchHouseFromBackend?.();
    await useAuthStore.getState().fetchMyPermissions?.();
  };
  // Xác định quyền Chủ hộ để hiển thị thêm mục mời thành viên trong danh sách tìm kiếm
  const isOwner = userRole === 'admin' || role === 'admin' || permissions?.is_owner === true || permissions?.role_in_house === 'OWNER';

  // Làm mới quyền hạn người dùng khi màn hình mở và mỗi lần quay lại focus
  useEffect(() => {
    useAuthStore.getState().fetchMyPermissions?.();
    return navigation?.addListener?.('focus', () => {
      useAuthStore.getState().fetchMyPermissions?.();
    });
  }, [navigation]);

  // Danh sách toàn bộ mục tính năng/cài đặt phục vụ modal tìm kiếm nhanh `MenuSearchModal`
  const searchItems = useMemo<SearchableMenuItem[]>(() => {
    const isDark = mgr.isDarkMode;

    return [
      {
        id: 'profile-info',
        title: 'Hồ sơ người giám sát',
        subtitle: 'Tài khoản người thân & SĐT liên hệ khẩn cấp',
        category: 'account',
        categoryLabel: 'Tài khoản',
        icon: 'person-circle-outline',
        iconColor: '#6366F1',
        iconBg: isDark ? '#1E1B4B' : '#EEF2FF',
        keywords: [
          'ho so',
          'nguoi giam sat',
          'tai khoan',
          'thong tin ca nhan',
          'so dien thoai',
          'sdt',
          'ten',
          'user',
          'profile',
        ],
        onPress: () => mgr.setUserMenuVisible(true),
      },
      {
        id: 'medical-record',
        title: 'Hồ sơ bệnh án người cao tuổi',
        subtitle: 'Bệnh nền, nhóm máu & đơn thuốc',
        category: 'health',
        categoryLabel: 'Sức khỏe & Y tế',
        icon: 'medkit-outline',
        iconColor: '#0EA5E9',
        iconBg: isDark ? '#082F49' : '#E0F2FE',
        keywords: [
          'benh an',
          'nguoi cao tuoi',
          'don thuoc',
          'nhom mau',
          'tien su benh',
          'ho so y te',
          'medical',
          'record',
        ],
        onPress: () => navigation.navigate('PatientsList', { from: 'Profile' }),
      },
      {
        id: 'house-detail',
        title: mgr.house?.name || 'Nhà của tôi',
        subtitle: `Thành viên: ${mgr.house?.membersCount || 1} • Quản lý phòng & sơ đồ`,
        category: 'device',
        categoryLabel: 'Thiết bị & Nhà',
        icon: 'home-outline',
        iconColor: '#10B981',
        iconBg: isDark ? '#064E3B' : '#ECFDF5',
        keywords: [
          'nha cua toi',
          'phong',
          'quan ly phong',
          'thanh vien',
          'so do nha',
          'house',
          'room',
        ],
        onPress: () => navigation.navigate('HouseDetail', { from: 'Profile' }),
      },
      ...(isOwner ? [{
        id: 'add-member',
        title: 'Thêm thành viên gia đình',
        subtitle: 'Mời người thân cùng theo dõi qua số điện thoại',
        category: 'account' as const,
        categoryLabel: 'Tài khoản',
        icon: 'person-add-outline' as const,
        iconColor: '#10B981',
        iconBg: isDark ? '#064E3B' : '#ECFDF5',
        keywords: [
          'them thanh vien',
          'moi nguoi than',
          'gia dinh',
          'chia se tai khoan',
          'invite',
          'member',
        ],
        onPress: () => navigation.navigate('HouseInvite', { from: 'Profile' }),
      }] : []),
      {
        id: 'devices',
        title: 'Thiết bị kết nối',
        subtitle: 'Camera AI, Vòng đeo tay BLE & Cảm biến',
        category: 'device',
        categoryLabel: 'Thiết bị & Nhà',
        icon: 'hardware-chip-outline',
        iconColor: '#FF7A00',
        iconBg: isDark ? '#451A03' : '#FFF7ED',
        keywords: [
          'thiet bi',
          'camera',
          'vong tay',
          'smartband',
          'ble',
          'cam bien',
          'ket noi',
          'devices',
        ],
        onPress: () => navigation.navigate('Devices', { from: 'Profile' }),
      },
      {
        id: 'add-device',
        title: 'Thêm thiết bị mới',
        subtitle: 'Quét mã QR kết nối Camera AI hoặc Vòng tay BLE',
        category: 'device',
        categoryLabel: 'Thiết bị & Nhà',
        icon: 'add-circle-outline',
        iconColor: '#2563EB',
        iconBg: isDark ? '#1E293B' : '#EFF6FF',
        keywords: [
          'them thiet bi',
          'quet ma',
          'qr code',
          'pair device',
          'them camera',
          'them vong tay',
        ],
        onPress: () => navigation.navigate('AddDevice', { from: 'Profile' }),
      },
      {
        id: 'multiview',
        title: 'Multi-View Camera',
        subtitle: 'Xem nhiều góc quay camera cùng lúc',
        category: 'device',
        categoryLabel: 'Thiết bị & Nhà',
        icon: 'grid-outline',
        iconColor: '#7C3AED',
        iconBg: isDark ? '#2E1065' : '#F3E8FF',
        keywords: [
          'multiview',
          'multi-view',
          'camera',
          'nhieu goc quay',
          'chia man hinh',
          'live view',
        ],
        onPress: () => navigation.navigate('MultiView', { from: 'Profile' }),
      },
      {
        id: 'algo-config',
        title: 'Cấu hình AI',
        subtitle: 'Độ nhạy té ngã, ngưỡng nhịp tim & SpO2',
        category: 'health',
        categoryLabel: 'Sức khỏe & Y tế',
        icon: 'color-wand-outline',
        iconColor: '#8B5CF6',
        iconBg: isDark ? '#3B1D54' : '#F5F3FF',
        keywords: [
          'cau hinh ai',
          'te nga',
          'do nhay',
          'nhip tim',
          'spo2',
          'nguong bao dong',
          'fall detection',
          'ai config',
        ],
        onPress: () => navigation.navigate('AlgoConfig', { from: 'Profile' }),
      },
      {
        id: 'medical-report',
        title: 'Báo cáo sức khỏe',
        subtitle: 'Xuất file PDF & Excel gửi bác sĩ',
        category: 'health',
        categoryLabel: 'Sức khỏe & Y tế',
        icon: 'document-text-outline',
        iconColor: '#2563EB',
        iconBg: isDark ? '#1E293B' : '#EFF6FF',
        keywords: [
          'bao cao',
          'suc khoe',
          'pdf',
          'excel',
          'xuat file',
          'gui bac si',
          'thong ke',
          'report',
        ],
        onPress: () => navigation.navigate('MedicalReport', { from: 'Profile' }),
      },
      {
        id: 'medication-reminder',
        title: 'Lịch nhắc thuốc',
        subtitle: 'Đơn thuốc & Lịch tái khám bác sĩ',
        category: 'health',
        categoryLabel: 'Sức khỏe & Y tế',
        icon: 'calendar-outline',
        iconColor: '#D97706',
        iconBg: isDark ? '#451A03' : '#FEF3C7',
        keywords: [
          'lich nhac thuoc',
          'uong thuoc',
          'don thuoc',
          'tai kham',
          'bac si',
          'nhac nho',
          'medication',
          'reminder',
        ],
        onPress: () => navigation.navigate('MedicationReminder', { from: 'Profile' }),
      },
      {
        id: 'alerts-log',
        title: 'Nhật ký cảnh báo',
        subtitle: 'Sự kiện té ngã & Sinh hiệu bất thường',
        category: 'health',
        categoryLabel: 'Sức khỏe & Y tế',
        icon: 'notifications-outline',
        iconColor: '#EF4444',
        iconBg: isDark ? '#450A0A' : '#FEE2E2',
        keywords: [
          'nhat ky',
          'canh bao',
          'te nga',
          'su kien',
          'sinh hieu',
          'khan cap',
          'alert',
          'notification',
        ],
        onPress: () => navigation.navigate('Alerts', { from: 'Profile' }),
      },
      {
        id: 'ai-assistant',
        title: 'Trợ lý Bác sĩ AI',
        subtitle: 'Tư vấn dinh dưỡng & Vận động 24/7',
        category: 'health',
        categoryLabel: 'Sức khỏe & Y tế',
        icon: 'chatbubble-ellipses-outline',
        iconColor: '#06B6D4',
        iconBg: isDark ? '#164E63' : '#ECFEFF',
        keywords: [
          'tro ly ai',
          'bac si ai',
          'hoi dap',
          'tu van',
          'dinh duong',
          'van dong',
          'chat bot',
          'assistant',
        ],
        onPress: () => navigation.navigate('AIAssistant', { from: 'Profile' }),
      },
      {
        id: 'emergency-115',
        title: 'Gọi cấp cứu y tế khẩn cấp 115',
        subtitle: 'Kết nối trực tiếp đường dây nóng cấp cứu y tế',
        category: 'support',
        categoryLabel: 'Hỗ trợ',
        icon: 'call-outline',
        iconColor: '#EF4444',
        iconBg: isDark ? '#450A0A' : '#FEE2E2',
        badge: 'Khẩn cấp',
        keywords: [
          'cap cuu',
          '115',
          'goi khan cap',
          'duong day nong',
          'benh vien',
          'emergency',
          'sos',
        ],
        onPress: mgr.callEmergencyService,
      },
      {
        id: 'customer-support',
        title: 'Tổng đài hỗ trợ kỹ thuật CSKH 24/7',
        subtitle: 'Hỗ trợ kết nối camera, vòng tay, hub AI',
        category: 'support',
        categoryLabel: 'Hỗ trợ',
        icon: 'headset-outline',
        iconColor: '#3B82F6',
        iconBg: isDark ? '#1E293B' : '#EFF6FF',
        badge: '24/7',
        keywords: [
          'tong dai',
          'cskh',
          'ho tro',
          'ky thuat',
          'hotline',
          'support',
          'lien he',
        ],
        onPress: () => mgr.setCustomerSupportVisible(true),
      },
      {
        id: 'app-info',
        title: 'Hướng dẫn sử dụng',
        subtitle: 'Tài liệu kỹ thuật Smart Elderly Care AI',
        category: 'support',
        categoryLabel: 'Hỗ trợ',
        icon: 'book-outline',
        iconColor: '#8B5CF6',
        iconBg: isDark ? '#3B1D54' : '#F5F3FF',
        keywords: [
          'huong dan su dung',
          'tai lieu',
          'smart elderly care ai',
          'app info',
          'help',
        ],
        onPress: () => navigation.navigate('AppInfo'),
      },
      {
        id: 'settings-general',
        title: 'Cài đặt chung',
        subtitle: 'Vùng, ngôn ngữ giao diện & chế độ Sáng / Tối',
        category: 'settings',
        categoryLabel: 'Cài đặt',
        icon: 'settings-outline',
        iconColor: '#FF7A00',
        iconBg: isDark ? '#451A03' : '#FFF7ED',
        keywords: [
          'cai dat chung',
          'ngon ngu',
          'vung',
          'giao dien',
          'settings',
          'general',
        ],
        onPress: () => navigation.navigate('Settings'),
      },
      {
        id: 'settings-notification',
        title: 'Cài đặt thông báo & Âm thanh',
        subtitle: 'Chuông, rung, thông báo đẩy',
        category: 'settings',
        categoryLabel: 'Cài đặt',
        icon: 'notifications-outline',
        iconColor: '#EAB308',
        iconBg: isDark ? '#422006' : '#FEF9C3',
        keywords: [
          'cai dat thong bao',
          'am thanh',
          'coi hu',
          'rung',
          'thong bao day',
          'notifications',
        ],
        onPress: () => mgr.setNotificationSettingsVisible(true),
      },
      {
        id: 'settings-appearance',
        title: 'Chế độ giao diện Sáng / Tối',
        subtitle: `Đang dùng Giao diện ${isDark ? 'Tối' : 'Sáng'}`,
        category: 'settings',
        categoryLabel: 'Cài đặt',
        icon: 'moon-outline',
        iconColor: '#64748B',
        iconBg: isDark ? '#1E293B' : '#F1F5F9',
        keywords: [
          'che do toi',
          'che do sang',
          'giao dien',
          'dark mode',
          'light mode',
          'theme',
          'mau nen',
        ],
        onPress: () => mgr.setAppearanceVisible(true),
      },
      {
        id: 'settings-security',
        title: 'Trung tâm bảo mật',
        subtitle: 'Xác thực 2 bước, quản lý thiết bị & đăng nhập',
        category: 'settings',
        categoryLabel: 'Cài đặt',
        icon: 'shield-checkmark-outline',
        iconColor: '#10B981',
        iconBg: isDark ? '#064E3B' : '#ECFDF5',
        keywords: [
          'trung tam bao mat',
          'bao mat',
          '2fa',
          'xac thuc 2 buoc',
          'thiet bi dang nhap',
          'security',
        ],
        onPress: () => mgr.setSecurityCenterVisible(true),
      },
      {
        id: 'settings-change-password',
        title: 'Đổi mật khẩu tài khoản',
        subtitle: 'Cập nhật mã bảo mật đăng nhập',
        category: 'account',
        categoryLabel: 'Tài khoản',
        icon: 'key-outline',
        iconColor: '#EF4444',
        iconBg: isDark ? '#450A0A' : '#FEE2E2',
        keywords: [
          'doi mat khau',
          'mat khau',
          'password',
          'cap nhat mat khau',
          'pass',
        ],
        onPress: () => mgr.setChangePasswordVisible(true),
      },
      {
        id: 'logout',
        title: 'Đăng xuất tài khoản',
        subtitle: 'Thoát khỏi phiên làm việc hiện tại',
        category: 'account',
        categoryLabel: 'Tài khoản',
        icon: 'log-out-outline',
        iconColor: '#EF4444',
        iconBg: isDark ? '#450A0A' : '#FEE2E2',
        keywords: ['dang xuat', 'thoat', 'logout', 'sign out'],
        onPress: () => mgr.setLogoutConfirmVisible(true),
      },
    ];
  }, [mgr, navigation]);

  return (
    <SafeAreaView
      style={[styles.safeArea, mgr.isDarkMode && { backgroundColor: mgr.colors.background }]}
      edges={['top']}
    >
      {/* ─── MODALS ────────────────────────────────────────── */}
      <MenuSearchModal
        visible={isSearchVisible}
        onClose={() => setIsSearchVisible(false)}
        isDarkMode={mgr.isDarkMode}
        colors={mgr.colors}
        items={searchItems}
      />

      <LogoutConfirmModal
        visible={mgr.isLogoutConfirmVisible}
        isDarkMode={mgr.isDarkMode}
        onClose={() => mgr.setLogoutConfirmVisible(false)}
        onConfirm={mgr.performLogout}
      />

      <ProfileInfoModal
        visible={mgr.isUserMenuVisible}
        isDarkMode={mgr.isDarkMode}
        displayName={mgr.resolvedDisplayName}
        phone={mgr.profilePhone}
        avatarUri={mgr.avatarUri}
        onClose={() => mgr.setUserMenuVisible(false)}
        onPickFromCamera={mgr.pickAvatarFromCamera}
        onPickFromLibrary={mgr.pickAvatarFromLibrary}
        onChangePasswordPress={() => mgr.setChangePasswordVisible(true)}
        onLogoutPress={mgr.performLogout}
        onSaveName={mgr.handleSaveName}
        onSavePhone={mgr.handleSavePhone}
      />

      <CustomerSupportModal
        visible={mgr.isCustomerSupportVisible}
        isDarkMode={mgr.isDarkMode}
        hotlineNumber={SUPPORT_HOTLINE_NUMBER}
        onClose={() => mgr.setCustomerSupportVisible(false)}
        onCall={mgr.callCustomerSupportService}
      />

      <AvatarPickerModal
        visible={mgr.isAvatarPickerVisible}
        isDarkMode={mgr.isDarkMode}
        onClose={() => mgr.setAvatarPickerVisible(false)}
        onPickFromCamera={mgr.pickAvatarFromCamera}
        onPickFromLibrary={mgr.pickAvatarFromLibrary}
      />

      <ChangePasswordModal
        visible={mgr.isChangePasswordVisible}
        isDarkMode={mgr.isDarkMode}
        onClose={() => mgr.setChangePasswordVisible(false)}
        onSubmit={mgr.handleChangePassword}
      />

      <FontSizeSettingsModal
        visible={mgr.isFontSizeVisible}
        isDarkMode={mgr.isDarkMode}
        fontSizeMode={mgr.fontSizeMode}
        customFontScale={mgr.customFontScale}
        onApplyMode={mgr.applyFontScaleMode}
        onUpdateScale={mgr.handleUpdateFontScale}
        onClose={() => mgr.setFontSizeVisible(false)}
      />

      <NotificationSettingsModal
        visible={mgr.isNotificationSettingsVisible}
        isDarkMode={mgr.isDarkMode}
        notificationsEnabled={mgr.notificationsEnabled}
        alertSoundEnabled={mgr.alertSoundEnabled}
        criticalAlertEnabled={mgr.criticalAlertEnabled}
        onToggleNotifications={(val) =>
          mgr.handleToggleNotification('notifications_enabled', val)
        }
        onToggleAlertSound={(val) =>
          mgr.handleToggleNotification('alert_sound_enabled', val)
        }
        onToggleCriticalAlert={(val) =>
          mgr.handleToggleNotification('critical_alert_enabled', val)
        }
        onClose={() => mgr.setNotificationSettingsVisible(false)}
      />

      <AppearanceSettingsModal
        visible={mgr.isAppearanceVisible}
        isDarkMode={mgr.isDarkMode}
        appearanceMode={mgr.isDarkMode ? 'dark' : 'light'}
        onSelectMode={(mode) => mgr.setDarkMode(mode === 'dark')}
        onClose={() => mgr.setAppearanceVisible(false)}
      />

      <SecurityCenterModal
        visible={mgr.isSecurityCenterVisible}
        isDarkMode={mgr.isDarkMode}
        onClose={() => mgr.setSecurityCenterVisible(false)}
        onSubmitChangePassword={mgr.handleChangePassword}
      />

      <HouseJoinCodeModal
        visible={isJoinCodeModalVisible}
        onClose={() => setIsJoinCodeModalVisible(false)}
        onJoin={handleJoinHouse}
        onJoinSuccess={() => {
          Alert.alert('Đã gửi yêu cầu', '📩 Đã gửi yêu cầu tham gia tới Chủ hộ. Vui lòng chờ Chủ hộ xác nhận nhé!');
        }}
        isDarkMode={mgr.isDarkMode}
        colors={{
          bgCard: mgr.isDarkMode ? '#1E293B' : '#FFFFFF',
          borderCol: mgr.isDarkMode ? '#334155' : '#E2E8F0',
          textTitle: mgr.isDarkMode ? '#F8FAFC' : '#0F172A',
          textSub: mgr.isDarkMode ? '#94A3B8' : '#64748B',
        }}
      />

      {/* ─── MAIN CONTENT ──────────────────────────────────── */}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.scrollContent,
          mgr.isDarkMode && { backgroundColor: mgr.colors.background },
        ]}
      >
        <ProfileHeader
          isDarkMode={mgr.isDarkMode}
          colors={mgr.colors}
          onPressSearch={() => setIsSearchVisible(true)}
          onPressSettings={() => navigation.navigate('Settings', { from: 'Profile' })}
        />

        <ProfileUserCard
          displayName={mgr.resolvedDisplayName}
          avatarUri={mgr.avatarUri}
          isDarkMode={mgr.isDarkMode}
          colors={mgr.colors}
          onPressProfile={() => mgr.setUserMenuVisible(true)}
          onPressAddMember={() => navigation.navigate('HouseInvite', { from: 'Profile' })}
          onPressJoinHouse={() => setIsJoinCodeModalVisible(true)}
        />

        <ProfileQuickGrid
          isDarkMode={mgr.isDarkMode}
          colors={mgr.colors}
          houseName={mgr.house?.name || useAuthStore.getState().assigned_house || 'Nhà của tôi'}
          membersCount={mgr.house?.membersCount || 1}
          hasHouse={Boolean(
            (mgr.house?.id && mgr.house?.hasHouse !== false && mgr.house?.name) ||
            (useAuthStore.getState().household_id && useAuthStore.getState().has_house) ||
            (useAuthStore.getState().permissions?.role_in_house &&
              useAuthStore.getState().permissions?.role_in_house !== 'NEW_USER' &&
              useAuthStore.getState().permissions?.role_in_house !== 'NONE')
          )}
          showMore={mgr.showMoreGrid}
          onToggleShowMore={() => mgr.setShowMoreGrid(!mgr.showMoreGrid)}
          onNavigate={(screen) => navigation.navigate(screen, { from: 'Profile' })}
          onOpenProfile={() => mgr.setUserMenuVisible(true)}
          onOpenJoinHouse={() => setIsJoinCodeModalVisible(true)}
        />

        <ProfileHelpAccordion
          isExpanded={mgr.isHelpExpanded}
          onToggle={() => mgr.setIsHelpExpanded(!mgr.isHelpExpanded)}
          isDarkMode={mgr.isDarkMode}
          colors={mgr.colors}
          onCallEmergency={mgr.callEmergencyService}
          onOpenSupport={() => mgr.setCustomerSupportVisible(true)}
          onNavigateAppInfo={() => navigation.navigate('AppInfo', { from: 'Profile' })}
        />

        <ProfileSettingsAccordion
          isExpanded={mgr.isSettingsExpanded}
          onToggle={() => mgr.setIsSettingsExpanded(!mgr.isSettingsExpanded)}
          isDarkMode={mgr.isDarkMode}
          colors={mgr.colors}
          onOpenNotifications={() => mgr.setNotificationSettingsVisible(true)}
          onOpenFontSize={() => mgr.setFontSizeVisible(true)}
          onOpenAppearance={() => mgr.setAppearanceVisible(true)}
          onOpenSecurityCenter={() => mgr.setSecurityCenterVisible(true)}
          onOpenChangePassword={() => mgr.setChangePasswordVisible(true)}
        />

        <TouchableOpacity
          style={[
            styles.fbLogoutBtn,
            mgr.isDarkMode && {
              backgroundColor: 'rgba(239, 68, 68, 0.15)',
              borderColor: '#EF4444',
            },
          ]}
          activeOpacity={0.8}
          onPress={() => mgr.setLogoutConfirmVisible(true)}
        >
          <Ionicons name="log-out-outline" size={20} color="#EF4444" />
          <Text style={styles.fbLogoutBtnText}>Đăng xuất</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 40,
  },
  fbLogoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#FEE2E2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 16,
    paddingVertical: 14,
    marginTop: 14,
    marginBottom: 20,
  },
  fbLogoutBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#EF4444',
  },
});
