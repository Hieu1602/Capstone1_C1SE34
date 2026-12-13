/**
 * TỔNG QUAN FILE:
 * - Vai trò: Tệp cấu hình Playwright tùy biến riêng (không tự bật webServer) phục vụ chạy các bộ
 *   kiểm thử E2E cho ứng dụng Expo Web Mobile (`http://localhost:8081`), Edge AI, hoặc các suite
 *   chạy độc lập như FC11, FC13, FC19, FC20, FC24, NFC01.
 * - Ai gọi / Nơi sử dụng: Được gọi thủ công qua cờ CLI `--config`, ví dụ:
 *   `npx playwright test --config=e2e/vinh.playwright.config.ts e2e/fc20-ai-assistant.spec.ts`.
 * - Luồng kiểm thử / Cách hoạt động: Khác với `apps/web/playwright.config.ts` (vốn tự bật
 *   `npm run dev` ở cổng 3000), cấu hình này giả định máy chủ mục tiêu (Expo Web 8081 hoặc EC2 API)
 *   đã chạy sẵn; các test được chạy tuần tự (`workers: 1`, `fullyParallel: false`) trên Chrome thật
 *   chế độ headless với khung nhìn di động 390x844 và ngôn ngữ tiếng Việt (`vi-VN`).
 */
// Cấu hình Playwright cho bộ kiểm thử E2E giao diện di động (viewport 390x844)
import { defineConfig } from '@playwright/test';

/** Xuất cấu hình chạy test tuần tự với 1 worker trên Chrome headless */
export default defineConfig({
  // Tìm file test ngay trong thư mục chứa file config này (`apps/web/e2e`)
  testDir: '.',
  // Tắt chạy song song để các test dùng chung tài khoản/thiết bị thật trên EC2 không xung đột trạng thái
  fullyParallel: false,
  // Chỉ dùng đúng 1 tiến trình worker nhằm đảm bảo thứ tự thực thi tuần tự và bảng tổng hợp không bị ghi đè chéo
  workers: 1,
  // Không tự động chạy lại nếu test fail để giữ kết quả đo trung thực ngay lần chạy đầu
  retries: 0,
  // Thời gian tối đa cho mỗi test case (60 giây = 60.000 ms), các file nặng có thể tự tăng thêm bằng test.setTimeout()
  timeout: 60_000,
  // Chỉ in kết quả dạng danh sách trực tiếp ra terminal ('list'), không sinh thư mục HTML report mặc định
  reporter: [['list']],
  // Thiết lập môi trường trình duyệt mặc định áp dụng cho các test sử dụng cấu hình này
  use: {
    // URL gốc của ứng dụng Expo Mobile Web; ưu tiên biến môi trường SECA_MOBILE_WEB_URL nếu có truyền vào
    baseURL: process.env.SECA_MOBILE_WEB_URL || 'http://localhost:8081',
    // Dùng trình duyệt Google Chrome cài sẵn trên máy thay vì Chromium bundle của Playwright
    channel: 'chrome',
    // Chạy ẩn không mở cửa sổ giao diện trình duyệt để tiết kiệm tài nguyên và phù hợp chạy tự động
    headless: true,
    // Ép ngôn ngữ trình duyệt sang tiếng Việt (vi-VN) để khớp giao diện và định dạng ngày giờ của ứng dụng
    locale: 'vi-VN',
    // Kích thước khung nhìn mặc định mô phỏng màn hình điện thoại (iPhone 12/13/14: 390x844 px)
    viewport: { width: 390, height: 844 },
    // Chỉ tự động chụp ảnh màn hình mặc định khi test fail (các file spec còn tự chụp ảnh bằng chứng riêng)
    screenshot: 'only-on-failure',
    // Tắt ghi Playwright Trace để giảm dung lượng ổ đĩa và tăng tốc độ chạy các bài test dài/đo hiệu năng
    trace: 'off',
  },
});
