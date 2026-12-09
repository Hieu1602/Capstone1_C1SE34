/**
 * TỔNG QUAN FILE:
 * - Vai trò: Tệp cấu hình chính thức của Playwright Test cho ứng dụng Web Admin (`apps/web`).
 * - Ai gọi / Nơi sử dụng: Được Playwright CLI đọc mặc định khi chạy `npx playwright test` từ
 *   thư mục `apps/web` (nếu không truyền cờ `--config` tới file cấu hình riêng khác).
 * - Luồng kiểm thử / Cách hoạt động: Quét toàn bộ file test trong `./e2e`, chạy song song trên
 *   trình duyệt Desktop Chrome (`chromium`), tự động khởi động Vite dev server (`npm run dev`) tại
 *   `http://localhost:3000` nếu chưa có server chạy sẵn, đồng thời ghi lại report dạng danh sách
 *   + HTML kèm ảnh chụp/video/trace khi test thất bại để phục vụ gỡ lỗi.
 */
// apps/web/playwright.config.ts – Cấu hình chạy kiểm thử E2E Playwright cho Web Admin.
import { defineConfig, devices } from '@playwright/test';

/**
 * Tham khảo tài liệu cấu hình chính thức của Playwright:
 * https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  // Thư mục gốc chứa các file kịch bản kiểm thử E2E (*.spec.ts)
  testDir: './e2e',
  // Cho phép các test case bên trong từng file chạy song song để rút ngắn tổng thời gian chạy
  fullyParallel: true,
  // Cấm để sót `.only` khi chạy trên môi trường CI nhằm tránh bỏ qua các test case còn lại
  forbidOnly: !!process.env.CI,
  // Số lần tự động chạy lại test khi bị fail: trên CI thử lại tối đa 2 lần, trên máy cá nhân không retry
  retries: process.env.CI ? 2 : 0,
  // Số worker chạy song song: trên CI giới hạn 1 worker để ổn định tài nguyên, local tự động theo CPU
  workers: process.env.CI ? 1 : undefined,
  // Bộ xuất báo cáo kết quả test: in tiến trình ra console ('list') và tạo trang web HTML trong 'playwright-report' (không tự mở trình duyệt)
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }]
  ],
  // Thiết lập mặc định cho mọi trình duyệt / page được tạo ra trong quá trình test
  use: {
    // Địa chỉ gốc dùng cho các lời gọi `page.goto('/...')` (ví dụ `page.goto('/login')` thành `http://localhost:3000/login`)
    baseURL: 'http://localhost:3000',
    // Chỉ ghi lại Playwright Trace (timeline DOM, network, console) ở lần retry đầu tiên sau khi fail
    trace: 'on-first-retry',
    // Tự động chụp ảnh màn hình tại thời điểm lỗi nếu test thất bại
    screenshot: 'only-on-failure',
    // Chỉ giữ lại file video quay màn hình đối với những test case bị fail
    video: 'retain-on-failure',
  },

  // Danh sách các cấu hình trình duyệt (project) sẽ chạy bộ test
  projects: [
    {
      // Tên project chạy trên nhân Chromium
      name: 'chromium',
      // Giả lập cấu hình trình duyệt Desktop Chrome chuẩn từ thư viện devices của Playwright
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  // Tự động quản lý vòng đời máy chủ Web Admin phục vụ cho quá trình chạy E2E
  webServer: {
    // Lệnh khởi chạy Vite dev server của Web Admin
    command: 'npm run dev',
    // URL để Playwright ping kiểm tra xem server đã sẵn sàng nhận request hay chưa
    url: 'http://localhost:3000',
    // Ở máy local: tái sử dụng server đang bật sẵn để chạy test nhanh; trên CI: luôn khởi động mới sạch sẽ
    reuseExistingServer: !process.env.CI,
    // Thời gian chờ tối đa (120 giây = 120.000 ms) để server khởi động xong trước khi báo lỗi timeout
    timeout: 120 * 1000,
  },
});
