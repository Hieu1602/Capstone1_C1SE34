/**
 * ============================================================================
 * TỆP: notificationService.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Dịch vụ quản lý thông báo đẩy cục bộ (Local Notifications), xin quyền
 *   hệ thống Android/iOS, điều khiển rung thiết bị, phát còi báo động khẩn cấp
 *   (trên Native Android & Web Audio) và khởi chạy Foreground Service chạy nền.
 * - Ai gọi / Nơi sử dụng:
 *   + `App.tsx`: Gọi `init()` và `startBackgroundMonitor()` khi khởi động app.
 *   + `services/api.ts`: Gọi `startBackgroundMonitor()` khi đổi URL server tùy chỉnh.
 *   + `services/websocket.ts` & `services/fcm.ts`: Gọi `triggerEmergencyNotification()`,
 *     `isCriticalAlert()`, `stopEmergencyAlarm()` khi nhận cảnh báo từ WebSocket / FCM.
 *   + `store/useAuthStore.ts`: Kích hoạt theo dõi nền khi đăng nhập và tắt khi đăng xuất.
 *   + `store/useAlertStore.ts` & `store/usePatientStore.ts`: Tắt còi khi xác nhận xử lý
 *     hoặc phát thông báo nhẹ qua `showTingTingNotification()`.
 *   + `components/CriticalEscalationModal.tsx`, `AlertsListScreen.tsx`, `IncidentDetailScreen.tsx`:
 *     Gọi `stopEmergencyAlarm()` khi người dùng tắt báo động hoặc bấm "Đã xử lý".
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `init()`: Xin quyền `POST_NOTIFICATIONS` (Android 13+) hoặc quyền iOS, đồng thời
 *      nhắc mở Cài đặt nếu thông báo hệ thống đang bị tắt.
 *   2. `triggerEmergencyNotification(payload)`: Kiểm tra chống trùng lặp sự cố theo
 *      `incident_id` (`_tryClaimIncident`) -> phân loại khẩn cấp hay thường (`isCriticalAlert`).
 *   3. Nếu khẩn cấp: rung mạnh lặp lại + hú còi Native Android (tự quay số sau 30s) hoặc Web Siren.
 *      Nếu bình thường: rung nhẹ 1 nhịp + phát tiếng "ting ting" qua Native / `expo-notifications` / Web.
 *   4. `stopEmergencyAlarm()`: Ngắt rung và tắt còi báo động ngay lập tức trên cả Mobile và Web.
 * ============================================================================
 */

// notificationService.ts
// Quản lý thông báo đẩy cục bộ (Local Notifications), quyền hệ thống và rung thiết bị khi có thông báo bác sĩ / khẩn cấp
// Hỗ trợ hiển thị trực tiếp trên thanh thông báo (Notification Drawer / Status Bar) của điện thoại Android & iOS

import { Platform, NativeModules, Vibration, PermissionsAndroid, Alert, Linking } from 'react-native';
import { isDoctorSession } from './emergency';
import { isMildHeartRateAlert } from '../features/alerts/utils/vitalAlertTitle';

/** Module native viết bằng Java/Kotlin (Android) để phát còi báo động, kiểm tra quyền và chạy service nền. */
const { NativeNotificationModule } = NativeModules;

/**
 * Cấu trúc dữ liệu đầu vào khi yêu cầu hiển thị một thông báo cục bộ.
 */
export interface NotificationPayload {
  /** Tiêu đề hiển thị đậm trên thanh thông báo hệ thống. */
  title: string;
  /** Nội dung chi tiết mô tả cảnh báo hoặc nhắc nhở. */
  body: string;
  /** Dữ liệu đính kèm (ví dụ: `incident_id`, `alert_type`, `alert_level`, `appointment_id`) để phân loại và chống lặp. */
  data?: Record<string, any>;
}

/**
 * Khóa của một cữ thuốc (`med:bệnh nhân:ngày:HH:MM:giai đoạn`), giống nhau dù báo đến từ WebSocket, FCM hay app tự nhắc,
 * để mỗi cữ chỉ hiện một thông báo. Trả `''` nếu không phải nhắc thuốc.
 */
export function medicationSlotKey({ title, body, data }: NotificationPayload, now = new Date()): string {
  if (String(data?.alert_type || data?.type || '') !== 'MEDICATION_REMINDER') return '';
  const time = `${title} ${body}`.match(/\b\d{1,2}:\d{2}\b/)?.[0];
  if (!time) return '';
  const stage = /Sắp đến giờ/.test(title) ? 'PRE' : /Nhắc lại/.test(title) ? 'REPEAT' : 'DUE';
  return `med:${data?.patient_id || ''}:${now.toDateString()}:${time.padStart(5, '0')}:${stage}`;
}

/**
 * Lớp dịch vụ đơn (Singleton) phụ trách toàn bộ thông báo cục bộ, quyền hệ thống,
 * chuông/còi báo động và dịch vụ chạy nền theo dõi cảnh báo.
 */
// Dịch vụ quản lý thông báo cục bộ, quyền hệ thống và còi báo động
class NotificationService {
  /** Cờ đánh dấu dịch vụ đã chạy `init()` hay chưa nhằm tránh xin quyền trùng lặp. */
  private isInitialized = false;
  /** Tập hợp ID sự cố đã thông báo gần đây (tối đa 200 ID) để chống bắn thông báo trùng lặp. */
  private notifiedIncidentIds: Set<string> = new Set();
  /** Đối tượng Web AudioContext dùng để tổng hợp âm thanh còi/chuông báo khi chạy trên trình duyệt Web. */
  private webAudioCtx: any = null;
  /** ID timer `setInterval` điều khiển nhịp phát còi báo động liên tục trên Web. */
  private webAlarmTimer: any = null;
  /** ID timer `setInterval` điều khiển nhịp rung lặp lại trên trình duyệt di động. */
  private webVibTimer: any = null;
  /** Cờ trạng thái cho biết còi báo động trên Web có đang phát hay không. */
  private webIsAlarmPlaying = false;

  /**
   * Khởi tạo mới hoặc khôi phục `AudioContext` trên trình duyệt Web để phát còi báo động / chuông nhẹ.
   * Trả về `null` nếu đang chạy ngoài môi trường trình duyệt hoặc trình duyệt không hỗ trợ Web Audio API.
   */
  // Khởi tạo hoặc khôi phục Web AudioContext để phát âm thanh trên web
  private _getAudioContext(): any {
    // Trả về null để tránh lỗi truy cập đối tượng window khi chạy ngoài môi trường trình duyệt web
    if (typeof window === 'undefined') return null;
    const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
    // Bỏ qua việc tạo bộ phát âm thanh khi trình duyệt không hỗ trợ Web Audio API
    if (!AudioCtx) return null;
    if (!this.webAudioCtx || this.webAudioCtx.state === 'closed') {
      this.webAudioCtx = new AudioCtx();
    }
    if (this.webAudioCtx.state === 'suspended') {
      this.webAudioCtx.resume().catch(() => {});
    }
    return this.webAudioCtx;
  }

  /**
   * Kích hoạt đồng thời hai hiệu ứng khẩn cấp trên Web:
   * (1) Rung lặp lại qua `navigator.vibrate` (trên trình duyệt Android) và
   * (2) Tiếng còi hú luân phiên hai tần số 960Hz / 720Hz qua Web Audio API.
   */
  // Gọi navigator.vibrate an toàn trên Web, bỏ qua trước khi người dùng tương tác để tránh Chrome [Intervention]
  private _vibrateWeb(pattern: number | number[]): void {
    if (typeof window === 'undefined' || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
      return;
    }
    const activation = (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation;
    if (activation && !activation.hasBeenActive) {
      return;
    }
    try {
      navigator.vibrate(pattern);
    } catch (_) {}
  }

  // Kích hoạt rung liên tục và phát còi báo động trên trình duyệt web
  private _startWebAlarm(): void {
    if (typeof window === 'undefined') return;
    this._stopWebAlarm();
    this.webIsAlarmPlaying = true;

    // 1. Rung lặp lại liên tục trên Web Mobile (Chrome / Firefox Android)
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      this._vibrateWeb([0, 1000, 400, 1000, 400, 1000, 800]);
      this.webVibTimer = setInterval(() => {
        if (this.webIsAlarmPlaying) {
          this._vibrateWeb([0, 1000, 400, 1000, 400, 1000, 800]);
        }
      }, 4600);
    }

    // 2. Chuông còi hú báo động liên tục (Web Audio Siren) — bọc try/catch tránh lỗi autoplay policy của trình duyệt
    try {
      const ctx = this._getAudioContext();
      if (!ctx) return;

      let isHigh = true;
      // Phát một nhịp còi báo động luân phiên hai tần số bằng Web Audio khi cờ báo động đang bật
      const playBeep = () => {
        if (!this.webIsAlarmPlaying) return;
        // Tạo dao động sóng răng cưa phát âm thanh còi báo động trên web và bỏ qua lỗi AudioContext
        try {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(isHigh ? 960 : 720, ctx.currentTime);
          gain.gain.setValueAtTime(0.35, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.35);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.35);
          isHigh = !isHigh;
        } catch (_) {}
      };

      playBeep();
      this.webAlarmTimer = setInterval(playBeep, 380);
    } catch (_) {}
  }

  /**
   * Phát một tiếng chuông "ting" nhẹ nhàng (sóng sine 1150Hz trong 0.28s) trên Web
   * dành cho các thông báo không khẩn cấp (lịch khám, nhắc thuốc, gia đình).
   */
  // Phát âm thanh chuông báo nhẹ một lần bằng Web Audio API
  private _playWebChime(): void {
    if (typeof window === 'undefined') return;
    // Phát âm thanh chuông báo nhẹ một nhịp bằng sóng sine trên web và bỏ qua nếu trình duyệt chặn
    try {
      const ctx = this._getAudioContext();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1150, ctx.currentTime);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.28);
    } catch (_) {}
  }

  /**
   * Dừng ngay lập tức cả tiếng còi Web Audio lẫn các timer rung đang chạy trên trình duyệt Web.
   */
  // Dừng ngay còi báo động âm thanh và rung trên trình duyệt web
  private _stopWebAlarm(): void {
    this.webIsAlarmPlaying = false;
    if (this.webAlarmTimer) {
      clearInterval(this.webAlarmTimer);
      this.webAlarmTimer = null;
    }
    if (this.webVibTimer) {
      clearInterval(this.webVibTimer);
      this.webVibTimer = null;
    }
    this._vibrateWeb(0);
  }

  /**
   * Khởi tạo dịch vụ thông báo khi mở app: xin quyền hiển thị thông báo trên Android 13+ / iOS
   * và nhắc người dùng bật lại quyền trong Cài đặt hệ thống nếu đang bị tắt.
   */
  // Khởi tạo dịch vụ và xin quyền thông báo trên Android hoặc iOS
  async init(): Promise<void> {
    if (this.isInitialized) return;

    if (Platform.OS === 'android') {
      await this.requestNotificationPermission();
      await this.checkAndPromptNotificationPermission();
    } else if (Platform.OS === 'ios') {
      // Xin quyền hiển thị cảnh báo, huy hiệu và âm thanh trên iOS qua expo-notifications, fallback im lặng khi lỗi
      try {
        const Notifications = require('expo-notifications');
        await Notifications.requestPermissionsAsync({
          ios: {
            allowAlert: true,
            allowBadge: true,
            allowSound: true,
          },
        });
      } catch (e) {
        // Fallback im lặng nếu expo-notifications chưa cấu hình
      }
    }

    this.isInitialized = true;
  }

  /**
   * Yêu cầu quyền gửi thông báo lên thanh thông báo hệ thống (bắt buộc từ Android 13+)
   */
  async requestNotificationPermission(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;

    // Kiểm tra và xin quyền thông báo POST_NOTIFICATIONS trên Android 13 trở lên, trả về false nếu lỗi
    try {
      // Android 13+ (API level 33+) yêu cầu xin quyền runtime POST_NOTIFICATIONS
      if (Platform.Version >= 33) {
        const hasPermission = await PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
        );
        // Hiển thị hộp thoại xin quyền POST_NOTIFICATIONS trên Android khi ứng dụng chưa được cấp quyền thông báo
        if (!hasPermission) {
          const status = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
            {
              title: 'Cấp quyền thông báo',
              message:
                'SmartCare AI cần quyền gửi thông báo để hiển thị các cảnh báo sức khỏe khẩn cấp, nhắc nhở lịch khám bác sĩ trên thanh thông báo của điện thoại.',
              buttonPositive: 'Cho phép',
              buttonNegative: 'Để sau',
            }
          );
          const granted = status === PermissionsAndroid.RESULTS.GRANTED;
          console.log('[NotificationService] Kết quả cấp quyền POST_NOTIFICATIONS:', status);
          return granted;
        }
        return true;
      }
      return true;
    } catch (err) {
      console.warn('[NotificationService] Lỗi khi kiểm tra/xin quyền thông báo Android:', err);
      return false;
    }
  }

  /**
   * Kiểm tra xem thông báo hệ thống có bị TẮT trong Cài đặt Android không.
   * Nếu bị tắt, hiển thị hướng dẫn mở cài đặt để bật ngay.
   */
  async checkAndPromptNotificationPermission(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    // Kiểm tra trạng thái bật thông báo hệ thống Android và nhắc người dùng mở cài đặt nếu đang bị tắt
    try {
      if (NativeNotificationModule?.areNotificationsEnabled) {
        const enabled = await NativeNotificationModule.areNotificationsEnabled();
        // Cảnh báo người dùng khi quyền thông báo hệ thống bị tắt và điều hướng thẳng tới màn hình cài đặt
        if (!enabled) {
          Alert.alert(
            '⚠️ Bật thông báo khẩn cấp',
            'Ứng dụng đang bị TẮT quyền thông báo trong Cài đặt hệ thống của điện thoại. Để nhận chuông báo, rung khẩn cấp và thông báo trên thanh kéo xuống khi nhịp tim bất thường hoặc té ngã, vui lòng chọn "Cài đặt ngay" và bật "Cho phép thông báo".',
            [
              { text: 'Để sau', style: 'cancel' },
              {
                text: 'Cài đặt ngay',
                onPress: () => {
                  if (NativeNotificationModule?.openNotificationSettings) {
                    NativeNotificationModule.openNotificationSettings();
                  } else {
                    Linking.openSettings();
                  }
                },
              },
            ]
          );
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Khởi chạy Android Foreground Service chạy nền kết nối tới `serverUrl` (kèm JWT `accessToken`)
   * để vẫn nhận được cảnh báo khẩn cấp ngay cả khi người dùng đóng ứng dụng.
   */
  // Khởi chạy dịch vụ chạy nền Android theo dõi cảnh báo từ máy chủ
  startBackgroundMonitor(serverUrl: string): void {
    // Chỉ kích hoạt dịch vụ theo dõi chạy nền khi ứng dụng đang chạy trên Android có native module
    if (Platform.OS === 'android' && NativeNotificationModule) {
      // Lấy access token và vai trò hiện tại để khởi chạy Android Foreground Service theo dõi cảnh báo, bắt lỗi nếu thất bại
      try {
        const { useAuthStore } = require('../store/useAuthStore');
        const token = useAuthStore.getState().accessToken || '';
        const isDoctor = isDoctorSession();
        // Ưu tiên khởi chạy service kèm cấu hình vai trò bác sĩ/gia đình để chỉ báo động ở máy gia đình
        if (NativeNotificationModule.startBackgroundMonitorWithConfig) {
          NativeNotificationModule.startBackgroundMonitorWithConfig(serverUrl, token, isDoctor);
        } else if (NativeNotificationModule.startBackgroundMonitorWithToken) {
          NativeNotificationModule.startBackgroundMonitorWithToken(serverUrl, token);
        } else if (NativeNotificationModule.startBackgroundMonitor) {
          NativeNotificationModule.startBackgroundMonitor(serverUrl);
        }
        console.log('[NotificationService] Đã kích hoạt Android Foreground Service tới server:', serverUrl, { isDoctor });
      } catch (err) {
        console.warn('[NotificationService] Lỗi kích hoạt Background Service:', err);
      }
    }
  }

  /**
   * Đồng bộ trạng thái tài khoản Bác sĩ xuống Native Android để tắt mọi báo động khẩn cấp trên máy bác sĩ.
   */
  setBackgroundDoctorMode(isDoctor: boolean): void {
    if (Platform.OS === 'android' && NativeNotificationModule?.setBackgroundDoctorMode) {
      try {
        NativeNotificationModule.setBackgroundDoctorMode(Boolean(isDoctor));
      } catch (err) {
        console.warn('[NotificationService] Lỗi đồng bộ chế độ bác sĩ xuống Native:', err);
      }
    }
  }

  /**
   * Dừng Android Foreground Service theo dõi nền (thường gọi khi người dùng đăng xuất tài khoản).
   */
  // Dừng dịch vụ chạy nền theo dõi cảnh báo trên Android
  stopBackgroundMonitor(): void {
    if (Platform.OS === 'android' && NativeNotificationModule?.stopBackgroundMonitor) {
      // Gửi lệnh dừng dịch vụ chạy nền Android và ghi cảnh báo nếu module native gặp lỗi khi tắt
      try {
        NativeNotificationModule.stopBackgroundMonitor();
      } catch (err) {
        console.warn('[NotificationService] Lỗi dừng Background Service:', err);
      }
    }
  }

  /**
   * Phân loại sự cố: Trả về true nếu là CẢNH BÁO nguy hiểm khẩn cấp (té ngã, nhịp tim nguy kịch, SpO2 tụt, SOS, v.v.)
   * Trả về false nếu là THÔNG BÁO thường (lịch khám, đơn thuốc, cập nhật bệnh án, gia đình, pin, thông báo hệ thống) -> chỉ lên thanh thông báo Android kèm tiếng "ting ting".
   */
  isCriticalAlert(payload: NotificationPayload): boolean {
    // Tài khoản bác sĩ chỉ nhận thông báo thường (ting ting), tuyệt đối không báo động / hú còi / tự gọi thay gia đình
    if (isDoctorSession()) {
      return false;
    }

    const { title, data } = payload;
    const alertType = String(data?.alert_type || data?.type || '').toUpperCase();
    const alertLevel = String(data?.alert_level || data?.level || '').toUpperCase();

    // Té ngã mức HIGH (nằm sàn 10-14 giây): chỉ kêu ting ting, không hú còi gắt
    if ((alertType === 'FALL_DETECTED' || alertType === 'AI_FALL_DETECTED') && alertLevel && alertLevel !== 'CRITICAL') {
      return false;
    }

    if (isMildHeartRateAlert(alertType, alertLevel)) return false;

    // 1. Danh sách thông báo bình thường chắc chắn chỉ kêu "ting ting" nhẹ trên thanh thông báo Android (không hú còi báo động)
    const normalTypes = [
      'APPOINTMENT_SCHEDULED',
      'APPOINTMENT_REQUESTED',
      'APPOINTMENT_CONFIRMED',
      'APPOINTMENT_CANCELLED',
      'APPOINTMENT_RESCHEDULED',
      'APPOINTMENT_COMPLETED',
      'APPOINTMENT_DELETED',
      'MEDICAL_RECORD_UPDATED',
      'PRESCRIPTION_CREATED',
      'PRESCRIPTION_UPDATED',
      'PRESCRIPTION_DELETED',
      'MEDICATION_REMINDER',
      'HYDRATION_REMINDER',
      'DEVICE_CONFIG_UPDATED',
      'HOUSE_INVITE_PENDING',
      'HOUSE_JOIN_REQUEST',
      'HOUSE_MEMBER_ADDED',
      'MEMBER_ADDED',
      'HOUSE_MEMBER_REMOVED',
      'HOUSE_JOIN_APPROVED',
      'HOUSE_JOIN_REJECTED',
      'HOUSE_INVITE_REJECTED',
      'SYSTEM_NOTIFICATION',
      'INFO',
      'SYSTEM_MAINTENANCE',
      'HEALTH_TIP',
      'FEATURE_UPDATE',
      'LOW_BATTERY',
      'DEVICE_BATTERY_DEAD',
      'DEVICE_OFFLINE',
      'DEVICE_DISCONNECTED',
      'DEVICE_ONLINE',
      'ELDERLY_OUT_OF_VIEW',
      'STRANGER_DETECTED',
      'HELP_CALL_CHECK',
    ];

    if (normalTypes.includes(alertType) || alertType.startsWith('APPOINTMENT_') || alertType.startsWith('HOUSE_') || alertType.startsWith('PRESCRIPTION_')) {
      return false;
    }

    // 2. Danh sách các cảnh báo sức khỏe / sự cố nguy hiểm thực sự -> Phát chuông báo động kêu to & rung mạnh
    const emergencyTypes = [
      'FALL_DETECTED',
      'AI_FALL_DETECTED',
      'CRITICAL_TRIAD',
      'CARDIO_COLLAPSE',
      'HIGH_HEART_RATE',
      'LOW_HEART_RATE',
      'SUDDEN_HR_SPIKE',
      'SUDDEN_HR_DROP',
      'ARRHYTHMIA_RECURRENT',
      'ARRHYTHMIA_SUSPECT',
      'LOW_SPO2',
      'EXERTION_HYPOXIA',
      'HIGH_FEVER',
      'FEVER_TACHYCARDIA',
      'ACOUSTIC_DISTRESS',
      'SOS_EMERGENCY',
      'EMERGENCY_SOS',
      'OUT_OF_RANGE_NO_PHONE',
      'EMERGENCY',
    ];

    if (emergencyTypes.includes(alertType)) {
      return true;
    }

    // 3. Fallback kiểm tra tiêu đề có chứa các biểu tượng hoặc từ khóa cảnh báo nguy hiểm
    return (
      title.includes('🚨') ||
      title.includes('💓') ||
      title.includes('KHẨN CẤP') ||
      title.includes('BÁO ĐỘNG') ||
      title.includes('NGUY CẤP') ||
      title.includes('TÉ NGÃ')
    );
  }

  /**
   * Hiển thị thông báo thường lên thanh thông báo Android kèm tiếng "ting ting" nhẹ nhàng (không hú còi báo động).
   */
  async showTingTingNotification(title: string, body: string, data?: Record<string, any>): Promise<void> {
    return this.triggerEmergencyNotification({
      title,
      body,
      data: { ...(data || {}), alert_type: data?.alert_type || data?.type || 'INFO' },
    });
  }

  /**
   * Cơ chế chống trùng lặp (Deduplication) theo `incidentId`:
   * Kiểm tra ở cả bộ nhớ JS (`notifiedIncidentIds`, giới hạn 200 phần tử) lẫn tầng Native Android
   * để một sự cố nhận đồng thời qua WebSocket, FCM và Foreground Service chỉ thông báo 1 lần.
   */
  // Kiểm tra và đánh dấu sự cố đã thông báo để tránh lặp
  private async _tryClaimIncident(incidentId: string): Promise<boolean> {
    const cleanId = incidentId.trim();
    if (!cleanId) return true;
    if (this.notifiedIncidentIds.has(cleanId)) {
      return false;
    }
    this.notifiedIncidentIds.add(cleanId);
    // Giới hạn kích thước Set tối đa 200 ID (xóa phần tử cũ nhất theo thứ tự chèn) để tránh phình RAM
    if (this.notifiedIncidentIds.size > 200) {
      const oldest = this.notifiedIncidentIds.values().next().value;
      if (oldest !== undefined) {
        this.notifiedIncidentIds.delete(oldest);
      }
    }
    if (Platform.OS === 'android' && NativeNotificationModule?.tryClaimIncidentNotification) {
      // Xác nhận quyền thông báo sự cố ở tầng native để chống trùng lặp, bỏ qua nếu module native lỗi
      try {
        const claimed = await NativeNotificationModule.tryClaimIncidentNotification(cleanId);
        if (!claimed) {
          return false;
        }
      } catch (err) {
        console.warn('[NotificationService] tryClaimIncidentNotification failed:', err);
      }
    }
    return true;
  }

  /**
   * Bắn thông báo đẩy lên thanh thông báo hệ thống của điện thoại (Notification Tray / Status Bar).
   * Tự động chọn mức độ phản hồi (hú còi + rung liên tục vs. ting ting + rung nhẹ) và cơ chế fallback đa nền tảng:
   * Android NativeNotificationModule -> `expo-notifications` -> Browser Web Notification + Web Audio.
   */
  async triggerEmergencyNotification(payload: NotificationPayload): Promise<void> {
    const { title, body, data } = payload;
    const incidentId = String(data?.incident_id || data?.id || '').trim();
    // Té ngã báo hai lần có chủ ý (HIGH ở giây 10, CRITICAL ở giây 15) nên mức HIGH dùng khóa riêng (khớp `claimKey` ở Kotlin).
    const level = String(data?.alert_level || '').toUpperCase();
    const isHighFall = String(data?.alert_type || '').includes('FALL_DETECTED') && level !== '' && level !== 'CRITICAL';
    const claimKey = incidentId && isHighFall ? `${incidentId}:HIGH` : incidentId;
    if (claimKey) {
      const canNotify = await this._tryClaimIncident(claimKey);
      if (!canNotify) {
        console.log('[NotificationService] Bỏ qua thông báo trùng lặp cho incident:', incidentId);
        return;
      }
    }
    const slotKey = medicationSlotKey(payload);
    if (slotKey && !(await this._tryClaimIncident(slotKey))) return;
    const isCritical = this.isCriticalAlert(payload);

    if (Platform.OS !== 'web') {
      // 1. Chỉ rung liên tục và rung mạnh đối với BÁO ĐỘNG NGUY HIỂM KHẨN CẤP
      // Đối với thông báo thường (lịch khám, tin nhắn): chỉ rung nhẹ 1 nhịp ngắn (haptic feedback)
      try {
        if (isCritical) {
          Vibration.vibrate([0, 1000, 400, 1000, 400, 1000, 800], true);
        } else {
          Vibration.vibrate([0, 150], false);
        }
      } catch (vibErr) {
        console.warn('[NotificationService] Lỗi rung thiết bị:', vibErr);
      }

      // 2. Bắn thông báo lên thanh trạng thái qua NativeNotificationModule
      if (Platform.OS === 'android' && NativeNotificationModule) {
        // Phát còi báo động khẩn cấp kèm tự động gọi sau 30 giây hoặc hiện thông báo thường qua native Android
        try {
          if (isCritical) {
            // Báo động nguy hiểm: Hú chuông báo động, rung liên tục, tự động gọi nếu không ai tắt chuông.
            // Té ngã: trễ hơn Modal 2s để khi app đang mở thì Modal gọi trước và hủy bộ hẹn giờ này.
            const callAfter = String(data?.alert_type || '').includes('FALL_DETECTED') ? Number(data?.escalation_seconds || 15) + 2 : 45;
            const phone = '0898230852';
            if (NativeNotificationModule.triggerEmergencyAlarmWithConfig) {
              NativeNotificationModule.triggerEmergencyAlarmWithConfig(title, body, true, phone, callAfter);
            } else {
              NativeNotificationModule.triggerEmergencyAlarm(title, body, true);
            }
          } else {
            // Thông báo thông thường (Lịch khám, Tin nhắn): Chỉ phát tiếng ting ting nhẹ nhàng, không hú còi
            NativeNotificationModule.showNotification(title, body);
          }
          console.log('[NotificationService] Đã gửi thông báo qua NativeNotificationModule:', title, { isCritical });
          return;
        } catch (nativeErr) {
          console.warn('[NotificationService] NativeNotificationModule failed:', nativeErr);
        }
      }

      // 3. Fallback qua expo-notifications nếu không có NativeNotificationModule (ví dụ iOS hoặc Expo Go)
      try {
        const Notifications = require('expo-notifications');
        Notifications.setNotificationHandler({
          handleNotification: async () => ({
            shouldShowAlert: true,
            shouldPlaySound: true,
            shouldSetBadge: true,
          }),
        });

        await Notifications.scheduleNotificationAsync({
          content: {
            title,
            body,
            data: data || {},
            sound: true,
            priority: Notifications.AndroidNotificationPriority?.MAX ?? 'max',
          },
          trigger: null,
        });
        return;
      } catch (e) {
        // Fallback im lặng nếu expo-notifications chưa được cấu hình
      }
    }

    // 4. Web hoặc fallback: Hiển thị browser notification & kích hoạt chuông/rung Web
    if (typeof window !== 'undefined') {
      if ('Notification' in window) {
        // Cùng `tag` thì trình duyệt chỉ giữ một thông báo dù đang mở nhiều tab.
        const options = { body, icon: '/favicon.png', ...(slotKey || claimKey ? { tag: slotKey || claimKey } : {}) };
        if (Notification.permission === 'granted') {
          new Notification(title, options);
        } else if (Notification.permission !== 'denied') {
          Notification.requestPermission().then((permission) => {
            if (permission === 'granted') {
              new Notification(title, options);
            }
          });
        }
      }

      // Kích hoạt chuông còi & rung liên tục trên Web
      if (isCritical) {
        this._startWebAlarm();
      } else {
        this._playWebChime();
        this._vibrateWeb([0, 150]);
      }
    }
  }

  /**
   * Dừng chuông báo động và ngắt rung liên tục lập tức (0ms)
   */
  stopEmergencyAlarm(): void {
    if (Platform.OS !== 'web') {
      // Hủy ngay chế độ rung đang chạy trên thiết bị di động và ghi cảnh báo nếu thao tác thất bại
      try {
        Vibration.cancel();
      } catch (e) {
        console.warn('[NotificationService] Lỗi huỷ rung:', e);
      }
      if (Platform.OS === 'android' && NativeNotificationModule?.stopAlarm) {
        // Tắt ngay chuông báo động trên module native Android và ghi cảnh báo nếu xảy ra ngoại lệ
        try {
          NativeNotificationModule.stopAlarm();
        } catch (e) {
          console.warn('[NotificationService] Native stopAlarm error:', e);
        }
      }
    }

    // Web: Ngắt còi hú và dừng rung tức thì (0ms)
    this._stopWebAlarm();
  }
}

/**
 * Instance singleton quản lý thông báo và chuông báo động trên toàn ứng dụng.
 */
export const notificationService = new NotificationService();
