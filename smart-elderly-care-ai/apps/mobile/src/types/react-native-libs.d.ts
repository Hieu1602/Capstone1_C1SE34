/**
 * ============================================================================
 * TỔNG QUAN FILE: react-native-libs.d.ts (apps/mobile/src/types/)
 * ============================================================================
 * - Vai trò: Tệp khai báo kiểu TypeScript bổ sung (Ambient Module Declaration - `.d.ts`)
 *   dành cho các thư viện bên thứ ba của React Native chưa có gói `@types/*` tương ứng
 *   hoặc không cung cấp định nghĩa kiểu đầy đủ khi bật chế độ `"strict": true`.
 * - Ai gọi / Nơi sử dụng:
 *     - Được cấu hình nạp tự động trong `apps/mobile/tsconfig.json` qua mục
 *       `include` (bao gồm `App.tsx`, toàn bộ mã nguồn `src` và các tệp `.d.ts` trong `src/types`).
 *     - Hỗ trợ kiểm tra kiểu tĩnh cho các tệp import `react-native-svg` (như
 *       `AlertWindowChart.tsx`, `HeartRateMiniCard.tsx`, `HealthChartSection.tsx`,
 *       `MedicalReportScreen.tsx`, `DoctorPatientsComponents.tsx`, `CameraControlIcon.tsx`,
 *       `CameraLandscapeView.tsx`) và `react-native-gesture-handler`.
 * - Luồng xử lý (Compile-time only):
 *     - Khi trình biên dịch TypeScript (`tsc`) gặp lệnh `import ... from 'react-native-svg'`,
 *       nếu không tìm thấy file `.d.ts` trong `node_modules`, nó sẽ đọc các dòng `declare module`
 *       ở đây để không báo lỗi thiếu type (`TS7016`).
 *     - File `.d.ts` KHÔNG sinh ra mã JavaScript và không ảnh hưởng đến lúc ứng dụng chạy (runtime).
 * ============================================================================
 */

/**
 * Khai báo module rỗng (shorthand ambient module) cho thư viện cử chỉ vuốt/chạm React Native.
 * Khi không có phần thân `{ ... }`, TypeScript coi mọi thành phần import từ module này có kiểu `any`.
 */
declare module 'react-native-gesture-handler';

/**
 * Khai báo module rỗng cho thư viện vẽ đồ họa vector SVG (`Svg`, `Path`, `Circle`, `Defs`, `LinearGradient`, ...).
 * Giúp các màn hình vẽ biểu đồ nhịp tim/SpO2 và icon camera biên dịch suôn sẻ dưới chế độ `strict: true`.
 */
declare module 'react-native-svg';
