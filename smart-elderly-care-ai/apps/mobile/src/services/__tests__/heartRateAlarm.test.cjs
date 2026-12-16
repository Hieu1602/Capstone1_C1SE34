const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

const read = (path) => readFileSync(join(__dirname, path), 'utf8');
function load(path, requireFn) {
  const js = ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', js)(requireFn, mod, mod.exports);
  return mod.exports;
}

const titles = load('../../features/alerts/utils/vitalAlertTitle.ts');
const { notificationService } = load('../notificationService.ts', (id) =>
  id.endsWith('vitalAlertTitle') ? titles : { Platform: { OS: 'web' }, NativeModules: {}, isDoctorSession: () => false });

// Ngưỡng 110 + 15: máy chủ xếp 111-125 bpm là HIGH, trên 125 là CRITICAL. Chỉ CRITICAL mới hú còi và hẹn giờ gọi.
test('only critical heart-rate alerts sound the alarm and schedule a call', () => {
  const alarm = (alert_type, alert_level) => notificationService.isCriticalAlert({ title: 'Nhịp tim', body: '', data: { alert_type, alert_level } });
  for (const type of ['HIGH_HEART_RATE', 'LOW_HEART_RATE', 'SUDDEN_HR_SPIKE', 'ARRHYTHMIA_RECURRENT']) {
    assert.equal(alarm(type, 'HIGH'), false, type);
    assert.equal(alarm(type, 'CRITICAL'), true, type);
  }
  assert.equal(alarm('HIGH_HEART_RATE', undefined), true);
  assert.equal(alarm('LOW_SPO2', 'CRITICAL'), true);
});

// Cùng một sự cố đi qua WebSocket, tin đẩy và dịch vụ nền Android: ba nơi phải dùng chung danh sách loại nhịp tim.
test('app, Android service and server share the heart-rate type list', () => {
  const list = (source, pattern) => [...pattern.exec(source)[1].matchAll(/['"]([A-Z_]+)['"]/g)].map((m) => m[1]).sort();
  const app = list(read('../../features/alerts/utils/vitalAlertTitle.ts'), /HEART_RATE_TYPES = \[([^\]]+)\]/);
  const android = list(read('../../../android/app/src/main/java/com/c1se34/smartelderlycare/SmartCareBackgroundService.kt'), /fun isMildHeartRate[\s\S]*?setOf\(([^)]+)\)/);
  const server = list(read('../../../../../backend/app/services/notification/fcm_service.py'), /HEART_RATE_TYPES = frozenset\(\{([^}]+)\}/);
  assert.equal(app.length, 6);
  assert.deepEqual(android, app);
  assert.deepEqual(server, app);
});
