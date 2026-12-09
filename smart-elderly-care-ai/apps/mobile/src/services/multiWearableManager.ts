/**
 * ============================================================================
 * TỆP: multiWearableManager.ts
 * TỔNG QUAN FILE:
 * - Vai trò: Quản lý kết nối Bluetooth Low Energy (BLE) cho NHIỀU thiết bị đeo tay
 *   thông minh (smartband / smartwatch) cùng lúc. Hỗ trợ an toàn trên cả Mobile
 *   (Android/iOS) lẫn môi trường Web (tự vô hiệu hóa BLE thay vì gây crash).
 * - Ai gọi / Nơi sử dụng:
 *   + `features/devices/screens/AddDeviceScreen.tsx`: Gọi `getBleManager()`,
 *     `startBleScan()`, `stopBleScan()`, `connectDevice()` khi người dùng thêm và
 *     ghép nối vòng đeo tay mới.
 *   + Phụ thuộc `./wearableService`: Tái sử dụng kiểu `Measurement` và hàm giải mã
 *     `base64ToBytes`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Nạp động thư viện `react-native-ble-plx` (chỉ trên Android/iOS, bỏ qua trên Web).
 *   2. Xin quyền Bluetooth & Vị trí trên Android (`requestPermissions`).
 *   3. Quét thiết bị xung quanh (`startBleScan` hoặc `discoverDevices`).
 *   4. Khi chọn thiết bị -> kết nối GATT, khám phá toàn bộ services/characteristics
 *      -> tạo `WearableInstance` lưu vào `Map<deviceId, WearableInstance>`.
 *   5. Đăng ký lắng nghe các Bluetooth GATT Characteristics chuẩn (Nhịp tim `180D/2A37`,
 *      SpO2 `1822/2A5F`, Thân nhiệt `1809/2A1C`), giải mã Base64 -> byte -> `DataView`
 *      và đẩy kết quả qua callback.
 * ============================================================================
 */

// Multi-device BLE manager – discover, connect, and collect measurements from several smart bands.
// Safe for both Mobile (Native) and Web environments.

/** Biến giữ lớp BleManager được nạp động (null nếu chạy trên Web hoặc thiếu native module). */
let BleManagerClass: any = null;
// Nạp động thư viện BLE trên mobile và bỏ qua im lặng nếu chạy trên web hoặc thiếu module
try {
  if (Platform.OS !== 'web') {
    BleManagerClass = require('react-native-ble-plx')?.BleManager;
  }
} catch {}

/** Kiểu bí danh tạm thời cho đối tượng BleManager (dùng `any` để tương thích khi thiếu module native trên Web). */
type BleManager = any;
/** Kiểu bí danh tạm thời đại diện cho một thiết bị BLE từ `react-native-ble-plx`. */
type Device = any;
/** Kiểu bí danh cho đối tượng Subscription lắng nghe notification từ BLE characteristic. */
type Subscription = any;
import { Platform, PermissionsAndroid } from 'react-native';
import { Measurement, base64ToBytes } from './wearableService';

/**
 * Thông tin thiết bị BLE vừa tìm thấy trong quá trình quét (`discoverDevices`).
 */
export interface DiscoveredDevice {
  /** Mã định danh duy nhất của thiết bị BLE (thường là MAC address trên Android hoặc UUID trên iOS). */
  id: string;
  /** Tên quảng bá (Advertising Name) của thiết bị đeo tay. */
  name: string;
  /** Đối tượng Device gốc do thư viện `react-native-ble-plx` trả về để thực hiện `.connect()`. */
  device: Device;
}

/**
 * Lớp quản lý kết nối Bluetooth BLE cho nhiều thiết bị đeo tay cùng lúc.
 * Mỗi thiết bị kết nối thành công sẽ được bọc trong một `WearableInstance` riêng biệt.
 */
export class MultiWearableManager {
  /** Thực thể BleManager duy nhất (lazy-initialized) quản lý bộ thu phát Bluetooth của điện thoại. */
  private manager: BleManager | null = null;
  /** Bảng ánh xạ `device.id -> WearableInstance` lưu các thiết bị đang kết nối chủ động. */
  private devices: Map<string, WearableInstance> = new Map(); // key = device.id

  /**
   * Khởi tạo (nếu chưa có) và trả về đối tượng `BleManager` trên thiết bị di động.
   * Trả về `null` nếu đang chạy trên Web hoặc thư viện BLE native chưa sẵn sàng.
   */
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

  /**
   * Alias tương thích ngược: trả về đối tượng `BleManager` hiện tại thông qua `getManager()`.
   * Được `AddDeviceScreen` gọi khi kiểm tra khả năng quét Bluetooth.
   */
  getBleManager(): BleManager | null {
    return this.getManager();
  }

  /**
   * Xin các quyền hệ thống cần thiết để quét và kết nối BLE trên Android (Android 12+ cần BLUETOOTH_SCAN/CONNECT và Vị trí).
   * Trên iOS hoặc nền tảng khác mặc định trả về `true` (iOS tự hiện popup quyền qua Info.plist).
   */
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

  /**
   * Bắt đầu quét thiết bị BLE liên tục theo dạng stream callback.
   * Luồng chạy: kiểm tra `BleManager` -> xin quyền Android -> gọi `mgr.startDeviceScan` -> đẩy từng thiết bị tìm được qua `onDeviceFound`.
   */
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

    // Xin quyền trước khi bật quét; nếu bị từ chối hoặc lỗi thì báo về callback onError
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

  /**
   * Dừng quá trình quét tìm thiết bị BLE đang chạy để tiết kiệm pin và tránh xung đột kết nối.
   */
  // Dừng quá trình quét tìm thiết bị đeo BLE đang chạy
  stopBleScan(): void {
    const mgr = this.getManager();
    mgr?.stopDeviceScan();
  }

  /**
   * Ghép nối và lắng nghe dữ liệu sinh hiệu trực tiếp từ 1 đối tượng thiết bị BLE thô (`rawDevice`).
   * Phù hợp với luồng thêm thiết bị từ UI: chuẩn hóa `Measurement` thành `{ heartRate, spo2, temperature }`.
   */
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

  /**
   * Quét thiết bị BLE trong một khoảng thời gian cố định (`timeoutMs`, mặc định 8 giây),
   * lọc bỏ các thiết bị không có tên hoặc bị trùng ID rồi trả về danh sách `DiscoveredDevice[]`.
   */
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
    // Chờ hết thời gian timeoutMs rồi tự động dừng quét và trả danh sách thu được
    await new Promise(resolve => setTimeout(resolve, timeoutMs));
    mgr.stopDeviceScan();
    return found;
  }

  /**
   * Kết nối vào một thiết bị trong danh sách `DiscoveredDevice` và bắt đầu thu thập chỉ số `Measurement`.
   * Mọi chỉ số đo được sẽ gắn kèm `device.id` khi gọi `callback` để phân biệt nhiều đồng hồ cùng lúc.
   */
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

  /**
   * Dừng toàn bộ kết nối BLE đang hoạt động, xóa danh sách thiết bị và giải phóng `BleManager`.
   */
  // Stop all active connections and clean up.
  async stopAll(): Promise<void> {
    const stops = Array.from(this.devices.values()).map(w => w.stop());
    await Promise.allSettled(stops);
    this.devices.clear();
    this.manager?.destroy();
  }
}

/**
 * Lớp nội bộ đại diện cho MỘT thiết bị đeo tay đã kết nối thành công.
 * Tái sử dụng logic giải mã GATT từ `wearableService.ts`, mở rộng thêm SpO2 và Thân nhiệt.
 */
// Re‑use the core logic from wearableService.ts but allow injection of an already‑connected Device.
class WearableInstance {
  /** Đối tượng thiết bị BLE đã gọi `.connect()` và `.discoverAllServicesAndCharacteristics()`. */
  private device: Device;
  /** Danh sách các subscription lắng nghe BLE notification để hủy khi ngắt kết nối. */
  private subscriptions: Subscription[] = [];

  /** UUID chuẩn Bluetooth SIG cho dịch vụ Nhịp tim (Heart Rate Service). */
  static HEART_RATE_SERVICE = '180D';
  /** UUID chuẩn Bluetooth SIG cho đặc tính đo Nhịp tim (Heart Rate Measurement). */
  static HEART_RATE_CHAR = '2A37';
  /** UUID chuẩn Bluetooth SIG cho dịch vụ Nồng độ Oxy máu (Pulse Oximeter Service). */
  static SPO2_SERVICE = '1822';
  /** UUID chuẩn Bluetooth SIG cho đặc tính đo SpO2 liên tục (PLX Continuous Measurement). */
  static SPO2_CHAR = '2A5F';
  /** UUID chuẩn Bluetooth SIG cho dịch vụ Nhiệt kế y tế (Health Thermometer Service). */
  static TEMPERATURE_SERVICE = '1809';
  /** UUID chuẩn Bluetooth SIG cho đặc tính đo Nhiệt độ cơ thể (Temperature Measurement). */
  static TEMPERATURE_CHAR = '2A1C';

  /** Khởi tạo instance gắn với thiết bị BLE đã kết nối. */
  constructor(device: Device) {
    this.device = device;
  }

  /**
   * Đăng ký theo dõi đồng thời nhịp tim (bắt buộc nếu có), SpO2 và nhiệt độ cơ thể (tùy chọn)
   * qua các GATT Characteristic BLE chuẩn.
   */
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
          // Dữ liệu BLE từ react-native-ble-plx luôn được mã hóa Base64 -> cần chuyển sang mảng byte
          if (characteristic?.value) {
            const bytes = base64ToBytes(characteristic.value);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            let value = 0;
            if (metric === 'heartRate') {
              // Byte 0 là cờ Flags: bit 0 (0x01) = 0 nghĩa là nhịp tim 8-bit tại byte 1; = 1 nghĩa là 16-bit Little-Endian
              const flags = view.getUint8(0);
              const hr16 = flags & 0x01;
              value = hr16 ? view.getUint16(1, true) : view.getUint8(1);
            } else if (metric === 'spo2') {
              // Đọc giá trị % SpO2 từ byte thứ 1 của gói tin Pulse Oximeter
              value = view.getUint8(1);
            } else if (metric === 'bodyTemperature') {
              // Đọc số nguyên 16-bit có dấu chia 100 để ra độ C (ví dụ 3650 -> 36.50°C)
              const tempRaw = view.getInt16(1, true);
              value = tempRaw / 100;
            }
            callback({ metric, value, measuredAt: new Date() });
          }
        },
      );
      this.subscriptions.push(sub);
    };
    // Thử đăng ký theo dõi dịch vụ Nhịp tim (ghi cảnh báo nếu thiết bị không có hoặc lỗi characteristic)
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
    // Thử đăng ký dịch vụ SpO2 (tùy chọn — bỏ qua im lặng nếu vòng tay không hỗ trợ cảm biến này)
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

  /**
   * Hủy toàn bộ subscription theo dõi GATT characteristic và ngắt kết nối BLE với thiết bị này.
   */
  // Hủy các đăng ký theo dõi và ngắt kết nối thiết bị BLE
  async stop(): Promise<void> {
    this.subscriptions.forEach(s => s.remove());
    this.subscriptions = [];
    await this.device.cancelConnection();
  }
}

/**
 * Instance singleton dùng chung trong toàn bộ ứng dụng để quản lý nhiều thiết bị đeo BLE.
 */
export const multiWearableManager = new MultiWearableManager();
