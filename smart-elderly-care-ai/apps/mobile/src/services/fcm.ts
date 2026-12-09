/**
 * TỔNG QUAN FILE: Dịch vụ quản lý Firebase Cloud Messaging (FCM) cho thông báo đẩy trên thiết bị di động.
 * - Vai trò: Xin quyền push notification, đăng ký & làm mới FCM token lên backend, đồng bộ token sau đăng nhập,
 *   lắng nghe thông báo ở foreground/background/quit state và kích hoạt báo động khi có sự cố nghiêm trọng.
 * - Ai gọi / Nơi sử dụng: `App.tsx` gọi `fcmService.initialize()` khi khởi động và `fcmService.syncTokenOnLogin()`
 *   sau khi người dùng đăng nhập thành công.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Tự nhận diện môi trường Expo Go / Web / thiếu native `RNFBAppModule` để bỏ qua an toàn thay vì crash.
 *   2. Khi nhận tin nhắn ở foreground: cập nhật ngưỡng sinh hiệu nếu là `DEVICE_CONFIG_UPDATED`, bắn thông báo
 *      ra drawer qua `notificationService`, và nếu là cảnh báo khẩn cấp thì rung + hiện hộp thoại tắt chuông.
 */
// fcm.ts
// Firebase Cloud Messaging – xử lý push notification khẩn cấp
// Hiển thị trực tiếp lên thanh thông báo hệ thống (Notification Drawer) và còi hú ghi đè chế độ im lặng trên Android / iOS

import { NativeModules, Platform, Vibration } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { LocalizedAlert } from '../i18n/LocalizedComponents';
import { notificationService } from './notificationService';
import { usersApi } from './api';
import { useHealthStore } from '../store/useHealthStore';

/** Phân cấp mức độ nghiêm trọng của thông báo đẩy nhận từ FCM. */
type AlertLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

// Kiểm tra môi trường Expo Go hoặc thiếu Native Module Firebase để chỉ kích hoạt FCM trên bản build native thực
const hasNativeFirebase = Boolean(NativeModules && NativeModules.RNFBAppModule);
const isExpoGo =
  Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
  (Constants as any).appOwnership === 'expo' ||
  !hasNativeFirebase;

let messaging: any = null;
if (Platform.OS !== 'web' && hasNativeFirebase && !isExpoGo) {
  // Nạp động thư viện Firebase Messaging và bỏ qua an toàn nếu thiết bị không có native module
  try {
    messaging = require('@react-native-firebase/messaging').default;
  } catch (e) {
    console.warn('[FCM] Native Firebase Messaging not available:', e);
  }
}

// Lớp khởi tạo và xử lý thông báo đẩy Firebase Cloud Messaging trên thiết bị.
class FCMService {
  // Hàm hủy đăng ký listener `onMessage` khi dọn dẹp service
  private unsubscribeForeground: (() => void) | null = null;

  // ------------------------------------------------------------------
  // Initialization - Khởi tạo toàn bộ luồng FCM khi mở ứng dụng
  // ------------------------------------------------------------------

  /** Khởi tạo FCM: xin quyền, đăng ký token và gắn listener ở các trạng thái app. */
  async initialize(): Promise<void> {
    if (Platform.OS === 'web' || !messaging || isExpoGo || !hasNativeFirebase) {
      console.log('[FCM] Running in Expo Go, on web, or without native Firebase module. Skipping FCM initialization.');
      return;
    }
    // Khởi tạo toàn bộ luồng FCM gồm xin quyền, đăng ký token và lắng nghe thông báo, bỏ qua nếu lỗi native
    try {
      await this._requestPermission();
      await this._registerToken();
      this._setupForegroundHandler();
      this._setupBackgroundHandler();
      this._handleInitialNotification();
    } catch (e) {
      console.warn('[FCM] Skipping native FCM init error:', e);
    }
  }

  // ------------------------------------------------------------------
  // Permission - Xin quyền thông báo hệ thống (bao gồm criticalAlert trên iOS)
  // ------------------------------------------------------------------

  /** Yêu cầu người dùng cấp quyền nhận thông báo đẩy và cảnh báo khẩn cấp vượt im lặng. */
  private async _requestPermission(): Promise<void> {
    if (!messaging) return;
    // Xin quyền thông báo đẩy FCM kèm criticalAlert trên iOS và ghi nhận nếu bị từ chối hoặc lỗi
    try {
      const authStatus = await messaging().requestPermission({
        alert: true,
        announcement: false,
        badge: true,
        carPlay: false,
        criticalAlert: true, // iOS: critical alert ghi đè silent mode
        provisional: false,
        sound: true,
      });

      const enabled =
        authStatus === messaging.AuthorizationStatus.AUTHORIZED ||
        authStatus === messaging.AuthorizationStatus.PROVISIONAL;

      if (!enabled) {
        console.warn('[FCM] Push notification permission denied.');
      }
    } catch (e) {
      console.warn('[FCM] Error requesting permission:', e);
    }
  }

  // ------------------------------------------------------------------
  // Token Registration & Sync - Lấy và lắng nghe làm mới FCM token
  // ------------------------------------------------------------------

  /** Lấy token FCM hiện tại của thiết bị, lưu lên server và đăng ký callback `onTokenRefresh`. */
  private async _registerToken(): Promise<void> {
    if (!messaging) return;
    // Lấy FCM token thiết bị, đồng bộ lên backend và đăng ký lắng nghe khi token được làm mới
    try {
      const token = await messaging().getToken();
      console.log('[FCM] Device token:', token);
      await this._syncTokenToBackend(token);

      messaging().onTokenRefresh(async (newToken: string) => {
        console.log('[FCM] Token refreshed:', newToken);
        await this._syncTokenToBackend(newToken);
      });
    } catch (err) {
      console.warn('[FCM] Failed to get device token:', err);
    }
  }

  // Lưu FCM token cục bộ vào AsyncStorage và đồng bộ lên máy chủ backend.
  private async _syncTokenToBackend(token: string): Promise<void> {
    // Bỏ qua bước lưu và đồng bộ lên backend nếu không nhận được FCM token hợp lệ
    if (!token) return;
    // Lưu FCM token vào bộ nhớ cục bộ và gửi lên backend, giữ bản cục bộ để đồng bộ lại khi lỗi
    try {
      await AsyncStorage.setItem('user_fcm_token', token);
      await usersApi.updateFcmToken(token);
      console.log('[FCM] Đã đồng bộ FCM Token lên máy chủ backend thành công.');
    } catch (e) {
      // Có thể người dùng chưa đăng nhập, token vẫn được lưu trong AsyncStorage để gửi khi login
      console.log('[FCM] Lưu token cục bộ (sẽ đồng bộ khi đăng nhập).');
    }
  }

  /**
   * Đồng bộ lại FCM token khi người dùng đăng nhập thành công
   */
  async syncTokenOnLogin(): Promise<void> {
    // Đọc FCM token đã lưu hoặc lấy mới từ Firebase để đồng bộ lên backend sau khi đăng nhập
    try {
      let token = await AsyncStorage.getItem('user_fcm_token');
      // Lấy mới FCM token từ native Firebase và lưu cục bộ khi chưa có token sẵn ngoài Expo Go
      if (!token && messaging && !isExpoGo && hasNativeFirebase) {
        token = await messaging().getToken();
        // Lưu FCM token mới lấy được vào AsyncStorage chỉ khi giá trị token hợp lệ khác rỗng
        if (token) await AsyncStorage.setItem('user_fcm_token', token);
      }
      // Gọi API cập nhật FCM token lên máy chủ sau đăng nhập nếu đã có token thiết bị
      if (token) {
        await usersApi.updateFcmToken(token);
        console.log('[FCM] Đã cập nhật fcm_token sau khi đăng nhập.');
      }
    } catch (e) {
      console.warn('[FCM] Lỗi cập nhật fcm_token sau đăng nhập:', e);
    }
  }

  // ------------------------------------------------------------------
  // Foreground Handler (App đang mở)
  // ------------------------------------------------------------------

  /** Lắng nghe sự kiện FCM khi ứng dụng đang mở trên màn hình để cập nhật dữ liệu và phát báo động. */
  private _setupForegroundHandler(): void {
    if (!messaging) return;
    // Đăng ký lắng nghe thông báo FCM khi app đang mở để phân loại mức cảnh báo và xử lý ngoại lệ
    try {
      this.unsubscribeForeground = messaging().onMessage(
        async (remoteMessage: any) => {
          console.log('[FCM] Foreground message:', remoteMessage);

          const { notification, data } = remoteMessage;
          const level: AlertLevel = ((data?.level || data?.alert_level) as AlertLevel) || 'LOW';
          const title = notification?.title || data?.title || '🔔 Thông báo SmartCare AI';
          const body = notification?.body || data?.body || data?.message || 'Bạn có thông báo mới từ hệ thống SmartCare AI.';

          // 0. Thông báo cập nhật ngưỡng sinh hiệu -> refetch ngưỡng mới nhất để UI đổi ngay
          const aType = data?.alert_type || data?.type;
          if (aType === 'DEVICE_CONFIG_UPDATED') {
            useHealthStore.getState().fetchThresholds().catch(() => {});
          }

          // 1. Luôn bắn thông báo lên thanh thông báo (Notification Drawer) của điện thoại Android
          // (Tự động phân loại: thông báo thường chỉ ting ting, cảnh báo mới kêu còi báo động)
          await notificationService.triggerEmergencyNotification({
            title,
            body,
            data,
          });

          // 2. Chỉ rung liên tục và bật hộp thoại cảnh báo tắt chuông nếu thực sự là Cảnh báo khẩn cấp
          const isCritical = notificationService.isCriticalAlert({ title, body, data });
          // Kích hoạt rung khẩn cấp và hiện hộp thoại xác nhận tắt chuông khi nhận cảnh báo mức nghiêm trọng
          if (isCritical) {
            this._triggerVibrationPattern(level === 'CRITICAL' ? 'CRITICAL' : 'HIGH');
            LocalizedAlert.alert(
              title,
              body,
              [
                {
                  text: 'Đã hiểu / Tắt chuông',
                  style: 'default',
                  onPress: () => {
                    notificationService.stopEmergencyAlarm();
                  },
                },
              ]
            );
          }
        },
      );
    } catch (e) {
      console.warn('[FCM] Foreground handler setup error:', e);
    }
  }

  // Kích hoạt kiểu rung thiết bị tương ứng theo mức độ nghiêm trọng của cảnh báo.
  private _triggerVibrationPattern(level: AlertLevel): void {
    if (Platform.OS === 'web') return;
    // CRITICAL rung nhịp dài dồn dập lặp liên tục; mức HIGH dùng nhịp ngắn hơn cho đến khi tắt chuông
    if (level === 'CRITICAL') {
      Vibration.vibrate([0, 1000, 400, 1000, 400, 1000, 800], true);
    } else {
      Vibration.vibrate([0, 800, 400, 800], true);
    }
  }

  // ------------------------------------------------------------------
  // Background / Quit State Handler - Xử lý thông báo khi app chạy nền
  // ------------------------------------------------------------------

  /** Đăng ký callback xử lý thông báo đẩy khi app đang ở chế độ nền hoặc đã bị tắt. */
  private _setupBackgroundHandler(): void {
    if (!messaging) return;
    // Đăng ký handler xử lý thông báo FCM khi ứng dụng chạy nền hoặc đã đóng, bắt lỗi khởi tạo nếu có
    try {
      messaging().setBackgroundMessageHandler(
        async (remoteMessage: any) => {
          console.log('[FCM] Background message:', remoteMessage);
          const { notification, data } = remoteMessage;
          const title = notification?.title || data?.title || '🚨 Cảnh báo SmartCare AI';
          const body = notification?.body || data?.body || data?.message || 'Phát hiện sự cố bất thường!';

          // Bắn thông báo lên thanh trạng thái khi app ở chế độ chạy nền
          await notificationService.triggerEmergencyNotification({
            title,
            body,
            data,
          });

          return Promise.resolve();
        },
      );
    } catch (e) {
      console.warn('[FCM] Background handler setup warning:', e);
    }
  }

  // Kiểm tra và ghi nhận thông báo đẩy đã mở ứng dụng từ trạng thái thoát hẳn.
  private async _handleInitialNotification(): Promise<void> {
    if (!messaging) return;
    // Kiểm tra thông báo FCM đã mở ứng dụng từ trạng thái tắt hẳn và ghi log nếu đọc thất bại
    try {
      const initialNotification = await messaging().getInitialNotification();
      if (initialNotification) {
        console.log('[FCM] Opened from quit state:', initialNotification);
      }
    } catch (e) {
      console.warn('[FCM] Error getting initial notification:', e);
    }
  }

  // ------------------------------------------------------------------
  // Cleanup - Gỡ bỏ listener foreground
  // ------------------------------------------------------------------

  /** Hủy đăng ký lắng nghe thông báo FCM ở foreground khi không còn sử dụng. */
  cleanup(): void {
    if (this.unsubscribeForeground) {
      this.unsubscribeForeground();
    }
  }
}

// Singleton service FCM dùng chung trong toàn ứng dụng
export const fcmService = new FCMService();
