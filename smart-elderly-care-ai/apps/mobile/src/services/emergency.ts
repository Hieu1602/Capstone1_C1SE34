/**
 * TỔNG QUAN FILE: Dịch vụ điều phối cuộc gọi khẩn cấp SOS và đường dây nóng hỗ trợ kỹ thuật.
 * - Vai trò: Kiểm tra vai trò bác sĩ (chặn bác sĩ gọi SOS), xin quyền CALL_PHONE trên Android,
 *   thực hiện quay số tự động qua native module hoặc fallback `tel:`, đồng thời báo động hộ gia đình.
 * - Ai gọi / Nơi sử dụng: CriticalEscalationModal, nút SOS khẩn cấp trên Dashboard/Header và nút Hỗ trợ thiết bị.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `launchEmergencyCall()`: bỏ qua nếu là bác sĩ, gửi thông báo SOS tới các thành viên qua `emergencyApi.triggerSOS()`
 *      (fire-and-forget để không làm chậm cuộc gọi) và gọi ngay `dialEmergencyNumber()`.
 *   2. `launchSupportCall()`: ghi nhận yêu cầu hỗ trợ lên backend tối đa 600ms rồi mở trình quay số tới hotline.
 */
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

/** Thông báo giải thích hiển thị khi tài khoản bác sĩ bấm nhầm nút gọi SOS khẩn cấp. */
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
      message: 'SmartCare AI cần quyền gọi điện để tự động liên hệ cấp cứu khi không có ai xác nhận sự cố.',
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
  // Nếu chưa phải tài khoản bác sĩ thì chỉ mở quay số từ nguồn không phải Web/bác sĩ; thoát sớm cho bác sĩ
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
  // Fallback mở ứng dụng gọi điện mặc định của hệ điều hành khi không dùng được native CALL_PHONE
  await Linking.openURL(`tel:${phone}`);
}

/** Kích hoạt cảnh báo SOS tới gia đình và quay số khẩn cấp ngay lập tức. */
export async function launchEmergencyCall() {
  if (isDoctorSession()) return;
  // Gửi push cảnh báo SOS cho các thành viên cùng hộ chạy nền để không làm trễ thao tác quay số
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

  // Bắt đầu quay số ngay lập tức, không chờ API hoàn tất trong tình huống khẩn cấp
  await dialEmergencyNumber(EMERGENCY_TEST_PHONE);
  void notificationRequest;
}

/** Số điện thoại đường dây nóng hỗ trợ kỹ thuật mặc định nếu backend không trả về URI riêng. */
export const SUPPORT_HOTLINE_NUMBER = '0898230852';

/** Gửi yêu cầu hỗ trợ thiết bị tới backend (giới hạn chờ 600ms) và mở trình quay số tới đường dây nóng. */
export async function launchSupportCall(topic = 'Hỗ trợ kết nối camera, vòng tay, hub AI') {
  let dialUri = `tel:${SUPPORT_HOTLINE_NUMBER}`;

  // Ghi nhận ticket hỗ trợ lên server; nếu server trả dial_uri hợp lệ thì dùng số đó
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

  // Chờ tối đa 600ms để không khiến người dùng thấy nút gọi bị đơ khi mạng chậm
  await Promise.race([
    supportRequest,
    new Promise((resolve) => setTimeout(resolve, 600)),
  ]);

  await Linking.openURL(dialUri);
}

