/**
 * TỔNG QUAN FILE: HouseDetailScreen.tsx
 * - Vai trò: Màn hình Quản lý Không gian Nhà & Phân quyền Thành viên Gia đình.
 * - Ai gọi / Nơi sử dụng: Được đăng ký trong Navigator ứng dụng, người dùng mở từ trang chủ, màn hình cài đặt nhà hoặc từ `HouseInviteScreen`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Đọc thông tin nhà từ `useVitalStore`, thông tin tài khoản/quyền hiện tại từ `useAuthStore` và giao diện sáng/tối từ `useTheme`.
 *   + Mỗi lần màn hình được focus (`useFocusEffect`) hoặc nhận sự kiện `ALERT_NEW` liên quan thành viên qua `alertsWS`, tự động gọi `householdApi.getMembers` để đồng bộ danh sách thành viên.
 *   + Phân nhánh giao diện theo trạng thái `hasLinkedHouse`:
 *     - Nếu đã thuộc một căn nhà: hiển thị banner quyền hạn, danh sách thành viên (`HouseMemberRow`), lối vào mời thành viên mới (nếu là Chủ hộ) và liên kết sang trang quản lý phòng/thiết bị.
 *     - Nếu chưa liên kết căn nhà nào: hiển thị trạng thái trống kèm nút làm mới kiểm tra lại và nút nhập mã mời tham gia nhà (`HouseJoinCodeModal`).
 *   + Điều phối 6 Modal con (phân quyền/xóa thành viên, luồng mời 2 bước, mời qua SĐT, chia sẻ mã mời, sửa tên/địa chỉ nhà, nhập mã tham gia) cùng hệ thống Toast nổi.
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Platform,
  Share,
  RefreshControl,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { LocalizedAlert as Alert, LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../theme/colors';
import { useAuthStore, useVitalStore } from '../../../store/useVitalStore';
import { useTheme } from '../../../store/useThemeStore';
import * as Clipboard from 'expo-clipboard';
import { householdApi } from '../../../services/api';
import { alertsWS } from '../../../services/websocket';
import { handleHeaderBack } from '../../../navigation/navigationHelpers';
import { validatePhoneNumber, normalizePhone } from '../../auth/utils/phoneValidation';
import {
  HouseMemberRow,
  HousePermissionModal,
  HouseInviteFlowModal,
  HouseAccountInviteModal,
  HouseShareModal,
  HouseEditAddressModal,
  HouseJoinCodeModal,
  getOrFetchHouseInviteCode,
} from '../components/house';

/**
 * Màn hình xem và chỉnh sửa thông tin nhà, quản lý danh sách thành viên và các quyền hạn chi tiết.
 * @param props.navigation - Đối tượng điều hướng React Navigation.
 * @param props.route - Thông tin route và tham số truyền vào màn hình (ví dụ `route.params.from`).
 */
export default function HouseDetailScreen({ navigation, route }: any) {
  // Lấy thông tin căn nhà hiện tại và các hàm cập nhật/tải lại nhà từ Zustand store
  const { house, updateHouseAddress, updateHouseInfo, fetchHouseFromBackend } = useVitalStore();
  // Lấy thông tin tài khoản, ID hộ gia đình và quyền hiện hành của người dùng đang đăng nhập
  const { full_name, userName, phone_number, userPhone, household_id, role, userRole, permissions, userId, user_id } = useAuthStore();
  const { isDarkMode } = useTheme();
  // Chuẩn hóa user ID vì dữ liệu auth có thể trả về dạng camelCase hoặc snake_case
  const currentUserId = userId || user_id;

  // State chỉnh sửa tên nhà & địa chỉ
  const [isEditAddressModalVisible, setIsEditAddressModalVisible] = useState(false);
  const [editHouseNameInput, setEditHouseNameInput] = useState('');
  const [editAddressInput, setEditAddressInput] = useState('');
  const [isSavingAddress, setIsSavingAddress] = useState(false);

  // State danh sách thành viên & loading
  const [members, setMembers] = useState<any[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);

  // State Modal Mời gia đình 2 bước
  const [inviteModalVisible, setInviteModalVisible] = useState(false);
  const [inviteStep, setInviteStep] = useState<1 | 2>(1);
  const [selectedInviteRole, setSelectedInviteRole] = useState<'MEMBER' | 'ADMIN'>('MEMBER');
  const [inviteRoleType, setInviteRoleType] = useState<'MEMBER' | 'DOCTOR'>('MEMBER');
  const [isAccountInviteModalVisible, setIsAccountInviteModalVisible] = useState(false);
  const [isShareModalVisible, setIsShareModalVisible] = useState(false);
  const [isJoinCodeModalVisible, setIsJoinCodeModalVisible] = useState(false);
  const [copySuccessToast, setCopySuccessToast] = useState<string | null>(null);

  // State form mời thành viên mới
  const [newMemberPhone, setNewMemberPhone] = useState('');
  const [newMemberName, setNewMemberName] = useState('');
  const [newCanViewHealth, setNewCanViewHealth] = useState(true);
  const [newCanViewCamera, setNewCanViewCamera] = useState(true);
  const [newCanHandleEmergency] = useState(true);
  const [newCanManageDevices, setNewCanManageDevices] = useState(false);
  const [newCanManageRecords, setNewCanManageRecords] = useState(false);

  // State Modal Cấp quyền cho thành viên (RBAC Permission Sheet)
  const [permissionModalVisible, setPermissionModalVisible] = useState(false);
  const [selectedMember, setSelectedMember] = useState<any>(null);
  const [editRoleInHouse, setEditRoleInHouse] = useState('MEMBER');
  const [editCanViewHealth, setEditCanViewHealth] = useState(true);
  const [editCanViewCamera, setEditCanViewCamera] = useState(true);
  const [editCanHandleEmergency, setEditCanHandleEmergency] = useState(true);
  const [editCanManageDevices, setEditCanManageDevices] = useState(false);
  const [editCanManageRecords, setEditCanManageRecords] = useState(false);
  const [isSavingPermissions, setIsSavingPermissions] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isDeletingMember, setIsDeletingMember] = useState(false);
  const [isAddingMember, setIsAddingMember] = useState(false);

  // State lưu thông báo toast toàn màn hình (thành công hoặc lỗi)
  const [toastInfo, setToastInfo] = useState<{ message: string; type?: 'success' | 'error' } | null>(null);

  // Xác định người dùng đã thuộc về một căn nhà hợp lệ hay chưa dựa trên ID hộ, dữ liệu nhà hoặc quyền OWNER
  const hasLinkedHouse = Boolean(
    household_id ||
    (house?.id && house?.hasHouse !== false && house?.name && house.name.trim() !== '') ||
    permissions?.role_in_house === 'OWNER' ||
    permissions?.is_owner === true
  );

  // Xác định người dùng hiện tại có phải Chủ hộ hay không (dựa vào role hệ thống, cờ permissions hoặc đối chiếu trong danh sách thành viên)
  const isCurrentUserOwner =
    hasLinkedHouse &&
    (userRole === 'admin' ||
      role === 'admin' ||
      permissions?.is_owner === true ||
      permissions?.role_in_house === 'OWNER' ||
      Boolean(
        members.find(
          (m) =>
            (m.is_owner || m.role_in_house === 'OWNER') &&
            ((currentUserId && m.user_id === currentUserId) ||
             (m.phone_number && (m.phone_number === phone_number || m.phone_number === userPhone || m.phone_number?.endsWith((phone_number || '').slice(-9)))))
        )
      ));

  // Hiển thị thông báo toast thành công hoặc lỗi trong 3.2 giây rồi tự động ẩn khỏi giao diện.
  const triggerToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToastInfo({ message: msg, type });
    setCopySuccessToast(msg);
    setTimeout(() => {
      setToastInfo(null);
      setCopySuccessToast(null);
    }, 3200);
  };



  // Chuẩn hóa tên và địa chỉ nhà, lưu vào context rồi đóng modal chỉnh sửa và hiển thị toast kết quả.
  const executeSaveAddress = async () => {
    // Bắt lỗi khi cập nhật tên hoặc địa chỉ nhà để báo toast thất bại và tắt spinner đang lưu.
    try {
      setIsSavingAddress(true);
      const cleanName = editHouseNameInput.trim() || 'Nhà của tôi';
      const cleanAddress = editAddressInput.trim();
      if (updateHouseInfo) {
        updateHouseInfo({ name: cleanName, address: cleanAddress });
      } else {
        updateHouseAddress(cleanAddress);
      }
      setIsEditAddressModalVisible(false);
      triggerToast('Đã cập nhật tên và địa chỉ căn nhà thành công!');
    } catch {
      triggerToast('Không thể lưu thông tin nhà. Vui lòng thử lại.', 'error');
    } finally {
      setIsSavingAddress(false);
    }
  };

  // Hiển thị hộp thoại xác nhận trước khi thực thi lưu thay đổi tên và địa chỉ căn nhà.
  const handleSaveAddress = () => {
    Alert.alert(
      'Xác nhận lưu thông tin',
      'Bạn có chắc chắn muốn cập nhật tên và địa chỉ căn nhà không?',
      [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Lưu lại', onPress: executeSaveAddress },
      ]
    );
  };

  // Kiểm tra dữ liệu tên hoặc địa chỉ có thay đổi chưa lưu trước khi đóng modal chỉnh sửa nhà.
  const handleCloseAddressModal = () => {
    const isDirty =
      editAddressInput.trim() !== (house?.address || '').trim() ||
      editHouseNameInput.trim() !== (house?.name || 'Nhà của tôi').trim();
    // Chặn đóng modal đột ngột khi đã sửa tên hoặc địa chỉ để hỏi người dùng có lưu hay bỏ thay đổi.
    if (isDirty) {
      Alert.alert(
        'Thay đổi chưa lưu',
        'Thông tin căn nhà đã được chỉnh sửa. Bạn có muốn lưu thay đổi trước khi thoát không?',
        [
          { text: 'Tiếp tục sửa', style: 'cancel' },
          {
            text: 'Không lưu',
            style: 'destructive',
            onPress: () => setIsEditAddressModalVisible(false),
          },
          { text: 'Lưu lại', onPress: executeSaveAddress },
        ]
      );
    } else {
      setIsEditAddressModalVisible(false);
    }
  };



  // Tạo bản ghi thành viên mặc định để hiển thị khi danh sách từ API trống
  const getFallbackMember = useCallback(() => [
    {
      id: 'member-default-id',
      user_id: 'member-user-id',
      full_name: full_name || userName || 'Thành viên',
      phone_number: phone_number || userPhone || '--',
      role: 'Thành viên gia đình',
      role_in_house: 'MEMBER',
      permissions: 'VIEWER',
      can_view_health: true,
      can_view_camera: true,
      can_handle_emergency: true,
      can_manage_devices: false,
      can_manage_records: false,
      is_owner: false,
    },
  ], [full_name, userName, phone_number, userPhone]);

  // Cờ đang kéo để làm mới danh sách thành viên và dữ liệu nhà (pull-to-refresh)
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Tải danh sách thành viên và quyền hạn của hộ gia đình hiện tại
  const loadMembers = useCallback(async () => {
    // Bắt lỗi API tải danh sách thành viên nhà để fallback về mảng rỗng và luôn tắt trạng thái loading.
    try {
      setIsLoadingMembers(true);
      const targetHId = household_id || (house?.id ? String(house.id) : 'current');
      const res = await householdApi.getMembers(targetHId);
      if (Array.isArray(res.data) && res.data.length > 0) {
        setMembers(res.data);
      } else {
        setMembers([]);
      }
    } catch {
      setMembers([]);
    } finally {
      setIsLoadingMembers(false);
    }
  }, [household_id, house?.id]);

  // Làm mới song song danh sách thành viên và thông tin ngôi nhà khi người dùng kéo để tải lại.
  const handleRefresh = async () => {
    setIsRefreshing(true);
    // Đảm bảo tắt trạng thái pull-to-refresh trong khối finally dù một trong các API tải lại dữ liệu thất bại.
    try {
      await Promise.allSettled([
        loadMembers(),
        fetchHouseFromBackend?.(),
      ]);
    } finally {
      setIsRefreshing(false);
    }
  };

  // Tự động tải lại danh sách thành viên mỗi khi màn hình được focus (quay lại từ màn hình khác)
  useFocusEffect(
    useCallback(() => {
      loadMembers();
    }, [loadMembers])
  );

  // Kết nối WebSocket cảnh báo để tự động tải lại danh sách thành viên khi có sự kiện mời hoặc gia nhập nhà.
  useEffect(() => {
    alertsWS.connect();
    // Lọc sự kiện WebSocket ALERT_NEW liên quan đến thêm thành viên hoặc phản hồi lời mời để reload danh sách.
    const handleWs = (event: any) => {
      if (
        event?.type === 'ALERT_NEW' &&
        (event?.alert_type === 'HOUSE_MEMBER_ADDED' ||
         event?.alert_type === 'HOUSE_INVITE_PENDING' ||
         event?.alert_type === 'HOUSE_INVITE_REJECTED' ||
         event?.alert_type === 'HOUSE_INVITE_ACCEPTED' ||
         event?.data?.alert_type === 'HOUSE_MEMBER_ADDED' ||
         event?.data?.alert_type === 'HOUSE_INVITE_ACCEPTED')
      ) {
        loadMembers();
      }
    };
    const unsub = alertsWS.subscribe(handleWs);
    return () => {
      unsub();
    };
  }, [loadMembers]);

  /**
   * Mở modal xử lý thành viên khi người dùng chạm vào một dòng thành viên.
   * Chỉ Chủ hộ mới có quyền thao tác, đồng thời chặn thao tác xóa chính Chủ hộ.
   */
  const handleOpenPermissions = (member: any) => {
    if (!isCurrentUserOwner) return;
    if (member?.is_owner || member?.role_in_house === 'OWNER') return;
    handleRemoveMember(member);
  };

  /**
   * Gửi API cập nhật vai trò và 5 cờ quyền chi tiết của thành viên đang chọn,
   * sau đó cập nhật ngay vào state `members` trên giao diện để không cần chờ reload.
   */
  const executeSavePermissions = async () => {
    if (!selectedMember) return;
    // Bắt lỗi API cập nhật phân quyền thành viên để hiển thị detail lỗi từ server và tắt spinner đang lưu.
    try {
      setIsSavingPermissions(true);
      const targetHId = household_id || 'current';
      await householdApi.updateMemberPermissions(targetHId, selectedMember.id, {
        role_in_house: editRoleInHouse,
        can_view_health: editCanViewHealth,
        can_view_camera: editCanViewCamera,
        can_handle_emergency: editCanHandleEmergency,
        can_manage_devices: editCanManageDevices,
        can_manage_records: editCanManageRecords,
      });

      setMembers((prev) =>
        prev.map((m) =>
          m.id === selectedMember.id
            ? {
                ...m,
                role_in_house: editRoleInHouse,
                can_view_health: editCanViewHealth,
                can_view_camera: editCanViewCamera,
                can_handle_emergency: editCanHandleEmergency,
                can_manage_devices: editCanManageDevices,
                can_manage_records: editCanManageRecords,
              }
            : m
        )
      );
      setPermissionModalVisible(false);
      triggerToast(`Đã cập nhật phân quyền cho thành viên ${selectedMember.full_name} thành công.`);
    } catch (error: any) {
      triggerToast(error.response?.data?.detail || 'Không thể lưu phân quyền. Vui lòng thử lại.', 'error');
    } finally {
      setIsSavingPermissions(false);
    }
  };

  // Mở hộp thoại xác nhận với tên thành viên trước khi gửi yêu cầu cập nhật phân quyền lên server.
  const handleSavePermissions = () => {
    if (!selectedMember) return;
    Alert.alert(
      'Xác nhận cập nhật',
      `Bạn có chắc chắn muốn lưu các thay đổi phân quyền cho thành viên "${selectedMember.full_name}" không?`,
      [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Xác nhận lưu', onPress: executeSavePermissions },
      ]
    );
  };

  // So sánh trạng thái vai trò và 5 công tắc quyền đang sửa với dữ liệu gốc để phát hiện thay đổi.
  const isPermissionsDirty = () => {
    if (!selectedMember) return false;
    return (
      editRoleInHouse !== (selectedMember.role_in_house || 'MEMBER') ||
      editCanViewHealth !== (selectedMember.can_view_health !== false) ||
      editCanViewCamera !== (selectedMember.can_view_camera !== false) ||
      editCanHandleEmergency !== (selectedMember.can_handle_emergency !== false) ||
      editCanManageDevices !== Boolean(selectedMember.can_manage_devices) ||
      editCanManageRecords !== Boolean(selectedMember.can_manage_records)
    );
  };

  // Kiểm tra thay đổi phân quyền chưa lưu để cảnh báo người dùng trước khi đóng modal thành viên.
  const handleClosePermissionModal = () => {
    // Ngăn mất dữ liệu phân quyền đang sửa bằng cách hiện hộp thoại hỏi lưu khi phát hiện có thay đổi.
    if (isPermissionsDirty()) {
      Alert.alert(
        'Thay đổi chưa lưu',
        'Thông tin phân quyền đã được chỉnh sửa. Bạn có muốn lưu thay đổi trước khi đóng không?',
        [
          { text: 'Tiếp tục chỉnh sửa', style: 'cancel' },
          {
            text: 'Không lưu',
            style: 'destructive',
            onPress: () => {
              setIsConfirmingDelete(false);
              setPermissionModalVisible(false);
            },
          },
          {
            text: 'Lưu thay đổi',
            onPress: executeSavePermissions,
          },
        ]
      );
    } else {
      setIsConfirmingDelete(false);
      setPermissionModalVisible(false);
    }
  };

  // Gán thành viên được chọn, bật chế độ xác nhận xóa và mở modal chi tiết thành viên.
  const handleRemoveMember = (member: any) => {
    setSelectedMember(member);
    setIsConfirmingDelete(true);
    setPermissionModalVisible(true);
  };

  /**
   * Kiểm tra ID thành viên hợp lệ, gọi API xóa thành viên khỏi căn nhà,
   * loại bỏ khỏi danh sách cục bộ ngay lập tức và đồng bộ lại từ server.
   */
  const executeDeleteMember = async (member: any) => {
    if (!member) return;
    const targetMemberId = member.id || member.user_id;
    if (!targetMemberId) return;

    // Bắt lỗi API xóa thành viên để hiển thị thông báo lỗi chi tiết từ server và tắt trạng thái đang xóa.
    try {
      setIsDeletingMember(true);
      const targetHId = household_id || 'current';
      await householdApi.removeMember(targetHId, targetMemberId);

      setMembers((prev) =>
        prev.filter((m) => m.id !== targetMemberId && m.user_id !== targetMemberId)
      );
      setPermissionModalVisible(false);
      setIsConfirmingDelete(false);

      const msg = `Đã xóa ${member.full_name || 'thành viên'} khỏi ngôi nhà thành công.`;
      triggerToast(msg);
      loadMembers();
    } catch (error: any) {
      const errorMsg =
        error.response?.data?.detail ||
        error.message ||
        'Không thể xóa thành viên. Vui lòng thử lại sau.';
      triggerToast(errorMsg, 'error');
    } finally {
      setIsDeletingMember(false);
    }
  };

  // Lấy mã mời 10 phút đang hoạt động kèm vai trò rồi mở bảng chia sẻ gốc của hệ điều hành.
  const handleNativeShare = async () => {
    // Bắt lỗi khi mở Share sheet của thiết bị để hiển thị hộp thoại thông báo không thể chia sẻ.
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

  // Tạo liên kết mời kèm mã 10 phút đang hoạt động, sao chép vào clipboard rồi hiện toast xác nhận.
  const handleCopyLink = async () => {
    const roleSlug = selectedInviteRole === 'ADMIN' ? 'admin' : 'member';
    const { code: inviteCode } = await getOrFetchHouseInviteCode(household_id);
    const link = `https://smartcare.vn/invite?houseId=${household_id || 'current'}&code=${inviteCode}&role=${roleSlug}`;

    // Bắt lỗi ghi clipboard trên web hoặc native khi sao chép link mời để không làm sập luồng thông báo.
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
      } else {
        await Clipboard.setStringAsync(link);
      }
    } catch {
      // fallback
    }

    triggerToast('Đã sao chép liên kết mời thành viên vào bộ nhớ tạm!');
  };

  // Gọi API tham gia nhà bằng mã mời rồi đồng bộ lại thông tin ngôi nhà và danh sách thành viên.
  const handleJoinHouse = async (inputCode: string) => {
    await householdApi.joinHouse(inputCode);
    await fetchHouseFromBackend?.();
    await loadMembers();
  };

  /**
   * Kiểm tra tính hợp lệ của số điện thoại (đúng định dạng, không tự mời chính mình),
   * sau đó gửi API mời thành viên gia đình hoặc bác sĩ vào nhà với bộ quyền mặc định.
   */
  const executeAddMember = async () => {
    const phoneToSubmit = newMemberPhone.trim();
    if (!phoneToSubmit) {
      triggerToast('Vui lòng nhập số điện thoại người thân hoặc bác sĩ.', 'error');
      return;
    }
    // Chặn gửi lời mời nếu số điện thoại sai định dạng hoặc trùng với số của chính người dùng hiện tại.
    if (!validatePhoneNumber(phoneToSubmit).isValid) {
      triggerToast('Số điện thoại không đúng.', 'error');
      return;
    }
    const ownPhone = phone_number || userPhone;
    if (ownPhone && normalizePhone(phoneToSubmit) === normalizePhone(ownPhone)) {
      triggerToast('Bạn không thể tự mời số điện thoại của chính mình.', 'error');
      return;
    }

    // Bắt lỗi API mời thành viên mới để báo thông điệp detail từ server qua toast và tắt trạng thái đang gửi.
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
      setInviteModalVisible(false);
      setNewMemberPhone('');
      setNewMemberName('');
      triggerToast(
        isDoc
          ? `Đã gửi lời mời tới Bác sĩ (${phoneToSubmit}). Đang chờ Bác sĩ đồng ý để vào nhà.`
          : `Đã gửi lời mời tham gia tới ${phoneToSubmit}. Đang chờ thành viên xác nhận.`
      );
      loadMembers();
    } catch (error: any) {
      const errDetail = error.response?.data?.detail || error.message || 'Không thể thêm thành viên. Vui lòng kiểm tra lại.';
      triggerToast(errDetail, 'error');
    } finally {
      setIsAddingMember(false);
    }
  };

  // Hàm bọc gọi executeAddMember để thực thi luồng kiểm tra và gửi lời mời thành viên mới.
  const handleAddMember = async () => {
    await executeAddMember();
  };

  // Reset state số điện thoại, họ tên nhập dở và đóng modal mời thành viên qua tài khoản.
  const handleCloseAccountInviteModal = () => {
    setNewMemberPhone('');
    setNewMemberName('');
    setIsAccountInviteModalVisible(false);
  };

  // Khai báo bảng màu giao diện tương ứng theo chế độ Dark Mode hoặc Light Mode
  const bgScreen = isDarkMode ? '#0B0F19' : Colors.background;
  const bgCard = isDarkMode ? '#1E293B' : '#FFFFFF';
  const borderCol = isDarkMode ? '#334155' : '#E2E8F0';
  const textTitle = isDarkMode ? '#F8FAFC' : Colors.textPrimary;
  const textSub = isDarkMode ? '#94A3B8' : '#64748B';
  const colors = { bgCard, borderCol, textTitle, textSub };

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: bgScreen }]} edges={['top']}>
      {/* 1. Thanh tiêu đề trên cùng: nút quay lại, tên nhà, địa chỉ (bấm sửa nếu là Chủ hộ) và nút nhập mã nếu chưa có nhà */}
      <View style={styles.topHeader}>
        {/* Nút quay lại màn hình trước (ưu tiên quay lại đúng HouseInvite nếu đi từ màn Mời thành viên) hoặc về Home */}
        <TouchableOpacity
          style={[styles.backBtn, { backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', borderColor: borderCol }]}
          onPress={() => {
            if (route?.params?.from === 'HouseInvite') {
              const routes = navigation?.getState?.()?.routes;
              const prevRoute = Array.isArray(routes) && routes.length >= 2 ? routes[routes.length - 2] : null;
              if (prevRoute?.name === 'HouseInvite' && navigation?.canGoBack?.()) {
                navigation.goBack();
              } else {
                navigation?.navigate?.('HouseInvite');
              }
              return;
            }
            handleHeaderBack(navigation, route, 'Home', true);
          }}
          activeOpacity={0.7}
        >
          <Ionicons name="chevron-back" size={24} color={textTitle} />
        </TouchableOpacity>
        {/* Khối tên nhà và dòng địa chỉ có thể chạm để mở modal chỉnh sửa */}
        <View style={{ flex: 1 }}>
          <Text style={[styles.headerTitleText, { color: textTitle }]}>{house?.name || 'Nhà của tôi'}</Text>
          {hasLinkedHouse && (
            <TouchableOpacity
              activeOpacity={0.7}
              disabled={!isCurrentUserOwner}
              onPress={() => {
                if (!isCurrentUserOwner) return;
                setEditHouseNameInput(house?.name || 'Nhà của tôi');
                setEditAddressInput(house?.address || '');
                setIsEditAddressModalVisible(true);
              }}
              style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2, gap: 4 }}
            >
              <Ionicons name="location-outline" size={13} color={house?.address ? textSub : Colors.primary} />
              <Text
                style={[
                  styles.headerSubText,
                  { color: house?.address ? textSub : Colors.primary, flexShrink: 1 },
                ]}
                numberOfLines={1}
              >
                {house?.address || 'Chưa có địa chỉ • Chạm để thêm'}
              </Text>
              {isCurrentUserOwner && (
                <Ionicons name="pencil" size={12} color="#94A3B8" style={{ marginLeft: 2 }} />
              )}
            </TouchableOpacity>
          )}
        </View>
        {/* Nút mở modal nhập mã tham gia nhà nhanh ở góc phải khi tài khoản chưa liên kết nhà */}
        {!hasLinkedHouse && (
          <TouchableOpacity
            style={[styles.backBtn, { backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', borderColor: borderCol, marginLeft: 8 }]}
            onPress={() => setIsJoinCodeModalVisible(true)}
            activeOpacity={0.7}
          >
            <Ionicons name="key-outline" size={19} color={textTitle} />
          </TouchableOpacity>
        )}
      </View>

      {/* Rẽ nhánh nội dung chính: đã có nhà thì hiện danh sách thành viên & cài đặt, chưa có nhà thì hiện màn hình chờ tham gia */}
      {hasLinkedHouse ? (
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            tintColor={Colors.primary}
            colors={[Colors.primary]}
          />
        }
      >
        {/* Banner thông tin giải thích quyền mặc định của thành viên trong nhà */}
        <View style={[styles.roleInfoBanner, { backgroundColor: isDarkMode ? '#172554' : '#EFF6FF', borderColor: '#3B82F6' }]}>
          <Ionicons name="shield-checkmark" size={22} color="#3B82F6" style={{ marginRight: 10, marginTop: 2 }} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.roleInfoTitle, { color: isDarkMode ? '#93C5FD' : '#1E40AF' }]}>
              Quyền hạn thành viên
            </Text>
            <Text style={[styles.roleInfoDesc, { color: isDarkMode ? '#BFDBFE' : '#3B82F6' }]}>
              Thành viên được thêm vào nhà có quyền xem camera, theo dõi sức khỏe và nhận cảnh báo khẩn cấp (chỉ xem, không có quyền xóa hoặc sửa cấu hình).
            </Text>
          </View>
        </View>

        {/* 2. Section: Danh sách Thành viên & Bác sĩ kèm huy hiệu đếm số lượng */}
        <View style={styles.sectionHeaderRow}>
          <Text style={[styles.sectionLabel, { color: textSub }]}>Thành viên gia đình & Bác sĩ</Text>
          <Text style={[styles.memberCountBadge, { backgroundColor: isDarkMode ? '#334155' : '#E2E8F0', color: textTitle }]}>
            {members.length} người
          </Text>
        </View>

        {/* Thẻ danh sách thành viên: hiển thị spinner lúc tải hoặc danh sách HouseMemberRow */}
        <View style={[styles.cardContainer, { backgroundColor: bgCard, borderColor: borderCol }]}>
          {isLoadingMembers ? (
            <View style={{ paddingVertical: 24, alignItems: 'center' }}>
              <ActivityIndicator color={Colors.primary} size="small" />
              <Text style={{ marginTop: 8, fontSize: 13, color: textSub }}>Đang tải danh sách thành viên...</Text>
            </View>
          ) : (
            members.map((member, index) => (
              <HouseMemberRow
                key={member.id || index}
                member={member}
                index={index}
                isLast={index === members.length - 1}
                onPress={handleOpenPermissions}
                onDelete={handleRemoveMember}
                isCurrentUserOwner={Boolean(isCurrentUserOwner)}
                isDarkMode={isDarkMode}
                colors={colors}
              />
            ))
          )}

          {/* Nút Thêm Thành Viên Mới (Chỉ hiển thị cho Chủ hộ, ẩn khi đi từ màn hình Mời thành viên) */}
          {isCurrentUserOwner && route?.params?.from !== 'HouseInvite' && (
            <TouchableOpacity
              style={styles.addMemberRow}
              onPress={() => navigation.navigate('HouseInvite')}
              activeOpacity={0.7}
            >
              <View style={[styles.orangePlusCircle, isDarkMode && { backgroundColor: '#4A2810', borderColor: '#7C2D12' }]}>
                <Ionicons name="person-add" size={16} color={Colors.primary} />
              </View>
              <Text style={styles.addMemberText}>Mời thành viên mới</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* 3. Section: Lối tắt điều hướng sang trang Quản lý Phòng & Thiết bị */}
        <Text style={[styles.sectionLabel, { color: textSub, marginTop: 24 }]}>Quản lý Không gian Nhà</Text>
        <View style={[styles.cardContainer, { backgroundColor: bgCard, borderColor: borderCol }]}>
          <TouchableOpacity
            style={styles.actionRow}
            onPress={() => navigation.navigate('Main', { screen: 'Devices' })}
            activeOpacity={0.7}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Ionicons name="grid" size={20} color={Colors.primary} style={{ marginRight: 12 }} />
              <Text style={[styles.rowTitleText, { color: textTitle }]}>Quản lý nhóm thiết bị & Phòng</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={isDarkMode ? '#64748B' : '#CBD5E1'} />
          </TouchableOpacity>
        </View>
      </ScrollView>
      ) : (
        // Trạng thái trống khi tài khoản chưa tham gia căn nhà nào: hướng dẫn và cung cấp nút làm mới / nhập mã mời
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 }}>
          <View
            style={{
              width: 88,
              height: 88,
              borderRadius: 44,
              backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 20,
            }}
          >
            <Ionicons name="home-outline" size={44} color="#94A3B8" />
          </View>
          <Text
            style={{
              fontSize: 20,
              fontWeight: '800',
              color: textTitle,
              textAlign: 'center',
              marginBottom: 10,
            }}
          >
            Chưa tham gia căn nhà nào
          </Text>
          <Text
            style={{
              fontSize: 14,
              color: textSub,
              textAlign: 'center',
              lineHeight: 22,
              marginBottom: 28,
            }}
          >
            Tài khoản của bạn là thành viên mới và chưa được liên kết với bất kỳ căn nhà nào. Hãy nhắc Chủ hộ thêm số điện thoại {userPhone || phone_number || 'của bạn'} vào gia đình để bắt đầu theo dõi.
          </Text>
          {/* Nút đồng bộ lại dữ liệu nhà và thành viên từ server */}
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: Colors.primary,
              paddingVertical: 12,
              paddingHorizontal: 24,
              borderRadius: 24,
              ...Shadows.card,
            }}
            onPress={async () => {
              await fetchHouseFromBackend?.();
              await loadMembers();
            }}
            activeOpacity={0.8}
          >
            <Ionicons name="refresh-outline" size={18} color="#FFF" style={{ marginRight: 6 }} />
            <Text style={{ color: '#FFF', fontSize: 14, fontWeight: '700' }}>Kiểm tra & Làm mới</Text>
          </TouchableOpacity>
          {/* Nút mở modal nhập mã mời hoặc dán link tham gia nhà */}
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: isDarkMode ? '#1E293B' : '#EEF2FF',
              borderColor: '#6366F1',
              borderWidth: 1.5,
              paddingVertical: 12,
              paddingHorizontal: 22,
              borderRadius: 24,
              marginTop: 12,
            }}
            onPress={() => setIsJoinCodeModalVisible(true)}
            activeOpacity={0.8}
          >
            <Ionicons name="link-outline" size={18} color="#6366F1" style={{ marginRight: 6 }} />
            <Text style={{ color: '#6366F1', fontSize: 14, fontWeight: '700' }}>
              Nhập mã mời / Liên kết tham gia nhà
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Modal 1: Xem thông tin Chủ hộ hoặc xác nhận xóa thành viên (cùng props phân quyền) */}
      <HousePermissionModal
        visible={permissionModalVisible}
        member={selectedMember}
        isConfirmingDelete={isConfirmingDelete}
        setIsConfirmingDelete={setIsConfirmingDelete}
        isDeletingMember={isDeletingMember}
        isSavingPermissions={isSavingPermissions}
        editRoleInHouse={editRoleInHouse}
        setEditRoleInHouse={setEditRoleInHouse}
        editCanViewHealth={editCanViewHealth}
        setEditCanViewHealth={setEditCanViewHealth}
        editCanViewCamera={editCanViewCamera}
        setEditCanViewCamera={setEditCanViewCamera}
        editCanHandleEmergency={editCanHandleEmergency}
        setEditCanHandleEmergency={setEditCanHandleEmergency}
        editCanManageDevices={editCanManageDevices}
        setEditCanManageDevices={setEditCanManageDevices}
        editCanManageRecords={editCanManageRecords}
        setEditCanManageRecords={setEditCanManageRecords}
        onExecuteDelete={executeDeleteMember}
        onRemoveMember={handleRemoveMember}
        onSavePermissions={handleSavePermissions}
        onClose={handleClosePermissionModal}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal 2: Quy trình mời thành viên gia đình 2 bước (chỉ dành cho Chủ hộ) */}
      <HouseInviteFlowModal
        visible={Boolean(inviteModalVisible && isCurrentUserOwner)}
        step={inviteStep}
        setStep={setInviteStep}
        selectedInviteRole={selectedInviteRole}
        setSelectedInviteRole={setSelectedInviteRole}
        houseName={house?.name || 'Nhà của tôi'}
        onOpenAccountInvite={() => setIsAccountInviteModalVisible(true)}
        onShareInvite={() => setIsShareModalVisible(true)}
        onCopyLink={handleCopyLink}
        onClose={() => setInviteModalVisible(false)}
        isDarkMode={isDarkMode}
        copySuccessToast={copySuccessToast}
      />

      {/* Modal 3: Nhập số điện thoại và họ tên để gửi lời mời trực tiếp qua tài khoản */}
      <HouseAccountInviteModal
        visible={Boolean(isAccountInviteModalVisible && isCurrentUserOwner)}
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
        onClose={handleCloseAccountInviteModal}
        isDarkMode={isDarkMode}
        colors={colors}
        toastInfo={toastInfo}
      />

      {/* Modal 4: Tạo mã mời 10 phút và chia sẻ nhanh qua Zalo, SMS hoặc hệ thống */}
      <HouseShareModal
        visible={Boolean(isShareModalVisible && isCurrentUserOwner)}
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

      {/* Modal 5: Chỉnh sửa tên gọi và địa chỉ thực tế của căn nhà */}
      <HouseEditAddressModal
        visible={isEditAddressModalVisible}
        houseName={editHouseNameInput}
        setHouseName={setEditHouseNameInput}
        address={editAddressInput}
        setAddress={setEditAddressInput}
        isSaving={isSavingAddress}
        onSave={handleSaveAddress}
        onClose={handleCloseAddressModal}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Thông báo Toast nổi ở phần trên màn hình (tự động ẩn sau 3.2 giây) */}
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

      {/* Modal 6: Nhập mã mời hoặc dán liên kết để thành viên mới xin tham gia nhà */}
      <HouseJoinCodeModal
        visible={isJoinCodeModalVisible}
        onClose={() => setIsJoinCodeModalVisible(false)}
        onJoin={handleJoinHouse}
        onJoinSuccess={() => {
          triggerToast('📩 Đã gửi yêu cầu tham gia tới Chủ hộ. Vui lòng chờ Chủ hộ xác nhận nhé!');
        }}
        isDarkMode={isDarkMode}
        colors={colors}
      />
    </SafeAreaView>
  );
}

// StyleSheet định nghĩa giao diện thanh tiêu đề, banner phân quyền, thẻ danh sách thành viên và toast thông báo.
const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  appToastContainer: {
    position: 'absolute',
    top: 70,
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
  topHeader: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    borderWidth: 1,
  },
  headerTitleText: {
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: -0.5,
  },
  headerSubText: {
    fontSize: 12,
    marginTop: 2,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
  roleInfoBanner: {
    flexDirection: 'row',
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 8,
    marginBottom: 12,
  },
  roleInfoTitle: {
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 2,
  },
  roleInfoDesc: {
    fontSize: 12,
    lineHeight: 16,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    marginBottom: 8,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  memberCountBadge: {
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
  },
  cardContainer: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
  },
  addMemberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    backgroundColor: 'transparent',
  },
  orangePlusCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FFEDD5',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  addMemberText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
  },
  rowTitleText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
