// Suite E2E chạy pytest hợp nhất cảm biến FC19, tạo ảnh bằng chứng từng test case và bảng tổng hợp báo cáo
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..', '..');
const EDGE_DIR = path.join(REPO_ROOT, 'edge');
const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'fc19');
const RESULTS_JSON = path.join(SHOT_DIR, 'fc19-results.json');

// Chuyển đổi giá trị sang chuỗi và thoát các ký tự đặc biệt trong HTML.
function escapeHtml(text: string): string {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Thực thi suite pytest hợp nhất cảm biến FC19 trên thư mục edge và dựng ảnh chụp kết quả kiểm thử
test('Run FC19 sensor fusion pytest suite and render evidence screenshots', async ({ page }) => {
  test.setTimeout(120_000);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const pyOut = execFileSync(
    'python',
    ['-m', 'pytest', 'tests/test_fc19_sensor_fusion.py', '-v'],
    { cwd: EDGE_DIR, encoding: 'utf8' }
  );
  expect(pyOut).toContain('12 passed');

  const rows: any[] = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
  expect(rows.length).toBe(12);

  // Render individual verification card PNGs (tc-fc19-01..12.png)
  await page.setViewportSize({ width: 920, height: 340 });
  for (const r of rows) {
    const slug = r.tcId.toLowerCase();
    const isPass = r.status === 'Pass';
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
    await page.setContent(cardHtml, { waitUntil: 'load' });
    await page.screenshot({ path: path.join(SHOT_DIR, `${slug}.png`), fullPage: true });
  }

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

  await page.setViewportSize({ width: 1320, height: 880 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: path.join(SHOT_DIR, 'tc-fc19-summary-table.png'), fullPage: true });
});
