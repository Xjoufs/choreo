import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? '.');
function load(relative, stubs, extra = '') {
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(path.join(root, relative), 'utf8') + extra, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', source)(id => id in stubs ? stubs[id] : require(id), module, module.exports);
  return module.exports;
}
const { editorReducer, initialEditorState } = load('src/state/EditorContext.tsx', {}, '\nexport { editorReducer, initialEditorState };');
function nodes(node) {
  if (!node || typeof node !== 'object') return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
}
function harness(variant, currentTime, isPlaying) {
  let editor = { ...initialEditorState, currentTime, isPlaying };
  let cursor = 0;
  const slots = [];
  const memo = (fn, deps) => {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, j) => !Object.is(dep, slots[i].deps[j]))) slots[i] = { value: fn(), deps };
    return slots[i].value;
  };
  const jsx = (type, props) => ({ type, props });
  const react = { useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps),
    useRef: value => memo(() => ({ current: value }), []), useEffect: () => {},
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = value; }]; } };
  const component = load('src/components/VideoPanel.tsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', StyleSheet: { create: s => s }, useWindowDimensions: () => ({ width: 390, height: 844 }) },
    '@expo/vector-icons': { Feather: 'Feather' },
    '../state/useChoreography': { useChoreography: () => ({ state: { videoStatus: 'loaded', videoInfo: { uri: 'file:///clip.mp4', duration: 10, width: 1920, height: 1080 } }, dispatch() {} }) },
    '../state/useEditor': { useEditor: () => ({ state: editor, dispatch: action => { editor = editorReducer(editor, action); } }) },
    '../i18n/LanguageContext': { useTranslation: () => ({ t: (_, key) => key }) },
    '../types': { MOCK_VIDEO_INFO: { duration: 65 } },
    '../utils/formatTime': load('src/utils/formatTime.ts', {}),
    './video/VideoPlayer': { __esModule: true, default: 'VideoPlayer' },
    './video/PlayerControls': { __esModule: true, default: 'PlayerControls' },
    './video/videoPlaybackState': {},
    './workflow/ReviewPersonOverlay': { __esModule: true, default: 'ReviewPersonOverlay' },
  }).default;
  return { get state() { return editor; }, click() {
    cursor = 0;
    const tree = nodes(component({ variant }));
    if (variant === 'full') tree.find(n => n.type === 'PlayerControls').props.onTogglePlay();
    else tree.find(n => n.props?.accessibilityLabel === (editor.isPlaying ? '暂停视频' : '播放视频')).props.onPress();
  } };
}
for (const variant of ['full', 'compact']) {
  test(`${variant}: pause near the end must pause without rewinding`, () => {
    const h = harness(variant, 9.9, true);
    h.click();
    console.log('PAUSE_NEAR_END', variant, JSON.stringify({ isPlaying: h.state.isPlaying, time: h.state.currentTime }));
    assert.equal(h.state.isPlaying, false);
    assert.equal(h.state.currentTime, 9.9);
  });
  test(`${variant}: replay after the end starts at zero`, () => {
    const h = harness(variant, 10, false);
    h.click();
    assert.equal(h.state.isPlaying, true);
    assert.equal(h.state.currentTime, 0);
  });
  test(`${variant}: pause in the middle preserves position`, () => {
    const h = harness(variant, 4, true);
    h.click();
    assert.equal(h.state.isPlaying, false);
    assert.equal(h.state.currentTime, 4);
  });
}
