/**
 * ============================================================================
 * TỔNG QUAN FILE: vite.config.ts (apps/doctor-web)
 * ============================================================================
 * - Vai trò: Cấu hình công cụ đóng gói (bundler) và máy chủ phát triển (dev server)
 *   Vite cho ứng dụng web Cổng Bác sĩ gia đình (`apps/doctor-web`).
 * - Ai gọi / Nơi sử dụng:
 *   + Vite CLI đọc trực tiếp khi chạy các script trong `package.json`:
 *     `npm run dev` (`vite --port 3001 --host`), `npm run build`, `npm run preview`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nạp plugin React để hỗ trợ biên dịch JSX/TSX và Fast Refresh (HMR).
 *   + Tách thư mục cache riêng (`.vite-cache`) tránh đụng độ với `apps/web` dùng chung symlink `node_modules`.
 *   + Định nghĩa alias `@` trỏ về `./src` và chuyển tiếp (proxy) mọi request `/api` sang backend tại cổng `8000`.
 * ============================================================================
 */
// apps/doctor-web/vite.config.ts – Cấu hình Vite bundler và dev server cho Doctor Portal.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  // Kích hoạt plugin React chính thức: biên dịch JSX/TSX và cập nhật nóng (HMR) không mất state khi sửa code
  plugins: [react()],
  // node_modules là symlink dùng chung với apps/web -> tách cache Vite riêng, tránh 2 dev server ghi đè
  // deps của nhau (gây 2 bản React, lỗi "Invalid hook call" và trang trắng)
  cacheDir: '.vite-cache',
  // Cấu hình phân giải đường dẫn import
  resolve: {
    alias: {
      // Cho phép viết `import ... from '@/...'` thay cho đường dẫn tương đối `../../../...`
      '@': path.resolve(__dirname, './src'),
    },
  },
  // Cấu hình Dev Server khi chạy môi trường phát triển cục bộ
  server: {
    // Chạy Doctor Web trên cổng 3001 (tách biệt với cổng mặc định của app web chính và backend)
    port: 3001,
    // Mở lắng nghe trên tất cả địa chỉ mạng (0.0.0.0) để có thể mở thử từ thiết bị khác trong cùng LAN
    host: true,
    // Proxy chuyển tiếp API giúp frontend gọi `/api/...` mà không gặp lỗi CORS trình duyệt
    proxy: {
      '/api': {
        // Địa chỉ backend API cục bộ đang chạy (FastAPI / Uvicorn cổng 8000)
        target: 'http://localhost:8000',
        // Thay đổi header `Host`/`Origin` thành địa chỉ đích để backend chấp nhận request
        changeOrigin: true,
      },
    },
  },
});

