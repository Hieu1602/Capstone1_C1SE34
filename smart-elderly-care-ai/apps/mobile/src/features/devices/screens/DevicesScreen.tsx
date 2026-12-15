/**
 * TỔNG QUAN FILE: DevicesScreen.tsx (features/devices/screens)
 * - Vai trò: Màn hình Quản lý Thiết bị IoT (Tab Thiết bị) hiển thị danh sách Camera AI, Vòng đeo tay BLE, Edge Hub, phân vùng nhóm phòng và quét mã QR.
 * - Nơi sử dụng: Tab Thiết bị trong thanh điều hướng chính của ứng dụng Mobile gia đình.
 * - Luồng dữ liệu: Đọc danh sách thiết bị & nhóm từ `useVitalStore` và quyền từ `useAuthStore` -> đồng bộ lại với backend mỗi khi focus -> mở modal thêm/sửa/xóa hoặc điều hướng tới chi tiết từng thiết bị.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { View, StyleSheet, TouchableOpacity, ScrollView, Text, RefreshControl, Platform } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Shadows } from '../../../theme/colors';
import { useVitalStore, IoTDeviceItem } from '../../../store/useVitalStore';
import { useTheme } from '../../../store/useThemeStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { LocalizedAlert, LocalizedText } from '../../../i18n/LocalizedComponents';
import { DeviceQrScannerModal } from '../components/devices/DeviceQrScannerModal';
import { ScannedDevice } from '../utils/deviceQr';
import { claimKitByCode, removeDeviceWithAlert } from '../utils/deviceKit';
import { GroupActionModal } from '../components/devices/GroupActionModal';
import { DeleteGroupConfirmModal } from '../components/devices/DeleteGroupConfirmModal';
import { DeleteDeviceConfirmModal } from '../components/devices/DeleteDeviceConfirmModal';
import { EditGroupModal } from '../components/devices/EditGroupModal';
import { DeviceAddMenuModal } from '../components/devices/DeviceAddMenuModal';
import { DeviceCardItem } from '../components/devices/DeviceCardItem';
import { DeviceGroupCard } from '../components/devices/DeviceGroupCard';

/**
 * Màn hình quản lý toàn bộ thiết bị IoT, nhóm phòng trong nhà và quy trình quét mã QR thêm thiết bị mới.
 * @param props Props gồm `navigation` và `route` (có thể nhận `openQr` hoặc tham số điều hướng).
 */
export default function DevicesScreen({ navigation, route }: any) {
  const { isDarkMode, colors } = useTheme();
  const {
    userRole,
    role,
    userPhone,
    phone_number,
    permissions,
    has_house,
    assigned_house,
    household_id,
    fetchMyPermissions,
  } = useAuthStore();
  const {
    house,
    iotDevices,
    addIoTDevice,
    deviceGroups,
    updateDeviceGroup,
    removeDeviceGroup,
    syncAllWithBackend,
  } = useVitalStore();
  const groups = deviceGroups || [];

  const hasLinkedHouse = Boolean(
    household_id ||
    has_house === true ||
    assigned_house ||
    (house?.id && house?.hasHouse !== false && house?.name && house.name.trim() !== '') ||
    permissions?.role_in_house === 'OWNER' ||
    permissions?.role_in_house === 'MEMBER' ||
    permissions?.is_owner === true ||
    (permissions?.role_in_house && permissions?.role_in_house !== 'NONE' && permissions?.role_in_house !== 'NEW_USER')
  );
  const isOwnerOrAdmin = Boolean(
    userRole === 'admin' ||
    role === 'admin' ||
    userRole === 'owner' ||
    role === 'owner' ||
    permissions?.is_owner === true ||
    permissions?.role_in_house === 'OWNER'
  );

  // Phân quyền theo 3 loại tài khoản:
  // 1. Tài khoản mới chưa vào nhà: ĐƯỢC PHÉP dùng chức năng thêm thiết bị
  // 2. Tài khoản thành viên khi được thêm vào nhà khác: KHÔNG ĐƯỢC PHÉP thêm thiết bị (trừ khi được cấp quyền can_manage_devices)
  // 3. Chủ hộ: ĐƯỢC PHÉP thêm thiết bị
  const isMemberInLinkedHouse = hasLinkedHouse && !isOwnerOrAdmin;
  const canManageDevices = !isMemberInLinkedHouse || Boolean(permissions?.can_manage_devices);
  const isUserEmptyMember = isMemberInLinkedHouse && iotDevices.length === 0 && !permissions?.can_manage_devices;

  const [isRefreshing, setIsRefreshing] = useState(false);

  // Đồng bộ danh sách thiết bị và nhóm từ Backend mỗi khi màn hình được focus
  useFocusEffect(
    useCallback(() => {
      syncAllWithBackend?.();
    }, [])
  );

  /** Kéo xuống để đồng bộ lại toàn bộ danh sách thiết bị và nhóm thiết bị từ máy chủ backend. */
  const handleRefresh = async () => {
    setIsRefreshing(true);
    // Đảm bảo luôn tắt biểu tượng xoay làm mới sau khi đồng bộ dữ liệu thiết bị từ backend xong hoặc gặp lỗi.
    try {
      await syncAllWithBackend?.();
    } finally {
      setIsRefreshing(false);
    }
  };

  // State menu thả xuống khi bấm dấu cộng (+)
  const [showAddMenu, setShowAddMenu] = useState(false);

  // Kiểm tra quyền quản lý thiết bị trước khi bật hoặc tắt menu thao tác thêm thiết bị và tạo nhóm.
  const handlePressAddBtn = () => {
    // Chặn tài khoản thành viên không có quyền quản lý thiết bị mở menu thêm mới và hiển thị cảnh báo giới hạn quyền.
    if (!canManageDevices) {
      LocalizedAlert.alert(
        'Quyền truy cập bị giới hạn',
        'Tài khoản Thành viên không có quyền thêm hoặc ghép nối thiết bị mới. Vui lòng liên hệ Chủ hộ để được cấp quyền quản lý thiết bị.'
      );
      return;
    }
    setShowAddMenu(!showAddMenu);
  };

  // State Modal Quét mã QR
  const [showQrModal, setShowQrModal] = useState(false);

  // State Action Menu cho Nhóm (Nút 3 chấm)
  const [selectedGroupForAction, setSelectedGroupForAction] = useState<string | null>(null);
  const [showGroupActionModal, setShowGroupActionModal] = useState<boolean>(false);

  // State Modal Xác nhận Xóa Thiết Bị
  const [deviceToDelete, setDeviceToDelete] = useState<IoTDeviceItem | null>(null);

  // State Modal Xác nhận Xóa Nhóm
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState<boolean>(false);

  // State Modal Chỉnh Sửa Nhóm
  const [showEditGroupModal, setShowEditGroupModal] = useState<boolean>(false);
  const [editOldGroupName, setEditOldGroupName] = useState<string>('');
  const [editNewGroupName, setEditNewGroupName] = useState<string>('');
  const [editSelectedDeviceIds, setEditSelectedDeviceIds] = useState<string[]>([]);
  const [editDeviceFilter, setEditDeviceFilter] = useState<'Tất cả' | 'Camera' | 'Đồng hồ'>('Tất cả');
  const [editAttempted, setEditAttempted] = useState<boolean>(false);

  // State 4 Tab Bộ lọc: Tất cả, Camera, Đồng hồ, Nhóm
  type FilterTab = 'Tất cả' | 'Camera' | 'Đồng hồ' | 'Nhóm';
  const filterTabs: FilterTab[] = ['Tất cả', 'Camera', 'Đồng hồ', 'Nhóm'];
  const [activeTab, setActiveTab] = useState<FilterTab>('Tất cả');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>('Tất cả');

  // Helper phân loại thiết bị ngoại vi
  const checkIsCamera = (dev: IoTDeviceItem) =>
    dev.type !== 'hub' &&
    (dev.type === 'camera' ||
      dev.name.toLowerCase().includes('camera') ||
      dev.name.includes('SECA') ||
      dev.name.includes('Ranger'));

  // Phân loại thiết bị có phải đồng hồ hoặc vòng đeo tay thông minh dựa trên type, device_type và tên thiết bị.
  const checkIsWatch = (dev: IoTDeviceItem) => {
    const type = String(dev.type || '').toLowerCase();
    const name = String(dev.name || '').toLowerCase();
    const devType = String((dev as any).device_type || '').toLowerCase();
    return (
      type === 'band' ||
      type === 'watch' ||
      type === 'smartband' ||
      devType.includes('band') ||
      devType.includes('watch') ||
      name.includes('smartband') ||
      name.includes('smart band') ||
      name.includes('band') ||
      name.includes('xiaomi') ||
      name.includes('đồng hồ') ||
      name.includes('vòng')
    );
  };

  // Xử lý kết quả quét QR thiết bị, điều hướng cấu hình RTSP nếu là camera hoặc đăng ký nhanh vòng đeo tay BLE.
  const handleQrScan = async (type: 'camera' | 'watch', deviceId: string, metadata?: ScannedDevice) => {
    setShowQrModal(false);
    // Ngăn tài khoản thành viên không có quyền quản lý thực hiện ghép nối thiết bị sau khi quét mã QR.
    if (!canManageDevices) {
      LocalizedAlert.alert(
        'Quyền truy cập bị giới hạn',
        'Tài khoản Thành viên không có quyền ghép nối thêm thiết bị.'
      );
      return;
    }
    // Mã của bộ thiết bị: kích hoạt cả bộ (hoặc đã báo lý do từ chối) thì dừng, không thêm lẻ.
    if ((await claimKitByCode(deviceId)) !== 'not_kit') return;
    // Chuyển hướng sang màn hình AddDevice kèm dữ liệu quét được để cấu hình RTSP nếu thiết bị quét là camera.
    if (type === 'camera') {
      navigation.navigate('AddDevice', {
        initialStep: 'CAMERA_RTSP_CONFIG',
        scannedData: metadata || {
          deviceId,
          brand: 'TP-Link Tapo',
          suggestedName: 'Camera TP-Link Tapo',
          username: 'admin123',
          password: 'admin123',
        },
      });
      return;
    } else {
      const newWatch: IoTDeviceItem = {
        id: deviceId,
        name: `Vòng đeo tay BLE ${deviceId}`,
        sub: 'Bluetooth BLE • Nhịp tim & SpO2 • MPU6050',
        type: 'band',
        status: 'Trực tuyến • Pin 98%',
        isOnline: true,
        icon: 'watch',
        color: '#10B981',
        location: 'Cụ Ông',
      };
      const createdId = await addIoTDevice(newWatch);
      // Dừng luồng ghép nối và báo lỗi kết nối máy chủ nếu không nhận được ID sau khi lưu vòng đeo tay.
      if (!createdId) {
        LocalizedAlert.alert('Không thể đăng ký thiết bị', 'Không thể lưu thiết bị lên máy chủ. Vui lòng kiểm tra kết nối và thử lại.');
        return;
      }
      if (!hasLinkedHouse) await fetchMyPermissions();
      LocalizedAlert.alert(
        'Quét QR Thành Công',
        'Đã nhận diện Vòng đeo tay thông minh BLE và hoàn tất ghép đôi!'
      );
    }
  };

  // Lọc danh sách thiết bị theo tab
  const filteredDevices = iotDevices.filter((dev) => {
    if (activeTab === 'Camera') return checkIsCamera(dev);
    if (activeTab === 'Đồng hồ') return checkIsWatch(dev);
    return true;
  });

  // Xóa thiết bị khỏi hệ thống
  const handleDeleteDevice = (device: IoTDeviceItem) => {
    setDeviceToDelete(device);
  };

  // Xác nhận xóa thiết bị đang chọn khỏi store và đặt lại trạng thái deviceToDelete về null.
  const handleConfirmDeleteDevice = () => {
    if (!deviceToDelete) return;
    const target = deviceToDelete;
    setDeviceToDelete(null);
    void removeDeviceWithAlert(target.id);
  };

  // Xử lý điều hướng khi nhấn vào thiết bị
  const handleDevicePress = (dev: IoTDeviceItem) => {
    // Mở màn hình CameraDetail kèm thông tin phòng và luồng streamUrl khi người dùng nhấn vào thiết bị camera.
    if (checkIsCamera(dev)) {
      navigation.navigate('CameraDetail', {
        cameraId: dev.id,
        cameraName: dev.name,
        room: dev.location || dev.sub,
        streamUrl: dev.streamUrl,
      });
      return;
    }

    // Mở màn hình SmartbandDetail khi nhấn vào đồng hồ hoặc vòng đeo tay, còn thiết bị khác chỉ hiện hộp thoại thông tin.
    if (checkIsWatch(dev)) {
      navigation.navigate('SmartbandDetail', { device: dev });
      return;
    }

    LocalizedAlert.alert(dev.name, `${dev.sub}\nTrạng thái: ${dev.status}`);
  };

  // Lọc thiết bị cho modal chỉnh sửa
  const filteredEditDevices = iotDevices.filter((dev) => {
    if (editDeviceFilter === 'Camera') return checkIsCamera(dev);
    if (editDeviceFilter === 'Đồng hồ') return checkIsWatch(dev);
    return true;
  });

  const currentTabEditDeviceIds = filteredEditDevices.map((d) => d.id);
  const isAllEditTabSelected =
    currentTabEditDeviceIds.length > 0 &&
    currentTabEditDeviceIds.every((id) => editSelectedDeviceIds.includes(id));

  // Thêm hoặc bỏ ID thiết bị khỏi danh sách thiết bị đang chọn trong modal chỉnh sửa nhóm.
  const toggleEditDeviceSelection = (id: string) => {
    setEditSelectedDeviceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  // Chọn tất cả hoặc bỏ chọn các thiết bị thuộc tab đang lọc trong modal sửa nhóm mà vẫn giữ thiết bị ở tab khác.
  const handleToggleEditSelectAll = () => {
    if (isAllEditTabSelected) {
      setEditSelectedDeviceIds((prev) =>
        prev.filter((id) => !currentTabEditDeviceIds.includes(id))
      );
    } else {
      setEditSelectedDeviceIds((prev) =>
        Array.from(new Set([...prev, ...currentTabEditDeviceIds]))
      );
    }
  };

  // Validation form Chỉnh sửa
  const trimmedEditName = editNewGroupName.trim();
  const isEditNameEmpty = trimmedEditName.length === 0;
  const isEditNameDuplicate =
    !isEditNameEmpty &&
    groups.some(
      (g) =>
        g.toLowerCase() !== editOldGroupName.toLowerCase() &&
        g.toLowerCase() === trimmedEditName.toLowerCase()
    );
  const isEditNameValid = !isEditNameEmpty && !isEditNameDuplicate;
  const hasEditDevices = editSelectedDeviceIds.length >= 1;
  const isEditFormValid = isEditNameValid && hasEditDevices;

  // Xử lý khi nhấn nút 3 chấm ở góc phải thẻ nhóm
  const handleOpenGroupActionMenu = (groupName: string) => {
    setSelectedGroupForAction(groupName);
    setShowGroupActionModal(true);
  };

  // Mở modal Chỉnh sửa nhóm
  const handleStartEditGroup = () => {
    // Chặn tài khoản thành viên mở modal chỉnh sửa nhóm thiết bị nếu chưa được chủ hộ cấp quyền quản lý.
    if (!canManageDevices) {
      LocalizedAlert.alert(
        'Quyền truy cập bị giới hạn',
        'Tài khoản Thành viên không có quyền chỉnh sửa nhóm thiết bị. Vui lòng liên hệ Chủ hộ để được cấp quyền quản lý thiết bị.'
      );
      return;
    }
    if (!selectedGroupForAction) return;
    const target = selectedGroupForAction;
    setShowGroupActionModal(false);
    setEditOldGroupName(target);
    setEditNewGroupName(target);

    const devIdsInGroup = iotDevices
      .filter((d) => d.location?.trim().toLowerCase() === target.trim().toLowerCase())
      .map((d) => d.id);
    setEditSelectedDeviceIds(devIdsInGroup);
    setEditDeviceFilter('Tất cả');
    setEditAttempted(false);
    setShowEditGroupModal(true);
  };

  // Mở trực tiếp modal để gán thiết bị vào nhóm
  const handleAddDeviceToGroup = (targetGroup: string) => {
    // Chặn tài khoản thành viên thực hiện thao tác gán thêm thiết bị vào nhóm khi thiếu quyền quản lý.
    if (!canManageDevices) {
      LocalizedAlert.alert(
        'Quyền truy cập bị giới hạn',
        'Tài khoản Thành viên không có quyền gán thiết bị vào nhóm. Vui lòng liên hệ Chủ hộ để được cấp quyền quản lý thiết bị.'
      );
      return;
    }
    setSelectedGroupForAction(targetGroup);
    setEditOldGroupName(targetGroup);
    setEditNewGroupName(targetGroup);

    const devIdsInGroup = iotDevices
      .filter((d) => d.location?.trim().toLowerCase() === targetGroup.trim().toLowerCase())
      .map((d) => d.id);
    setEditSelectedDeviceIds(devIdsInGroup);
    setEditDeviceFilter('Tất cả');
    setEditAttempted(false);
    setShowEditGroupModal(true);
  };

  // Mở modal xác nhận Xóa nhóm
  const handlePromptDeleteGroup = () => {
    setShowGroupActionModal(false);
    setShowDeleteConfirmModal(true);
  };

  // Xác nhận Xóa nhóm
  const handleConfirmDeleteGroup = () => {
    if (!selectedGroupForAction) return;
    const targetGroup = selectedGroupForAction;
    removeDeviceGroup(targetGroup);
    if (selectedGroupFilter === targetGroup) {
      setSelectedGroupFilter('Tất cả');
    }
    setShowDeleteConfirmModal(false);
    setSelectedGroupForAction(null);
    LocalizedAlert.alert('Thành công', `Đã xóa nhóm "${targetGroup}" thành công.`);
  };

  // Lưu chỉnh sửa nhóm
  const executeSaveEditGroup = async () => {
    // Đóng modal và dọn dẹp state ngay lập tức để giao diện không bị kẹt
    setShowEditGroupModal(false);
    setSelectedGroupForAction(null);
    setEditAttempted(false);
    if (selectedGroupFilter === editOldGroupName) {
      setSelectedGroupFilter(trimmedEditName);
    }
    // Gọi API cập nhật tên và danh sách thiết bị của nhóm, bắt lỗi server để hiển thị thông báo tương ứng.
    try {
      await updateDeviceGroup(editOldGroupName, trimmedEditName, editSelectedDeviceIds);
      LocalizedAlert.alert('Thành công', `Đã cập nhật nhóm "${trimmedEditName}" thành công.`);
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.message || 'Không thể lưu thay đổi nhóm. Vui lòng thử lại sau.';
      LocalizedAlert.alert('Lỗi', msg);
    }
  };

  // Đánh dấu đã thử lưu và kiểm tra tính hợp lệ của tên nhóm cùng số thiết bị trước khi cập nhật nhóm.
  const handleSaveEditGroup = () => {
    setEditAttempted(true);
    // Ngăn lưu chỉnh sửa nhóm và hiện cảnh báo nếu người dùng để trống tên nhóm sau khi cắt khoảng trắng.
    if (isEditNameEmpty) {
      LocalizedAlert.alert('Thông báo', 'Tên nhóm không được để trống.');
      return;
    }
    // Chặn lưu chỉnh sửa nhóm nếu tên nhóm mới bị trùng với một nhóm khác đang tồn tại trong hệ thống.
    if (isEditNameDuplicate) {
      LocalizedAlert.alert('Thông báo', `Tên nhóm "${trimmedEditName}" đã tồn tại. Tên nhóm mới phải là duy nhất.`);
      return;
    }
    // Yêu cầu nhóm phải giữ lại ít nhất một thiết bị trước khi cho phép thực thi lưu thay đổi.
    if (!hasEditDevices) {
      LocalizedAlert.alert('Thông báo', 'Cần chọn ít nhất 1 thiết bị để duy trì nhóm.');
      return;
    }

    executeSaveEditGroup();
  };

  // Đóng modal chỉnh sửa nhóm, xóa nhóm đang chọn thao tác và đặt lại cờ báo lỗi nhập liệu.
  const handleCloseEditGroup = () => {
    setShowEditGroupModal(false);
    setSelectedGroupForAction(null);
    setEditAttempted(false);
  };

  return (
    <SafeAreaView style={[styles.safeArea, isDarkMode && { backgroundColor: colors.background }]} edges={['top']}>
      {/* Header */}
      <View style={[styles.headerRow, isDarkMode && { backgroundColor: colors.background }]}>
        <View style={styles.headerLeftRow}>
          <View style={styles.headerTitleCol}>
            <LocalizedText style={[styles.headerTitle, isDarkMode && { color: colors.textPrimary }]}>Thiết bị</LocalizedText>
            <LocalizedText style={[styles.headerSubtitleTop, isDarkMode && { color: colors.textSecondary }]}>
              {iotDevices.length} thiết bị đang kết nối
            </LocalizedText>
          </View>
        </View>

        <View style={styles.headerRightActions}>
          {canManageDevices && (
            <TouchableOpacity
              style={[
                styles.addBtn,
                showAddMenu && styles.addBtnActive,
              ]}
              onPress={handlePressAddBtn}
              activeOpacity={0.8}
              accessibilityLabel="Thêm thiết bị"
            >
              <Ionicons
                name={showAddMenu ? 'close' : 'add'}
                size={24}
                color="#FFF"
              />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* 4 Tabs Phân Loại */}
      <View style={styles.tabContainer}>
        {filterTabs.map((tab) => {
          const isActive = activeTab === tab;
          let count = 0;
          if (tab === 'Tất cả') count = iotDevices.length;
          else if (tab === 'Camera') count = iotDevices.filter(checkIsCamera).length;
          else if (tab === 'Đồng hồ') count = iotDevices.filter(checkIsWatch).length;
          else if (tab === 'Nhóm') count = groups.length;

          return (
            <TouchableOpacity
              key={tab}
              style={[
                styles.tabButton,
                isActive && styles.tabButtonActive,
                isActive && isDarkMode && { backgroundColor: colors.primary },
                !isActive && isDarkMode && { backgroundColor: colors.surfaceSubtle },
              ]}
              onPress={() => setActiveTab(tab)}
              activeOpacity={0.7}
            >
              <LocalizedText
                style={[
                  styles.tabText,
                  isActive && styles.tabTextActive,
                  !isActive && isDarkMode && { color: colors.textSecondary },
                ]}
              >
                {tab}
              </LocalizedText>
              <View
                style={[
                  styles.tabBadge,
                  isActive && styles.tabBadgeActive,
                  !isActive && isDarkMode && { backgroundColor: 'rgba(255,255,255,0.08)' },
                ]}
              >
                <LocalizedText
                  style={[
                    styles.tabBadgeText,
                    isActive && styles.tabBadgeTextActive,
                    !isActive && isDarkMode && { color: colors.textSecondary },
                  ]}
                >
                  {count}
                </LocalizedText>
              </View>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Danh Sách Cuộn */}
      <ScrollView
        contentContainerStyle={styles.scrollList}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }
      >
        <LocalizedText style={[styles.sectionSubtitle, isDarkMode && { color: colors.textSecondary }]}>
          {activeTab === 'Nhóm'
            ? 'Danh sách các khu vực và phòng được thiết lập'
            : activeTab === 'Camera'
            ? 'Danh sách các thiết bị camera đã ghép nối'
            : activeTab === 'Đồng hồ'
            ? 'Danh sách các thiết bị watch đã ghép nối'
            : 'Danh sách các thiết bị tất cả đã ghép nối'}
        </LocalizedText>

        {isUserEmptyMember ? (
          <View style={styles.emptyMemberContainer}>
            <View style={[styles.emptyIconCircle, isDarkMode && { backgroundColor: 'rgba(255,255,255,0.06)' }]}>
              <Ionicons name="hardware-chip-outline" size={54} color={isDarkMode ? '#64748B' : '#94A3B8'} />
            </View>
            <Text style={[styles.emptyMemberTitle, { color: colors.textPrimary }]}>
              Chưa có thiết bị theo dõi
            </Text>
            <Text style={[styles.emptyMemberSubtitle, { color: colors.textSecondary }]}>
              Tài khoản thành viên mới chưa được liên kết với bất kỳ căn nhà hay thiết bị theo dõi nào. Sau khi được Chủ hộ thêm số điện thoại ({userPhone || phone_number || 'của bạn'}) vào nhà, các thiết bị giám sát (Camera AI, Vòng đeo tay...) sẽ tự động xuất hiện tại đây.
            </Text>
            <TouchableOpacity
              style={styles.refreshMemberBtn}
              onPress={() => syncAllWithBackend?.()}
              activeOpacity={0.8}
            >
              <Ionicons name="refresh-outline" size={18} color="#FFF" style={{ marginRight: 6 }} />
              <Text style={styles.refreshMemberBtnText}>Kiểm tra & Làm mới</Text>
            </TouchableOpacity>
          </View>
        ) : activeTab === 'Nhóm' ? (
          <View style={styles.groupViewSection}>
            <View style={[styles.groupHeaderBar, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={styles.groupHeaderLeft}>
                <LocalizedText style={[styles.groupHeaderTitle, isDarkMode && { color: colors.textPrimary }]} numberOfLines={1}>
                  Phân vùng theo nhóm
                </LocalizedText>
                <LocalizedText style={[styles.groupHeaderSub, isDarkMode && { color: colors.textSecondary }]} numberOfLines={1}>
                  {groups.length} nhóm khu vực trong nhà
                </LocalizedText>
              </View>
              <TouchableOpacity
                style={[
                  styles.createGroupHeaderBtn,
                  !canManageDevices && styles.createGroupHeaderBtnDisabled,
                  !canManageDevices && isDarkMode && { backgroundColor: '#334155' },
                ]}
                onPress={() => {
                  // Chặn mở màn hình CreateGroup từ nút tạo nhóm khi tài khoản thành viên không có quyền quản lý thiết bị.
                  if (!canManageDevices) {
                    LocalizedAlert.alert(
                      'Quyền truy cập bị giới hạn',
                      'Tài khoản Thành viên không có quyền tạo nhóm thiết bị. Vui lòng liên hệ Chủ hộ để được cấp quyền quản lý thiết bị.'
                    );
                    return;
                  }
                  navigation.navigate('CreateGroup');
                }}
                activeOpacity={0.8}
              >
                <Ionicons name={!canManageDevices ? 'lock-closed' : 'add'} size={16} color="#FFF" />
                <LocalizedText style={styles.createGroupHeaderBtnText}>Tạo nhóm mới</LocalizedText>
              </TouchableOpacity>
            </View>

            {/* Thanh lọc các nhóm đã lập */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.subGroupChipsScroll}
            >
              <TouchableOpacity
                style={[
                  styles.subGroupChip,
                  isDarkMode && selectedGroupFilter !== 'Tất cả' && { backgroundColor: colors.card, borderColor: colors.border },
                  selectedGroupFilter === 'Tất cả' && styles.subGroupChipActive,
                ]}
                onPress={() => setSelectedGroupFilter('Tất cả')}
                activeOpacity={0.8}
              >
                <LocalizedText
                  style={[
                    styles.subGroupChipText,
                    isDarkMode && selectedGroupFilter !== 'Tất cả' && { color: '#FB923C' },
                    selectedGroupFilter === 'Tất cả' && styles.subGroupChipTextActive,
                  ]}
                >
                  Tất cả nhóm ({groups.length})
                </LocalizedText>
              </TouchableOpacity>

              {groups.map((g) => {
                const groupDevices = iotDevices.filter(
                  (d) => d.location?.toLowerCase() === g.toLowerCase()
                );
                const count = groupDevices.length;
                const isSelected = selectedGroupFilter === g;
                const chipIconName = groupDevices.length > 0
                  ? (groupDevices[0].icon || (groupDevices[0].type === 'camera' ? 'videocam-outline' : 'watch-outline'))
                  : 'folder-outline';
                return (
                  <TouchableOpacity
                    key={g}
                    style={[
                      styles.subGroupChip,
                      isDarkMode && !isSelected && { backgroundColor: colors.card, borderColor: colors.border },
                      isSelected && styles.subGroupChipActive,
                    ]}
                    onPress={() => setSelectedGroupFilter(g)}
                    activeOpacity={0.8}
                  >
                    <Ionicons
                      name={chipIconName as any}
                      size={13}
                      color={isSelected ? '#FFF' : Colors.primary}
                      style={{ marginRight: 4 }}
                    />
                    <LocalizedText
                      style={[
                        styles.subGroupChipText,
                        isDarkMode && !isSelected && { color: '#FB923C' },
                        isSelected && styles.subGroupChipTextActive,
                      ]}
                    >
                      {g} ({count})
                    </LocalizedText>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            {/* Hiển thị các nhóm thiết bị đã lập */}
            {(selectedGroupFilter === 'Tất cả'
              ? groups
              : groups.filter((g) => g === selectedGroupFilter)
            ).map((groupName) => {
              const devicesInGroup = iotDevices.filter(
                (dev) => dev.location?.trim().toLowerCase() === groupName.trim().toLowerCase()
              );

              return (
                <DeviceGroupCard
                  key={groupName}
                  groupName={groupName}
                  devicesInGroup={devicesInGroup}
                  onDevicePress={handleDevicePress}
                  onDeviceDelete={isOwnerOrAdmin ? handleDeleteDevice : undefined}
                  onOpenGroupActionMenu={canManageDevices ? handleOpenGroupActionMenu : undefined}
                  onAddDeviceToGroup={canManageDevices ? handleAddDeviceToGroup : undefined}
                  isDarkMode={isDarkMode}
                  colors={colors}
                />
              );
            })}
          </View>
        ) : (
          <>
            {filteredDevices.map((dev) => (
              <DeviceCardItem
                key={dev.id}
                device={dev}
                onPress={handleDevicePress}
                onDelete={isOwnerOrAdmin ? handleDeleteDevice : undefined}
                isDarkMode={isDarkMode}
                colors={colors}
              />
            ))}

            {filteredDevices.length === 0 && (
              <View style={styles.emptyGroupContainer}>
                <Ionicons name="layers-outline" size={44} color={isDarkMode ? '#475569' : '#CBD5E1'} />
                <LocalizedText style={[styles.emptyGroupTitle, isDarkMode && { color: colors.textPrimary }]}>
                  Không có thiết bị trong nhóm này
                </LocalizedText>
                <LocalizedText style={[styles.emptyGroupDesc, isDarkMode && { color: colors.textSecondary }]}>
                  {canManageDevices
                    ? `Bấm nút (+) ở góc trên để thêm thiết bị mới vào danh mục "${activeTab}".`
                    : `Hiện tại chưa có thiết bị nào trong danh mục "${activeTab}".`}
                </LocalizedText>
              </View>
            )}
          </>
        )}
      </ScrollView>

      {/* Menu thả xuống khi bấm dấu cộng (+) */}
      <DeviceAddMenuModal
        visible={showAddMenu && canManageDevices}
        onClose={() => setShowAddMenu(false)}
        onSelectManual={() => {
          setShowAddMenu(false);
          // Chặn điều hướng sang màn hình AddDevice từ menu dấu cộng nếu tài khoản thành viên không có quyền thêm thiết bị.
          if (!canManageDevices) {
            LocalizedAlert.alert(
              'Quyền truy cập bị giới hạn',
              'Tài khoản Thành viên không có quyền thêm thiết bị.'
            );
            return;
          }
          navigation.navigate('AddDevice');
        }}
        onSelectQr={() => {
          setShowAddMenu(false);
          // Chặn mở modal quét mã QR thêm thiết bị từ menu khi tài khoản thành viên không đủ quyền quản lý.
          if (!canManageDevices) {
            LocalizedAlert.alert(
              'Quyền truy cập bị giới hạn',
              'Tài khoản Thành viên không có quyền quét mã thêm thiết bị.'
            );
            return;
          }
          setShowQrModal(true);
        }}
        onSelectGroup={() => {
          setShowAddMenu(false);
          // Chặn điều hướng sang màn hình CreateGroup từ menu dấu cộng khi tài khoản thành viên thiếu quyền quản lý.
          if (!canManageDevices) {
            LocalizedAlert.alert(
              'Quyền truy cập bị giới hạn',
              'Tài khoản Thành viên không có quyền tạo nhóm thiết bị.'
            );
            return;
          }
          navigation.navigate('CreateGroup');
        }}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal 2: Quét mã QR */}
      <DeviceQrScannerModal
        visible={showQrModal}
        onClose={() => setShowQrModal(false)}
        onScan={handleQrScan}
      />

      {/* Modal 3: Menu Tùy chọn Nhóm (3 chấm) */}
      <GroupActionModal
        visible={showGroupActionModal}
        groupName={selectedGroupForAction}
        onClose={() => setShowGroupActionModal(false)}
        onEdit={handleStartEditGroup}
        onDelete={isOwnerOrAdmin ? handlePromptDeleteGroup : undefined}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal 4: Xác nhận Xóa Nhóm */}
      <DeleteGroupConfirmModal
        visible={showDeleteConfirmModal}
        groupName={selectedGroupForAction}
        onClose={() => setShowDeleteConfirmModal(false)}
        onConfirmDelete={handleConfirmDeleteGroup}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal 4B: Xác nhận Xóa Thiết Bị */}
      <DeleteDeviceConfirmModal
        visible={!!deviceToDelete}
        device={deviceToDelete}
        onClose={() => setDeviceToDelete(null)}
        onConfirmDelete={handleConfirmDeleteDevice}
        isDarkMode={isDarkMode}
        colors={colors}
      />

      {/* Modal 5: Chỉnh sửa Nhóm */}
      <EditGroupModal
        visible={showEditGroupModal}
        editOldGroupName={editOldGroupName}
        editNewGroupName={editNewGroupName}
        setEditNewGroupName={setEditNewGroupName}
        isEditNameEmpty={isEditNameEmpty}
        isEditNameDuplicate={isEditNameDuplicate}
        isEditNameValid={isEditNameValid}
        editAttempted={editAttempted}
        editDeviceFilter={editDeviceFilter}
        setEditDeviceFilter={setEditDeviceFilter}
        allDevicesCount={iotDevices.length}
        filteredEditDevices={filteredEditDevices}
        editSelectedDeviceIds={editSelectedDeviceIds}
        isAllEditTabSelected={isAllEditTabSelected}
        onToggleSelectAll={handleToggleEditSelectAll}
        onToggleDevice={toggleEditDeviceSelection}
        onClose={handleCloseEditGroup}
        onSave={handleSaveEditGroup}
        isEditFormValid={isEditFormValid}
        isDarkMode={isDarkMode}
        colors={colors}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  headerLeftRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 12,
  },
  headerTitleCol: {
    flex: 1,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    ...Shadows.soft,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '800',
    color: '#0F172A',
  },
  headerSubtitleTop: {
    fontSize: 13,
    color: '#64748B',
    marginTop: 2,
  },
  headerRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  addBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    ...Shadows.md,
  },
  addBtnActive: {
    backgroundColor: '#0F172A',
  },
  addBtnDisabled: {
    backgroundColor: '#E2E8F0',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowOpacity: 0,
    elevation: 0,
  },
  tabContainer: {
    flexDirection: 'row',
    paddingHorizontal: 20,
    paddingVertical: 10,
    gap: 8,
  },
  tabButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: '#F1F5F9',
  },
  tabButtonActive: {
    backgroundColor: Colors.primary,
  },
  tabText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
    marginRight: 4,
  },
  tabTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  tabBadge: {
    backgroundColor: '#E2E8F0',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 8,
  },
  tabBadgeActive: {
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  tabBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#475569',
  },
  tabBadgeTextActive: {
    color: '#FFFFFF',
  },
  scrollList: {
    paddingHorizontal: 20,
    paddingBottom: 40,
  },
  sectionSubtitle: {
    fontSize: 13,
    color: '#64748B',
    marginBottom: 14,
    marginTop: 4,
  },
  groupViewSection: {
    marginTop: 2,
  },
  groupHeaderBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#FED7AA',
    marginBottom: 12,
    ...Shadows.sm,
  },
  groupHeaderLeft: {
    flex: 1,
    marginRight: 10,
  },
  groupHeaderTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  groupHeaderSub: {
    fontSize: 11,
    color: '#EA580C',
    marginTop: 2,
  },
  createGroupHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    ...Shadows.sm,
  },
  createGroupHeaderBtnDisabled: {
    backgroundColor: '#94A3B8',
    shadowOpacity: 0,
    elevation: 0,
  },
  createGroupHeaderBtnText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
    marginLeft: 4,
  },
  subGroupChipsScroll: {
    paddingBottom: 14,
    gap: 8,
  },
  subGroupChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FED7AA',
    ...Shadows.sm,
  },
  subGroupChipActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  subGroupChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#EA580C',
  },
  subGroupChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  emptyGroupContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 50,
  },
  emptyGroupTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#1E293B',
    marginTop: 12,
  },
  emptyGroupDesc: {
    fontSize: 12,
    color: '#64748B',
    textAlign: 'center',
    marginTop: 4,
    paddingHorizontal: 30,
    lineHeight: 18,
  },
  emptyMemberContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingVertical: 60,
  },
  emptyIconCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  emptyMemberTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 10,
    textAlign: 'center',
  },
  emptyMemberSubtitle: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    marginBottom: 24,
  },
  refreshMemberBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FF6B00',
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 24,
    ...Shadows.sm,
  },
  refreshMemberBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
