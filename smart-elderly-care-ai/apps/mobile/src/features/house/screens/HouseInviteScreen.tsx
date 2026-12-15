/**
 * TỔNG QUAN FILE: HouseInviteScreen.tsx
 * - Vai trò: Màn hình điều phối mời thành viên gia đình hoặc bác sĩ tham gia vào ngôi nhà.
 * - Ai gọi / Nơi sử dụng: Được điều hướng tới từ `HouseDetailScreen.tsx` (khi Chủ hộ bấm "Mời thành viên mới") hoặc từ luồng quản lý gia đình.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Đọc thông tin nhà từ `useVitalStore`, ID hộ và SĐT tài khoản hiện tại từ `useAuthStore`, chế độ màu từ `useTheme`.
 *   + Cung cấp 3 hình thức mời:
 *     1. Tài khoản: mở `HouseAccountInviteModal` để nhập SĐT/họ tên/vai trò (Thành viên hoặc Bác sĩ), kiểm tra hợp lệ và gọi `householdApi.addMember`.
 *     2. Chia sẻ: mở `HouseShareModal` để lấy mã mời 10 phút và gửi qua SMS/Zalo/Native Share (`Share.share`).
 *     3. Sao chép liên kết: tạo URL mời kèm mã 10 phút và chép vào clipboard (`navigator.clipboard` hoặc `expo-clipboard`).
 *   + Hiển thị thông báo kết quả nổi (floating toast) khi gửi lời mời thành công, thất bại hoặc đã sao chép liên kết.
 */
import React, { useState } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Platform,
  Share,
} from 'react-native';
import { LocalizedAlert as Alert, LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../theme/colors';
import { useAuthStore, useVitalStore } from '../../../store/useVitalStore';
import { useTheme } from '../../../store/useThemeStore';
import * as Clipboard from 'expo-clipboard';
import { householdApi } from '../../../services/api';
import {
  HouseAccountInviteModal,
  HouseShareModal,
  getOrFetchHouseInviteCode,
} from '../components/house';
import { handleHeaderBack } from '../../../navigation/navigationHelpers';
import { validatePhoneNumber, normalizePhone } from '../../auth/utils/phoneValidation';

/**
 * Màn hình điều phối mời thành viên gia đình hoặc bác sĩ tham gia vào nhà.
 * @param props.navigation - Đối tượng điều hướng React Navigation.
 * @param props.route - Tham số route truyền vào màn hình.
 */
export default function HouseInviteScreen({ navigation, route }: any) {
  // Lấy thông tin căn nhà và hàm làm mới nhà từ store
  const { house, fetchHouseFromBackend } = useVitalStore();
  // Lấy ID hộ gia đình và SĐT của người đang đăng nhập (tránh tự mời chính mình)
  const { household_id, phone_number, userPhone } = useAuthStore();
  const { isDarkMode } = useTheme();

  // State cấu hình vai trò mời và bật/tắt các modal con
  const [selectedInviteRole] = useState<'MEMBER' | 'ADMIN'>('MEMBER');
  const [inviteRoleType, setInviteRoleType] = useState<'MEMBER' | 'DOCTOR'>('MEMBER');
  const [isAccountInviteModalVisible, setIsAccountInviteModalVisible] = useState(false);
  const [isShareModalVisible, setIsShareModalVisible] = useState(false);
  const [copySuccessToast, setCopySuccessToast] = useState<string | null>(null);

  // State form mời qua SĐT và các quyền mặc định
  const [newMemberPhone, setNewMemberPhone] = useState('');
  const [newMemberName, setNewMemberName] = useState('');
  const [newCanViewHealth, setNewCanViewHealth] = useState(true);
  const [newCanViewCamera, setNewCanViewCamera] = useState(true);
  const [newCanManageDevices, setNewCanManageDevices] = useState(false);
  const [newCanManageRecords, setNewCanManageRecords] = useState(false);
  const [isAddingMember, setIsAddingMember] = useState(false);

  // State lưu thông báo toast toàn màn hình
  const [toastInfo, setToastInfo] = useState<{ message: string; type?: 'success' | 'error' } | null>(null);

  // Hiển thị thông báo toast thành công hoặc lỗi và tự động ẩn sau 3,2 giây.
  const triggerToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToastInfo({ message: msg, type });
    setCopySuccessToast(msg);
    setTimeout(() => {
      setToastInfo(null);
      setCopySuccessToast(null);
    }, 3200);
  };

  // Kiểm tra hợp lệ số điện thoại rồi gọi API gửi lời mời thành viên hoặc bác sĩ vào nhà.
  const handleAddMember = async () => {
    const phoneToSubmit = newMemberPhone.trim();
    if (!phoneToSubmit) {
      triggerToast('Vui lòng nhập số điện thoại người thân hoặc bác sĩ.', 'error');
      return;
    }
    // Chặn gửi lời mời nếu số điện thoại sai định dạng hoặc trùng với số của chính người dùng.
    if (!validatePhoneNumber(phoneToSubmit).isValid) {
      triggerToast('Số điện thoại không đúng.', 'error');
      return;
    }
    const ownPhone = phone_number || userPhone;
    if (ownPhone && normalizePhone(phoneToSubmit) === normalizePhone(ownPhone)) {
      triggerToast('Bạn không thể tự mời số điện thoại của chính mình.', 'error');
      return;
    }

    // Gọi API thêm thành viên hoặc bác sĩ vào nhà, bắt lỗi API để hiện toast và tắt loading.
    try {
      setIsAddingMember(true);
      const targetHId = household_id || 'current';
      const isDoc = inviteRoleType === 'DOCTOR';
      await householdApi.addMember(targetHId, {
        phone_number: phoneToSubmit,
        full_name: newMemberName.trim() || (isDoc ? 'Bác sĩ gia đình' : 'Thành viên'),
        role_in_house: isDoc ? 'DOCTOR' : 'MEMBER',
        role: isDoc ? 'doctor' : 'user',
        can_view_health: true,
        can_view_camera: true,
        can_handle_emergency: true,
        can_manage_devices: false,
        can_manage_records: isDoc,
      });

      setIsAccountInviteModalVisible(false);
      setNewMemberPhone('');
      setNewMemberName('');
      triggerToast(
        isDoc
          ? `Đã gửi lời mời tới Bác sĩ (${phoneToSubmit}). Đang chờ Bác sĩ đồng ý để vào nhà.`
          : `Đã gửi lời mời tham gia tới ${phoneToSubmit}. Đang chờ thành viên xác nhận.`
      );
      await fetchHouseFromBackend?.();
    } catch (error: any) {
      const errDetail =
        error.response?.data?.detail || error.message || 'Không thể thêm thành viên. Vui lòng kiểm tra lại.';
      triggerToast(errDetail, 'error');
    } finally {
      setIsAddingMember(false);
    }
  };

  // Lấy mã mời hiệu lực 10 phút đang hoạt động rồi mở hộp thoại chia sẻ gốc của thiết bị.
  const handleNativeShare = async () => {
    // Mở trình chia sẻ hệ thống kèm mã mời và báo Alert nếu thiết bị không hỗ trợ chia sẻ.
    try {
      const roleName = selectedInviteRole === 'ADMIN' ? 'Quản trị viên' : 'Thành viên';
      const { code, remainingMinutes } = await getOrFetchHouseInviteCode(household_id);
      await Share.share({
        title: 'Mời thành viên gia đình',
        message: `Chào bạn, bạn nhận được lời mời tham gia căn nhà "${
          house?.name || 'Nhà của tôi'
        }" với vai trò ${roleName} trên ứng dụng Smart Elderly Care AI để cùng chăm sóc và bảo vệ người thân. Mã mời: ${code} (hiệu lực còn ${remainingMinutes} phút). Vui lòng tải ứng dụng và đăng nhập bằng số điện thoại của bạn.`,
      });
    } catch {
      Alert.alert('Thông báo', 'Không thể mở trình chia sẻ.');
    }
  };

  // Lấy mã mời 10 phút đang hoạt động để tạo liên kết mời và sao chép vào clipboard.
  const handleCopyLink = async () => {
    const roleSlug = selectedInviteRole === 'ADMIN' ? 'admin' : 'member';
    const { code } = await getOrFetchHouseInviteCode(household_id);
    const link = `https://smartcare.vn/invite?houseId=${household_id || 'current'}&code=${code}&role=${roleSlug}`;

    // Thử ghi liên kết mời vào clipboard web hoặc Expo, bỏ qua lỗi quyền để vẫn hiện toast.
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
      } else {
        await Clipboard.setStringAsync(link);
      }
    } catch {
      // fallback
    }

    setCopySuccessToast('Đã sao chép liên kết mời!');
    setTimeout(() => setCopySuccessToast(null), 3000);
  };

  // Bảng màu theme sáng/tối truyền xuống giao diện màn hình và các modal con
  const bgScreen = isDarkMode ? '#0B0F19' : '#F8FAFC';
  const bgCard = isDarkMode ? '#1E293B' : '#FFFFFF';
  const borderCol = isDarkMode ? '#334155' : '#E2E8F0';
  const textTitle = isDarkMode ? '#F8FAFC' : '#111827';
  const textSub = isDarkMode ? '#94A3B8' : '#64748B';
  const colors = { bgCard, borderCol, textTitle, textSub };

  return (
    <SafeAreaView style={[styles.inviteSafeArea, { backgroundColor: bgScreen }]} edges={['top', 'bottom']}>
      {/* Thanh điều hướng trên cùng chứa nút quay lại */}
      <View style={styles.inviteTopBar}>
        <TouchableOpacity
          style={styles.inviteBackBtn}
          onPress={() => handleHeaderBack(navigation, route, 'Home', true)}
          activeOpacity={0.7}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Ionicons name="chevron-back" size={26} color={textTitle} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.inviteScrollContent} showsVerticalScrollIndicator={false}>
        {/* Tiêu đề chính của màn hình */}
        <Text style={[styles.inviteMainTitle, { color: textTitle }]}>
          Mời thành viên gia đình
        </Text>

        {/* Thẻ tên căn nhà: push màn hình chi tiết nhà lên trên stack để khi bấm < luôn quay lại được màn hình Mời thành viên */}
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() =>
            typeof navigation.push === 'function'
              ? navigation.push('HouseDetail', { from: 'HouseInvite' })
              : navigation.navigate('HouseDetail', { from: 'HouseInvite' })
          }
          style={[
            styles.inviteHouseCard,
            {
              backgroundColor: bgCard,
              borderColor: borderCol,
            },
          ]}
        >
          <View style={[styles.inviteHouseIconBox, { backgroundColor: isDarkMode ? '#1E3A8A' : '#EFF6FF' }]}>
            <Ionicons name="home" size={22} color="#3B82F6" />
          </View>
          <Text style={[styles.inviteHouseName, { color: textTitle, flex: 1 }]}>
            {house?.name || 'Nhà của tôi'}
          </Text>
          <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
        </TouchableOpacity>

        {/* Nhóm các phương thức mời thành viên (Tài khoản, Chia sẻ, Sao chép liên kết) */}
        <View style={{ marginTop: 22 }}>
          <Text style={[styles.inviteSectionSubtitle, { color: textSub }]}>
            Mời thành viên với
          </Text>

          <View
            style={[
              styles.inviteOptionsGroup,
              {
                backgroundColor: bgCard,
                borderColor: borderCol,
              },
            ]}
          >
            {/* Phương thức 1: Mời trực tiếp bằng số điện thoại tài khoản */}
            <TouchableOpacity
              style={styles.inviteMethodRow}
              activeOpacity={0.7}
              onPress={() => setIsAccountInviteModalVisible(true)}
            >
              <View style={[styles.inviteMethodIconCircle, { backgroundColor: '#FB923C' }]}>
                <Ionicons name="person" size={20} color="#FFFFFF" />
              </View>
              <Text style={[styles.inviteMethodLabel, { color: textTitle }]}>
                Tài khoản
              </Text>
              <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
            </TouchableOpacity>

            <View style={[styles.inviteMethodDivider, { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9' }]} />

            {/* Phương thức 2: Mở modal tạo mã mời 10 phút và chia sẻ qua Zalo/SMS */}
            <TouchableOpacity
              style={styles.inviteMethodRow}
              activeOpacity={0.7}
              onPress={() => setIsShareModalVisible(true)}
            >
              <View style={[styles.inviteMethodIconCircle, { backgroundColor: '#10B981' }]}>
                <Ionicons name="share-social" size={20} color="#FFFFFF" />
              </View>
              <Text style={[styles.inviteMethodLabel, { color: textTitle }]}>
                Chia sẻ
              </Text>
              <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
            </TouchableOpacity>

            <View style={[styles.inviteMethodDivider, { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9' }]} />

            {/* Phương thức 3: Tạo và sao chép nhanh liên kết mời vào clipboard */}
            <TouchableOpacity
              style={styles.inviteMethodRow}
              activeOpacity={0.7}
              onPress={handleCopyLink}
            >
              <View style={[styles.inviteMethodIconCircle, { backgroundColor: '#6366F1' }]}>
                <Ionicons name="link" size={20} color="#FFFFFF" />
              </View>
              <Text style={[styles.inviteMethodLabel, { color: textTitle }]}>
                Sao chép liên kết
              </Text>
              {/* Hiện huy hiệu "Đã chép" tạm thời ngay sau khi copy thành công */}
              {copySuccessToast ? (
                <View style={styles.copiedBadge}>
                  <Ionicons name="checkmark-circle" size={16} color="#10B981" />
                  <Text style={styles.copiedBadgeText}>Đã chép</Text>
                </View>
              ) : (
                <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
              )}
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>

      {/* Modal: Nhập SĐT mời qua tài khoản */}
      <HouseAccountInviteModal
        visible={isAccountInviteModalVisible}
        selectedInviteRole={selectedInviteRole}
        inviteRoleType={inviteRoleType}
        setInviteRoleType={setInviteRoleType}
        newMemberName={newMemberName}
        setNewMemberName={setNewMemberName}
        newMemberPhone={newMemberPhone}
        setNewMemberPhone={setNewMemberPhone}
        newCanViewCamera={newCanViewCamera}
        setNewCanViewCamera={setNewCanViewCamera}
        newCanViewHealth={newCanViewHealth}
        setNewCanViewHealth={setNewCanViewHealth}
        newCanManageDevices={newCanManageDevices}
        setNewCanManageDevices={setNewCanManageDevices}
        newCanManageRecords={newCanManageRecords}
        setNewCanManageRecords={setNewCanManageRecords}
        isAddingMember={isAddingMember}
        onAddMember={handleAddMember}
        onClose={() => setIsAccountInviteModalVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
        toastInfo={toastInfo}
      />

      {/* Modal: Popup chia sẻ trực tiếp trên app */}
      <HouseShareModal
        visible={isShareModalVisible}
        houseName={house?.name || 'Nhà của tôi'}
        householdId={household_id}
        selectedInviteRole={selectedInviteRole}
        copySuccessToast={copySuccessToast}
        triggerToast={triggerToast}
        onNativeShare={handleNativeShare}
        onClose={() => setIsShareModalVisible(false)}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* IN-APP MOBILE FLOATING TOAST NOTIFICATION */}
      {toastInfo && (
        <View style={styles.appToastContainer} pointerEvents="none">
          <View
            style={[
              styles.appToastCard,
              toastInfo.type === 'error' && styles.appToastCardError,
            ]}
          >
            <Ionicons
              name={toastInfo.type === 'error' ? 'alert-circle' : 'checkmark-circle'}
              size={20}
              color="#FFFFFF"
            />
            <Text style={styles.appToastText}>{toastInfo.message}</Text>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

// StyleSheet định nghĩa thẻ nhà, danh sách 3 phương thức mời và thanh toast thông báo nổi.
const styles = StyleSheet.create({
  inviteSafeArea: {
    flex: 1,
  },
  appToastContainer: {
    position: 'absolute',
    top: 50,
    left: 20,
    right: 20,
    alignItems: 'center',
    zIndex: 99999,
    elevation: 99999,
  },
  appToastCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0F172A',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 20,
    gap: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 10,
    maxWidth: '92%',
  },
  appToastCardError: {
    backgroundColor: '#DC2626',
  },
  appToastText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  inviteTopBar: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 4,
  },
  inviteBackBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
  },
  inviteScrollContent: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 40,
  },
  inviteMainTitle: {
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 16,
  },
  inviteHouseCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
  },
  inviteHouseIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
  },
  inviteHouseName: {
    fontSize: 16,
    fontWeight: '700',
  },
  inviteSectionSubtitle: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
    marginLeft: 4,
  },
  inviteOptionsGroup: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
  },
  inviteMethodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  inviteMethodIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
  },
  inviteMethodLabel: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
  },
  inviteMethodDivider: {
    height: 1,
    marginLeft: 66,
  },
  copiedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    gap: 4,
  },
  copiedBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
});

