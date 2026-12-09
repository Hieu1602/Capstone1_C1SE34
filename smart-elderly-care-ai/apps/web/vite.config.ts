/**
 * TỔNG QUAN FILE:
 * - Vai trò: Tệp cấu hình trung tâm cho Vite (công cụ bundler đóng gói mã nguồn và dev server)
 *   của ứng dụng Web Admin Portal (`apps/web`).
 * - Ai gọi / Nơi sử dụng: Được CLI `vite` đọc tự động khi chạy `npm run dev`, `npm run build`,
 *   hoặc `npm run preview` trong `apps/web/package.json`; đồng thời được Playwright (`playwright.config.ts`)
 *   khởi chạy gián tiếp qua `webServer.command = 'npm run dev'` để phục vụ giao diện tại cổng 3000.
 * - Luồng kiểm thử / Cách hoạt động: Kích hoạt plugin React (Fast Refresh + JSX transform),
 *   định nghĩa alias `@` trỏ thẳng về thư mục `./src` giúp import ngắn gọn, và mở máy chủ phát triển
 *   ở cổng 3000 trên toàn bộ giao diện mạng (`host: true`).
 */
// apps/web/vite.config.ts – Cấu hình Vite bundler và dev server cho Admin Web Portal.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  // Danh sách plugin Vite sử dụng trong quá trình dev và build (kích hoạt React JSX và Fast Refresh khi sửa code)
  plugins: [react()],
  // Cấu hình cách Vite phân giải đường dẫn import module
  resolve: {
    // Bản đồ đường dẫn rút gọn (path alias), khớp với cấu hình paths trong tsconfig
    alias: {
      // Cho phép dùng `@/components/...` thay vì đường dẫn tương đối `../../...` tới thư mục `src`
      '@': path.resolve(__dirname, './src'),
    },
  },
  // Cấu hình máy chủ phát triển cục bộ (`vite dev`)
  server: {
    // Cổng HTTP mặc định mà Web Admin lắng nghe (khớp với baseURL http://localhost:3000 của Playwright)
    port: 3000,
    // Mở lắng nghe trên tất cả địa chỉ mạng (0.0.0.0) để truy cập được từ LAN hoặc container
    host: true,
  },
});

