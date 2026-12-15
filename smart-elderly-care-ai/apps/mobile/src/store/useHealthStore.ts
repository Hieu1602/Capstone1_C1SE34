/**
 * ============================================================================
 * TỆP: useHealthStore.ts
 * PHÂN HỆ: Domain Store quản lý Chỉ số Sinh tồn Thời gian thực & Ngưỡng Cảnh báo AI
 * TÁC GIẢ: Phan Nguyễn Giáng My
 * TỔNG QUAN FILE:
 * - Vai trò: Store Zustand lưu trữ chỉ số sinh hiệu tức thời (`currentVitals`),
 *   trạng thái kết nối (`isConnected`), ngày đang lọc (`selectedDate`) và cấu hình
 *   ngưỡng cảnh báo sinh lý (`algoSettings`) đồng bộ với cấu hình thiết bị backend.
 * - Ai gọi / Nơi sử dụng:
 *   + `store/useVitalStore.ts` & `store/index.ts`: Gom và re-export ra các màn hình.
 *   + `services/wearableIntegration.ts` & `services/appleWatchService.ts`: Gọi `setVitals()`
 *     để cập nhật ngay chỉ số đo từ vòng đeo tay BLE / Apple Watch lên Dashboard.
 *   + `services/websocket.ts` & `services/fcm.ts`: Gọi `fetchThresholds()` khi có sự kiện
 *     `DEVICE_CONFIG_UPDATED` từ server.
 *   + `features/alerts/components/AlertDetailModal.tsx`, `features/health/components/HealthTrendsCard.tsx`,
 *     `features/devices/screens/AlgoConfigScreen.tsx`: Đọc `currentVitals`, `algoSettings`,
 *     gọi `fetchVitals()`, `fetchThresholds()`.
 *   + `store/useAuthStore.ts`, `store/useDeviceStore.ts`, `RegisterScreen.tsx`: Gọi
 *     `resetHealthStore()` khi đăng xuất hoặc mất quyền căn nhà (HTTP 404).
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. `currentVitals` khởi tạo mặc định là `null` / `false` (không dùng số liệu giả lập).
 *   2. `fetchVitals()`: Chống gọi trùng với cờ `isLoadingVitals`, kiểm tra bản ghi có nằm
 *      trong vòng 2 phút gần nhất (`isFresh`) hay không; nếu quá cũ hoặc lỗi mạng khi cache
 *      đã hết hạn 2 phút -> đưa các chỉ số về `null` và `bracelet_connected: false`.
 *   3. `fetchThresholds()`: Gọi `devicesApi.getDeviceConfig(devId)` -> chuyển đổi qua
 *      `mapServerThresholds()` -> trộn vào `algoSettings` bằng `applyServerThresholds()`
 *      (có kiểm tra `thresholdsDeviceId === devId` để loại bỏ response trễ).
 * ============================================================================
 */

import { create } from 'zustand';
import { vitalsApi, systemApi } from '../services/api';
import { devicesApi, DeviceConfigBackend } from '../services/deviceService';

/**
 * Cấu trúc dữ liệu sinh hiệu thời gian thực nhận từ Vòng tay BLE, Apple Watch & Camera AI.
 */
// Cấu trúc dữ liệu sinh hiệu thời gian thực nhận từ Vòng tay BLE & Camera AI
export interface VitalData {
  /** Nhịp tim hiện tại (bpm), `null` nếu chưa có dữ liệu mới trong 2 phút. */
  heart_rate: number | null;
  /** Nồng độ oxy bão hòa trong máu SpO2 (%), `null` nếu chưa có dữ liệu mới. */
  spo2: number | null;
  /** Huyết áp tâm thu (mmHg), tùy chọn nếu thiết bị hỗ trợ. */
  bp_systolic?: number | null;
  /** Huyết áp tâm trương (mmHg), tùy chọn nếu thiết bị hỗ trợ. */
  bp_diastolic?: number | null;
  /** Nhiệt độ da / thân nhiệt tối đa đo được (°C). */
  skin_temp_max: number | null;
  /** Số người phát hiện trong khung hình camera AI. */
  person_count: number | null;
  /** Cờ xác định có đang phát hiện té ngã hay không. */
  fall_detected: boolean;
  /** Dấu thời gian ghi nhận bản ghi sinh hiệu gần nhất (Unix epoch ms). */
  timestamp: number | null;
  /** Số bước chân trong ngày (nếu thiết bị đeo có truyền lên). */
  steps?: number | null;
  /** Trạng thái phân tích âm thanh môi trường (ví dụ: `'Bình thường'`, `'Phát hiện tiếng kêu cứu'`). */
  acoustic_status?: string;
  /** Phần trăm pin còn lại của vòng đeo tay (0-100%, `null` khi ngắt kết nối). */
  bracelet_battery?: number | null;
  /** Cờ cho biết vòng đeo tay có đang kết nối và gửi dữ liệu tươi mới hay không. */
  bracelet_connected?: boolean;
  /** Cờ trạng thái kết nối của bộ xử lý biên Edge Hub. */
  edge_hub_connected?: boolean;
  /** ID thiết bị phát sinh bản ghi sinh hiệu này. */
  device_id?: string;
}

/**
 * Cấu hình ngưỡng an toàn sinh lý dùng để kích hoạt cảnh báo sớm và tô màu biểu đồ.
 */
// Cấu hình ngưỡng an toàn sinh lý dùng để kích hoạt cảnh báo sớm
export interface AlgoSettings {
  /** Ngưỡng nhịp tim cao tối đa cho phép (bpm). */
  maxHeartRate: number;
  /** Ngưỡng nhịp tim thấp tối thiểu cho phép (bpm). */
  minHeartRate: number;
  /** Cao hơn `maxHeartRate` bao nhiêu bpm thì báo khẩn cấp. */
  criticalMarginHigh: number;
  /** Thấp hơn `minHeartRate` bao nhiêu bpm thì báo khẩn cấp. */
  criticalMarginLow: number;
  /** Ngưỡng SpO2 thấp tối thiểu trước khi báo động (%). */
  minSpO2: number;
  /** Ngưỡng huyết áp tâm thu cao tối đa (mmHg). */
  maxBpSystolic?: number;
  /** Ngưỡng huyết áp tâm thu thấp tối thiểu (mmHg). */
  minBpSystolic?: number;
  /** Ngưỡng huyết áp tâm trương cao tối đa (mmHg). */
  maxBpDiastolic?: number;
  /** Ngưỡng huyết áp tâm trương thấp tối thiểu (mmHg). */
  minBpDiastolic?: number;
  /** Ngưỡng thân nhiệt tối đa cảnh báo sốt (°C). */
  maxTemp: number;
  /** Góc nghiêng cơ thể kích hoạt phát hiện té ngã (độ). */
  fallAngle: number;
  /** Thời gian bất động sau ngã tính bằng giây trước khi xác nhận sự cố. */
  immobilitySec: number;
}

/**
 * Định nghĩa toàn bộ State và Actions của `useHealthStore`.
 */
interface HealthState {
  /** Tập chỉ số sinh hiệu thời gian thực đang hiển thị trên ứng dụng. */
  currentVitals: VitalData;
  /** Cờ trạng thái kết nối luồng dữ liệu sức khỏe tổng quát. */
  isConnected: boolean;
  /** Ngày đang chọn xem biểu đồ/báo cáo (định dạng `'DD/MM'`). */
  selectedDate: string;
  /** Bộ ngưỡng cảnh báo thuật toán hiện hành. */
  algoSettings: AlgoSettings;
  /** Cờ khóa chống gọi trùng `fetchVitals()` khi đang có request chạy. */
  isLoadingVitals: boolean;
  /** Cờ báo trạng thái đang tải chế độ vận hành hệ thống (`fetchSystemMode()`). */
  isLoadingMode: boolean;

  // Actions
  /** Tải chỉ số sinh hiệu hiện tại từ backend (kiểm tra tính tươi mới trong vòng 2 phút). */
  fetchVitals: () => Promise<VitalData | null>;
  /** Tải chế độ vận hành hiện tại của hệ thống từ backend (`systemApi.getMode`). */
  fetchSystemMode: () => Promise<{ mode: string; is_mute_alarm: boolean; is_camera_privacy: boolean } | null>;
  /** Trộn (merge) một phần dữ liệu sinh hiệu mới (từ WebSocket/BLE) vào `currentVitals`. */
  setVitals: (data: Partial<VitalData>) => void;
  /** Cập nhật cờ `isConnected`. */
  setConnected: (connected: boolean) => void;
  /** Đổi ngày đang chọn trên màn hình theo dõi sức khỏe. */
  setSelectedDate: (date: string) => void;
  /** Cập nhật cục bộ một phần cấu hình ngưỡng cảnh báo `algoSettings`. */
  updateAlgoSettings: (settings: Partial<AlgoSettings>) => void;
  /** Thiết bị (vòng đeo) mà ngưỡng hiện tại được lấy về – dùng để refetch khi có thông báo cập nhật */
  thresholdsDeviceId: string | null;
  /** Lấy ngưỡng sinh hiệu mới nhất từ Backend (GET /devices/{id}/config) */
  fetchThresholds: (deviceId?: string | null) => Promise<void>;
  /** Áp ngưỡng nhận được từ server (response API / payload WebSocket) vào algoSettings */
  applyServerThresholds: (t: Partial<DeviceConfigBackend> | null | undefined) => void;
  /** Đặt lại `currentVitals` và các cờ tải về trạng thái rỗng ban đầu (khi đăng xuất / đổi nhà). */
  resetHealthStore: () => void;
}

/**
 * Bảng ánh xạ tên trường cấu hình từ API Backend (`DeviceConfigBackend`) sang `AlgoSettings` của client.
 * Chỉ map những field server thực sự trả về để không lấy giá trị mặc định đè mất dữ liệu server.
 */
// Chỉ map các field server thực sự trả về – không dùng giá trị mặc định đè lên dữ liệu server
const SERVER_TO_ALGO: [keyof DeviceConfigBackend, keyof AlgoSettings][] = [
  ['hr_threshold_high', 'maxHeartRate'],
  ['hr_threshold_low', 'minHeartRate'],
  ['hr_critical_margin_high', 'criticalMarginHigh'],
  ['hr_critical_margin_low', 'criticalMarginLow'],
  ['spo2_threshold_low', 'minSpO2'],
  ['immobility_seconds', 'immobilitySec'],
];

/**
 * Chuyển đổi object cấu hình ngưỡng nhận từ backend sang các trường số hợp lệ của `AlgoSettings`.
 */
// Chuyển đổi cấu hình ngưỡng cảnh báo từ backend sang định dạng thuật toán
export function mapServerThresholds(t: Partial<DeviceConfigBackend> | null | undefined): Partial<AlgoSettings> {
  const out: Partial<AlgoSettings> = {};
  if (!t) return out;
  for (const [src, dst] of SERVER_TO_ALGO) {
    const n = Number((t as any)[src]);
    if ((t as any)[src] !== null && (t as any)[src] !== undefined && Number.isFinite(n)) {
      (out as any)[dst] = n;
    }
  }
  return out;
}

/**
 * Store Zustand quản lý chỉ số sinh hiệu hiện tại và ngưỡng cảnh báo AI cho người cao tuổi.
 */
export const useHealthStore = create<HealthState>()((set, get) => ({
  /** Giá trị sinh hiệu ban đầu để rỗng (`null`) cho tới khi nhận bản ghi thực tế từ thiết bị/API. */
  currentVitals: {
    heart_rate: null,
    spo2: null,
    bp_systolic: null,
    bp_diastolic: null,
    skin_temp_max: null,
    person_count: null,
    fall_detected: false,
    timestamp: null,
    acoustic_status: 'Bình thường',
    bracelet_battery: null,
    bracelet_connected: false,
    edge_hub_connected: false,
  },
  /** Trạng thái kết nối khởi tạo. */
  isConnected: true,
  /** Ngày mặc định ban đầu. */
  selectedDate: '09/07',
  /** Giá trị ngưỡng sinh lý mặc định trước khi tải được cấu hình riêng của thiết bị từ server. */
  algoSettings: {
    maxHeartRate: 120,
    minHeartRate: 50,
    criticalMarginHigh: 20,
    criticalMarginLow: 5,
    minSpO2: 90,
    maxBpSystolic: 140,
    minBpSystolic: 90,
    maxBpDiastolic: 90,
    minBpDiastolic: 60,
    maxTemp: 37.8,
    fallAngle: 60,
    immobilitySec: 30,
  },
  /** ID thiết bị đang gắn ngưỡng hiện tại (null nếu chưa fetch). */
  thresholdsDeviceId: null,
  /** Trạng thái đang tải sinh hiệu ban đầu là `false`. */
  isLoadingVitals: false,
  /** Trạng thái đang tải chế độ hệ thống ban đầu là `false`. */
  isLoadingMode: false,

  /**
   * Tải chỉ số sinh hiệu mới nhất từ `vitalsApi.getCurrent()`:
   * - Nếu đã có request chạy thì bỏ qua (tránh race condition).
   * - Chỉ giữ chỉ số nếu bản ghi được đo trong vòng 2 phút gần nhất (`isFresh`).
   * - Khi mất mạng: giữ cache nếu bản ghi cũ vẫn còn trong hạn 2 phút, ngược lại xóa về `null`.
   */
  fetchVitals: async () => {
    // Chặn gọi trùng fetchVitals khi đang có request tải chỉ số sinh hiệu chưa hoàn tất để tránh race condition
    if (get().isLoadingVitals) return null;
    set({ isLoadingVitals: true });
    // Lấy chỉ số sinh tồn mới nhất trong 2 phút, bắt lỗi mạng để xóa dữ liệu cũ tránh hiển thị sai.
    try {
      const res = await vitalsApi.getCurrent();
      if (res.data) {
        const d = res.data;
        // Kiểm tra tính tươi mới của bản ghi: Chỉ coi là dữ liệu trực tiếp nếu ghi nhận trong vòng 2 phút gần nhất
        const vTime = d.time || d.recorded_at || d.timestamp;
        const timeMs = vTime ? (typeof vTime === 'number' ? vTime : new Date(vTime).getTime()) : 0;
        const isFresh = timeMs > 0 && Math.abs(Date.now() - timeMs) <= 2 * 60 * 1000;
        const isConnected = Boolean(d.bracelet_connected && isFresh);

        const updatedVitals: VitalData = {
          heart_rate: isFresh ? (d.heart_rate ?? null) : null,
          spo2: isFresh ? (d.spo2 ?? null) : null,
          bp_systolic: isFresh ? (d.bp_systolic ?? null) : null,
          bp_diastolic: isFresh ? (d.bp_diastolic ?? null) : null,
          skin_temp_max: isFresh ? (d.skin_temp_max ?? d.body_temp ?? null) : null,
          person_count: d.person_count ?? 0,
          fall_detected: isFresh ? Boolean(d.fall_detected) : false,
          timestamp: isFresh ? (d.timestamp ?? timeMs) : null,
          steps: isFresh ? (d.steps ?? null) : null,
          acoustic_status: d.sound ?? 'Bình thường',
          bracelet_battery: isConnected ? (d.bracelet_battery ?? null) : null,
          bracelet_connected: isConnected,
          edge_hub_connected: d.edge_hub_connected !== undefined ? Boolean(d.edge_hub_connected) : true,
        };
        set({ currentVitals: updatedVitals, isLoadingVitals: false });
        return updatedVitals;
      }
    } catch (e) {
      if (__DEV__) {
        console.log('fetchVitals API fallback:', e instanceof Error ? e.message : e);
      }
      set((state) => {
        const ts = state.currentVitals.timestamp;
        const stillFresh = Boolean(ts && Math.abs(Date.now() - ts) <= 2 * 60 * 1000);
        if (stillFresh) {
          return { isLoadingVitals: false };
        }
        return {
          currentVitals: {
            ...state.currentVitals,
            heart_rate: null,
            spo2: null,
            skin_temp_max: null,
            bracelet_connected: false,
            bracelet_battery: null,
          },
          isLoadingVitals: false,
        };
      });
    }
    set({ isLoadingVitals: false });
    return null;
  },

  /** Lấy chế độ vận hành hiện tại của hệ thống từ API `systemApi.getMode()`. */
  fetchSystemMode: async () => {
    set({ isLoadingMode: true });
    // Gọi API lấy chế độ vận hành hệ thống và tắt trạng thái tải dự phòng nếu kết nối máy chủ thất bại.
    try {
      const res = await systemApi.getMode();
      if (res.data) {
        set({ isLoadingMode: false });
        return res.data;
      }
    } catch (e) {
      console.warn('fetchSystemMode API fallback:', e);
    }
    set({ isLoadingMode: false });
    return null;
  },

  /** Trộn các trường sinh hiệu mới nhận được vào `currentVitals` (giữ nguyên các trường không truyền). */
  setVitals: (data: Partial<VitalData>) =>
    set((state) => ({ currentVitals: { ...state.currentVitals, ...data } })),

  /** Cập nhật trạng thái kết nối `isConnected`. */
  setConnected: (connected: boolean) => set({ isConnected: connected }),

  /** Đổi ngày được chọn xem lịch sử sinh hiệu. */
  setSelectedDate: (date: string) => set({ selectedDate: date }),

  /** Cập nhật một phần cấu hình ngưỡng `algoSettings` ngay trên client. */
  updateAlgoSettings: (settings: Partial<AlgoSettings>) =>
    set((state) => ({ algoSettings: { ...state.algoSettings, ...settings } })),

  /** Chuyển đổi dữ liệu cấu hình từ server qua `mapServerThresholds()` và cập nhật vào `algoSettings`. */
  applyServerThresholds: (t) => {
    const mapped = mapServerThresholds(t);
    if (Object.keys(mapped).length > 0) {
      set((state) => ({ algoSettings: { ...state.algoSettings, ...mapped } }));
    }
  },

  /**
   * Tải ngưỡng cảnh báo sinh hiệu của một thiết bị từ backend (`devicesApi.getDeviceConfig`):
   * - Nếu không truyền `deviceId`, sử dụng lại `thresholdsDeviceId` đã lưu trước đó.
   * - Kiểm tra `get().thresholdsDeviceId === devId` sau khi await để bỏ qua phản hồi trễ nếu user vừa đổi thiết bị.
   */
  fetchThresholds: async (deviceId) => {
    const devId = deviceId || get().thresholdsDeviceId;
    if (!devId) return;
    if (devId !== get().thresholdsDeviceId) set({ thresholdsDeviceId: devId });
    // Tải cấu hình ngưỡng cảnh báo thiết bị, bỏ qua phản hồi trễ khi đổi thiết bị và bắt lỗi mạng dự phòng.
    try {
      const res = await devicesApi.getDeviceConfig(devId);
      // Bỏ qua response trễ nếu người dùng đã chuyển sang thiết bị khác trong lúc chờ
      if (get().thresholdsDeviceId === devId) get().applyServerThresholds(res.data);
    } catch (e) {
      console.warn('fetchThresholds API fallback:', e);
    }
  },

  /** Đưa toàn bộ chỉ số `currentVitals` và cờ loading về giá trị rỗng ban đầu (khi đăng xuất / đổi tài khoản). */
  resetHealthStore: () =>
    set({
      currentVitals: {
        heart_rate: null,
        spo2: null,
        bp_systolic: null,
        bp_diastolic: null,
        skin_temp_max: null,
        person_count: null,
        fall_detected: false,
        timestamp: null,
        acoustic_status: 'Bình thường',
        bracelet_battery: null,
        bracelet_connected: false,
        edge_hub_connected: false,
      },
      isLoadingVitals: false,
      isLoadingMode: false,
    }),
}));
