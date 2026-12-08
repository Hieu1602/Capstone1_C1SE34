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

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..', '..');
const EDGE_DIR = path.join(REPO_ROOT, 'edge');
const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'nfc11');
const RAW_METRICS_JSON = path.join(SHOT_DIR, 'nfc11-raw-metrics.json');
const RESULTS_JSON = path.join(SHOT_DIR, 'nfc11-results.json');
const RESULTS_MD = path.join(SHOT_DIR, 'nfc11-results-table.md');
const PYTHON_EXE = process.env.SECA_PYTHON_EXE || 'python';

type SummarySheetRow = {
  tcId: string;
  description: string;
  testData: string;
  expected: string;
  actual: string;
  status: string;
  comments: string;
};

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
  const metricRows = Object.entries(metricsObj)
    .map(
      ([k, v]) => `<tr>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#334155">${escapeHtml(k)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0"><code>${escapeHtml(typeof v === 'string' ? v : JSON.stringify(v))}</code></td>
      </tr>`
    )
    .join('');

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

  const png = await page.screenshot({ path: path.join(SHOT_DIR, filename), fullPage: true });
  await testInfo.attach(filename, { body: png, contentType: 'image/png' });
  await testInfo.attach(`${filename}.json`, {
    body: JSON.stringify({ ...row, metrics: metricsObj }, null, 2),
    contentType: 'application/json',
  });
}

test.describe.serial('SECA NFC11 — RAM Buffer Memory Stability (Laptop)', () => {
  test.beforeAll(async () => {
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

    rawMetrics = JSON.parse(fs.readFileSync(RAW_METRICS_JSON, 'utf8'));
  });

  // Kiểm thử TC-NFC11-01 xác nhận dung lượng RAM RSS duy trì dưới 2 GB sau 1000 lần cắt bộ đệm
  test('TC-NFC11-01: RAM usage stays below 2 GB after 1,000 buffer cuts', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC11-01'];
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
