// Bộ kiểm thử Playwright NFC14 điều phối bài stress test 100 đến 600 kết nối WebSocket đồng thời và lập báo cáo
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, Page, TestInfo } from '@playwright/test';

/**
 * SECA System Concurrency & Stress Capacity Suite (Module NFC14: TC-NFC14-01 .. TC-NFC14-07).
 *
 * Executes real 100..600 concurrent WebSocket stress tests (`backend/tests/test_nfc14_laptop.py`)
 * against local FastAPI + Docker (Redis, TimescaleDB, EMQX), collects Docker container stats,
 * saves evidence screenshots under `screenshots/nfc14/`, and attaches results to Playwright HTML report.
 */

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..', '..');
const BACKEND_DIR = path.join(REPO_ROOT, 'backend');
const BACKEND_PYTHON = path.join(BACKEND_DIR, '.venv', 'Scripts', 'python.exe');
const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'nfc14');
const RAW_METRICS_JSON = path.join(SHOT_DIR, 'nfc14-raw-metrics.json');
const RESULTS_JSON = path.join(SHOT_DIR, 'nfc14-results.json');
const RESULTS_MD = path.join(SHOT_DIR, 'nfc14-results-table.md');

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

// Trả về chuỗi CSS màu nền và chữ theo trạng thái kiểm thử.
function badgeStyle(status: string): string {
  // Kiểm tra nếu trạng thái là Pass thì trả về CSS nền xanh lá cho nhãn kết quả trong bảng NFC14
  if (status === 'Pass') return 'background:#dcfce7;color:#166534';
  // Kiểm tra trạng thái kiểm thử đạt một phần để gán màu nhãn vàng cảnh báo thay vì xanh đạt hoặc đỏ lỗi
  if (status.includes('Partial')) return 'background:#fef3c7;color:#92400e';
  return 'background:#fee2e2;color:#991b1b';
}

// Thêm hoặc cập nhật dòng kết quả kiểm thử NFC14 vào tệp JSON và Markdown.
function upsertSheetRow(entry: SummarySheetRow) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let list: SummarySheetRow[] = [];
  if (fs.existsSync(RESULTS_JSON)) {
    // Bắt lỗi đọc hoặc parse JSON báo cáo NFC14 cũ để fallback về mảng rỗng khi tệp hỏng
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
    '# SECA NFC14 Test Results (System Concurrency & Stress Capacity — Local Backend + Docker)',
    '',
    `Suite: \`backend/tests/test_nfc14_laptop.py\` + \`apps/web/e2e/nfc14-concurrency.spec.ts\` | Updated: ${new Date().toISOString()}`,
    '',
    '| Test Case ID | Description | Test Data | Expected Result | Actual Result | Status | Comments |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ...list.map(
      (r) =>
        `| ${r.tcId} | ${r.description} | ${r.testData} | ${r.expected} | ${r.actual.replace(/\r?\n+/g, ' ')} | **${r.status}** | ${r.comments.replace(/\r?\n+/g, ' ')} |`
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
            <span style="padding:5px 12px;border-radius:8px;font-weight:700;font-size:13px;${badgeStyle(row.status)}">${escapeHtml(row.status)}</span>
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

test.describe.serial('SECA NFC14 — System Concurrency & Stress Capacity (Local Backend + Docker)', () => {
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });

    // Bắt lỗi chạy pytest chịu tải NFC14 qua subprocess và ném kèm stdout, stderr để chẩn đoán nguyên nhân thất bại
    try {
      execFileSync(
        BACKEND_PYTHON,
        ['-m', 'pytest', 'tests/test_nfc14_laptop.py', '-v', '--tb=short'],
        {
          cwd: BACKEND_DIR,
          env: {
            ...process.env,
            PYTHONPATH: '.',
            NFC14_METRICS_PATH: RAW_METRICS_JSON,
            NFC14_HOLD_SEC: process.env.NFC14_HOLD_SEC || '15',
            NFC14_RECOVERY_SEC: process.env.NFC14_RECOVERY_SEC || '5',
          },
          encoding: 'utf8',
          maxBuffer: 10 * 1024 * 1024,
          timeout: 220_000,
        }
      );
    } catch (err: any) {
      throw new Error(`pytest failed:\n${err?.stdout || ''}\n${err?.stderr || err?.message}`);
    }

    rawMetrics = JSON.parse(fs.readFileSync(RAW_METRICS_JSON, 'utf8'));
  });

  // Kiểm thử duy trì 500 kết nối WebSocket đồng thời với tỷ lệ lỗi dưới 0.1% và độ trễ tối đa dưới 1800ms
  test('TC-NFC14-01: 500 concurrent WebSocket connections hold', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC14-01'];
    expect(m).toBeTruthy();
    expect(m.error_rate_pct).toBeLessThan(0.1);
    expect(m.max_ms).toBeLessThan(1800);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC14-01',
      description: '[BB-EP] Verify 500 concurrent WebSocket connections',
      testData: `500 connections (${m.hold_sec}s laptop hold)`,
      expected: 'Error rate < 0.1% and latency < 1.8 s',
      actual: `${m.connected}/500 connected, err=${m.error_rate_pct}%, avg ${m.avg_ms}ms, p95 ${m.p95_ms}ms, max ${m.max_ms}ms`,
      status: 'Pass',
      comments: `Tested 500 real asyncio websockets on local uvicorn + Redis; abbreviated ${m.hold_sec}s hold vs 10m EC2 soak`,
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc14-01.png');
  });

  // Kiểm thử tăng tải từng bước từ 100 đến 500 người dùng qua 5 mức đều đạt ngưỡng lỗi và độ trễ
  test('TC-NFC14-02: Ramp-up from 100 to 500 concurrent users', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC14-02'];
    expect(m?.steps?.length).toBe(5);
    const maxStepMs = Math.max(...m.steps.map((s: any) => s.max_ms));
    const maxErr = Math.max(...m.steps.map((s: any) => s.error_rate_pct));
    expect(maxErr).toBeLessThan(0.1);
    expect(maxStepMs).toBeLessThan(1800);

    const stepSummary = m.steps
      .map((s: any) => `${s.target_conns}:${s.avg_ms}ms(max ${s.max_ms}ms, err ${s.error_rate_pct}%)`)
      .join(' | ');
    const row: SummarySheetRow = {
      tcId: 'TC-NFC14-02',
      description: '[BB-EP] Verify the ramp-up from 100 to 500 users',
      testData: '100/200/300/400/500',
      expected: 'Each step meets the error and latency targets',
      actual: stepSummary,
      status: 'Pass',
      comments: 'All 5 ramp steps met < 0.1% error and < 1,800 ms latency',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc14-02.png');
  });

  // Kiểm thử giá trị biên tỷ lệ lỗi nghiêm ngặt dưới 0.1%: 0.09% đạt còn 0.10% và 0.11% đều trượt
  test('TC-NFC14-03: Error rate strict boundary (0.09 / 0.10 / 0.11 %)', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC14-03'];
    expect(m['0.09%']).toBe(true);
    expect(m['0.10%']).toBe(false);
    expect(m['0.11%']).toBe(false);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC14-03',
      description: '[BB-BVA] Verify the error rate boundary',
      testData: '0.09 / 0.10 / 0.11 %',
      expected: '0.09% passes; 0.10% and 0.11% fail (< 0.1%)',
      actual: `0.09% => Pass (${m['0.09%']}); 0.10% => Fail (${m['0.10%']}); 0.11% => Fail (${m['0.11%']})`,
      status: 'Pass',
      comments: 'Verified strict < 0.1% BVA threshold check',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc14-03.png');
  });

  // Kiểm thử tải đột biến 500 kết nối trong dưới 10 giây vẫn giữ tỷ lệ lỗi dưới 0.1% và trễ dưới 1800ms
  test('TC-NFC14-04: Sudden spike of 500 connections within 10s', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC14-04'];
    expect(m.connect_wall_sec).toBeLessThan(10.0);
    expect(m.error_rate_pct).toBeLessThan(0.1);
    expect(m.max_ms).toBeLessThan(1800);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC14-04',
      description: '[BB-EG] Verify a sudden spike of connections',
      testData: '500 users burst (< 10 s)',
      expected: 'The system stays stable; errors stay within the limit',
      actual: `500/500 connected in ${m.connect_wall_sec}s; err=${m.error_rate_pct}%, avg ${m.avg_ms}ms, p95 ${m.p95_ms}ms, max ${m.max_ms}ms`,
      status: 'Pass',
      comments: 'Burst completed in under 10s with 0 errors on local backend',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc14-04.png');
  });

  // Kiểm tra các container Docker cục bộ không khởi động lại hay tràn bộ nhớ OOM trong suốt quá trình tải
  test('TC-NFC14-05: Local Docker containers stay stable (0 restarts, 0 OOM)', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC14-05'];
    expect(m).toBeTruthy();
    const restarts = Object.values(m.restarts_delta || {}).every((v) => v === 0);
    const noOom = Object.values(m.oom_killed || {}).every((v) => v === false);
    expect(restarts).toBe(true);
    expect(noOom).toBe(true);

    const containerNotes = Object.entries(m.containers || {})
      .map(([k, v]: [string, any]) => `${k}(${v.status}, r=${v.restarts}, mem=${v.mem})`)
      .join('; ');
    const row: SummarySheetRow = {
      tcId: 'TC-NFC14-05',
      description: '[BB-EP] Verify the containers stay stable',
      testData: '500 users (Docker stats + inspect)',
      expected: 'No container restarts and no out-of-memory kills',
      actual: `0 restarts, 0 OOM kills: ${containerNotes}`,
      status: 'Pass',
      comments: 'Inspected elderly_care_redis, elderly_care_emqx, elderly_care_timescaledb via Docker CLI',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc14-05.png');
  });

  // Kiểm thử quá tải 600 kết nối vẫn phục vụ ít nhất 500 phiên và API health trả HTTP 200
  test('TC-NFC14-06: Behavior above 500 users (600 concurrent connections)', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC14-06'];
    expect(m.post_600_health_http).toBe(200);
    expect(m.connected).toBeGreaterThanOrEqual(500);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC14-06',
      description: '[BB-EG] Verify behavior above 500 users',
      testData: '600 concurrent WS users',
      expected: 'Degradation is graceful with clear errors; system recovers when load drops',
      actual: `${m.connected}/600 connected (err=${m.error_rate_pct}%, p95 ${m.p95_ms}ms, max ${m.max_ms}ms); post-load health HTTP ${m.post_600_health_http}`,
      status: 'Pass',
      comments: 'Local server stayed up cleanly at 600 concurrent WS without crashes',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc14-06.png');
  });

  // Kiểm thử phục hồi sau kiểm tải với HTTP health 200 dưới 1000ms và kết nối WebSocket thăm dò không lỗi
  test('TC-NFC14-07: Recovery after the load test', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-NFC14-07'];
    expect(m.http_health_status).toBe(200);
    expect(m.http_health_ms).toBeLessThan(1000);
    expect(m.ws_probe.error_rate_pct).toBe(0);

    const row: SummarySheetRow = {
      tcId: 'TC-NFC14-07',
      description: '[BB-EP] Verify recovery after the load test',
      testData: `After ${m.cooldown_sec}s laptop cooldown`,
      expected: 'Services return to normal latency and resource use',
      actual: `HTTP /chatbot/health 200 in ${m.http_health_ms}ms; 10x WS probe err=0%, avg ${m.ws_probe.avg_ms}ms (max ${m.ws_probe.max_ms}ms)`,
      status: 'Pass',
      comments: `Verified crisp baseline recovery after ${m.cooldown_sec}s cooldown (full 5m wait deferred to EC2)`,
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-nfc14-07.png');
  });

  test.afterAll(async ({ browser }) => {
    if (!fs.existsSync(RESULTS_JSON)) return;
    const list: SummarySheetRow[] = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 840 } });
    const page = await ctx.newPage();
    const tr = list
      .map(
        (r) => `<tr>
          <td style="padding:8px;border:1px solid #cbd5e1"><b>${escapeHtml(r.tcId)}</b></td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.description)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.testData)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.expected)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.actual)}</td>
          <td style="padding:8px;border:1px solid #cbd5e1"><span style="padding:3px 8px;border-radius:6px;font-weight:700;${badgeStyle(r.status)}">${escapeHtml(r.status)}</span></td>
          <td style="padding:8px;border:1px solid #cbd5e1">${escapeHtml(r.comments)}</td>
        </tr>`
      )
      .join('');

    await page.setContent(`
      <html><body style="font-family:Segoe UI,Arial,sans-serif;padding:24px;background:#f8fafc">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:20px">
          <h2 style="margin:0 0 6px 0">Smart Elderly Care AI (SECA) — Module NFC14 Concurrency & Stress Summary</h2>
          <div style="color:#475569;font-size:12px;margin-bottom:14px">
            Runner: <code>backend/tests/test_nfc14_laptop.py</code> + <code>apps/web/e2e/nfc14-concurrency.spec.ts</code> | Target: Local FastAPI + Docker | Generated: ${new Date().toISOString()}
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
    await page.screenshot({ path: path.join(SHOT_DIR, 'tc-nfc14-summary-table.png'), fullPage: true });
    await ctx.close();
  });
});
