/**
 * TỔNG QUAN FILE: Module giả lập rỗng (stub/mock) thay cho các thư viện phần cứng native khi chạy trên Web.
 * - Vai trò: Cung cấp các lớp và hàm không-tác-dụng (no-op) cho BLE (`BleManager`) và Apple HealthKit
 *   (`initHealthKit`, `isAvailable`) để code chia sẻ Mobile/Web import mà không bị crash trình duyệt.
 * - Ai gọi / Nơi sử dụng: `apps/mobile/metro.config.js` tự động ánh xạ các package `react-native-ble-plx`,
 *   `react-native-health` và `@mbdayo/react-native-health-kits` về file này khi `platform === 'web'`.
 * - Luồng dữ liệu / Cách hoạt động: Trả về các stub an toàn (`isAvailable` báo `false`, `initHealthKit`
 *   gọi callback thành công rỗng, các hàm quét BLE không làm gì).
 */
// Empty mock for native-only modules when bundling on Web
/** Lớp giả lập BleManager dành riêng cho môi trường trình duyệt Web (không có Bluetooth native). */
class MockBleManager {
  // Phương thức giả lập rỗng bắt đầu quét thiết bị BLE trên nền tảng web.
  startDeviceScan() {}
  // Phương thức giả lập rỗng dừng quét thiết bị BLE trên nền tảng web.
  stopDeviceScan() {}
  // Phương thức giả lập rỗng hủy phiên quản lý BLE trên nền tảng web.
  destroy() {}
}

// Xuất các API giả lập khớp giao diện của react-native-ble-plx và react-native-health
module.exports = {
  BleManager: MockBleManager,
  // Báo khởi tạo HealthKit không lỗi (dùng stub no-op trên Web)
  initHealthKit: (_opts, cb) => cb && cb(null),
  // Trả về false để báo với UI rằng cảm biến HealthKit không khả dụng trên Web
  isAvailable: (_opts, cb) => cb && cb(null, false),
  // Hỗ trợ trường hợp module được import dưới dạng ES default export
  default: {
    BleManager: MockBleManager,
  },
};

