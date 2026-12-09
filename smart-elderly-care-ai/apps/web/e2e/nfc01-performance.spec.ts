/**
 * TỔNG QUAN FILE:
 * - Vai trò: Bộ kiểm thử hiệu năng & độ trễ E2E Playwright cho yêu cầu phi chức năng NFC01
 *   (Response Time & Performance Latency), đo lường thời gian phản hồi của các API trọng yếu,
 *   tốc độ truyền sinh hiệu qua WebSocket thời gian thực, độ trễ dưới mạng 4G mô phỏng (CDP),
 *   kiểm thử chịu tải 10 người dùng ảo đồng thời trong 2 phút và thời gian khởi động lạnh (cold start) của Dashboard.
 * - Ai gọi / Nơi sử dụng: Được chạy thủ công bằng Playwright CLI từ `apps/web` (thường dùng
 *   `vinh.playwright.config.ts` hoặc `playwright.config.ts`), cho phép truyền biến môi trường
 *   như `SECA_API_BASE`, `SECA_WEB_BASE`, `SECA_DOCTOR_WEB_BASE`, hoặc `NFC01_SMOKE=1` để chạy nhanh.
 * - Luồng kiểm thử / Cách hoạt động:
 *   1. Thực thi 8 kịch bản đo đạc hiệu năng (`TC-NFC01-01` .. `TC-NFC01-08`), tính các chỉ số
 *      thống kê Min, Avg, P95, Max (đơn vị mili-giây) và đối chiếu ngưỡng SLA (< 1.000 ms cho API/UI,
 *      < 2.000 ms cho WebSocket).
 *   2. Mỗi test case tự vẽ thẻ bảng HTML tóm tắt chỉ số, chụp ảnh PNG, đính kèm file ảnh + JSON vào
 *      Playwright report và ghi vào `screenshots/nfc01/nfc01-results.json` + `.md`.
 *   3. `afterAll`: Đọc file JSON kết quả và xuất ảnh bảng tổng hợp toàn module `tc-nfc01-summary-table.png`.
 */
// Suite đo hiệu năng và độ trễ API, WebSocket, tải đồng thời và khởi động lạnh dashboard cho module NFC01
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, APIRequestContext, Page, TestInfo } from '@playwright/test';

/**
 * Bộ kiểm thử Hiệu năng & Độ trễ SECA (Module NFC01: TC-NFC01-01 .. TC-NFC01-08).
 * Số lần lặp mặc định tuân theo đúng đặc tả:
 * - TC-NFC01-01: 100x Đăng nhập (< 1.0s)
 * - TC-NFC01-02: 100x Dữ liệu sinh hiệu Dashboard (< 1.0s)
 * - TC-NFC01-03: 50x Tạo + 50x Cập nhật hồ sơ người cao tuổi (< 1.0s)
 * - TC-NFC01-04: 50x Danh sách thành viên hộ + 50x Mã mời (< 1.0s)
 * - TC-NFC01-05: 50x Gửi và nhận sinh hiệu qua WebSocket (< 2.0s)
 * - TC-NFC01-06: 30x Đăng nhập + 30x Dashboard trên mạng 4G mô phỏng (< 1.0s)
 * - TC-NFC01-07: 10 Người dùng ảo đồng thời x 120s (< 1.0s, 0 lỗi)
 * - TC-NFC01-08: 10x Khởi động lạnh Dashboard (<= 1.0s render sau khi API phản hồi)
 *
 * Biến môi trường ghi đè:
 * - SECA_API_BASE=http://16.178.128.42:8000 (Cloud EC2) hoặc http://127.0.0.1:8000 (Local)
 * - SECA_WEB_BASE=https://smart-elderly-care-ai-cap1.web.app (Firebase) hoặc http://localhost:3000
 * - SECA_DOCTOR_WEB_BASE=https://smart-elderly-care-doctor.web.app
 * - NFC01_SMOKE=1 -> chế độ chạy thử nhanh 2 vòng lặp để xác minh nhanh kịch bản
 */

// --- Hằng số cấu hình địa chỉ máy chủ, WebSocket và tài khoản kiểm thử ---
// URL gốc của API Backend (mặc định local cổng 8000, có thể trỏ lên EC2 qua SECA_API_BASE)
const API_BASE = process.env.SECA_API_BASE || 'http://127.0.0.1:8000';
// URL gốc của Web Admin Portal
const WEB_BASE = process.env.SECA_WEB_BASE || 'http://localhost:3000';
// URL gốc của Cổng Bác sĩ (nếu để trống sẽ bỏ qua phần đo khởi động lạnh cho trang bác sĩ)
const DOCTOR_WEB_BASE = process.env.SECA_DOCTOR_WEB_BASE || '';
// URL WebSocket tự động chuyển giao thức http/https sang ws/wss dựa trên API_BASE
const WS_BASE = API_BASE.replace(/^http/, 'ws');

// Thông tin đăng nhập tài khoản Chủ hộ (Owner), Quản trị viên (Admin) và Bác sĩ (Doctor)
const OWNER_PHONE = process.env.SECA_OWNER_PHONE || '+84905123456';
const OWNER_PASS = process.env.SECA_OWNER_PASS || '12345678';
const ADMIN_PHONE = process.env.SECA_ADMIN_PHONE || '+84900000000';
const ADMIN_PASS = process.env.SECA_ADMIN_PASS || '12345678';
const DOCTOR_PHONE = process.env.SECA_DOCTOR_PHONE || '+84905111222';
const DOCTOR_PASS = process.env.SECA_DOCTOR_PASS || '12345678';
// Mã thiết bị giả lập dùng riêng cho bài đo WebSocket telemetry
const DEVICE_ID = process.env.SECA_TEST_DEVICE_ID || 'NFC01_PROBE_DEV';
// Cờ bật chế độ smoke test nhanh (giảm số vòng lặp từ 100/50/30 xuống 2 và tải 120s xuống 4s)
const IS_SMOKE = process.env.NFC01_SMOKE === '1';

// Đường dẫn thư mục xuất ảnh chụp và tệp bảng tổng hợp NFC01
const SHOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'screenshots', 'nfc01');
const RESULTS_JSON = path.join(SHOT_DIR, 'nfc01-results.json');
const RESULTS_MD = path.join(SHOT_DIR, 'nfc01-results-table.md');

// Kiểu dữ liệu thống kê độ trễ (số mẫu, min, trung bình, bách phân vị thứ 95, max - tính theo ms)
type LatencySummary = {
  count: number;
  minMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
};

// Kiểu dữ liệu một dòng đo đạc chi tiết của một endpoint/hành động dùng để vẽ bảng ảnh báo cáo từng TC
type MetricRow = {
  tcId: string;
  endpoint: string;
  statuses: string;
  slaMs: number;
  summary: LatencySummary;
  note?: string;
};

// Kiểu dữ liệu một dòng trong bảng tổng hợp NFC01 (JSON + Markdown)
type SummarySheetRow = {
  tcId: string;
  description: string;
  testData: string;
  expected: string;
  actual: string;
  status: 'Pass' | 'Fail';
  comments: string;
};

// Hàm helper: Lấy số lần lặp từ biến môi trường nếu có; nếu không và đang bật NFC01_SMOKE=1 thì trả `smokeDefault`, ngược lại trả `fullDefault`.
function countFor(envName: string, fullDefault: number, smokeDefault = 2): number {
  const raw = process.env[envName];
  if (raw) return Number(raw);
  return IS_SMOKE ? smokeDefault : fullDefault;
}

// Hàm helper: Tính thống kê độ trễ gồm tổng số mẫu, nhỏ nhất (min), trung bình (avg), p95 và lớn nhất (max) làm tròn 1 chữ số thập phân.
function summarize(samples: number[]): LatencySummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return {
    count: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(1)),
    avgMs: Number((sorted.length ? sum / sorted.length : 0).toFixed(1)),
    p95Ms: Number((sorted[p95Idx] ?? 0).toFixed(1)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)),
  };
}

// Hàm helper: Thoát các ký tự HTML đặc biệt (&, <, >) để chèn chuỗi an toàn vào bảng báo cáo.
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Hàm helper: Lưu hoặc cập nhật dòng kết quả hiệu năng NFC01 theo `tcId` vào tệp JSON và bảng Markdown.
function upsertSheetRow(entry: SummarySheetRow) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let list: SummarySheetRow[] = [];
  if (fs.existsSync(RESULTS_JSON)) {
    // Đọc file kết quả JSON hiện có và dự phòng mảng rỗng nếu file hỏng định dạng để tránh crash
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
    '# SECA NFC01 Test Results',
    '',
    `Target API: \`${API_BASE}\` | Target Web: \`${WEB_BASE}\` | Updated: ${new Date().toISOString()}`,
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

// Hàm helper: Dựng trang HTML bảng thống kê Min/Avg/P95/Max từ mảng `MetricRow`, chụp ảnh PNG và đính kèm cả ảnh lẫn JSON vào `testInfo`.
async function renderAndSaveReportShot(
  page: Page,
  testInfo: TestInfo,
  title: string,
  subtitle: string,
  rows: MetricRow[],
  filename: string
) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // Duyệt từng dòng metric, kiểm tra có lỗi 500/ERR hay vượt SLA không để gắn nhãn PASS/FAIL màu xanh hoặc đỏ
  const trHtml = rows
    .map((r) => {
      const hasErr = r.statuses.includes('500') || r.statuses.includes('ERR') || /err=[1-9]/.test(r.statuses);
      const passed = !hasErr && r.summary.count > 0 && r.summary.maxMs < r.slaMs;
      const badge = passed
        ? '<span style="background:#dcfce7;color:#166534;padding:3px 8px;border-radius:6px;font-weight:700">PASS</span>'
        : '<span style="background:#fee2e2;color:#991b1b;padding:3px 8px;border-radius:6px;font-weight:700">FAIL</span>';
      return `<tr>
        <td><b>${escapeHtml(r.tcId)}</b></td>
        <td><code>${escapeHtml(r.endpoint)}</code>${r.note ? `<div style="color:#64748b;font-size:11px">${escapeHtml(r.note)}</div>` : ''}</td>
        <td>${escapeHtml(r.statuses)}</td>
        <td>${r.summary.count}</td>
        <td>${r.summary.minMs}</td>
        <td><b>${r.summary.avgMs}</b></td>
        <td>${r.summary.p95Ms}</td>
        <td><b>${r.summary.maxMs}</b></td>
        <td>&lt; ${r.slaMs} ms</td>
        <td>${badge}</td>
      </tr>`;
    })
    .join('');

  // Nạp HTML vào trang Playwright và chụp ảnh toàn bảng báo cáo
  await page.setContent(`
    <html>
      <body style="font-family:Segoe UI,Arial,sans-serif;background:#f8fafc;color:#0f172a;padding:24px">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:20px;max-width:1120px;margin:0 auto">
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #e2e8f0;padding-bottom:12px;margin-bottom:16px">
            <div>
              <h2 style="margin:0;color:#0f172a">${escapeHtml(title)}</h2>
              <div style="color:#475569;font-size:13px;margin-top:4px">${escapeHtml(subtitle)}</div>
            </div>
            <div style="font-size:12px;color:#64748b;text-align:right">
              API: <code>${escapeHtml(API_BASE)}</code><br/>
              Measured: ${new Date().toISOString()}
            </div>
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead>
              <tr style="background:#f1f5f9;text-align:left">
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">TC ID</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">Endpoint / Target</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">HTTP / Errors</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">N</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">Min (ms)</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">Avg (ms)</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">P95 (ms)</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">Max (ms)</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">SLA</th>
                <th style="padding:10px;border-bottom:1px solid #cbd5e1">Status</th>
              </tr>
            </thead>
            <tbody style="line-height:1.8">${trHtml}</tbody>
          </table>
        </div>
      </body>
    </html>
  `);

  const png = await page.screenshot({ path: path.join(SHOT_DIR, filename), fullPage: true });
  await testInfo.attach(filename, { body: png, contentType: 'image/png' });
  await testInfo.attach(`${filename}.json`, {
    body: JSON.stringify(rows, null, 2),
    contentType: 'application/json',
  });
}

// Hàm helper: Thực thi một lời gọi HTTP bất đồng bộ, đo độ trễ bằng `performance.now()` (ms) và ghi nhận mã trạng thái vào tập `codes`.
async function timedCall(
  times: number[],
  codes: Set<string>,
  fn: () => Promise<{ status: () => number; json?: () => Promise<any> }>
) {
  const t0 = performance.now();
  // Đo thời gian phản hồi và mã HTTP của request, ghi nhận ERR vào tập kết quả nếu lỗi mạng
  try {
    const res = await fn();
    times.push(performance.now() - t0);
    codes.add(String(res.status()));
    return res;
  } catch {
    times.push(performance.now() - t0);
    codes.add('ERR');
    return null;
  }
}

// Hàm helper: Gửi yêu cầu POST đăng nhập qua API `/api/v1/auth/login` và trả về mã HTTP, độ trễ (ms), accessToken cùng thông tin user.
async function loginApi(request: APIRequestContext, username = OWNER_PHONE, password = OWNER_PASS) {
  const t0 = performance.now();
  const res = await request.post(`${API_BASE}/api/v1/auth/login`, {
    form: { username, password },
  });
  const ms = performance.now() - t0;
  const body = await res.json().catch(() => ({}));
  return { status: res.status(), ms, accessToken: body?.access_token as string, user: body?.user };
}

// Hàm helper: Kiểm tra một dòng `MetricRow` có đạt SLA hay không (không có lỗi 500/ERR, có ít nhất 1 mẫu và độ trễ lớn nhất < `slaMs`).
function rowPassed(r: MetricRow): boolean {
  const hasErr = r.statuses.includes('500') || r.statuses.includes('ERR') || /err=[1-9]/.test(r.statuses);
  return !hasErr && r.summary.count > 0 && r.summary.maxMs < r.slaMs;
}

// Khai báo bộ test hiệu năng NFC01 kiểm tra độ trễ API, WebSocket, mạng 4G và tải đồng thời
test.describe('SECA Response Time & Performance Latency (NFC01)', () => {
  // Timeout cho mỗi test: 2 phút khi chạy smoke test, hoặc 15 phút (900.000 ms) khi chạy full tải 100 vòng / 120s
  test.setTimeout(IS_SMOKE ? 120_000 : 900_000);

  // Kiểm thử TC-NFC01-01 đo độ trễ API đăng nhập qua 100 lần gọi đảm bảo dưới 1 giây
  // Mục tiêu: Gọi tuần tự 100 lần `POST /api/v1/auth/login` (hoặc 2 lần ở chế độ smoke), đảm bảo không lỗi và max latency < 1.000 ms.
  test('TC-NFC01-01: [BB-EP] Login API response time < 1.0s (100 iterations)', async ({ page, request }, testInfo) => {
    const iterations = countFor('NFC01_01_N', 100);
    const times: number[] = [];
    const codes = new Set<string>();

    // Lặp gọi API đăng nhập và thu thập thời gian từng lần
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      // Gọi API đăng nhập và ghi thời gian phản hồi, bắt lỗi kết nối để gắn cờ ERR thay vì dừng vòng lặp
      try {
        const res = await loginApi(request);
        times.push(res.ms);
        codes.add(String(res.status));
      } catch {
        times.push(performance.now() - t0);
        codes.add('ERR');
      }
    }

    // Tổng hợp Min/Avg/P95/Max, lưu báo cáo, chụp ảnh và assert đạt ngưỡng < 1000ms
    const row: MetricRow = {
      tcId: 'TC-NFC01-01',
      endpoint: 'POST /api/v1/auth/login',
      statuses: [...codes].join(','),
      slaMs: 1000,
      summary: summarize(times),
      note: `${iterations} iterations (Owner login)`,
    };
    const passed = rowPassed(row);
    upsertSheetRow({
      tcId: 'TC-NFC01-01',
      description: 'Verify the login API response time is under 1.0 second',
      testData: `Valid account; ${iterations} iterations`,
      expected: 'Response time < 1.0 s',
      actual: `HTTP ${row.statuses}; min ${row.summary.minMs}ms, avg ${row.summary.avgMs}ms, p95 ${row.summary.p95Ms}ms, max ${row.summary.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: IS_SMOKE ? 'Smoke mode (NFC01_SMOKE=1)' : '',
    });
    console.log('[TC-NFC01-01]', JSON.stringify(row));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-01: Login API Latency', `${iterations} iterations`, [row], 'tc-nfc01-01.png');

    expect(passed, `TC-NFC01-01 failed: status=${row.statuses}, max=${row.summary.maxMs}ms`).toBe(true);
  });

  // Kiểm thử TC-NFC01-02 đo thời gian phản hồi API dữ liệu dashboard qua 100 lượt gọi có xác thực
  // Mục tiêu: Đăng nhập 1 lần lấy token, sau đó gọi 100 lần `GET /api/v1/vitals/current` và assert mọi lần đều < 1.000 ms.
  test('TC-NFC01-02: [BB-EP] Dashboard data API response time < 1.0s (100 iterations)', async ({ page, request }, testInfo) => {
    const iterations = countFor('NFC01_02_N', 100);
    const auth = await loginApi(request);
    expect(auth.status).toBe(200);
    const headers = { Authorization: `Bearer ${auth.accessToken}` };

    const times: number[] = [];
    const codes = new Set<string>();
    // Đo thời gian gọi API lấy chỉ số sinh hiệu hiện tại qua `iterations` vòng lặp
    for (let i = 0; i < iterations; i++) {
      await timedCall(times, codes, () => request.get(`${API_BASE}/api/v1/vitals/current`, { headers }));
    }

    const row: MetricRow = {
      tcId: 'TC-NFC01-02',
      endpoint: 'GET /api/v1/vitals/current',
      statuses: [...codes].join(','),
      slaMs: 1000,
      summary: summarize(times),
      note: `${iterations} iterations (Dashboard vitals)`,
    };
    const passed = rowPassed(row);
    upsertSheetRow({
      tcId: 'TC-NFC01-02',
      description: 'Verify the dashboard data API response time is under 1.0 second',
      testData: `${iterations} iterations`,
      expected: 'Response time < 1.0 s',
      actual: `HTTP ${row.statuses}; min ${row.summary.minMs}ms, avg ${row.summary.avgMs}ms, p95 ${row.summary.p95Ms}ms, max ${row.summary.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: IS_SMOKE ? 'Smoke mode (NFC01_SMOKE=1)' : '',
    });
    console.log('[TC-NFC01-02]', JSON.stringify(row));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-02: Dashboard Data API Latency', `${iterations} iterations`, [row], 'tc-nfc01-02.png');

    expect(passed, `TC-NFC01-02 failed: status=${row.statuses}, max=${row.summary.maxMs}ms`).toBe(true);
  });

  // Kiểm thử TC-NFC01-03 đo độ trễ API tạo và cập nhật hồ sơ người cao tuổi qua 50 cặp gọi
  // Mục tiêu: Tạo 50 hồ sơ bệnh nhân mới (`POST /api/v1/patients`), cập nhật hồ sơ bệnh án (`PUT /medical-record`), xóa dọn sạch bản ghi test và assert cả hai API < 1.000 ms.
  test('TC-NFC01-03: [BB-EP] Elderly profile create & update API response time < 1.0s (50 + 50)', async ({ page, request }, testInfo) => {
    const iterations = countFor('NFC01_03_N', 50);
    const auth = await loginApi(request);
    expect(auth.status).toBe(200);
    const headers = { Authorization: `Bearer ${auth.accessToken}` };

    const createTimes: number[] = [];
    const updateTimes: number[] = [];
    const createCodes = new Set<string>();
    const updateCodes = new Set<string>();

    // Lặp tạo mới người cao tuổi -> cập nhật thông số bệnh án cho chính ID vừa tạo -> xóa dọn dữ liệu rác
    for (let i = 0; i < iterations; i++) {
      const createdRes = await timedCall(createTimes, createCodes, () =>
        request.post(`${API_BASE}/api/v1/patients`, {
          headers,
          data: { full_name: `NFC01 Elderly ${i}`, birth_year: 1948, gender: 'Nam' },
        })
      );
      const created = createdRes?.json ? await createdRes.json().catch(() => null) : null;
      if (created?.id) {
        await timedCall(updateTimes, updateCodes, () =>
          request.put(`${API_BASE}/api/v1/patients/${created.id}/medical-record`, {
            headers,
            data: { weight_kg: 60 + (i % 10), dietary_notes: `NFC01 update ${i}` },
          })
        );
        await request.delete(`${API_BASE}/api/v1/patients/${created.id}`, { headers }).catch(() => {});
      }
    }

    // Tổng hợp thống kê cho cả 2 API (Create & Update), xuất ảnh và assert cả 2 dòng đều đạt SLA < 1000ms
    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-03 (Create)', endpoint: 'POST /api/v1/patients', statuses: [...createCodes].join(','), slaMs: 1000, summary: summarize(createTimes), note: `${iterations} iterations (+cleanup)` },
      { tcId: 'TC-NFC01-03 (Update)', endpoint: 'PUT /api/v1/patients/{id}/medical-record', statuses: [...updateCodes].join(','), slaMs: 1000, summary: summarize(updateTimes), note: `${iterations} iterations` },
    ];
    const passed = rows.every(rowPassed);
    upsertSheetRow({
      tcId: 'TC-NFC01-03',
      description: 'Verify the elderly profile create/update API response time',
      testData: `${iterations} + ${iterations} iterations`,
      expected: 'Response time < 1.0 s',
      actual: `Create(${rows[0].statuses}): avg ${rows[0].summary.avgMs}ms, max ${rows[0].summary.maxMs}ms | Update(${rows[1].statuses}): avg ${rows[1].summary.avgMs}ms, max ${rows[1].summary.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: IS_SMOKE ? 'Smoke mode (NFC01_SMOKE=1)' : '',
    });
    console.log('[TC-NFC01-03]', JSON.stringify(rows));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-03: Elderly Create & Update API Latency', `${iterations} create + ${iterations} update`, rows, 'tc-nfc01-03.png');

    expect(passed, 'TC-NFC01-03 exceeded 1000ms or returned error').toBe(true);
  });

  // Kiểm thử TC-NFC01-04 đo độ trễ API danh sách thành viên hộ gia đình và lời mời qua 50 cặp gọi
  // Mục tiêu: Gọi 50 lần `GET /houses/current/members` và `GET /houses/current/invite-code`, assert cả hai không lỗi 500 và max < 1.000 ms.
  test('TC-NFC01-04: [BB-EP] Household list & invitation APIs response time < 1.0s (50 + 50)', async ({ page, request }, testInfo) => {
    const iterations = countFor('NFC01_04_N', 50);
    const auth = await loginApi(request);
    expect(auth.status).toBe(200);
    const headers = { Authorization: `Bearer ${auth.accessToken}` };

    const memberTimes: number[] = [];
    const inviteTimes: number[] = [];
    const memberCodes = new Set<string>();
    const inviteCodes = new Set<string>();

    // Lặp gọi song song tuần tự hai API thành viên hộ gia đình và mã mời
    for (let i = 0; i < iterations; i++) {
      await timedCall(memberTimes, memberCodes, () => request.get(`${API_BASE}/api/v1/houses/current/members`, { headers }));
      await timedCall(inviteTimes, inviteCodes, () => request.get(`${API_BASE}/api/v1/houses/current/invite-code`, { headers }));
    }

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-04 (Members)', endpoint: 'GET /api/v1/houses/current/members', statuses: [...memberCodes].join(','), slaMs: 1000, summary: summarize(memberTimes), note: `${iterations} iterations` },
      { tcId: 'TC-NFC01-04 (Invite)', endpoint: 'GET /api/v1/houses/current/invite-code', statuses: [...inviteCodes].join(','), slaMs: 1000, summary: summarize(inviteTimes), note: `${iterations} iterations` },
    ];
    const passed = rows.every(rowPassed);
    upsertSheetRow({
      tcId: 'TC-NFC01-04',
      description: 'Verify the household list and invitation APIs response time',
      testData: `${iterations} + ${iterations} iterations`,
      expected: 'Response time < 1.0 s',
      actual: `Members(${rows[0].statuses}): avg ${rows[0].summary.avgMs}ms, max ${rows[0].summary.maxMs}ms | Invite(${rows[1].statuses}): avg ${rows[1].summary.avgMs}ms, max ${rows[1].summary.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: [rows[1].statuses.includes('500') ? 'HTTP 500 on /invite-code (missing uuid4 deploy on target)' : '', IS_SMOKE ? 'Smoke mode (NFC01_SMOKE=1)' : ''].filter(Boolean).join('; '),
    });
    console.log('[TC-NFC01-04]', JSON.stringify(rows));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-04: Household List & Invite API Latency', `${iterations} list + ${iterations} invite`, rows, 'tc-nfc01-04.png');

    expect(passed, 'TC-NFC01-04 exceeded 1000ms or returned error').toBe(true);
  });

  // Kiểm thử TC-NFC01-05 đo độ trễ truyền dữ liệu sinh hiệu qua WebSocket từ lúc gửi 50 bản ghi
  // Mục tiêu: Mở kết nối WebSocket từ trình duyệt tới `/ws/vitals/{DEVICE_ID}`, gửi 50 bản ghi `POST /api/v1/vitals` với nhịp tim thay đổi (70..89),
  // đo cả thời gian chặng WebSocket (sau khi POST xong -> trình duyệt nhận gói `vital_update`) và tổng thời gian POST+DB+WS, assert < 2.000 ms và 0 lỗi.
  test('TC-NFC01-05: [BB-EP] WebSocket telemetry delivery latency < 2.0s (50 readings)', async ({ page, request }, testInfo) => {
    const count = countFor('NFC01_05_N', 50);
    const wsUrl = `${WS_BASE}/ws/vitals/${encodeURIComponent(DEVICE_ID)}`;

    // Mở trang cùng origin với API rồi nạp HTML nhỏ để mở kết nối WebSocket hợp lệ trong trình duyệt
    await page.goto(`${API_BASE}/docs`);
    await page.setContent(`
      <html><body style="font-family:monospace;padding:16px">
        <h2>TC-NFC01-05 WebSocket Telemetry Latency</h2>
        <div id="status">Connecting...</div>
        <div id="reading">Waiting for telemetry...</div>
      </body></html>
    `);

    // Khởi tạo WebSocket trong ngữ cảnh trang trình duyệt và lắng nghe mọi thông điệp `vital_update` kèm mốc thời gian nhận `Date.now()`
    await page.evaluate(async (url: string) => {
      const w = window as any;
      w.__wsMsgs = [];
      w.__ws = new WebSocket(url);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS connect timeout')), 10000);
        w.__ws.onopen = () => {
          clearTimeout(timer);
          document.getElementById('status')!.textContent = `Connected: ${url}`;
          resolve();
        };
        w.__ws.onerror = () => reject(new Error('WS error'));
      });
      w.__ws.onmessage = (ev: MessageEvent) => {
        if (ev.data === 'pong') return;
        // Parse JSON thông điệp WebSocket nhận về và bỏ qua frame sai định dạng để không gián đoạn stream
        try {
          const msg = JSON.parse(ev.data);
          w.__wsMsgs.push({ msg, recvWall: Date.now() });
          if (msg?.type === 'vital_update') {
            document.getElementById('reading')!.textContent = `HR=${msg.heart_rate} SpO2=${msg.spo2}%`;
          }
        } catch {}
      };
    }, wsUrl);

    const wsDelivery: number[] = [];
    const postPlusWs: number[] = [];
    const codes = new Set<string>();
    let wsErrors = 0;

    // Lần lượt gửi `count` bản ghi sinh hiệu qua POST API và đợi đúng gói WebSocket chứa `heart_rate` tương ứng về tới trình duyệt
    for (let i = 1; i <= count; i++) {
      const hr = 70 + (i % 20);
      const startIndex = await page.evaluate(() => (window as any).__wsMsgs.length);
      const sentWall = Date.now();
      // Gửi bản ghi sinh hiệu qua POST và đợi gói WebSocket về, ghi nhận lỗi mạng hoặc timeout nếu thất bại
      try {
        const postRes = await request.post(`${API_BASE}/api/v1/vitals`, {
          data: { device_id: DEVICE_ID, heart_rate: hr, spo2: 98, source: 'nfc01_ws_test' },
        });
        const postDoneWall = Date.now();
        codes.add(String(postRes.status()));
        // Kiểm tra nếu API tạo sinh hiệu không trả HTTP 201 thì tăng biến lỗi và bỏ qua bước đợi WebSocket
        if (postRes.status() !== 201) {
          wsErrors++;
          continue;
        }

        // Chờ trong mảng `window.__wsMsgs` xuất hiện phần tử mới có `heart_rate === hr` (tối đa 25 giây)
        await page.waitForFunction(
          ({ fromIdx, targetHr }) => {
            const list = (window as any).__wsMsgs || [];
            return list.slice(fromIdx).some((e: any) => e.msg?.type === 'vital_update' && Number(e.msg.heart_rate) === targetHr);
          },
          { fromIdx: startIndex, targetHr: hr },
          { timeout: 25000 }
        );

        // Tính hai chỉ số độ trễ: `wsDelivery` (server broadcast -> trình duyệt) và `postPlusWs` (gửi POST -> DB -> WS -> trình duyệt)
        const match = await page.evaluate(
          ({ fromIdx, targetHr }) => {
            const list = (window as any).__wsMsgs || [];
            return list.slice(fromIdx).find((e: any) => e.msg?.type === 'vital_update' && Number(e.msg.heart_rate) === targetHr);
          },
          { fromIdx: startIndex, targetHr: hr }
        );
        wsDelivery.push(Number(Math.max(0, match.recvWall - postDoneWall).toFixed(1)));
        postPlusWs.push(Number(Math.max(0, match.recvWall - sentWall).toFixed(1)));
      } catch {
        codes.add('ERR');
        wsErrors++;
      }
    }

    // Đóng kết nối WebSocket sau khi đo xong
    await page.evaluate(() => (window as any).__ws?.close());

    const statusStr = wsErrors > 0 ? `${[...codes].join(',')} (err=${wsErrors})` : [...codes].join(',');
    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-05 (WS hop)', endpoint: `ws://.../ws/vitals/${DEVICE_ID}`, statuses: statusStr, slaMs: 2000, summary: summarize(wsDelivery), note: 'Server broadcast -> Browser WS display' },
      { tcId: 'TC-NFC01-05 (POST+DB+WS)', endpoint: 'POST /api/v1/vitals -> WS', statuses: statusStr, slaMs: 2000, summary: summarize(postPlusWs), note: 'Includes DB write + WS broadcast' },
    ];
    const passed = wsErrors === 0 && rowPassed(rows[0]);
    upsertSheetRow({
      tcId: 'TC-NFC01-05',
      description: 'Verify the WebSocket telemetry delivery latency is under 2.0 seconds',
      testData: `${count} readings`,
      expected: 'Latency < 2.0 s for every reading',
      actual: `WS hop: avg ${rows[0].summary.avgMs}ms, max ${rows[0].summary.maxMs}ms (POST+DB+WS avg ${rows[1].summary.avgMs}ms, max ${rows[1].summary.maxMs}ms)`,
      status: passed ? 'Pass' : 'Fail',
      comments: IS_SMOKE ? 'Smoke mode (NFC01_SMOKE=1)' : '',
    });
    console.log('[TC-NFC01-05]', JSON.stringify(rows));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-05: WebSocket Telemetry Latency', `${count} readings`, rows, 'tc-nfc01-05.png');

    expect(passed, `WS delivery max ${rows[0].summary.maxMs}ms exceeded 2000ms`).toBe(true);
  });

  // Kiểm thử TC-NFC01-06 mô phỏng mạng 4G qua CDP để đo độ trễ API bảo đảm dưới 1 giây
  // Mục tiêu: Sử dụng Chrome DevTools Protocol (CDP) bóp băng thông trình duyệt về mạng 4G (4 Mbps tải xuống, 1.5 Mbps tải lên, trễ 60ms),
  // thực hiện 30 lần `fetch` đăng nhập và 30 lần `fetch` dashboard trực tiếp từ trình duyệt, assert tất cả < 1.000 ms.
  test('TC-NFC01-06: [BB-EP] API response time on 4G network < 1.0s (30 + 30)', async ({ context, page }, testInfo) => {
    const count = countFor('NFC01_06_N', 30);
    // Tạo phiên CDP và cấu hình giả lập điều kiện mạng 4G (đơn vị throughput của CDP là byte/giây)
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: (4 * 1024 * 1024) / 8,
      uploadThroughput: (1.5 * 1024 * 1024) / 8,
      latency: 60,
    });

    // Mở trang `/docs` để chạy `fetch` cùng origin chịu sự điều tiết mạng 4G của CDP
    await page.goto(`${API_BASE}/docs`);
    const metrics = await page.evaluate(
      async ({ apiBase, username, password, total }) => {
        const loginMs: number[] = [];
        const dashboardMs: number[] = [];
        let errors = 0;
        let token = '';

        // 30 lượt gọi đăng nhập trên mạng 4G
        for (let i = 0; i < total; i++) {
          const t0 = performance.now();
          const r1 = await fetch(`${apiBase}/api/v1/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ username, password }),
          });
          loginMs.push(Number((performance.now() - t0).toFixed(1)));
          if (!r1.ok) {
            errors++;
            continue;
          }
          token = (await r1.json()).access_token;
        }
        // 30 lượt gọi API vitals dashboard trên mạng 4G
        for (let i = 0; i < total; i++) {
          const t1 = performance.now();
          const r2 = await fetch(`${apiBase}/api/v1/vitals/current`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          dashboardMs.push(Number((performance.now() - t1).toFixed(1)));
          if (!r2.ok) errors++;
        }
        return { loginMs, dashboardMs, errors };
      },
      { apiBase: API_BASE, username: OWNER_PHONE, password: OWNER_PASS, total: count }
    );

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-06 (Login 4G)', endpoint: 'POST /api/v1/auth/login', statuses: `err=${metrics.errors}`, slaMs: 1000, summary: summarize(metrics.loginMs), note: `Chrome CDP 4G emulation x ${count}` },
      { tcId: 'TC-NFC01-06 (Dashboard 4G)', endpoint: 'GET /api/v1/vitals/current', statuses: `err=${metrics.errors}`, slaMs: 1000, summary: summarize(metrics.dashboardMs), note: `Chrome CDP 4G emulation x ${count}` },
    ];
    const passed = rows.every(rowPassed);
    upsertSheetRow({
      tcId: 'TC-NFC01-06',
      description: 'Verify API response time on mobile data (4G)',
      testData: `4G network (${count} + ${count})`,
      expected: 'Response time < 1.0 s on 4G',
      actual: `err=${metrics.errors}; Login max ${rows[0].summary.maxMs}ms (avg ${rows[0].summary.avgMs}ms) | Dashboard max ${rows[1].summary.maxMs}ms (avg ${rows[1].summary.avgMs}ms)`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Measured via Chrome CDP 4G emulation (physical phone SIM 4G optional check)',
    });
    console.log('[TC-NFC01-06]', JSON.stringify(rows));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-06: Simulated 4G Network Latency', `${count} login + ${count} dashboard`, rows, 'tc-nfc01-06.png');

    expect(passed, 'TC-NFC01-06 exceeded 1000ms or returned errors').toBe(true);
  });

  // Kiểm thử TC-NFC01-07 giả lập 10 người dùng ảo đồng thời trong 2 phút kiểm tra độ trễ và tỷ lệ lỗi
  // Mục tiêu: Khởi chạy đồng thời `vus` (mặc định 10) luồng song song liên tục đăng nhập + lấy vitals trong `durationMs` (120s, smoke 4s),
  // đảm bảo không có lỗi và mọi request đều < 1.000 ms.
  test('TC-NFC01-07: [BB-EP] 10 concurrent virtual users x 2 min < 1.0s & 0 errors', async ({ page, request }, testInfo) => {
    const vus = Number(process.env.NFC01_07_VUS || 10);
    const durationMs = Number(process.env.NFC01_07_DURATION_MS || (IS_SMOKE ? 4_000 : 120_000));
    const stopAt = Date.now() + durationMs;

    const allLoginMs: number[] = [];
    const allDashMs: number[] = [];
    let errors = 0;

    // Tạo `vus` worker bất đồng bộ chạy song song qua `Promise.all` cho tới khi hết thời gian `stopAt`
    await Promise.all(
      Array.from({ length: vus }, async () => {
        do {
          const t0 = performance.now();
          // Chạy luồng đăng nhập rồi tải dashboard cho từng user ảo, bắt lỗi ngoại lệ để cộng vào tổng lỗi tải
          try {
            const login = await loginApi(request);
            allLoginMs.push(login.ms);
            // Kiểm tra nếu đăng nhập thất bại khác HTTP 200 hoặc thiếu token thì tăng bộ đếm lỗi và bỏ qua GET dashboard
            if (login.status !== 200 || !login.accessToken) {
              errors++;
              continue;
            }
            const t1 = performance.now();
            const rDash = await request.get(`${API_BASE}/api/v1/vitals/current`, {
              headers: { Authorization: `Bearer ${login.accessToken}` },
            });
            allDashMs.push(performance.now() - t1);
            // Kiểm tra nếu API vitals trả mã khác HTTP 200 trong tải đồng thời thì ghi nhận một lỗi hệ thống
            if (rDash.status() !== 200) errors++;
          } catch {
            allLoginMs.push(performance.now() - t0);
            errors++;
          }
        } while (Date.now() < stopAt);
      })
    );

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-07 (10 VUs Login)', endpoint: 'POST /api/v1/auth/login', statuses: `err=${errors}`, slaMs: 1000, summary: summarize(allLoginMs), note: `${vus} VUs x ${durationMs / 1000}s` },
      { tcId: 'TC-NFC01-07 (10 VUs Dashboard)', endpoint: 'GET /api/v1/vitals/current', statuses: `err=${errors}`, slaMs: 1000, summary: summarize(allDashMs), note: `${vus} VUs x ${durationMs / 1000}s` },
    ];
    const passed = rows.every(rowPassed);
    upsertSheetRow({
      tcId: 'TC-NFC01-07',
      description: 'Verify API response time with multiple simultaneous users',
      testData: `${vus} concurrent virtual users (${durationMs / 1000}s)`,
      expected: 'Response time < 1.0 s with 0 errors',
      actual: `err=${errors}; Login(${rows[0].summary.count} req) avg ${rows[0].summary.avgMs}ms, max ${rows[0].summary.maxMs}ms | Dash(${rows[1].summary.count} req) avg ${rows[1].summary.avgMs}ms, max ${rows[1].summary.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: IS_SMOKE ? 'Smoke mode (4s instead of 120s)' : '',
    });
    console.log('[TC-NFC01-07]', JSON.stringify(rows));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-07: 10 Concurrent Virtual Users Load Test', `${vus} VUs for ${durationMs / 1000}s`, rows, 'tc-nfc01-07.png');

    expect(passed, `TC-NFC01-07 failed: errors=${errors}`).toBe(true);
  });

  // Kiểm thử TC-NFC01-08 đo thời gian khởi động nguội trang dashboard admin qua 10 ngữ cảnh trình duyệt mới
  // Mục tiêu: Tạo 10 `browserContext` hoàn toàn mới (không có cache/session sẵn), tiêm sẵn JWT vào `localStorage`, mở trang chủ Web Admin
  // và đo độ trễ render sau khi API `/api/v1/` cuối cùng hoàn tất (`<= 1.000 ms`) cũng như tổng thời gian `goto -> KPI hiển thị`.
  test('TC-NFC01-08: [BB-EG] Dashboard cold start load time <= 1.0s after request (Cold start x 10)', async ({ browser, page, request }, testInfo) => {
    const coldRuns = countFor('NFC01_08_N', 10);
    const { status, accessToken, user } = await loginApi(request, ADMIN_PHONE, ADMIN_PASS);
    expect(status).toBe(200);

    const postApiMs: number[] = [];
    const totalMs: number[] = [];
    fs.mkdirSync(SHOT_DIR, { recursive: true });

    // Chạy `coldRuns` lần khởi tạo context trình duyệt mới tinh để đo thời gian cold start
    for (let i = 1; i <= coldRuns; i++) {
      const ctx = await browser.newContext();
      // Tiêm token & user vào localStorage trước khi tải bất kỳ script nào của trang để bỏ qua bước điền form login
      await ctx.addInitScript(
        ({ tok, usr }: { tok: string; usr: unknown }) => {
          localStorage.setItem('seca_admin_token', tok);
          localStorage.setItem('seca_admin_user', JSON.stringify(usr));
        },
        { tok: accessToken, usr: user }
      );

      const coldPage = await ctx.newPage();
      let lastApiFinished = performance.now();
      // Theo dõi thời điểm request `/api/v1/` cuối cùng hoàn tất để tách riêng thời gian render UI sau API
      coldPage.on('requestfinished', (req) => {
        if (req.url().includes('/api/v1/')) lastApiFinished = performance.now();
      });

      const navStart = performance.now();
      await coldPage.goto(`${WEB_BASE}/`);
      await expect(coldPage.getByRole('heading', { name: 'Tổng quan hệ thống' })).toBeVisible({ timeout: 20000 });
      await expect(coldPage.locator('text=/\\d+\\s*\\/\\s*\\d+/').first()).toBeVisible({ timeout: 20000 });
      const renderedAt = performance.now();

      totalMs.push(Number((renderedAt - navStart).toFixed(1)));
      postApiMs.push(Number(Math.max(0, renderedAt - lastApiFinished).toFixed(1)));

      // Ở lần chạy cuối cùng, chụp lại ảnh giao diện Dashboard đang sống để lưu làm bằng chứng
      if (i === coldRuns) {
        const dashPng = await coldPage.screenshot({ path: path.join(SHOT_DIR, 'tc-nfc01-08-dashboard-live.png'), fullPage: true });
        await testInfo.attach('tc-nfc01-08-dashboard-live.png', { body: dashPng, contentType: 'image/png' });
      }
      await ctx.close();
    }

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-08 (Web Admin Post-API)', endpoint: `${WEB_BASE}/ (${coldRuns} cold starts)`, statuses: '200', slaMs: 1000, summary: summarize(postApiMs), note: 'Render delay after API finishes' },
      { tcId: 'TC-NFC01-08 (Web Admin Full Goto)', endpoint: `${WEB_BASE}/ (goto -> KPI visible)`, statuses: '200', slaMs: 1000, summary: summarize(totalMs), note: 'Full cold navigation including API calls' },
    ];

    // Kiểm tra nếu cấu hình biến môi trường DOCTOR_WEB_BASE thì đo thêm hiệu năng khởi động nguội cổng bác sĩ
    if (DOCTOR_WEB_BASE) {
      const docAuth = await loginApi(request, DOCTOR_PHONE, DOCTOR_PASS);
      expect(docAuth.status).toBe(200);
      const docPostMs: number[] = [];
      const docTotalMs: number[] = [];
      for (let i = 1; i <= coldRuns; i++) {
        const ctx = await browser.newContext();
        await ctx.addInitScript(
          ({ tok, usr }: { tok: string; usr: unknown }) => {
            localStorage.setItem('seca_doctor_token', tok);
            localStorage.setItem('seca_doctor_user', JSON.stringify(usr));
          },
          { tok: docAuth.accessToken, usr: docAuth.user }
        );
        const docPage = await ctx.newPage();
        let lastApiFinished = performance.now();
        docPage.on('requestfinished', (req) => {
          if (req.url().includes('/api/v1/')) lastApiFinished = performance.now();
        });
        const navStart = performance.now();
        await docPage.goto(`${DOCTOR_WEB_BASE}/`);
        await docPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
        const renderedAt = performance.now();
        docTotalMs.push(Number((renderedAt - navStart).toFixed(1)));
        docPostMs.push(Number(Math.max(0, renderedAt - lastApiFinished).toFixed(1)));
        if (i === coldRuns) {
          const docPng = await docPage.screenshot({ path: path.join(SHOT_DIR, 'tc-nfc01-08-doctor-live.png'), fullPage: true });
          await testInfo.attach('tc-nfc01-08-doctor-live.png', { body: docPng, contentType: 'image/png' });
        }
        await ctx.close();
      }
      rows.push(
        { tcId: 'TC-NFC01-08 (Doctor Post-API)', endpoint: `${DOCTOR_WEB_BASE}/ (${coldRuns} cold starts)`, statuses: '200', slaMs: 1000, summary: summarize(docPostMs), note: 'Doctor portal render delay after API' },
        { tcId: 'TC-NFC01-08 (Doctor Full Goto)', endpoint: `${DOCTOR_WEB_BASE}/`, statuses: '200', slaMs: 1000, summary: summarize(docTotalMs), note: 'Full cold navigation on Doctor Web' }
      );
    }

    // Assert kỳ vọng: Thời gian render giao diện Web Admin sau khi API xong phải <= 1.000 ms ở mọi lần chạy
    const passed = rows[0].summary.maxMs <= 1000;
    upsertSheetRow({
      tcId: 'TC-NFC01-08',
      description: 'Verify the dashboard screen load time after a cold start',
      testData: `Cold start x ${coldRuns}`,
      expected: 'Data appears <= 1.0 s after request',
      actual: `Web Admin post-API max ${rows[0].summary.maxMs}ms (avg ${rows[0].summary.avgMs}ms), full cold goto avg ${rows[1].summary.avgMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Measured on Web Dashboard cold browser contexts; Android .apk cold start requires adb/Maestro',
    });
    console.log('[TC-NFC01-08]', JSON.stringify(rows));
    await renderAndSaveReportShot(page, testInfo, 'TC-NFC01-08: Dashboard Cold Start Load', `Cold start x ${coldRuns}`, rows, 'tc-nfc01-08.png');

    expect(rows[0].summary.maxMs).toBeLessThanOrEqual(1000);
  });

  // Hook afterAll: Đọc file `nfc01-results.json`, dựng bảng HTML tổng hợp 8 bài đo hiệu năng và chụp ảnh `tc-nfc01-summary-table.png`
  test.afterAll(async ({ browser }) => {
    if (!fs.existsSync(RESULTS_JSON)) return;
    const list: SummarySheetRow[] = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 } });
    const page = await ctx.newPage();
    const tr = list
      .map(
        (r) => `<tr>
          <td><b>${escapeHtml(r.tcId)}</b></td>
          <td>${escapeHtml(r.description)}</td>
          <td>${escapeHtml(r.testData)}</td>
          <td>${escapeHtml(r.expected)}</td>
          <td>${escapeHtml(r.actual)}</td>
          <td><span style="padding:3px 8px;border-radius:6px;font-weight:700;background:${r.status === 'Pass' ? '#dcfce7;color:#166534' : '#fee2e2;color:#991b1b'}">${r.status}</span></td>
          <td>${escapeHtml(r.comments)}</td>
        </tr>`
      )
      .join('');
    await page.setContent(`
      <html><body style="font-family:Segoe UI,Arial,sans-serif;padding:24px;background:#f8fafc">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:20px">
          <h2 style="margin:0 0 6px 0">Smart Elderly Care AI (SECA) — Module NFC01 Summary</h2>
          <div style="color:#475569;font-size:12px;margin-bottom:14px">API: <code>${escapeHtml(API_BASE)}</code> | Web: <code>${escapeHtml(WEB_BASE)}</code></div>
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
    await page.screenshot({ path: path.join(SHOT_DIR, 'tc-nfc01-summary-table.png'), fullPage: true });
    await ctx.close();
  });
});
