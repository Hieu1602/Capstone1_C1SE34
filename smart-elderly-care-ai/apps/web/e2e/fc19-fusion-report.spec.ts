/**
 * TỔNG QUAN FILE:
 * - Vai trò: Kịch bản cầu nối Playwright E2E cho module FC19 (Hợp nhất cảm biến đa phương thức -
 *   Multimodal Sensor Fusion Engine), tự động chạy bộ unit/integration test Python ở tầng Edge AI
 *   và biến kết quả JSON thành ảnh bằng chứng trực quan.
 * - Ai gọi / Nơi sử dụng: Được chạy bằng Playwright Test từ `apps/web` (thường dùng
 *   `npx playwright test --config=e2e/vinh.playwright.config.ts e2e/fc19-fusion-report.spec.ts`),
 *   phối hợp trực tiếp với bộ pytest `edge/tests/test_fc19_sensor_fusion.py`.
 * - Luồng kiểm thử / Cách hoạt động:
 *   1. Gọi tiến trình con `python -m pytest tests/test_fc19_sensor_fusion.py -v` tại thư mục `edge`.
 *   2. Xác nhận cả 12 test case trong pytest đều pass và đọc tệp `screenshots/fc19/fc19-results.json`
 *      do pytest xuất ra.
 *   3. Dùng trình duyệt Playwright dựng HTML và chụp 12 ảnh thẻ chi tiết (`tc-fc19-01.png` .. `12.png`)
 *      cùng 1 ảnh bảng tổng hợp toàn bộ module (`tc-fc19-summary-table.png`).
 */
// Suite E2E chạy pytest hợp nhất cảm biến FC19, tạo ảnh bằng chứng từng test case và bảng tổng hợp báo cáo
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

// --- Hằng số đường dẫn thư mục và tệp báo cáo đầu ra ---
// Thư mục chứa file spec E2E hiện tại (`apps/web/e2e`), dùng fileURLToPath vì dự án chạy ES Module
const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
// Thư mục gốc của toàn bộ dự án smart-elderly-care-ai (lùi lên 3 cấp từ apps/web/e2e)
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..', '..');
// Thư mục mã nguồn xử lý AI tại biên (Edge AI), nơi chứa bộ test pytest của FC19
const EDGE_DIR = path.join(REPO_ROOT, 'edge');
// Thư mục lưu trữ ảnh chụp màn hình bằng chứng và tệp kết quả JSON của FC19
const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'fc19');
// Đường dẫn tệp JSON chứa mảng kết quả 12 test case do pytest FC19 xuất ra sau khi chạy
const RESULTS_JSON = path.join(SHOT_DIR, 'fc19-results.json');

// Hàm helper: Chuyển đổi giá trị sang chuỗi và thoát các ký tự đặc biệt trong HTML (&, <, >)
// nhằm tránh vỡ bố cục bảng hoặc bị trình duyệt hiểu nhầm thành thẻ HTML khi dựng báo cáo.
function escapeHtml(text: string): string {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Thực thi suite pytest hợp nhất cảm biến FC19 trên thư mục edge và dựng ảnh chụp kết quả kiểm thử
// Mục tiêu: Đảm bảo toàn bộ 12 kịch bản hợp nhất cảm biến (Camera + Smartband) vượt qua pytest
// và tự động sinh bộ ảnh bằng chứng cho từng test case lẫn bảng tổng hợp cuối cùng.
test('Run FC19 sensor fusion pytest suite and render evidence screenshots', async ({ page }) => {
  // Nới rộng timeout của test lên 120 giây (2 phút) vì bước chạy pytest xử lý video mẫu mất nhiều thời gian
  test.setTimeout(120_000);
  // Đảm bảo thư mục lưu ảnh kết quả tồn tại trước khi pytest và Playwright ghi file vào đó
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // Bước 1: Chạy đồng bộ bộ test Python `test_fc19_sensor_fusion.py` trong thư mục `edge` và thu stdout
  const pyOut = execFileSync(
    'python',
    ['-m', 'pytest', 'tests/test_fc19_sensor_fusion.py', '-v'],
    { cwd: EDGE_DIR, encoding: 'utf8' }
  );
  // Assert kỳ vọng 1: Chuỗi log của pytest phải xác nhận đủ 12 test case đã pass
  expect(pyOut).toContain('12 passed');

  // Bước 2: Đọc dữ liệu kết quả chi tiết (12 phần tử) từ tệp JSON do pytest tạo ra
  const rows: any[] = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
  // Assert kỳ vọng 2: Số lượng dòng kết quả đọc được phải khớp đúng 12 test case
  expect(rows.length).toBe(12);

  // Bước 3: Chỉnh khung nhìn trình duyệt về 920x340 và lặp qua từng test case để vẽ thẻ HTML nền tối rồi chụp ảnh
  // Render individual verification card PNGs (tc-fc19-01..12.png)
  await page.setViewportSize({ width: 920, height: 340 });
  for (const r of rows) {
    // Tạo tên file chữ thường từ mã TC (ví dụ TC-FC19-01 -> tc-fc19-01)
    const slug = r.tcId.toLowerCase();
    // Xác định trạng thái Pass để tô huy hiệu màu xanh (#166534) hoặc đỏ (#991b1b)
    const isPass = r.status === 'Pass';
    // Dựng mã HTML thẻ xác minh riêng cho từng test case (hiển thị Test Data, Expected, Actual và JSON bằng chứng)
    const cardHtml = `<!doctype html>
<html><body style="font-family:Consolas,monospace;margin:0;padding:20px;background:#0f172a;color:#e2e8f0">
  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
    <h2 style="margin:0;font-size:18px;color:#38bdf8">${escapeHtml(r.tcId)}: ${escapeHtml(r.description)}</h2>
    <span style="padding:4px 12px;border-radius:999px;font-weight:700;font-size:13px;background:${isPass ? '#166534' : '#991b1b'};color:#fff">${escapeHtml(r.status)}</span>
  </div>
  <div style="font-size:12px;color:#94a3b8;margin-bottom:10px"><b>Test Data:</b> ${escapeHtml(r.testData)} | <b>Expected:</b> ${escapeHtml(r.expected)}</div>
  <div style="font-size:13px;background:#1e293b;padding:12px;border-radius:8px;border:1px solid #334155;margin-bottom:10px">
    <b>Actual:</b> ${escapeHtml(r.actual)}
  </div>
  <pre style="margin:0;font-size:11px;color:#cbd5e1;background:#020617;padding:10px;border-radius:6px;white-space:pre-wrap">${escapeHtml(JSON.stringify(r.evidence, null, 2))}</pre>
</body></html>`;
    // Nạp HTML thẻ vừa tạo vào trang ảo của Playwright (không cần server web) và chờ tải xong
    await page.setContent(cardHtml, { waitUntil: 'load' });
    // Chụp ảnh toàn thẻ và lưu thành file PNG riêng (tc-fc19-01.png .. tc-fc19-12.png)
    await page.screenshot({ path: path.join(SHOT_DIR, `${slug}.png`), fullPage: true });
  }

  // Bước 4: Dựng trang HTML bảng tổng hợp toàn bộ 12 test case FC19 theo định dạng báo cáo chuẩn
  // Render full summary table screenshot
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    body { font-family: Arial, sans-serif; margin: 20px; background: #ffffff; color: #0f172a; }
    h2 { margin: 0 0 6px 0; font-size: 18px; }
    p { margin: 0 0 12px 0; color: #475569; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background: #1e293b; color: #ffffff; }
    tr:nth-child(even) { background: #f8fafc; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-weight: 700; font-size: 10px; }
  </style>
</head>
<body>
  <h2>Smart Elderly Care AI (SECA) — Multimodal Sensor Fusion Engine (FC18 / TC-FC19) Test Summary</h2>
  <p>Targets: edge/src/fusion/decision_matrix.py + backend/app/services/fall_watch_fusion.py + GMDCSA-24 Fall/03.mp4 (PyTest 12/12 executed)</p>
  <table>
    <thead>
      <tr>
        <th style="width:90px">Test Case ID</th>
        <th style="width:205px">Description</th>
        <th style="width:130px">Test Data</th>
        <th style="width:165px">Expected Result</th>
        <th style="width:295px">Actual Result</th>
        <th style="width:60px">Status</th>
        <th style="width:210px">Comments</th>
      </tr>
    </thead>
    <tbody>
      ${rows
        .map(
          (r) => `<tr>
        <td><b>${escapeHtml(r.tcId)}</b></td>
        <td>${escapeHtml(r.description)}</td>
        <td>${escapeHtml(r.testData)}</td>
        <td>${escapeHtml(r.expected)}</td>
        <td>${escapeHtml(r.actual)}</td>
        <td><span class="badge" style="${r.status === 'Pass' ? 'background:#dcfce7;color:#166534' : 'background:#fee2e2;color:#991b1b'}">${escapeHtml(r.status)}</span></td>
        <td>${escapeHtml(r.comments)}</td>
      </tr>`
        )
        .join('')}
    </tbody>
  </table>
</body>
</html>`;

  // Mở rộng viewport sang kích thước desktop rộng (1320x880) để bảng 7 cột không bị xuống dòng chật chội
  await page.setViewportSize({ width: 1320, height: 880 });
  // Nạp nội dung bảng tổng hợp vào trang Playwright và chờ tải hoàn tất
  await page.setContent(html, { waitUntil: 'load' });
  // Chụp ảnh toàn bộ bảng tổng hợp lưu thành file tc-fc19-summary-table.png
  await page.screenshot({ path: path.join(SHOT_DIR, 'tc-fc19-summary-table.png'), fullPage: true });
});
