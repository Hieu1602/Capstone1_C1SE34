// Quản lý kết nối BLE đo nhịp tim từ thiết bị đeo, giải mã byte và dự phòng đọc từ HealthKit
let BleManagerClass: any = null;
// Nạp động lớp BleManager ngoài nền tảng web và bỏ qua im lặng nếu thiếu module Bluetooth
try {
  if (Platform.OS !== 'web') {
    BleManagerClass = require('react-native-ble-plx')?.BleManager;
  }
} catch {}

type BleManager = any;
type Device = any;
type Subscription = any;
import { Platform, PermissionsAndroid } from 'react-native';

export interface Measurement {
  metric: 'heartRate' | 'spo2' | 'bodyTemperature';
  value: number;
  measuredAt: Date;
}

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

// Lớp quản lý kết nối BLE và đọc nhịp tim từ thiết bị đeo
export class WearableManager {
  private manager: BleManager | null = null;
  private device: Device | null = null;
  private subscriptions: Subscription[] = [];

  static HEART_RATE_SERVICE = '180D';
  static HEART_RATE_CHAR = '2A37';
  static SPO2_SERVICE = '1822';
  static SPO2_CHAR = '2A5F';
  static TEMPERATURE_SERVICE = '1809';
  static TEMPERATURE_CHAR = '2A1C';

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

export const wearableManager = new WearableManager();
