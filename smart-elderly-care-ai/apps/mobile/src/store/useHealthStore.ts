// ==============================================================================
// TỆP: useHealthStore.ts
// PHÂN HỆ: Domain Store quản lý Chỉ số Sinh tồn Thời gian thực & Ngưỡng Cảnh báo AI
// TÁC GIẢ: Phan Nguyễn Giáng My
// MÔ TẢ CHỨC NĂNG:
//   1. Lưu trữ trạng thái chỉ số sinh hiệu tức thời (Nhịp tim, SpO2, Nhiệt độ da,
//      Trạng thái té ngã, Âm thanh môi trường, Dung lượng pin vòng đeo tay BLE).
//   2. Khởi tạo mặc định ở trạng thái rỗng (null) để tránh hiển thị dữ liệu mẫu giả lập
//      khi thiết bị hoặc cơ sở dữ liệu chưa có bản ghi đo thực tế.
//   3. Cung cấp các hàm bất đồng bộ fetchVitals() và fetchSystemMode() đồng bộ với FastAPI.
// ==============================================================================

import { create } from 'zustand';
import { vitalsApi, systemApi } from '../services/api';
import { devicesApi, DeviceConfigBackend } from '../services/deviceService';

// Cấu trúc dữ liệu sinh hiệu thời gian thực nhận từ Vòng tay BLE & Camera AI
export interface VitalData {
  heart_rate: number | null;
  spo2: number | null;
  bp_systolic?: number | null;
  bp_diastolic?: number | null;
  skin_temp_max: number | null;
  person_count: number | null;
  fall_detected: boolean;
  timestamp: number | null;
  steps?: number | null;
  acoustic_status?: string;
  bracelet_battery?: number | null;
  bracelet_connected?: boolean;
  edge_hub_connected?: boolean;
  device_id?: string;
}

// Cấu hình ngưỡng an toàn sinh lý dùng để kích hoạt cảnh báo sớm
export interface AlgoSettings {
  maxHeartRate: number;
  minHeartRate: number;
  minSpO2: number;
  maxBpSystolic?: number;
  minBpSystolic?: number;
  maxBpDiastolic?: number;
  minBpDiastolic?: number;
  maxTemp: number;
  fallAngle: number;
  immobilitySec: number;
}

interface HealthState {
  currentVitals: VitalData;
  isConnected: boolean;
  selectedDate: string;
  algoSettings: AlgoSettings;
  isLoadingVitals: boolean;
  isLoadingMode: boolean;

  // Actions
  fetchVitals: () => Promise<VitalData | null>;
  fetchSystemMode: () => Promise<{ mode: string; is_mute_alarm: boolean; is_camera_privacy: boolean } | null>;
  setVitals: (data: Partial<VitalData>) => void;
  setConnected: (connected: boolean) => void;
  setSelectedDate: (date: string) => void;
  updateAlgoSettings: (settings: Partial<AlgoSettings>) => void;
  /** Thiết bị (vòng đeo) mà ngưỡng hiện tại được lấy về – dùng để refetch khi có thông báo cập nhật */
  thresholdsDeviceId: string | null;
  /** Lấy ngưỡng sinh hiệu mới nhất từ Backend (GET /devices/{id}/config) */
  fetchThresholds: (deviceId?: string | null) => Promise<void>;
  /** Áp ngưỡng nhận được từ server (response API / payload WebSocket) vào algoSettings */
  applyServerThresholds: (t: Partial<DeviceConfigBackend> | null | undefined) => void;
  resetHealthStore: () => void;
}

// Chỉ map các field server thực sự trả về – không dùng giá trị mặc định đè lên dữ liệu server
const SERVER_TO_ALGO: [keyof DeviceConfigBackend, keyof AlgoSettings][] = [
  ['hr_threshold_high', 'maxHeartRate'],
  ['hr_threshold_low', 'minHeartRate'],
  ['spo2_threshold_low', 'minSpO2'],
  ['immobility_seconds', 'immobilitySec'],
];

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

export const useHealthStore = create<HealthState>()((set, get) => ({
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
  isConnected: true,
  selectedDate: '09/07',
  algoSettings: {
    maxHeartRate: 120,
    minHeartRate: 50,
    minSpO2: 90,
    maxBpSystolic: 140,
    minBpSystolic: 90,
    maxBpDiastolic: 90,
    minBpDiastolic: 60,
    maxTemp: 37.8,
    fallAngle: 60,
    immobilitySec: 30,
  },
  thresholdsDeviceId: null,
  isLoadingVitals: false,
  isLoadingMode: false,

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

  setVitals: (data: Partial<VitalData>) =>
    set((state) => ({ currentVitals: { ...state.currentVitals, ...data } })),

  setConnected: (connected: boolean) => set({ isConnected: connected }),

  setSelectedDate: (date: string) => set({ selectedDate: date }),

  updateAlgoSettings: (settings: Partial<AlgoSettings>) =>
    set((state) => ({ algoSettings: { ...state.algoSettings, ...settings } })),

  applyServerThresholds: (t) => {
    const mapped = mapServerThresholds(t);
    if (Object.keys(mapped).length > 0) {
      set((state) => ({ algoSettings: { ...state.algoSettings, ...mapped } }));
    }
  },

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
