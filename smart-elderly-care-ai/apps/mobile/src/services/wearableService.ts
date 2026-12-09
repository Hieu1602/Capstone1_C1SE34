/**
 * ============================================================================
 * TỆP: wearableService.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Dịch vụ kết nối Bluetooth Low Energy (BLE) cho 1 thiết bị đeo tay
 *   nhằm thu thập chỉ số nhịp tim theo chuẩn Bluetooth SIG, giải mã gói tin Base64
 *   thành số đo thực tế và tự động dự phòng (fallback) sang HealthKit khi BLE lỗi.
 * - Ai gọi / Nơi sử dụng:
 *   + `services/wearableIntegration.ts`: Gọi `wearableManager.start()` / `.stop()` và
 *     sử dụng interface `Measurement`.
 *   + `services/multiWearableManager.ts`: Tái sử dụng interface `Measurement` và hàm
 *     `base64ToBytes()` để giải mã dữ liệu cho nhiều thiết bị đeo cùng lúc.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Nạp động `react-native-ble-plx` (bỏ qua nếu đang chạy trên Web để tránh crash).
 *   2. Khi gọi `wearableManager.start(callback)`: xin quyền Bluetooth/Vị trí trên Android
 *      -> quét các thiết bị quảng bá Heart Rate Service (`180D`) -> kết nối thiết bị đầu
 *      tiên tìm thấy -> khám phá GATT services & characteristics.
 *   3. `subscribe()` lắng nghe characteristic `2A37`, giải mã Base64 -> `Uint8Array` ->
 *      đọc bit cờ `0x01` (8-bit hay 16-bit) bằng `DataView` và trả `Measurement` về callback.
 *   4. Nếu kết nối BLE thất bại -> gọi `fallbackHealthKit()` đọc dữ liệu nhịp tim 1 giờ gần nhất.
 * ============================================================================
 */

// Quản lý kết nối BLE đo nhịp tim từ thiết bị đeo, giải mã byte và dự phòng đọc từ HealthKit
/** Biến giữ lớp BleManager nạp động từ `react-native-ble-plx` (null trên Web hoặc khi thiếu native module). */
let BleManagerClass: any = null;
// Nạp động lớp BleManager ngoài nền tảng web và bỏ qua im lặng nếu thiếu module Bluetooth
try {
  if (Platform.OS !== 'web') {
    BleManagerClass = require('react-native-ble-plx')?.BleManager;
  }
} catch {}

/** Kiểu bí danh tạm thời cho BleManager khi nạp động. */
type BleManager = any;
/** Kiểu bí danh tạm thời cho đối tượng thiết bị BLE. */
type Device = any;
/** Kiểu bí danh tạm thời cho đối tượng Subscription theo dõi characteristic. */
type Subscription = any;
import { Platform, PermissionsAndroid } from 'react-native';

/**
 * Cấu trúc một phép đo sinh hiệu đơn lẻ nhận được từ thiết bị đeo tay hoặc HealthKit.
 */
export interface Measurement {
  /** Loại chỉ số sinh hiệu được đo (`'heartRate' | 'spo2' | 'bodyTemperature'`). */
  metric: 'heartRate' | 'spo2' | 'bodyTemperature';
  /** Giá trị số đo được (nhịp tim bpm, SpO2 %, hoặc nhiệt độ °C). */
  value: number;
  /** Thời điểm ghi nhận phép đo. */
  measuredAt: Date;
}

/**
 * Giải mã chuỗi Base64 (định dạng payload chuẩn của `react-native-ble-plx`) thành mảng byte `Uint8Array`.
 * Tự động chọn `atob` trên trình duyệt/Hermes hoặc `Buffer.from` trên môi trường Node/RN có polyfill.
 */
// Giải mã chuỗi Base64 thành mảng byte Uint8Array
export function base64ToBytes(base64: string): Uint8Array {
  const binaryString = typeof atob !== 'undefined'
    ? atob(base64)
    : Buffer.from(base64, 'base64').toString('binary');
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

/**
 * Lớp quản lý kết nối BLE đơn thiết bị, đọc và giải mã nhịp tim từ vòng đeo tay thông minh.
 */
// Lớp quản lý kết nối BLE và đọc nhịp tim từ thiết bị đeo
export class WearableManager {
  /** Thực thể BleManager quản lý quét và kết nối Bluetooth (khởi tạo lười khi cần). */
  private manager: BleManager | null = null;
  /** Thiết bị BLE hiện đang kết nối (null nếu chưa kết nối hoặc đã ngắt). */
  private device: Device | null = null;
  /** Danh sách subscription đang lắng nghe characteristic để hủy sạch khi gọi `stop()`. */
  private subscriptions: Subscription[] = [];

  /** UUID chuẩn Bluetooth SIG cho dịch vụ Nhịp tim (Heart Rate Service). */
  static HEART_RATE_SERVICE = '180D';
  /** UUID chuẩn Bluetooth SIG cho đặc tính đo Nhịp tim (Heart Rate Measurement). */
  static HEART_RATE_CHAR = '2A37';
  /** UUID chuẩn Bluetooth SIG cho dịch vụ SpO2 (Pulse Oximeter Service). */
  static SPO2_SERVICE = '1822';
  /** UUID chuẩn Bluetooth SIG cho đặc tính SpO2 liên tục. */
  static SPO2_CHAR = '2A5F';
  /** UUID chuẩn Bluetooth SIG cho dịch vụ Nhiệt độ cơ thể (Health Thermometer). */
  static TEMPERATURE_SERVICE = '1809';
  /** UUID chuẩn Bluetooth SIG cho đặc tính đo Nhiệt độ. */
  static TEMPERATURE_CHAR = '2A1C';

  /**
   * Khởi tạo (nếu chưa có) và trả về đối tượng `BleManager` trên Android/iOS.
   * Trả về `null` trên Web hoặc khi không có module BLE native.
   */
  // Khởi tạo và trả về đối tượng BleManager trên thiết bị di động
  private getManager(): BleManager | null {
    // Bỏ qua khởi tạo Bluetooth BLE trên nền tảng Web hoặc khi thiếu module BleManager để tránh crash ứng dụng
    if (Platform.OS === 'web' || !BleManagerClass) return null;
    if (!this.manager) {
      // Bắt lỗi khi khởi tạo instance BleManager trên thiết bị di động và ghi cảnh báo mà không làm sập luồng đo
      try {
        this.manager = new BleManagerClass();
      } catch (e) {
        console.warn('[Wearable] BleManager init error:', e);
      }
    }
    return this.manager;
  }

  /**
   * Yêu cầu các quyền runtime trên Android (`BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`, `ACCESS_FINE_LOCATION`).
   * Trả về `true` nếu toàn bộ quyền được chấp thuận (hoặc trên iOS/Web).
   */
  // Xin quyền quét Bluetooth và vị trí trên hệ điều hành Android
  private async requestPermissions(): Promise<boolean> {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);
      return Object.values(granted).every(v => v === PermissionsAndroid.RESULTS.GRANTED);
    }
    return true;
  }

  /**
   * Bắt đầu quét thiết bị có dịch vụ Nhịp tim (`180D`), kết nối thiết bị đầu tiên tìm thấy
   * và lắng nghe số đo; nếu kết nối lỗi sẽ tự động chuyển sang đọc dữ liệu từ HealthKit.
   */
  // Quét, kết nối thiết bị nhịp tim BLE và dự phòng bằng HealthKit
  async start(callback: (m: Measurement) => void): Promise<void> {
    const mgr = this.getManager();
    if (!mgr) return;
    const hasPerm = await this.requestPermissions();
    if (!hasPerm) return;

    mgr.startDeviceScan(
      [WearableManager.HEART_RATE_SERVICE],
      null,
      async (error: any, device: any) => {
        if (error || !device) return;
        // Dừng quét ngay khi tìm được 1 thiết bị phù hợp để tiết kiệm tài nguyên Bluetooth
        mgr.stopDeviceScan();
        // Bắt lỗi kết nối hoặc khám phá dịch vụ BLE với vòng đeo tay để tự động chuyển sang đọc HealthKit dự phòng
        try {
          const connected = await device.connect();
          await connected.discoverAllServicesAndCharacteristics();
          this.device = connected;
          this.subscribe(connected, callback);
        } catch (e) {
          console.warn('[Wearable] Connection failed', e);
          // Chuyển sang đọc dữ liệu nhịp tim từ HealthKit dự phòng khi kết nối trực tiếp vòng đeo tay BLE thất bại
          this.fallbackHealthKit(callback);
        }
      }
    );
  }

  /**
   * Đăng ký theo dõi characteristic `2A37` (Heart Rate Measurement) và giải mã gói byte
   * theo đặc tả Bluetooth SIG (bit 0 của byte Flags cho biết nhịp tim 8-bit hay 16-bit).
   */
  // Đăng ký nhận và giải mã dữ liệu nhịp tim từ characteristic BLE
  private subscribe(device: Device, callback: (m: Measurement) => void) {
    const sub = device.monitorCharacteristicForService(
      WearableManager.HEART_RATE_SERVICE,
      WearableManager.HEART_RATE_CHAR,
      (error: any, characteristic: any) => {
        if (error || !characteristic?.value) return;
        const bytes = base64ToBytes(characteristic.value);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const flags = view.getUint8(0);
        const hr16 = flags & 0x01;
        const value = hr16 ? view.getUint16(1, true) : view.getUint8(1);
        callback({ metric: 'heartRate', value, measuredAt: new Date() });
      }
    );
    this.subscriptions.push(sub);
  }

  /**
   * Phương án dự phòng: Đọc bản ghi nhịp tim gần nhất trong vòng 60 phút qua từ HealthKit / Health Connect
   * khi kết nối trực tiếp vòng đeo tay BLE thất bại. Bỏ qua trên Web để tránh lỗi TurboModuleRegistry.
   */
  // Đọc dữ liệu nhịp tim gần nhất từ HealthKit khi BLE thất bại
  private async fallbackHealthKit(callback: (m: Measurement) => void) {
    if (Platform.OS === 'web') return;
    // Tải động module HealthKit và đọc chỉ số nhịp tim dự phòng, bắt lỗi tương thích tránh crash trên Web TurboModuleRegistry
    try {
      // Dynamic import to prevent crash on Web TurboModuleRegistry
      const mod = require('@mbdayo/react-native-health-kits');
      const HealthKits = mod.default || mod;
      if (!HealthKits?.readData) return;

      const records = await HealthKits.readData({
        type: 'heartRate',
        startDate: new Date(Date.now() - 60 * 60 * 1000),
        endDate: new Date(),
      });
      if (Array.isArray(records) && records.length > 0) {
        const latest = records[records.length - 1] as any;
        const val = typeof latest.value === 'number' ? latest.value : (latest.heartRate ?? 0);
        const dt = latest.date || latest.startDate || latest.endTime || Date.now();
        callback({ metric: 'heartRate', value: val, measuredAt: new Date(dt) });
      }
    } catch (e) {
      console.warn('[Wearable] HealthKit fallback failed', e);
    }
  }

  /**
   * Dọn dẹp toàn bộ kết nối BLE: hủy các subscription lắng nghe, ngắt kết nối thiết bị
   * và dừng quá trình quét Bluetooth (nếu đang chạy).
   */
  // Hủy đăng ký, ngắt kết nối thiết bị và dừng quét BLE
  async stop(): Promise<void> {
    this.subscriptions.forEach(s => s.remove());
    this.subscriptions = [];
    if (this.device) {
      await this.device.cancelConnection().catch(() => {});
      this.device = null;
    }
    this.manager?.stopDeviceScan();
  }
}

/**
 * Instance singleton mặc định dùng cho luồng đo đơn thiết bị trong `wearableIntegration.ts`.
 */
export const wearableManager = new WearableManager();
