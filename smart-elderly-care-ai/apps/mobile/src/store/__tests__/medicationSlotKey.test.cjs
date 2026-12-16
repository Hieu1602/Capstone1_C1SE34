const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

const source = readFileSync(join(__dirname, '../../services/notificationService.ts'), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const mod = { exports: {} };
new Function('require', 'module', 'exports', js)(() => ({ Platform: { OS: 'web' }, NativeModules: {} }), mod, mod.exports);
const { medicationSlotKey } = mod.exports;

test('server and in-app reminders of one dose share a key; stages and times differ', () => {
  const key = (title) => medicationSlotKey({ title, body: 'x', data: { alert_type: 'MEDICATION_REMINDER', patient_id: 'p' } });
  assert.equal(key('⏰ Sắp đến giờ uống thuốc buổi sáng (08:00)'), key('⏰ Sắp đến giờ uống thuốc (08:00)'));
  const keys = ['⏰ Sắp đến giờ uống thuốc (08:00)', '💊 Đến giờ uống thuốc (08:00)', '💊 Nhắc lại giờ uống thuốc (08:00)', '💊 Đến giờ uống thuốc (12:00)'].map(key);
  assert.equal(new Set(keys).size, 4);
  assert.equal(medicationSlotKey({ title: 'Té ngã 08:00', body: '', data: { alert_type: 'FALL_DETECTED' } }), '');
});
