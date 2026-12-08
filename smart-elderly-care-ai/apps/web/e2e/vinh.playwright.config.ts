// Cấu hình Playwright cho bộ kiểm thử E2E giao diện di động (viewport 390x844)
import { defineConfig } from '@playwright/test';

/** Xuất cấu hình chạy test tuần tự với 1 worker trên Chrome headless */
export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: process.env.SECA_MOBILE_WEB_URL || 'http://localhost:8081',
    channel: 'chrome',
    headless: true,
    locale: 'vi-VN',
    viewport: { width: 390, height: 844 },
    screenshot: 'only-on-failure',
    trace: 'off',
  },
});
