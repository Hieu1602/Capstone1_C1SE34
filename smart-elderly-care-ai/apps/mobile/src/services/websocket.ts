/**
 * ============================================================================
 * TỆP: websocket.ts
 * TỔNG QUAN FILE:
 * - Vai trò: WebSocket client trung tâm duy trì kết nối thời gian thực (Real-time)
 *   với Backend FastAPI qua `/ws/alerts` (và alias `vitalsWS` dùng chung kênh),
 *   giúp ứng dụng nhận ngay lập tức cảnh báo té ngã, chỉ số sinh hiệu, lịch khám,
 *   đơn thuốc, cập nhật thành viên nhà và trạng thái đọc thông báo.
 * - Ai gọi / Nơi sử dụng:
 *   + `features/home/screens/HomeScreen.tsx`, `RealtimeDashboardScreen.tsx`: Gọi `connect()`,
 *     `subscribe()` để cập nhật Dashboard sinh hiệu & sự cố theo thời gian thực.
 *   + `features/doctor/screens/DoctorHomeScreen.tsx`, `DoctorAppointmentsScreen.tsx`,
 *     `DoctorPatientDetailScreen.tsx`: Lắng nghe sự kiện lịch khám & sinh hiệu bệnh nhân.
 *   + `features/house/screens/HouseDetailScreen.tsx`, `features/health/screens/PatientMedicalRecordScreen.tsx`:
 *     Đăng ký nhận sự kiện thay đổi nhà và bệnh án để tự tải lại dữ liệu.
 *   + Gọi sang các store/service: `useVitalStore`, `useHealthStore`, `useAuthStore`,
 *     `useEscalationStore`, `notificationService`, `emergency.ts`, `notificationReadSync.ts`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `getWsBaseUrl()`: Tự động xác định URL WebSocket (`EXPO_PUBLIC_WS_URL` -> domain Web
 *      hoặc EC2 fallback -> IP Metro LAN trên điện thoại -> EC2 mặc định).
 *   2. `connect()` -> `_connect()`: Mở `WebSocket(`${WS_BASE_URL}/alerts`)`, gửi `'ping'`
 *      mỗi 25 giây để giữ kết nối sống, tự động reconnect sau 3 giây khi bị ngắt.
 *   3. `onmessage`: Parse JSON -> `_handleStoreUpdate(msg)` tự cập nhật các Zustand store
 *      và kích hoạt chuông/modal khẩn cấp -> thông báo tiếp tới tất cả listener đã `subscribe()`.
 * ============================================================================
 */

// websocket.ts
// WebSocket client – Kết nối real-time với Backend FastAPI (/ws/alerts & /ws/vitals)
// Nhận sự kiện cảnh báo té ngã tức thì (Feature 1) & chỉ số sinh hiệu mô phỏng 5s/lần (Feature 3)

import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { useVitalStore, Incident } from '../store/useVitalStore';
import { useHealthStore } from '../store/useHealthStore';
import { useAuthStore } from '../store/useAuthStore';
import { useEscalationStore } from '../store/useEscalationStore';
import { notificationService } from './notificationService';
import { getFallCallDelay, getFallLabel, getVitalAlertTitle, isMildHeartRateAlert } from '../features/alerts/utils/vitalAlertTitle';
import { dialEmergencyNumber, EMERGENCY_TEST_PHONE, isDoctorSession } from './emergency';
import { handleReadsWsMessage } from '../features/doctor/components/notifications/notificationReadSync';

const HOUSE_TITLES: Record<string, string> = {
  HOUSE_INVITE_PENDING: '🏠 Lời mời tham gia nhà',
  HOUSE_JOIN_REQUEST: '🏠 Yêu cầu vào nhà',
  HOUSE_MEMBER_ADDED: '🏠 Thành viên mới',
  HOUSE_MEMBER_REMOVED: '🏠 Thành viên đã rời nhà',
  HOUSE_JOIN_APPROVED: '🏠 Đã được duyệt vào nhà',
  HOUSE_JOIN_REJECTED: '🏠 Yêu cầu vào nhà bị từ chối',
  HOUSE_INVITE_REJECTED: '🏠 Lời mời bị từ chối',
};

/** Tập ID sự cố đã tự động quay số gọi cấp cứu trong phiên hiện tại để tránh gọi lặp nhiều lần. */
const _autoDialedIncidentIds = new Set<string>();


/**
 * Xác định địa chỉ WebSocket cơ sở (`ws://...` hoặc `wss://...`) theo thứ tự ưu tiên:
 * 1. Biến môi trường `EXPO_PUBLIC_WS_URL`.
 * 2. Hostname của trình duyệt Web (nếu đang chạy ở `localhost` thì fallback về server EC2).
 * 3. IP máy tính chạy Expo Metro server (cho điện thoại thật test qua mạng LAN Wi-Fi).
 * 4. IP máy chủ AWS EC2 mặc định.
 */
// Xác định địa chỉ WebSocket cơ sở theo biến môi trường và nền tảng
const getWsBaseUrl = (): string => {
  // 1. Biến môi trường được ưu tiên cho mọi nền tảng, bao gồm Expo Web.
  // Khi Web chạy ở localhost:8081, không được suy ra WebSocket từ localhost.
  const envWsUrl = process.env.EXPO_PUBLIC_WS_URL;
  if (envWsUrl && envWsUrl.trim().length > 0) {
    return envWsUrl.trim().replace(/\/+$/, '');
  }

  // 2. Khi chay tren Web trinh duyet
  if (Platform.OS === 'web' || (typeof window !== 'undefined' && window.location?.hostname)) {
    const rawHost = (typeof window !== 'undefined' && window.location?.hostname) || '127.0.0.1';
    // localhost là địa chỉ của trình duyệt, không phải EC2 backend. Nếu env chưa
    // được Expo đưa vào bundle, vẫn fallback về EC2 thay vì localhost:8000.
    const host = rawHost === 'localhost' || rawHost === '::1' || rawHost === '127.0.0.1'
      ? '16.178.128.42'
      : rawHost;
    const protocol = (typeof window !== 'undefined' && window.location?.protocol === 'https:') ? 'wss' : 'ws';
    return `${protocol}://${host}:8000/ws`;
  }

  // 3. Tự động nhận diện IP máy tính từ Expo Metro host (kết nối trực tiếp điện thoại thật qua LAN Wi-Fi)
  const debuggerHost =
    Constants.expoConfig?.hostUri ||
    (Constants as any).manifest2?.extra?.expoClient?.hostUri ||
    (Constants as any).manifest?.debuggerHost;

  if (debuggerHost) {
    const hostIp = debuggerHost.split(':')[0];
    if (hostIp && !hostIp.includes('exp.direct') && hostIp !== 'localhost' && hostIp !== '127.0.0.1') {
      return `ws://${hostIp}:8000/ws`;
    }
  }

  // 4. Fallback về IP máy chủ AWS EC2
  return 'ws://16.178.128.42:8000/ws';
};

/** URL gốc của WebSocket được tính một lần khi khởi nạp module. */
const WS_BASE_URL: string = getWsBaseUrl();

/**
 * Kiểu gói tin chỉ số sinh hiệu thời gian thực nhận từ WebSocket (`VITALS_UPDATE`).
 */
export type VitalPayload = {
  /** Nhịp tim hiện tại (bpm). */
  heart_rate?: number | null;
  /** Nồng độ oxy trong máu SpO2 (%). */
  spo2?: number | null;
  /** Nhiệt độ da / thân nhiệt đo được (°C). */
  skin_temp_max?: number | null;
  /** Số lượng người phát hiện trong khung hình camera. */
  person_count?: number | null;
  /** Cờ báo hiệu có phát hiện té ngã hay không. */
  fall_detected?: boolean;
  /** Dấu thời gian ghi nhận (Unix epoch ms). */
  timestamp?: number | null;
  [key: string]: any;
};

/**
 * Cấu trúc tổng quát của mọi gói tin sự kiện đẩy xuống từ kênh WebSocket `/ws/alerts`.
 */
export type WebSocketAlertEvent = {
  /** Loại sự kiện cấp cao (`ALERT_NEW`, `INCIDENT_RESOLVED`, `VITALS_UPDATE`, `SYSTEM_MODE_UPDATE`, ...). */
  type: 'ALERT_NEW' | 'INCIDENT_RESOLVED' | 'VITALS_UPDATE' | 'SYSTEM_MODE_UPDATE' | 'telemetry' | string;
  /** Mã loại cảnh báo chi tiết (ví dụ: `FALL_DETECTED`, `HIGH_HEART_RATE`, `APPOINTMENT_SCHEDULED`). */
  alert_type?: string;
  /** ID sự cố liên quan (nếu có). */
  incident_id?: string;
  /** ID căn nhà phát sinh sự kiện (dùng để lọc đúng gia đình). */
  house_id?: string;
  /** ID người cao tuổi / bệnh nhân liên quan. */
  patient_id?: string | number;
  /** ID lịch khám liên quan (nếu là sự kiện lịch hẹn). */
  appointment_id?: string;
  /** Payload dữ liệu chi tiết đi kèm sự kiện. */
  data?: any;
  /** Thời điểm phát sinh sự kiện từ server. */
  timestamp?: string | number;
  [key: string]: any;
};

/** Kiểu hàm callback đăng ký nhận mọi sự kiện từ WebSocket qua `alertsWS.subscribe()`. */
type AlertHandler = (event: any) => void;

/**
 * Lớp quản lý kết nối WebSocket thời gian thực duy nhất cho toàn bộ cảnh báo, sinh hiệu và sự kiện hệ thống.
 */
// Lớp quản lý kết nối WebSocket thời gian thực cho cảnh báo và sự kiện
class AlertsWebSocket {
  /** Đối tượng WebSocket đang hoạt động (null nếu chưa mở hoặc đã ngắt). */
  private socket: WebSocket | null = null;
  /** Tập các callback listener bên ngoài đã đăng ký qua `subscribe()`. */
  private handlers: Set<AlertHandler> = new Set();
  /** Timer hẹn giờ tự kết nối lại (reconnect) sau 3 giây khi socket bị đóng. */
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Cờ cho phép tự động kết nối lại khi mất mạng (chỉ đặt về `false` khi gọi `disconnect()`). */
  private shouldReconnect = true;
  /** Timer gửi tin `'ping'` mỗi 25 giây để giữ kết nối không bị proxy/NAT ngắt vì nhàn rỗi. */
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  /** Cờ khóa chống gọi `_connect()` trùng lặp khi kết nối đang trong quá trình thiết lập. */
  private isConnecting = false;

  /**
   * Mở kết nối WebSocket cảnh báo nếu chưa kết nối hoặc chưa đang kết nối.
   * Bật sẵn cờ `shouldReconnect = true` để tự động nối lại nếu rớt mạng giữa chừng.
   */
  // Bật chế độ tự kết nối lại và mở kết nối WebSocket cảnh báo
  connect(_deviceId?: string): void {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.shouldReconnect = true;
    this._connect();
  }

  /**
   * Thiết lập kết nối WebSocket thực tế tới `${WS_BASE_URL}/alerts`, gắn các sự kiện
   * `onopen` (bật heartbeat ping 25s), `onmessage` (parse JSON & cập nhật store),
   * `onclose` (lên lịch reconnect 3s) và `onerror`.
   */
  // Thiết lập WebSocket tới /alerts, gửi ping định kỳ và tự động kết nối lại
  private _connect(): void {
    if (this.isConnecting) return;
    this.isConnecting = true;

    const wsUrl = `${WS_BASE_URL}/alerts`;
    // Khởi tạo kết nối WebSocket cảnh báo thời gian thực và bắt lỗi mở socket để bảo vệ luồng chạy nền
    try {
      this.socket = new WebSocket(wsUrl);

      this.socket.onopen = () => {
        this.isConnecting = false;
        console.log('[WS] Kết nối WebSocket Real-time Alerts thành công:', wsUrl);
        // Ping mỗi 25s để duy trì kết nối không bị timeout
        this._clearPing();
        this.pingInterval = setInterval(() => {
          if (this.socket?.readyState === WebSocket.OPEN) {
            this.socket.send('ping');
          }
        }, 25_000);
      };

      this.socket.onmessage = (event: MessageEvent) => {
        // Giải mã gói tin JSON từ WebSocket để cập nhật Zustand store và bắt lỗi dữ liệu sai định dạng tránh crash
        try {
          if (event.data === 'pong') return;
          const msg: WebSocketAlertEvent = JSON.parse(event.data);

          // Xử lý cập nhật Zustand store tự động cho toàn bộ ứng dụng
          this._handleStoreUpdate(msg);

          // Báo cho các listener (màn hình UI) đã đăng ký
          this.handlers.forEach((h) => h(msg));
        } catch {
          // Bỏ qua tin nhắn không phải JSON (ví dụ heartbeat text thuần)
        }
      };

      this.socket.onclose = () => {
        this.isConnecting = false;
        this._clearPing();
        if (this.shouldReconnect) {
          this.reconnectTimer = setTimeout(() => this._connect(), 3000);
        }
      };

      this.socket.onerror = (err) => {
        this.isConnecting = false;
        console.warn('[WS] Alerts WebSocket status/fallback:', err);
      };
    } catch (e) {
      this.isConnecting = false;
      console.warn('[WS] Không thể mở kết nối WebSocket:', e);
    }
  }

  /**
   * Bộ điều phối trung tâm xử lý mọi sự kiện nhận được từ WebSocket để:
   * - Đồng bộ avatar/hồ sơ (`USER_PROFILE_UPDATED`), trạng thái đã đọc (`handleReadsWsMessage`),
   *   hoặc đồng bộ "đánh dấu tất cả" (`INCIDENTS_ACKNOWLEDGED`).
   * - Xử lý các sự kiện hành chính/y tế nhẹ (`APPOINTMENT_*`, `MEDICAL_RECORD_UPDATED`,
   *   `HOUSE_*`, `PRESCRIPTION_*`, `DEVICE_CONFIG_UPDATED`, `SYSTEM_NOTIFICATION`).
   * - Xử lý cảnh báo khẩn cấp (`ALERT_NEW`, `FALL_DETECTED`, sinh hiệu nguy kịch, pin yếu) ->
   *   lọc đúng nhà/thiết bị, bật còi/modal đếm ngược gọi 115 và bắn local notification.
   * - Xử lý vòng đời sự cố (`INCIDENT_RESOLVED`, `INCIDENT_ESCALATED`, `INCIDENT_STOOD_DOWN`),
   *   chỉ số sinh hiệu (`VITALS_UPDATE`) và chế độ an ninh nhà (`SYSTEM_MODE_UPDATE`).
   */
  // Xử lý sự kiện WebSocket nhận được để cập nhật store và thông báo
  private _handleStoreUpdate(event: WebSocketAlertEvent) {
    // Nhánh A: Đồng bộ tức thì ảnh đại diện và họ tên khi người dùng cập nhật từ thiết bị khác
    if (event.type === 'USER_PROFILE_UPDATED') {
      const auth = useAuthStore.getState();
      const curId = auth.userId || auth.user_id;
      if (curId && String(event.user_id) === String(curId)) {
        auth.setProfile({
          avatar_url: event.avatar_url ?? null,
          ...(event.full_name ? { full_name: event.full_name } : {}),
        });
        auth.setAvatar(event.avatar_url || '');
      }
      return;
    }

    const store = useVitalStore.getState();

    // Bác sĩ vừa đọc thông báo trên thiết bị khác (Doctor Web) -> cập nhật "đã đọc" + giờ đọc
    if (
      handleReadsWsMessage(event, useAuthStore.getState().userId || useAuthStore.getState().user_id)
    ) {
      return;
    }

    // Một client khác (web/app) vừa "đánh dấu tất cả" -> tải lại danh sách từ server
    if (event.type === 'INCIDENTS_ACKNOWLEDGED') {
      store.fetchNotifications?.().catch(() => {});
      return;
    }

    // 0. Lịch khám mới từ Bác sĩ hoặc Yêu cầu lịch khám từ Gia đình
    // (Bỏ qua nếu chính người dùng hiện tại vừa tạo để tránh tự thông báo cho mình)
    if (
      event.alert_type === 'APPOINTMENT_SCHEDULED' ||
      event.type === 'APPOINTMENT_SCHEDULED' ||
      event.alert_type === 'APPOINTMENT_REQUESTED' ||
      event.type === 'APPOINTMENT_REQUESTED'
    ) {
      const incData = event.data || {};
      const currentUserId = useAuthStore.getState().userId || useAuthStore.getState().user_id;
      const creatorId = event.created_by ?? incData.created_by;
      if (creatorId && currentUserId && String(creatorId) === String(currentUserId)) {
        return;
      }
      const isRequestedByFamily =
        event.alert_type === 'APPOINTMENT_REQUESTED' ||
        event.type === 'APPOINTMENT_REQUESTED' ||
        incData.notes?.includes('APPOINTMENT_REQUESTED') ||
        incData.message?.includes('đã đặt lịch khám');
      const newIncident: Incident = {
        id: incData.id || `inc-apt-${Date.now()}`,
        device_id: incData.device_id || event.house_id || 'system',
        alert_type: isRequestedByFamily ? 'APPOINTMENT_REQUESTED' : 'APPOINTMENT_SCHEDULED',
        alert_level: 'LOW',
        message:
          incData.message ||
          (isRequestedByFamily
            ? 'Người nhà vừa yêu cầu lịch khám mới.'
            : 'Bác sĩ vừa hẹn lịch khám mới. Vui lòng mở ứng dụng để xác nhận.'),
        video_clip_url: null,
        thumbnail_url: null,
        is_acknowledged: false,
        created_at: incData.created_at || new Date().toISOString(),
        note: event.appointment_id || incData.appointment_id || (isRequestedByFamily ? 'APPOINTMENT_REQUESTED' : null),
        notes: incData.notes || (isRequestedByFamily ? 'APPOINTMENT_REQUESTED' : null),
      };

      store.addIncident(newIncident);

      // Bắn thông báo đẩy cục bộ nhẹ nhàng (không kích hoạt còi hú khẩn cấp)
      notificationService.triggerEmergencyNotification({
        title:
          incData.title ||
          (isRequestedByFamily ? '🗓️ Gia đình yêu cầu lịch khám' : '🗓️ Lịch khám mới'),
        body: newIncident.message,
        data: {
          incident_id: newIncident.id,
          alert_type: newIncident.alert_type,
          appointment_id: event.appointment_id,
          patient_id: event.patient_id,
        },
      });
      return;
    }

    // 0.1. Lịch khám đã được xác nhận (Doctor Appointment Confirmed)
    // - Phía Gia đình: tự đánh dấu "đã xử lý" cho thông báo APPOINTMENT_SCHEDULED cũ và tạo thông báo mới khi Bác sĩ xác nhận.
    // - Phía Bác sĩ: tạo thông báo mới kèm âm báo nhẹ khi Gia đình vừa xác nhận lịch.
    if (event.alert_type === 'APPOINTMENT_CONFIRMED' || event.type === 'APPOINTMENT_CONFIRMED') {
      const aptId = event.appointment_id || event.data?.appointment_id;
      const incData = event.data || {};
      const targetUserId = incData.target_user_id;
      const currentUserId = useAuthStore.getState().userId || useAuthStore.getState().user_id;
      const isDoctor =
        useAuthStore.getState().viewRole === 'DOCTOR' ||
        useAuthStore.getState().role?.toLowerCase() === 'doctor';

      // 1. Phía Người nhà: Acknowledge incident APPOINTMENT_SCHEDULED cũ nếu có
      const targetInc = store.incidents.find(
        (i) => (aptId && (i.note === aptId || i.notes?.includes(aptId))) || i.id === event.incident_id || i.id === incData.id
      );
      if (targetInc) {
        store.acknowledgeIncident(targetInc.id, 'Gia đình đã xác nhận lịch khám');
      }

      // 2. Phía Bác sĩ: Thêm thông báo mới xác nhận từ Người nhà & Bắn Notification
      const confirmedByRole = incData.confirmed_by_role || event.confirmed_by_role;
      const targetHouseId = incData.house_id || event.house_id;
      const isTargetForThisDoctor = (targetUserId && currentUserId && String(targetUserId) === String(currentUserId)) || isDoctor;
      if (confirmedByRole === 'doctor' && !isDoctor && event.type !== 'INCIDENT_RESOLVED') {
        const sameHouse = !targetHouseId || !store.house?.id || String(store.house.id) === String(targetHouseId);
        if (sameHouse) {
          const newFamilyInc: Incident = {
            id: incData.id || `inc-fam-conf-${Date.now()}`,
            device_id: incData.device_id || targetHouseId || 'system',
            alert_type: 'APPOINTMENT_CONFIRMED',
            alert_level: 'LOW',
            message: incData.message || 'Bác sĩ đã xác nhận lịch khám của gia đình.',
            video_clip_url: null,
            thumbnail_url: null,
            is_acknowledged: false,
            created_at: incData.created_at || new Date().toISOString(),
            note: aptId || null,
            notes: incData.notes || `APPOINTMENT_CONFIRMED|APT:${aptId || ''}`,
          };
          store.addIncident(newFamilyInc);
          notificationService.triggerEmergencyNotification({
            title: '✅ Bác sĩ đã xác nhận lịch khám',
            body: newFamilyInc.message,
            data: {
              incident_id: newFamilyInc.id,
              alert_type: 'APPOINTMENT_CONFIRMED',
              appointment_id: aptId,
            },
          });
        }
      } else if (isTargetForThisDoctor && event.type !== 'INCIDENT_RESOLVED') {
        const newDocIncident: Incident = {
          id: incData.id || `inc-doc-apt-${Date.now()}`,
          device_id: incData.device_id || 'system',
          alert_type: 'APPOINTMENT_CONFIRMED',
          alert_level: 'LOW',
          message: incData.message || 'Gia đình đã xác nhận lịch khám.',
          video_clip_url: null,
          thumbnail_url: null,
          is_acknowledged: false,
          created_at: incData.created_at || new Date().toISOString(),
          notes: `USER:${targetUserId || currentUserId}|APPOINTMENT_CONFIRMED|APT:${aptId || ''}`,
        };

        store.addIncident(newDocIncident);

        notificationService.triggerEmergencyNotification({
          title: '🗓️ Gia đình đã xác nhận lịch khám',
          body: newDocIncident.message,
          data: {
            incident_id: newDocIncident.id,
            alert_type: 'APPOINTMENT_CONFIRMED',
            appointment_id: aptId,
          },
        });
      }
      return;
    }

    // 0.2. Lịch khám đã bị Bác sĩ hủy (Doctor Appointment Cancelled)
    // Đóng thông báo lịch khám cũ tương ứng (nếu tìm thấy) và phát thông báo nhẹ kèm lý do hủy.
    if (event.alert_type === 'APPOINTMENT_CANCELLED' || event.type === 'APPOINTMENT_CANCELLED') {
      const aptId = event.appointment_id || event.data?.appointment_id;
      const reason = event.cancellation_reason || event.data?.cancellation_reason || '';
      const targetInc = store.incidents.find((i) => {
        const noteStr = String((i as any).notes ?? (i as any).note ?? '');
        return (
          (aptId && noteStr && (noteStr === aptId || noteStr.includes(aptId))) ||
          i.id === event.incident_id ||
          i.id === event.data?.id ||
          (i.alert_type === 'APPOINTMENT_SCHEDULED' && (!aptId || (noteStr && noteStr.includes(aptId))))
        );
      });
      if (targetInc) {
        store.acknowledgeIncident(targetInc.id, reason ? `Lịch khám đã hủy: ${reason}` : 'Lịch khám đã hủy');
      }

      // Thông báo nhẹ nhàng cho người nhà/gia đình biết lịch đã hủy
      notificationService.triggerEmergencyNotification({
        title: '🗓️ Lịch khám đã hủy',
        body: event.data?.message || (reason ? `Lịch khám đã hủy. Lý do: ${reason}` : 'Lịch khám đã hủy.'),
        data: {
          alert_type: 'APPOINTMENT_CANCELLED',
          appointment_id: aptId,
          cancellation_reason: reason,
        },
      });
      return;
    }

    // 0.3. Hồ sơ bệnh án được cập nhật (Medical Record Updated) -> thêm vào danh sách thông báo và kêu "ting ting" nhẹ
    if (event.alert_type === 'MEDICAL_RECORD_UPDATED' || event.type === 'MEDICAL_RECORD_UPDATED') {
      const incData = event.data || {};
      const newIncident: Incident = {
        id: incData.id || `inc-med-${Date.now()}`,
        device_id: incData.device_id || 'system',
        alert_type: 'MEDICAL_RECORD_UPDATED',
        alert_level: 'LOW',
        message: incData.message || 'Hồ sơ bệnh án người cao tuổi vừa được cập nhật.',
        video_clip_url: null,
        thumbnail_url: null,
        is_acknowledged: false,
        created_at: incData.created_at || new Date().toISOString(),
        notes: incData.notes || (incData.patient_id ? `PATIENT:${incData.patient_id}` : null),
      };

      store.addIncident(newIncident);

      notificationService.triggerEmergencyNotification({
        title: '📋 Hồ sơ bệnh án được cập nhật',
        body: newIncident.message,
        data: {
          incident_id: newIncident.id,
          alert_type: 'MEDICAL_RECORD_UPDATED',
          patient_id: incData.patient_id,
        },
      });
      return;
    }

    // 0.4. Lời mời tham gia nhà / Yêu cầu vào nhà / Xóa khỏi nhà
    // Lọc đúng `targetUserId` (nếu có), tự đồng bộ lại quyền trong `useAuthStore` và thông tin nhà/thiết bị.
    if (['HOUSE_INVITE_PENDING', 'HOUSE_JOIN_REQUEST', 'HOUSE_MEMBER_ADDED', 'HOUSE_MEMBER_REMOVED', 'HOUSE_JOIN_APPROVED', 'HOUSE_JOIN_REJECTED', 'HOUSE_INVITE_REJECTED'].includes(event.alert_type || event.type)) {
      const incData = event.data || {};
      const alertType = event.alert_type || event.type;
      const targetUserId = incData.target_user_id || incData.user_id;
      const currentUserId = useAuthStore.getState().userId || useAuthStore.getState().user_id;

      if (targetUserId && currentUserId && String(targetUserId) !== String(currentUserId)) {
        return;
      }

      if (alertType === 'HOUSE_MEMBER_REMOVED') {
        // Gọi đồng bộ lại thông tin nhà khi có thành viên bị xóa, bỏ qua lỗi mạng tránh gián đoạn xử lý sự kiện
        try {
          useVitalStore.getState().fetchHouseFromBackend?.();
        } catch { }
      }

      const newIncident: Incident = {
        id: incData.id || `inc-house-${Date.now()}`,
        device_id: incData.device_id || 'system',
        alert_type: alertType,
        alert_level: 'LOW',
        message: incData.message || 'Thông báo mới về thành viên gia đình',
        video_clip_url: null,
        thumbnail_url: null,
        is_acknowledged: false,
        created_at: incData.created_at || new Date().toISOString(),
        notes: `USER:${targetUserId}|${alertType}|MEMBER_ID:${incData.member_id || ''}|HOUSE_ID:${incData.house_id || ''}`,
      };

      store.addIncident(newIncident);
      useAuthStore.getState().fetchMyPermissions?.().catch(() => { });
      useVitalStore.getState().syncAllWithBackend?.().catch(() => { });

      notificationService.triggerEmergencyNotification({
        title: HOUSE_TITLES[alertType] || '🏠 Thành viên gia đình',
        body: newIncident.message,
        data: {
          incident_id: newIncident.id,
          alert_type: alertType,
        },
      });
      return;
    }

    // 0.2b. Lịch khám đổi giờ / hoàn tất / xóa / nhắc lịch -> Bắn lên thanh thông báo Android với tiếng ting ting nhẹ nhàng (không hú còi báo động)
    if (
      ['APPOINTMENT_RESCHEDULED', 'APPOINTMENT_COMPLETED', 'APPOINTMENT_DELETED', 'APPOINTMENT_REMINDER'].includes(
        String(event.alert_type || event.type || '')
      )
    ) {
      const aType = String(event.alert_type || event.type || '');
      const incData = event.data || {};
      const currentUserId = useAuthStore.getState().userId || useAuthStore.getState().user_id;
      const creatorId = event.created_by ?? incData.created_by;
      if (creatorId && currentUserId && String(creatorId) === String(currentUserId)) {
        return;
      }
      const aptId = event.appointment_id || incData.appointment_id;
      const msg =
        incData.message ||
        (aType === 'APPOINTMENT_RESCHEDULED'
          ? 'Lịch khám vừa được dời sang giờ mới.'
          : aType === 'APPOINTMENT_COMPLETED'
            ? 'Buổi khám đã hoàn tất.'
            : aType === 'APPOINTMENT_REMINDER'
              ? 'Sắp đến giờ khám theo lịch hẹn. Gia đình vui lòng chuẩn bị.'
              : 'Một lịch khám đã được xóa.');
      const title =
        incData.title ||
        (aType === 'APPOINTMENT_RESCHEDULED'
          ? '🗓️ Lịch khám đã đổi giờ'
          : aType === 'APPOINTMENT_COMPLETED'
            ? '✅ Buổi khám đã hoàn tất'
            : aType === 'APPOINTMENT_REMINDER'
              ? '⏰ Sắp đến lịch khám'
              : '🗓️ Lịch khám đã xóa');

      if (aType === 'APPOINTMENT_RESCHEDULED' || aType === 'APPOINTMENT_REMINDER') {
        const reschedIncident: Incident = {
          id: incData.id || `inc-${aType.toLowerCase()}-${Date.now()}`,
          device_id: incData.device_id || 'system',
          alert_type: aType,
          alert_level: 'LOW',
          message: msg,
          video_clip_url: null,
          thumbnail_url: null,
          is_acknowledged: false,
          created_at: incData.created_at || new Date().toISOString(),
          notes: `APT:${aptId || ''}|PATIENT:${incData.patient_id || ''}`,
        };
        store.addIncident(reschedIncident);
      }

      notificationService.triggerEmergencyNotification({
        title,
        body: msg,
        data: {
          incident_id: incData.id,
          alert_type: aType,
          appointment_id: aptId,
          patient_id: event.patient_id || incData.patient_id,
        },
      });
      return;
    }

    // 0.5. Đơn thuốc mới / Cập nhật đơn thuốc / Nhắc uống thuốc / Nhắc uống nước -> Bắn lên thanh thông báo Android (ting ting)
    if (
      ['PRESCRIPTION_CREATED', 'PRESCRIPTION_UPDATED', 'PRESCRIPTION_DELETED', 'MEDICATION_REMINDER', 'HYDRATION_REMINDER'].includes(
        String(event.alert_type || event.type || '')
      )
    ) {
      const aType = String(event.alert_type || event.type || '');
      const incData = event.data || {};
      // Gói đồng bộ đơn thuốc không có nội dung: thông báo thật đi kèm gói riêng, báo ở đây sẽ bị hai lần.
      if (!incData.message && (aType === 'PRESCRIPTION_CREATED' || aType === 'PRESCRIPTION_UPDATED')) {
        store.fetchReminders?.(incData.patient_id).catch(() => { });
        return;
      }
      const newIncident: Incident = {
        id: incData.id || `inc-rx-${Date.now()}`,
        device_id: incData.device_id || 'system',
        alert_type: aType,
        alert_level: 'LOW',
        message: incData.message || (aType === 'PRESCRIPTION_DELETED'
          ? 'Bác sĩ đã ngừng một loại thuốc. Ứng dụng sẽ không nhắc uống thuốc này nữa.'
          : 'Bác sĩ vừa cập nhật đơn thuốc và lịch uống thuốc.'),
        video_clip_url: null,
        thumbnail_url: null,
        is_acknowledged: false,
        created_at: incData.created_at || new Date().toISOString(),
        notes: incData.notes || (incData.patient_id ? `PATIENT:${incData.patient_id}` : null),
      };
      store.addIncident(newIncident);
      store.fetchReminders?.(incData.patient_id).catch(() => { });

      notificationService.triggerEmergencyNotification({
        title:
          incData.title ||
          (aType === 'MEDICATION_REMINDER'
            ? String(newIncident.notes || '').includes('PRE15') ||
              String(newIncident.message || '').startsWith('Sắp đến giờ uống thuốc')
              ? '⏰ Sắp đến giờ uống thuốc'
              : String(newIncident.notes || '').includes('REPEAT') ||
                  String(newIncident.message || '').startsWith('Nhắc lại')
                ? '💊 Nhắc lại giờ uống thuốc'
                : '💊 Đến giờ uống thuốc'
            : aType === 'HYDRATION_REMINDER'
              ? '💧 Đến giờ uống nước'
              : aType === 'PRESCRIPTION_DELETED'
                ? '💊 Đơn thuốc đã ngừng'
                : aType === 'PRESCRIPTION_UPDATED'
                  ? '💊 Đơn thuốc đã được sửa'
                  : '💊 Đơn thuốc mới'),
        body: newIncident.message,
        data: {
          incident_id: newIncident.id,
          alert_type: aType,
          patient_id: incData.patient_id,
        },
      });
      return;
    }

    // 0.6. Cập nhật ngưỡng cảnh báo sinh hiệu (DEVICE_CONFIG_UPDATED) -> Bắn lên thanh thông báo Android (ting ting)
    // Đồng thời yêu cầu `useHealthStore` tải lại cấu hình ngưỡng từ backend cho đúng thiết bị đang xem.
    if (event.alert_type === 'DEVICE_CONFIG_UPDATED' || event.type === 'DEVICE_CONFIG_UPDATED') {
      const incData = event.data || {};
      const newIncident: Incident = {
        id: incData.id || `inc-cfg-${Date.now()}`,
        device_id: incData.device_id || 'system',
        alert_type: 'DEVICE_CONFIG_UPDATED',
        alert_level: 'LOW',
        message: incData.message || 'Ngưỡng cảnh báo sinh hiệu của người cao tuổi vừa được cập nhật.',
        video_clip_url: null,
        thumbnail_url: null,
        is_acknowledged: false,
        created_at: incData.created_at || new Date().toISOString(),
        notes: incData.notes || (incData.patient_id ? `PATIENT:${incData.patient_id}` : null),
      };
      store.addIncident(newIncident);

      // Refetch theo thiết bị đang xem (không áp payload: WS broadcast cho mọi nhà, có thể là của cụ khác)
      useHealthStore.getState().fetchThresholds().catch(() => {});

      notificationService.triggerEmergencyNotification({
        title: '⚙️ Ngưỡng cảnh báo đã thay đổi',
        body: newIncident.message,
        data: {
          incident_id: newIncident.id,
          alert_type: 'DEVICE_CONFIG_UPDATED',
          patient_id: incData.patient_id,
        },
      });
      return;
    }

    // 0.7. Thông báo toàn hệ thống từ Ban Quản trị (SYSTEM_NOTIFICATION) -> Bắn lên thanh thông báo Android
    if (event.type === 'SYSTEM_NOTIFICATION' || event.alert_type === 'SYSTEM_NOTIFICATION') {
      const notifData = event.data || {};
      // Bỏ qua thông báo hệ thống chưa ở trạng thái published nhằm chặn hiển thị nhầm bản nháp từ quản trị viên
      if (notifData.status && notifData.status !== 'published') {
        return;
      }
      const isEmergencyBroadcast = notifData.type === 'emergency';
      notificationService.triggerEmergencyNotification({
        title: isEmergencyBroadcast
          ? `🚨 Khẩn cấp: ${notifData.title || 'Thông báo từ Quản trị viên'}`
          : `📢 ${notifData.title || 'Thông báo từ Ban Quản trị'}`,
        body: notifData.body || notifData.message || 'Bạn có thông báo hệ thống mới.',
        data: {
          id: notifData.id,
          alert_type: isEmergencyBroadcast ? 'EMERGENCY' : 'SYSTEM_NOTIFICATION',
        },
      });
      return;
    }

    // 1. Cảnh báo té ngã / pin yếu / sự cố khẩn cấp mới (Feature 1)
    // Luồng xử lý: lọc theo nhà & thiết bị thuộc gia đình -> tạo Incident -> lưu store ->
    // tùy loại sự cố mà chỉ báo nhẹ (pin), mở Modal đếm ngược gọi 115 + hú còi (té ngã / sinh hiệu nguy kịch).
    if (
      event.alert_type === 'LOW_BATTERY' ||
      event.alert_type === 'DEVICE_BATTERY_DEAD' ||
      ((event.type === 'ALERT_NEW' &&
        !String(event.alert_type || '').startsWith('APPOINTMENT_') &&
        event.alert_type !== 'MEDICAL_RECORD_UPDATED') ||
        event.alert_type === 'FALL_DETECTED')
    ) {
      const incData = event.data || {};
      // Việc trong nhà và thiết bị chỉ dành cho gia đình
      if (incData.audience === 'family' && isDoctorSession()) return;
      const incDevId = String(incData.device_id || event.device_id || '').toLowerCase();
      const incHouseId = String(incData.house_id || event.house_id || '').toLowerCase();
      const vitalState = useVitalStore.getState();
      const currentHouseId = String(vitalState.house?.id || '').toLowerCase();
      const userDevices = vitalState.iotDevices || [];
      const userPatients = vitalState.patientsList || [];

      const myDeviceIds = new Set<string>();
      userDevices.forEach((d: any) => {
        if (d.id) myDeviceIds.add(String(d.id).toLowerCase());
        if (d.device_id) myDeviceIds.add(String(d.device_id).toLowerCase());
      });
      userPatients.forEach((p: any) => {
        (p.devices || []).forEach((d: any) => {
          if (d.id) myDeviceIds.add(String(d.id).toLowerCase());
          if (d.device_id) myDeviceIds.add(String(d.device_id).toLowerCase());
        });
      });

      // Kiểm tra lại: chỉ gửi thông báo nếu sự cố thuộc căn nhà hoặc danh sách thiết bị của gia đình hiện tại
      // Bỏ qua cảnh báo nếu không thuộc ngôi nhà hoặc thiết bị của gia đình người dùng
      if (incHouseId && currentHouseId && incHouseId !== currentHouseId) {
        return;
      }
      if (myDeviceIds.size > 0 && incDevId && !myDeviceIds.has(incDevId)) {
        return;
      }

      const alertType = incData.type || event.alert_type || 'FALL_DETECTED';
      const isBatteryAlert = alertType === 'LOW_BATTERY' || alertType === 'DEVICE_BATTERY_DEAD';
      // Ánh xạ mã loại cảnh báo pin yếu, sinh hiệu bất thường hoặc té ngã sang nội dung thông báo tiếng Việt mặc định
      const getDefaultAlertMessage = (type: string) => {
        switch (type) {
          case 'DEVICE_BATTERY_DEAD':
            return 'Vòng đeo đã hết pin nên tạm ngừng theo dõi sức khỏe. Hãy sạc pin giúp cụ.';
          case 'LOW_BATTERY':
            return 'Vòng đeo sắp hết pin. Hãy sạc sớm để không gián đoạn theo dõi.';
          case 'DEVICE_OFFLINE':
            return 'Camera AI giám sát đã mất kết nối hơn 5 phút nên tạm ngừng theo dõi hình ảnh và âm thanh. Hãy kiểm tra nguồn điện và Wi-Fi của camera.';
          case 'DEVICE_DISCONNECTED':
            return 'Thiết bị giám sát tạm thời mất kết nối.';
          case 'DEVICE_ONLINE':
            return 'Camera AI giám sát đã kết nối trực tuyến trở lại.';
          case 'HIGH_HEART_RATE':
            return 'Nhịp tim đang cao hơn ngưỡng. Hãy cho cụ ngồi nghỉ và đo lại.';
          case 'LOW_HEART_RATE':
            return 'Nhịp tim đang thấp hơn ngưỡng. Hãy hỏi xem cụ có chóng mặt, mệt không.';
          case 'SUDDEN_HR_SPIKE':
            return 'Nhịp tim vừa tăng nhanh. Hãy cho cụ ngồi nghỉ và theo dõi thêm.';
          case 'SUDDEN_HR_DROP':
            return 'Nhịp tim vừa giảm nhanh. Hãy hỏi xem cụ có chóng mặt không và đo lại.';
          case 'LOW_SPO2':
            return 'Oxy máu đang dưới ngưỡng. Hãy đến kiểm tra ngay và đo lại.';
          case 'CRITICAL_TRIAD':
            return 'Thân nhiệt, nhịp tim và oxy máu cùng bất thường. Hãy đến bên cụ ngay.';
          case 'EXERTION_HYPOXIA':
            return 'Oxy máu thấp trong khi nhịp tim nhanh. Hãy cho cụ ngồi nghỉ và kiểm tra ngay.';
          case 'FEVER_TACHYCARDIA':
            return 'Thân nhiệt cao kèm nhịp tim nhanh. Hãy cho cụ nghỉ và đo lại bằng nhiệt kế.';
          case 'CARDIO_COLLAPSE':
            return 'Nhịp tim và oxy máu đều rất thấp. Hãy đến bên cụ ngay.';
          case 'HIGH_FEVER':
            return 'Thân nhiệt đang cao. Hãy đo lại bằng nhiệt kế.';
          case 'FALL_DETECTED':
          case 'AI_FALL_DETECTED':
            return 'Có thể cụ vừa té ngã. Hãy đến kiểm tra ngay.';
          default:
            return 'Có chỉ số hoặc sự kiện bất thường. Hãy kiểm tra cụ.';
        }
      };

      const newIncident: Incident = {
        id: incData.id || `inc-${Date.now()}`,
        device_id: incData.device_id || 'BLE_BAND_001',
        alert_type: alertType,
        alert_level: incData.alert_level || (alertType === 'DEVICE_BATTERY_DEAD' || alertType === 'CRITICAL_TRIAD' || alertType === 'CARDIO_COLLAPSE' ? 'CRITICAL' : 'HIGH'),
        message: incData.message || incData.description || getDefaultAlertMessage(alertType),
        notes: incData.notes,
        elderly_id: incData.elderly_id || incData.patient_id,
        patient_name: incData.patient_name || null,
        heart_rate: incData.heart_rate ?? null,
        spo2: incData.spo2 ?? null,
        video_clip_url: incData.video_clip_url || null,
        thumbnail_url: incData.thumbnail_url || null,
        is_acknowledged: false,
        created_at: incData.created_at || new Date().toISOString(),
      };

      store.addIncident(newIncident);

      const isDeviceConnectivityAlert =
        alertType === 'DEVICE_OFFLINE' ||
        alertType === 'DEVICE_DISCONNECTED' ||
        alertType === 'DEVICE_ONLINE';

      if (isBatteryAlert) {
        notificationService.triggerEmergencyNotification({
          title: alertType === 'DEVICE_BATTERY_DEAD' ? '🪫 Vòng đeo đã hết pin' : '🔋 Vòng đeo sắp hết pin',
          body: newIncident.message,
          data: { incident_id: newIncident.id, alert_type: newIncident.alert_type },
        });
      } else if (isDeviceConnectivityAlert) {
        notificationService.triggerEmergencyNotification({
          title:
            alertType === 'DEVICE_ONLINE'
              ? '✅ Camera đã kết nối lại'
              : alertType === 'DEVICE_DISCONNECTED'
                ? '🔌 Thiết bị mất kết nối'
                : '📷 Camera mất kết nối',
          body: newIncident.message,
          data: { incident_id: newIncident.id, alert_type: newIncident.alert_type },
        });
      } else if (alertType === 'FALL_DETECTED' || alertType === 'AI_FALL_DETECTED') {
        store.setVitals({
          fall_detected: true,
          acoustic_status: 'Phát hiện sự cố té ngã!',
        });
        // Mức HIGH (nằm sàn 10-14s) chỉ báo; mức CRITICAL hoặc khi server đã hẹn giờ gọi thì hú còi và đếm ngược.
        const willAutoCall = newIncident.alert_level === 'CRITICAL' || Boolean(incData.escalation_seconds);
        if (willAutoCall && !isDoctorSession()) {
          store.setSirenActive(true);
        }
        if (willAutoCall) useEscalationStore.getState().triggerEscalation({
          incidentId: newIncident.id,
          alertType,
          title: getFallLabel(newIncident.notes),
          patientName: incData.patient_name || incData.elderly_name || '',
          location: incData.location || incData.house_address || 'Nhà riêng đang giám sát',
          message: newIncident.message,
          thumbnailUrl: newIncident.thumbnail_url,
          delaySeconds: incData.escalation_seconds || getFallCallDelay(newIncident.notes),
          createdAt: newIncident.created_at,
        });

        // Bắn thông báo khẩn cấp cục bộ té ngã
        notificationService.triggerEmergencyNotification({
          title: getVitalAlertTitle(alertType, newIncident.alert_level, newIncident.notes),
          body: newIncident.message,
          data: {
            incident_id: newIncident.id,
            alert_type: newIncident.alert_type,
            alert_level: newIncident.alert_level,
            escalation_seconds: incData.escalation_seconds,
          },
        });
      } else {
        // Cảnh báo sinh hiệu: Nhịp tim, SpO2, Sốt cao, Loạn nhịp
        const alertTitle = getVitalAlertTitle(alertType, newIncident.alert_level);
        const isMildHeartRate = isMildHeartRateAlert(alertType, newIncident.alert_level);
        const isCriticalVital = !isMildHeartRate && (
          alertType === 'HIGH_HEART_RATE' ||
          alertType === 'LOW_HEART_RATE' ||
          alertType === 'LOW_SPO2' ||
          alertType === 'CRITICAL_TRIAD' ||
          alertType === 'CARDIO_COLLAPSE' ||
          alertType === 'EXERTION_HYPOXIA' ||
          alertType === 'FEVER_TACHYCARDIA' ||
          Boolean(incData.escalation_seconds)
        );

        const activateSirenIfFamily = () => {
          if (!isDoctorSession()) {
            store.setSirenActive(true);
          }
        };

        if (!isMildHeartRate && ['HIGH_HEART_RATE', 'LOW_HEART_RATE', 'LOW_SPO2', 'CRITICAL_TRIAD', 'CARDIO_COLLAPSE'].includes(alertType)) {
          activateSirenIfFamily();
        }

        if (isCriticalVital) {
          useEscalationStore.getState().triggerEscalation({
            incidentId: newIncident.id,
            alertType,
            patientName: incData.patient_name || incData.elderly_name || '',
            location: incData.location || incData.house_address || 'Nhà riêng đang giám sát',
            message: newIncident.message,
            thumbnailUrl: newIncident.thumbnail_url,
            delaySeconds: incData.escalation_seconds || 45,
            createdAt: newIncident.created_at,
          });
        }

        notificationService.triggerEmergencyNotification({
          title: alertTitle,
          body: newIncident.message,
          data: { incident_id: newIncident.id, alert_type: newIncident.alert_type, alert_level: newIncident.alert_level },
        });
      }
    }


    // 2. Sự cố đã được xử lý (Đánh dấu đã xử lý / Resolved)
    // Tắt còi ngay lập tức, đóng modal đếm ngược leo thang và cập nhật trạng thái `is_acknowledged = true` trong RAM (localOnly = true).
    else if (event.type === 'INCIDENT_RESOLVED') {
      // Dừng ngay lập tức chuông báo động & ngắt rung điện thoại (0ms)
      notificationService.stopEmergencyAlarm();

      const incId = event.incident_id || event.data?.id;
      if (incId) {
        useEscalationStore.getState().clearEscalation(incId);
        const handlerName =
          event.data?.acknowledged_by_name ||
          event.data?.acknowledged_by ||
          'Bác sĩ phụ trách';
        store.acknowledgeIncident(
          incId,
          event.data?.note || 'Đã kiểm tra an toàn',
          handlerName,
          true
        );
      }
      // Kiểm tra lại nếu không còn sự cố Critical chưa xử lý nào thì tắt còi & tắt cờ té ngã
      const remainingCritical = useVitalStore.getState().incidents.some(
        (i: any) => !i.is_acknowledged && (i.alert_level === 'CRITICAL' || (!i.alert_level && i.alert_type === 'FALL_DETECTED'))
      );
      // Tắt cờ té ngã, trạng thái âm thanh bất thường và còi hú khi không còn sự cố nghiêm trọng chưa xử lý
      if (!remainingCritical) {
        store.setVitals({ fall_detected: false, acoustic_status: 'Bình thường' });
        store.setSirenActive(false);
      }
    }

    // 2b. Sự cố đã tự động leo thang gọi điện khẩn cấp (ESCALATED_AUTO_CALL) — chuyển Modal sang ESCALATED & quay số nếu đang ở Mobile
    else if (event.type === 'INCIDENT_ESCALATED') {
      const incId = event.incident_id || event.data?.id;
      if (incId) {
        const incKey = String(incId);
        // Server phát cho mọi ứng dụng đang mở và app nào nhận cũng gọi (chủ ý: hiện chỉ cần gọi tới số thử 0898230852).
        // Khi gọi 115 thật phải lọc theo nhà. Modal đang mở thì chính Modal quay số, ở đây không gọi lần hai.
        const { activeEscalation, autoCallEnabled } = useEscalationStore.getState();
        const modalWillCall = activeEscalation?.incidentId === incId;
        useEscalationStore.getState().markEscalated(incId);
        if ((event.data as any)?.alert_level === 'CRITICAL' && !isDoctorSession()) {
          store.setSirenActive(true);
        }
        // Chống tự động quay số nhiều lần cho cùng 1 sự cố trong phiên nhờ Set _autoDialedIncidentIds
        if (Platform.OS !== 'web' && autoCallEnabled && !modalWillCall && !_autoDialedIncidentIds.has(incKey)) {
          _autoDialedIncidentIds.add(incKey);
          const targetPhone = (event.data as any)?.target_phone || EMERGENCY_TEST_PHONE;
          void dialEmergencyNumber(targetPhone).catch((err) => {
            console.warn('[WS] Không thể tự động quay số khẩn cấp:', err);
          });
        }
      }
    }

    // 2c. Sự cố đã tự hồi phục an toàn sau RECHECK (STOOD_DOWN) -> đóng modal leo thang và tắt còi báo động
    else if (event.type === 'INCIDENT_STOOD_DOWN') {
      const incId = event.incident_id || event.data?.id;
      if (incId) {
        useEscalationStore.getState().clearEscalation(incId);
      }
      store.setSirenActive(false);
    }

    // 3. Chỉ số sinh hiệu mô phỏng / đo trực tiếp thời gian thực (Feature 3) -> cập nhật vào useHealthStore qua useVitalStore
    else if (
      (event.type === 'VITALS_UPDATE' || event.type === 'vital_update') &&
      (event.data || (event as any).heart_rate !== undefined || (event as any).bracelet_battery !== undefined)
    ) {
      const d = event.data || (event as any);
      store.setVitals({
        device_id: d.device_id || (event as any).device_id,
        heart_rate: d.heart_rate,
        spo2: d.spo2,
        skin_temp_max: d.body_temp ?? d.skin_temp_max,
        person_count: d.person_count ?? 1,
        fall_detected: Boolean(d.fall_detected),
        acoustic_status: d.sound ?? d.acoustic_status ?? 'Bình thường',
        bracelet_battery: d.bracelet_battery !== undefined ? d.bracelet_battery : d.battery_level !== undefined ? d.battery_level : undefined,
        bracelet_connected: d.bracelet_connected !== undefined ? Boolean(d.bracelet_connected) : (d.bracelet_battery !== undefined ? d.bracelet_battery > 0 : undefined),
        timestamp: d.timestamp ?? Date.now(),
      });
    }

    // 4. Cập nhật chế độ an ninh nhà (Feature 4: AWAY / HOME / NIGHT / ...) & trạng thái tạm tắt chuông (Mute/Snooze)
    else if (event.type === 'SYSTEM_MODE_UPDATE' && event.data) {
      const m = event.data;
      if (m.mode) {
        store.setHouseMode(m.mode);
      }
      if (m.is_mute_alarm !== undefined) {
        store.setAlarmSnooze({ active: Boolean(m.is_mute_alarm) });
      }
    }
  }

  /**
   * Đăng ký một callback lắng nghe sự kiện WebSocket cho component/màn hình.
   * Trả về hàm cleanup (`() => void`) dùng trực tiếp trong `useEffect` để tự hủy đăng ký khi unmount.
   */
  // Đăng ký hàm lắng nghe sự kiện WebSocket và trả về hàm hủy
  subscribe(handler: AlertHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /**
   * Hủy đăng ký thủ công một callback đã thêm qua `subscribe()`.
   */
  // Xóa một hàm lắng nghe khỏi tập handlers của WebSocket
  unsubscribe(handler: AlertHandler): void {
    this.handlers.delete(handler);
  }

  /**
   * Chủ động ngắt kết nối WebSocket: tắt cờ tự nối lại (`shouldReconnect = false`),
   * xóa toàn bộ timer ping/reconnect và đóng socket hiện tại.
   */
  // Tắt tự kết nối lại, xóa timer ping và đóng kết nối WebSocket
  disconnect(): void {
    this.shouldReconnect = false;
    this._clearPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close();
    this.socket = null;
  }

  /**
   * Hủy timer gửi `'ping'` giữ kết nối nếu đang chạy.
   */
  // Hủy bỏ bộ đếm thời gian gửi ping giữ kết nối WebSocket
  private _clearPing(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }
}

/** Instance WebSocket mặc định dùng để nhận cảnh báo & sự kiện hệ thống toàn cục. */
export const alertsWS = new AlertsWebSocket();
/** Alias tương thích ngược trỏ về `alertsWS` (dùng chung một kết nối WebSocket cho cả sinh hiệu). */
export const vitalsWS = alertsWS; // Alias tương thích ngược
