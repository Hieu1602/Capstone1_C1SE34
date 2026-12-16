const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(path) {
  const code = ts.transpileModule(readFileSync(join(__dirname, path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: (id) => (id === './vitalAlertTitle' ? load('../utils/vitalAlertTitle.ts') : { Ionicons: {}, Colors: {} }) });
  return exports;
}

const { analyzeAlertDetails, getAlertConfig } = load('../utils/alertConfig.ts');
const { getVitalAlertTitle, getFallCallDelay, VITAL_ALERT_LABELS } = load('../utils/vitalAlertTitle.ts');
const { translateVitalAlert } = load('../../../i18n/vitalAlerts.ts');

// Té ngã đã xử lý: backend nối ghi chú sau JSON; tên, chỉ số lúc ngã vẫn phải hiện và không lấy số đang đo hiện tại.
test('cảnh báo té ngã hiện chỉ số đồng hồ lúc ngã', () => {
  const notes = (role) => `{"person_role": "${role}", "audio": {"vi_label": "Tiếng va đập"}}\nTôi đã hỗ trợ`;
  const fall = { alert_type: 'FALL_DETECTED', alert_level: 'CRITICAL', message: 'Phát hiện té ngã.', created_at: '2026-12-16T01:27:20Z' };
  const live = { heart_rate: 120, spo2: 91, timestamp: Date.parse('2026-12-16T05:00:00Z') };
  const values = (item, vitals = live) => Array.from(analyzeAlertDetails(item, vitals).metrics, (m) => m.value);

  const stored = values({ ...fall, notes: notes('elderly'), heart_rate: 89, spo2: 99 });
  assert.deepEqual(stored.slice(0, 3), ['89 bpm', '99%', 'Người cao tuổi té ngã']);
  assert.ok(stored.includes('Tiếng va đập'));
  assert.equal(values({ ...fall, notes: notes('elderly') })[0], 'Không có số đo');
  assert.equal(values({ ...fall, notes: notes('elderly') }, { ...live, timestamp: Date.parse(fall.created_at) })[0], '120 bpm');
  assert.equal(values({ ...fall, notes: notes('guest') }, { ...live, timestamp: Date.parse(fall.created_at) })[0], 'Khách té ngã');
});

// Câu thật do backend sinh ra (alert_texts.py, ingestion.py)
const CASES = [
  ['HIGH_HEART_RATE', 'CRITICAL', 'Cụ Lan: nhịp tim 112 bpm, đã tới mức khẩn cấp (ngưỡng 110 bpm). Hãy đến kiểm tra ngay; gọi 115 nếu cụ đau ngực, khó thở hoặc lơ mơ.', ['112 bpm']],
  ['HIGH_HEART_RATE', 'HIGH', 'Người đeo Xiaomi Smart Band 10: nhịp tim 95 bpm, vượt ngưỡng 90 bpm. Hãy cho cụ ngồi nghỉ và đo lại sau vài phút.', ['95 bpm']],
  ['LOW_HEART_RATE', 'HIGH', 'Cụ Lan: nhịp tim giảm nhanh (88 ➔ 47 bpm) trong 25 giây, dưới ngưỡng 50 bpm. Hãy hỏi xem cụ có chóng mặt, mệt không và đo lại.', ['47 bpm']],
  ['LOW_SPO2', 'CRITICAL', 'Cụ Lan: oxy máu SpO2 84%, dưới ngưỡng 90%. Hãy đến kiểm tra ngay, chỉnh lại vòng đeo và đo lại; gọi 115 nếu cụ khó thở hoặc tím môi.', ['84%']],
  ['CRITICAL_TRIAD', 'CRITICAL', 'Cụ Lan: thân nhiệt 38.5°C, nhịp tim 120 bpm và oxy máu SpO2 86%, cả ba đều bất thường. Hãy đến bên cụ ngay; gọi 115 nếu cụ khó thở hoặc lơ mơ.', ['120 bpm', '86%', '38.5°C']],
  ['EXERTION_HYPOXIA', 'CRITICAL', 'Cụ Lan: oxy máu SpO2 88% trong khi nhịp tim 110 bpm. Hãy cho cụ ngồi nghỉ và kiểm tra ngay; gọi 115 nếu cụ khó thở.', ['110 bpm', '88%']],
  ['HIGH_FEVER', 'HIGH', 'Cụ Lan: thân nhiệt đo ở cổ tay 38.6°C. Hãy đo lại bằng nhiệt kế; nếu đúng là sốt, hãy liên hệ bác sĩ.', ['38.6°C']],
];

test('reads measured values from backend sentences and translates them fully', () => {
  for (const [alert_type, alert_level, message, values] of CASES) {
    const details = analyzeAlertDetails({ alert_type, alert_level, message });
    assert.deepEqual(Array.from(details.metrics, (m) => m.value), values, message);
    assert.ok(translateVitalAlert(message), message);
  }
  assert.match(analyzeAlertDetails({ alert_type: 'HIGH_HEART_RATE', alert_level: 'CRITICAL', message: CASES[0][2] }).rootCause, /vượt ngưỡng 110 bpm/);
  assert.equal(translateVitalAlert(CASES[1][2]), 'Wearer of Xiaomi Smart Band 10: heart rate 95 bpm, above the 90 bpm limit. Have them sit and rest, then measure again in a few minutes.');
  assert.equal(translateVitalAlert('Cụ Lan: uống thuốc lúc 8 giờ'), null);
});

test('titles separate emergencies from warnings and match the alert list', () => {
  for (const [type, label] of Object.entries(VITAL_ALERT_LABELS)) assert.equal(getAlertConfig(type, '', '', 'CRITICAL').title, label);
  assert.equal(getVitalAlertTitle('FALL_DETECTED', 'HIGH'), '⚠️ Phát hiện té ngã');
  for (const [role, label] of [['elderly', 'Người cao tuổi té ngã'], ['relative', 'Người thân té ngã'], ['guest', 'Khách té ngã']]) {
    const notes = `{"person_role": "${role}"}`;
    assert.equal(getVitalAlertTitle('FALL_DETECTED', 'HIGH', notes), `⚠️ ${label}`);
    assert.equal(getVitalAlertTitle('FALL_DETECTED', 'CRITICAL', notes), `🚨 Khẩn cấp: ${label}`);
    assert.equal(getAlertConfig('FALL_DETECTED', notes, '', 'HIGH').title, label);
  }
  assert.deepEqual(['{}', '{"sources_agreed": 2}', '{"sources_agreed": 3}'].map(getFallCallDelay), [15, 10, 5]);
  assert.equal(getVitalAlertTitle('FALL_DETECTED', 'CRITICAL'), '🚨 Khẩn cấp: Phát hiện té ngã');
  assert.equal(getVitalAlertTitle('HIGH_HEART_RATE', 'HIGH'), '⚠️ Nhịp tim cao');
  assert.equal(getVitalAlertTitle('HIGH_HEART_RATE', 'CRITICAL'), '🚨 Khẩn cấp: Nhịp tim rất cao');
  assert.equal(getVitalAlertTitle('LOW_SPO2', 'CRITICAL'), '🚨 Khẩn cấp: Oxy máu thấp');
});
