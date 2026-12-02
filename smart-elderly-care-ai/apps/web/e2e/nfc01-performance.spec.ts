import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, Page, TestInfo } from '@playwright/test';

const API_BASE = process.env.SECA_API_BASE || 'http://127.0.0.1:8000';
const WEB_BASE = process.env.SECA_WEB_BASE || 'http://localhost:3000';
const DOCTOR_WEB_BASE = process.env.SECA_DOCTOR_WEB_BASE || '';
const WS_BASE = API_BASE.replace(/^http/, 'ws');
const OWNER_PHONE = process.env.SECA_OWNER_PHONE || '+84905123456';
const OWNER_PASS = process.env.SECA_OWNER_PASS || '12345678';
const ADMIN_PHONE = process.env.SECA_ADMIN_PHONE || '+84900000000';
const ADMIN_PASS = process.env.SECA_ADMIN_PASS || '12345678';
const DOCTOR_PHONE = process.env.SECA_DOCTOR_PHONE || '+84905111222';
const DOCTOR_PASS = process.env.SECA_DOCTOR_PASS || '12345678';
const DEVICE_ID = process.env.SECA_TEST_DEVICE_ID || 'NFC01_PROBE_DEV';
const IS_FULL = process.env.NFC01_FULL === '1';
const SHOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'screenshots');

type LatencySummary = {
  count: number;
  minMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
};

type MetricRow = {
  tcId: string;
  endpoint: string;
  statuses: string;
  slaMs: number;
  summary: LatencySummary;
  note?: string;
};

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

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function renderAndSaveReportShot(
  page: Page,
  testInfo: TestInfo,
  title: string,
  subtitle: string,
  rows: MetricRow[],
  filename: string
) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const trHtml = rows
    .map((r) => {
      const passed = r.summary.maxMs < r.slaMs && !r.statuses.includes('500') && !r.statuses.includes('ERR');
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

  await page.setContent(`
    <html>
      <body style="font-family:Segoe UI,Arial,sans-serif;background:#f8fafc;color:#0f172a;padding:24px">
        <div style="background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:20px;max-width:1100px;margin:0 auto">
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #e2e8f0;padding-bottom:12px;margin-bottom:16px">
            <div>
              <h2 style="margin:0;color:#0f172a">${escapeHtml(title)}</h2>
              <div style="color:#475569;font-size:13px;margin-top:4px">${escapeHtml(subtitle)}</div>
            </div>
            <div style="font-size:12px;color:#64748b;text-align:right">
              Target: <code>${escapeHtml(API_BASE)}</code><br/>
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

  const outPath = path.join(SHOT_DIR, filename);
  const png = await page.screenshot({ path: outPath, fullPage: true });
  await testInfo.attach(filename, { body: png, contentType: 'image/png' });
  await testInfo.attach(`${filename}.json`, {
    body: JSON.stringify(rows, null, 2),
    contentType: 'application/json',
  });
}

async function loginApi(request: { post: Function }, username = OWNER_PHONE, password = OWNER_PASS) {
  const t0 = performance.now();
  const res = await request.post(`${API_BASE}/api/v1/auth/login`, {
    form: { username, password },
  });
  const ms = performance.now() - t0;
  const body = await res.json();
  return { status: res.status(), ms, accessToken: body?.access_token as string, user: body?.user };
}

test.describe('SECA Performance Latency Suite (NFC01)', () => {
  test.setTimeout(IS_FULL ? 1_800_000 : 240_000);

  test('TC-NFC01-01..04: REST API response time vs 1.0s SLA', async ({ page, request }, testInfo) => {
    const loginN = Number(process.env.NFC01_API_N || (IS_FULL ? 100 : 5));
    const crudN = Number(process.env.NFC01_CRUD_N || (IS_FULL ? 50 : 5));

    async function timedCall(times: number[], codes: Set<string>, fn: () => Promise<{ status: () => number; json?: () => Promise<any> }>) {
      const t0 = performance.now();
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

    const loginTimes: number[] = [];
    const loginCodes = new Set<string>();
    let token = '';
    for (let i = 0; i < loginN; i++) {
      const t0 = performance.now();
      try {
        const r = await loginApi(request);
        loginTimes.push(r.ms);
        loginCodes.add(String(r.status));
        if (r.accessToken) token = r.accessToken;
      } catch {
        loginTimes.push(performance.now() - t0);
        loginCodes.add('ERR');
      }
    }
    const headers = { Authorization: `Bearer ${token}`, Connection: 'close' };

    const dashTimes: number[] = [];
    const dashCodes = new Set<string>();
    for (let i = 0; i < loginN; i++) {
      await timedCall(dashTimes, dashCodes, () => request.get(`${API_BASE}/api/v1/vitals/current`, { headers }));
    }

    const createTimes: number[] = [];
    const updateTimes: number[] = [];
    const createCodes = new Set<string>();
    const updateCodes = new Set<string>();
    for (let i = 0; i < crudN; i++) {
      const rC = await timedCall(createTimes, createCodes, () =>
        request.post(`${API_BASE}/api/v1/patients`, {
          headers,
          data: { full_name: `NFC01 Elderly ${i}`, birth_year: 1948, gender: 'Nam' },
        })
      );
      if (rC && rC.json) {
        const created = await rC.json().catch(() => null);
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
    }

    const memberTimes: number[] = [];
    const inviteTimes: number[] = [];
    const memberCodes = new Set<string>();
    const inviteCodes = new Set<string>();
    for (let i = 0; i < crudN; i++) {
      await timedCall(memberTimes, memberCodes, () => request.get(`${API_BASE}/api/v1/houses/current/members`, { headers }));
      await timedCall(inviteTimes, inviteCodes, () => request.get(`${API_BASE}/api/v1/houses/current/invite-code`, { headers }));
    }

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-01', endpoint: 'POST /api/v1/auth/login', statuses: [...loginCodes].join(','), slaMs: 1000, summary: summarize(loginTimes) },
      { tcId: 'TC-NFC01-02', endpoint: 'GET /api/v1/vitals/current', statuses: [...dashCodes].join(','), slaMs: 1000, summary: summarize(dashTimes) },
      { tcId: 'TC-NFC01-03a', endpoint: 'POST /api/v1/patients', statuses: [...createCodes].join(','), slaMs: 1000, summary: summarize(createTimes) },
      { tcId: 'TC-NFC01-03b', endpoint: 'PUT /api/v1/patients/{id}/medical-record', statuses: [...updateCodes].join(','), slaMs: 1000, summary: summarize(updateTimes) },
      { tcId: 'TC-NFC01-04a', endpoint: 'GET /api/v1/houses/current/members', statuses: [...memberCodes].join(','), slaMs: 1000, summary: summarize(memberTimes) },
      { tcId: 'TC-NFC01-04b', endpoint: 'GET /api/v1/houses/current/invite-code', statuses: [...inviteCodes].join(','), slaMs: 1000, summary: summarize(inviteTimes) },
    ];
    console.log('[TC-NFC01-01..04]', JSON.stringify(rows));
    await renderAndSaveReportShot(
      page,
      testInfo,
      'TC-NFC01-01 .. TC-NFC01-04: Backend REST API Latency',
      'Measured sequentially against active SECA backend & database',
      rows,
      'tc-nfc01-01-04-api.png'
    );

    for (const r of rows) {
      expect(r.summary.maxMs, `${r.tcId} max ${r.summary.maxMs}ms exceeded ${r.slaMs}ms`).toBeLessThan(r.slaMs);
    }
  });

  test('TC-NFC01-05: WebSocket telemetry delivery latency < 2.0s', async ({ page, request }, testInfo) => {
    const count = Number(process.env.NFC01_WS_COUNT || (IS_FULL ? 50 : 5));
    const wsUrl = `${WS_BASE}/ws/vitals/${encodeURIComponent(DEVICE_ID)}`;

    await page.goto(`${API_BASE}/docs`);
    await page.setContent(`
      <html><body style="font-family:monospace;padding:16px">
        <h2>TC-NFC01-05 WebSocket Telemetry Latency</h2>
        <div id="status">Connecting...</div>
        <div id="reading">Waiting for telemetry...</div>
      </body></html>
    `);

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
    const codes = new Set<number>();
    for (let i = 1; i <= count; i++) {
      const hr = 70 + (i % 20);
      const startIndex = await page.evaluate(() => (window as any).__wsMsgs.length);
      const sentWall = Date.now();
      const postRes = await request.post(`${API_BASE}/api/v1/vitals`, {
        data: { device_id: DEVICE_ID, heart_rate: hr, spo2: 98, source: 'nfc01_ws_test' },
      });
      const postDoneWall = Date.now();
      codes.add(postRes.status());
      expect(postRes.status(), `POST /vitals #${i}`).toBe(201);

      await page.waitForFunction(
        ({ fromIdx, targetHr }) => {
          const list = (window as any).__wsMsgs || [];
          return list.slice(fromIdx).some((e: any) => e.msg?.type === 'vital_update' && Number(e.msg.heart_rate) === targetHr);
        },
        { fromIdx: startIndex, targetHr: hr },
        { timeout: 20000 }
      );

      const match = await page.evaluate(
        ({ fromIdx, targetHr }) => {
          const list = (window as any).__wsMsgs || [];
          return list.slice(fromIdx).find((e: any) => e.msg?.type === 'vital_update' && Number(e.msg.heart_rate) === targetHr);
        },
        { fromIdx: startIndex, targetHr: hr }
      );
      wsDelivery.push(Number(Math.max(0, match.recvWall - postDoneWall).toFixed(1)));
      postPlusWs.push(Number(Math.max(0, match.recvWall - sentWall).toFixed(1)));
    }

    await page.evaluate(() => (window as any).__ws?.close());

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-05 (WS hop)', endpoint: `ws://.../ws/vitals/${DEVICE_ID}`, statuses: [...codes].join(','), slaMs: 2000, summary: summarize(wsDelivery), note: 'Server broadcast -> Browser WS receipt' },
      { tcId: 'TC-NFC01-05 (POST+DB+WS)', endpoint: `POST /api/v1/vitals -> WS`, statuses: [...codes].join(','), slaMs: 2000, summary: summarize(postPlusWs), note: 'Includes remote DB insert + broadcast' },
    ];
    console.log('[TC-NFC01-05]', JSON.stringify(rows));
    await renderAndSaveReportShot(
      page,
      testInfo,
      'TC-NFC01-05: WebSocket Telemetry Delivery Latency',
      'Live WebSocket frame arrival measured inside Chromium',
      rows,
      'tc-nfc01-05-ws.png'
    );

    expect(rows[0].summary.maxMs, `WS delivery max ${rows[0].summary.maxMs}ms exceeded 2000ms`).toBeLessThan(2000);
  });

  test('TC-NFC01-06: Simulated 4G Login & Dashboard API latency < 1.0s', async ({ context, page }, testInfo) => {
    const count = Number(process.env.NFC01_4G_COUNT || (IS_FULL ? 30 : 5));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: (4 * 1024 * 1024) / 8,
      uploadThroughput: (1.5 * 1024 * 1024) / 8,
      latency: 60,
    });

    await page.goto(`${API_BASE}/docs`);
    const metrics = await page.evaluate(
      async ({ apiBase, username, password, total }) => {
        const loginMs: number[] = [];
        const dashboardMs: number[] = [];
        let errors = 0;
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
          const token = (await r1.json()).access_token;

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
      { tcId: 'TC-NFC01-06 (Login 4G)', endpoint: 'POST /api/v1/auth/login', statuses: `err=${metrics.errors}`, slaMs: 1000, summary: summarize(metrics.loginMs), note: 'Chrome CDP 4G emulation (4Mbps/1.5Mbps/60ms RTT)' },
      { tcId: 'TC-NFC01-06 (Dashboard 4G)', endpoint: 'GET /api/v1/vitals/current', statuses: `err=${metrics.errors}`, slaMs: 1000, summary: summarize(metrics.dashboardMs), note: 'Chrome CDP 4G emulation' },
    ];
    console.log('[TC-NFC01-06]', JSON.stringify(rows));
    await renderAndSaveReportShot(
      page,
      testInfo,
      'TC-NFC01-06: Simulated 4G Network Latency',
      'Chrome CDP 4G network throttling (real carrier 4G test still requires phone SIM)',
      rows,
      'tc-nfc01-06-4g.png'
    );

    expect(metrics.errors).toBe(0);
    expect(rows[0].summary.maxMs).toBeLessThan(1000);
    expect(rows[1].summary.maxMs).toBeLessThan(1000);
  });

  test('TC-NFC01-07: 10 Concurrent Virtual Users Login + Dashboard < 1.0s & 0 errors', async ({ page, request }, testInfo) => {
    const vus = Number(process.env.NFC01_VUS || 10);
    const durationMs = Number(process.env.NFC01_VU_DURATION_MS || (IS_FULL ? 120_000 : 10_000));
    const stopAt = Date.now() + durationMs;

    const allLoginMs: number[] = [];
    const allDashMs: number[] = [];
    let errors = 0;

    await Promise.all(
      Array.from({ length: vus }, async () => {
        do {
          const login = await loginApi(request);
          allLoginMs.push(login.ms);
          if (login.status !== 200 || !login.accessToken) {
            errors++;
            continue;
          }
          const t1 = performance.now();
          const rDash = await request.get(`${API_BASE}/api/v1/vitals/current`, {
            headers: { Authorization: `Bearer ${login.accessToken}` },
          });
          allDashMs.push(performance.now() - t1);
          if (rDash.status() !== 200) errors++;
        } while (Date.now() < stopAt);
      })
    );

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-07 (10 VUs Login)', endpoint: 'POST /api/v1/auth/login', statuses: `err=${errors}`, slaMs: 1000, summary: summarize(allLoginMs), note: `${vus} concurrent users over ${durationMs / 1000}s` },
      { tcId: 'TC-NFC01-07 (10 VUs Dashboard)', endpoint: 'GET /api/v1/vitals/current', statuses: `err=${errors}`, slaMs: 1000, summary: summarize(allDashMs), note: `${vus} concurrent users over ${durationMs / 1000}s` },
    ];
    console.log('[TC-NFC01-07]', JSON.stringify(rows));
    await renderAndSaveReportShot(
      page,
      testInfo,
      'TC-NFC01-07: 10 Concurrent Virtual Users Load Test',
      `Executed ${vus} parallel users for ${durationMs / 1000}s`,
      rows,
      'tc-nfc01-07-10vu.png'
    );

    expect(errors, `Concurrent errors: ${errors}`).toBe(0);
    expect(rows[0].summary.maxMs).toBeLessThan(1000);
    expect(rows[1].summary.maxMs).toBeLessThan(1000);
  });

  test('TC-NFC01-08: Dashboard cold start load x10 (Web Admin)', async ({ browser, page, request }, testInfo) => {
    const coldRuns = Number(process.env.NFC01_COLD_COUNT || 10);
    const { status, accessToken, user } = await loginApi(request, ADMIN_PHONE, ADMIN_PASS);
    expect(status).toBe(200);

    const postApiMs: number[] = [];
    const totalMs: number[] = [];
    fs.mkdirSync(SHOT_DIR, { recursive: true });

    for (let i = 1; i <= coldRuns; i++) {
      const ctx = await browser.newContext();
      await ctx.addInitScript(
        ({ tok, usr }: { tok: string; usr: unknown }) => {
          localStorage.setItem('seca_admin_token', tok);
          localStorage.setItem('seca_admin_user', JSON.stringify(usr));
        },
        { tok: accessToken, usr: user }
      );

      const coldPage = await ctx.newPage();
      let lastApiFinished = performance.now();
      coldPage.on('requestfinished', (req) => {
        if (req.url().includes('/api/v1/')) {
          lastApiFinished = performance.now();
        }
      });

      const navStart = performance.now();
      await coldPage.goto(`${WEB_BASE}/`);
      await expect(coldPage.getByRole('heading', { name: 'Tổng quan hệ thống' })).toBeVisible({ timeout: 20000 });
      await expect(coldPage.locator('text=/\\d+\\s*\\/\\s*\\d+/').first()).toBeVisible({ timeout: 20000 });
      const renderedAt = performance.now();

      totalMs.push(Number((renderedAt - navStart).toFixed(1)));
      postApiMs.push(Number(Math.max(0, renderedAt - lastApiFinished).toFixed(1)));

      if (i === coldRuns) {
        const dashPng = await coldPage.screenshot({ path: path.join(SHOT_DIR, 'tc-nfc01-08-dashboard-live.png'), fullPage: true });
        await testInfo.attach('tc-nfc01-08-dashboard-live.png', { body: dashPng, contentType: 'image/png' });
      }
      await ctx.close();
    }

    const rows: MetricRow[] = [
      { tcId: 'TC-NFC01-08 (Web Admin Post-API)', endpoint: `${WEB_BASE}/ (${coldRuns} cold contexts)`, statuses: '200', slaMs: 1000, summary: summarize(postApiMs), note: 'UI render time after API response finishes' },
      { tcId: 'TC-NFC01-08 (Web Admin Cold Goto)', endpoint: `${WEB_BASE}/ (goto -> KPI visible)`, statuses: '200', slaMs: 1000, summary: summarize(totalMs), note: 'Total cold navigation including API calls' },
    ];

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
        { tcId: 'TC-NFC01-08 (Doctor Web Post-API)', endpoint: `${DOCTOR_WEB_BASE}/ (${coldRuns} cold contexts)`, statuses: '200', slaMs: 1000, summary: summarize(docPostMs), note: 'Doctor portal render time after API finishes' },
        { tcId: 'TC-NFC01-08 (Doctor Web Cold Goto)', endpoint: `${DOCTOR_WEB_BASE}/`, statuses: '200', slaMs: 1000, summary: summarize(docTotalMs), note: 'Total cold navigation for Doctor Web' }
      );
    }
    console.log('[TC-NFC01-08]', JSON.stringify(rows));
    await renderAndSaveReportShot(
      page,
      testInfo,
      'TC-NFC01-08: Dashboard Cold Start x10 (Web Admin)',
      '10 isolated fresh browser contexts (React Native mobile APK cold start still requires Android/adb)',
      rows,
      'tc-nfc01-08-coldstart.png'
    );

    expect(rows[0].summary.maxMs).toBeLessThanOrEqual(1000);
  });
});
