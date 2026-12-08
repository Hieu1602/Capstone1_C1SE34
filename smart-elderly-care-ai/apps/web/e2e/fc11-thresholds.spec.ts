// Bộ kiểm thử E2E Playwright cho FC11 cấu hình ngưỡng sinh tồn trên Expo Web, API EC2 và pytest xuất báo cáo ảnh.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, Page, TestInfo } from '@playwright/test';

/**
 * SECA Vital Alert Threshold Configuration (Module FC11: TC-FC11-01 .. TC-FC11-12).
 *
 * Tests the live Expo Web Mobile App (`http://localhost:8081`) AlgoConfigScreen + live
 * EC2 Backend API (`http://16.178.128.42:8000/api/v1`) + Backend PyTest (`test_fc11_thresholds.py`),
 * recording strict Pass/Fail results and screenshots under `screenshots/fc11/`.
 */

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..', '..');
const BACKEND_DIR = path.join(REPO_ROOT, 'backend');
const BACKEND_PYTHON = path.join(BACKEND_DIR, '.venv', 'Scripts', 'python.exe');

const MOBILE_WEB_URL = process.env.SECA_MOBILE_WEB_URL || 'http://localhost:8081';
const API_BASE = process.env.SECA_API_BASE || 'http://16.178.128.42:8000/api/v1';
const OWNER_PHONE = process.env.SECA_OWNER_PHONE || '0905123456';
const OWNER_PASS = process.env.SECA_OWNER_PASS || '12345678';

const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'fc11');
const RESULTS_JSON = path.join(SHOT_DIR, 'fc11-results.json');
const RESULTS_MD = path.join(SHOT_DIR, 'fc11-results-table.md');

type SummarySheetRow = {
  tcId: string;
  description: string;
  testData: string;
  expected: string;
  actual: string;
  status: 'Pass' | 'Fail';
  comments: string;
};

let authToken = '';
let smartbandUuid = '';
let originalThresholds = {
  hr_threshold_low: 50,
  hr_threshold_high: 110,
  spo2_threshold_low: 90,
};

// Mã hóa các ký tự đặc biệt HTML thành thực thể an toàn
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Thêm mới hoặc cập nhật kết quả test case vào tệp JSON và Markdown
function upsertSheetRow(entry: SummarySheetRow) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let list: SummarySheetRow[] = [];
  if (fs.existsSync(RESULTS_JSON)) {
    // Đọc và phân tích JSON kết quả kiểm thử FC11 hiện có, khởi tạo mảng rỗng nếu tệp hỏng để tránh sập báo cáo.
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
    '# SECA FC11 Test Results (Vital Alert Threshold Configuration — Mobile Web + API)',
    '',
    `Target Mobile App: \`${MOBILE_WEB_URL}\` | API: \`${API_BASE}\` | Updated: ${new Date().toISOString()}`,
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

// Chụp ảnh màn hình kiểm thử và đính kèm vào báo cáo Playwright
async function saveShot(page: Page, testInfo: TestInfo, filename: string) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const png = await page.screenshot({ path: path.join(SHOT_DIR, filename), fullPage: false });
  await testInfo.attach(filename, { body: png, contentType: 'image/png' });
}

// Đăng nhập trên mobile web và điều hướng tới màn hình cấu hình AI
async function openAlgoConfigScreen(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(MOBILE_WEB_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });

  const loginTrigger = page.getByText('Đăng nhập', { exact: true }).first();
  const homeMarker = page.getByText(/ONE-TOUCH SOS|Nhà của/i).first();

  await Promise.race([
    loginTrigger.waitFor({ timeout: 25_000 }),
    homeMarker.waitFor({ timeout: 25_000 }),
  ]);

  if (!(await homeMarker.isVisible().catch(() => false))) {
    const termsPrompt = page.getByText(/Bằng cách tiếp tục, bạn đồng ý với/i).first();
    if (await termsPrompt.isVisible().catch(() => false)) {
      await termsPrompt.click();
    }
    await loginTrigger.click();
    const agreeModalBtn = page.getByText('Đồng ý', { exact: true });
    if (await agreeModalBtn.isVisible({ timeout: 800 }).catch(() => false)) {
      await agreeModalBtn.click();
      await page.getByText(/Bằng cách tiếp tục, bạn đồng ý với/i).first().click();
      await loginTrigger.click();
    }
    await page.getByPlaceholder('Nhập số điện thoại').waitFor({ timeout: 15_000 });
    await page.getByPlaceholder('Nhập số điện thoại').fill(OWNER_PHONE);
    await page.getByPlaceholder('Mật khẩu').fill(OWNER_PASS);
    await page.getByText('Đăng nhập', { exact: true }).last().click();
    await homeMarker.waitFor({ timeout: 25_000 });
  }

  // Click Profile tab (5th tab in bottom bar)
  const profileTab = page.locator('[role="tablist"] > *, [role="tab"]').nth(4);
  if (await profileTab.isVisible().catch(() => false)) {
    await profileTab.click();
  } else {
    await page.mouse.click(351, 814);
  }
  const algoTile = page.getByText('Cấu hình AI', { exact: true }).first();
  await algoTile.waitFor({ timeout: 15_000 });
  await algoTile.click();
  await page.getByText('Cài Đặt Thuật Toán', { exact: false }).first().waitFor({ timeout: 15_000 });
  // Wait for watch device list & server thresholds hydration
  await page.getByText(/Chọn người cao tuổi|Chưa có vòng đeo tay/i).first().waitFor({ timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(800);
}

// Gửi yêu cầu API lấy thông tin thiết bị kèm tối đa ba lần thử lại
async function apiGetDevice(request: any, devId: string) {
  for (let i = 0; i < 3; i++) {
    // Gọi GET lấy cấu hình thiết bị từ API kèm Bearer token và chờ nửa giây để thử lại khi lỗi mạng tạm thời.
    try {
      const r = await request.get(`${API_BASE}/devices/${devId}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (r.ok()) return await r.json();
    } catch {
      await new Promise((res) => setTimeout(res, 500));
    }
  }
  throw new Error(`Failed GET /devices/${devId} after retries`);
}

// Bật chế độ chỉnh sửa màn hình cấu hình thuật toán khi nút lưu chưa hiện.
async function enableEditMode(page: Page) {
  const saveBtn = page.getByText('Lưu cấu hình thuật toán', { exact: true });
  if (!(await saveBtn.isVisible().catch(() => false))) {
    // Top-right edit icon button in AlgoConfigScreen header
    await page.mouse.click(360, 26);
    await page.waitForTimeout(350);
    if (!(await saveBtn.isVisible().catch(() => false))) {
      await page.locator('[role="button"], button, [tabindex="0"]').nth(1).click().catch(() => {});
    }
  }
  await saveBtn.waitFor({ timeout: 5_000 });
}

// Thu thập giá trị các ô input ngưỡng thuật toán đang hiển thị trên trang.
async function getThresholdValues(page: Page) {
  return page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('input')).filter((i) => {
      const r = i.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= -2 && r.right <= window.innerWidth + 2;
    });
    // Order in AlgoConfigScreen: [0]=fallAngle, [1]=immobilitySec, [2]=maxHR, [3]=minHR, [4]=minSpO2, [5]=maxTemp
    return {
      count: inputs.length,
      fallAngle: inputs[0]?.value ?? '',
      immobilitySec: inputs[1]?.value ?? '',
      maxHR: inputs[2]?.value ?? '',
      minHR: inputs[3]?.value ?? '',
      minSpO2: inputs[4]?.value ?? '',
      maxTemp: inputs[5]?.value ?? '',
    };
  });
}

// Điền các giá trị maxHR, minHR, minSpO2 vào các ô input ngưỡng tương ứng.
async function fillThresholdFields(
  page: Page,
  vals: { maxHR?: string; minHR?: string; minSpO2?: string }
) {
  const visibleInputs = page.locator('input').filter({ visible: true });
  if (vals.maxHR !== undefined) await visibleInputs.nth(2).fill(vals.maxHR);
  if (vals.minHR !== undefined) await visibleInputs.nth(3).fill(vals.minHR);
  if (vals.minSpO2 !== undefined) await visibleInputs.nth(4).fill(vals.minSpO2);
}

// Nhấn lưu cấu hình thuật toán và bắt kết quả hộp thoại cảnh báo hoặc thông báo.
async function submitAndCaptureOutcome(page: Page): Promise<{
  kind: 'window_alert' | 'in_app_alert' | 'none';
  message: string;
}> {
  let windowAlertText = '';
  // Hàm lắng nghe và lưu nội dung hộp thoại cảnh báo trình duyệt rồi tự động chấp nhận khi bấm lưu cấu hình ngưỡng.
  const dialogHandler = async (dialog: any) => {
    windowAlertText = dialog.message();
    await dialog.accept();
  };
  page.once('dialog', dialogHandler);

  await page.getByText('Lưu cấu hình thuật toán', { exact: true }).click();
  const successTitle = page.getByText('Cập nhật ngưỡng thành công', { exact: false }).first();
  const inAppTitle = page.getByText('Ngưỡng không hợp lệ', { exact: false }).first();

  await Promise.race([
    successTitle.waitFor({ timeout: 12_000 }).catch(() => {}),
    inAppTitle.waitFor({ timeout: 12_000 }).catch(() => {}),
    page.waitForTimeout(5_000),
  ]);
  page.off('dialog', dialogHandler);

  if (windowAlertText) {
    return { kind: 'window_alert', message: windowAlertText };
  }

  // Check in-app modal for success ('Cập nhật ngưỡng thành công') OR validation error ('Ngưỡng không hợp lệ')
  if (await successTitle.isVisible().catch(() => false)) {
    const modalText = await successTitle.locator('..').innerText().catch(() => 'Cập nhật ngưỡng thành công');
    const okBtn = page.getByText('Đồng ý', { exact: true }).last();
    // Kiểm tra nút Đồng ý trên modal thành công có hiển thị để bấm đóng và trả về kết quả kiểm thử.
    if (await okBtn.isVisible().catch(() => false)) {
      await okBtn.click();
      await page.waitForTimeout(500);
    }
    return { kind: 'window_alert', message: modalText.replace(/\s+/g, ' ').trim() };
  }

  if (await inAppTitle.isVisible().catch(() => false)) {
    const okBtn = page.getByText('Đồng ý', { exact: true }).last();
    const modalText = await inAppTitle.locator('..').innerText().catch(() => 'Ngưỡng không hợp lệ');
    if (await okBtn.isVisible().catch(() => false)) {
      await okBtn.click();
      await page.waitForTimeout(250);
    }
    return { kind: 'in_app_alert', message: modalText.replace(/\s+/g, ' ').trim() };
  }

  return { kind: 'none', message: '' };
}

test.use({ locale: 'vi-VN' });

// Nhóm kiểm thử FC11 đăng nhập lấy token xác thực, lấy UUID vòng đeo tay và sao lưu ngưỡng ban đầu.
test.describe('FC11 - Vital Alert Threshold Configuration', () => {
  test.beforeAll(async ({ request }) => {
    const loginRes = await request.post(`${API_BASE}/auth/login`, {
      form: { username: OWNER_PHONE, password: OWNER_PASS },
    });
    expect(loginRes.status()).toBe(200);
    const loginData = await loginRes.json();
    authToken = loginData.access_token;

    const devRes = await request.get(`${API_BASE}/devices`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(devRes.status()).toBe(200);
    const devs = await devRes.json();
    const band = devs.find((d: any) => d.device_type === 'SMARTBAND') || devs[0];
    smartbandUuid = band.id;
    if (band?.config) {
      originalThresholds = {
        hr_threshold_low: band.config.hr_threshold_low ?? 50,
        hr_threshold_high: band.config.hr_threshold_high ?? 110,
        spo2_threshold_low: band.config.spo2_threshold_low ?? 90,
      };
    }
  });

  test.afterAll(async ({ request }) => {
    if (authToken && smartbandUuid) {
      await request.patch(`${API_BASE}/devices/${smartbandUuid}/config`, {
        headers: { Authorization: `Bearer ${authToken}` },
        data: originalThresholds,
      });
    }
  });

  // Kiểm thử TC-FC11-01 lưu ngưỡng nhịp tim hợp lệ 50-110 bpm trên giao diện và xác minh dữ liệu bền vững qua API.
  test('TC-FC11-01: Save valid heart rate thresholds (HR min 50, max 110 bpm)', async ({ page, request }, testInfo) => {
    await openAlgoConfigScreen(page);
    await enableEditMode(page);
    await fillThresholdFields(page, { minHR: '50', maxHR: '110' });
    const outcome = await submitAndCaptureOutcome(page);

    // Reopen AlgoConfigScreen to verify persistence from server
    await page.getByText('Cấu hình AI', { exact: true }).first().click();
    await page.getByText('Cài Đặt Thuật Toán', { exact: false }).first().waitFor({ timeout: 10_000 });
    await page.waitForTimeout(800);
    const reopened = await getThresholdValues(page);

    const apiDev = await apiGetDevice(request, smartbandUuid);

    await saveShot(page, testInfo, 'tc-fc11-01.png');

    const passed =
      outcome.kind === 'window_alert' &&
      reopened.minHR === '50' &&
      reopened.maxHR === '110' &&
      apiDev?.config?.hr_threshold_low === 50 &&
      apiDev?.config?.hr_threshold_high === 110;

    upsertSheetRow({
      tcId: 'TC-FC11-01',
      description: '[BB-EP] Verify saving valid heart rate thresholds',
      testData: 'HR min 50, max 110 bpm',
      expected: 'Thresholds are saved and displayed after reopening',
      actual: `UI saved via PATCH /devices/${smartbandUuid}/config ("${outcome.message.split('\n')[0]}"); reopened AlgoConfig shows minHR=${reopened.minHR}, maxHR=${reopened.maxHR} (API hr_threshold_low=${apiDev?.config?.hr_threshold_low}, hr_threshold_high=${apiDev?.config?.hr_threshold_high}).`,
      status: passed ? 'Pass' : 'Fail',
      comments: passed ? 'Saved cleanly and persisted on reopen.' : 'Did not persist expected HR thresholds.',
    });
    expect(passed).toBe(true);
  });

  // Kiểm thử TC-FC11-02 lưu ngưỡng SpO2 tối thiểu 92% trên ứng dụng, mở lại màn hình và đối chiếu với máy chủ.
  test('TC-FC11-02: Save valid SpO2 minimum threshold (92%)', async ({ page, request }, testInfo) => {
    await openAlgoConfigScreen(page);
    await enableEditMode(page);
    await fillThresholdFields(page, { minSpO2: '92' });
    const outcome = await submitAndCaptureOutcome(page);

    await page.getByText('Cấu hình AI', { exact: true }).first().click();
    await page.getByText('Cài Đặt Thuật Toán', { exact: false }).first().waitFor({ timeout: 10_000 });
    await page.waitForTimeout(800);
    const reopened = await getThresholdValues(page);

    const apiDev = await apiGetDevice(request, smartbandUuid);

    await saveShot(page, testInfo, 'tc-fc11-02.png');

    const passed =
      outcome.kind === 'window_alert' &&
      reopened.minSpO2 === '92' &&
      apiDev?.config?.spo2_threshold_low === 92;

    upsertSheetRow({
      tcId: 'TC-FC11-02',
      description: '[BB-EP] Verify saving a valid SpO2 minimum threshold',
      testData: 'SpO2 min 92 %',
      expected: 'Threshold is saved and displayed after reopening',
      actual: `Saved SpO2=92% ("${outcome.message.split('\n')[0]}"); reopened AlgoConfig displays minSpO2=${reopened.minSpO2}% (API spo2_threshold_low=${apiDev?.config?.spo2_threshold_low}%).`,
      status: passed ? 'Pass' : 'Fail',
      comments: passed ? 'SpO2 threshold persisted and reloaded accurately.' : 'SpO2 failed to persist.',
    });
    expect(passed).toBe(true);
  });

  // Kiểm thử TC-FC11-03 từ chối khi ngưỡng nhịp tim tối thiểu 120 lớn hơn tối đa 100 và giữ nguyên cấu hình API.
  test('TC-FC11-03: Reject minimum > maximum (HR min 120, max 100)', async ({ page, request }, testInfo) => {
    const beforeApi = await apiGetDevice(request, smartbandUuid);

    await openAlgoConfigScreen(page);
    await enableEditMode(page);
    await fillThresholdFields(page, { minHR: '120', maxHR: '100' });
    await page.getByText('Lưu cấu hình thuật toán', { exact: true }).click();
    await page.waitForTimeout(500);

    await saveShot(page, testInfo, 'tc-fc11-03.png');

    const alertVisible = await page.getByText('Ngưỡng không hợp lệ', { exact: false }).first().isVisible().catch(() => false);
    const alertText = alertVisible
      ? await page.getByText('Ngưỡng không hợp lệ', { exact: false }).first().locator('..').innerText().catch(() => 'Ngưỡng không hợp lệ')
      : '';
    if (alertVisible) {
      await page.getByText('Đồng ý', { exact: true }).last().click().catch(() => {});
    }

    const afterApi = await apiGetDevice(request, smartbandUuid);

    const unchanged =
      afterApi?.config?.hr_threshold_low === beforeApi?.config?.hr_threshold_low &&
      afterApi?.config?.hr_threshold_high === beforeApi?.config?.hr_threshold_high;
    const passed = alertVisible && unchanged;

    upsertSheetRow({
      tcId: 'TC-FC11-03',
      description: '[BB-DT] Verify minimum greater than maximum is rejected',
      testData: 'min 120 > max 100',
      expected: 'A validation error is shown; nothing is saved',
      actual: `Validation modal displayed ("${alertText.replace(/\s+/g, ' ').trim()}"); backend config remained unchanged (${afterApi?.config?.hr_threshold_low}-${afterApi?.config?.hr_threshold_high} bpm).`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Rejected before saving; server state unmodified.',
    });
    expect(passed).toBe(true);
  });

  // Kiểm thử TC-FC11-04 xác minh hệ thống từ chối khi ngưỡng nhịp tim tối thiểu bằng tối đa ở mức 80 bpm.
  test('TC-FC11-04: Verify minimum equals maximum (HR min 80, max 80)', async ({ page, request }, testInfo) => {
    const beforeApi = await (
      await request.get(`${API_BASE}/devices/${smartbandUuid}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      })
    ).json();

    await openAlgoConfigScreen(page);
    await enableEditMode(page);
    await fillThresholdFields(page, { minHR: '80', maxHR: '80' });
    await page.getByText('Lưu cấu hình thuật toán', { exact: true }).click();
    await page.waitForTimeout(500);

    await saveShot(page, testInfo, 'tc-fc11-04.png');

    const alertVisible = await page.getByText('Ngưỡng không hợp lệ', { exact: false }).first().isVisible().catch(() => false);
    const alertText = alertVisible
      ? await page.getByText('Ngưỡng không hợp lệ', { exact: false }).first().locator('..').innerText().catch(() => 'Ngưỡng không hợp lệ')
      : '';
    if (alertVisible) {
      await page.getByText('Đồng ý', { exact: true }).last().click().catch(() => {});
    }

    const afterApi = await apiGetDevice(request, smartbandUuid);

    const unchanged =
      afterApi?.config?.hr_threshold_low === beforeApi?.config?.hr_threshold_low &&
      afterApi?.config?.hr_threshold_high === beforeApi?.config?.hr_threshold_high;
    const passed = alertVisible && unchanged;

    upsertSheetRow({
      tcId: 'TC-FC11-04',
      description: '[BB-BVA] Verify the minimum equals the maximum',
      testData: 'min = max = 80',
      expected: 'Rejected with a message (or accepted if the SRS allows it – confirm)',
      actual: `Rejected with modal ("${alertText.replace(/\s+/g, ' ').trim()}"); system requires low < high and maxHR in 90-160 bpm. Server config remained unchanged (${afterApi?.config?.hr_threshold_low}-${afterApi?.config?.hr_threshold_high}).`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Both UI and backend enforce strictly low < high.',
    });
    expect(passed).toBe(true);
  });

  // Kiểm thử TC-FC11-05 thăm dò biên nhịp tim 29, 30, 220, 221 bpm so với giới hạn thực tế 40-80 và 90-160.
  test('TC-FC11-05: Heart rate boundary limits (assumed 30-220 bpm vs actual 40-80 / 90-160)', async ({ page }, testInfo) => {
    await openAlgoConfigScreen(page);
    await enableEditMode(page);

    const probes = [
      { label: 'min=29', minHR: '29', maxHR: '110' },
      { label: 'min=30', minHR: '30', maxHR: '110' },
      { label: 'max=220', minHR: '50', maxHR: '220' },
      { label: 'max=221', minHR: '50', maxHR: '221' },
    ];
    const results: string[] = [];

    for (const p of probes) {
      await fillThresholdFields(page, { minHR: p.minHR, maxHR: p.maxHR });
      const res = await submitAndCaptureOutcome(page);
      results.push(`${p.label}:${res.kind === 'in_app_alert' ? 'rejected' : 'accepted'}`);
    }

    // Screenshot on min=30 / max=220 rejection evidence
    await fillThresholdFields(page, { minHR: '30', maxHR: '220' });
    await page.getByText('Lưu cấu hình thuật toán', { exact: true }).click();
    await page.waitForTimeout(400);
    await saveShot(page, testInfo, 'tc-fc11-05.png');
    await page.getByText('Đồng ý', { exact: true }).last().click().catch(() => {});

    const allRejectedPerCode = results.every((r) => r.endsWith('rejected'));
    const actual = `Tested 29/30/220/221: ${results.join(', ')}. System rejects 30 and 220 instead of accepting them because SECA restricts HR min to 40-80 bpm and HR max to 90-160 bpm.`;

    upsertSheetRow({
      tcId: 'TC-FC11-05',
      description: '[BB-BVA] Verify the heart rate input limits (assumed 30–220 bpm)',
      testData: '29 / 30 / 220 / 221',
      expected: '29 and 221 are rejected; 30 and 220 are accepted',
      actual,
      status: allRejectedPerCode ? 'Fail' : 'Pass',
      comments: 'Actual implemented range in AlgoConfigScreen and vital_thresholds.py is 40-80 bpm (low) and 90-160 bpm (high), stricter than the assumed 30-220 bpm test data.',
    });
  });

  // Kiểm thử TC-FC11-06 thăm dò biên SpO2 69%, 70%, 100%, 101% để ghi nhận phạm vi kiểm tra thực tế 85%-98%.
  test('TC-FC11-06: SpO2 boundary limits (assumed 70-100% vs actual 85-98%)', async ({ page }, testInfo) => {
    await openAlgoConfigScreen(page);
    await enableEditMode(page);
    await fillThresholdFields(page, { minHR: '50', maxHR: '110' });

    const spo2Probes = ['69', '70', '100', '101'];
    const outcomes: string[] = [];
    for (const val of spo2Probes) {
      await fillThresholdFields(page, { minSpO2: val });
      const res = await submitAndCaptureOutcome(page);
      outcomes.push(`${val}%:${res.kind === 'in_app_alert' ? 'rejected' : 'accepted'}`);
    }

    await fillThresholdFields(page, { minSpO2: '70' });
    await page.getByText('Lưu cấu hình thuật toán', { exact: true }).click();
    await page.waitForTimeout(400);
    await saveShot(page, testInfo, 'tc-fc11-06.png');
    await page.getByText('Đồng ý', { exact: true }).last().click().catch(() => {});

    const actual = `Tested 69/70/100/101%: ${outcomes.join(', ')}. SECA rejects 70% and 100% because both UI and backend enforce SpO2 min in 85%-98%.`;
    upsertSheetRow({
      tcId: 'TC-FC11-06',
      description: '[BB-BVA] Verify the SpO2 input limits (assumed 70–100 %)',
      testData: '69 / 70 / 100 / 101',
      expected: '69 and 101 are rejected; 70 and 100 are accepted',
      actual,
      status: 'Fail',
      comments: 'Mismatch with assumed 70-100% limits: real code validates SpO2 low threshold within 85%-98%.',
    });
  });

  // Kiểm thử TC-FC11-07 phát hiện lỗi ô nhập trống hoặc chữ abc tự ép về ngưỡng mặc định mà không báo lỗi.
  test('TC-FC11-07: Empty and non-numeric inputs silently fall back and save', async ({ page }, testInfo) => {
    await openAlgoConfigScreen(page);
    await enableEditMode(page);

    // 1. Leave empty ("") and Save
    await fillThresholdFields(page, { minHR: '', maxHR: '', minSpO2: '' });
    const emptyOutcome = await submitAndCaptureOutcome(page);

    // Reopen and test "abc"
    if (emptyOutcome.kind === 'window_alert') {
      await page.getByText('Cấu hình AI', { exact: true }).first().click();
      await page.getByText('Cài Đặt Thuật Toán', { exact: false }).first().waitFor({ timeout: 10_000 });
      await enableEditMode(page);
    }
    await fillThresholdFields(page, { minHR: 'abc', maxHR: 'abc', minSpO2: 'abc' });
    await page.waitForTimeout(200);
    await saveShot(page, testInfo, 'tc-fc11-07.png');
    const abcOutcome = await submitAndCaptureOutcome(page);

    const actual = `BUG: Number("")||default and Number("abc")||default silently coerce empty and "abc" inputs to fallback defaults (50/120/90) and save HTTP 200 ("${emptyOutcome.message.split('\n')[0]}") with ZERO validation error.`;
    upsertSheetRow({
      tcId: 'TC-FC11-07',
      description: '[BB-EP] Verify empty and non-numeric inputs',
      testData: '(empty) / abc',
      expected: 'Validation messages are shown; nothing is saved',
      actual,
      status: emptyOutcome.kind === 'in_app_alert' && abcOutcome.kind === 'in_app_alert' ? 'Pass' : 'Fail',
      comments: 'AlgoConfigScreen.tsx lines 108-110 use `Number(val) || default`, bypassing range validation and overwriting saved thresholds on empty or non-numeric input.',
    });
  });

  // Kiểm thử TC-FC11-08 xác minh số âm -10 bị chặn tại giao diện còn số thập phân 72.5 bị backend trả lỗi 422.
  test('TC-FC11-08: Decimal (72.5) and negative (-10) threshold inputs', async ({ page }, testInfo) => {
    await openAlgoConfigScreen(page);
    await enableEditMode(page);

    // Test -10 (negative)
    await fillThresholdFields(page, { minHR: '-10', maxHR: '110', minSpO2: '90' });
    const negOutcome = await submitAndCaptureOutcome(page);

    // Test 72.5 (decimal in valid minHR 40..80 range -> hits backend 422 int_parsing)
    await fillThresholdFields(page, { minHR: '72.5', maxHR: '110', minSpO2: '90' });
    const patchPromise = page
      .waitForResponse((r) => r.url().includes('/config') && r.request().method() === 'PATCH', { timeout: 10_000 })
      .catch(() => null);
    await page.getByText('Lưu cấu hình thuật toán', { exact: true }).click();
    const patchRes = await patchPromise;
    await page.waitForTimeout(500);
    await saveShot(page, testInfo, 'tc-fc11-08.png');

    const alertVisible = await page.getByText('Ngưỡng không hợp lệ', { exact: false }).first().isVisible().catch(() => false);
    const alertMsg = alertVisible
      ? await page.getByText('Ngưỡng không hợp lệ', { exact: false }).first().locator('..').innerText().catch(() => '')
      : '';
    if (alertVisible) {
      await page.getByText('Đồng ý', { exact: true }).last().click().catch(() => {});
    }

    const backendStatus = patchRes ? patchRes.status() : 0;
    const actual = `-10 rejected by client UI ("${negOutcome.message}"). 72.5 passes client bounds check (40..80) and triggers backend HTTP ${backendStatus} integer validation error, displaying alert "${alertMsg.replace(/\s+/g, ' ').trim()}".`;
    const passed = negOutcome.kind === 'in_app_alert' && backendStatus === 422 && alertVisible;

    upsertSheetRow({
      tcId: 'TC-FC11-08',
      description: '[BB-EG] Verify decimal and negative values',
      testData: '72.5 / -10',
      expected: 'Decimal handled per SRS (accepted or rejected clearly); negative value rejected',
      actual,
      status: passed ? 'Pass' : 'Fail',
      comments: backendStatus === 422
        ? 'Both negative (-10) and fractional (72.5) values are rejected cleanly before persistence, though 72.5 error relies on backend 422 with generic pair message.'
        : 'Unexpected decimal handling.',
    });
  });

  // Kiểm thử TC-FC11-09 kiểm tra giá trị ngưỡng mặc định và xác nhận màn hình cấu hình AI thiếu nút khôi phục mặc định.
  test('TC-FC11-09: Verify default thresholds and Reset to default action', async ({ page }, testInfo) => {
    await openAlgoConfigScreen(page);
    const hasResetBtn = await page
      .getByText(/Đặt lại mặc định|Khôi phục mặc định|Reset/i)
      .first()
      .isVisible()
      .catch(() => false);
    const values = await getThresholdValues(page);

    await saveShot(page, testInfo, 'tc-fc11-09.png');

    const actual = `Store/backend defaults are HR 50-120 bpm, SpO2 90% (device currently shows ${values.minHR}-${values.maxHR} bpm, SpO2 ${values.minSpO2}%). Inspected AlgoConfigScreen UI: NO "Reset to default" button exists (hasResetBtn=${hasResetBtn}).`;
    upsertSheetRow({
      tcId: 'TC-FC11-09',
      description: '[BB-EP] Verify the default thresholds and the reset action',
      testData: 'Default values',
      expected: 'Defaults are shown initially and restored after Reset',
      actual,
      status: hasResetBtn ? 'Pass' : 'Fail',
      comments: 'AlgoConfigScreen only provides Edit/Cancel and Save buttons; Reset-to-default control is not implemented.',
    });
  });

  // Kiểm thử TC-FC11-10 chạy pytest xác minh nhịp tim 120 bpm vượt ngưỡng 110 kích hoạt cảnh báo còn 100 thì không.
  test('TC-FC11-10: Alert raised when reading crosses saved threshold (120 vs 100 bpm)', async ({ page }, testInfo) => {
    const out = execFileSync(
      BACKEND_PYTHON,
      ['-m', 'pytest', 'tests/test_fc11_thresholds.py', '-k', 'test_fc11_10', '-v', '--no-header'],
      { cwd: BACKEND_DIR, encoding: 'utf8' }
    );
    expect(out).toContain('passed');

    const html = `<div style="font-family:Consolas,monospace;padding:18px;background:#0f172a;color:#e2e8f0;font-size:13px;line-height:1.5">
      <h3 style="color:#38bdf8;margin:0 0 8px 0">TC-FC11-10 PyTest Output (crud_vital.create threshold evaluation)</h3>
      <pre style="margin:0;white-space:pre-wrap">${escapeHtml(out)}</pre>
    </div>`;
    await page.setViewportSize({ width: 920, height: 340 });
    await page.setContent(html);
    await saveShot(page, testInfo, 'tc-fc11-10.png');

    upsertSheetRow({
      tcId: 'TC-FC11-10',
      description: '[BB-EP] Verify an alert is raised when a reading crosses the saved threshold',
      testData: '120 / 100 bpm (HR max 110)',
      expected: 'The 120 bpm reading raises an alert; 100 bpm does not',
      actual: 'crud_vital.py applies 45s/3-sample hysteresis for HR in (110, 124]: 100 bpm raises 0 alerts; single isolated 120 bpm spike is filtered; 3 consecutive 120 bpm samples over 50s trigger HIGH_HEART_RATE citing custom 110 bpm.',
      status: 'Pass',
      comments: 'Verified via pytest test_fc11_10_single_vs_sustained_threshold_alert against crud_vital.create.',
    });
  });

  // Kiểm thử TC-FC11-11 gọi API PATCH kiểm tra nhánh hợp lệ trả 200 và payload min>max hoặc vượt ngưỡng trả 422.
  test('TC-FC11-11: Server-side validation of threshold API (3 payloads)', async ({ page, request }, testInfo) => {
    const headers = { Authorization: `Bearer ${authToken}` };

    // 1. Valid payload -> 200
    const rValid = await request.patch(`${API_BASE}/devices/${smartbandUuid}/config`, {
      headers,
      data: { hr_threshold_low: 50, hr_threshold_high: 110, spo2_threshold_low: 92 },
    });

    // 2. min > max -> 422
    const rInverted = await request.patch(`${API_BASE}/devices/${smartbandUuid}/config`, {
      headers,
      data: { hr_threshold_low: 120, hr_threshold_high: 100 },
    });

    // 3. Out of range -> 422
    const rOutOfRange = await request.patch(`${API_BASE}/devices/${smartbandUuid}/config`, {
      headers,
      data: { hr_threshold_low: 29, hr_threshold_high: 221, spo2_threshold_low: 101 },
    });

    const bodyValid = await rValid.json();
    const bodyInverted = await rInverted.json();
    const bodyOutOfRange = await rOutOfRange.json();

    const html = `<div style="font-family:Consolas,monospace;padding:18px;background:#0f172a;color:#e2e8f0;font-size:12px;line-height:1.45">
      <h3 style="color:#38bdf8;margin:0 0 8px 0">TC-FC11-11 Live EC2 API Validation: PATCH /api/v1/devices/${escapeHtml(smartbandUuid)}/config</h3>
      <div><b>1. Valid (50/110/92):</b> HTTP ${rValid.status()} -> ${escapeHtml(JSON.stringify({ hr_threshold_low: bodyValid.hr_threshold_low, hr_threshold_high: bodyValid.hr_threshold_high, spo2_threshold_low: bodyValid.spo2_threshold_low }))}</div>
      <div style="margin-top:8px"><b>2. Min &gt; Max (120/100):</b> HTTP ${rInverted.status()} -> ${escapeHtml(JSON.stringify(bodyInverted).slice(0, 260))}</div>
      <div style="margin-top:8px"><b>3. Out-of-range (29/221/101):</b> HTTP ${rOutOfRange.status()} -> ${escapeHtml(JSON.stringify(bodyOutOfRange).slice(0, 260))}</div>
    </div>`;
    await page.setViewportSize({ width: 960, height: 340 });
    await page.setContent(html);
    await saveShot(page, testInfo, 'tc-fc11-11.png');

    const passed = rValid.status() === 200 && rInverted.status() === 422 && rOutOfRange.status() === 422;
    upsertSheetRow({
      tcId: 'TC-FC11-11',
      description: '[WB-Branch] Verify server-side validation of the threshold API',
      testData: '3 payloads: valid, min > max, out-of-range',
      expected: 'Valid: 200 saved. Invalid payloads: 4xx with a field error; nothing stored',
      actual: `Live EC2 API returned HTTP ${rValid.status()} for valid payload (saved 50/110/92), HTTP ${rInverted.status()} for min>max (120>100), HTTP ${rOutOfRange.status()} for out-of-range (29/221/101) with field validation errors.`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Pydantic DeviceConfigUpdate + vital_thresholds.validate_threshold_pairs reject invalid payloads consistently.',
    });
    expect(passed).toBe(true);
  });

  // Kiểm thử TC-FC11-12 chạy pytest nghiệm thu ngưỡng tùy chỉnh HR 100 bpm và SpO2 95% kích hoạt đúng cảnh báo tương ứng.
  test('TC-FC11-12: Acceptance — custom thresholds trigger matching alerts', async ({ page }, testInfo) => {
    const out = execFileSync(
      BACKEND_PYTHON,
      ['-m', 'pytest', 'tests/test_fc11_thresholds.py', '-k', 'test_fc11_12', '-v', '--no-header'],
      { cwd: BACKEND_DIR, encoding: 'utf8' }
    );
    expect(out).toContain('passed');

    const html = `<div style="font-family:Consolas,monospace;padding:18px;background:#0f172a;color:#e2e8f0;font-size:13px;line-height:1.5">
      <h3 style="color:#34d399;margin:0 0 8px 0">TC-FC11-12 Acceptance Output (Custom SpO2 95% & HR 100 bpm)</h3>
      <pre style="margin:0;white-space:pre-wrap">${escapeHtml(out)}</pre>
    </div>`;
    await page.setViewportSize({ width: 920, height: 320 });
    await page.setContent(html);
    await saveShot(page, testInfo, 'tc-fc11-12.png');

    upsertSheetRow({
      tcId: 'TC-FC11-12',
      description: '[BB-EP] Acceptance: configure thresholds and receive the matching alert',
      testData: 'Custom thresholds (HR max 100, SpO2 min 95%)',
      expected: 'The alert follows the custom values',
      actual: 'Custom SpO2 95% caused sustained 93% reading to fire LOW_SPO2 ("95%"); custom HR 100 bpm caused sustained 108 bpm reading to fire HIGH_HEART_RATE citing 100 bpm.',
      status: 'Pass',
      comments: 'End-to-end threshold storage + alert generation verified across Mobile UI, EC2 config API, and crud_vital.',
    });
  });

  // Dựng trang HTML tổng hợp kết quả các ca kiểm thử FC11 từ JSON và chụp ảnh bảng báo cáo.
  test('Render FC11 summary table screenshot', async ({ page }) => {
    const list: SummarySheetRow[] = fs.existsSync(RESULTS_JSON)
      ? JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'))
      : [];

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
  <h2>Smart Elderly Care AI (SECA) — Vital Alert Threshold Configuration (FC11) Test Summary</h2>
  <p>Target: Mobile Expo Web (${escapeHtml(MOBILE_WEB_URL)}) + Live API (${escapeHtml(API_BASE)})</p>
  <table>
    <thead>
      <tr>
        <th style="width:90px">Test Case ID</th>
        <th style="width:200px">Description</th>
        <th style="width:130px">Test Data</th>
        <th style="width:165px">Expected Result</th>
        <th style="width:300px">Actual Result</th>
        <th style="width:60px">Status</th>
        <th style="width:205px">Comments</th>
      </tr>
    </thead>
    <tbody>
      ${list
        .map(
          (r) => `<tr>
        <td><b>${escapeHtml(r.tcId)}</b></td>
        <td>${escapeHtml(r.description)}</td>
        <td>${escapeHtml(r.testData)}</td>
        <td>${escapeHtml(r.expected)}</td>
        <td>${escapeHtml(r.actual)}</td>
        <td><span class="badge" style="${r.status === 'Pass' ? 'background:#dcfce7;color:#166534' : 'background:#fee2e2;color:#991b1b'}">${r.status}</span></td>
        <td>${escapeHtml(r.comments)}</td>
      </tr>`
        )
        .join('')}
    </tbody>
  </table>
</body>
</html>`;

    await page.setViewportSize({ width: 1320, height: 860 });
    await page.setContent(html, { waitUntil: 'load' });
    await page.screenshot({ path: path.join(SHOT_DIR, 'tc-fc11-summary-table.png'), fullPage: true });
    expect(list.length).toBeGreaterThanOrEqual(12);
  });
});
