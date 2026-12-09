/**
 * ============================================================================
 * TỔNG QUAN FILE: postcss.config.js (apps/doctor-web)
 * ============================================================================
 * - Vai trò: Tệp cấu hình PostCSS (bộ tiền/hậu xử lý CSS) cho ứng dụng web
 *   Cổng Bác sĩ gia đình (Doctor Portal - `apps/doctor-web`).
 * - Ai gọi / Nơi sử dụng:
 *   + Vite (`apps/doctor-web/vite.config.ts`) tự động đọc file này khi biên
 *     dịch CSS trong lúc chạy `npm run dev` hoặc đóng gói `npm run build`
 *     (áp dụng trực tiếp lên file nguồn `src/index.css` chứa `@tailwind`).
 * - Luồng dữ liệu / Cách hoạt động:
 *   + CSS đầu vào (`src/index.css`) -> đi qua plugin `tailwindcss` để sinh các
 *     class tiện ích dựa theo `tailwind.config.js` -> đi qua `autoprefixer`
 *     để tự động chèn tiền tố trình duyệt -> xuất ra file CSS cuối cùng.
 * ============================================================================
 */
// Cấu hình PostCSS cho ứng dụng doctor-web (tích hợp Tailwind CSS và Autoprefixer)
export default {
  // Danh sách các plugin PostCSS được chạy tuần tự từ trên xuống dưới khi xử lý CSS
  plugins: {
    // Biên dịch các directive `@tailwind base/components/utilities` và utility class thành CSS thuần theo cấu hình `tailwind.config.js`
    tailwindcss: {},
    // Tự động bổ sung vendor prefix (ví dụ: `-webkit-`, `-moz-`) để tương thích đa trình duyệt
    autoprefixer: {},
  },
}

