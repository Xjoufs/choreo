import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { harness } from "./support/guidedWorkflowHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require('typescript');
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? '.');
const find = (node, predicate) => !node || typeof node !== 'object' ? null : predicate(node) ? node : [node.props?.children].flat(Infinity).map(child => find(child, predicate)).find(Boolean) ?? null;
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : [node?.props?.children].flat(Infinity).filter(child => child !== undefined).map(text).join(' ');
const tick = () => new Promise(resolve => setImmediate(resolve));

// 2026-11-28（设计稿 P-M7 / R-14 / R-20）：没选成时统一弹框（网页上由 WebAlertHost 画出来）；权限被拒时右边是"去设置"。
for (const [status, title, message, buttons] of [
  ['permission_denied', '需要相册权限', '照片', ['取消', '去设置']],
  ['load_failed', '视频没能导入', 'iCloud', ['好']],
  ['unsupported', '这里不能导入视频', 'iPad', ['好']],
]) {
  test(`video selection ${status} exposes actionable visible feedback`, async () => {
    const h = harness(undefined, { pickVideo: async () => ({ status, videoInfo: null }) });
    const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
    find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
    await tick();
    const [shownTitle, shownMessage, shownButtons] = h.alerts.at(-1) ?? [];
    assert.equal(shownTitle, title);
    assert.ok(String(shownMessage).includes(message), shownMessage);
    assert.deepEqual(shownButtons.map((button) => button.text), buttons);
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

function durationChoice(original, selected) {
  let canceled = 0;
  const videoInfo = { uri: 'file:///private-name.mp4', mediaPath: 'project-media/private-name.mp4', duration: selected, format: 'mp4' };
  const h = harness(undefined, {
    pickVideo: async () => ({ status: 'success', videoInfo }),
    editor: { currentTime: 7, isPlaying: true }, analysis: { cancel: () => { canceled++; } },
    projectActions: { cancelPendingProjectChange() {} },
  });
  if (original != null) h.state.videoMetadata = { duration: original, requiresRelink: true, format: 'mp4' };
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  const render = () => h.render(screen);
  const pick = async () => {
    find(render(), node => node.type === 'VideoStep').props.onRelinkVideo();
    await tick();
  };
  return { h, videoInfo, render, pick, canceled: () => canceled };
}

test('relink duration warning waits for a choice without changing the draft or losing the pending media', async () => {
  const { h, videoInfo, render, pick, canceled } = durationChoice(65.8, 30);
  const { getActiveDraftMediaPaths } = h.load('src/services/activeDraftMedia.ts');
  const before = h.state;
  await pick();
  assert.equal(h.alerts.length, 1);
  const [title, message, buttons] = h.alerts[0];
  assert.equal(title, '视频时长不一致');
  assert.match(message, /1:06.*0:30/);
  assert.doesNotMatch(message, /private-name|file:|\.mp4/);
  assert.deepEqual(buttons.map(b => b.text), ['取消', '继续关联']);
  assert.ok(getActiveDraftMediaPaths().has(videoInfo.mediaPath));
  assert.equal(h.state, before);
  buttons[0].onPress();
  await new Promise(resolve => setTimeout(resolve, 5));
  render();
  assert.equal(h.state, before);
  assert.deepEqual([h.editor.currentTime, h.editor.isPlaying, canceled()], [7, true, 0]);
  assert.equal(getActiveDraftMediaPaths().has(videoInfo.mediaPath), false);
  await pick();
  h.alerts[1][2][1].onPress();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(getActiveDraftMediaPaths().has(videoInfo.mediaPath), false);
  assert.equal(h.state.videoInfo, videoInfo);
  assert.deepEqual(h.actions.map(a => a.type), ['RELINK_VIDEO']);
  assert.equal(canceled(), 0, 'the reducer must accept the change first');
  render();
  assert.deepEqual([h.editor.currentTime, h.editor.isPlaying, canceled()], [0, false, 1]);
});

test('relink duration comparison respects picker rounding, unknown lengths, and first selection', async () => {
  for (const [original, selected] of [[47.84, 48], [48.49, 48], [48, 48], [0, 48], [45, 0], [null, 48]]) {
    const { h, videoInfo, pick } = durationChoice(original, selected);
    await pick();
    assert.deepEqual(h.alerts, [], String(original));
    assert.equal(h.state.videoInfo, videoInfo);
  }
});

test('relink duration confirmation cannot outlive a change of page or source', async () => {
  for (const leave of ['blur', 'replace']) {
    const { h, pick, render, canceled } = durationChoice(30, 31);
    await pick();
    assert.equal(h.alerts.length, 1);
    if (leave === 'blur') { h.blur(); h.focus(); }
    else { h.dispatch({ type: 'REPLACE_VIDEO', payload: { uri: 'file:///new.mp4', duration: 20 } }); render(); }
    const current = h.state;
    h.alerts[0][2][1].onPress();
    await new Promise(resolve => setTimeout(resolve, 5));
    render();
    assert.equal(h.state, current);
    assert.equal(h.actions.some(a => a.type === 'RELINK_VIDEO'), false);
    assert.equal(canceled(), 0);
  }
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

// 新作品已经排进 reducer，但页面还没重渲染，旧回调仍读到发起选片时的那一份。
for (const change of ['open another project', 'replace the video']) {
  test(`relink cannot overwrite a queued change before the next render: ${change}`, async () => {
    let finish;
    let canceled = 0;
    const h = harness(undefined, {
      pickVideo: () => new Promise(resolve => { finish = resolve; }),
      analysis: { cancel: () => { canceled++; } },
      projectActions: { cancelPendingProjectChange() {} },
    });
    const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
    find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
    const videoInfo = { uri: 'file:///new.mp4', duration: 10 };
    if (change === 'open another project') {
      const { createEditableProject } = h.load('src/services/projectRestore.ts');
      h.dispatch({ type: 'RESTORE_PROJECT_DATA', payload: {
        ...createEditableProject('manual').choreography, videoInfo, videoStatus: 'loaded',
      } });
    } else {
      h.dispatch({ type: 'REPLACE_VIDEO', payload: videoInfo });
    }
    h.dispatch({ type: 'BEGIN_AUTO_FORMATION_ANALYSIS', payload: { requestId: 'new', sourceRevision: h.state.sourceRevision } });
    Object.assign(h.editor, { currentTime: 7, isPlaying: change === 'replace the video' });
    const playback = { ...h.editor };
    const current = h.state;
    finish({ status: 'success', videoInfo: { uri: 'file:///old.mp4', duration: 5 } });
    await tick();
    assert.equal(h.state.videoInfo.uri, videoInfo.uri);
    assert.equal(h.state.activeAnalysisRequestId, 'new');
    assert.equal(h.state, current, 'no change for autosave');
    h.render(screen);
    assert.deepEqual({ editor: h.editor, canceled }, { editor: playback, canceled: 0 });
  });
}

test('relink returning just before blur cannot reset the playback and analysis of the next screen', async () => {
  let canceled = 0;
  const h = harness(undefined, {
    pickVideo: async () => ({ status: 'success', videoInfo: { uri: 'file:///picked.mp4', duration: 10 } }),
    editor: { currentTime: 6, isPlaying: true }, analysis: { cancel: () => { canceled++; } },
    projectActions: { cancelPendingProjectChange() {} },
  });
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  find(h.render(screen), node => node.type === 'VideoStep').props.onRelinkVideo();
  await tick();
  assert.equal(h.state.videoInfo.uri, 'file:///picked.mp4');
  h.blur();
  h.render(screen);
  h.focus();
  h.render(screen);
  assert.deepEqual([h.editor.currentTime, h.editor.isPlaying, canceled], [6, true, 0]);
});

test('relink checks the project even at the same source revision and accepts a fresh pick after ordinary edits', () => {
  const h = harness();
  const { projectId, sourceRevision } = h.state;
  const payload = { uri: 'file:///original.mp4', duration: 35 };
  const before = h.state;
  h.dispatch({ type: 'RELINK_VIDEO', payload, origin: { projectId: 'other', sourceRevision } });
  assert.equal(h.state, before);
  h.dispatch({ type: 'RENAME_PROJECT', payload: '排练' });
  h.dispatch({ type: 'RELINK_VIDEO', payload, origin: { projectId, sourceRevision } });
  assert.equal(h.state.videoInfo.uri, payload.uri);
  assert.equal(h.state.sourceRevision, sourceRevision + 1);
  assert.equal(h.state.choreography.title, '排练');
  h.dispatch({ type: 'RELINK_VIDEO', payload: { uri: 'file:///legacy.mp4', duration: 8 } });
  assert.equal(h.state.videoInfo.uri, 'file:///legacy.mp4', 'a direct relink without an origin remains compatible');
});

// 走查 H-4：编排谱一打开白线就在第一个待确认的队形上（0:08），「一起播放」不从头放。
// 原因是垫在下面的检查页一挂上就拨时间；现在盖着的时候它不动时间，刚识别完的编排谱从头看起。
test('the review page under an automatically opened score stays quiet, and a freshly recognised score starts at 0:00', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = { formationId: 'f1', name: 'One', videoTime: 8, needsReview: true, dancers: [{ id: 1, name: '1', x: 50, y: 50 }], isAIGenerated: true, isManuallyEdited: false };
  const score = { pathname: '/formation-sync', params: { tab: 'overview', entry: 'auto' } };

  const opened = harness(undefined, { editor: { currentTime: 30 } });
  opened.dispatch({ type: 'ADD_FORMATION', payload: waiting });
  opened.load('src/state/pendingFormationOpen.ts').setPendingWizardAction('open-score');
  const screen = opened.load('src/screens/GuidedProjectEditor.tsx').default;
  opened.render(screen);
  assert.deepEqual(opened.routes.at(-1), score);
  t.mock.timers.tick(500);
  // 测试里的「回到这一页」每次渲染后都会再触发一次（真机上只在真的回来时触发），所以只看盖上之后的第一次渲染。
  assert.equal(find(opened.render(screen), node => node.type === 'ReviewStep').props.inBackground, true, 'drawn under the score, told it is covered');
  assert.equal(opened.editor.currentTime, 30, 'the time the work was saved at is kept');

  const fresh = harness(undefined, { editor: { currentTime: 21 } });
  fresh.dispatch({ type: 'ADD_FORMATION', payload: waiting });
  Object.assign(fresh.controllers, { completion: { applied: true, formations: 1, processedAt: 'p1' } });
  const freshScreen = fresh.load('src/screens/GuidedProjectEditor.tsx').default;
  const first = fresh.render(freshScreen);
  assert.equal(find(first, node => node.type === 'ReviewStep').props.inBackground, true, 'covered from the very render that opens the score');
  assert.deepEqual(fresh.routes.at(-1), { ...score, params: { ...score.params, done: '1' } }, 'the same score, told that recognition has only just finished (盲审第十轮 1.18)');
  assert.equal(fresh.editor.currentTime, 0, 'the first look at a new score starts at the beginning, not at the last naming moment');
});

// 2026-12-04：首页 / 编排谱交代给向导页的事，回到这一页时取走做掉（src/state/pendingFormationOpen.ts）。
test('a project opened from the library with formations goes straight to the score; without formations it stays', async () => {
  const withFormations = harness();
  withFormations.dispatch({ type: 'ADD_FORMATION', payload: { formationId: 'f1', name: 'One', videoTime: 0, dancers: [{ id: 1, name: '1', x: 50, y: 50 }], isAIGenerated: false, isManuallyEdited: true } });
  withFormations.load('src/state/pendingFormationOpen.ts').setPendingWizardAction('open-score');
  const screen = withFormations.load('src/screens/GuidedProjectEditor.tsx').default;
  withFormations.render(screen); withFormations.focus?.(); await tick();
  assert.deepEqual(withFormations.routes.at(-1), { pathname: '/formation-sync', params: { tab: 'overview', entry: 'auto' } });
  // 主人 2026-12-05 定：自动打开的编排谱按返回直接回作品库，走的是这一页登记的「返回作品库」。
  assert.equal(withFormations.load('src/state/pendingFormationOpen.ts').leaveWizardToLibrary(), true);
  await tick(); await tick();
  assert.equal(withFormations.routes.at(-1), '/', 'the wizard leaves for the library');
  const pushed = withFormations.routes.length;
  withFormations.render(screen); await tick();
  assert.equal(withFormations.routes.length, pushed, 'taken once, not on every render');

  // 审查 41-1a 建议 1：有还没换上的新识别结果时停在检查页（那里分得清「现在的 / 新识别的」），不直接进编排谱。
  const pending = harness();
  const one = { formationId: 'f1', name: 'One', videoTime: 0, dancers: [{ id: 1, name: '1', x: 50, y: 50 }], isAIGenerated: false, isManuallyEdited: true };
  pending.dispatch({ type: 'ADD_FORMATION', payload: one });
  pending.dispatch({ type: 'APPLY_AUTO_FORMATION_ANALYSIS', payload: { processedAt: 'p', expectedPeople: 1, formations: [{ ...one, formationId: 'n1' }], formationTransitions: [], frames: [], segments: [] } });
  assert.equal(pending.state.reviewSource, 'preview');
  pending.load('src/state/pendingFormationOpen.ts').setPendingWizardAction('open-score');
  const pendingScreen = pending.load('src/screens/GuidedProjectEditor.tsx').default;
  pending.render(pendingScreen); pending.focus?.(); await tick();
  assert.deepEqual(pending.routes, [], 'a result waiting to be compared keeps you on the checking page');

  const empty = harness();
  empty.load('src/state/pendingFormationOpen.ts').setPendingWizardAction('open-score');
  const emptyScreen = empty.load('src/screens/GuidedProjectEditor.tsx').default;
  empty.render(emptyScreen); empty.focus?.(); await tick();
  assert.deepEqual(empty.routes, [], 'a project with nothing to show stays on the wizard');
  assert.equal(empty.load('src/state/pendingFormationOpen.ts').takePendingWizardAction(), null, 'the request does not linger');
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
    assert.ok(text(alert).includes('地面没标好'), text(alert));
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
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    "react-native": { StyleSheet: { create: (s) => s }, View: "View", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ width: 390, height: 844 }) },
    "@expo/vector-icons": { Feather: "Feather" },
    "expo-router": { useIsFocused: () => true },
    "../state/useChoreography": { useChoreography: () => ({ state: { videoStatus: "loaded", videoInfo: { uri: "file:///sample.mp4", width, height } }, dispatch: (action) => actions.push(action) }) },
    "../state/useEditor": { useEditor: () => ({ state: { isPlaying: true, currentTime: 29, playbackSpeed: 1, seekRequestId: 7 }, dispatch: (action) => actions.push(action) }) },
    "../i18n/LanguageContext": { },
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
  return { render, points, actions, props };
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

// 2026-12-24 盲审第二轮：点完第 4 个角，角点全部消失，只剩一句「已标地面」，看不到标的是哪一块。
test('the marked floor stays on the picture after the fourth corner: four edges and four corners that take no touches', () => {
  const h = videoPanelHarness(1000, 1000);
  h.props.markedFloor = { corners: [{ x: 100, y: 100 }, { x: 900, y: 100 }, { x: 900, y: 800 }, { x: 100, y: 800 }], sourceSize: { width: 1000, height: 1000 } };
  getNode(h.render(), node => typeof node.props?.onLayout === 'function').props.onLayout({ nativeEvent: { layout: { width: 400, height: 400 } } });
  const floor = getNode(h.render(), node => node.props?.testID === 'video-marked-floor');
  assert.ok(floor, 'drawn once the picture size is known');
  assert.equal(floor.props.pointerEvents, 'none');
  const flat = style => Object.assign({}, ...[style].flat().filter(Boolean));
  const parts = nodes(floor).filter(node => node !== floor).map(node => flat(node.props.style));
  const corners = parts.filter(style => style.width === 10 && style.height === 10).map(style => [style.left + 5, style.top + 5]);
  assert.deepEqual(corners, [[40, 40], [360, 40], [360, 320], [40, 320]], 'the four corners sit where they were tapped');
  const edges = parts.filter(style => style.height === 2).map(style => Math.round(style.width));
  assert.deepEqual(edges, [320, 280, 320, 280], 'joined by the four sides of the floor');
  // 盲审第九轮 3.7：画面翻过来时框也翻过来，仍然框着画面里的那块地。
  h.props.markedFloor = { ...h.props.markedFloor, corners: [{ x: 100, y: 100 }, { x: 600, y: 100 }, { x: 600, y: 800 }, { x: 100, y: 800 }] };
  h.props.mirrored = true;
  const flipped = nodes(getNode(h.render(), node => node.props?.testID === 'video-marked-floor')).slice(1).map(node => flat(node.props.style))
    .filter(style => style.width === 10 && style.height === 10).map(style => [style.left + 5, style.top + 5]);
  assert.deepEqual(flipped, [[360, 40], [160, 40], [160, 320], [360, 320]]);
  h.props.calibrationMode = true;
  assert.equal(getNode(h.render(), node => node.type === 'VideoPlayer').props.mirrored, false, 'marking the floor is always on the original picture');
  assert.equal(getNode(h.render(), node => node.props?.testID === 'video-marked-floor'), undefined, 'while re-marking only the new corners show');
});

// 2026-12-24 盲审第四轮 2.11 / 3.9：靠画面右边的角，名字「右前」被画面右边切掉。3.10：一进来闪过「重新上传视频后可标地面」。
test('corner names stay inside the picture, and a picture that is only not laid out yet does not ask for a re-upload', () => {
  const h = videoPanelHarness(1000, 1000);
  h.props.calibrationMode = true;
  h.props.calibrationPoints = [{ x: 100, y: 100 }, { x: 700, y: 100 }, { x: 950, y: 800 }];
  assert.match(text(h.render()), /画面准备中…/, 'before the picture is laid out');
  assert.doesNotMatch(text(h.render()), /重新上传/);
  getNode(h.render(), node => typeof node.props?.onLayout === 'function').props.onLayout({ nativeEvent: { layout: { width: 400, height: 400 } } });
  const flat = style => Object.assign({}, ...[style].flat().filter(Boolean));
  const names = nodes(h.render()).filter(node => node.type === 'Text' && ['左后', '右后', '右前'].includes(node.props.children))
    .map(node => [node.props.children, flat(node.props.style)]);
  assert.deepEqual(names.map(([name, style]) => [name, style.left, style.right]),
    // left 要写成 'auto'：网页版会跳过 undefined 的样式值，原来的 left 还在，名字就留在右边被切掉（在网页版里看到过）。
    [['左后', 22, undefined], ['右后', 22, undefined], ['右前', 'auto', 22]], 'a corner within the last 96 points of the picture has its name on the left');
});

// 2026-12-24 盲审第四轮 3.7 / 3.8：识别途中从「几位舞者？」卡片去标地面。
test('marking the floor from the people sheet has its own page and waits for a confirm before going back', () => {
  const h = harness(undefined, { analysis: { status: 'processing', peopleRequest: { initial: 6, max: 15, submit() {}, cancel() {} } } });
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  h.dispatch({ type: 'RELINK_VIDEO', payload: { uri: 'file:///stage.mov', duration: 30, width: 1000, height: 1000 } });
  h.dispatch({ type: 'SET_VIDEO_STATUS', payload: 'loaded' });
  // 找完人、等填人数：识别还在进行中（作品里记着这次的请求号）。
  h.dispatch({ type: 'BEGIN_AUTO_FORMATION_ANALYSIS', payload: { requestId: 'run-1', sourceRevision: h.state.sourceRevision } });
  const page = () => { h.render(screen); return h.render(screen); };
  // 人数卡是真的组件：卡片在不在看它的「标一下舞台地面」入口在不在。
  const floorEntry = () => find(page(), node => /^(标一下舞台地面|重标舞台地面)$/.test(node.props?.accessibilityLabel ?? ''));
  const step = () => find(page(), node => node.type === 'VideoStep');

  assert.ok(floorEntry(), 'the people sheet is up and offers floor marking');
  assert.equal(step(), null, 'the recognition page is showing, not the video page');
  floorEntry().props.onPress();
  assert.equal(floorEntry(), null, 'the sheet steps aside while the floor is marked');
  assert.equal(step().props.calibrationMode, true);
  assert.ok(step().props.floorOnly, 'the borrowed video page is told it is only here for the floor');

  for (const [x, y] of [[100, 100], [900, 100], [900, 800], [100, 800]]) step().props.onCalibrationPoint({ x, y });
  assert.equal(h.state.calibration.calibrated, true);
  assert.equal(step().props.calibrationMode, false, 'marking is over');
  assert.ok(step().props.floorOnly, 'but the page stays so the marked floor can be looked at');
  assert.equal(floorEntry(), null, 'the sheet does not come back by itself after the fourth corner');

  // 不对：重标，页面还在。
  step().props.onToggleCalibration();
  assert.equal(step().props.calibrationMode, true);
  assert.deepEqual(step().props.calibrationPoints, []);
  step().props.onCalibrationPoint({ x: 120, y: 120 });
  // 标到一半不标了：回到卡片，点过的角不留，以前标好的地面还在。
  step().props.floorOnly.onCancel();
  assert.equal(step(), null);
  assert.equal(floorEntry().props.accessibilityLabel, '重标舞台地面', 'the sheet is back and says the floor is marked');
  assert.equal(h.state.calibration.corners[0].x, 100, 'the floor marked before is untouched');

  // 再进来标完，点「标好了，继续」才回卡片。
  floorEntry().props.onPress();
  assert.deepEqual(step().props.calibrationPoints, [], 'a new visit starts from the first corner');
  for (const [x, y] of [[200, 100], [800, 100], [900, 800], [100, 800]]) step().props.onCalibrationPoint({ x, y });
  step().props.floorOnly.onDone();
  assert.equal(step(), null);
  assert.ok(floorEntry());
  assert.equal(h.state.calibration.corners[0].x, 200);
});

test('the floor-only page says what it is for and offers no way to start recognition again', () => {
  const state = { videoStatus: 'loaded', videoInfo: { uri: 'file:///stage.mov', duration: 30, width: 1000, height: 1000 }, choreography: { formations: [] } };
  const h = harness(state);
  const step = h.load('src/components/workflow/VideoStep.tsx').default;
  const calls = [];
  const props = { analysisError: null, calibrationMode: true, calibrationPoints: [], onStartAnalysis() { calls.push('start'); },
    onCreateManually() {}, onRelinkVideo() {}, onToggleCalibration() { calls.push('toggle'); }, onClearCalibration() {}, onCalibrationPoint() {},
    onUndoCalibrationPoint() {}, onResetCalibrationPoints() {},
    floorOnly: { onDone() { calls.push('done'); }, onCancel() { calls.push('cancel'); } } };
  const label = (tree, name) => find(tree, node => node.props?.accessibilityLabel === name);

  let tree = h.render(step, props);
  assert.match(text(tree), /标舞台地面/);
  assert.match(text(tree), /标完回到「几位舞者？」，已经找到的人不用重找/);
  assert.doesNotMatch(text(tree), /准备舞蹈视频|开始识别|我自己摆队形|从视频识别队形/);
  assert.equal(label(tree, '标好了，回到几位舞者'), null, 'nothing to confirm before four corners are marked');
  assert.match(text(label(tree, '不标地面了，回到几位舞者')), /先不标，回去/);
  label(tree, '不标地面了，回到几位舞者').props.onPress();
  assert.deepEqual(calls, ['cancel']);

  tree = h.render(step, { ...props, calibrationPoints: [{ x: 1, y: 1 }] });
  assert.match(text(label(tree, '不标地面了，回到几位舞者')), /不标了，回去/);
  assert.ok(label(tree, '撤销上一点'));
  // 盲审第四轮 1.13 / 4.11：「撤销上一点」这一行跟着内容排在视频下面，矮屏和横屏 iPad 上被底栏压住。只标地面时它钉在底栏里。
  const pinned = find(tree, node => node.props?.testID === 'video-step-actions');
  assert.ok(find(pinned, node => node.props?.accessibilityLabel === '撤销上一点'), 'undo is in the pinned bar on the floor-only page');
  assert.match(text(pinned), /已选\s+1\s*\/4 个角点/);
  const ordinary = h.render(step, { ...props, floorOnly: undefined, calibrationPoints: [{ x: 1, y: 1 }] });
  assert.equal(find(find(ordinary, node => node.props?.testID === 'video-step-actions'), node => node.props?.accessibilityLabel === '撤销上一点'), null,
    'on the ordinary page the row stays under the video');
  assert.ok(label(ordinary, '撤销上一点'));

  // 四个角标完：能看到结果，可以重标，主按钮是「标好了，继续」。
  h.dispatch({ type: 'SET_CALIBRATION', payload: { calibrated: true, corners: [{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}], sourceSize: {width:100,height:100} } });
  tree = h.render(step, { ...props, calibrationMode: false });
  assert.match(text(tree), /绿色的框就是你标的地面/);
  assert.ok(label(tree, '重标地面'));
  assert.equal(label(tree, '不标地面了，回到几位舞者'), null);
  label(tree, '标好了，回到几位舞者').props.onPress();
  assert.deepEqual(calls, ['cancel', 'done']);
});

// 设计稿 M-04 / R-17：第 4 点无效时只拒绝第 4 点，前 3 点留着；可以撤销上一点、全部重来。
test('an invalid fourth corner keeps the first three and can be undone one point at a time', () => {
  const h = harness();
  const screen = h.load('src/screens/GuidedProjectEditor.tsx').default;
  const step = () => find(h.render(screen), node => node.type === 'VideoStep');
  for (const [x, y] of [[100, 100], [900, 100], [900, 800], [500, 450]]) step().props.onCalibrationPoint({ x, y });
  assert.equal(step().props.calibrationPoints.length, 3, 'the first three corners survive a bad fourth');
  step().props.onUndoCalibrationPoint();
  assert.equal(step().props.calibrationPoints.length, 2);
  step().props.onResetCalibrationPoints();
  assert.equal(step().props.calibrationPoints.length, 0);
});

// 盲审第十轮 4.8：替换队形的弹窗里，蓝色的主按钮是会丢东西的「替换」。说了首选（isPreferred）时只有它是主按钮。
test('the web dialog paints the preferred button as the main one, and only that one', () => {
  const Alert = { alert() {} };
  const h = harness(undefined, { stubs: { 'react-native': { Alert, Platform: { OS: 'web' }, StyleSheet: { create: styles => styles },
    ...Object.fromEntries(['Modal', 'Text', 'View'].map(name => [name, name])) } } });
  const module = h.load('src/components/WebAlertHost.tsx');
  const draw = () => { h.render(module.default, {}); return h.render(module.default, {}); };
  const primary = (tree, label) => [find(tree, node => node.props?.accessibilityLabel === label).props.style].flat(Infinity)
    .some(style => style && style.backgroundColor === h.load('src/constants/theme.ts').STUDIO_COLORS.accentFill);
  draw();
  Alert.alert('换吗？', '说明', [{ text: '先不换', style: 'cancel', isPreferred: true }, { text: '替换', style: 'default' }]);
  assert.deepEqual([primary(draw(), '先不换'), primary(draw(), '替换')], [true, false]);
  find(draw(), node => node.props?.accessibilityLabel === '先不换').props.onPress();
  // 没说首选的弹窗照旧：不是取消、不是删除的那个。
  Alert.alert('删吗？', '说明', [{ text: '取消', style: 'cancel' }, { text: '去设置' }]);
  assert.deepEqual([primary(draw(), '取消'), primary(draw(), '去设置')], [false, true]);
});
