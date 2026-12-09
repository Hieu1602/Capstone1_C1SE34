/**
 * TỔNG QUAN FILE:
 * - Vai trò: Tệp cấu hình cho công cụ xử lý CSS PostCSS của ứng dụng Web Admin (SECA).
 * - Ai gọi / Nơi sử dụng: Được Vite (thông qua vite.config.ts và lệnh `npm run dev` / `npm run build`
 *   trong apps/web/package.json) tự động đọc và kích hoạt khi biên dịch CSS.
 * - Luồng kiểm thử / Cách hoạt động: Khi Vite xử lý file CSS đầu vào (ví dụ chứa `@tailwind`),
 *   PostCSS sẽ chạy lần lượt qua danh sách plugin bên dưới: trước tiên Tailwind CSS sinh ra các class
 *   tiện ích từ cấu hình trong `tailwind.config.js`, sau đó Autoprefixer tự động thêm tiền tố
 *   tương thích trình duyệt (`-webkit-`, `-moz-`, ...) vào các thuộc tính CSS cần thiết.
 */
// Cấu hình PostCSS cho ứng dụng web quản trị (tích hợp Tailwind CSS và Autoprefixer)
export default {
  // Danh sách các plugin PostCSS được áp dụng theo thứ tự khi build CSS
  plugins: {
    // Plugin Tailwind CSS: biên dịch các directive @tailwind và class utility thành CSS thuần
    tailwindcss: {},
    // Plugin Autoprefixer: tự động bổ sung vendor prefix để đảm bảo hiển thị đồng nhất trên nhiều trình duyệt
    autoprefixer: {},
  },
}

