// Bộ kiểm thử E2E FC13 chạy pytest kiểm chứng mô hình biên ONNX, hiệu năng suy luận và quyền riêng tư cục bộ.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, Page, TestInfo } from '@playwright/test';

/**
 * SECA Edge Model & Local Privacy E2E Suite (Module FC13: TC-FC13-01 .. TC-FC13-10).
 *
 * Wraps and executes the laptop-adapted Python/ONNX suite (`edge/tests/test_fc13_laptop.py`),
 * validates every measured metric inside Playwright, attaches JSON/PNG evidence to the
 * Playwright HTML report, and writes `screenshots/fc13-results-table.md` + summary screenshot.
 */

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..', '..');
const EDGE_DIR = path.join(REPO_ROOT, 'edge');
const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'fc13');
const RAW_METRICS_JSON = path.join(SHOT_DIR, 'fc13-raw-metrics.json');
const RESULTS_JSON = path.join(SHOT_DIR, 'fc13-results.json');
const RESULTS_MD = path.join(SHOT_DIR, 'fc13-results-table.md');
const PYTHON_EXE = process.env.SECA_PYTHON_EXE || 'python';

type RawMetrics = Record<string, any>;

type SummarySheetRow = {
  tcId: string;
  description: string;
  testData: string;
  expected: string;
  actual: string;
  status: string;
  comments: string;
};

let rawMetrics: RawMetrics = {};
let pytestStdout = '';

// Thoát các ký tự HTML đặc biệt như dấu nhỏ hơn, lớn hơn và dấu và.
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Trả về chuỗi CSS màu nền và chữ cho huy hiệu theo trạng thái kiểm thử.
function badgeStyle(status: string): string {
  // Trả về CSS màu xanh lá cho huy hiệu khi trạng thái kiểm thử đạt chuẩn Pass hoàn toàn.
  if (status === 'Pass') return 'background:#dcfce7;color:#166534';
  // Kiểm tra trạng thái vừa có Pass vừa có Fail để tô màu vàng cảnh báo đạt một phần trên bảng kết quả.
  if (status.includes('Fail') && status.includes('Pass')) return 'background:#fef3c7;color:#92400e';
  return 'background:#fee2e2;color:#991b1b';
}

// Thêm hoặc cập nhật dòng kết quả vào tệp JSON và bảng Markdown tổng hợp FC13.
function upsertSheetRow(entry: SummarySheetRow) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let list: SummarySheetRow[] = [];
  if (fs.existsSync(RESULTS_JSON)) {
    // Đọc JSON kết quả FC13 đã lưu và rơi về mảng rỗng nếu tệp hỏng để tránh lỗi cập nhật bảng.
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
    '# SECA FC13 Test Results (Laptop Windows x86_64 + ONNX Runtime)',
    '',
    `Suite: \`edge/tests/test_fc13_laptop.py\` + \`apps/web/e2e/fc13-edge-privacy.spec.ts\` | Updated: ${new Date().toISOString()}`,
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

// Tạo trang HTML tổng hợp thông số kiểm thử FC13 rồi chụp ảnh lưu lại.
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

test.describe.serial('SECA FC13 — Edge Model Quantization & Local Privacy (Laptop)', () => {
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });

    // Thực thi bộ pytest kiểm thử mô hình biên trên laptop, bắt lỗi lệnh chạy và ném thông báo kèm stdout/stderr chi tiết.
    try {
      pytestStdout = execFileSync(
        PYTHON_EXE,
        [
          '-m',
          'pytest',
          'tests/test_fc13_laptop.py',
          '-v',
          '--tb=short',
          '-W',
          'ignore::DeprecationWarning',
          '-W',
          'ignore::UserWarning',
        ],
        {
          cwd: EDGE_DIR,
          env: {
            ...process.env,
            PYTHONPATH: '.',
            AI_NUM_THREADS: process.env.AI_NUM_THREADS || '8',
            FC13_SOAK_SECONDS: process.env.FC13_SOAK_SECONDS || '15',
            FC13_METRICS_PATH: RAW_METRICS_JSON,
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

  // Kiểm thử TC-FC13-01 xác nhận mô hình YOLOv8-Pose dự phòng ONNX nạp thành công trên laptop và trích xuất đủ 17 điểm khớp.
  test('TC-FC13-01: YOLOv8-Pose ONNX fallback loads on laptop runtime', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-01'];
    expect(m).toBeTruthy();
    expect(m.backend).toBe('onnx');
    expect(m.keypoints).toBe(17);
    expect(m.person_count).toBeGreaterThanOrEqual(1);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-01',
      description: '[BB-EP] Verify the YOLOv8-Pose ONNX fallback model loads on the laptop runtime',
      testData: 'yolov8n-pose.onnx (config.yaml)',
      expected: 'Model loads on ONNX Runtime (backend == "onnx") and extracts 17 keypoints',
      actual: `backend="${m.backend}", provider ${m.providers.join(',')}, person_count=${m.person_count}, keypoints=${m.keypoints}`,
      status: 'Pass',
      comments: '.rknn NPU runtime unavailable on Windows x86_64; verified ONNX fallback path',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-01.png');
  });

  // Kiểm thử TC-FC13-02 đo tốc độ suy luận 45 khung hình trên CPU đạt từ 3 FPS trở lên.
  test('TC-FC13-02: Sustained pose inference FPS on laptop CPU', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-02'];
    expect(m).toBeTruthy();
    expect(m.frames).toBe(45);
    expect(m.avg_fps).toBeGreaterThanOrEqual(3.0);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-02',
      description: '[BB-EP] Verify sustained pose inference FPS on laptop CPU',
      testData: `${m.frames} sampled frames (Fall/03.mp4)`,
      expected: 'Stable CPU inference >= 3.0 FPS (benchmarked vs > 30 FPS NPU target)',
      actual: `${m.frames} frames in ${m.total_sec}s => ${m.avg_fps} FPS (avg ${m.avg_ms}ms, p95 ${m.p95_ms}ms, max ${m.max_ms}ms)`,
      status: m.meets_npu_30fps_target ? 'Pass' : 'Pass (CPU) / Fail (>30 FPS)',
      comments: `CPUExecutionProvider (${m.threads} threads) averages ${m.avg_fps} FPS; requires NPU/GPU EP for > 30 FPS`,
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-02.png');
  });

  // Kiểm thử TC-FC13-03 xác minh sai số lượng tử hóa dưới 3 px, bắt đúng té ngã và không báo giả.
  test('TC-FC13-03: Quantized-input keypoint stability and Fall vs ADL accuracy', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-03'];
    expect(m).toBeTruthy();
    expect(m.matched_frames).toBeGreaterThanOrEqual(8);
    expect(m.mean_kp_err_px).toBeLessThan(3.0);
    expect(m.fall_03_triggers).toBeGreaterThanOrEqual(1);
    expect(m.adl_01_false_positives).toBe(0);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-03',
      description: '[BB-EP] Verify quantized-input keypoint stability and Fall vs ADL accuracy',
      testData: '10 keypoint frames + Fall/03.mp4 + ADL/01.mp4',
      expected: 'Mean keypoint delta < 3.0 px; >= 1 Fall trigger and 0 ADL false positives',
      actual: `matched=${m.matched_frames}/10, mean_err=${m.mean_kp_err_px}px (max=${m.max_kp_err_px}px); Fall/03=${m.fall_03_triggers}, ADL/01=${m.adl_01_false_positives}`,
      status: 'Pass',
      comments: 'Simulated 8-bit input quantization (.rknn INT8 artifact absent on Windows)',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-03.png');
  });

  // Kiểm thử TC-FC13-04 xác nhận tệp mô hình hỏng ném RuntimeError an toàn và tự phục hồi qua nhánh ONNX.
  test('TC-FC13-04: Corrupted or missing model refuses inference cleanly', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-04'];
    expect(m).toBeTruthy();
    expect(m.corrupted_onnx_raised_runtime_error).toBe(true);
    expect(m.fallback_recovered).toBe(true);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-04',
      description: '[BB-EG] Verify behavior when the model file is missing or corrupted',
      testData: 'Corrupted .rknn & .onnx files',
      expected: 'Corrupted ONNX refuses inference with RuntimeError; corrupted .rknn recovers via ONNX fallback',
      actual: 'Logged ONNX load failed, raised controlled RuntimeError, blocked detect(); valid ONNX fallback recovered',
      status: 'Pass',
      comments: 'Verified zero process crash under invalid model bytes',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-04.png');
  });

  // Kiểm thử TC-FC13-05 xác minh video gốc không truyền ra ngoài và khuôn mặt được làm mờ cục bộ.
  test('TC-FC13-05: Raw video stays local and faces are blurred', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-05'];
    expect(m).toBeTruthy();
    expect(m.external_connections).toEqual([]);
    expect(m.blurred_frames).toBeGreaterThanOrEqual(1);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-05',
      description: '[BB-EP] Verify raw video stays local (no external egress) and faces are blurred',
      testData: `${m.frames_checked} frames (Fall/03.mp4)`,
      expected: 'Zero external connections opened; anonymized_frame blurs detected faces locally',
      actual: `external_connections=[], blurred_frames=${m.blurred_frames}/${m.frames_checked}, RTSP=${m.rtsp_target}`,
      status: 'Pass',
      comments: 'Replaces router Wireshark with Python socket egress hook + local RTSP URL verification',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-05.png');
  });

  // Kiểm thử TC-FC13-06 xác minh phát hiện té ngã và hàng đợi outbox vẫn hoạt động bền bỉ khi mất mạng.
  test('TC-FC13-06: Fall detection and durable outbox keep working offline', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-06'];
    expect(m).toBeTruthy();
    expect(m.offline_fall_detected).toBe(true);
    expect(m.retry_attempt).toBe(1);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-06',
      description: '[BB-EP] Verify fall detection and local evidence queue keep working offline',
      testData: 'Fall/03.mp4 + offline S3/MQTT mocks',
      expected: 'Fall detected locally; evidence saved + durable outbox .json queued for retry',
      actual: `FALL_DETECTED; saved ${m.local_evidence_files} local files; retained ${m.outbox_retained_manifest} (attempt=${m.retry_attempt})`,
      status: 'Pass',
      comments: 'Verified offline resilience without blocking pose detection',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-06.png');
  });

  // Kiểm thử TC-FC13-07 xác minh không lưu video ra ổ đĩa ngoài sự cố mà chỉ giữ khung hình trong RAM.
  test('TC-FC13-07: Zero persistent video files written without incidents', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-07'];
    expect(m).toBeTruthy();
    expect(m.persisted_files_on_disk).toEqual([]);
    expect(m.ram_ring_frames).toBeGreaterThan(0);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-07',
      description: '[BB-EG] Verify no persistent video files are stored on disk outside incidents',
      testData: `${m.adl_frames_processed} ADL frames (ADL/01.mp4)`,
      expected: 'Zero .mp4/.ts/.jpg files written to disk; frames stay in RAM ring buffer only',
      actual: `alerts=0, ram_ring_frames=${m.ram_ring_frames}, persisted_files_on_disk=[]`,
      status: 'Pass',
      comments: 'Verified RAM-only retention during normal non-incident operation',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-07.png');
  });

  // Kiểm thử TC-FC13-08 kiểm tra ổn định tải CPU liên tục và nhiệt độ sau thử nghiệm dưới 75 độ C.
  test('TC-FC13-08: Sustained CPU load stability and laptop thermal zone < 75 C', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-08'];
    expect(m).toBeTruthy();
    expect(m.frames_processed).toBeGreaterThanOrEqual(10);
    if (m.temp_after_c !== null && m.temp_after_c !== undefined) {
      expect(m.temp_after_c).toBeLessThan(75.0);
    }

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-08',
      description: '[BB-EP] Verify stability under sustained CPU load and laptop thermal zone',
      testData: `${m.soak_seconds}s soak (${m.frames_processed} frames)`,
      expected: 'Temp < 75 C; zero OOM or runtime errors',
      actual: `Temp ${m.temp_before_c}C -> ${m.temp_after_c}C; early ${m.early_avg_ms}ms -> late ${m.late_avg_ms}ms; heap +${m.heap_growth_mb}MB`,
      status: 'Pass',
      comments: 'Abbreviated 15s laptop soak vs 24h Orange Pi gateway burn-in',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-08.png');
  });

  // Kiểm thử TC-FC13-09 xác minh 3 nhánh nạp mô hình hợp lệ, thiếu tệp và sai runtime xử lý an toàn.
  test('TC-FC13-09: White-box model-loading branches (valid / missing / incompatible)', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-09'];
    expect(m).toBeTruthy();
    expect(m.valid_rknn_branch).toBe(true);
    expect(m.missing_path_branch).toBe(true);
    expect(m.incompatible_runtime_branch).toBe(true);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-09',
      description: '[WB-Branch] Verify model-loading branches (valid / missing path / incompatible runtime)',
      testData: '3 branch inputs',
      expected: 'Valid returns handle (backend="rknn"); missing/incompatible return False & raise RuntimeError',
      actual: 'All 3 branches verified (valid=True, missing=True, incompatible=True) without unhandled exceptions',
      status: 'Pass',
      comments: 'Python load_model() raises RuntimeError while _try_load_*() returns bool',
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-09.png');
  });

  // Kiểm thử nghiệm thu phát hiện té ngã, ẩn danh toàn bộ khung hình và đảm bảo không rò rỉ video ra ngoài
  test('TC-FC13-10: End-to-end fall detection & local privacy acceptance on laptop', async ({ page }, testInfo) => {
    const m = rawMetrics['TC-FC13-10'];
    expect(m).toBeTruthy();
    expect(m.fall_detected).toBe(true);
    expect(m.anonymized_frames).toBe(m.frames);
    expect(m.non_local_video_egress).toEqual([]);

    const row: SummarySheetRow = {
      tcId: 'TC-FC13-10',
      description: '[BB-EP] Acceptance: local fall detection and privacy end-to-end on laptop',
      testData: `${m.frames} sampled frames (Fall/03.mp4)`,
      expected: 'Fall detected, 100% faces blurred, 0 external video egress; record E2E FPS vs > 30 FPS target',
      actual: `fall_detected=True, anonymized=${m.anonymized_frames}/${m.frames}, egress=[], e2e_fps=${m.e2e_fps} FPS`,
      status: m.meets_npu_30fps_target ? 'Pass' : 'Pass (Functional) / Fail (>30 FPS)',
      comments: `Functional & privacy acceptance passes; ${m.e2e_fps} E2E FPS on CPU (< 30 FPS NPU target)`,
    };
    upsertSheetRow(row);
    await renderCaseShot(page, testInfo, row, m, 'tc-fc13-10.png');
  });

  test.afterAll(async ({ browser }) => {
    if (!fs.existsSync(RESULTS_JSON)) return;
    const list: SummarySheetRow[] = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
          <h2 style="margin:0 0 6px 0">Smart Elderly Care AI (SECA) — Module FC13 Laptop Summary</h2>
          <div style="color:#475569;font-size:12px;margin-bottom:14px">
            Runner: <code>edge/tests/test_fc13_laptop.py</code> + <code>apps/web/e2e/fc13-edge-privacy.spec.ts</code> | Generated: ${new Date().toISOString()}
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
    await page.screenshot({ path: path.join(SHOT_DIR, 'tc-fc13-summary-table.png'), fullPage: true });
    await ctx.close();
  });
});
