const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const tsSource = readFileSync(join(__dirname, '../KeyboardSafeView.tsx'), 'utf8');
const jsSource = ts.transpileModule(tsSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
    jsx: ts.JsxEmit.React,
  },
}).outputText;

function loadHelper() {
  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require: (id) => {
      if (id === 'react') return { useEffect: () => {}, useMemo: (fn) => fn(), useRef: (v) => ({ current: v }) };
      if (id === 'react-native') {
        return {
          KeyboardAvoidingView: () => null,
          Platform: { OS: 'android' },
          useWindowDimensions: () => ({ height: 800, width: 360 }),
        };
      }
      if (id === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ bottom: 0 }) };
      if (id === '../hooks/useKeyboardHeight') return { useKeyboardHeight: () => 0 };
      throw new Error(`Unexpected require: ${id}`);
    },
    Math,
  };
  vm.runInNewContext(jsSource, sandbox, { filename: 'KeyboardSafeView.tsx' });
  return moduleObj.exports;
}

test('computeAndroidKeyboardPadding always pads modal mode on Android when keyboard is open', () => {
  const { computeAndroidKeyboardPadding } = loadHelper();

  // Keyboard closed -> 0
  assert.equal(
    computeAndroidKeyboardPadding({
      platformOS: 'android',
      keyboardHeight: 0,
      windowHeight: 800,
      baselineHeight: 800,
      bottomInset: 24,
      mode: 'modal',
    }),
    0
  );

  // Modal mode on Android -> keyboardHeight + max(bottomInset, 12) even if underlying window shrank
  assert.equal(
    computeAndroidKeyboardPadding({
      platformOS: 'android',
      keyboardHeight: 300,
      windowHeight: 500,
      baselineHeight: 800,
      bottomInset: 24,
      mode: 'modal',
    }),
    324
  );

  // iOS -> 0 (handled natively by KeyboardAvoidingView behavior="padding")
  assert.equal(
    computeAndroidKeyboardPadding({
      platformOS: 'ios',
      keyboardHeight: 300,
      windowHeight: 800,
      baselineHeight: 800,
      bottomInset: 34,
      mode: 'modal',
    }),
    0
  );
});

test('computeAndroidKeyboardPadding avoids double-padding in screen mode when adjustResize already shrank window', () => {
  const { computeAndroidKeyboardPadding } = loadHelper();

  // Window did NOT shrink (immersive / edge-to-edge) -> pad by keyboardHeight + inset
  assert.equal(
    computeAndroidKeyboardPadding({
      platformOS: 'android',
      keyboardHeight: 310,
      windowHeight: 800,
      baselineHeight: 800,
      bottomInset: 10,
      mode: 'screen',
    }),
    322
  );

  // Window shrank by ~keyboardHeight -> 0 (no double gap)
  assert.equal(
    computeAndroidKeyboardPadding({
      platformOS: 'android',
      keyboardHeight: 310,
      windowHeight: 490,
      baselineHeight: 800,
      bottomInset: 10,
      mode: 'screen',
    }),
    0
  );
});
