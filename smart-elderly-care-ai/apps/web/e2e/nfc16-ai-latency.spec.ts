/**
 * TỔNG QUAN FILE:
 * - Vai trò: Bộ kiểm thử E2E đo độ trễ phản hồi (Latency SLA) của Chatbot AI tư vấn y tế cho module NFC16
 *   (TC-NFC16-01 đến TC-NFC16-06). Mục tiêu là đảm bảo token đầu tiên hoặc câu trả lời hoàn chỉnh luôn về dưới
 *   ngưỡng 3.000 ms (3.0 giây) trên các độ dài câu hỏi, ngữ cảnh sinh hiệu, mạng Wi-Fi/4G và tải đồng thời.
 * - Ai gọi / Nơi sử dụng: Được chạy bằng Playwright Test Runner (npx playwright test nfc16-ai-latency.spec.ts).
 *   Hỗ trợ chạy chế độ đầy đủ (mặc định 10-30 lượt mỗi ca) hoặc chế độ chạy nhanh (NFC16_SMOKE=1 chỉ lặp 2-5 lượt).
 *   Kết quả đo lường (min, avg, p95, max) được lưu vào screenshots/nfc16/ dưới dạng JSON/Markdown và đính kèm vào
 *   báo cáo Playwright.
 * - Luồng kiểm thử / Kịch bản xác minh:
 *   1. TC-NFC16-01: Gửi 30 câu hỏi ngắn y tế thường gặp tới POST /api/v1/chatbot/chat, đo độ trễ max < 3000 ms.
 *   2. TC-NFC16-02: Gửi 20 câu hỏi cần truy vấn ngữ cảnh sinh hiệu (nhịp tim, SpO2, cảnh báo ngã), đo độ trễ < 3000 ms.
 *   3. TC-NFC16-03: Gửi 10 câu hỏi có nội dung dài khoảng 1.000 ký tự, kiểm tra thời gian xử lý < 3000 ms.
 *   4. TC-NFC16-04: Dùng Chrome DevTools Protocol (CDP) giả lập băng thông/độ trễ mạng Wi-Fi (30 Mbps, 5ms RTT) và
 *      4G (4 Mbps, 80ms RTT) ngay trong trình duyệt, gửi 15 câu mỗi mạng và xác nhận mọi lần gọi đều < 3000 ms.
 *   5. TC-NFC16-05: Kiểm thử giá trị biên (BVA) logic đánh giá ngưỡng nghiêm ngặt < 3000 ms với 2.9s (Pass), 3.0s & 3.1s (Fail).
 *   6. TC-NFC16-06: Dùng Promise.all gửi đồng thời 20 request chatbot cùng lúc, kiểm tra 0 lỗi và maxMs < 3000 ms.
 */
  // Bộ kiểm thử E2E đo độ trễ phản hồi chatbot AI y tế NFC16 qua các kịch bản tải, mạng và đồng thời
  import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, APIRequestContext, TestInfo } from '@playwright/test';

/**
 * SECA AI Healthcare Query Latency E2E Suite (Module NFC16: TC-NFC16-01 .. TC-NFC16-06).
 *
 * Defaults follow the specification counts:
 * - TC-NFC16-01: 30 short questions (first token < 3.0s)
 * - TC-NFC16-02: 20 vitals-context questions (first token < 3.0s)
 * - TC-NFC16-03: 10 long ~1,000-char messages (first token < 3.0s)
 * - TC-NFC16-04: 15 Wi-Fi + 15 4G emulated questions (first token < 3.0s)
 * - TC-NFC16-05: Boundary check: 2.9s passes; 3.0s & 3.1s fail (< 3.0s)
 * - TC-NFC16-06: 20 simultaneous users (first token < 3.0s)
 *
 * Env overrides:
 * - SECA_API_BASE=http://127.0.0.1:8000
 * - NFC16_SMOKE=1 (fast smoke mode: 2-3 iterations per case)
 */

// URL gốc của API Backend (mặc định localhost:8000, có thể ghi đè bằng SECA_API_BASE)
const API_BASE = process.env.SECA_API_BASE || 'http://127.0.0.1:8000';
// Số điện thoại và mật khẩu tài khoản chủ hộ dùng để đăng nhập lấy JWT trước khi gọi chatbot
const OWNER_PHONE = process.env.SECA_OWNER_PHONE || '+84905123456';
const OWNER_PASS = process.env.SECA_OWNER_PASS || '12345678';
// Cờ chạy nhanh (smoke test): khi NFC16_SMOKE=1 sẽ giảm số lần lặp xuống 2-5 lần để kiểm tra nhanh
const IS_SMOKE = process.env.NFC16_SMOKE === '1';
// Ngưỡng độ trễ cam kết (SLA) cho phép: phải nhỏ hơn nghiêm ngặt 3.000 ms (3.0 giây)
const SLA_MS = 3000;

// Đường dẫn thư mục lưu ảnh/báo cáo kết quả đo độ trễ NFC16
const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.resolve(E2E_DIR, 'screenshots', 'nfc16');
const RESULTS_JSON = path.join(SHOT_DIR, 'nfc16-results.json');
const RESULTS_MD = path.join(SHOT_DIR, 'nfc16-results-table.md');

// Kiểu dữ liệu thống kê tổng hợp độ trễ từ danh sách các lần đo (tính theo mili-giây)
type LatencySummary = {
  count: number;
  minMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
};

// Kiểu dữ liệu đại diện cho 1 dòng kết quả trong file JSON và bảng Markdown NFC16
type SummarySheetRow = {
  tcId: string;
  description: string;
  testData: string;
  expected: string;
  actual: string;
  status: 'Pass' | 'Fail';
  comments: string;
};

// Lấy số lần lặp kiểm thử từ biến môi trường hoặc chọn mặc định theo chế độ smoke hay chạy đầy đủ
function countFor(envName: string, fullDefault: number, smokeDefault: number): number {
  const raw = process.env[envName];
  if (raw) return Number(raw);
  return IS_SMOKE ? smokeDefault : fullDefault;
}

// Tính toán thống kê độ trễ gồm số mẫu, giá trị nhỏ nhất, trung bình, phân vị p95 và lớn nhất
function summarize(samples: number[]): LatencySummary {
  // Sắp xếp tăng dần mảng thời gian đo được để lấy min, max và phân vị thứ 95 (p95)
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  // Chỉ số p95 là phần tử nằm ở vị trí 95% của dãy đã sắp xếp (95% request đều nhanh hơn hoặc bằng giá trị này)
  const p95Idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return {
    count: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(1)),
    avgMs: Number((sorted.length ? sum / sorted.length : 0).toFixed(1)),
    p95Ms: Number((sorted[p95Idx] ?? 0).toFixed(1)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)),
  };
}

// Kiểm tra thời gian phản hồi có nhỏ hơn nghiêm ngặt ngưỡng SLA mặc định 3000ms hay không
function isWithinLatencyLimit(latencyMs: number, limitMs = SLA_MS): boolean {
  return latencyMs < limitMs;
}

// Thêm mới hoặc cập nhật kết quả kiểm thử độ trễ NFC16 theo mã test case vào tệp JSON và Markdown
function upsertSheetRow(entry: SummarySheetRow) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let list: SummarySheetRow[] = [];
  if (fs.existsSync(RESULTS_JSON)) {
    // Bắt lỗi đọc hoặc parse JSON báo cáo NFC16 bị hỏng để khởi tạo lại mảng rỗng khi ghi kết quả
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
    '# SECA NFC16 Test Results (AI Healthcare Query Latency)',
    '',
    `API Target: \`${API_BASE}\` | SLA: \`< ${SLA_MS} ms\` | Mode: \`${IS_SMOKE ? 'SMOKE' : 'FULL'}\` | Updated: ${new Date().toISOString()}`,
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

// Đăng nhập API bằng tài khoản chủ hộ, kiểm tra HTTP 200 và trả về access_token phục vụ gọi chatbot
async function loginApi(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${API_BASE}/api/v1/auth/login`, {
    form: { username: OWNER_PHONE, password: OWNER_PASS },
  });
  expect(res.status(), 'Owner login must succeed').toBe(200);
  const body = await res.json();
  expect(body?.access_token).toBeTruthy();
  return body.access_token as string;
}

// Gửi câu hỏi tới chatbot SSE, đo độ trễ phản hồi, tên engine và độ dài câu trả lời
async function askChatbot(request: APIRequestContext, token: string, message: string) {
  // Bấm đồng hồ đo thời gian chính xác bằng performance.now() ngay trước khi gửi HTTP POST
  const t0 = performance.now();
  const res = await request.post(`${API_BASE}/api/v1/chatbot/chat`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    },
    data: { message, stream: true },
    timeout: 45_000,
  });
  const ms = performance.now() - t0;
  // Phân biệt xem server trả về luồng Server-Sent Events (SSE) hay một gói JSON thông thường
  const contentType = res.headers()['content-type'] || '';
  const isStream = contentType.includes('text/event-stream') || contentType.includes('stream');
  const rawText = await res.text().catch(() => '');
  let answerLen = 0;
  let engine = '';
  if (isStream) {
    // Duyệt từng dòng "data: {...}" của chuẩn SSE để cộng dồn độ dài từng token và lấy tên engine ở sự kiện done
    for (const line of rawText.split(/\r?\n/)) {
      if (!line.startsWith('data: ')) continue;
      // Bỏ qua các dòng sự kiện SSE không phải JSON hợp lệ để tránh gián đoạn vòng lặp tính độ dài phản hồi
      try {
        const evt = JSON.parse(line.slice(6));
        // Kiểm tra sự kiện SSE kiểu token có nội dung văn bản để cộng dồn độ dài câu trả lời đang stream
        if (evt.type === 'token' && evt.text) answerLen += String(evt.text).length;
        if (evt.type === 'done') {
          answerLen = Math.max(answerLen, String(evt.answer || '').length);
          engine = String(evt.engine || '');
        }
      } catch {}
    }
  } else {
    // Bắt lỗi parse JSON khi phản hồi chatbot không ở dạng stream nhằm tránh sập hàm đo lúc API trả lỗi
    try {
      const body = JSON.parse(rawText);
      engine = String(body?.engine || '');
      answerLen = String(body?.answer || '').length;
    } catch {}
  }
  return {
    status: res.status(),
    ms,
    contentType,
    isStream,
    engine,
    answerLen,
  };
}

// Tạo chuỗi câu hỏi y tế lặp lại đủ độ dài mục tiêu khoảng 1000 ký tự để kiểm thử thông điệp dài
function buildLongMessage(targetLen = 1000): string {
  const base =
    'Người cao tuổi 72 tuổi có tiền sử tăng huyết áp và tiểu đường nhẹ, sáng nay đo nhịp tim 78 bpm, SpO2 97%, hơi mệt và chóng mặt nhẹ khi đứng dậy. Xin tư vấn chế độ ăn uống, theo dõi sinh hiệu và dấu hiệu cần đi khám. ';
  let out = '';
  while (out.length < targetLen) out += base;
  return out.slice(0, targetLen);
}

// Bộ 10 câu hỏi y tế ngắn dùng lặp lại cho bài kiểm thử câu hỏi đơn giản và mạng Wi-Fi/4G/đồng thời
const SHORT_QUESTIONS = [
  'Nên uống bao nhiêu nước mỗi ngày cho người cao tuổi?',
  'Nhịp tim bình thường của người lớn tuổi là bao nhiêu?',
  'Chỉ số SpO2 bao nhiêu là an toàn?',
  'Người cao tuổi nên đi bộ bao nhiêu phút mỗi ngày?',
  'Dấu hiệu nhận biết hạ đường huyết là gì?',
  'Cách phòng ngừa té ngã trong phòng tắm cho người già?',
  'Người già mất ngủ nên làm gì?',
  'Khi nào cần đưa người cao tuổi đi cấp cứu ngay?',
  'Chế độ ăn giảm muối có tác dụng gì?',
  'Dấu hiệu nhận biết đột quỵ theo quy tắc FAST?',
];

// Bộ 4 câu hỏi buộc chatbot phải tra cứu ngữ cảnh sinh hiệu và cảnh báo té ngã từ cơ sở dữ liệu người dùng
const VITALS_QUESTIONS = [
  'Nhịp tim của bố hôm nay thế nào?',
  'Chỉ số SpO2 hiện tại của người thân có bình thường không?',
  'Tình trạng sinh hiệu gần nhất của người cao tuổi ra sao?',
  'Hôm nay có cảnh báo té ngã hay bất thường nào không?',
];

// Nhóm kiểm thử độ trễ chatbot AI NFC16 cấu hình timeout 180 giây cho toàn bộ các ca đo SLA 3 giây
test.describe('SECA NFC16 — AI Healthcare Query Latency', () => {
  test.setTimeout(180_000);

  // Đo độ trễ câu hỏi ngắn tới chatbot đảm bảo không lỗi và tối đa dưới 3 giây
  test('TC-NFC16-01: First streamed token / response arrives within 3.0s for short questions', async ({ request }, testInfo) => {
    // Mặc định chạy 30 lượt (hoặc 3 lượt nếu bật NFC16_SMOKE=1)
    const n = countFor('NFC16_01_COUNT', 30, 3);
    const token = await loginApi(request);
    const times: number[] = [];
    let errors = 0;
    let streamCount = 0;

    // Gửi tuần tự từng câu hỏi ngắn, ghi nhận thời gian phản hồi và đếm số phản hồi dạng SSE
    for (let i = 0; i < n; i++) {
      const r = await askChatbot(request, token, SHORT_QUESTIONS[i % SHORT_QUESTIONS.length]);
      times.push(r.ms);
      // Kiểm tra phản hồi khác HTTP 200 hoặc câu trả lời rỗng ở bài đo câu ngắn để ghi nhận lỗi SLA
      if (r.status !== 200 || r.answerLen === 0) errors++;
      if (r.isStream) streamCount++;
    }

    const s = summarize(times);
    const withinSla = errors === 0 && s.maxMs < SLA_MS;
    const passed = withinSla;
    upsertSheetRow({
      tcId: 'TC-NFC16-01',
      description: '[BB-EP] Verify the first streamed token arrives within 3.0 seconds',
      testData: `${n} short questions`,
      expected: 'Every first token < 3.0 s',
      actual: `count=${s.count}, err=${errors}, stream=${streamCount}/${n}, min=${s.minMs}ms, avg=${s.avgMs}ms, p95=${s.p95Ms}ms, max=${s.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: streamCount === 0 ? 'Endpoint returns single JSON POST (no SSE token streaming); measured full response latency.' : '',
    });
    await testInfo.attach('tc-nfc16-01.json', { body: JSON.stringify(s, null, 2), contentType: 'application/json' });

    // Khẳng định không có request lỗi và độ trễ chậm nhất (maxMs) vẫn < 3000 ms
    expect(errors).toBe(0);
    expect(s.maxMs).toBeLessThan(SLA_MS);
  });

  // Kiểm thử độ trễ truy vấn AI kèm ngữ cảnh sinh hiệu người cao tuổi đảm bảo phản hồi dưới 3 giây
  test('TC-NFC16-02: Latency with vitals context injected < 3.0s', async ({ request }, testInfo) => {
    // Mặc định chạy 20 lượt (hoặc 2 lượt khi smoke) với các câu hỏi cần tra cứu dữ liệu sinh hiệu từ DB
    const n = countFor('NFC16_02_COUNT', 20, 2);
    const token = await loginApi(request);
    const times: number[] = [];
    let errors = 0;

    for (let i = 0; i < n; i++) {
      const r = await askChatbot(request, token, VITALS_QUESTIONS[i % VITALS_QUESTIONS.length]);
      times.push(r.ms);
      // Phát hiện phản hồi khác HTTP 200 hoặc nội dung rỗng khi hỏi kèm ngữ cảnh sinh hiệu để tính số lỗi
      if (r.status !== 200 || r.answerLen === 0) errors++;
    }

    const s = summarize(times);
    const passed = errors === 0 && s.maxMs < SLA_MS;
    upsertSheetRow({
      tcId: 'TC-NFC16-02',
      description: '[BB-EP] Verify the latency with the vitals context injected',
      testData: `${n} vitals-context questions`,
      expected: 'Every first token < 3.0 s',
      actual: `count=${s.count}, err=${errors}, min=${s.minMs}ms, avg=${s.avgMs}ms, p95=${s.p95Ms}ms, max=${s.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Measured POST /api/v1/chatbot/chat with DB vitals context lookup.',
    });
    await testInfo.attach('tc-nfc16-02.json', { body: JSON.stringify(s, null, 2), contentType: 'application/json' });

    // Khẳng định không có lỗi và ngay cả câu hỏi có truy vấn DB vẫn nhanh hơn 3.0 giây
    expect(errors).toBe(0);
    expect(s.maxMs).toBeLessThan(SLA_MS);
  });

  // Kiểm thử độ trễ chatbot khi xử lý thông điệp y tế dài khoảng 1000 ký tự vẫn đạt ngưỡng dưới 3 giây
  test('TC-NFC16-03: Latency with ~1,000-character long messages < 3.0s', async ({ request }, testInfo) => {
    // Mặc định chạy 10 lượt với đoạn mô tả bệnh án ~1.000 ký tự
    const n = countFor('NFC16_03_COUNT', 10, 2);
    const token = await loginApi(request);
    const longMsg = buildLongMessage(1000);
    const times: number[] = [];
    let errors = 0;

    for (let i = 0; i < n; i++) {
      const r = await askChatbot(request, token, longMsg);
      times.push(r.ms);
      // Đếm lỗi khi câu hỏi dài 1000 ký tự trả về mã HTTP khác 200 hoặc câu trả lời rỗng
      if (r.status !== 200 || r.answerLen === 0) errors++;
    }

    const s = summarize(times);
    const passed = errors === 0 && s.maxMs < SLA_MS;
    upsertSheetRow({
      tcId: 'TC-NFC16-03',
      description: '[BB-EP] Verify the latency with a long message',
      testData: `${n} messages (~1,000 chars)`,
      expected: 'Every first token < 3.0 s',
      actual: `count=${s.count}, err=${errors}, min=${s.minMs}ms, avg=${s.avgMs}ms, p95=${s.p95Ms}ms, max=${s.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: '',
    });
    await testInfo.attach('tc-nfc16-03.json', { body: JSON.stringify(s, null, 2), contentType: 'application/json' });

    // Khẳng định thông điệp dài vẫn phản hồi thành công dưới ngưỡng SLA 3000 ms
    expect(errors).toBe(0);
    expect(s.maxMs).toBeLessThan(SLA_MS);
  });

  // Dùng Chrome CDP giả lập mạng Wi-Fi và 4G để kiểm thử độ trễ gọi API chatbot trên trình duyệt
  test('TC-NFC16-04: Latency on Wi-Fi and 4G network emulation < 3.0s', async ({ page, request }, testInfo) => {
    const n = countFor('NFC16_04_COUNT', 15, 2);
    const token = await loginApi(request);

    // Mở trang /docs cùng origin với API để hàm fetch() trong trình duyệt không bị chặn bởi chính sách CORS khi bóp băng thông qua CDP
    await page.goto(`${API_BASE}/docs`, { waitUntil: 'domcontentloaded' });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');

    // Áp dụng cấu hình băng thông và độ trễ CDP rồi gọi lặp chatbot trong trình duyệt để đo hiệu năng mạng
    const measureProfile = async (label: string, downloadBps: number, uploadBps: number, rttMs: number) => {
      // Thiết lập tốc độ tải xuống/tải lên (bytes/giây) và độ trễ mạng RTT (ms) bằng lệnh CDP Network.emulateNetworkConditions
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: rttMs,
        downloadThroughput: downloadBps,
        uploadThroughput: uploadBps,
      });
      // Chạy vòng lặp fetch() ngay trong ngữ cảnh trang trình duyệt để chịu đúng giới hạn tốc độ mạng vừa thiết lập
      const res = await page.evaluate(
        async ({ apiBase, jwt, questions, count }) => {
          const times: number[] = [];
          let errs = 0;
          for (let i = 0; i < count; i++) {
            const t0 = performance.now();
            // Bắt lỗi mạng hoặc gián đoạn fetch trong trình duyệt dưới điều kiện giả lập Wi-Fi/4G để tăng biến đếm lỗi
            try {
              const r = await fetch(`${apiBase}/api/v1/chatbot/chat`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'text/event-stream',
                  Authorization: `Bearer ${jwt}`,
                },
                body: JSON.stringify({ message: questions[i % questions.length], stream: true }),
              });
              await r.text();
              if (!r.ok) errs++;
            } catch {
              errs++;
            }
            times.push(performance.now() - t0);
          }
          return { times, errs };
        },
        { apiBase: API_BASE, jwt: token, questions: SHORT_QUESTIONS, count: n }
      );
      return { label, summary: summarize(res.times), errs: res.errs };
    };

    // Wi-Fi (~30 Mbps, 5ms RTT) vs Regular 4G (~4 Mbps, 80ms RTT)
    // Quy đổi Mbps sang bytes/giây (nhân 1024*1024 rồi chia 8) theo đúng đơn vị đầu vào của Chrome CDP
    const wifi = await measureProfile('Wi-Fi', (30 * 1024 * 1024) / 8, (15 * 1024 * 1024) / 8, 5);
    const lte4g = await measureProfile('4G', (4 * 1024 * 1024) / 8, (1.5 * 1024 * 1024) / 8, 80);

    const passed = wifi.errs === 0 && lte4g.errs === 0 && wifi.summary.maxMs < SLA_MS && lte4g.summary.maxMs < SLA_MS;
    upsertSheetRow({
      tcId: 'TC-NFC16-04',
      description: '[BB-EP] Verify the latency on 4G and on Wi-Fi',
      testData: `${n} Wi-Fi / ${n} 4G (Chrome CDP emulation)`,
      expected: 'Every first token < 3.0 s',
      actual: `Wi-Fi max=${wifi.summary.maxMs}ms (avg=${wifi.summary.avgMs}ms, err=${wifi.errs}); 4G max=${lte4g.summary.maxMs}ms (avg=${lte4g.summary.avgMs}ms, err=${lte4g.errs})`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Emulated via Chrome CDP Network.emulateNetworkConditions.',
    });
    await testInfo.attach('tc-nfc16-04.json', { body: JSON.stringify({ wifi, lte4g }, null, 2), contentType: 'application/json' });

    // Khẳng định cả điều kiện mạng Wi-Fi lẫn 4G đều đạt 0 lỗi và thời gian tối đa dưới 3.0 giây
    expect(wifi.errs + lte4g.errs).toBe(0);
    expect(wifi.summary.maxMs).toBeLessThan(SLA_MS);
    expect(lte4g.summary.maxMs).toBeLessThan(SLA_MS);
  });

  // Kiểm thử biên SLA dưới 3000ms xác nhận mốc 2.9 giây đạt còn 3.0 và 3.1 giây bị đánh trượt
  test('TC-NFC16-05: Boundary evaluation (2.9s passes; 3.0s and 3.1s fail)', async () => {
    // Kiểm thử 3 giá trị xung quanh biên 3.0 giây: 2900ms (dưới ngưỡng), 3000ms (đúng ngưỡng), 3100ms (vượt ngưỡng)
    const r29 = isWithinLatencyLimit(2900);
    const r30 = isWithinLatencyLimit(3000);
    const r31 = isWithinLatencyLimit(3100);
    const passed = r29 === true && r30 === false && r31 === false;

    upsertSheetRow({
      tcId: 'TC-NFC16-05',
      description: '[BB-BVA] Verify the pass criterion at the boundary',
      testData: '2.9 / 3.0 / 3.1 s',
      expected: '2.9 s passes; 3.0 s and 3.1 s fail (criterion: under 3.0 s)',
      actual: `2.9s=${r29}, 3.0s=${r30}, 3.1s=${r31}`,
      status: passed ? 'Pass' : 'Fail',
      comments: 'Strict inequality (< 3000 ms).',
    });

    // Khẳng định bất đẳng thức nghiêm ngặt (< 3000): 2.9s đạt, đúng 3.0s và 3.1s đều trượt
    expect(r29).toBe(true);
    expect(r30).toBe(false);
    expect(r31).toBe(false);
  });

  // Gửi đồng thời nhiều yêu cầu chatbot bằng Promise.all để kiểm tra tất cả người dùng nhận phản hồi dưới 3 giây
  test('TC-NFC16-06: Latency with simultaneous users < 3.0s', async ({ request }, testInfo) => {
    // Mặc định bắn đồng thời 20 request (hoặc 5 request nếu ở chế độ smoke)
    const users = countFor('NFC16_06_USERS', 20, 5);
    const token = await loginApi(request);

    // Dùng Promise.all kích hoạt song song toàn bộ các request chatbot cùng một thời điểm để kiểm tra chịu tải đồng thời
    const results = await Promise.all(
      Array.from({ length: users }, (_, idx) =>
        askChatbot(request, token, SHORT_QUESTIONS[idx % SHORT_QUESTIONS.length])
      )
    );
    const times = results.map((r) => r.ms);
    const errors = results.filter((r) => r.status !== 200 || r.answerLen === 0).length;
    const s = summarize(times);
    const passed = errors === 0 && s.maxMs < SLA_MS;

    upsertSheetRow({
      tcId: 'TC-NFC16-06',
      description: '[BB-EG] Verify the latency with several simultaneous users',
      testData: `${users} concurrent users`,
      expected: 'The first token stays under 3.0 s for all users',
      actual: `users=${users}, err=${errors}, min=${s.minMs}ms, avg=${s.avgMs}ms, p95=${s.p95Ms}ms, max=${s.maxMs}ms`,
      status: passed ? 'Pass' : 'Fail',
      comments: '',
    });
    await testInfo.attach('tc-nfc16-06.json', { body: JSON.stringify(s, null, 2), contentType: 'application/json' });

    // Khẳng định tất cả người dùng đồng thời đều nhận câu trả lời hợp lệ và nhanh hơn 3.0 giây
    expect(errors).toBe(0);
    expect(s.maxMs).toBeLessThan(SLA_MS);
  });
});
