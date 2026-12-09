/**
 * TỔNG QUAN FILE: Cấu hình Metro Bundler cho ứng dụng React Native / Expo (`apps/mobile`).
 * - Vai trò: Nạp file `.env` dùng chung ở thư mục gốc dự án và tùy biến trình phân giải module (`resolveRequest`)
 *   khi build/chạy bản Web nhằm mock các thư viện native-only (BLE, Apple HealthKit) tránh lỗi runtime.
 * - Ai gọi / Nơi sử dụng: Expo CLI / Metro Bundler tự động đọc khi khởi chạy `npx expo start`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Thử load file `.env` ở thư mục cha (`smart-elderly-care-ai/.env`) bằng `@expo/env`.
 *   2. Khởi tạo `config` mặc định từ `expo/metro-config`.
 *   3. Bọc `config.resolver.resolveRequest`: nếu `platform === 'web'` và import nằm trong `nativeOnlyModules`
 *      thì trỏ sang `src/services/emptyMock.js`; nếu là `react-native-svg` thì trỏ về bản `elements.web.js`.
 */
// Cấu hình Metro bundler nạp biến môi trường chung và mock các module native-only để chạy ổn định trên web.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');
const { load } = require('@expo/env');

// Nạp file .env duy nhất từ thư mục gốc smart-elderly-care-ai
try {
  load(path.resolve(__dirname, '..'));
} catch (e) {
  // Bỏ qua nếu môi trường không cần
}

// Lấy cấu hình Metro mặc định gắn với thư mục gốc của apps/mobile
const config = getDefaultConfig(__dirname);

// Ánh xạ các thư viện chỉ chạy được trên Android/iOS sang mock rỗng khi build bản Web
const emptyMockPath = path.resolve(__dirname, 'src/services/emptyMock.js');
const nativeOnlyModules = [
  'react-native-ble-plx',
  'react-native-health',
  '@mbdayo/react-native-health-kits',
];

// Lưu hàm resolveRequest gốc để tiếp tục xử lý mọi package thông thường khác
const originalResolveRequest = config.resolver?.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Trên Web: thay thế các thư viện Bluetooth/Health native bằng module giả lập rỗng
  if (platform === 'web' && nativeOnlyModules.includes(moduleName)) {
    return {
      filePath: emptyMockPath,
      type: 'sourceFile',
    };
  }
  // Trên Web: ép đường dẫn trực tiếp tới entry `.web.js` của react-native-svg để tránh lỗi phân giải CJS/ESM
  if (platform === 'web' && moduleName === 'react-native-svg') {
    return {
      filePath: path.resolve(__dirname, 'node_modules/react-native-svg/lib/module/elements.web.js'),
      type: 'sourceFile',
    };
  }
  // Gọi tiếp resolver mặc định nếu không thuộc hai ngoại lệ trên
  if (originalResolveRequest) {
    return originalResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
