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
function harness(variant, currentTime, isPlaying, panelProps = {}) {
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
    'expo-router': { useIsFocused: () => true },
    '../state/useChoreography': { useChoreography: () => ({ state: { videoStatus: 'loaded', videoInfo: { uri: 'file:///clip.mp4', duration: 10, width: 1920, height: 1080 } }, dispatch() {} }) },
    '../state/useEditor': { useEditor: () => ({ state: editor, dispatch: action => { editor = editorReducer(editor, action); } }) },
    '../i18n/LanguageContext': { },
    '../i18n/tx': { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    '../../i18n/tx': { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    '../types': { MOCK_VIDEO_INFO: { duration: 65 } },
    '../utils/formatTime': load('src/utils/formatTime.ts', {}),
    './video/VideoPlayer': { __esModule: true, default: 'VideoPlayer' },
    './video/PlayerControls': { __esModule: true, default: 'PlayerControls' },
    './video/CompactScrubber': { __esModule: true, default: 'CompactScrubber' },
    './video/videoPlaybackState': {},
    './video/videoFocus': load('src/components/video/videoFocus.ts', {}),
    './workflow/ReviewPersonOverlay': { __esModule: true, default: 'ReviewPersonOverlay' },
  }).default;
  return { get state() { return editor; }, set playing(value) { editor = { ...editor, isPlaying: value }; },
    render() { cursor = 0; return nodes(component({ variant, ...panelProps })); },
    click() {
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

// ---- 2026-11-22：编辑页视频参考「对准舞者」 ----
const person = (x1, y1, x2, y2) => ({ trackingState: 'tracked', bbox: { x1, y1, x2, y2 } });
const focusFrames = [{ timestamp: 4, imageSize: { width: 1920, height: 1080 },
  persons: [person(700, 420, 800, 720), person(900, 430, 1000, 730), person(1120, 420, 1220, 730)] }];
function focusHarness(enabled, isPlaying, extra = {}) {
  const toggles = [];
  const h = harness('compact', 4, isPlaying, { fillHeight: 153, dancerFocus: { frames: focusFrames, sampleFps: 10, enabled, onToggle: () => toggles.push('toggle') }, ...extra });
  const area = h.render().find(n => n.props?.nativeID === 'video-container-area');
  area.props.onLayout({ nativeEvent: { layout: { width: 440, height: 153 } } });
  return { h, toggles, zoom: () => h.render().find(n => n.type === 'VideoPlayer').props.zoom,
    chip: () => h.render().find(n => n.props?.accessibilityLabel === '对准舞者') };
}
test('paused in the editor, the video is zoomed onto the recognised dancers; playing or switching it off shows the whole frame', () => {
  const on = focusHarness(true, false);
  const zoom = on.zoom();
  assert.ok(zoom && zoom.scale > 1.5 && zoom.scale <= 3, JSON.stringify(zoom));
  assert.equal(on.chip().props.accessibilityState.checked, true);
  assert.equal(on.h.render().find(n => n.props?.style?.position === 'absolute' && n.props?.pointerEvents === 'none' && n.props?.children?.[0]?.props?.name === 'video'), undefined,
    'the file-name chip would sit on top of the dancers once the picture fills the strip');
  on.chip().props.onPress();
  assert.deepEqual(on.toggles, ['toggle']);
  // 播放中人会走出那一块：回到全景，暂停再对准。
  on.h.playing = true;
  assert.equal(on.zoom(), null);
  on.h.playing = false;
  assert.deepEqual(on.zoom(), zoom);

  const off = focusHarness(false, false);
  assert.equal(off.zoom(), null);
  assert.equal(off.chip().props.accessibilityState.checked, false);
  assert.match(JSON.stringify(off.chip().props.children.map(child => child.props.children ?? child.props.name)), /全景/);
});
test('zoom never applies where things are drawn on top of the picture, and the switch only exists when there is something to aim at', () => {
  assert.equal(focusHarness(true, false, { calibrationMode: true }).zoom(), null, 'calibration points are placed on the unzoomed picture');
  assert.equal(focusHarness(true, false, { reviewLabels: [{ dancerId: 1, x: 0.5, y: 0.5 }] }).zoom(), null);
  const none = harness('compact', 4, false, { fillHeight: 153, dancerFocus: { frames: [], sampleFps: 10, enabled: true, onToggle() {} } });
  assert.equal(none.render().find(n => n.props?.accessibilityLabel === '对准舞者'), undefined);
  const plain = harness('compact', 4, false);
  assert.equal(plain.render().find(n => n.props?.accessibilityLabel === '对准舞者'), undefined);
  assert.equal(plain.render().find(n => n.type === 'VideoPlayer').props.zoom, null);
  const trailing = harness('compact', 4, false, { compactTrailing: { type: 'Trailing', props: {} } });
  assert.ok(trailing.render().some(n => n.type === 'Trailing'), 'the editor can add its own button to the small control row');
});

// 盲审第九轮 3.7：画面翻过来以后，放大的要是翻过来的那一块，不然放大的是没有人的那一边。
test('mirrored, the zoom lands on where the dancers stand in the flipped picture', () => {
  const left = [{ timestamp: 4, imageSize: { width: 1920, height: 1080 }, persons: [person(300, 420, 400, 720), person(480, 430, 580, 730), person(660, 420, 760, 730)] }];
  const opened = (extra) => focusHarness(true, false, { dancerFocus: { frames: left, sampleFps: 10, enabled: true, onToggle() {} }, ...extra }).zoom();
  const plain = opened({});
  const flipped = opened({ mirrored: true });
  assert.ok(plain.translateX > 0, `people on the left: the picture moves right (${JSON.stringify(plain)})`);
  assert.deepEqual(flipped, { ...plain, translateX: -plain.translateX });
});
