// Empty mock for native-only modules when bundling on Web
class MockBleManager {
  // Phương thức giả lập rỗng bắt đầu quét thiết bị BLE trên nền tảng web.
  startDeviceScan() {}
  // Phương thức giả lập rỗng dừng quét thiết bị BLE trên nền tảng web.
  stopDeviceScan() {}
  // Phương thức giả lập rỗng hủy phiên quản lý BLE trên nền tảng web.
  destroy() {}
}

module.exports = {
  BleManager: MockBleManager,
  initHealthKit: (_opts, cb) => cb && cb(null),
  isAvailable: (_opts, cb) => cb && cb(null, false),
  default: {
    BleManager: MockBleManager,
  },
};

