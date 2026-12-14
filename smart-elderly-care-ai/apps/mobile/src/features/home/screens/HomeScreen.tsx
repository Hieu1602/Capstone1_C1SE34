/**
 * TỔNG QUAN FILE: HomeScreen.tsx (apps/mobile/src/features/home/screens/HomeScreen.tsx)
 * - Vai trò: Màn hình Trang chủ (Dashboard / Nhà của tôi) dành cho người dùng/gia đình, hiển thị chế độ an ninh nhà,
 *   camera trực tiếp, thẻ chỉ số sinh hiệu, nhắc uống thuốc, nút SOS và thông báo lịch khám.
 * - Nơi sử dụng: Tab Trang chủ chính của `apps/mobile` (Tác giả gốc: Phan Nguyễn Giáng My).
 * - Luồng dữ liệu: Đọc quyền & state từ `useAuthStore`, `useVitalStore`, `usePatientStore` -> gọi song song các API trong
 *   `loadDashboardData` (chống gọi trùng 8 giây) -> render các phân khu con và modal thao tác.
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ScrollView, RefreshControl, useWindowDimensions } from 'react-native';
import { LocalizedAlert as Alert } from '../../../i18n/LocalizedComponents';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '../../../theme/colors';
import { useVitalStore } from '../../../store/useVitalStore';
import { useAuthStore } from '../../../store/useAuthStore';
import { useTheme } from '../../../store/useThemeStore';
import { systemApi } from '../../../services/api';
import { cameraApi } from '../../../services/camera';
import { devicesApi } from '../../../services/deviceService';
import { useDeviceStore } from '../../../store/useDeviceStore';
import { alertsWS } from '../../../services/websocket';
import { MedicationReminderWidget } from '../../medications/components/MedicationReminderWidget';
import { AlarmSnoozeModal } from '../../medications/components/AlarmSnoozeModal';
import { FamilyAppointmentsModal } from '../components/FamilyAppointmentsModal';
import { HomeAppointmentBanner, HomeStatusBanner, HomeSosCard } from '../components/home/HomeBanners';
import { HomeCameraSection } from '../components/home/HomeCameraSection';
import { HomeVitalsSection } from '../components/home/HomeVitalsSection';
import { HomeEmptyState } from '../components/home/HomeEmptyState';
import { usePatientStore } from '../../../store/usePatientStore';
import { countUnreadValidIncidents } from '../../alerts/screens/AlertsListScreen.helpers';
import AdminMarqueeBanner from '../../../components/AdminMarqueeBanner';
import { styles } from './HomeScreen.styles';
import { HomeModeToast, HomeTopHeader, HomeSecurityModesRow } from './HomeScreenHeader';
import {
  ModeToastState,
  MODE_TOAST_MESSAGES,
  computeHousePermissions,
  resolveAppointmentPatientInfo,
  normalizeCameraName,
  buildEffectiveCameraList,
  formatSnoozeButtonLabel,
  findNextDueMedication,
} from './HomeScreenHelpers';

/**
 * Màn hình Trang chủ tổng hợp của hộ gia đình (camera, sinh hiệu, an ninh, nhắc thuốc và SOS).
 *
 * @param props Props điều hướng React Navigation (`navigation`).
 * @returns Giao diện Dashboard chính cho tài khoản gia đình / chủ hộ.
 */
export default function HomeScreen({ navigation }: any) {
  const { isDarkMode, colors, toggleTheme } = useTheme();
  const {
    house, setHouseMode, camera,
    currentVitals, incidents, activeDevice, alarmSnooze, setAlarmSnooze,
    cancelAlarmSnooze, todayReminders, markMedicationTaken, fetchVitals,
    fetchSystemMode, fetchReminders, fetchNotifications, syncAllWithBackend,
    iotDevices, patientsList, fetchPatientsList,
  } = useVitalStore();

  const {
    userId, user_id, userRole, role, permissions, fetchMyPermissions,
    has_house, assigned_house, household_id, has_devices, device_count,
  } = useAuthStore();

  const {
    hasLinkedHouse, isOwnerOrAdmin, isNewAccount, isMemberInLinkedHouse,
    canManageDevices, isUserEmptyMember, isCameraExplicitlyBlocked, canViewCamera, canViewHealth,
  } = computeHousePermissions({
    house, userRole, role, permissions, has_house, assigned_house,
    household_id, has_devices, device_count, iotDevices,
  });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const { patientRecord, activePatientId, fetchPatientRecord } = usePatientStore();
  const lastFetchRef = useRef<number>(0);
  const isLoadingRef = useRef<boolean>(false);

  /**
   * Đồng bộ song song toàn bộ dữ liệu trang chủ (sinh hiệu, chế độ nhà, nhắc thuốc, thông báo, quyền).
   * Có cơ chế chống gọi trùng trong vòng 8 giây trừ khi người dùng chủ động kéo làm mới.
   *
   * @param force Nếu `true` sẽ bỏ qua bộ đệm 8 giây và ép tải lại toàn bộ API.
   */
  const loadDashboardData = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastFetchRef.current < 8000) return;
    if (isLoadingRef.current) return;
    isLoadingRef.current = true;
    lastFetchRef.current = now;

    // Chờ đồng bộ song song các dữ liệu trang chủ bằng allSettled để tránh một API lỗi làm treo màn hình.
    try {
      const calls: Promise<any>[] = [
        fetchVitals(), fetchSystemMode(), fetchReminders(), fetchNotifications(),
        fetchPatientRecord?.(), fetchPatientsList?.(), syncAllWithBackend?.(),
      ];
      if (force || !permissions) calls.push(fetchMyPermissions?.());
      await Promise.allSettled(calls);
    } finally {
      isLoadingRef.current = false;
    }
  }, [fetchVitals, fetchSystemMode, fetchReminders, fetchNotifications, fetchPatientRecord, fetchPatientsList, syncAllWithBackend, fetchMyPermissions]);

  /**
   * Xử lý thao tác kéo xuống để làm mới dữ liệu trang chủ và luôn tắt spinner khi hoàn tất.
   */
  const handleRefreshData = async () => {
    setIsRefreshing(true);
    // Đảm bảo luôn tắt cờ đang làm mới kể cả khi quá trình tải lại dữ liệu trang chủ thất bại.
    try {
      await loadDashboardData(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const unreadCount = countUnreadValidIncidents(incidents, {
    userId,
    user_id,
    userRole,
    role,
    permissions,
    house,
    iotDevices,
    patientsList,
  });

  const [familyAppointmentsModalVisible, setFamilyAppointmentsModalVisible] = useState(false);
  const [isMicSpeaking] = useState(false);
  const [, setNextMedTaken] = useState(false);

  // Tải dữ liệu trang chủ, kết nối WebSocket cảnh báo và lập lịch cập nhật sinh hiệu mỗi 20 giây.
  useEffect(() => {
    loadDashboardData(true);
    alertsWS.connect();
    const interval = setInterval(() => { fetchVitals(); }, 20000);
    return () => clearInterval(interval);
  }, [loadDashboardData]);

  // Đăng ký sự kiện focus màn hình để tự động tải lại dữ liệu trang chủ khi quay lại tab.
  useEffect(() => {
    return navigation.addListener('focus', () => { loadDashboardData(false); });
  }, [navigation, loadDashboardData]);

  const [snoozeModalVisible, setSnoozeModalVisible] = useState(false);
  const [selectedDuration, setSelectedDuration] = useState<number>(alarmSnooze?.durationMinutes ?? 15);
  const [selectedMode, setSelectedMode] = useState<'VIBRATE' | 'SILENT'>(alarmSnooze?.mode ?? 'VIBRATE');
  const [syncAllFamily, setSyncAllFamily] = useState<boolean>(alarmSnooze?.syncAll ?? true);
  const [remainingMinutes, setRemainingMinutes] = useState<number>(0);

  // Đồng bộ thời lượng, kiểu chuông và tùy chọn gia đình từ trạng thái tạm hoãn báo động vào modal.
  useEffect(() => {
    if (alarmSnooze) {
      setSelectedDuration(alarmSnooze.durationMinutes ?? 15);
      setSelectedMode(alarmSnooze.mode ?? 'VIBRATE');
      setSyncAllFamily(alarmSnooze.syncAll ?? true);
    }
  }, [alarmSnooze]);

  // Theo dõi và cập nhật bộ đếm ngược thời gian tạm dừng chuông báo động theo thời gian thực.
  useEffect(() => {
    // Tính số phút tạm hoãn báo động còn lại và tự động hủy chế độ hoãn khi hết thời gian.
    const updateCountdown = () => {
      if (alarmSnooze?.active && alarmSnooze.until) {
        const diff = alarmSnooze.until - Date.now();
        if (diff <= 0) {
          cancelAlarmSnooze();
          setRemainingMinutes(0);
        } else {
          setRemainingMinutes(Math.max(1, Math.ceil(diff / (60 * 1000))));
        }
      } else {
        setRemainingMinutes(0);
      }
    };
    updateCountdown();
    const timer = setInterval(updateCountdown, 10000);
    return () => clearInterval(timer);
  }, [alarmSnooze, cancelAlarmSnooze]);

  const criticalIncidents = incidents.filter(
    (i) => !i.is_acknowledged && (i.alert_level === 'CRITICAL' || (!i.alert_level && i.alert_type === 'FALL_DETECTED'))
  );
  const activeEmergency = criticalIncidents[0];
  const hasEmergency = Boolean(activeEmergency || (currentVitals.fall_detected && criticalIncidents.length > 0));

  // Tự động xóa cờ phát hiện té ngã khi không còn sự cố khẩn cấp nào đang mở.
  useEffect(() => {
    if (criticalIncidents.length === 0 && currentVitals.fall_detected) {
      useVitalStore.getState().setVitals({ fall_detected: false });
    }
  }, [criticalIncidents.length, currentVitals.fall_detected]);

  const pendingAppointmentNotice = incidents.find(
    (i) => !i.is_acknowledged && (i.alert_type === 'APPOINTMENT_SCHEDULED' || i.alert_type === 'APPOINTMENT_REQUESTED')
  );

  // Xác định thông tin bệnh nhân gắn với thông báo lịch hẹn chưa xác nhận
  const appointmentPatientInfo = useMemo(
    () => resolveAppointmentPatientInfo(
      pendingAppointmentNotice, patientsList, usePatientStore.getState().patientsList, patientRecord, activePatientId
    ),
    [pendingAppointmentNotice, patientsList, patientRecord, activePatientId]
  );

  /**
   * Hiển thị cảnh báo giới hạn quyền khi tài khoản thành viên thử thao tác quản trị của chủ hộ.
   *
   * @param detail Mô tả hành động cụ thể đang bị hạn chế quyền.
   */
  const alertMemberRestricted = (detail: string) =>
    Alert.alert('Quyền truy cập bị giới hạn', `Tài khoản Thành viên chỉ có quyền xem dữ liệu, ${detail}`);

  /**
   * Kích hoạt tạm dừng chuông báo động cục bộ trong store và gửi cấu hình đồng bộ lên máy chủ.
   */
  const handleConfirmSnooze = async () => {
    if (!isOwnerOrAdmin) return alertMemberRestricted('không thể thay đổi cài đặt chuông báo động.');
    const until = selectedDuration > 0 ? Date.now() + selectedDuration * 60 * 1000 : null;
    setAlarmSnooze({ active: true, durationMinutes: selectedDuration, until, mode: selectedMode, syncAll: syncAllFamily });
    setSnoozeModalVisible(false);
    // Bắt lỗi API cập nhật trạng thái tắt chuông để không chặn thông báo xác nhận hoãn báo động trên UI.
    try {
      await systemApi.updateMode({ is_mute_alarm: true, mute_mode: selectedMode, duration_minutes: selectedDuration });
    } catch (e) { console.warn('API updateMode snooze error:', e); }

    Alert.alert(
      '🔕 Đã tạm dừng chuông báo động',
      `Đã thiết lập tạm dừng chuông báo động ${selectedDuration > 0 ? `trong ${selectedDuration} phút` : 'cho đến khi bật lại'}.\n\n• Kiểu báo: ${selectedMode === 'VIBRATE' ? 'Chỉ rung (Vibrate Mode - không phát còi loa Hub)' : 'Tắt hoàn toàn âm thanh'}\n• Đồng bộ: ${syncAllFamily ? 'Áp dụng cho tất cả tài khoản người nhà đang theo dõi' : 'Chỉ áp dụng trên máy này'}\n• Chế độ bảo vệ "${house.currentMode === 'AWAY' ? 'Xa' : 'Ở nhà'}" và AI camera vẫn tiếp tục hoạt động ghi hình bình thường.`
    );
  };

  /**
   * Hủy trạng thái tạm hoãn chuông báo động và khôi phục còi hú qua API hệ thống.
   */
  const handleCancelSnooze = async () => {
    if (!isOwnerOrAdmin) return alertMemberRestricted('không thể thay đổi cài đặt chuông báo động.');
    cancelAlarmSnooze();
    setSnoozeModalVisible(false);
    // Bắt lỗi khi gọi API bật lại chuông báo động để vẫn hoàn tất thông báo khôi phục trên giao diện.
    try { await systemApi.updateMode({ is_mute_alarm: false }); }
    catch (e) { console.warn('API updateMode cancel snooze error:', e); }
    Alert.alert('🔔 Đã bật lại chuông báo động', 'Chuông báo động và còi hú Loa Hub đã được kích hoạt lại ở mức bình thường.');
  };

  /**
   * Nạp cấu hình tạm hoãn báo động hiện tại vào state tạm và mở hộp thoại tùy chỉnh thời lượng.
   */
  const handlePressSnoozeButton = () => {
    setSelectedDuration(alarmSnooze?.durationMinutes || 15);
    setSelectedMode(alarmSnooze?.mode || 'VIBRATE');
    setSyncAllFamily(alarmSnooze?.syncAll ?? true);
    setSnoozeModalVisible(true);
  };

  // Điều hướng tới màn hình chi tiết sự cố khẩn cấp kèm thông tin cảnh báo khi đang có báo động.
  const handleNavigateToEmergency = () => {
    // Đảm bảo chỉ mở màn hình chi tiết sự cố khi tồn tại sự cố khẩn cấp đang hoạt động.
    if (activeEmergency) {
      navigation.navigate('IncidentDetailScreen', {
        incidentId: activeEmergency.id,
        id: activeEmergency.id,
        incident: activeEmergency,
        alert_type: activeEmergency.alert_type,
        alert_level: activeEmergency.alert_level || 'CRITICAL',
        message: activeEmergency.message,
        confidence: activeEmergency.confidence,
        thumbnail_url: activeEmergency.thumbnail_url ?? null,
        video_clip_url: activeEmergency.video_clip_url ?? null,
        is_acknowledged: activeEmergency.is_acknowledged ?? false,
      });
    } else {
      navigation.navigate('Alerts');
    }
  };

  // Mở màn hình chi tiết camera với bảng đàm thoại hai chiều được kích hoạt sẵn.
  const handleMicPress = () => {
    navigation.navigate('CameraDetail', {
      cameraId: effectiveCamera.id,
      cameraName: cameraDisplayName,
      room: effectiveCamera.room || 'Phòng khách',
      streamUrl: effectiveCamera.streamUrl,
      initialPanel: 'talk',
    });
  };

  // Kiểm tra quyền xem camera của tài khoản trước khi mở màn hình xem nhiều camera cùng lúc.
  const handleMultiView = () => {
    // Chặn điều hướng sang chế độ xem nhiều camera và báo lỗi nếu chủ hộ khóa quyền xem camera.
    if (!canViewCamera) {
      Alert.alert('Không có quyền truy cập', 'Chủ hộ đã tắt quyền xem trực tiếp camera đối với tài khoản này.');
      return;
    }
    navigation.navigate('MultiView');
  };

  const [modeToast, setModeToast] = useState<ModeToastState | null>(null);
  const modeToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Hiển thị thông báo toast đổi chế độ trong 2.2 giây và hủy timer cũ để tránh chồng chéo.
  const showModeToast = (toast: ModeToastState) => {
    if (modeToastTimerRef.current) clearTimeout(modeToastTimerRef.current);
    setModeToast(toast);
    modeToastTimerRef.current = setTimeout(() => { setModeToast(null); }, 2200);
  };

  // Dọn dẹp timer ẩn thông báo toast khi màn hình trang chủ bị hủy để tránh rò rỉ bộ nhớ.
  useEffect(() => {
    return () => {
      if (modeToastTimerRef.current) clearTimeout(modeToastTimerRef.current);
    };
  }, []);

  // Kiểm tra quyền chủ hộ, bỏ qua nếu trùng chế độ hiện tại rồi cập nhật UI và toast ngay lập tức.
  const handleSelectHouseMode = (mode: 'AWAY' | 'HOME' | 'DISARM') => {
    if (!isOwnerOrAdmin) return alertMemberRestricted('không được phép thay đổi chế độ an ninh của ngôi nhà.');
    if (house.currentMode === mode) return;

    const prevMode = house.currentMode;
    // Cập nhật UI và phản hồi Toast ngay lập tức (0ms) - không tự động che ống kính camera
    setHouseMode(mode);
    showModeToast(MODE_TOAST_MESSAGES[mode]);

    // Lưu cấu hình chạy ngầm; chỉ hoàn tác & báo lỗi nếu API thất bại
    systemApi.updateMode({ mode, is_camera_privacy: camera.isSleep }).catch((e) => {
      console.warn('API updateMode house mode error:', e);
      setHouseMode(prevMode);
      showModeToast({
        title: 'Không thể lưu chế độ',
        body: 'Kết nối máy chủ bị gián đoạn, đã hoàn tác về chế độ trước đó.',
        tone: 'error',
      });
    });
  };

  // Bật hoặc tắt chế độ riêng tư camera theo kiểu cập nhật lạc quan rồi đồng bộ lên máy chủ.
  const handleTogglePrivacyMode = async () => {
    if (!isOwnerOrAdmin) return alertMemberRestricted('không thể bật/tắt chế độ riêng tư của camera.');
    const cameraId = effectiveCamera.id;
    const next = !effectiveCamera.isSleep;
    useDeviceStore.getState().setCameraStatus(cameraId, { isSleep: next });
    // Bắt lỗi khi đổi chế độ riêng tư camera để hoàn tác trạng thái cũ trên UI và báo người dùng.
    try {
      await cameraApi.setPrivacy(next, cameraId);
      await devicesApi.updateDeviceConfig(cameraId, { is_sleep: next });
    } catch (error) {
      useDeviceStore.getState().setCameraStatus(cameraId, { isSleep: !next });
      Alert.alert('Camera', 'Không thể cập nhật chế độ riêng tư. Vui lòng thử lại.');
      console.warn('Home privacy update failed:', error);
      return;
    }
    Alert.alert(
      next ? 'Đã bật Chế độ riêng tư' : 'Đã mở lại ống kính camera',
      next
        ? `Ống kính ${cameraDisplayName} đã cụp lại và che khung hình. Màn hình đen riêng tư đã được kích hoạt.`
        : `Ống kính ${cameraDisplayName} đã mở lại và tiếp tục phát trực tiếp bình thường.`
    );
  };

  // Bật hoặc tắt giám sát bảo vệ AI của camera tức thì trên UI rồi gửi cấu hình lên server.
  const handleToggleAIProtect = async () => {
    if (!isOwnerOrAdmin) return alertMemberRestricted('không thể thay đổi cài đặt giám sát AI.');
    const cameraId = effectiveCamera.id;
    const next = !effectiveCamera.isAIProtect;
    useDeviceStore.getState().setCameraStatus(cameraId, { isAIProtect: next });
    // Bắt lỗi khi cập nhật cấu hình bảo vệ AI để hoàn tác trạng thái nút gạt và thông báo thử lại.
    try {
      await cameraApi.setFallDetection(next, cameraId);
      await devicesApi.updateDeviceConfig(cameraId, { is_ai_protect: next });
    } catch (error) {
      useDeviceStore.getState().setCameraStatus(cameraId, { isAIProtect: !next });
      Alert.alert('Chăm sóc AI', 'Không thể cập nhật chế độ bảo vệ AI. Vui lòng thử lại.');
      console.warn('Home AI protection update failed:', error);
      return;
    }
    Alert.alert(
      next ? '🛡️ Đã bật giám sát AI thông minh' : '⏸️ Đã tạm dừng tính năng AI',
      next
        ? `Đã kích hoạt tính năng AI cho ${cameraDisplayName}: bật phát hiện té ngã.`
        : `Đã tạm dừng tính năng AI (nhận diện té ngã) cho ${cameraDisplayName}. Camera vẫn có thể phát hình bình thường.`
    );
  };

  const { width: windowWidth } = useWindowDimensions();
  const cardWidth = Math.max(280, windowWidth - 32);
  const [activeCamIndex, setActiveCamIndex] = useState(0);

  const effectiveCameraList = buildEffectiveCameraList(iotDevices, camera);
  const hasValidCamera = effectiveCameraList.length > 0;
  const effectiveCamera = effectiveCameraList[0] || camera;
  const cameraDisplayName = normalizeCameraName(effectiveCamera?.name);
  const isEdgeHubOnline = activeDevice?.is_online ?? true;
  const braceletBattery = currentVitals.bracelet_battery ?? null;
  const acousticStatus = currentVitals.acoustic_status ?? 'Bình thường';
  const isAcousticAlarm = acousticStatus.includes('la hét') || acousticStatus.includes('va đập');
  const isSnoozeActive = Boolean(alarmSnooze?.active);
  const snoozeButtonLabel = formatSnoozeButtonLabel(alarmSnooze, remainingMinutes);

  // Cập nhật phút hiện tại mỗi 30s để widget nhắc uống thuốc tự hiện đúng trước 15 phút
  const [nowMinutes, setNowMinutes] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });
  // Cập nhật số phút hiện tại trong ngày mỗi 30 giây để tính toán hiển thị lịch trình theo giờ.
  useEffect(() => {
    const timer = setInterval(() => {
      const d = new Date();
      setNowMinutes(d.getHours() * 60 + d.getMinutes());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Tìm cữ thuốc đến giờ hoặc sắp tới gần nhất theo phút hiện tại
  const nextMedication = useMemo(
    () => findNextDueMedication(todayReminders?.medications, nowMinutes),
    [todayReminders?.medications, nowMinutes]
  );
  const isMedDone = Boolean(nextMedication?.taken);

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.background }]} edges={['top']}>
      <HomeModeToast modeToast={modeToast} isDarkMode={isDarkMode} colors={colors} />

      {/* 1. Header */}
      <HomeTopHeader
        houseTitle={hasLinkedHouse ? (house?.name || assigned_house || 'Nhà của tôi') : 'Chưa tham gia nhà'}
        isDarkMode={isDarkMode}
        colors={colors}
        unreadCount={unreadCount}
        canManageDevices={canManageDevices}
        onPressHouseTitle={() => (hasLinkedHouse ? navigation.navigate('HouseDetail') : navigation.navigate('Profile'))}
        onToggleTheme={toggleTheme}
        onPressAlerts={() => navigation.navigate('Alerts')}
        onPressDevices={() => navigation.navigate('Devices')}
      />

      <AdminMarqueeBanner targetAudience="caregivers" />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={handleRefreshData} tintColor={Colors.primary} colors={[Colors.primary]} />
        }
      >
        {/* 2. Chế độ an ninh */}
        {hasLinkedHouse && !isUserEmptyMember && (
          <HomeSecurityModesRow
            currentMode={house.currentMode}
            isSnoozeActive={isSnoozeActive}
            snoozeButtonLabel={snoozeButtonLabel}
            isDarkMode={isDarkMode}
            colors={colors}
            onSelectHouseMode={handleSelectHouseMode}
            onPressSnoozeButton={handlePressSnoozeButton}
          />
        )}

        {/* 2.4. Banner Lịch khám Bác sĩ mới */}
        {hasLinkedHouse && pendingAppointmentNotice && (
          <HomeAppointmentBanner
            notice={pendingAppointmentNotice}
            isDarkMode={isDarkMode}
            colors={colors}
            onPress={() => setFamilyAppointmentsModalVisible(true)}
          />
        )}

        {/* 2.5. Banner Cảnh báo Khẩn cấp / Trạng thái ổn định */}
        <HomeStatusBanner
          hasEmergency={hasEmergency}
          activeEmergency={activeEmergency}
          hasLinkedHouse={hasLinkedHouse}
          isUserEmptyMember={isUserEmptyMember}
          isDarkMode={isDarkMode}
          onNavigateToEmergency={handleNavigateToEmergency}
        />

        {isUserEmptyMember ? (
          <HomeEmptyState
            isNewAccount={isNewAccount}
            isMemberInLinkedHouse={isMemberInLinkedHouse}
            canManageDevices={canManageDevices}
            isDarkMode={isDarkMode}
            colors={colors}
            onJoinHouse={() => navigation.navigate('Profile')}
            onAddDevice={() => navigation.navigate('Devices')}
            onRefresh={handleRefreshData}
          />
        ) : (
          <>
            <HomeSosCard onPress={() => navigation.navigate('EmergencySOS')} />

            <HomeCameraSection
              isCameraExplicitlyBlocked={isCameraExplicitlyBlocked}
              hasLinkedHouse={hasLinkedHouse}
              canViewCamera={canViewCamera}
              hasValidCamera={hasValidCamera}
              effectiveCameraList={effectiveCameraList}
              cardWidth={cardWidth}
              activeCamIndex={activeCamIndex}
              setActiveCamIndex={setActiveCamIndex}
              house={house}
              isDarkMode={isDarkMode}
              colors={colors}
              navigation={navigation}
              isOwnerOrAdmin={isOwnerOrAdmin}
              canManageDevices={canManageDevices}
              isMicSpeaking={isMicSpeaking}
              onMultiView={handleMultiView}
              onTogglePrivacyMode={handleTogglePrivacyMode}
              onMicPress={handleMicPress}
              onToggleAIProtect={handleToggleAIProtect}
            />

            {Boolean(nextMedication?.name) && (
              <MedicationReminderWidget
                nextMedication={nextMedication!} isMedDone={isMedDone} setNextMedTaken={setNextMedTaken}
                onConfirmTaken={(medId, timeStr) => { markMedicationTaken(medId, true, timeStr); setNextMedTaken(true); }}
                isDarkMode={isDarkMode} colors={colors} navigation={navigation}
              />
            )}

            {canViewHealth && (
              <HomeVitalsSection
                patientsList={patientsList}
                patientRecord={patientRecord}
                iotDevices={iotDevices}
                currentVitals={currentVitals}
                isEdgeHubOnline={isEdgeHubOnline}
                braceletBattery={braceletBattery}
                isAcousticAlarm={isAcousticAlarm}
                cardWidth={cardWidth}
                isDarkMode={isDarkMode}
                colors={colors}
                navigation={navigation}
              />
            )}
          </>
        )}
      </ScrollView>

      <AlarmSnoozeModal
        visible={snoozeModalVisible} onClose={() => setSnoozeModalVisible(false)} alarmSnooze={alarmSnooze}
        selectedDuration={selectedDuration} setSelectedDuration={setSelectedDuration} selectedMode={selectedMode}
        setSelectedMode={setSelectedMode} syncAllFamily={syncAllFamily} setSyncAllFamily={setSyncAllFamily}
        remainingMinutes={remainingMinutes} isDarkMode={isDarkMode} colors={colors} onConfirm={handleConfirmSnooze}
        onCancel={handleCancelSnooze} isSnoozeActive={isSnoozeActive}
      />

      <FamilyAppointmentsModal
        visible={familyAppointmentsModalVisible}
        patientId={appointmentPatientInfo.id}
        patientName={appointmentPatientInfo.name}
        canManageRecords={isOwnerOrAdmin || Boolean(permissions?.can_manage_records)}
        onClose={() => { setFamilyAppointmentsModalVisible(false); fetchNotifications(); }}
      />
    </SafeAreaView>
  );
}
