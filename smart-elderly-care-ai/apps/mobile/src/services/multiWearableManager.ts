// Multi-device BLE manager – discover, connect, and collect measurements from several smart bands.
// Safe for both Mobile (Native) and Web environments.

let BleManagerClass: any = null;
// Nạp động thư viện BLE trên mobile và bỏ qua im lặng nếu chạy trên web hoặc thiếu module
try {
  if (Platform.OS !== 'web') {
    BleManagerClass = require('react-native-ble-plx')?.BleManager;
  }
} catch {}

type BleManager = any;
type Device = any;
type Subscription = any;
import { Platform, PermissionsAndroid } from 'react-native';
import { Measurement, base64ToBytes } from './wearableService';

export interface DiscoveredDevice {
  id: string;
  name: string;
  device: Device;
}

// Lớp quản lý kết nối Bluetooth BLE cho nhiều thiết bị đeo tay cùng lúc.
export class MultiWearableManager {
  private manager: BleManager | null = null;
  private devices: Map<string, WearableInstance> = new Map(); // key = device.id

  // Khởi tạo nếu chưa có và trả về đối tượng BleManager trên thiết bị di động.
  getManager(): BleManager | null {
    // Ngừng khởi tạo BleManager và trả về null khi đang chạy trên web hoặc thiếu thư viện BLE
    if (Platform.OS === 'web' || !BleManagerClass) return null;
    if (!this.manager) {
      // Khởi tạo thực thể BleManager quản lý Bluetooth và ghi cảnh báo nếu phần cứng không hỗ trợ
      try {
        this.manager = new BleManagerClass();
      } catch (e) {
        console.warn('[MultiWearable] BleManager init error:', e);
      }
    }
    return this.manager;
  }

  // Trả về đối tượng BleManager hiện tại thông qua phương thức getManager.
  getBleManager(): BleManager | null {
    return this.getManager();
  }

  // Request Android permissions – same as single manager
  async requestPermissions(): Promise<boolean> {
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

  // Quét thiết bị BLE liên tục với event stream callback
  startBleScan(
    onDeviceFound: (device: any) => void,
    onError: (error: any) => void
  ): void {
    const mgr = this.getManager();
    if (!mgr) {
      onError(new Error('BLE Manager không khả dụng trên môi trường này.'));
      return;
    }

    this.requestPermissions()
      .then((granted) => {
        if (!granted) {
          onError(new Error('Chưa được cấp quyền Bluetooth / Vị trí.'));
          return;
        }
        mgr.startDeviceScan(null, null, (error: any, device: any) => {
          if (error) {
            onError(error);
            return;
          }
          if (device) {
            onDeviceFound(device);
          }
        });
      })
      .catch(onError);
  }

  // Dừng quá trình quét tìm thiết bị đeo BLE đang chạy
  stopBleScan(): void {
    const mgr = this.getManager();
    mgr?.stopDeviceScan();
  }

  // Ghép nối và lắng nghe dữ liệu từ 1 thiết bị BLE cụ thể
  async connectDevice(
    rawDevice: Device,
    onData: (data: { heartRate?: number; spo2?: number; temperature?: number }) => void
  ): Promise<boolean> {
    if (!rawDevice) return false;
    // Kết nối thiết bị BLE, khám phá service và theo dõi chỉ số sức khỏe qua callback, bắt lỗi kết nối
    try {
      const connected = await rawDevice.connect();
      await connected.discoverAllServicesAndCharacteristics();
      const wearable = new WearableInstance(connected);
      this.devices.set(rawDevice.id, wearable);
      await wearable.start((m: Measurement) => {
        if (m.metric === 'heartRate') {
          onData({ heartRate: m.value });
        } else if (m.metric === 'spo2') {
          onData({ spo2: m.value });
        } else if (m.metric === 'bodyTemperature') {
          onData({ temperature: m.value });
        }
      });
      return true;
    } catch (e) {
      console.warn('[MultiWearable] connectDevice error:', e);
      return false;
    }
  }

  // Scan for BLE devices that advertise at least one of the required services.
  // Returns a promise that resolves with the list of discovered devices after timeout.
  async discoverDevices(timeoutMs = 8000): Promise<DiscoveredDevice[]> {
    const mgr = this.getManager();
    if (!mgr) return [];

    const hasPerm = await this.requestPermissions();
    if (!hasPerm) return [];

    const found: DiscoveredDevice[] = [];
    mgr.startDeviceScan(null, null, (error: any, device: any) => {
      if (error) {
        console.warn('[MultiWearable] Scan error', error);
        return;
      }
      if (device && device.name) {
        // Avoid duplicates
        if (!found.find(d => d.id === device.id)) {
          found.push({ id: device.id, name: device.name, device });
        }
      }
    });
    await new Promise(resolve => setTimeout(resolve, timeoutMs));
    mgr.stopDeviceScan();
    return found;
  }

  // Connect to a specific device and start measurement collection.
  // The callback receives each measurement from that device.
  async connectAndStart(
    deviceInfo: DiscoveredDevice,
    callback: (deviceId: string, m: Measurement) => void,
  ): Promise<void> {
    const { device } = deviceInfo;
    // Chặn thao tác kết nối và báo lỗi sớm khi đối tượng thiết bị BLE không tồn tại
    if (!device) {
      throw new Error('Thiết bị BLE không hợp lệ hoặc không có kết nối phần cứng.');
    }
    // Kết nối thiết bị đeo theo ID và bắt đầu nhận dữ liệu đo, ghi cảnh báo nếu thất bại
    try {
      const connected = await device.connect();
      await connected.discoverAllServicesAndCharacteristics();
      const wearable = new WearableInstance(connected);
      this.devices.set(device.id, wearable);
      await wearable.start(m => callback(device.id, m));
    } catch (e) {
      console.warn('[MultiWearable] Connect/start failed for', deviceInfo.name, e);
      throw e;
    }
  }

  // Stop all active connections and clean up.
  async stopAll(): Promise<void> {
    const stops = Array.from(this.devices.values()).map(w => w.stop());
    await Promise.allSettled(stops);
    this.devices.clear();
    this.manager?.destroy();
  }
}

// Re‑use the core logic from wearableService.ts but allow injection of an already‑connected Device.
class WearableInstance {
  private device: Device;
  private subscriptions: Subscription[] = [];

  static HEART_RATE_SERVICE = '180D';
  static HEART_RATE_CHAR = '2A37';
  static SPO2_SERVICE = '1822';
  static SPO2_CHAR = '2A5F';
  static TEMPERATURE_SERVICE = '1809';
  static TEMPERATURE_CHAR = '2A1C';

  constructor(device: Device) {
    this.device = device;
  }

  // Theo dõi nhịp tim, SpO2 và nhiệt độ qua characteristic BLE
  async start(callback: (m: Measurement) => void): Promise<void> {
    // Đăng ký theo dõi characteristic BLE theo UUID dịch vụ và phát dữ liệu chỉ số sức khỏe tương ứng
    const monitorChar = async (
      serviceUuid: string,
      charUuid: string,
      metric: Measurement['metric'],
    ) => {
      const sub = this.device.monitorCharacteristicForService(
        serviceUuid,
        charUuid,
        (error: any, characteristic: any) => {
          if (error) {
            console.warn(`[MultiWearable] ${metric} monitor error`, error);
            return;
          }
          if (characteristic?.value) {
            const bytes = base64ToBytes(characteristic.value);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            let value = 0;
            if (metric === 'heartRate') {
              const flags = view.getUint8(0);
              const hr16 = flags & 0x01;
              value = hr16 ? view.getUint16(1, true) : view.getUint8(1);
            } else if (metric === 'spo2') {
              value = view.getUint8(1);
            } else if (metric === 'bodyTemperature') {
              const tempRaw = view.getInt16(1, true);
              value = tempRaw / 100;
            }
            callback({ metric, value, measuredAt: new Date() });
          }
        },
      );
      this.subscriptions.push(sub);
    };
    // Try Heart Rate service
    try {
      await monitorChar(
        WearableInstance.HEART_RATE_SERVICE,
        WearableInstance.HEART_RATE_CHAR,
        'heartRate',
      );
    } catch (e) {
      console.warn('[MultiWearable] Heart rate service monitor warning:', e);
    }
    // Try optional services – ignore errors
    try {
      await monitorChar(
        WearableInstance.SPO2_SERVICE,
        WearableInstance.SPO2_CHAR,
        'spo2',
      );
    } catch {}
    // Đăng ký nhận dữ liệu nhiệt độ cơ thể qua BLE và bỏ qua nếu thiết bị không hỗ trợ cảm biến này
    try {
      await monitorChar(
        WearableInstance.TEMPERATURE_SERVICE,
        WearableInstance.TEMPERATURE_CHAR,
        'bodyTemperature',
      );
    } catch {}
  }

  // Hủy các đăng ký theo dõi và ngắt kết nối thiết bị BLE
  async stop(): Promise<void> {
    this.subscriptions.forEach(s => s.remove());
    this.subscriptions = [];
    await this.device.cancelConnection();
  }
}

export const multiWearableManager = new MultiWearableManager();
