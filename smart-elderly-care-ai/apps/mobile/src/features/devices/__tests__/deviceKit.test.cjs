const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = ts.transpileModule(
  readFileSync(join(__dirname, '../utils/deviceKit.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }
).outputText;

function load(claimKit) {
  const alerts = [];
  const calls = [];
  const modules = {
    LocalizedComponents: { LocalizedAlert: { alert: (title, message) => alerts.push([title, message]) } },
    deviceService: { devicesApi: { claimKit } },
    useAuthStore: { useAuthStore: { getState: () => ({ fetchMyPermissions: async () => calls.push('permissions') }) } },
    useDeviceStore: { useDeviceStore: { getState: () => ({ syncAllWithBackend: async () => calls.push('sync') }) } },
  };
  const exports = {};
  vm.runInNewContext(source, { exports, require: (path) => modules[path.split('/').pop()] });
  return { claim: exports.claimKitByCode, alerts, calls };
}

const fail = (status, detail) => async () => {
  throw { response: { status, data: { detail } } };
};

test('claims the kit, reloads permissions before devices and lists what was added', async () => {
  const app = load(async () => ({ data: { devices: [{ name: 'Camera' }, { name: 'Đồng hồ' }] } }));
  assert.equal(await app.claim('CAM_SN_1'), 'claimed');
  assert.deepEqual(app.calls, ['permissions', 'sync']);
  assert.match(app.alerts[0][1], /Camera\n.*Đồng hồ/);
});

test('shows the server reason when taken, stays silent when the code is not a kit', async () => {
  const taken = load(fail(409, 'Bộ thiết bị đã được kích hoạt.'));
  assert.equal(await taken.claim('CAM_SN_1'), 'refused');
  assert.equal(taken.alerts[0][1], 'Bộ thiết bị đã được kích hoạt.');
  for (const status of [404, 405]) {
    const other = load(fail(status));
    assert.equal(await other.claim('CAM_SN_1'), 'not_kit');
    assert.equal(other.alerts.length, 0);
  }
});
