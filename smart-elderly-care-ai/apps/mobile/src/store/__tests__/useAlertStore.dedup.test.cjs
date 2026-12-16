const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const tsSource = readFileSync(join(__dirname, '../useAlertStore.ts'), 'utf8');
const jsSource = ts.transpileModule(tsSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

function createAlertStoreHarness(listImpl) {
  const zustand = require(join(__dirname, '../../../node_modules/zustand'));
  const mockIncidentsApi = {
    list: listImpl,
    acknowledge: async () => ({ data: {} }),
    acknowledgeAll: async () => ({ data: {} }),
  };

  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require: (id) => {
      if (id === 'zustand') return zustand;
      if (id === '../services/api') return { incidentsApi: mockIncidentsApi };
      if (id === '../services/notificationService') {
        return { notificationService: { stopEmergencyAlarm: () => {} } };
      }
      if (id === './useAuthStore') {
        return { useAuthStore: { getState: () => ({ userRole: 'owner', role: 'owner' }) } };
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    console,
    Date,
    Set,
    Map,
    Promise,
  };
  vm.runInNewContext(jsSource, sandbox, { filename: 'useAlertStore.ts' });
  return moduleObj.exports;
}

test('fetchNotifications deduplicates duplicate MEDICATION_REMINDER records for the same slot', async () => {
  const patientId = 'patient-1';
  const duplicateRows = [
    {
      id: 'inc-2',
      device_id: 'dev-1',
      alert_type: 'MEDICATION_REMINDER',
      alert_level: 'LOW',
      message: 'Sắp đến giờ uống thuốc buổi tối (20:00) cho Nguyễn Hữu Nghĩa: thuốc sữa.',
      video_clip_url: null,
      thumbnail_url: null,
      is_acknowledged: false,
      notes: `PATIENT:${patientId}|TIME:20:00|PRE15`,
      created_at: '2026-12-15T12:46:00.000Z',
    },
    {
      id: 'inc-1',
      device_id: 'dev-1',
      alert_type: 'MEDICATION_REMINDER',
      alert_level: 'LOW',
      message: 'Sắp đến giờ uống thuốc buổi tối (20:00) cho Nguyễn Hữu Nghĩa: thuốc sữa.',
      video_clip_url: null,
      thumbnail_url: null,
      is_acknowledged: false,
      notes: `PATIENT:${patientId}|TIME:20:00|PRE15`,
      created_at: '2026-12-15T12:45:00.000Z',
    },
    {
      id: 'inc-3',
      device_id: 'dev-1',
      alert_type: 'MEDICATION_REMINDER',
      alert_level: 'LOW',
      message: 'Đã đến giờ uống thuốc (20:00) cho Nguyễn Hữu Nghĩa: thuốc sữa.',
      video_clip_url: null,
      thumbnail_url: null,
      is_acknowledged: false,
      notes: `PATIENT:${patientId}|TIME:20:00`,
      created_at: '2026-12-15T13:00:00.000Z',
    },
  ];

  const { useAlertStore } = createAlertStoreHarness(async (_dev, _lim, types) => ({
    data: types ? [] : duplicateRows,
  }));

  const items = await useAlertStore.getState().fetchNotifications();
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'inc-3');
  assert.equal(items[1].id, 'inc-2');
});

test('addIncident deduplicates matching reminder slot while keeping different patients on shared device', () => {
  const { useAlertStore } = createAlertStoreHarness(async () => ({ data: [] }));
  const store = useAlertStore.getState();

  store.addIncident({
    id: 'inc-p1-a',
    device_id: 'cam-house-1',
    alert_type: 'MEDICATION_REMINDER',
    alert_level: 'LOW',
    message: 'Sắp đến giờ uống thuốc buổi tối (20:00) cho Cụ A: thuốc sữa.',
    video_clip_url: null,
    thumbnail_url: null,
    is_acknowledged: false,
    notes: 'PATIENT:p1|TIME:20:00|PRE15',
    created_at: '2026-12-15T12:45:00.000Z',
  });

  // Duplicate with different ID and >30s later -> must be ignored
  store.addIncident({
    id: 'inc-p1-b',
    device_id: 'cam-house-1',
    alert_type: 'MEDICATION_REMINDER',
    alert_level: 'LOW',
    message: 'Sắp đến giờ uống thuốc buổi tối (20:00) cho Cụ A: thuốc sữa.',
    video_clip_url: null,
    thumbnail_url: null,
    is_acknowledged: false,
    notes: 'PATIENT:p1|TIME:20:00|PRE15',
    created_at: '2026-12-15T12:46:00.000Z',
  });

  // Different patient sharing same camera within 30s -> must be kept
  store.addIncident({
    id: 'inc-p2-a',
    device_id: 'cam-house-1',
    alert_type: 'MEDICATION_REMINDER',
    alert_level: 'LOW',
    message: 'Sắp đến giờ uống thuốc buổi tối (20:00) cho Cụ B: vitamin.',
    video_clip_url: null,
    thumbnail_url: null,
    is_acknowledged: false,
    notes: 'PATIENT:p2|TIME:20:00|PRE15',
    created_at: '2026-12-15T12:45:05.000Z',
  });

  const incidents = useAlertStore.getState().incidents;
  assert.equal(incidents.length, 2);
  assert.deepEqual(
    Array.from(incidents, (i) => i.id),
    ['inc-p2-a', 'inc-p1-a']
  );
});

test('fetchNotifications and addIncident deduplicate DEVICE_OFFLINE for the same camera within 60 minutes', async () => {
  const duplicateOffline = [
    {
      id: 'off-2',
      device_id: 'cam-uuid-1',
      alert_type: 'DEVICE_OFFLINE',
      alert_level: 'LOW',
      message: 'Camera AI giám sát (hình ảnh và âm thanh) mất kết nối ngoài ý muốn (> 5 phút).',
      video_clip_url: null,
      thumbnail_url: null,
      is_acknowledged: true,
      created_at: '2026-12-15T12:56:10.000Z',
    },
    {
      id: 'off-1',
      device_id: 'cam-uuid-1',
      alert_type: 'DEVICE_OFFLINE',
      alert_level: 'LOW',
      message: 'Camera AI giám sát (hình ảnh và âm thanh) mất kết nối ngoài ý muốn (> 5 phút).',
      video_clip_url: null,
      thumbnail_url: null,
      is_acknowledged: true,
      created_at: '2026-12-15T12:56:00.000Z',
    },
    {
      id: 'off-other-cam',
      device_id: 'cam-uuid-2',
      alert_type: 'DEVICE_OFFLINE',
      alert_level: 'LOW',
      message: 'Camera AI giám sát (hình ảnh và âm thanh) mất kết nối ngoài ý muốn (> 5 phút).',
      video_clip_url: null,
      thumbnail_url: null,
      is_acknowledged: false,
      created_at: '2026-12-15T12:56:05.000Z',
    },
  ];

  const { useAlertStore } = createAlertStoreHarness(async (_dev, _lim, types) => ({
    data: types ? [] : duplicateOffline,
  }));

  const fetched = await useAlertStore.getState().fetchNotifications();
  assert.deepEqual(
    Array.from(fetched, (i) => i.id),
    ['off-2', 'off-other-cam']
  );

  // Incoming WS duplicate for cam-uuid-1 within 60 minutes must be ignored
  useAlertStore.getState().addIncident({
    id: 'off-3',
    device_id: 'cam-uuid-1',
    alert_type: 'DEVICE_OFFLINE',
    alert_level: 'LOW',
    message: 'Camera AI giám sát (hình ảnh và âm thanh) mất kết nối ngoài ý muốn (> 5 phút).',
    video_clip_url: null,
    thumbnail_url: null,
    is_acknowledged: false,
    created_at: '2026-12-15T13:05:00.000Z',
  });
  assert.equal(useAlertStore.getState().incidents.length, 2);
});

test('alertConfig maps DEVICE_OFFLINE to Vietnamese title and badge', () => {
  const cfgSource = readFileSync(join(__dirname, '../../features/alerts/utils/alertConfig.ts'), 'utf8');
  const cfgJs = ts.transpileModule(cfgSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const moduleObj = { exports: {} };
  vm.runInNewContext(
    cfgJs,
    {
      module: moduleObj,
      exports: moduleObj.exports,
      require: (id) => {
        if (id === '@expo/vector-icons') return { Ionicons: {} };
        if (id === '../../../theme/colors') return { Colors: { primary: '#EA580C' } };
        if (id === './vitalAlertTitle') return { getFallLabel: () => 'Phát hiện té ngã' };
        throw new Error(`Unexpected require: ${id}`);
      },
    },
    { filename: 'alertConfig.ts' }
  );

  const cfg = moduleObj.exports.getAlertConfig('DEVICE_OFFLINE');
  assert.equal(cfg.title, 'Camera giám sát mất kết nối');
  assert.equal(cfg.badgeText, 'Mất kết nối');
  assert.equal(cfg.isCritical, false);

  const pre15Item = {
    alert_type: 'MEDICATION_REMINDER',
    notes: 'PATIENT:p1|TIME:20:00|PRE15',
    message: 'Sắp đến giờ uống thuốc buổi tối (20:00) cho Cụ Nghĩa.',
  };
  const onTimeItem = {
    alert_type: 'MEDICATION_REMINDER',
    notes: 'PATIENT:p1|TIME:20:00',
    message: 'Đã đến giờ uống thuốc (20:00) cho Cụ Nghĩa.',
  };
  const repeatItem = {
    alert_type: 'MEDICATION_REMINDER',
    notes: 'PATIENT:p1|TIME:20:00|REPEAT',
    message: 'Nhắc lại: Cụ Nghĩa chưa xác nhận uống thuốc cữ 20:00.',
  };

  assert.equal(moduleObj.exports.getMedicationReminderStage(pre15Item), 'PRE15');
  assert.equal(moduleObj.exports.getMedicationReminderActionLabel(pre15Item), 'Đã rõ');
  assert.equal(moduleObj.exports.getMedicationReminderStage(onTimeItem), 'ON_TIME');
  assert.equal(moduleObj.exports.getMedicationReminderActionLabel(onTimeItem), 'Đã Uống Thuốc');
  assert.equal(moduleObj.exports.getMedicationReminderStage(repeatItem), 'REPEAT');
  assert.equal(moduleObj.exports.getMedicationReminderActionLabel(repeatItem), 'Đã Uống Thuốc');
});
