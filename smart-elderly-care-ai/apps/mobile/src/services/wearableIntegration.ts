/**
 * ============================================================================
 * TỆP: wearableIntegration.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Đường ống (Pipeline) xử lý dữ liệu sinh hiệu thống nhất từ vòng đeo tay
 *   Bluetooth BLE và Health Connect trước khi hiển thị lên UI và lưu lên server.
 * - Ai gọi / Nơi sử dụng:
 *   + `features/devices/screens/AddDeviceScreen.tsx`: Import `startWearablePipeline` và
 *     `processAndUploadVital` để nhận dữ liệu từ vòng đeo tay vừa ghép nối.
 *   + Phụ thuộc: `wearableManager` (`./wearableService`), `vitalsApi` (`./api`),
 *     và `useHealthStore` (`../store/useHealthStore`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Nhận đầu vào thô (`RawVitalInput`) từ BLE callback hoặc Health Connect batch.
 *   2. Bước 1 (`normalizeVitalData`): Chuẩn hóa tên trường, làm tròn nhịp tim/SpO2,
 *      làm tròn 1 chữ số thập phân cho thân nhiệt về dạng `NormalizedVital`.
 *   3. Bước 2 (`validateVitalData`): Lọc nhiễu cảm biến ngoài ngưỡng sinh lý an toàn
 *      (Nhịp tim 30-220 bpm, SpO2 50-100%, Thân nhiệt 30.0-45.0°C).
 *   4. Bước 3: Cập nhật ngay vào `useHealthStore` để Dashboard hiển thị tức thì.
 *   5. Bước 4: Gửi qua `vitalsApi.createVital()` lên FastAPI Backend lưu TimescaleDB/PostgreSQL.
 * ============================================================================
 */

import { wearableManager, Measurement } from './wearableService';
import { vitalsApi } from './api';
import { useHealthStore } from '../store/useHealthStore';

/**
 * Kiểu dữ liệu sinh hiệu đầu vào dạng thô (hỗ trợ cả bản ghi đơn lẻ từ BLE lẫn object gộp từ Health Connect).
 */
export interface RawVitalInput {
  /** Mã định danh thiết bị đo (nếu thiếu sẽ dùng `defaultDeviceId`). */
  deviceId?: string;
  /** Tên loại chỉ số khi nhận từng bản ghi lẻ từ BLE (`'heartRate' | 'spo2' | 'bodyTemperature' | 'skin_temp_max' | 'steps'`). */
  metric?: string; // 'heartRate' | 'spo2' | 'bodyTemperature' | 'skin_temp_max' | 'steps'
  /** Giá trị số đi kèm trường `metric`. */
  value?: number;
  /** Nhịp tim (bpm) nếu truyền theo dạng batch object. */
  heartRate?: number;
  /** Nồng độ oxy trong máu (%) nếu truyền theo dạng batch object. */
  spo2?: number;
  /** Nhiệt độ cơ thể/bề mặt da (°C) nếu truyền theo dạng batch object. */
  bodyTemperature?: number;
  /** Cờ phát hiện té ngã từ gia tốc kế thiết bị đeo. */
  fallDetected?: boolean;
  /** Phần trăm pin còn lại của vòng đeo tay (0-100). */
  battery?: number;
  /** Dấu thời gian đo tính bằng mili-giây (Unix epoch ms). */
  timestamp?: number;
}

/**
 * Kiểu dữ liệu sinh hiệu đã được chuẩn hóa theo đúng schema của hệ thống SECA & API Backend.
 */
export interface NormalizedVital {
  /** Mã thiết bị chuẩn hóa gửi kèm lên API. */
  device_id: string;
  /** Nhịp tim đã làm tròn thành số nguyên (bpm). */
  heart_rate?: number;
  /** Nồng độ oxy SpO2 đã làm tròn thành số nguyên (%). */
  spo2?: number;
  /** Nhiệt độ da/cơ thể làm tròn 1 chữ số thập phân (°C). */
  skin_temp_max?: number;
  /** Cờ xác định té ngã (`true` nếu có té ngã). */
  fall_detected?: boolean;
  /** Phần trăm pin của vòng đeo tay (%). */
  bracelet_battery?: number;
  /** Mốc thời gian ghi nhận (Unix epoch ms). */
  timestamp: number;
}

/**
 * BƯỚC 1: Chuẩn hóa dữ liệu (Data Normalization)
 * Chuyển đổi các định dạng khác nhau từ BLE hoặc Health Connect về schema chuẩn của SECA
 */
export function normalizeVitalData(input: RawVitalInput, defaultDeviceId: string = 'smartwatch-ble'): NormalizedVital {
  const norm: NormalizedVital = {
    device_id: input.deviceId || defaultDeviceId,
    timestamp: input.timestamp || Date.now(),
  };

  // Nếu input đến từ callback Measurement của BLE
  if (input.metric && typeof input.value === 'number') {
    if (input.metric === 'heartRate') norm.heart_rate = Math.round(input.value);
    if (input.metric === 'spo2') norm.spo2 = Math.round(input.value);
    if (input.metric === 'bodyTemperature' || input.metric === 'skin_temp_max') {
      norm.skin_temp_max = parseFloat(input.value.toFixed(1));
    }
  }

  // Nếu input là object chứa nhiều trường (từ Health Connect / batch)
  if (typeof input.heartRate === 'number') norm.heart_rate = Math.round(input.heartRate);
  if (typeof input.spo2 === 'number') norm.spo2 = Math.round(input.spo2);
  if (typeof input.bodyTemperature === 'number') norm.skin_temp_max = parseFloat(input.bodyTemperature.toFixed(1));
  if (typeof input.fallDetected === 'boolean') norm.fall_detected = input.fallDetected;
  if (typeof input.battery === 'number') norm.bracelet_battery = input.battery;

  return norm;
}

/**
 * BƯỚC 2: Kiểm tra tính hợp lệ (Data Validation)
 * Loại bỏ nhiễu cảm biến, giá trị lỗi kỹ thuật ngoài ngưỡng sinh lý an toàn
 */
export function validateVitalData(data: NormalizedVital): boolean {
  // Kiểm tra nhịp tim: 30 - 220 bpm
  if (data.heart_rate !== undefined) {
    if (data.heart_rate < 30 || data.heart_rate > 220) {
      console.warn(`[Validation] Nhịp tim bất thường/nhiễu: ${data.heart_rate} bpm (bị loại)`);
      return false;
    }
  }

  // Kiểm tra nồng độ oxy SpO2: 50% - 100%
  if (data.spo2 !== undefined) {
    if (data.spo2 < 50 || data.spo2 > 100) {
      console.warn(`[Validation] SpO2 bất thường/nhiễu: ${data.spo2}% (bị loại)`);
      return false;
    }
  }

  // Kiểm tra nhiệt độ bề mặt da / thân nhiệt: 30.0 - 45.0 độ C
  if (data.skin_temp_max !== undefined) {
    if (data.skin_temp_max < 30.0 || data.skin_temp_max > 45.0) {
      console.warn(`[Validation] Thân nhiệt bất thường/nhiễu: ${data.skin_temp_max}°C (bị loại)`);
      return false;
    }
  }

  return true;
}

/**
 * BƯỚC 3 & 4: Xử lý toàn vẹn luồng (Chuẩn hóa -> Kiểm tra -> Cập nhật Store & Gửi FastAPI).
 * Trả về `true` nếu dữ liệu hợp lệ và đã tải lên server thành công; `false` nếu bị loại do nhiễu hoặc lỗi mạng.
 */
export async function processAndUploadVital(raw: RawVitalInput, defaultDeviceId: string = 'smartwatch-ble'): Promise<boolean> {
  // 1. Chuẩn hóa dữ liệu
  const normalized = normalizeVitalData(raw, defaultDeviceId);

  // 2. Kiểm tra tính hợp lệ
  if (!validateVitalData(normalized)) {
    return false;
  }

  // 3. Cập nhật Dashboard Mobile ngay lập tức (chỉ ghi đè các trường thực sự có trong bản ghi này)
  const vitalsToSet: any = {
    bracelet_connected: true,
    timestamp: normalized.timestamp,
  };
  if (normalized.heart_rate !== undefined) vitalsToSet.heart_rate = normalized.heart_rate;
  if (normalized.spo2 !== undefined) vitalsToSet.spo2 = normalized.spo2;
  if (normalized.skin_temp_max !== undefined) vitalsToSet.skin_temp_max = normalized.skin_temp_max;
  if (normalized.fall_detected !== undefined) vitalsToSet.fall_detected = normalized.fall_detected;
  if (normalized.bracelet_battery !== undefined) vitalsToSet.bracelet_battery = normalized.bracelet_battery;

  useHealthStore.getState().setVitals(vitalsToSet);

  // 4. Gửi lên FastAPI Backend lưu vào TimescaleDB / PostgreSQL; bắt lỗi mạng để không crash luồng đo BLE
  try {
    await vitalsApi.createVital({
      device_id: normalized.device_id,
      heart_rate: normalized.heart_rate,
      spo2: normalized.spo2,
      skin_temp_max: normalized.skin_temp_max,
      fall_detected: normalized.fall_detected,
    });
    return true;
  } catch (err) {
    console.warn('[VitalsPipeline] Gửi dữ liệu lên FastAPI thất bại:', err);
    return false;
  }
}

/**
 * Khởi động pipeline lắng nghe stream đo liên tục từ phần cứng BLE (qua `wearableManager.start`).
 * Mỗi chỉ số nhận được sẽ tự động đi qua `processAndUploadVital` gắn với `deviceId`.
 */
export const startWearablePipeline = async (deviceId?: string) => {
  const targetId = deviceId || 'ble-smartband-001';

  // Nhận chỉ số đo từ thiết bị đeo, chuẩn hóa dữ liệu sinh tồn và tải lên máy chủ theo deviceId
  const callback = async (m: Measurement) => {
    await processAndUploadVital({
      deviceId: targetId,
      metric: m.metric,
      value: m.value,
      timestamp: m.measuredAt.getTime(),
    }, targetId);
  };

  await wearableManager.start(callback);
};

/**
 * Dừng hoàn toàn luồng thu thập dữ liệu từ vòng đeo tay BLE và hủy đăng ký GATT.
 */
// Gọi dừng luồng thu thập dữ liệu từ thiết bị đeo tay
export const stopWearablePipeline = async () => {
  await wearableManager.stop();
};
