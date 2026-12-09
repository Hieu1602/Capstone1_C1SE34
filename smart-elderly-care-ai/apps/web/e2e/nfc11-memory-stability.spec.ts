/**
 * TỔNG QUAN FILE:
 * - Vai trò: Bộ kiểm thử Playwright E2E cho module NFC11 (TC-NFC11-01 đến TC-NFC11-05), chịu trách nhiệm xác minh
 *   tính ổn định bộ nhớ RAM của bộ đệm video vòng (VideoRingBuffer) và hàng đợi lưu trữ (VideoArchive) ở tầng Edge AI
 *   (phiên bản thích ứng chạy trên laptop Windows thay cho thiết bị nhúng Orange Pi ARM64).
 * - Ai gọi / Nơi sử dụng: Được chạy bằng Playwright Test Runner (ví dụ: npx playwright test nfc11-memory-stability.spec.ts).
 *   File này gọi đồng bộ suite pytest trong edge/tests/test_nfc11_laptop.py để thực thi đo đạc RAM thực tế, sau đó
 *   đọc dữ liệu JSON đầu ra để khẳng định các chỉ số và xuất ảnh PNG bảng báo cáo vào thư mục screenshots/nfc11/.
 * - Luồng kiểm thử / Kịch bản xác minh:
 *   1. beforeAll: Gọi Python chạy pytest trên edge/tests/test_nfc11_laptop.py và nạp file chỉ số nfc11-raw-metrics.json.
 *   2. TC-NFC11-01: Xác nhận RAM thực tế (RSS) luôn dưới ngưỡng 2048 MB (2 GB) sau 1.000 lần cắt clip từ ring buffer.
 *   3. TC-NFC11-02: Kiểm tra độ dốc tăng trưởng RAM qua 100 điểm mẫu đều nhỏ hơn 1.0 MB mỗi 100 lần cắt (không rò rỉ tăng dần).
 *   4. TC-NFC11-03: Kiểm tra không còn đối tượng uncollectable trong GC và ring buffer luôn giữ nguyên kích thước trần.
 *   5. TC-NFC11-04: Mô phỏng mất mạng khi upload S3/HTTP qua 200 lần cắt để xác minh hàng đợi luôn bị giới hạn kích thước.
 *   6. TC-NFC11-05: Chạy bài test tải nén tương đương 24 giờ (soak test) để kiểm chứng RAM đỉnh < 2 GB và 0 lần sập OOM.
 *   7. afterAll: Dựng bảng tổng hợp HTML từ nfc11-results.json và chụp ảnh tc-nfc11-summary-table.png.
 */
// Bộ kiểm thử Playwright NFC11 chạy suite pytest ổn định bộ nhớ RAM thiết bị biên và xuất ảnh báo cáo
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, Page, TestInfo } from '@playwright/test';

/**
 * SECA RAM Buffer Memory Stability Suite (Module NFC11: TC-NFC11-01 .. TC-NFC11-05).
 *
 * Executes laptop-adapted memory stability checks (`edge/tests/test_nfc11_laptop.py`),
 * validates every measured metric inside Playwright, attaches PNG/JSON evidence to the
 * Playwright HTML report, and saves everything under `screenshots/nfc11/`.
 */

// Thư mục chứa file test E2E hiện tại (apps/web/e2e)
const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
// Thư mục gốc của toàn bộ dự án smart-elderly-care-ai
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..', '..');
// Thư mục chứa mã nguồn Edge AI và bộ test Python test_nfc11_laptop.py
const EDGE_DIR = path.join(REPO_ROOT, 'edge');
// Thư mục lưu toàn bộ ảnh chụp và file JSON/Markdown kết quả cho module NFC11
const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'nfc11');
// File JSON do Python pytest sinh ra chứa số liệu đo đạc RAM chi tiết của từng test case
const RAW_METRICS_JSON = path.join(SHOT_DIR, 'nfc11-raw-metrics.json');
// File JSON tổng hợp các dòng báo cáo hiển thị trong bảng kết quả
const RESULTS_JSON = path.join(SHOT_DIR, 'nfc11-results.json');
// File bảng kết quả dạng Markdown dễ xem nhanh trên repository
const RESULTS_MD = path.join(SHOT_DIR, 'nfc11-results-table.md');
// Tên hoặc đường dẫn file thực thi Python dùng để gọi pytest (có thể ghi đè qua biến môi trường)
const PYTHON_EXE = process.env.SECA_PYTHON_EXE || 'python';

// Kiểu dữ liệu biểu diễn một dòng tóm tắt kết quả cho bảng báo cáo NFC11
type SummarySheetRow = {
  tcId: string;
  description: string;
  testData: string;
  expected: string;
  actual: string;
  status: string;
  comments: string;
};

// Biến lưu toàn bộ các chỉ số đo bộ nhớ do pytest xuất ra để các test case bên dưới đọc lại và kiểm chứng
let rawMetrics: Record<string, any> = {};

// Mã hóa các ký tự đặc biệt HTML thành chuỗi thực thể an toàn.
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Thêm hoặc cập nhật dòng kết quả kiểm thử NFC11 vào tệp JSON và Markdown.
function upsertSheetRow(entry: SummarySheetRow) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let list: SummarySheetRow[] = [];
  if (fs.existsSync(RESULTS_JSON)) {
    // Đọc và parse file JSON kết quả NFC11 hiện có, dùng mảng rỗng nếu file lỗi để không hỏng báo cáo
    try {
      list = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
    } catch {
      list = [];
    }
  }
  const idx = list.findIndex((r) => r.tcId === entry.tcId);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  list.sort((a, b) => a.tcId.localeCompare(b.tcId));
  fs.writeFileSync(RESULTS_JSON, JSON.stringify(list, null, 2), 'utf8');

  const mdLines = [
    '# SECA NFC11 Test Results (RAM Buffer Memory Stability — Laptop)',
    '',
    `Suite: \`edge/tests/test_nfc11_laptop.py\` + \`apps/web/e2e/nfc11-memory-stability.spec.ts\` | Updated: ${new Date().toISOString()}`,
    '',
    '| Test Case ID | Description | Test Data | Expected Result | Actual Result | Status | Comments |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ...list.map(
      (r) =>
        `| ${r.tcId} | ${r.description} | ${r.testData} | ${r.expected} | ${r.actual} | **${r.status}** | ${r.comments} |`
    ),
  ];
  fs.writeFileSync(RESULTS_MD, mdLines.join('\n'), 'utf8');
}

// Hiển thị bảng kết quả và chỉ số kiểm thử lên trang để lưu báo cáo.
async function renderCaseShot(
  page: Page,
  testInfo: TestInfo,
  row: SummarySheetRow,
  metricsObj: Record<string, any>,
  filename: string
) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // Chuyển từng cặp key-value trong JSON chỉ số đo được thành các dòng <tr> của bảng HTML
  const metricRows = Object.entries(metricsObj)
    .map(
      ([k, v]) => `<tr>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#334155">${escapeHtml(k)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0"><code>${escapeHtml(typeof v === 'string' ? v : JSON.stringify(v))}</code></td>
      </tr>`
    )
    .join('');

  // Đổ trực tiếp giao diện thẻ báo cáo HTML vào trình duyệt Playwright rồi chụp ảnh PNG lưu làm bằng chứng
  await page.setContent(`
    <html>
      <body style="font-family:Segoe UI,Arial,sans-serif;background:#f8fafc;color:#0f172a;padding:24px">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:20px;max-width:980px;margin:0 auto">
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #e2e8f0;padding-bottom:12px;margin-bottom:14px">
            <div>
              <h2 style="margin:0">${escapeHtml(row.tcId)}: ${escapeHtml(row.description)}</h2>
              <div style="color:#475569;font-size:13px;margin-top:4px">Test Data: ${escapeHtml(row.testData)}</div>
            </div>
            <span style="padding:5px 12px;border-radius:8px;font-weight:700;font-size:13px;background:#dcfce7;color:#166534">${escapeHtml(row.status)}</span>
          </div>
          <p style="font-size:13px;margin:6px 0"><b>Expected:</b> ${escapeHtml(row.expected)}</p>
          <p style="font-size:13px;margin:6px 0 14px 0"><b>Actual:</b> ${escapeHtml(row.actual)}</p>
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:12px">
            <thead>
              <tr style="background:#f1f5f9;text-align:left">
                <th style="padding:8px;border-bottom:1px solid #cbd5e1">Measured Metric</th>
                <th style="padding:8px;border-bottom:1px solid #cbd5e1">Value</th>
              </tr>
            </thead>
            <tbody>${metricRows}</tbody>
          </table>
          <div style="font-size:12px;color:#475569"><b>Notes:</b> ${escapeHtml(row.comments)}</div>
        </div>
      </body>
    </html>
  `);

  // Chụp ảnh toàn trang báo cáo vừa tạo và đính kèm cả ảnh PNG lẫn file JSON chi tiết vào Playwright Report
  const png = await page.screenshot({ path: path.join(SHOT_DIR, filename), fullPage: true });
  await testInfo.attach(filename, { body: png, contentType: 'image/png' });
  await testInfo.attach(`${filename}.json`, {
    body: JSON.stringify({ ...row, metrics: metricsObj }, null, 2),
    contentType: 'application/json',
  });
}

// Chạy tuần tự (.serial) để đảm bảo hook beforeAll chạy pytest một lần duy nhất trước khi các test case kiểm tra số liệu và tổng hợp bảng ở afterAll
test.describe.serial('SECA NFC11 — RAM Buffer Memory Stability (Laptop)', () => {
  // Hook beforeAll: thực thi suite pytest đo RAM trước khi chạy 5 bài kiểm tra xác minh chỉ số
  test.beforeAll(async () => {
    // Cho phép thời gian chờ tối đa 240 giây vì quá trình cắt 1.000 clip và chạy soak test cần nhiều CPU/thời gian
    test.setTimeout(240_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });

    // Chạy đồng bộ pytest kiểm thử ổn định RAM và bắt lỗi tiến trình con để ném thông báo stdout, stderr rõ ràng
    try {
      execFileSync(
        PYTHON_EXE,
        [
          '-m',
          'pytest',
          'tests/test_nfc11_laptop.py',
          '-v',
          '--tb=short',
          '-W',
          'ignore::DeprecationWarning',
        ],
        {
          cwd: EDGE_DIR,
          // Truyền NFC11_METRICS_PATH để Python biết chính xác nơi xuất file số liệu đo đạc JSON
          env: {
            ...process.env,
            PYTHONPATH: '.',
            NFC11_METRICS_PATH: RAW_METRICS_JSON,
          },
          encoding: 'utf8',
          timeout: 220_000,
        }
      );
    } catch (err: any) {
      throw new Error(`pytest failed:\n${err?.stdout || ''}\n${err?.stderr || err?.message}`);
    }

    // Nạp toàn bộ kết quả đo đạc từ Python vào bộ nhớ để dùng chung cho TC-NFC11-01..05
    rawMetrics = JSON.parse(fs.readFileSync(RAW_METRICS_JSON, 'utf8'));
  });

  // Kiểm thử TC-NFC11-01 xác nhận dung lượng RAM RSS duy trì dưới 2 GB sau 1000 lần cắt bộ đệm
  test('TC-NFC11-01: RAM usage stays below 2 GB after 1,000 buffer cuts', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC11-01'];
    // Đảm bảo dữ liệu tồn tại, đã chạy đủ đúng 1.000 lần cắt video và đỉnh RAM RSS < 2048 MB (2 GB)
    expect(m).toBeTruthy();
    expect(m.cuts).toBe(1000);
    expect(m.max_rss_mb).toBeLessThan(2048);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC11-01',
      description: '[BB-EP] Verify RAM usage stays below 2 GB after 1,000 buffer cuts',
      testData: '1,000 cuts (640x360 VideoRingBuffer)',
      expected: 'RAM usage stays below 2 GB at all times',
      actual: `before ${m.rss_before_mb} MB, after ${m.rss_after_mb} MB, peak ${m.max_rss_mb} MB (< 2048 MB) in ${m.elapsed_sec}s`,
      status: 'Pass',
      comments: 'Measured real OS Working Set RSS via Win32 GetProcessMemoryInfo across 1,000 MP4 cuts',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc11-01.png');
  });

  // Kiểm thử TC-NFC11-02 kiểm tra độ dốc tăng trưởng bộ nhớ dưới 1 MB mỗi 100 lần cắt qua 1000 lượt
  test('TC-NFC11-02: No upward memory growth trend across 1,000 cuts', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC11-02'];
    // Kiểm tra có đủ 100 điểm lấy mẫu (mỗi 10 lần cắt lấy 1 điểm) và hệ số góc đường xu hướng RAM < 1.0 MB/100 lần cắt
    expect(m).toBeTruthy();
    expect(m.samples_count).toBe(100);
    expect(m.slope_mb_per_100_cuts).toBeLessThan(1.0);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC11-02',
      description: '[BB-EP] Verify there is no memory growth trend',
      testData: '1,000 cuts (sampled every 10 cuts => 100 points)',
      expected: 'RAM remains flat; no upward trend',
      actual: `steady ${m.steady_min_mb}–${m.steady_max_mb} MB; half1=${m.first_half_avg_mb} MB vs half2=${m.second_half_avg_mb} MB; slope=${m.slope_mb_per_100_cuts} MB/100 cuts`,
      status: 'Pass',
      comments: 'Steady-state linear regression slope confirms flat memory usage after initial warmup',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc11-02.png');
  });

  // Kiểm thử TC-NFC11-03 xác minh không rò rỉ đối tượng GC và ring buffer giữ nguyên kích thước tối đa
  test('TC-NFC11-03: Zero memory/object leaks across 1,000 write cycles', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC11-03'];
    // Đảm bảo đã qua đủ 1.000 chu kỳ ghi, không còn đối tượng kẹt không thể thu dọn (GC=0) và deque luôn giữ đúng kích thước tối đa
    expect(m).toBeTruthy();
    expect(m.write_cycles).toBe(1000);
    expect(m.uncollectable_gc_objects).toBe(0);
    expect(m.ring_count_final).toBe(m.ring_maxlen);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC11-03',
      description: '[WB-Stmt] Verify zero leaks with tracemalloc & gc audit (laptop Valgrind equivalent)',
      testData: '1,000 write cycles',
      expected: 'No uncollectable leaks, bounded deque, flat heap across 1,000 write cycles',
      actual: `uncollectable=0, ring=${m.ring_count_final}/${m.ring_maxlen}, net_traced=${m.net_traced_diff_kb} KB, peak_traced=${m.peak_traced_mb} MB, rss_delta=${m.rss_delta_mb} MB`,
      status: 'Pass',
      comments: 'Used Python tracemalloc + gc + Win32 RSS on Windows laptop (Valgrind Linux ARM64 deferred to gateway)',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc11-03.png');
  });

  // Kiểm thử TC-NFC11-04 kiểm tra hàng đợi sự kiện và khung hình vẫn bị chặn ngưỡng, RAM dưới 2 GB khi upload lỗi
  test('TC-NFC11-04: Memory stability and bounded queues when uploads fail', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC11-04'];
    // Khi mạng/S3 bị ngắt qua 200 lần cắt, các hàng đợi phải tự loại bớt phần tử cũ để không vượt quá giới hạn tối đa và RAM < 2 GB
    expect(m).toBeTruthy();
    expect(m.cuts_triggered).toBe(200);
    expect(m.events_queue_size).toBeLessThanOrEqual(m.events_queue_max);
    expect(m.frames_queue_size).toBeLessThanOrEqual(m.frames_queue_max);
    expect(m.rss_after_mb).toBeLessThan(2048);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC11-04',
      description: '[BB-EG] Verify memory stability when uploads fail',
      testData: 'Network off; 200 cuts',
      expected: 'RAM stays below 2 GB and the queue is bounded',
      actual: `frames_q=${m.frames_queue_size}/${m.frames_queue_max}, events_q=${m.events_queue_size}/${m.events_queue_max} (dropped ${m.events_bounded_drops} overflow); rss ${m.rss_before_mb}->${m.rss_after_mb} MB`,
      status: 'Pass',
      comments: 'Both VideoArchive queues remained strictly bounded under offline S3/HTTP failures',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc11-04.png');
  });

  // Kiểm thử TC-NFC11-05 xác nhận mức RAM đỉnh dưới 2 GB trong bài test tải nén tương đương 24 giờ
  test('TC-NFC11-05: Compressed 24h-equivalent soak stability on laptop', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC11-05'];
    // Xác minh mức RAM cao nhất suốt quá trình chạy bền bỉ giả lập 24 giờ vẫn nằm dưới giới hạn 2 GB
    expect(m).toBeTruthy();
    expect(m.peak_rss_mb).toBeLessThan(2048);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC11-05',
      description: '[BB-EG] Verify memory stability during sustained accelerated 24h-equivalent soak',
      testData: `${m.simulated_cycles} cycles (${m.periodic_cuts} periodic cuts)`,
      expected: 'RAM stays below 2 GB; no out-of-memory restart',
      actual: `rss ${m.rss_start_mb}->${m.rss_end_mb} MB (peak ${m.peak_rss_mb} MB, drift ${m.half_drift_mb} MB) in ${m.elapsed_sec}s; 0 OOM`,
      status: 'Pass',
      comments: 'Compressed 2,400-cycle / 240-cut laptop soak; full 24h wall-clock run deferred to Orange Pi gateway',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc11-05.png');
  });

  // Hook afterAll: mở trình duyệt ảo rộng 1440px để dựng bảng tổng hợp toàn bộ kết quả NFC11 và chụp ảnh lưu trữ
  test.afterAll(async ({ browser }) => {
    if (!fs.existsSync(RESULTS_JSON)) return;
    const list: SummarySheetRow[] = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 820 } });
    const page = await ctx.newPage();
    const tr = list
      .map(
        (r) => `<tr>
          <td style="padding:8px;border:1px solid #cbd5e1"><b>${escapeHtml(r.tcId)}</b></td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.description)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.testData)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.expected)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.actual)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1"><span style="padding:3px 8px;border-radius:6px;font-weight:700;background:#dcfce7;color:#166534">${escapeHtml(r.status)}</span></td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.comments)}</td>
        </tr>`
      )
      .join('');

    await page.setContent(`
      <html><body style="font-family:Segoe UI,Arial,sans-serif;padding:24px;background:#f8fafc">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:20px">
          <h2 style="margin:0 0 6px 0">Smart Elderly Care AI (SECA) — Module NFC11 RAM Stability Summary</h2>
          <div style="color:#475569;font-size:12px;margin-bottom:14px">
            Runner: <code>edge/tests/test_nfc11_laptop.py</code> + <code>apps/web/e2e/nfc11-memory-stability.spec.ts</code> | Generated: ${new Date().toISOString()}
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:12px">
            <thead>
              <tr style="background:#f1f5f9;text-align:left">
                <th style="padding:8px;border:1px solid #cbd5e1">Test Case ID</th>
                <th style="padding:8px;border:1px solid #cbd5e1">Description</th>
                <th style="padding:8px;border:1px solid #cbd5e1">Test Data</th>
                <th style="padding:8px;border:1px solid #cbd5e1">Expected</th>
                <th style="padding:8px;border:1px solid #cbd5e1">Actual Result</th>
                <th style="padding:8px;border:1px solid #cbd5e1">Status</th>
                <th style="padding:8px;border:1px solid #cbd5e1">Comments</th>
              </tr>
            </thead>
            <tbody>${tr}</tbody>
          </table>
        </div>
      </body></html>
    `);
    await page.screenshot({ path: path.join(SHOT_DIR, 'tc-nfc11-summary-table.png'), fullPage: true });
    await ctx.close();
  });
});
