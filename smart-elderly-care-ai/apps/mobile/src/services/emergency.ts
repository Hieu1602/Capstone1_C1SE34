// Quản lý gọi cấp cứu SOS, xin quyền gọi điện Android, chặn bác sĩ gọi SOS và mở đường dây nóng hỗ trợ
import { Linking, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { emergencyApi } from './api';
import { useAuthStore } from '../store/useAuthStore';

/**
 * Bác sĩ quản lý rất nhiều bệnh nhân -> KHÔNG được gọi SOS / tự động gọi cấp cứu.
 * Việc gọi cấp cứu do người nhà / người chăm sóc tại chỗ thực hiện.
 */
export function isDoctorSession(): boolean {
  const { viewRole, role } = useAuthStore.getState();
  return viewRole === 'DOCTOR' || String(role || '').toLowerCase() === 'doctor';
}

export const DOCTOR_SOS_BLOCKED_MESSAGE =
  'Tài khoản bác sĩ không dùng chức năng gọi SOS. Việc gọi cấp cứu do người nhà hoặc người chăm sóc tại chỗ thực hiện.';

// Số điện thoại dùng cho Test Mode khi gọi khẩn cấp SOS (UI vẫn hiển thị 115)
export const EMERGENCY_TEST_PHONE = '0898230852';

/** Xin quyền CALL_PHONE trên Android để tự động gọi trực tiếp (ACTION_CALL) khi hết đếm ngược SOS. */
export async function requestEmergencyCallPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  // Kiểm tra và xin quyền CALL_PHONE trên Android để gọi khẩn cấp, trả về false nếu từ chối hoặc lỗi
  try {
    const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CALL_PHONE);
    if (already) return true;
    const status = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CALL_PHONE, {
      title: 'Quyền gọi khẩn cấp tự động',
      message: 'SmartCare AI cần quyền gọi điện để tự động liên hệ cấp cứu khi hết thời gian chờ 45s.',
      buttonPositive: 'Cho phép',
      buttonNegative: 'Từ chối',
    });
    return status === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/**
 * Thực hiện gọi khẩn cấp: trên Android APK ưu tiên Native ACTION_CALL (tự bấm gọi luôn),
 * fallback sang Linking.openURL('tel:...') trên Web / iOS / Expo Go.
 */
export async function dialEmergencyNumber(phone = EMERGENCY_TEST_PHONE): Promise<void> {
  if (isDoctorSession()) {
    console.warn('[EmergencySOS] Bỏ qua gọi khẩn cấp trên tài khoản bác sĩ.');
    return;
  }
  if (Platform.OS === 'android' && NativeModules.NativeNotificationModule?.placeEmergencyCall) {
    // Thử gọi khẩn cấp trực tiếp qua module native Android và fallback sang Linking mở trình quay số khi lỗi
    try {
      await requestEmergencyCallPermission();
      const mode = await NativeModules.NativeNotificationModule.placeEmergencyCall(phone);
      if (mode === 'CALLED' || mode === 'DIALED') {
        return;
      }
    } catch (err) {
      console.warn('[EmergencySOS] Native placeEmergencyCall failed, falling back to Linking:', err);
    }
  }
  await Linking.openURL(`tel:${phone}`);
}

// Kích hoạt cảnh báo SOS tới gia đình và thực hiện cuộc gọi khẩn cấp.
export async function launchEmergencyCall() {
  if (isDoctorSession()) return;
  const notificationRequest = emergencyApi.triggerSOS().then(
    ({ data }) => {
      if (data?.notification_sent === 0 || data?.notification_failed > 0) {
        console.warn('[EmergencySOS] Household notification delivery was incomplete:', data);
      }
    },
    (error) => {
      console.warn('[EmergencySOS] Could not notify household through backend:', error);
    },
  );

  // Start dialing immediately; do not wait for the backend in an emergency.
  await dialEmergencyNumber(EMERGENCY_TEST_PHONE);
  void notificationRequest;
}

export const SUPPORT_HOTLINE_NUMBER = '0898230852';

// Gửi yêu cầu hỗ trợ thiết bị tới backend và gọi đường dây nóng hỗ trợ.
export async function launchSupportCall(topic = 'Hỗ trợ kết nối camera, vòng tay, hub AI') {
  let dialUri = `tel:${SUPPORT_HOTLINE_NUMBER}`;

  const supportRequest = emergencyApi.requestSupportCall({ topic }).then(
    ({ data }) => {
      if (typeof data?.dial_uri === 'string' && data.dial_uri.startsWith('tel:')) {
        dialUri = data.dial_uri;
      }
    },
    (error) => {
      console.warn('[SupportHotline] Could not log support call through backend:', error);
    },
  );

  await Promise.race([
    supportRequest,
    new Promise((resolve) => setTimeout(resolve, 600)),
  ]);

  await Linking.openURL(dialUri);
}

