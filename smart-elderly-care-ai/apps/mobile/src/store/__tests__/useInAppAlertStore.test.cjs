const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = ts.transpileModule(
  readFileSync(join(__dirname, '../useInAppAlertStore.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }
).outputText;

const mod = { exports: {} };
const fakeRequire = (id) => {
  if (id === 'zustand') {
    return {
      create: (initializer) => {
        let state = {};
        const set = (partial) => {
          const next = typeof partial === 'function' ? partial(state) : partial;
          state = { ...state, ...next };
        };
        const get = () => state;
        state = initializer(set, get);
        return { getState: () => state };
      },
    };
  }
  throw new Error(`Unexpected require: ${id}`);
};

vm.runInNewContext(source, { exports: mod.exports, module: mod, require: fakeRequire });
const { resolveAlertType, useInAppAlertStore } = mod.exports;

test('classifies success titles and avoids false positive on "không thành công"', () => {
  assert.equal(resolveAlertType('Thành công', 'Đã cập nhật họ và tên thành công.'), 'success');
  assert.equal(resolveAlertType('Thông báo', 'Cập nhật không thành công, vui lòng thử lại.'), 'error');
  assert.equal(resolveAlertType('Lỗi kết nối', 'Không thể kết nối máy chủ'), 'error');
});

test('classifies destructive buttons and warning keywords as warning unless error/success matched', () => {
  assert.equal(
    resolveAlertType('Xác nhận', 'Thao tác này sẽ gỡ thiết bị.', [
      { text: 'Hủy', style: 'cancel' },
      { text: 'Xóa', style: 'destructive' },
    ]),
    'warning'
  );
  assert.equal(resolveAlertType('Thiếu thông tin', 'Vui lòng nhập tên.'), 'warning');
  assert.equal(resolveAlertType('Thông báo', 'Vui lòng chọn mục cần xem.'), 'info');
  assert.equal(resolveAlertType('Lỗi', 'Thông điệp', [], 'success'), 'success');
});

test('showAlert populates defaults and respects cancelable option', () => {
  const store = useInAppAlertStore.getState();
  store.showAlert('Thành công', 'Đã cập nhật họ và tên thành công.');
  assert.equal(useInAppAlertStore.getState().visible, true);
  assert.equal(useInAppAlertStore.getState().alertData.type, 'success');
  assert.equal(useInAppAlertStore.getState().alertData.cancelable, true);
  const btns = useInAppAlertStore.getState().alertData.buttons;
  assert.equal(btns.length, 1);
  assert.equal(btns[0].text, 'Đồng ý');

  store.showAlert('Bắt buộc', 'Cần xác nhận', [{ text: 'OK' }], 'warning', { cancelable: false });
  assert.equal(useInAppAlertStore.getState().alertData.cancelable, false);
  assert.equal(useInAppAlertStore.getState().alertData.type, 'warning');
});
