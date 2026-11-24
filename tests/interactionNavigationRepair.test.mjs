import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? '.');
const source = readFileSync(path.join(sourceRoot, 'tests/guidedWorkflowInteractions.test.mjs'), 'utf8');
const body = source.slice(source.indexOf('function harness('), source.indexOf('\ntest("effect harness'))
  .replace(/useProjectFileActions: \{ useProjectFileActions: .* \},/, 'useProjectFileActions: { useProjectFileActions: () => ({ confirmProjectChange: async () => true, cancelPendingImport() {}, cancelPendingProjectChange() {}, ...overrides.projectActions }) },');
const harness = new Function('require', 'ts', 'sourceRoot', 'path', 'existsSync', 'readFileSync', 'assert', `${body}\nreturn harness;`)(require, ts, sourceRoot, path, existsSync, readFileSync, assert);
const find = (node, predicate) => !node || typeof node !== 'object' ? null : predicate(node) ? node : [node.props?.children].flat(Infinity).map(child => find(child, predicate)).find(Boolean) ?? null;
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : [node?.props?.children].flat(Infinity).filter(child => child !== undefined).map(text).join(' ');
const tick = () => new Promise(resolve => setImmediate(resolve));

for (const [status, message] of [['permission_denied', '权限'], ['load_failed', '无法读取'], ['unsupported', '不支持']]) {
  test(`video selection ${status} exposes actionable visible feedback`, async () => {
    const h = harness(undefined, { pickVideo: async () => ({ status, videoInfo: null }) });
    const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
    find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
    await tick();
    const alert = find(h.render(screen), node => node.props?.accessibilityRole === 'alert');
    assert.ok(alert, 'Selection failure must be visible even where native Alert is unsupported');
    assert.ok(text(alert).includes(message), text(alert));
    assert.equal(h.state.videoInfo, null);
  });
}

test('canceling video selection is silent and preserves the current project', async () => {
  const h = harness(undefined, { pickVideo: async () => ({ status: 'cancel', videoInfo: null }) });
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  const before = h.state;
  find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
  await tick();
  assert.equal(find(h.render(screen), node => node.props?.accessibilityRole === 'alert'), null);
  assert.equal(h.state, before);
});

test('a late video pick cannot relink a different project', async () => {
  let resolve;
  const h = harness(undefined, { pickVideo: () => new Promise(done => { resolve = done; }) });
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
  h.dispatch({ type: 'RELINK_VIDEO', payload: { uri: 'file:///new.mp4', duration: 10 } });
  h.render(screen);
  resolve({ status: 'success', videoInfo: { uri: 'file:///old.mp4', duration: 5 } });
  await tick();
  assert.equal(h.state.videoInfo.uri, 'file:///new.mp4');
});

test('unmount invalidates an outstanding video picker', async () => {
  let resolve;
  const h = harness(undefined, { pickVideo: () => new Promise(done => { resolve = done; }) });
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
  h.unmount();
  resolve({ status: 'success', videoInfo: { uri: 'file:///late.mp4', duration: 5 } });
  await tick();
  assert.equal(h.state.videoInfo, null);
});

test('leaving a still-mounted screen invalidates an outstanding video picker', async () => {
  let resolve;
  const h = harness(undefined, { pickVideo: () => new Promise(done => { resolve = done; }) });
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
  h.blur();
  resolve({ status: 'success', videoInfo: { uri: 'file:///late.mp4', duration: 5 } });
  await tick();
  assert.equal(h.state.videoInfo, null);
});

for (const allowed of [false, true]) {
  test(`return home honors dirty guard decision ${allowed} before navigation`, async () => {
    const calls = [];
    const h = harness(undefined, { editor: { isPlaying: true }, projectActions: {
      confirmProjectChange: async () => { calls.push('confirm'); return allowed; },
      cancelPendingImport: () => calls.push('invalidate'),
    }});
    const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
    await find(h.render(screen), node => node.props?.accessibilityLabel === '返回首页').props.onPress();
    assert.deepEqual(calls, allowed ? ['confirm','invalidate'] : ['confirm']);
    assert.deepEqual(h.routes, allowed ? ['/'] : []);
    assert.equal(h.editor.isPlaying, !allowed);
  });
}

for (const [name, corners] of [
  ['duplicate', [[500,500],[500,500],[500,500],[500,500]]],
  ['collinear', [[0,0],[100,0],[200,0],[300,0]]],
  ['crossed', [[0,0],[100,100],[100,0],[0,100]]],
]) {
  test(`${name} calibration is rejected without destroying an existing calibration`, () => {
    const h = harness();
    const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
    const original = { calibrated: true, corners: [{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}], sourceSize: {width:100,height:100} };
    h.dispatch({ type: 'SET_CALIBRATION', payload: original });
    h.render(screen);
    for (const [x,y] of corners) find(h.render(screen), node => node.type === 'VideoStep').props.onCalibrationPoint({x,y});
    assert.equal(h.state.calibration, original);
    const alert = find(h.render(screen), node => node.props?.accessibilityRole === 'alert');
    assert.ok(text(alert).includes('校准'), text(alert));
  });
}

test('valid calibration maps the selected corners to the stage', () => {
  const h = harness();
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  h.render(screen);
  for (const [x,y] of [[100,100],[900,100],[900,800],[100,800]]) find(h.render(screen), node => node.type === 'VideoStep').props.onCalibrationPoint({x,y});
  assert.equal(h.state.calibration.calibrated, true);
  const { calibratedVideoToStage } = h.load('src/utils/stageCoords.ts');
  assert.deepEqual(calibratedVideoToStage(500,450,1000,1000,h.state.calibration), {x:50,y:50});
  for (const [x,y,expectedX,expectedY] of [[100,100,0,0],[900,100,100,0],[900,800,100,100],[100,800,0,100]]) {
    const mapped = calibratedVideoToStage(x,y,1000,1000,h.state.calibration);
    assert.ok(Math.abs(mapped.x-expectedX) < 0.01 && Math.abs(mapped.y-expectedY) < 0.01);
  }
});

test('perspective calibration maps non-rectangular corner inputs exactly', () => {
  const h = harness();
  const { calibratedVideoToStage } = h.load('src/utils/stageCoords.ts');
  const corners = [{x:200,y:100},{x:800,y:100},{x:1000,y:900},{x:0,y:900}];
  const target = [{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
  for (let i=0;i<4;i++) {
    const actual = calibratedVideoToStage(corners[i].x,corners[i].y,1000,1000,{calibrated:true,corners});
    assert.ok(Math.abs(actual.x-target[i].x)<0.01 && Math.abs(actual.y-target[i].y)<0.01, JSON.stringify(actual));
  }
});

// VideoPanel 的最小渲染桩（原来借用 targetSelectionPanel.test.mjs 里的，那个文件随首帧选人一起删了）。
function videoPanelHarness(width, height) {
  let cursor = 0;
  const slots = [], effects = [], actions = [], points = [];
  const memo = (fn, deps) => {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, j) => dep !== slots[i].deps[j])) slots[i] = { value: fn(), deps };
    return slots[i].value;
  };
  const react = {
    useRef: (value) => memo(() => ({ current: value }), []), useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useState: (initial) => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], (value) => { slots[i] = value; }];
    },
    useEffect: (fn, deps) => memo(() => { effects.push(fn); }, deps),
  };
  const props = {};
  const jsx = (type, props) => ({ type, props });
  const stubs = {
    "../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "../../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    react, "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { StyleSheet: { create: (s) => s }, View: "View", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ width: 390, height: 844 }) },
    "@expo/vector-icons": { Feather: "Feather" },
    "../state/useChoreography": { useChoreography: () => ({ state: { videoStatus: "loaded", videoInfo: { uri: "file:///sample.mp4", width, height } }, dispatch: (action) => actions.push(action) }) },
    "../state/useEditor": { useEditor: () => ({ state: { isPlaying: true, currentTime: 29, playbackSpeed: 1, seekRequestId: 7 }, dispatch: (action) => actions.push(action) }) },
    "../i18n/LanguageContext": { useTranslation: () => ({ t: (_, key) => key }) },
    "../types": { MOCK_VIDEO_INFO: { duration: 65 } },
    "../utils/formatTime": { formatTime: (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}` },
    "./video/VideoPlayer": { __esModule: true, default: "VideoPlayer" },
    "./video/PlayerControls": { __esModule: true, default: "PlayerControls" },
    "./video/CompactScrubber": { __esModule: true, default: "CompactScrubber" },
    "./video/videoPlaybackState": {},
    // 「对准舞者」只在编辑页给了识别帧时才起作用；这里测的是拖动进度和校准点。
    "./video/videoFocus": { dancerFocusRegion: () => null, focusTransform: () => null },
    "./workflow/ReviewPersonOverlay": { __esModule: true, default: "ReviewPersonOverlay" },
  };
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(path.join(sourceRoot, "src/components/VideoPanel.tsx"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  new Function("require", "module", "exports", source)((id) => {
    assert.ok(id in stubs, id); return stubs[id];
  }, module, module.exports);
  const render = () => {
    cursor = 0;
    const tree = module.exports.default(props);
    effects.splice(0).forEach((effect) => effect());
    return tree;
  };
  return { render, points, actions };
}
function nodes(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
}
function getNode(tree, predicate) { return nodes(tree).find(predicate); }


test('VideoPanel distinguishes explicit seeks from playback feedback', () => {
  const make = videoPanelHarness, get = getNode;
  const h = make(1920,1080);
  const player = get(h.render(), node => node.type === 'VideoPlayer');
  assert.equal(player.props.seekRequestId, 7);
  player.props.onTimeUpdate(10.5);
  assert.equal(h.actions.at(-1).type, 'SET_PLAYBACK_TIME');
  player.props.onSeek(10.6);
  assert.deepEqual(h.actions.at(-1), {type:'SET_CURRENT_TIME',payload:10.6});
});
