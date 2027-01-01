import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { transpileSource } from "./support/transpileSource.mjs";
import test from "node:test";

import { animatedStub, uiStubs } from "./support/uiStubs.mjs";

const require = createRequire(import.meta.url);
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

// 和 guidedWorkflowInteractions.test.mjs 同一种写法：原生控件当宿主节点，真正执行同步播放页和它的回调。
// 时间线（src/cv/formationTimeline.ts）用真实实现；视频面板和舞台画法是宿主节点，只看传给它们的属性。
// layout：窗口排法（iPhone 竖屏默认；iPad 横屏时 sideBySide）。
const PHONE = { width: 390, height: 844, regular: false, sideBySide: false };
const IPAD_LANDSCAPE = { width: 1180, height: 820, regular: true, sideBySide: true };
let viewOptionsModule = null;
const viewOptions = () => viewOptionsModule();
function harness(choreo, editorOverrides = {}, layout = PHONE) {
  let cursor = 0;
  const slots = [];
  let effects = [];
  /** 每个 useFocusEffect 现在的回调和收尾：blur() 离开这一页，focus() 再回来。 */
  const focusEffects = new Map();
  let focused = true;
  const appStateListeners = new Set();
  const routes = [];
  /** 派给作品的动作；点「分享」记成 "export"。 */
  const actions = [];
  /** 弹出来的系统对话框：[标题, 正文]。 */
  const alerts = [];
  const element = (type, props) => typeof type === "function" ? type(props ?? {}) : { type, props: props ?? {} };
  const memo = (factory, deps) => {
    const i = cursor++;
    const prior = slots[i];
    if (!prior || !deps || deps.some((dep, j) => !Object.is(dep, prior.deps?.[j]))) slots[i] = { value: factory(), deps };
    return slots[i].value;
  };
  const react = {
    ...require("react"),
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useRef: (value) => memo(() => ({ current: value }), []),
    useMemo: memo,
    useCallback: (callback, deps) => memo(() => callback, deps),
    useEffect(callback, deps) {
      const i = cursor++;
      const prior = slots[i];
      if (!prior || !deps || deps.length !== prior.deps?.length || deps.some((dep, j) => !Object.is(dep, prior.deps[j]))) {
        const slot = { deps, cleanup: prior?.cleanup };
        slots[i] = slot;
        effects.push({ slot, callback });
      }
    },
  };
  react.useLayoutEffect = react.useEffect;
  const editor = { currentTime: 0, isPlaying: false, playbackSpeed: 1, seekRequestId: 0, ...editorOverrides };
  const editorDispatch = (action) => {
    if (action.type === "SET_CURRENT_TIME") { editor.currentTime = action.payload; editor.seekRequestId += 1; }
    if (action.type === "SET_PLAYBACK_TIME") editor.currentTime = action.payload;
    if (action.type === "SET_PLAYING") editor.isPlaying = action.payload;
    if (action.type === "SET_PLAYBACK_SPEED") editor.playbackSpeed = action.payload;
  };
  const host = (...names) => Object.fromEntries(names.map((name) => [name, name]));
  const stubs = {
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "react-native": { ...host("Pressable", "ScrollView", "Text", "TextInput", "View"), StyleSheet: { create: (styles) => styles, absoluteFill: {} }, Platform: { OS: "ios" }, ...animatedStub(),
      Alert: { alert: (...args) => { alerts.push(args); } },
      AppState: { addEventListener: (_, fn) => { appStateListeners.add(fn); return { remove: () => appStateListeners.delete(fn) }; } },
      useWindowDimensions: () => ({ width: layout.width, height: layout.height }) },
    "react-native-safe-area-context": host("SafeAreaView"),
    "@expo/vector-icons": host("Feather"),
    "expo-router": {
      router: {
        back: () => routes.push("back"), dismissTo: (route) => routes.push({ dismissTo: route }), push: (route) => routes.push(route),
        canGoBack: () => editorOverrides.noBack !== true, replace: (route) => routes.push({ replace: route }),
      },
      useLocalSearchParams: () => editorOverrides.params ?? {},
      useIsFocused: () => focused,
      useFocusEffect: (callback) => {
        const key = cursor;
        react.useEffect(() => {
          const entry = { callback, cleanup: callback() };
          focusEffects.set(key, entry);
          return () => { entry.cleanup?.(); entry.cleanup = undefined; };
        }, [callback]);
      },
    },
    useChoreography: { useChoreography: () => ({ state: choreo, dispatch: (action) => { actions.push(action); } }) },
    useProjectFileActions: { useProjectFileActions: () => ({ exportProject: async () => { actions.push("export"); } }) },
    useEditor: { useEditor: () => ({ state: editor, dispatch: editorDispatch }) },
    useVideoPicker: { useVideoPicker: () => ({
      pickVideo: editorOverrides.pickVideo ?? (async () => ({ status: "cancel", videoInfo: null })), isLoading: false,
    }) },
    VideoPanel: { __esModule: true, default: "VideoPanel" },
    // 镜像开关的读写在本机存储里；测试里就是一个普通的 state。
    useMirrorView: { useMirrorView: () => react.useState(false) },
    // 「原始站位」「直线走位」同理；formationsForView 是纯函数，用真的（src/cv/viewOptions.ts）。
    // editorOverrides.flags 给某个开关一个读回来的值（例如两个互斥的开关都记成开）；editorOverrides.flagsLoading 为真时
    // 和真的 hook 一样还没读回来：值一律是关、第三项是 false。测试里把 flagsLoading 改回 false 就是「读回来了」。
    useProjectViewFlag: {
      ALL_PROJECTS: "*",
      useProjectViewFlag: (flag) => {
        const [on, set] = react.useState(editorOverrides.flags?.[flag] ?? false);
        const loading = editorOverrides.flagsLoading === true;
        return [loading ? false : on, set, !loading];
      },
      formationsForView: (...args) => viewOptions().formationsForView(...args),
    },
    useScreenLayout: { useScreenLayout: () => layout },
    FormationMotionStage: { ...host("FormationMotionStage", "FormationTrack", "MiniFormationStage", "FormationLegend"),
      LOST_OPACITY: 0.45, ENTER_RING_RATIO: 1.5, DEPTH_RING_COLOR: "#f2a122", TRACK_SWATCH: {} },
    "react-native-svg": { __esModule: true, default: "Svg", ...host("Circle", "G", "Line", "Path", "Rect"), Text: "SvgText" },
    // 底部卡片：开着就是一层 Modal，关了就没有。
    ...uiStubs(element),
    // 用全 App 那一份按压反馈的按钮，照样是能点的 Pressable，多记一笔。
    PressableScale: { __esModule: true, default: (props) => element("Pressable", { ...props, givesWay: true }) },
  };
  const cache = new Map();
  function load(file) {
    const filename = path.resolve(sourceRoot, file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const output = transpileSource(filename, readFileSync(filename, "utf8"));
    const localRequire = (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      const name = path.basename(specifier);
      if (name in stubs) return stubs[name];
      if (!specifier.startsWith(".")) return require(specifier);
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base + ".ts", base + ".tsx", path.join(base, "index.ts")].find(existsSync);
      assert.ok(target, `Missing test dependency ${base}`);
      return load(target);
    };
    new Function("require", "module", "exports", output)(localRequire, module, module.exports);
    return module.exports;
  }
  viewOptionsModule = () => load("src/cv/viewOptions.ts");
  const screen = load("src/screens/FormationSyncScreen.tsx").default;
  return {
    editor, routes, actions, alerts, choreo, load,
    background() { appStateListeners.forEach((fn) => fn("background")); },
    blur() { focused = false; focusEffects.forEach((entry) => { entry.cleanup?.(); entry.cleanup = undefined; }); },
    focus() { focused = true; focusEffects.forEach((entry) => { entry.cleanup = entry.callback(); }); },
    render() {
      cursor = 0;
      effects = [];
      const result = screen({});
      effects.forEach(({ slot }) => slot.cleanup?.());
      effects.forEach(({ slot, callback }) => { slot.cleanup = callback(); });
      return result;
    },
  };
}

function all(node, predicate, found = []) {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) { node.forEach((child) => all(child, predicate, found)); return found; }
  if (predicate(node)) found.push(node);
  all(node.props?.children, predicate, found);
  return found;
}
const find = (node, predicate) => all(node, predicate)[0] ?? null;
const button = (tree, label) => find(tree, (node) => node.type === "Pressable" && node.props.accessibilityLabel === label);
const labels = (tree) => all(tree, (node) => node.type === "Pressable").map((node) => node.props.accessibilityLabel);
const text = (node) => all(node, (child) => child.type === "Text").map((child) => [child.props.children].flat(Infinity).join("")).join(" | ");
const flat = (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const tracks = (tree) => all(tree, (node) => node.type === "FormationTrack");
const stageTrack = (tree) => tracks(tree).at(-1);

const dancers = (x) => [{ id: 1, name: "1", x, y: 50 }, { id: 2, name: "2", x: 80, y: 50 }];
const formation = (id, time, x) => ({
  formationId: id, name: `队形 ${id}`, videoTime: time, dancers: dancers(x), isAIGenerated: false, isManuallyEdited: true,
});
// 手工项目：两个队形在 2 秒和 6 秒，没有分段信息 → 站定 2–4、换位 4–6、站定 6–7。
const project = (extra = {}) => ({
  reviewSource: "applied", analysisPreview: null, autoAnalysis: null,
  choreography: { formations: [formation("a", 2, 20), formation("b", 6, 60)] },
  videoInfo: null, videoMetadata: null, videoStatus: "none", ...extra,
});
const video = { uri: "file:///clip.mp4", duration: 30, width: 1080, height: 1920, format: "mp4" };

test("问号过渡按两根时间条各自取证，缺框不报下场，弱框不贴号也不显示路线", () => {
  const people = [1, 2].map(id => ({ targetDancerId: id, trackId: "dancer-" + id,
    trackingState: "tracked", identityConfidence: 1, confidence: .9, keypoints: [], boxSource: "own",
    bbox: { x1: 300 * id, x2: 300 * id + 80, y1: 200, y2: 700 }, footPoint: { x: 300 * id + 40, y: 700 } }));
  const frames = Array.from({ length: 91 }, (_, k) => {
    const detectionCandidates = k === 40 ? [people[0]] : k === 50 ? [people[0], { ...people[1], confidence: .5 }] : people;
    return { timestamp: k / 10, imageSize: { width: 1000, height: 1000 }, persons: people, detectionCandidates,
      rawDetectionCount: detectionCandidates.length, detectionCount: detectionCandidates.length };
  });
  const real = dancers(20).map(d => ({ ...d, trackId: "dancer-" + d.id }));
  const anonymous = [real[0], { id: -3, name: "?", x: 92, y: 50, unidentified: true }];
  const formations = [anonymous, real].map((dancers, i) => ({ ...formation(i ? "b" : "a", i ? 8 : 1, 20),
    dancers, isAIGenerated: true, isManuallyEdited: false }));
  const run = { formations, frames, sampleFps: 10, expectedPeople: 2, segments: formations.map((f, i) => ({
    linkedFormationId: f.formationId, startTime: i ? 7 : 0, representativeTime: f.videoTime, endTime: i ? 9 : 2 })), formationTransitions: [] };
  const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations } }), { currentTime: 3 });
  let tree = h.render();
  const stage = () => find(tree, node => node.type === "FormationMotionStage").props;
  const labelsAt = () => find(tree, node => node.type === "VideoPanel").props.reviewLabels.map(l => l.dancerId);
  assert.deepEqual(labelsAt(), [1, 2]);
  stage().onFocus(2);
  h.editor.currentTime = 4;
  tree = h.render();
  assert.deepEqual(stage().moment.dancers.map(p => p.id), [1]);
  assert.deepEqual(labelsAt(), [1]);
  assert.equal(stage().focusUncertain, true);
  assert.equal(stage().nextStep, null);
  assert.match(text(tree), /1 人暂时看不清/);
  button(tree, "已联动，点一下拆开").props.onPress();
  h.render();
  h.editor.currentTime = 3;
  tree = h.render();
  assert.deepEqual(labelsAt(), [1, 2]);
  assert.deepEqual(stage().moment.dancers.map(p => p.id), [1]);
  stageTrack(tree).props.onSeek(5);
  tree = h.render();
  assert(stage().moment.dancers[1].unidentified);
  assert(!stage().moment.moves.some(m => m.id === 2));
  assert.deepEqual(labelsAt(), [1, 2]);
  h.editor.currentTime = 5;
  tree = h.render();
  assert.deepEqual(labelsAt(), [1]);
});

test("开场看清站位但没认出人时只在舞台画问号，拆开后不跟随视频贴号或连线", () => {
  const people = [1, 2, 3].map(id => ({ targetDancerId: id, trackId: "dancer-" + id,
    trackingState: "tracked", identityConfidence: 1, confidence: .95, keypoints: [],
    bbox: { x1: 250 * id, x2: 250 * id + 90, y1: 200, y2: 700 }, footPoint: { x: 250 * id + 45, y: 700 } }));
  const frames = Array.from({ length: 21 }, (_, i) => {
    const x = 530 + i;
    const middle = { ...people[1], footPoint: { x, y: 700 }, bbox: { x1: x - 45, x2: x + 45, y1: 200, y2: 700 },
      keypoints: ["left_ankle", "right_ankle"].map(name => ({ name, x, y: 700, score: .95 })) };
    return { timestamp: i / 10, imageSize: { width: 1000, height: 1000 }, detectionCount: 3, rawDetectionCount: 3,
      persons: i < 5 ? [people[0], people[2]] : people, detectionCandidates: i < 5 ? [people[0], middle, people[2]] : people };
  });
  const a = { ...formation("a", 1.5, 30), isManuallyEdited: false, isAIGenerated: true,
    dancers: people.map(({ targetDancerId: id, trackId }) => ({ id, trackId, name: String(id), x: id * 25, y: 50 })) };
  const run = { formations: [a], frames, expectedPeople: 3, sampleFps: 10, segments: [{ linkedFormationId: "a",
    startTime: 1, representativeTime: 1.5, endTime: 2 }], formationTransitions: [] };
  const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations: [a] } }),
    { currentTime: .3, flags: { fullPaths: true } });
  let tree = h.render();
  const stage = () => find(tree, node => node.type === "FormationMotionStage").props;
  const labels = () => find(tree, node => node.type === "VideoPanel").props.reviewLabels.map(l => l.dancerId);
  assert.deepEqual(stage().moment.dancers.map(d => d.name), ["1", "3", "?"]);
  assert.match(text(tree), /开场问号表示未认出的舞者/);
  assert.deepEqual(labels(), [1, 3]);
  assert.equal(stage().routes, null);
  button(tree, "已联动，点一下拆开").props.onPress();
  h.render();
  h.editor.currentTime = .6;
  tree = h.render();
  assert.deepEqual(labels(), [1, 2, 3]);
  assert.deepEqual(stage().moment.dancers.map(d => d.name), ["1", "3", "?"]);
  h.load("src/i18n/tx.ts").setTxLocale("en");
  tree = h.render();
  assert.match(text(tree), /\? marks unidentified dancers in the opening/);
  stageTrack(tree).props.onSeek(1);
  tree = h.render();
  assert.deepEqual(stage().moment.dancers.map(d => d.id), [1, 2, 3]);
  assert.doesNotMatch(text(tree), /unidentified dancers/);
});

test("开场实测的舞台和视频只贴实际编号，估位有提示，漏框不报离场", () => {
  const people = [1, 2].map(id => ({ targetDancerId: id, trackId: "dancer-" + id,
    trackingState: "tracked", identityConfidence: 1, confidence: .9, keypoints: [], boxSource: "own",
    bbox: { x1: 300 * id, x2: 300 * id + 80, y1: 200, y2: 700 }, footPoint: { x: 300 * id + 40, y: 700 } }));
  const frames = Array.from({ length: 31 }, (_, i) => {
    const count = i === 0 ? 0 : i < 6 ? 1 : 2;
    return { timestamp: i / 10, imageSize: { width: 1000, height: 1000 }, detectionCount: count, rawDetectionCount: count,
      persons: people.slice(0, i < 5 ? 1 : 2), detectionCandidates: people.slice(0, count) };
  });
  const a = { ...formation("a", 1.5, 70), isManuallyEdited: false, isAIGenerated: true,
    dancers: dancers(70).map(d => ({ ...d, trackId: "dancer-" + d.id })) };
  const run = { formations: [a], frames, sampleFps: 10, segments: [{ linkedFormationId: "a",
    startTime: 1, representativeTime: 1.5, endTime: 2 }], formationTransitions: [] };
  const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations: [a] } }));
  let tree = h.render();
  const stage = () => find(tree, node => node.type === "FormationMotionStage").props;
  const labelsAt = () => find(tree, node => node.type === "VideoPanel").props.reviewLabels.map(l => l.dancerId);
  assert.match(text(tree), /估计/);
  assert.equal(stage().moment.dancers[0].depthUncertain, true);
  h.editor.currentTime = .6;
  tree = h.render();
  assert.deepEqual(labelsAt(), [1, 2]);
  stage().onFocus(2);
  tree = h.render();
  assert.equal(find(tree, node => node.type === "VideoPanel").props.reviewLabels[1].highlighted, true);
  h.editor.currentTime = .5;
  tree = h.render();
  assert.deepEqual(stage().moment.dancers.map(d => d.id), [1]);
  assert.deepEqual(labelsAt(), [1]);
  assert.equal(stage().focusUncertain, true);
  assert.equal(stage().nextStep, null);
  assert.match(text(tree), /改队形 1/);
  h.editor.currentTime = .6;
  tree = h.render();
  assert.deepEqual(labelsAt(), [1, 2]);
  assert.deepEqual(stage().moment.dancers.map(d => d.id), [1, 2]);
  button(tree, "已联动，点一下拆开").props.onPress();
  h.render();
  h.editor.currentTime = .5;
  tree = h.render();
  assert.deepEqual(labelsAt(), [1]);
  assert.deepEqual(stage().moment.dancers.map(d => d.id), [1, 2]);
  stageTrack(tree).props.onSeek(1.2);
  tree = h.render();
  assert.equal(stage().moment.phase, "hold");
  assert.deepEqual(labelsAt(), [1]);
  stageTrack(tree).props.onSeek(.5);
  h.editor.currentTime = 1.2;
  tree = h.render();
  assert.deepEqual(stage().moment.dancers.map(d => d.id), [1]);
  assert.deepEqual(labelsAt(), [1, 2]);
  button(tree, "改队形 1").props.onPress();
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: "a" } });
  const placed = { ...a, rawDancers: a.dancers, isManuallyEdited: true,
    dancers: a.dancers.map(d => ({ ...d, x: 10 * d.id })) };
  const old = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations: [placed] } }),
    { flags: { raw: true }, currentTime: .5 });
  const badge = () => text(find(tree, node => node.props?.testID === "sync-badge-row"));
  tree = old.render();
  assert.equal(stage().moment.opening, "observed");
  assert.equal(badge(), "原始站位");
  old.editor.currentTime = 1;
  tree = old.render();
  assert.deepEqual(stage().moment.dancers.map(d => d.x), [10, 20]);
  assert.equal(badge(), "你摆的站位");
});

test("实测片尾连续空框到视频结束时停止画点和贴号，保留末卡、拆开与回看", () => {
  const a = { ...formation("a", 1.5, 70), isManuallyEdited: false, isAIGenerated: true,
    dancers: dancers(70).map(d => ({ ...d, trackId: "dancer-" + d.id })) };
  const people = a.dancers.map(({id,trackId}) => ({ targetDancerId: id, trackId,
    trackingState: "tracked", identityConfidence: 1, confidence: .95, keypoints: [],
    bbox: { x1: 300 * id, x2: 300 * id + 80, y1: 200, y2: 700 }, footPoint: { x: 300 * id + 40, y: 700 } }));
  const frames = Array.from({length: 41}, (_,i) => {
    const count = i < 22 ? 2 : 0;
    return { timestamp: i / 10, imageSize: {width: 1000, height: 1000}, detectionCount: count, rawDetectionCount: count,
      persons: i < 24 ? people : [], detectionCandidates: people.slice(0,count) };
  });
  const nativeDiagnostics = { durationSeconds: 4, attemptedFrameCount: 41, decodedFrameCount: 41, frameExtractionFailureCount: 0 };
  const run = { formations: [a], frames, sampleFps: 10, nativeDiagnostics, segments: [{ linkedFormationId: "a",
    startTime: 1, representativeTime: 1.5, endTime: 2 }], formationTransitions: [] };
  const make = (input = run, card = a, flags = {}) => harness(project({ videoInfo: {...video, duration: 4}, videoStatus: "loaded",
    autoAnalysis: input, choreography: { formations: [card] } }), { currentTime: 1.5, flags });
  const h = make();
  let tree = h.render();
  const stage = () => find(tree, node => node.type === "FormationMotionStage").props;
  const labels = () => find(tree, node => node.type === "VideoPanel").props.reviewLabels;
  assert.equal(stage().moment.dancers.length, 2);
  stage().onFocus(1);
  h.editor.currentTime = 2.1;
  tree = h.render();
  assert.equal(stage().moment.dancers.length, 2);
  h.editor.currentTime = 2.2;
  tree = h.render();
  assert.equal(stage().moment.phase, "after");
  assert.equal(stage().moment.block.formationId, "a");
  assert.equal(stage().moment.dancers.length, 0);
  assert.equal(stage().focusUncertain, true);
  assert.equal(stage().nextStep, null);
  assert.equal(labels().length, 0);
  assert.match(text(tree), /片尾未检测到舞者/);
  assert.match(text(tree), /改队形 1/);
  button(tree, "已联动，点一下拆开").props.onPress();
  h.render();
  h.editor.currentTime = 1.5;
  tree = h.render();
  assert.equal(stage().moment.dancers.length, 0);
  assert.equal(labels().length, 2);
  stageTrack(tree).props.onSeek(1.5);
  h.editor.currentTime = 3.9;
  tree = h.render();
  assert.equal(stage().moment.dancers.length, 2);
  assert.equal(labels().length, 0);
  assert.equal(a.dancers.length, 2);
  for (const other of [
    make({ ...run, nativeDiagnostics: undefined }),
    make({ ...run, nativeDiagnostics: { ...nativeDiagnostics, durationSeconds: NaN } }),
    make({ ...run, nativeDiagnostics: { ...nativeDiagnostics, frameExtractionFailureCount: 1 } }),
    make({ ...run, frames: frames.slice(0, 31) }),
    make({ ...run, frames: frames.map((f,i) => i !== 37 ? f : { ...f, rawDetectionCount: 1 }) }),
    make({ ...run, frames: frames.map(f => ({ ...f, detectionCandidates: undefined })) }),
    make({ ...run, frames: frames.map((f,i) => i !== 40 ? f : { ...frames[20], timestamp: 4 }) }),
    make(run, { ...a, isManuallyEdited: true }),
    make(run, { ...a, endTime: 2.5 }),
    make(run, a, { straight: true }),
  ]) {
    other.render();
    other.editor.currentTime = 4;
    tree = other.render();
    assert.equal(stage().moment.dancers.length, 2);
    assert.doesNotMatch(text(tree), /片尾未检测到舞者/);
  }
});

const watchProject = () => project({ projectId: "a", sourceRevision: 1, videoInfo: video, videoStatus: "loaded" });
const watchRequest = () => harness(watchProject(), { currentTime: 19, params: { tab: "sync", play: "1" } });
const panelReady = (tree) => find(tree, (node) => node.type === "VideoPanel").props.onPlayerReadyChange;

test("watch from start waits for this player, seeks to zero and starts linked playback once", () => {
  const h = watchRequest();
  const ready = panelReady(h.render());
  assert.equal(h.editor.isPlaying, false, "loaded on the preceding screen is insufficient");
  assert.equal(typeof ready, "function");
  h.choreo.videoStatus = "loading";
  ready(false);
  h.render();
  h.choreo.videoStatus = "loaded";
  h.render();
  assert.equal(h.editor.isPlaying, false, "a different panel can update the shared video status");
  ready(true);
  h.render();
  assert.equal(h.editor.currentTime, 0);
  assert.equal(h.editor.seekRequestId, 1);
  assert.equal(h.editor.isPlaying, true);
  const tree = h.render();
  assert.equal(stageTrack(tree).props.time, 0);
  button(tree, "暂停").props.onPress();
  h.editor.currentTime = 11;
  ready(false);
  h.render();
  ready(true);
  h.render();
  h.blur();
  h.focus();
  h.render();
  assert.equal(h.editor.isPlaying, false);
  assert.equal(h.editor.currentTime, 11);
  assert.equal(h.editor.seekRequestId, 1);

  const ordinary = harness(watchProject(), { currentTime: 8, params: { tab: "sync" } });
  panelReady(ordinary.render())?.(true);
  ordinary.render();
  assert.equal(ordinary.editor.isPlaying, false);
  assert.equal(ordinary.editor.currentTime, 8);
});

test("watch from start cancels pending playback on leaving, switching source, error and manual controls", () => {
  for (const [why, cancel] of Object.entries({
    blur: (h) => { h.blur(); h.focus(); },
    background: (h) => h.background(),
    overview: (h, tree) => { button(tree, "一览").props.onPress(); button(h.render(), "跟视频看").props.onPress(); },
    unlink: (h, tree) => button(tree, "已联动，点一下拆开").props.onPress(),
    seek: (h, tree) => stageTrack(tree).props.onSeek(7),
    playPause: (h, tree) => { button(tree, "一起播放").props.onPress(); button(h.render(), "暂停").props.onPress(); },
    project: (h) => { h.choreo.projectId = "b"; },
    source: (h) => { h.choreo.sourceRevision++; },
    uri: (h) => { h.choreo.videoInfo = { ...video, uri: "file:///another.mp4" }; },
    error: (h) => { h.choreo.videoStatus = "error"; h.render(); h.choreo.videoStatus = "loaded"; },
  })) {
    const h = watchRequest();
    const tree = h.render();
    const ready = panelReady(tree);
    cancel(h, tree);
    ready(true);
    h.render();
    assert.equal(h.editor.isPlaying, false, why);
    assert.equal(h.editor.currentTime, why === "seek" ? 7 : 19, why);
    assert.equal(button(h.render(), "暂停队形"), null, why);
  }
});

// 盲审第五轮 2.3：手工作品点「播放队形」只是换到这一页，舞台不动，底下又是一个同名的按钮，要再点一次。
test("arriving from a hand-made piece's 「播放队形」 starts playing at once, and only once", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const h = harness(project(), { params: { tab: "sync", play: "1" } });
  let tree = h.render();
  tree = h.render();
  assert.ok(button(tree, "暂停"), `already playing on arrival, got ${labels(tree)}`);
  for (let i = 0; i < 10; i += 1) t.mock.timers.tick(100);
  tree = h.render();
  assert.ok(stageTrack(tree).props.time > 0.9, `the stage moved by itself, got ${stageTrack(tree).props.time}`);
  button(tree, "暂停").props.onPress();
  tree = h.render();
  tree = h.render();
  assert.ok(button(tree, "播放"), "pausing sticks: it does not start itself again");
  // 不带这个参数进来（一览里点卡片、从别处打开）不自己播。
  const quiet = harness(project(), { params: { tab: "sync" } });
  quiet.render();
  assert.ok(button(quiet.render(), "播放"));
});

test("without a playable video the stage runs on its own clock: play moves, jumps stay where they land", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const h = harness(project());
  let tree = h.render();
  assert.equal(find(tree, (node) => node.type === "VideoPanel"), null, "no video panel when there is nothing to play");
  assert.doesNotMatch(text(tree), /没有可播放的视频/, "a hand-made piece never had one: no notice about it");
  assert.ok(button(tree, "播放"), `main button plays the formations, got ${labels(tree)}`);
  assert.equal(button(tree, "一起播放"), null);
  assert.equal(tracks(tree).length, 1);
  assert.equal(stageTrack(tree).props.duration, 7, "the bar ends where the last formation ends");

  button(tree, "下一个队形").props.onPress();
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 2.05, "first jump lands on formation 1, just after it starts");
  button(tree, "下一个队形").props.onPress();
  tree = h.render();
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 6.05, "and the next one on formation 2, without bouncing back to 0:00");
  assert.equal(h.editor.currentTime, 0, "the (absent) video's clock is not what moved");

  button(tree, "上一个队形").props.onPress();
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 2.05);
  button(tree, "播放").props.onPress();
  tree = h.render();
  assert.ok(button(tree, "暂停"));
  for (let i = 0; i < 1000 / 100; i += 1) t.mock.timers.tick(100); // 计时器 100 ms 一跳；单步有上限，所以按真实节奏一跳一跳走
  tree = h.render();
  assert.ok(Math.abs(stageTrack(tree).props.time - 3.05) < 1e-6, `one second later the stage is at 3.05s, got ${stageTrack(tree).props.time}`);
  assert.equal(find(tree, (node) => node.type === "FormationMotionStage").props.moment.phase, "hold");
  assert.equal(h.editor.isPlaying, false);

  for (let i = 0; i < 60000 / 100; i += 1) t.mock.timers.tick(100); // 计时器 100 ms 一跳；单步有上限，所以按真实节奏一跳一跳走
  tree = h.render();
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 7, "stops at the end");
  assert.ok(button(tree, "播放"));
});

test("own clock follows the playback speed setting, which the speed button changes", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const h = harness(project(), { playbackSpeed: 2 });
  let tree = h.render();
  button(tree, "播放").props.onPress();
  tree = h.render();
  for (let i = 0; i < 1000 / 100; i += 1) t.mock.timers.tick(100); // 计时器 100 ms 一跳；单步有上限，所以按真实节奏一跳一跳走
  tree = h.render();
  assert.ok(Math.abs(stageTrack(tree).props.time - 2) < 1e-6, `2× for one second is 2s, got ${stageTrack(tree).props.time}`);
  const speed = find(tree, (node) => node.type === "Pressable" && /播放速度/.test(node.props.accessibilityLabel ?? ""));
  assert.ok(speed, "there is a speed button");
  speed.props.onPress();
  assert.notEqual(h.editor.playbackSpeed, 2);
});

test("the bar's length falls back to the saved video's duration when the video itself is not attached", () => {
  const h = harness(project({ videoMetadata: { duration: 90, format: "mp4", requiresRelink: true } }));
  const tree = h.render();
  assert.equal(stageTrack(tree).props.duration, 90);
  assert.equal(find(tree, (node) => node.type === "VideoPanel"), null);
});

test("linked: one set of controls drives the video, and a jump shows at once even while the video reports stale time", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }));
  let tree = h.render();
  const panel = find(tree, (node) => node.type === "VideoPanel");
  assert.ok(panel);
  assert.equal(panel.props.hideControls, true, "the video panel's own controls are hidden: one play button, one bar");
  assert.equal(tracks(tree).length, 1);
  assert.equal(stageTrack(tree).props.duration, 30);
  assert.equal(find(tree, (node) => node.type === "ScrollView"), null, "the sync tab is two fixed halves, not a scrolling page");

  button(tree, "一起播放").props.onPress();
  assert.equal(h.editor.isPlaying, true);
  tree = h.render();
  assert.ok(button(tree, "暂停"));

  button(tree, "下一个队形").props.onPress();
  assert.equal(h.editor.currentTime, 2.05, "the jump seeks the video");
  h.editor.currentTime = 0.4; // 播放器在跳转生效前又回报了一次旧时间
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 2.05, "the stage does not bounce back");
  assert.equal(find(tree, (node) => node.type === "FormationMotionStage").props.time, 2.05);
  h.editor.currentTime = 2.3;
  t.mock.timers.tick(300);
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 2.3, "then follows the video again");
});

// Winter 2026-12-25「视频放完后还能接着加队形」：队形排到了视频之后，「一起播放」到视频结尾不能从头重播。
test("linked, formations after the video: the bar covers them, play at the end of the video goes on, and only the end of the last formation starts over", () => {
  const short = { ...video, duration: 5 };
  const h = harness(project({ videoInfo: short, videoStatus: "loaded" }), { currentTime: 5 });
  let tree = h.render();
  const panel = () => find(h.render(), (node) => node.type === "VideoPanel");
  assert.equal(stageTrack(tree).props.duration, 7, "the last formation ends at 7, two seconds after the video");
  assert.equal(panel().props.timelineEnd, 7, "the video panel is told where the piece ends");
  assert.equal(panel().props.playsTail, true, "and that this page goes on with the formations");
  button(tree, "一起播放").props.onPress();
  assert.equal(h.editor.currentTime, 5, "used to jump back to 0:00 and replay the video");
  assert.equal(h.editor.isPlaying, true);
  // 时间条点到视频之后：停在点的地方。
  h.editor.isPlaying = false;
  stageTrack(h.render()).props.onSeek(6.5);
  assert.equal(h.editor.currentTime, 6.5);
  assert.equal(find(h.render(), (node) => node.type === "FormationMotionStage").props.time, 6.5);
  // 到了最后一个队形的结束：再点是从头来。
  h.editor.currentTime = 7;
  button(h.render(), "一起播放").props.onPress();
  assert.equal(h.editor.currentTime, 0);
  assert.equal(h.editor.isPlaying, true);
});

test("unlinked, formations after the video: the video plays only itself, so play at its end replays it", () => {
  const short = { ...video, duration: 5 };
  const h = harness(project({ videoInfo: short, videoStatus: "loaded" }), { currentTime: 5 });
  find(h.render(), (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && !/镜像/.test(node.props.accessibilityLabel)).props.onPress();
  const tree = h.render();
  assert.equal(find(tree, (node) => node.type === "VideoPanel").props.playsTail, false);
  assert.deepEqual([tracks(tree)[0].props.label, tracks(tree)[0].props.duration], ["视频时间条", 5], "the video's own bar ends with the video, not with the last formation");
  assert.ok(tracks(tree)[1].props.duration > 5);
  button(tree, "播放视频").props.onPress();
  assert.equal(h.editor.currentTime, 0);
  assert.equal(h.editor.isPlaying, true);
});

test("unlinked: video and formations each get a labelled bar, and the link bar says where linking will take the stage", () => {
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }), { currentTime: 83 });
  let tree = h.render();
  const link = find(tree, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && !/镜像/.test(node.props.accessibilityLabel));
  assert.equal(link.props.accessibilityState.checked, true);
  link.props.onPress();
  tree = h.render();
  assert.equal(tracks(tree).length, 2);
  assert.deepEqual(tracks(tree).map((track) => track.props.label), ["视频时间条", "队形时间条"]);
  assert.match(text(tree), /视频/);
  assert.ok(button(tree, "播放视频") && button(tree, "播放队形"), `two play buttons, each named: ${labels(tree)}`);
  const bar = find(tree, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && !/镜像/.test(node.props.accessibilityLabel));
  assert.match(text(bar), /回到视频的 1:23/, "re-linking moves the stage to the video's time, and says so");

  stageTrack(tree).props.onSeek(6);
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 6);
  assert.equal(h.editor.currentTime, 83, "moving the stage leaves the video alone");
  tracks(tree)[0].props.onSeek(10);
  assert.equal(h.editor.currentTime, 10);
});

test("a video that cannot play does not hold the stage hostage", () => {
  const h = harness(project({ videoInfo: video, videoStatus: "error" }));
  const tree = h.render();
  assert.ok(find(tree, (node) => node.type === "VideoPanel"), "the panel stays so the user can retry");
  assert.ok(button(tree, "播放队形"));
  assert.equal(button(tree, "一起播放"), null);
});

test("leaving the screen pauses both clocks, swipe-back included", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const playing = harness(project({ videoInfo: video, videoStatus: "loaded" }), { isPlaying: true });
  playing.render();
  playing.blur();
  assert.equal(playing.editor.isPlaying, false, "the video stops when the screen loses focus or unmounts");

  const h = harness(project());
  let tree = h.render();
  button(tree, "播放").props.onPress();
  tree = h.render();
  h.blur();
  tree = h.render();
  const before = stageTrack(tree).props.time;
  t.mock.timers.tick(2000);
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, before, "the stage clock stops too");
  assert.ok(button(tree, "播放"));
});

test("overview: cards jump into the sync tab at that formation, with a legend for the bar", () => {
  const h = harness(project());
  let tree = h.render();
  find(tree, (node) => node.type === "Pressable" && node.props.accessibilityLabel === "一览").props.onPress();
  tree = h.render();
  assert.ok(find(tree, (node) => node.type === "FormationLegend"));
  assert.equal(all(tree, (node) => node.type === "MiniFormationStage").length, 2);
  const card = find(tree, (node) => node.type === "Pressable" && /^队形 2 · 队形 b/.test(node.props.accessibilityLabel ?? ""));
  card.props.onPress();
  tree = h.render();
  assert.ok(Math.abs(stageTrack(tree).props.time - 6) < 0.1);
  assert.equal(find(tree, (node) => node.type === "FormationMotionStage").props.moment.block.formationId, "b");
});

// 盲审第七轮 1.9：点卡片、点「下一个 / 上一个」落在开头之后 1 到 4 秒，忽前忽后（停的是那个队形代表画面的那一刻）。
test("cards and previous / next all arrive just after the formation starts, wherever its recognised picture was", () => {
  const spans = [[0, 5, 4], [7, 12, 8], [14, 19, 17]];
  const h = harness(project({ videoInfo: video, videoStatus: "loaded",
    choreography: { title: "", formations: spans.map(([startTime, endTime, videoTime], index) => ({ ...formation(`s${index + 1}`, videoTime, 20 + index * 10), startTime, endTime })) } }));
  const near = (expected) => assert.ok(h.editor.currentTime >= expected && h.editor.currentTime <= expected + 0.1, `${h.editor.currentTime} for a formation starting at ${expected}`);
  button(h.render(), "下一个队形").props.onPress(); near(7);
  button(h.render(), "下一个队形").props.onPress(); near(14);
  button(h.render(), "上一个队形").props.onPress(); near(7);
  button(h.render(), "上一个队形").props.onPress(); near(0);
  find(h.render(), (node) => node.type === "Pressable" && node.props.accessibilityLabel === "一览").props.onPress();
  find(h.render(), (node) => node.type === "Pressable" && /^队形 3 · 队形 s3/.test(node.props.accessibilityLabel ?? "")).props.onPress(); near(14);
});

// 2026-12-23 走查：上下排时两半死板对半分，横拍的视频上下各一条黑边，手机上舞台只有 285 见方。
test("stacked layout: the video half is no taller than the picture itself, so the stage gets the rest", () => {
  const cap = (tree) => [find(tree, (node) => node.props?.testID === "sync-video-half").props.style].flat(Infinity).filter(Boolean)
    .reduce((all, part) => ({ ...all, ...part }), {}).maxHeight;
  const wide = { ...video, width: 1280, height: 720 };
  const h = harness(project({ videoInfo: wide, videoStatus: "loaded" }));
  let tree = h.render();
  // 390 宽的手机：两边各留 16，画面 358 × 201.4，向上取整再加上下两条边线。
  assert.equal(cap(tree), 204, "a landscape video takes only the height of its own picture");
  find(tree, (node) => node.props?.accessibilityRole === "switch" && node.props.accessibilityLabel?.startsWith("已联动")).props.onPress();
  tree = h.render();
  assert.equal(cap(tree), 204 + 48, "taken apart, the video's own time bar row fits under it");

  // 竖拍的视频：算出来比半屏还高，上限不起作用，仍然对半分。
  assert.ok(cap(harness(project({ videoInfo: video, videoStatus: "loaded" })).render()) > 600);
  // 尺寸读不到时按 16:9 算，不留成没有上限。
  assert.equal(cap(harness(project({ videoInfo: { ...video, width: 0, height: 0 }, videoStatus: "loaded" })).render()), 204);
  // 左右并排时不限高。
  assert.equal(cap(harness(project({ videoInfo: wide, videoStatus: "loaded" }), {}, IPAD_LANDSCAPE).render()), undefined);
});

test("landscape iPad: video and formations sit side by side, with one link bar and one transport under both", () => {
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }), {}, IPAD_LANDSCAPE);
  const tree = h.render();
  const panes = find(tree, (node) => node.props?.testID === "sync-side-by-side");
  assert.ok(panes, "wide landscape window puts the two halves in one row");
  assert.ok(find(panes, (node) => node.type === "VideoPanel"), "video is one of the panes");
  assert.ok(find(panes, (node) => node.type === "FormationMotionStage"), "the moving stage is the other pane");
  assert.equal(find(panes, (node) => node.props?.accessibilityRole === "switch" && node.props.accessibilityLabel?.startsWith("已联动")), null,
    "the link bar spans both panes instead of sitting inside one");
  assert.ok(find(tree, (node) => node.props?.accessibilityRole === "switch" && node.props.accessibilityLabel?.startsWith("已联动")));
  assert.equal(tracks(tree).length, 1, "still one bar and one set of controls while linked");
  assert.ok(button(tree, "一起播放"));

  assert.equal(find(harness(project({ videoInfo: video, videoStatus: "loaded" })).render(), (node) => node.props?.testID === "sync-side-by-side"), null,
    "phones keep the two stacked halves");
  assert.equal(find(harness(project(), {}, IPAD_LANDSCAPE).render(), (node) => node.props?.testID === "sync-side-by-side"), null,
    "without a video there is only the stage, so nothing to put side by side");
});

test("mirror switch flips the video and the stage together, and only the display", () => {
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }));
  let tree = h.render();
  // 窄屏（< 400pt）时"镜像"收在右上角 … 菜单里（设计稿 M-08）：先打开菜单。
  const openMenu = () => { const more = button(tree, "更多"); if (more && !find(tree, (node) => node.props?.accessibilityRole === "switch" && /镜像/.test(node.props.accessibilityLabel ?? ""))) { more.props.onPress(); tree = h.render(); } };
  const mirror = () => { openMenu(); return find(tree, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && /镜像/.test(node.props.accessibilityLabel)); };
  assert.ok(mirror(), `there is a mirror switch, got ${labels(tree)}`);
  assert.equal(mirror().props.accessibilityState.checked, false, "off by default");
  assert.equal(find(tree, (node) => node.type === "VideoPanel").props.mirrored, false);
  const stage = () => find(tree, (node) => node.type === "FormationMotionStage").props.moment;
  button(tree, "下一个队形").props.onPress();
  tree = h.render();
  tree = h.render();
  assert.deepEqual(stage().dancers.map((dancer) => dancer.x), [20, 80]);

  mirror().props.onPress();
  tree = h.render();
  assert.equal(mirror().props.accessibilityState.checked, true);
  assert.equal(find(tree, (node) => node.type === "VideoPanel").props.mirrored, true, "video flips");
  assert.deepEqual(stage().dancers.map((dancer) => dancer.x), [80, 20], "stage left and right swap");
  assert.deepEqual(stage().dancers.map((dancer) => dancer.y), [50, 50], "front and back stay");
  assert.equal(h.choreo.choreography.formations[0].dancers[0].x, 20, "saved formations are not touched");

  button(tree, "一览").props.onPress();
  tree = h.render();
  const minis = all(tree, (node) => node.type === "MiniFormationStage");
  assert.deepEqual(minis[1].props.dancers.map((dancer) => dancer.x), [40, 20], "overview thumbnails are mirrored too");
});

// React 只在节点留在树里同一位置时才保留组件（以及里面的视频播放器、缩放和选中）；换位置就会拆掉重建。
function placeOf(node, predicate, trail = "") {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const found = placeOf(node[i], predicate, `${trail}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  const here = `${trail}/${String(node.type)}`;
  return predicate(node) ? here : placeOf(node.props?.children, predicate, here);
}

test("turning the iPad or opening / closing an iPhone Duo keeps the same video player and stage instead of rebuilding them", () => {
  const loaded = () => project({ videoInfo: video, videoStatus: "loaded" });
  const phone = harness(loaded()).render();
  const wide = harness(loaded(), {}, IPAD_LANDSCAPE).render();
  for (const type of ["VideoPanel", "FormationMotionStage"]) {
    const place = placeOf(phone, (node) => node.type === type);
    assert.ok(place, type);
    assert.equal(placeOf(wide, (node) => node.type === type), place, `${type} stays at the same place in the tree`);
  }
});

// 设计稿 M-08 / R-24：项目带视频但现在放不了（例如导入 .dance 后还没关联）时，原地给"重新选视频"；
// 手工项目没有视频，不给这个按钮。镜像开着时舞台角上有"镜像"角标。
test("a project whose video cannot play offers relinking in place; a manual project does not", () => {
  const waiting = harness(project({ videoMetadata: { duration: 90, format: "mp4", requiresRelink: true } }));
  assert.ok(button(waiting.render(), "重新选视频"), "relink is offered");
  const manual = harness(project());
  assert.equal(button(manual.render(), "重新选视频"), null);
});

// 选好视频后还要等拷贝。用真实的「重新选视频」按钮，只控制选片器哪一次先回来。
function relinkHarness() {
  const picks = [];
  const h = harness(project({ projectId: "a", sourceRevision: 1, videoMetadata: { duration: 30, requiresRelink: true } }),
    { pickVideo: () => new Promise((resolve) => picks.push(resolve)) });
  const pick = () => {
    button(h.render(), "重新选视频").props.onPress();
    const finish = picks.shift();
    assert.ok(finish, "the picker opened");
    return async (result) => {
      finish(result);
      await new Promise((resolve) => setImmediate(resolve));
    };
  };
  return { h, pick, relinks: () => h.actions.filter((action) => action.type === "RELINK_VIDEO") };
}

for (const [why, invalidate] of Object.entries({
  "leaving the screen": (h) => h.blur(),
  "covering the screen and coming back": (h) => { h.blur(); h.focus(); },
  "switching projects": (h) => { h.choreo.projectId = "b"; h.render(); },
  "replacing the video": (h) => { h.choreo.sourceRevision++; h.choreo.videoInfo = { ...video, uri: "file:///new.mp4" }; h.render(); },
})) {
  test(`relink ignores the old video after ${why}`, async () => {
    const { h, pick, relinks } = relinkHarness();
    const finish = pick();
    invalidate(h);
    await finish({ status: "success", videoInfo: video });
    assert.deepEqual(relinks(), []);
  });
}

test("sync relink duration warning compares the video, not the score, and keeps the latest formation", async () => {
  const { h, pick, relinks } = relinkHarness();
  const other = { ...video, duration: 66 };
  const finish = pick();
  h.load("src/i18n/tx.ts").setTxLocale("en");
  await finish({ status: "success", videoInfo: other });
  assert.equal(h.alerts.length, 1);
  const [title, message, buttons] = h.alerts[0];
  assert.equal(title, "Video lengths differ");
  assert.match(message, /0:30.*1:06/);
  assert.deepEqual(buttons.map(b => b.text), ["Cancel", "Re-link anyway"]);
  assert.deepEqual(relinks(), []);
  stageTrack(h.render()).props.onSeek(6.05);
  h.render();
  buttons[1].onPress();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(relinks(), [{ type: "RELINK_VIDEO", origin: { projectId: "a", sourceRevision: 1 }, payload: other }]);
  assert.equal(h.editor.seekRequestId, 0);
  Object.assign(h.choreo, { videoInfo: other, videoMetadata: null, videoStatus: "loading", sourceRevision: 2 });
  h.render();
  assert.equal(h.editor.currentTime, 6.05);
});

test("sync relink duration answer expires on dismissal, a newer pick, a source change, or leaving", async () => {
  for (const reason of ["dismiss", "pick", "source", "project", "blur"]) {
    const { h, pick, relinks } = relinkHarness();
    Object.assign(h.choreo, { videoMetadata: null, videoInfo: video, videoStatus: "error" });
    await pick()({ status: "success", videoInfo: { ...video, duration: 18 } });
    assert.equal(h.alerts.length, 1);
    if (reason === "blur") { h.blur(); h.focus(); }
    if (reason === "source") { h.choreo.sourceRevision++; h.render(); }
    if (reason === "project") { h.choreo.projectId = "b"; h.render(); }
    if (reason === "pick") await pick()({ status: "cancel" });
    if (reason === "dismiss") h.alerts[0][3].onDismiss();
    else h.alerts[0][2][1].onPress();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(relinks(), [], reason);
    assert.equal(h.editor.seekRequestId, 0);
  }
});

test("after a successful relink the video joins the latest formation, including a change during the copy", async () => {
  const { h, pick, relinks } = relinkHarness();
  stageTrack(h.render()).props.onSeek(2.05);
  const finish = pick();
  stageTrack(h.render()).props.onSeek(6.05);
  h.render();
  await finish({ status: "success", videoInfo: video });
  assert.equal(h.editor.seekRequestId, 0, "wait for the reducer to accept the new source");
  Object.assign(h.choreo, { videoInfo: relinks()[0].payload, videoMetadata: null, videoStatus: "loading", sourceRevision: 2 });
  h.render();
  assert.equal(h.editor.currentTime, 6.05);
  assert.equal(h.editor.isPlaying, false);
  h.choreo.videoStatus = "loaded";
  assert.equal(stageTrack(h.render()).props.time, 6.05);
  assert.equal(h.editor.seekRequestId, 1);
  stageTrack(h.render()).props.onSeek(3);
  assert.equal(stageTrack(h.render()).props.time, 3, "a later seek is not overwritten");
});

test("a rejected relink, focus change or different source never seeks another video", async () => {
  for (const change of ["project", "video", "revision", "blur"]) {
    const { h, pick } = relinkHarness();
    stageTrack(h.render()).props.onSeek(6.05);
    await pick()({ status: "success", videoInfo: video });
    Object.assign(h.choreo, { videoInfo: video, videoStatus: "loading", sourceRevision: 2 });
    if (change === "project") h.choreo.projectId = "b";
    if (change === "video") h.choreo.videoInfo = { ...video };
    if (change === "revision") h.choreo.sourceRevision++;
    if (change === "blur") { h.blur(); h.focus(); }
    h.editor.currentTime = 7;
    h.render();
    assert.equal(h.editor.currentTime, 7, change);
    assert.equal(h.editor.seekRequestId, 0, change);
  }
});

test("replacing a failed video leaves explicitly separated clocks independent", async () => {
  const { h, pick } = relinkHarness();
  Object.assign(h.choreo, { videoInfo: { ...video, uri: "file:///old.mp4" }, videoStatus: "loaded" });
  stageTrack(h.render()).props.onSeek(4);
  find(h.render(), n => n.props?.accessibilityRole === "switch" && /^已联动/.test(n.props.accessibilityLabel)).props.onPress();
  stageTrack(h.render()).props.onSeek(6.05);
  h.choreo.videoStatus = "error";
  await pick()({ status: "success", videoInfo: video });
  Object.assign(h.choreo, { videoInfo: video, videoStatus: "loading", sourceRevision: 2 });
  h.render();
  assert.deepEqual(tracks(h.render()).map(track => track.props.time), [4, 6.05]);
  assert.equal(h.editor.seekRequestId, 1);
});

test("relink drops stale errors and accepts a fresh choice after cancel and retry", async () => {
  const { h, pick, relinks } = relinkHarness();
  const failed = { status: "load_failed", kind: "copy-failed", videoInfo: null };
  const late = pick();
  h.blur(); h.focus();
  await late(failed);
  await pick()({ status: "cancel", videoInfo: null });
  assert.deepEqual(h.alerts, []);
  await pick()(failed);
  assert.deepEqual(h.alerts.map(([title]) => title), ["视频没能导入"]);
  assert.deepEqual(relinks(), []);
  const retry = pick();
  h.choreo.revision = 2; // A title edit in the same project does not change which video is being relinked.
  h.render();
  await retry({ status: "success", videoInfo: video });
  assert.deepEqual(relinks(), [{ type: "RELINK_VIDEO", origin: { projectId: "a", sourceRevision: 1 }, payload: video }]);
});

test("relink only accepts the most recent of two overlapping picks", async () => {
  const { pick, relinks } = relinkHarness();
  const first = pick();
  const retry = pick();
  await retry({ status: "success", videoInfo: video });
  await first({ status: "success", videoInfo: { ...video, uri: "file:///older.mp4" } });
  assert.deepEqual(relinks(), [{ type: "RELINK_VIDEO", origin: { projectId: "a", sourceRevision: 1 }, payload: video }]);
});

// 标准队形 + 真实走位（2026-11-30，设计稿第四节）。
test("recognised projects get Detected and Straight paths switches in the … menu; the overview tab hides Straight paths", () => {
  const raw = [{ id: 1, name: "1", x: 10, y: 70 }, { id: 2, name: "2", x: 90, y: 30 }];
  const auto = (id, time, x) => ({ ...formation(id, time, x), isAIGenerated: true, isManuallyEdited: false, rawDancers: raw });
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const run = { formations: [], segments: [], frames: [frame(0), frame(0.1)], sampleFps: 10, formationTransitions: [] };
  const h = harness(project({
    videoInfo: video, videoStatus: "loaded", autoAnalysis: run, calibration: null,
    choreography: { formations: [auto("a", 2, 20), auto("b", 6, 60)] },
  }));
  let tree = h.render();
  const openMenu = () => { if (!find(tree, (node) => node.props?.accessibilityRole === "switch" && /镜像/.test(node.props.accessibilityLabel ?? ""))) { button(tree, "更多").props.onPress(); tree = h.render(); } };
  const toggle = (name) => { openMenu(); return find(tree, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && node.props.accessibilityLabel.startsWith(name)); };
  assert.ok(toggle("原始站位已关闭"), `there is a Detected switch, got ${labels(tree)}`);
  assert.ok(toggle("直线走位已关闭"), "Straight paths is off by default: real paths are shown");
  const stage = () => find(tree, (node) => node.type === "FormationMotionStage");
  assert.deepEqual(stage().props.moment.dancers.map((dancer) => dancer.x), [20, 80]);
  assert.equal(typeof stage().props.onFocus, "function", "tapping a dancer focuses their path while real paths are on");

  toggle("原始站位已关闭").props.onPress();
  tree = h.render();
  assert.deepEqual(stage().props.moment.dancers.map((dancer) => dancer.x), [10, 90], "the stage shows the detected positions");
  assert.match(text(tree), /原始站位/, "a badge says Detected is on");
  assert.equal(h.choreo.choreography.formations[0].dancers[0].x, 20, "saved formations are not touched");

  toggle("直线走位已关闭").props.onPress();
  tree = h.render();
  assert.ok(toggle("直线走位已打开"));
  // 2026-12-04：只看一个人不再限于真实走位，直线走位时也能点（别人调淡）。
  assert.equal(typeof stage().props.onFocus, "function", "straight lines keep the per-dancer focus");

  button(tree, "一览").props.onPress();
  tree = h.render();
  assert.equal(toggle("直线走位"), null, "the overview has no Straight paths switch");
  assert.ok(toggle("原始站位已打开"));
});

// 盲审第十轮 1.2：开着「原始站位」去改一个队形，回来图上谁都没动，队形名却变了。
test("with Detected on, a formation whose positions were changed shows the change, everywhere, and says so; the others stay as detected", () => {
  const raw = [{ id: 1, name: "1", x: 10, y: 70 }, { id: 2, name: "2", x: 90, y: 30 }];
  const auto = (id, time, x) => ({ ...formation(id, time, x), isAIGenerated: true, isManuallyEdited: false, rawDancers: raw });
  const recognised = [auto("a", 2, 20), auto("b", 10, 60), auto("c", 18, 30)];
  const [a, b, c] = recognised;
  const segments = recognised.map((f) => ({ linkedFormationId: f.formationId, startTime: f.videoTime - 1, endTime: f.videoTime + 3 }));
  const run = { formations: recognised, segments, frames: [], sampleFps: 10, formationTransitions: [] };
  const open = (edited, flags = { raw: true }) => {
    const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations: [a, { ...b, isManuallyEdited: true, ...edited }, c] } }), { flags });
    const at = (time) => {
      h.editor.currentTime = time;
      const tree = h.render();
      return { xs: find(tree, (node) => node.type === "FormationMotionStage").props.moment.dancers.map((d) => d.x), said: text(find(tree, (node) => node.props?.testID === "sync-badge-row")),
        bar: text(find(tree, (node) => node.type === "Pressable" && /已联动/.test(node.props.accessibilityLabel ?? ""))).split(" | ")[0] };
    };
    return { h, at };
  };
  const moved = { name: "倒弧形", dancers: b.dancers.map((d) => d.id === 1 ? { ...d, x: 35 } : d) };
  const { h, at } = open(moved);
  assert.deepEqual(at(3), { xs: [10, 90], said: "原始站位", bar: "已联动：视频和队形一起走" });
  assert.deepEqual(at(11), { xs: [35, 80], said: "你摆的站位", bar: "已联动：这一段你改过，照你改的画" });
  assert.equal(at(8.9).said, "你摆的站位", "walking into it");
  // 一览的小图、时间条是同一套；牌子说清有的照你摆的画。
  button(h.render(), "一览").props.onPress();
  const overview = h.render();
  assert.deepEqual(all(overview, (node) => node.type === "MiniFormationStage").map((card) => card.props.dancers.map((d) => d.x)), [[10, 90], [35, 80], [10, 90]]);
  assert.match(text(overview), /原始站位（改过的队形照你摆的画）/);

  // 只改了名字或时间：站位还是识别到的，照旧画原始站位。
  assert.deepEqual(open({ name: "开场" }).at(11), { xs: [10, 90], said: "原始站位", bar: "已联动：视频和队形一起走" });
  const longer = open({ startTime: 9, endTime: 15 }).at(14.5);
  assert.deepEqual([longer.xs, longer.said, longer.bar], [[10, 90], "原始站位", "已联动：这一段你改过，照你改的画"], "held longer: the times are the user's, the positions are not");
  // 关着的时候没有这块牌子。
  const off = open(moved, {}).at(11);
  assert.deepEqual([off.xs, off.said], [[35, 80], ""]);
});

test("一览按跟看代表时刻取位，保留匿名和待核，跳转仍在段首", () => {
  const cards = [formation("a", 2, 20), formation("b", 6, 60)].map(f => ({
    ...f, isAIGenerated: true, isManuallyEdited: false,
  }));
  cards[1].dancers[1] = { id: -3, name: "?", x: 65, y: 50, unidentified: true };
  cards[0].dancers[0].identityConfidence = .8;
  const copy = structuredClone(cards);
  const segments = cards.map(f => ({
    linkedFormationId: f.formationId, startTime: f.videoTime-1, endTime: f.videoTime+1,
  }));
  const frames = [0,1].map(timestamp => ({timestamp, persons: [], imageSize:{ width:640, height:360 }}));
  const run = { formations: cards, frames, segments, sampleFps: 10, formationTransitions: [] };
  const h = harness(project({ videoInfo: video, videoStatus: "loaded",
    autoAnalysis: run, calibration: null, choreography: {formations:cards} }));
  const rt=h.load("src/cv/realTrajectories.ts");
  rt.buildTrajectories=()=>Object.assign(new Map(), { motion:{
    camera:{width:100, centreDepth:50, focal:80}, mirrored:false, edits:new Map(),
    show(_line,time,prev,mirrored) {
      return prev.map(d=>d.unidentified ? {id:2, name:"2", x:70,y:51,identityConfidence:.6} :
        {...d,x:d.id===1 ? mirrored?60-time:40+time : d.x,identityConfidence:1});
    },
  }});
  h.editor.currentTime = 2;
  let tree=h.render();
  const atStage=find(tree, node=>node.type==="FormationMotionStage").props.moment.dancers;
  button(tree,"一览").props.onPress();
  tree=h.render();
  const pics=all(tree,node=>node.type==="MiniFormationStage").map(card=>card.props);
  assert.equal(pics[0].dancers[0].x,atStage[0].x);
  assert.equal(pics[0].dancers[0].x,37.2);
  assert.deepEqual(pics[1].previous,pics[0].dancers);
  assert.equal(pics[0].dancers[0].identityConfidence,.8);
  assert.deepEqual(pics[1].dancers.map(p=>p.id),[1,-3]);
  assert.equal(pics[1].dancers[1].unidentified,true);
  assert.equal(pics[1].dancers[0].x,43.6);
  const second=all(tree,node=>node.type==="Pressable"&&node.props.accessibilityLabel?.includes("点一下跟视频看"))[1];
  second.props.onPress();
  assert.equal(h.editor.currentTime,5.05);
  assert.deepEqual(cards,copy);
});

// 审查第 1 轮必须改 1：开「原始站位」时走位线也按原始站位算（和时间线同一套端点），不再固定按存着的标准队形算。
test("with Detected on, real paths are built on the detected positions, the same endpoints the stage uses", () => {
  const raw = [{ id: 1, name: "1", x: 10, y: 70 }, { id: 2, name: "2", x: 90, y: 30 }];
  const auto = (id, time, x) => ({ ...formation(id, time, x), isAIGenerated: true, isManuallyEdited: false, rawDancers: raw });
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const frames = Array.from({ length: 71 }, (_, k) => frame(k / 10));
  const segments = [{ linkedFormationId: "a", startTime: 1, endTime: 3 }, { linkedFormationId: "b", startTime: 5, endTime: 7 }];
  const run = { formations: [], segments, frames, sampleFps: 10, formationTransitions: [] };
  const h = harness(project({
    videoInfo: video, videoStatus: "loaded", autoAnalysis: run, calibration: null,
    choreography: { formations: [auto("a", 2, 20), auto("b", 6, 60)] },
  }));
  let tree = h.render();
  const firstPath = () => [...stageTrack(tree).props.trajectories.values()][0].get(1);
  assert.deepEqual([firstPath().start.x, firstPath().start.y], [20, 50], "standard view: built on the saved formations");
  if (!find(tree, (node) => node.props?.accessibilityRole === "switch" && /镜像/.test(node.props.accessibilityLabel ?? ""))) { button(tree, "更多").props.onPress(); tree = h.render(); }
  find(tree, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && node.props.accessibilityLabel.startsWith("原始站位已关闭")).props.onPress();
  tree = h.render();
  assert.deepEqual([firstPath().start.x, firstPath().start.y], [10, 70], "Detected view: built on the detected positions");
  assert.deepEqual([firstPath().end.x, firstPath().end.y], [10, 70]);
});

// 审查第 2 轮 A7：记着「原始站位」开的项目，打开这页只算一次轨迹——两个开关都读回来以后、按原始站位算；
// 读回来之前不算（原来先按标准队形算一遍、读到原始站位开再算一遍）。记着「直线走位」开的项目一次都不算。
test("real paths are built once, after Detected and Straight paths are read back: on the detected positions, never on the defaults first", () => {
  const raw = [{ id: 1, name: "1", x: 10, y: 70 }, { id: 2, name: "2", x: 90, y: 30 }];
  const auto = (id, time, x) => ({ ...formation(id, time, x), isAIGenerated: true, isManuallyEdited: false, rawDancers: raw });
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const run = {
    formations: [], frames: Array.from({ length: 71 }, (_, k) => frame(k / 10)), sampleFps: 10, formationTransitions: [],
    segments: [{ linkedFormationId: "a", startTime: 1, endTime: 3 }, { linkedFormationId: "b", startTime: 5, endTime: 7 }],
  };
  const open = (flags) => {
    const overrides = { flags, flagsLoading: true };
    const h = harness(project({
      videoInfo: video, videoStatus: "loaded", autoAnalysis: run, calibration: null,
      choreography: { formations: [auto("a", 2, 20), auto("b", 6, 60)] },
    }), overrides);
    const trajectories = h.load("src/cv/realTrajectories.ts");
    const original = trajectories.buildTrajectories;
    const calls = [];
    trajectories.buildTrajectories = (...args) => { calls.push(args[1].map((f) => f.dancers[0].x)); return original(...args); };
    return { h, overrides, calls };
  };

  const detected = open({ raw: true });
  let tree = detected.h.render();
  assert.equal(stageTrack(tree).props.trajectories, undefined, "nothing is built before the switches are read back");
  assert.equal(detected.calls.length, 0);
  detected.overrides.flagsLoading = false;
  tree = detected.h.render();
  tree = detected.h.render();
  assert.deepEqual(detected.calls, [[10, 10]], "built once, on the detected positions");
  const first = [...stageTrack(tree).props.trajectories.values()][0].get(1);
  assert.deepEqual([first.start.x, first.start.y], [10, 70]);

  const straight = open({ straight: true });
  straight.h.render();
  straight.overrides.flagsLoading = false;
  tree = straight.h.render();
  tree = straight.h.render();
  assert.equal(straight.calls.length, 0, "Straight paths remembered on: never built");
  assert.equal(stageTrack(tree).props.trajectories, undefined);
});

// 「完整路线」（2026-12-14 主人拍板「另给一个看整段的开关」，设计稿 formation-quality/20-design.md 第 3 节）：
// 默认关；和「直线走位」互斥（打开一个就关掉另一个），两个开关都一直显示；只在同步页签出；开着时舞台角上标出来。
// 盲审第十轮 3.10、3.11：打开它只多画线。以前同一刻台上的人会挪位置，时间条也换了一种分法，站定时又一条线都没有。
test("Full paths and Straight paths are mutually exclusive switches that both stay visible; Full paths adds everyone's next path and moves nobody", () => {
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const run = { formations: [], segments: [], frames: [frame(0), frame(0.1)], sampleFps: 10, formationTransitions: [] };
  const h = harness(project({
    videoInfo: video, videoStatus: "loaded", autoAnalysis: run, calibration: null,
    choreography: { formations: [formation("a", 2, 20), formation("b", 6, 60)] },
  }));
  let tree = h.render();
  const openMenu = () => { if (!find(tree, (node) => node.props?.accessibilityRole === "switch" && /镜像/.test(node.props.accessibilityLabel ?? ""))) { button(tree, "更多").props.onPress(); tree = h.render(); } };
  const toggle = (name) => { openMenu(); return find(tree, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && node.props.accessibilityLabel.startsWith(name)); };
  const press = (name) => { toggle(name).props.onPress(); tree = h.render(); };
  const badgeText = () => text(find(tree, (node) => node.props?.testID === "sync-badge-row"));
  const stage = () => find(tree, (node) => node.type === "FormationMotionStage").props;
  const seen = [2.5, 5, 6.5].map((time) => { h.editor.currentTime = time; tree = h.render(); return stage().moment; });
  assert.deepEqual(seen.map((moment) => moment.phase), ["hold", "move", "hold"]);
  assert.ok(toggle("完整路线已关闭，点一下显示所有人的路线和目标位置"), `Full paths is off by default, got ${labels(tree)}`);
  assert.equal(stage().positionsOnly, true);
  assert.ok(toggle("直线走位已关闭"));
  assert.equal(stage().routes, null);

  press("完整路线已关闭");
  assert.ok(toggle("完整路线已打开，点一下只看当前站位和选中舞者的路线"));
  assert.equal(stage().positionsOnly, false);
  assert.ok(toggle("直线走位已关闭"), "Straight paths stays visible and off");
  const at = (time) => { h.editor.currentTime = time; tree = h.render(); return stage(); };
  assert.deepEqual([2.5, 5, 6.5].map((time) => at(time).moment), seen, "the very same picture at the very same moment, lines and all");
  assert.deepEqual(at(2.5).routes, { formationId: "a", moves: seen[1].moves }, "standing still: the next change is drawn ahead, the same lines as during the change");
  assert.equal(badgeText(), "完整路线", "a badge says Full paths is on");
  assert.equal(at(5).routes, null, "walking to the last formation: nothing comes after it");
  assert.equal(badgeText(), "完整路线");
  at(6.5);
  assert.equal(badgeText(), "完整路线：后面没有队形了", "nothing can be drawn: it says why");
  at(2.5);

  press("直线走位已关闭");
  assert.ok(toggle("直线走位已打开"));
  assert.ok(toggle("完整路线已关闭"), "turning Straight paths on turns Full paths off");
  assert.equal(stage().routes, null);
  assert.doesNotMatch(badgeText(), /完整路线/);

  press("完整路线已关闭");
  assert.ok(toggle("完整路线已打开"));
  assert.ok(toggle("直线走位已关闭"), "turning Full paths on turns Straight paths off");

  // 一览没有舞台：没有这个开关，也不标角标。
  button(tree, "一览").props.onPress();
  tree = h.render();
  assert.equal(toggle("完整路线"), null, "the overview has no Full paths switch");
  assert.doesNotMatch(text(tree), /完整路线/);
});

test("Full paths: while they walk to one formation, the way on to the one after it; when nobody moves next, it says so", () => {
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const run = { formations: [], segments: [], frames: [frame(0), frame(0.1)], sampleFps: 10, formationTransitions: [] };
  const h = harness(project({
    videoInfo: video, videoStatus: "loaded", autoAnalysis: run, calibration: null,
    choreography: { formations: [formation("a", 2, 20), formation("b", 6, 60), formation("c", 10, 30), formation("d", 14, 30)] },
  }), { currentTime: 5, flags: { fullPaths: true } });
  const at = (time) => { h.editor.currentTime = time; const tree = h.render(); return { ...find(tree, (node) => node.type === "FormationMotionStage").props, badge: text(find(tree, (node) => node.props?.testID === "sync-badge-row")) }; };
  const walking = at(5);
  assert.equal(walking.moment.phase, "move");
  assert.deepEqual([walking.routes.formationId, walking.routes.moves.map((move) => [move.id, move.from.x, move.to.x])], ["b", [[1, 60, 30]]]);
  assert.equal(at(7).routes, walking.routes, "arriving changes nothing: still the same lines, not faded in again");
  const last = at(10.5);
  assert.deepEqual([last.routes.moves, last.badge], [[], "完整路线：下一个队形没人动"]);
});

// 第十轮复查 2.2：别人都不挪、只有 5 号上场时，牌子写「下一个队形没人动」，一览卡片同一刻写「5 号上场」。
// 2.3、5.2：小手机上长的那句加上「只看某人」折成两行，盖住后排的人；只看一个人时他脚下已经写着「最后一个队形」。
test("Full paths: the badge never says nobody moves while someone comes on or goes off, nor 'last' while they walk to it; short while following one person", () => {
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const run = { formations: [], segments: [], frames: [frame(0), frame(0.1)], sampleFps: 10, formationTransitions: [] };
  const three = { id: 3, name: "3", x: 50, y: 20 };
  const withThree = (item) => ({ ...item, dancers: [...item.dancers, three] });
  const h = harness(project({
    videoInfo: video, videoStatus: "loaded", autoAnalysis: run, calibration: null,
    choreography: { formations: [formation("a", 2, 20), withThree(formation("b", 6, 20)), formation("c", 10, 20), formation("d", 14, 20)] },
  }), { flags: { fullPaths: true } });
  const at = (time) => { h.editor.currentTime = time; const tree = h.render(); return { ...find(tree, (node) => node.type === "FormationMotionStage").props, badge: text(find(tree, (node) => node.props?.testID === "sync-badge-row")) }; };
  const comes = at(2.5);
  assert.deepEqual([comes.badge, comes.routes.moves, comes.routes.enters], ["完整路线", [], [{ id: 3, to: { x: 50, y: 20 } }]]);
  assert.equal(at(6.5).badge, "完整路线", "3 goes off next");
  assert.equal(at(10.5).badge, "完整路线：下一个队形没人动");
  assert.equal(at(13).moment.phase, "move");
  assert.equal(at(13).badge, "完整路线", "the caption says they are changing to the last one: it is not over yet");
  assert.equal(at(14.5).badge, "完整路线：后面没有队形了");
  for (const id of [1, 3]) {
    at(14.5).onFocus(id);
    assert.deepEqual([at(10.5).badge, at(14.5).badge], ["完整路线", "完整路线"], `following ${id}`);
  }
  assert.equal(at(14.5).nextStep, null, "3 is not on the stage; the chip in the other corner says so");
  at(14.5).onFocus(1);
  assert.equal(at(14.5).nextStep.kind, "last", "said next to him instead");
});

// 审查第 1 轮建议 2：存着的值里「直线走位」「完整路线」都是开（旧版本、别的页面同时改过）：页面把「完整路线」落盘改成关，
// 之后关掉直线走位时完整路线不会自己冒出来。
test("when Straight paths and Full paths were both saved as on, Full paths is saved off, so turning Straight off does not bring it back", () => {
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const run = { formations: [], segments: [], frames: [frame(0), frame(0.1)], sampleFps: 10, formationTransitions: [] };
  const h = harness(project({
    videoInfo: video, videoStatus: "loaded", autoAnalysis: run, calibration: null,
    choreography: { formations: [formation("a", 2, 20), formation("b", 6, 60)] },
  }), { flags: { straight: true, fullPaths: true } });
  let tree = h.render();
  tree = h.render();
  const openMenu = () => { if (!find(tree, (node) => node.props?.accessibilityRole === "switch" && /镜像/.test(node.props.accessibilityLabel ?? ""))) { button(tree, "更多").props.onPress(); tree = h.render(); } };
  const toggle = (name) => { openMenu(); return find(tree, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && node.props.accessibilityLabel.startsWith(name)); };
  assert.ok(toggle("直线走位已打开"));
  assert.ok(toggle("完整路线已关闭"));
  toggle("直线走位已打开").props.onPress();
  tree = h.render();
  assert.ok(toggle("直线走位已关闭"));
  assert.ok(toggle("完整路线已关闭"), "Full paths stays off after turning Straight paths off");
  assert.equal(find(tree, (node) => node.type === "FormationMotionStage").props.routes, null);
});

// 主人 2026-12-01 的教训：界面测试不做真排版。角标那一行靠结构断言守住：放在舞台框里、放不下就换行。它和右上角的「只看 X ×」排在同一行里分地方
//（FormationMotionStage 的 corners，见 stageMotionDetails），自己不再写死占几成宽。
test("the stage badge row wraps inside the corner row of the stage, which it shares with the focus chip", () => {
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }));
  let tree = h.render();
  button(tree, "更多").props.onPress();
  tree = h.render();
  find(tree, (node) => node.props?.accessibilityRole === "switch" && /^镜像已关闭/.test(node.props.accessibilityLabel ?? "")).props.onPress();
  tree = h.render();
  assert.ok(find(tree, (node) => node.props?.testID === "sync-badge-row"), "the badge row is shown while a switch is on");
  find(tree, (node) => node.type === "FormationMotionStage").props.onFocus(2);
  tree = h.render();
  const row = find(tree, (node) => node.props?.testID === "sync-badge-row");
  const style = [row.props.style].flat(Infinity).reduce((merged, part) => ({ ...merged, ...(part ?? {}) }), {});
  assert.equal(style.position, undefined, "placed by the corner row, not on its own");
  assert.equal(style.flexDirection, "row");
  assert.equal(style.flexWrap, "wrap", "badges wrap instead of running under the focus chip");
  // 第九轮复查：舞台是方的、在外框里居中，角标贴着外框放就骑在舞台的边线上。它是舞台的孩子，画在方框里面。
  const stage = find(tree, (node) => node.type === "FormationMotionStage");
  assert.ok(find(stage, (node) => node === row), "inside the square stage, not beside it");
});

// 盲审第十轮 2.18 / 3.21：手工作品里到处写着「跟视频看」，还一直占着一条「没有可播放的视频」。
test("a piece without a video calls this tab by what it does, everywhere it is mentioned; one with a video keeps its name", () => {
  const names = (state) => {
    const h = harness(state);
    let tree = h.render();
    const tab = all(tree, (node) => node.props?.accessibilityRole === "tab")[0].props.accessibilityLabel;
    const main = labels(tree).filter((label) => ["播放", "播放队形", "一起播放"].includes(label) && label !== tab);
    tree = openOverview(h);
    return { tab, main, hint: text(find(tree, (node) => node.props?.testID === "score-hint")).split("；")[0],
      card: all(tree, (node) => node.type === "Pressable" && /点一下/.test(node.props.accessibilityLabel ?? "") && node.props.accessibilityRole === "button")[0].props.accessibilityLabel.match(/点一下[^，]+/)[0] };
  };
  // 按钮不和页签同名：以前手工作品就有两个「播放队形」，点了上面那个没反应。
  assert.deepEqual(names(project()), { tab: "播放队形", main: ["播放"], hint: "点卡片去播放队形", card: "点一下去播放队形" });
  assert.deepEqual(names(project({ videoInfo: video, videoStatus: "loaded" })),
    { tab: "跟视频看", main: ["一起播放"], hint: "点卡片跟视频看", card: "点一下跟视频看" });
});

test("the notice about a missing video stays only where there is something to do about it", () => {
  const notice = (state) => find(harness(state).render(), (node) => node.props?.testID === "sync-relink");
  assert.equal(notice(project()), null);
  const imported = notice(project({ videoMetadata: { duration: 30 } }));
  assert.match(text(imported), /没有可播放的视频，这一页只播放队形。/);
  assert.ok(button(imported, "重新选视频"));
});

// 盲审第十轮 2.17：「暂停队形」「上一个队形」「下一个队形」「1×」按住没有反应，会以为没点上、再点一次。
test("everything on the watch page that does something when tapped gives way under the finger", () => {
  const playable = { videoInfo: video, videoStatus: "loaded" };
  const press = (tree, label) => {
    const node = find(tree, (item) => item.type === "Pressable" && (label instanceof RegExp ? label.test(item.props.accessibilityLabel ?? "") : item.props.accessibilityLabel === label));
    assert.ok(node, `${label} is on the page, got ${labels(tree)}`);
    return node.props.givesWay === true;
  };
  const linked = harness(project(playable), { currentTime: 3 });
  for (const label of ["上一个队形", "下一个队形", "一起播放", /^播放速度/, "改这个队形", /^已联动/]) assert.equal(press(linked.render(), label), true, String(label));
  find(linked.render(), (node) => /^已联动/.test(node.props?.accessibilityLabel ?? "")).props.onPress();
  for (const label of ["播放视频", "播放队形", /^已拆开/]) assert.equal(press(linked.render(), label), true, String(label));
  assert.equal(press(harness(project()).render(), "播放"), true);
  assert.equal(press(harness(project({ videoMetadata: { duration: 30 } })).render(), "重新选视频"), true);
  assert.equal(press(harness(project({ videoInfo: video, videoStatus: "error" })).render(), "重新选视频"), true);
});

// 第五批（盲审第四轮 3.4）：舞台上有人带橙色虚线圈时，就在舞台角上说是什么；这个队形里没有这样的人就不写。
test("the stage says what the orange dashed ring means while someone on it has one", () => {
  const uncertain = { ...formation("a", 2, 20), dancers: dancers(20).map((d) => d.id === 2 ? { ...d, depthUncertain: true } : d) };
  const h = harness({ ...project({ videoInfo: video, videoStatus: "loaded" }), choreography: { formations: [uncertain, formation("b", 6, 60)] } }, { currentTime: 3 });
  const note = (tree) => find(tree, (node) => node.props?.testID === "sync-ring-note");
  let tree = h.render();
  assert.equal(text(note(tree)), "橙色虚线圈＝位置没把握");
  const row = find(tree, (node) => node.props?.testID === "sync-badge-row");
  assert.ok(find(row, (node) => node === note(tree)), "in the corner row, which wraps and stays clear of the focus chip");
  assert.equal(row.props.pointerEvents, "none", "it never takes a tap meant for a dancer");
  const mirror = (tree) => find(tree, (node) => node.props?.accessibilityRole === "switch" && /^镜像已/.test(node.props.accessibilityLabel));
  button(tree, "更多").props.onPress();
  mirror(h.render()).props.onPress();
  assert.equal(text(note(h.render())), "虚线圈＝没把握", "beside another badge: short, so a small stage keeps them on one line");
  button(h.render(), "更多").props.onPress();
  mirror(h.render()).props.onPress();
  const follow = (id) => find(h.render(), (node) => node.type === "FormationMotionStage").props.onFocus(id);
  follow(1);
  assert.equal(text(note(h.render())), "虚线圈＝没把握", "the button in the other corner takes room too");
  // 第十轮复查 5.2：手机上又只看一个人、又有两块牌子时，再短一点，不折成两行盖住他；平板上放得下，不用。
  const crowded = (layout) => {
    const raw = { ...uncertain, isManuallyEdited: false, rawDancers: uncertain.dancers };
    const two = harness({ ...project({ videoInfo: video, videoStatus: "loaded" }), autoAnalysis: { formations: [raw], segments: [], frames: [], sampleFps: 10, formationTransitions: [] },
      choreography: { formations: [raw, formation("b", 6, 60)] } }, { currentTime: 3, flags: { raw: true } }, layout);
    const stage = () => find(two.render(), (node) => node.type === "FormationMotionStage");
    if (layout === PHONE) button(two.render(), "更多").props.onPress();
    mirror(two.render()).props.onPress();
    const said = [text(note(two.render()))];
    stage().props.onFocus(1);
    const words = find(note(two.render()), (node) => node.type === "Text");
    return [...said, words.props.children, words.props.accessibilityLabel];
  };
  assert.deepEqual(crowded(PHONE), ["虚线圈＝没把握", "没把握", "橙色虚线圈＝位置没把握"]);
  assert.deepEqual(crowded(IPAD_LANDSCAPE), ["虚线圈＝没把握", "虚线圈＝没把握", "橙色虚线圈＝位置没把握"]);
  follow(null);
  assert.equal(text(note(h.render())), "橙色虚线圈＝位置没把握");
  h.editor.currentTime = 6.5;
  tree = h.render();
  assert.equal(note(tree), null, "the second formation has nobody with a ring: nothing to explain");
  assert.equal(find(tree, (node) => node.props?.testID === "sync-badge-row"), null, "and no empty row is left behind");
});

// 盲审第十轮 1.4 / 3.12：检查页圈着 1、6 号，同一个队形在这里只圈 1 号。
test("a formation still waiting to be confirmed has the same people ringed here as on the review page; once confirmed nobody is", () => {
  const waiting = { ...formation("a", 2, 20), needsReview: true, reviewReasons: [{ kind: "posture", dancerIds: [1, 2] }], dancers: dancers(20).map((d) => d.id === 2 ? { ...d, depthUncertain: true } : d) };
  const ringed = (first) => {
    const h = harness({ ...project({ videoInfo: video, videoStatus: "loaded" }), choreography: { formations: [first, formation("b", 6, 60)] } }, { currentTime: 3 });
    const tree = h.render();
    return [find(tree, (node) => node.type === "FormationMotionStage").props.moment.dancers.filter((d) => d.depthUncertain).map((d) => d.id), Boolean(find(tree, (node) => node.props?.testID === "sync-ring-note"))];
  };
  assert.deepEqual(ringed(waiting), [[1, 2], true]);
  const { confirmedFormation } = harness(project()).load("src/cv/runCorrections.ts");
  assert.deepEqual(ringed(confirmedFormation(waiting)), [[], false]);
});

test("manual projects (no detected positions, no frames) keep only the mirror switch", () => {
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }));
  let tree = h.render();
  button(tree, "更多").props.onPress();
  tree = h.render();
  const menu = find(tree, (node) => node.props?.testID === "score-menu");
  assert.ok(button(menu, "看说明"));
  assert.ok(button(tree, "已联动，点一下拆开"), "the playback switch is separate from the menu");
  const switches = all(menu, (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch").map((node) => node.props.accessibilityLabel);
  assert.equal(switches.length, 1, `only mirror, got ${switches}`);
  assert.match(switches[0], /镜像/);
});

// 2026-12-01 主人在 iPad 上发现同步播放的舞台是空的：舞台按父容器取边长（stageFit flex: 1），
// 2026-11-28 给它套了一层没有大小的 View，高度为 0，舞台整个不画。测试里没有真排版，所以检查这条链上每层都撑满。
test("every container between the stage pane and the stage stretches, so the stage gets a size", () => {
  for (const layout of [PHONE, IPAD_LANDSCAPE]) {
    const h = harness(project({ videoInfo: video, videoStatus: "loaded" }), {}, layout);
    const tree = h.render();
    const chain = [];
    const walk = (node, trail) => {
      if (!node || typeof node !== "object") return false;
      if (Array.isArray(node)) return node.some((child) => walk(child, trail));
      if (node.type === "FormationMotionStage") { chain.push(...trail); return true; }
      return walk(node.props?.children, [...trail, node]);
    };
    walk(tree, []);
    const half = chain.findIndex((node) => node.type === "View" && [node.props.style].flat(Infinity).some((style) => style && style.flex === 1 && style.gap !== undefined));
    assert.ok(half >= 0, "found the stage pane");
    for (const node of chain.slice(half + 1)) {
      const styles = [node.props.style].flat(Infinity).filter(Boolean);
      assert.ok(styles.some((style) => style.flex === 1), `${node.type} ${node.props.testID ?? ""} between the pane and the stage must stretch (flex: 1)`);
    }
  }
});

/* ── 编排谱（2026-12-04，.workflow/dec-delivery/20-design.md 第二节）──────────── */

const openOverview = (h) => { button(h.render(), "一览").props.onPress(); return h.render(); };
const cardNote = (tree, index) => text(find(tree, (node) => node.props?.testID === `score-card-note-${index}`));

test("score: each card says how this formation differs from the one before", () => {
  const h = harness(project());
  const tree = openOverview(h);
  assert.equal(cardNote(tree, 1), "开场");
  assert.match(cardNote(tree, 2), /1 号/, "the only dancer who moved is named");
  assert.doesNotMatch(cardNote(tree, 2), /2 号/);
  const minis = all(tree, (node) => node.type === "MiniFormationStage");
  assert.equal(minis[0].props.previous, undefined, "the first card has nowhere to come from");
  assert.deepEqual(minis[1].props.previous.map((dancer) => dancer.x), [20, 80], "later cards know the positions before");
  assert.match(text(tree), /2 个队形/);
});

// 收尾 F5（审查第 2 轮 C 块核实建议 2）：「19 · 2-1-2（前后错开） ?」在手机竖屏 3 列时一行放不下，单行截断把待确认的「?」截掉了。
// 「?」从会被截断的名字里拿出来单独一段字、不缩；名字那段可以缩、截断。旧项目存着的「队形 19 · 2-1-2」卡片上也显示新名字。
test("overview card: the review mark sits outside the truncated name, so a long name never hides it", () => {
  const reviewed = { ...formation("b", 6, 60), name: "队形 19 · 2-1-2", needsReview: true };
  const h = harness(project({ choreography: { formations: [formation("a", 2, 20), reviewed] } }));
  const tree = openOverview(h);
  // 存着的是「队形 19」，它排第 2：编号按位置显示（2026-12-23 盲审 2.5），后缀照旧换成现在的名字。
  const card = find(tree, (node) => node.type === "Pressable" && /^队形 2 · 2-1-2（前后错开）/.test(node.props.accessibilityLabel ?? ""));
  assert.ok(card, `card for the reviewed formation, got ${labels(tree)}`);
  assert.match(card.props.accessibilityLabel, /待确认/);
  const mark = find(card, (node) => node.props?.testID === "score-card-review-2");
  assert.ok(mark, "the review mark is its own text");
  assert.equal(text(mark), " ?");
  const name = find(card, (node) => node.type === "Text" && node.props.numberOfLines === 1 && /2-1-2/.test(text(node)));
  assert.equal(text(name), "2 · 2-1-2（前后错开）", "the name alone is truncated, without the mark; old projects show the new name");
  const flat = (node) => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
  assert.equal(mark.props.numberOfLines, undefined, "the mark is never truncated");
  assert.equal(flat(mark).flexShrink, 0, "the mark does not shrink");
  assert.equal(flat(name).flexShrink, 1, "the name gives way first");
  const row = find(card, (node) => node.type === "View" && all(node, (child) => child === mark).length > 0 && all(node, (child) => child === name).length > 0);
  assert.equal(flat(row).flexDirection, "row", "name and mark share one line");
  // 不待确认的卡片没有「?」。
  assert.equal(find(tree, (node) => node.props?.testID === "score-card-review-1"), null);
});

// 2026-12-23 盲审 2.5：中间「存此刻」插了一个队形以后，时间条上方按位置数 1–4，卡片却照存着的名字写「2 · 一排」「3 · 一列」。
test("overview card: an automatic name carries the formation's place in time, the same number the bar shows above it", () => {
  const named = (id, time, name) => ({ ...formation(id, time, 20), name });
  const h = harness(project({ choreography: { formations: [
    named("a", 2, "队形 1 · 一排"), named("s", 4, "新队形 0:04 · 一排"), named("b", 6, "队形 2 · 一排"), named("c", 10, "队形 3 · 一列"), named("d", 14, "我的收尾"),
  ] } }));
  const tree = openOverview(h);
  const cards = all(tree, (node) => node.type === "Pressable" && /点一下去播放队形/.test(node.props.accessibilityLabel ?? ""));
  assert.deepEqual(cards.map((card) => card.props.accessibilityLabel.split("，")[0]),
    ["队形 1 · 一排", "队形 2 · 一排", "队形 3 · 一排", "队形 4 · 一列", "队形 5 · 我的收尾"],
    "every card says which one it is, also the inserted formation and the one the user named");
  assert.deepEqual(cards.map((card) => text(all(card, (node) => node.type === "Text" && node.props.numberOfLines === 1)[0])),
    ["1 · 一排", "2 · 一排", "3 · 一排", "4 · 一列", "5 · 我的收尾"]);
  assert.deepEqual(h.choreo.choreography.formations.map((item) => item.name),
    ["队形 1 · 一排", "新队形 0:04 · 一排", "队形 2 · 一排", "队形 3 · 一列", "我的收尾"], "stored names are not rewritten");
});

test("score: following one dancer changes every card's line, fades the others, and survives switching tabs", () => {
  const h = harness(project());
  let tree = openOverview(h);
  find(tree, (node) => node.props?.testID === "score-cast-1").props.onPress();
  tree = h.render();
  assert.match(cardNote(tree, 1), /^上场：/);
  assert.notEqual(cardNote(tree, 2), "", "the line now describes dancer 1 only");
  assert.ok(all(tree, (node) => node.type === "MiniFormationStage").every((node) => node.props.focusId === 1));
  assert.equal(find(tree, (node) => node.props?.testID === "score-cast-1").props.accessibilityState.checked, true);

  find(tree, (node) => node.props?.testID === "score-cast-2").props.onPress();
  tree = h.render();
  assert.match(cardNote(tree, 2), /^不动/, "dancer 2 does not move between the two formations");

  button(tree, "播放队形").props.onPress();
  tree = h.render();
  assert.equal(find(tree, (node) => node.type === "FormationMotionStage").props.focusId, 2, "the choice carries over to the other tab");
  button(tree, "一览").props.onPress();
  tree = h.render();
  button(tree, "看全部").props.onPress();
  tree = h.render();
  assert.equal(cardNote(tree, 1), "开场");
  assert.ok(all(tree, (node) => node.type === "MiniFormationStage").every((node) => node.props.focusId === null));
});

test("score: the menu leads to editing, checking numbers and recognising again", () => {
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }));
  let tree = h.render();
  assert.equal(find(tree, (node) => node.props?.testID === "score-menu"), null);
  button(tree, "更多").props.onPress();
  tree = h.render();
  const menu = find(tree, (node) => node.props?.testID === "score-menu");
  assert.deepEqual(labels(menu).slice(0, 3), ["改队形", "检查编号", "重新识别"]);
  button(menu, "改队形").props.onPress();
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: "a" } }, "opens the formation on stage now");
  tree = h.render();
  assert.equal(find(tree, (node) => node.props?.testID === "score-menu"), null, "the menu closes");
  button(tree, "更多").props.onPress();
  button(find(h.render(), (node) => node.props?.testID === "score-menu"), "检查编号").props.onPress();
  assert.equal(h.routes.at(-1), "back", "checking numbers is the page underneath");
  assert.equal(h.load("src/state/pendingFormationOpen.ts").takeReviewAtPlayhead(), true, "and it opens the formation on stage now");
  assert.ok(button(h.render(), "改这个队形"), "the sync tab offers editing the formation on stage");

  // 重新识别点名点到一半的作品：从这里回去接着点（盲审第七轮 1.4）。
  const naming = { expectedPeople: 1, clicks: [{ pts: 1, points: [{ dancer: 1, x: .5, y: .5 }] }], skipped: [], mirrorExclusion: null, finished: false };
  const half = harness(project({ videoInfo: video, videoStatus: "loaded", unfinishedNaming: naming }));
  button(half.render(), "更多").props.onPress();
  assert.deepEqual(labels(find(half.render(), (node) => node.props?.testID === "score-menu")).slice(0, 3), ["改队形", "检查编号", "接着点名"]);

  // 手工项目没有视频：没有「重新识别」。
  const manual = harness(project());
  button(manual.render(), "更多").props.onPress();
  assert.equal(button(manual.render(), "重新识别"), null);
  // 盲审第五轮 2.7：手工作品的编号是自己摆的，「检查编号」点了只是回到作品页。这一项不再出现。
  const manualMenu = find(manual.render(), (node) => node.props?.testID === "score-menu");
  assert.equal(button(manualMenu, "检查编号"), null, "nothing to check in a hand-made piece");
  assert.ok(button(manualMenu, "改队形"));
  // 2026-12-25：首页直接进的编辑页返回回作品库以后，手工作品再打开先到这一页，原来放「导入视频」的作品页平常走不到了。
  // 入口放进这里的「更多」，走的路和「重新识别」一样：到下面那一页的视频页。带视频的作品没有这一项（它有「重新识别」）。
  button(manualMenu, "导入视频").props.onPress();
  assert.equal(manual.routes.at(-1), "back");
  assert.equal(manual.load("src/state/pendingFormationOpen.ts").takePendingWizardAction(), "prepare-video");
  // 视频丢了、但识别过的作品还留着这一项（那一页能看能改队形）。
  const lost = harness(project({ autoAnalysis: { segments: [] } }));
  button(lost.render(), "更多").props.onPress();
  assert.ok(button(find(lost.render(), (node) => node.props?.testID === "score-menu"), "检查编号"));
  // 同一条：点了就做事的项和关着的开关一眼分得开。以前靠灰字分，关着的开关看着像不能用（盲审第十轮 1.23）；现在靠右边画的那个开关分。
  const toggleRow = find(manualMenu, (node) => node.props?.accessibilityRole === "switch");
  assert.ok(toggleRow, "the phone menu also holds the view switches");
  assert.ok(drawnSwitch(toggleRow), "a switch has one drawn at its right end");
  assert.equal(drawnSwitch(button(manualMenu, "改队形")), null, "an action has none");

  // 新识别的结果还没换上（先看再换）：这里只看不改。
  const preview = { processedAt: "p", expectedPeople: 2, applicationStatus: "preview", formations: [formation("n", 1, 30)], segments: [], frames: [] };
  const pending = harness(project({ reviewSource: "preview", analysisPreview: preview }));
  button(pending.render(), "更多").props.onPress();
  assert.equal(button(pending.render(), "改队形"), null);
  assert.equal(button(pending.render(), "改这个队形"), null);
});

const drawnSwitch = (row) => find(row, (node) => /^menu-switch-/.test(node.props?.testID ?? ""));

test("score: a short landscape window can scroll More to Full paths and help without scrolling the stage", () => {
  const layout = { width: 667, height: 375, regular: true, sideBySide: true };
  const frames = [0, 0.1].map(timestamp => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] }));
  const state = project({ autoAnalysis: { formations: [], segments: [], frames, sampleFps: 10, formationTransitions: [] } });
  state.choreography.formations[0].rawDancers = dancers(25);
  const h = harness(state, { currentTime: 3 }, layout);
  h.load("src/i18n/tx.ts").setTxLocale("en");
  const menu = (tree) => find(tree, node => node.props?.testID === "score-menu");
  const full = (tree) => find(tree, node => node.props?.accessibilityLabel?.startsWith("Full paths "));
  const open = () => { button(h.render(), "More").props.onPress(); return h.render(); };
  const tree = open();
  const list = menu(tree);
  assert.ok(labels(list).length * 44 > layout.height, "even without wrapping, the entries do not fit");
  assert.equal(list.type, "ScrollView", "touch users need to reach the last switches and notes");
  assert.equal(flat(list.props.style).maxHeight, "100%", "bounded by the space below the header");
  assert.equal(list.props.keyboardShouldPersistTaps, "handled", "a first tap on Share still handles a pending rename");
  assert.equal(find(list, node => node.type === "FormationMotionStage"), null);
  assert.ok(button(list, "Show notes"));
  full(list).props.onPress();
  assert.equal(menu(h.render()), null);
  assert.ok(find(h.render(), node => node.type === "FormationMotionStage").props.routes);
  assert.equal(stageTrack(h.render()).props.time, 3);

  open();
  Object.assign(layout, PHONE);
  assert.equal(full(menu(h.render())).props.accessibilityState.checked, true);
  Object.assign(layout, IPAD_LANDSCAPE);
  assert.equal(full(menu(h.render())), null, "wide screens keep the switches in the header");
  button(h.render(), "Close menu").props.onPress();
  assert.equal(menu(h.render()), null);
  assert.equal(full(h.render()).props.accessibilityState.checked, true);
  assert.deepEqual(h.routes, []);
  Object.assign(layout, { width: 568, height: 320, regular: false });
  button(menu(open()), "Show notes").props.onPress();
  assert.equal(menu(h.render()), null);
  assert.ok(button(h.render(), "Close help"));
  button(h.render(), "Close help").props.onPress();
  assert.equal(stageTrack(h.render()).props.time, 3);
});

// 盲审第十轮 1.23：关着的「镜像」「原始站位」整行是暗灰的，看着像不能用。
test("score: a view switch that is off is written as brightly as one that is on; only the switch itself changes", () => {
  const colours = (row) => all(row, (node) => node.type === "Text" || node.type === "Feather").map((node) => node.props.color ?? flat(node.props.style).color);
  const phone = harness(project());
  const row = () => {
    if (!find(phone.render(), (node) => node.props?.testID === "score-menu")) button(phone.render(), "更多").props.onPress();
    return find(find(phone.render(), (node) => node.props?.testID === "score-menu"), (node) => node.props?.accessibilityRole === "switch");
  };
  const { STUDIO_COLORS } = phone.load("src/constants/theme.ts");
  const off = row();
  assert.equal(off.props.accessibilityState.checked, false);
  assert.deepEqual(new Set(colours(off)), new Set([STUDIO_COLORS.text]), "the icon and the words, both in the ordinary text colour");
  const offLook = flat(drawnSwitch(off).props.style);
  off.props.onPress();
  const on = row();
  assert.equal(on.props.accessibilityState.checked, true);
  assert.deepEqual(colours(on), colours(off));
  const onLook = flat(drawnSwitch(on).props.style);
  assert.notEqual(onLook.backgroundColor, offLook.backgroundColor);
  assert.notEqual(onLook.alignItems, offLook.alignItems, "the knob moves over, so it does not depend on telling colours apart");

  // 平板上这几个直接放在顶栏里，道理一样。
  const pad = harness(project(), {}, IPAD_LANDSCAPE);
  const toggle = () => find(pad.render(), (node) => node.props?.accessibilityRole === "switch" && /^镜像/.test(node.props.accessibilityLabel));
  const padOff = toggle();
  assert.deepEqual(new Set(colours(padOff)), new Set([STUDIO_COLORS.text]));
  padOff.props.onPress();
  assert.deepEqual(colours(toggle()), colours(padOff));
  assert.notEqual(flat(toggle().props.style).backgroundColor, flat(padOff.props.style).backgroundColor);
  // iPad mini 竖着：顶栏排不下，和手机一样收在「更多」里。
  const mini = harness(project(), {}, { width: 744, height: 1133, regular: true, sideBySide: false });
  assert.equal(find(mini.render(), (node) => node.props?.accessibilityRole === "switch" && /^镜像/.test(node.props.accessibilityLabel)), null);
  button(mini.render(), "更多").props.onPress();
  assert.ok(find(find(mini.render(), (node) => node.props?.testID === "score-menu"), (node) => node.props?.accessibilityRole === "switch"));
});

// 盲审第十轮 4.16：换成新识别的队形以后，两处弹窗都说「点右上角『···』能换回来」，一览和跟视频看的「···」里却没有这一项
//（只有检查编号页有）。现在每一页都有，点了直接换，说的话也一样；换来换去都不丢，见 rerunRecognition.test.mjs。
test("score: after switching to newly recognised formations, the menu of both tabs brings the earlier ones back in place", () => {
  const item = "换回之前的 3 个队形";
  const replacedWork = { formations: [formation("x", 1, 10), formation("y", 3, 30), formation("z", 5, 50)], autoAnalysis: null, formationTransitions: [] };
  const work = () => project({ videoInfo: video, videoStatus: "loaded", replacedWork });
  for (const tab of ["overview", "sync"]) {
    const h = harness(work(), { params: { tab }, isPlaying: true });
    button(h.render(), "更多").props.onPress();
    const menu = find(h.render(), (node) => node.props?.testID === "score-menu");
    assert.equal(labels(menu)[labels(menu).indexOf("重新识别") + 1], item, `${tab}: next to recognising again, got ${labels(menu)}`);
    button(menu, item).props.onPress();
    assert.deepEqual(h.actions, [{ type: "SWAP_REPLACED_WORK" }], "the same step the review page's menu takes");
    assert.equal(h.alerts.length, 1);
    assert.equal(h.alerts[0][0], "已换回之前的 3 个队形");
    assert.match(h.alerts[0][1], /刚才的 2 个队形也留着，点右上角「···」能再换回去/);
    assert.equal(h.editor.isPlaying, false, "nothing plays on behind the dialog");
    assert.deepEqual(h.routes, [], "done here, without going to the review page");
    assert.equal(find(h.render(), (node) => node.props?.testID === "score-menu"), null, "the menu closes");
  }
  const menuOf = (h) => { button(h.render(), "更多").props.onPress(); return labels(find(h.render(), (node) => node.props?.testID === "score-menu")); };
  assert.ok(!menuOf(harness(project({ videoInfo: video, videoStatus: "loaded" }))).some((label) => /换回/.test(label)), "nothing was replaced");
  // 从改队形页打开的：下面那一页正开着现在这一份里的一个队形，换掉它就没有了。
  assert.ok(!menuOf(harness(work(), { params: { tab: "sync", from: "editor" } })).includes(item));
});

// 盲审第十轮 3.9：0:26 换位途中点「改这个队形」，不说改哪一个，打开的是走出来的那个，视频退回 5 秒，回来也不在原来那一刻。
test("editing in the middle of a change: the button names the formation they are walking to, opens that one, and coming back is the same moment", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const h = harness(project({ videoInfo: video, videoStatus: "loaded" }), { currentTime: 5 });
  let tree = h.render();
  assert.equal(find(tree, (node) => node.type === "FormationMotionStage").props.moment.phase, "move");
  assert.equal(button(tree, "改这个队形"), null);
  const edit = button(tree, "改队形 2 · 队形 b");
  assert.equal(text(edit), "改「队形 b」", "its own name, as in the line next to it");
  // 「更多」里的那一项说的、开的是同一个。
  button(tree, "更多").props.onPress();
  const menu = () => find(h.render(), (node) => node.props?.testID === "score-menu");
  assert.deepEqual(labels(menu()).slice(0, 2), ["改「队形 b」", "检查编号"]);
  button(menu(), "改「队形 b」").props.onPress();
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: "b" } });
  assert.deepEqual(h.actions.at(-1), { type: "SET_SELECTED_FORMATION_ID", payload: "b" });

  // 改队形页把视频带到队形 b 自己的时刻；这一页在它下面还停在原来那一刻，返回滑出来时不闪。
  const away = (selected, time) => { h.blur(); t.mock.timers.tick(5000); h.choreo.selectedFormationId = selected; h.editor.currentTime = time; return h.render(); };
  assert.equal(stageTrack(away("b", 6)).props.time, 5);
  h.focus();
  assert.equal(h.editor.currentTime, 5, "the video goes back too");
  tree = h.render();
  assert.equal(stageTrack(tree).props.time, 5);

  // 在改队形页里换到了别的队形：回来停在那个队形上，不拉回原来那一刻。
  button(tree, "改队形 2 · 队形 b").props.onPress();
  assert.equal(stageTrack(away("a", 2)).props.time, 2);
  h.focus();
  h.render();
  assert.equal(h.editor.currentTime, 2.05, "just after the other formation starts, like stepping to it");
  h.blur(); h.editor.currentTime = 3; h.focus();
  assert.equal(h.editor.currentTime, 3, "coming back from anywhere else leaves the time alone");

  // 站定时照旧；没有视频的作品走自己的时钟，同一条规矩。
  assert.equal(text(button(h.render(), "改这个队形")), "改这个队形");
  const manual = harness(project());
  button(manual.render(), "下一个队形").props.onPress();
  button(manual.render(), "改这个队形").props.onPress();
  manual.blur(); manual.choreo.selectedFormationId = "b"; manual.focus();
  assert.equal(stageTrack(manual.render()).props.time, 6.05);
});

// 第十轮复查 2.4：换位途中进去把走到的那个队形删掉，返回时跳到再下一个队形的开头，正好越过「前一个直接走到再下一个」那一段。
test("deleting the formation they were walking to and coming back is the same moment too; opening another one by hand still stops there", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const abcd = [formation("a", 2, 20), formation("b", 6, 60), formation("c", 10, 30), formation("d", 14, 70)];
  const visit = (state, { leaveAt, deleted, opened }) => {
    const h = harness(project({ choreography: { formations: abcd }, ...state }), { currentTime: leaveAt });
    const stageTime = () => stageTrack(h.render()).props.time;
    find(h.render(), (node) => /^改(这个)?队形/.test(node.props?.accessibilityLabel ?? "")).props.onPress();
    h.blur();
    t.mock.timers.tick(5000);
    h.choreo.choreography = { formations: abcd.filter((item) => !deleted.includes(item.formationId)) };
    h.choreo.selectedFormationId = opened;
    h.editor.currentTime = 10;
    const under = stageTime();
    h.focus();
    return { under, video: h.editor.currentTime, stage: stageTime() };
  };
  const linked = { videoInfo: video, videoStatus: "loaded" };
  const same = (time) => ({ under: time, video: time, stage: time });
  // 5 秒：正从 a 走到 b。删掉 b，自动停到 c；这一页在改队形页下面就已经摆好，滑出来时不先闪到别处。
  assert.deepEqual(visit(linked, { leaveAt: 5, deleted: ["b"], opened: "c" }), same(5));
  assert.deepEqual(visit(linked, { leaveAt: 5, deleted: ["b", "c"], opened: "d" }), same(5), "deleting two in a row");
  assert.deepEqual(visit(linked, { leaveAt: 14.5, deleted: ["d"], opened: "c" }), same(14.5), "the last one: the one before it opens by itself");
  // 删完自己又点开别的队形去改：回来看的是刚改的那个。
  assert.deepEqual(visit(linked, { leaveAt: 5, deleted: ["b"], opened: "a" }).stage, 2.05);
  assert.deepEqual(visit(linked, { leaveAt: 5, deleted: ["b"], opened: "d" }).stage, 14.05);
  // 别的队形被删、走之前那个还在：不是这条规矩。
  assert.deepEqual(visit(linked, { leaveAt: 5, deleted: ["a"], opened: "c" }).stage, 10.05);
  // 没有视频，队形走自己的时钟：停在 b 上删掉 b，台上还是那一刻；那一刻已经不在这支舞里了，就停在自动打开的那个。
  assert.ok(Math.abs(visit({}, { leaveAt: 6.05, deleted: ["b"], opened: "c" }).stage - 6.05) < 1e-9);
  assert.ok(Math.abs(visit({}, { leaveAt: 14.05, deleted: ["d"], opened: "c" }).stage - 10.05) < 1e-9, "the piece now ends before that moment");
});

// 设计稿 2.4：第一次进编排谱出一次用法提示，关了不再出；本机记的开关读回来之前不出（否则关过的每次闪一下）。
test("score: a one-line hint explains the overview until it is dismissed, and waits for the stored choice", () => {
  const h = harness(project());
  let tree = openOverview(h);
  const hint = find(tree, (node) => node.props?.testID === "score-hint");
  assert.match(text(hint), /点卡片去播放队形；点编号只看一个人。/);
  button(hint, "知道了").props.onPress();
  assert.equal(find(h.render(), (node) => node.props?.testID === "score-hint"), null);

  const loading = harness(project(), { flagsLoading: true });
  assert.equal(find(openOverview(loading), (node) => node.props?.testID === "score-hint"), null, "not before the stored choice is read");
});

// 盲审第十轮 1.18：识别完进一览，先出来半页，提示行、时间条的编号再插进来，把编号按钮往下推了四十点。
test("score: the overview appears in one piece: nothing until the stored choices are read and the cards are measured", () => {
  const options = { flagsLoading: true };
  const h = harness(project(), options);
  const page = (tree) => find(tree, (node) => node.props?.testID === "score-overview");
  button(h.render(), "一览").props.onPress();
  assert.equal(page(h.render()), null, "no half page while the stored choices are on their way");
  assert.equal(find(h.render(), (node) => /^score-cast-/.test(node.props?.testID ?? "")), null);
  assert.ok(button(h.render(), "更多"), "the bar at the top is there");
  options.flagsLoading = false;
  let tree = h.render();
  assert.equal(flat(page(tree).props.style).opacity, 0, "laid out but not shown: how many cards fit in a row is not known yet");
  assert.ok(find(tree, (node) => node.props?.testID === "score-hint"), "the hint line is already in its place");
  // 时间条第一帧就按窗口的宽画（不然编号那一行晚一帧才撑开），量到以后按量到的。
  assert.equal(stageTrack(tree).props.initialWidth, PHONE.width - 32);
  // 卡片排几列要知道两样：这一页有多大，标题到图例占了多少。只来了一样还不出。
  page(tree).props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
  assert.equal(flat(page(h.render()).props.style).opacity, 0);
  find(h.render(), (node) => node.props?.testID === "score-grid").props.onLayout({ nativeEvent: { layout: { x: 16, y: 300, width: 358, height: 0 } } });
  tree = h.render();
  assert.notEqual(flat(page(tree).props.style).opacity, 0);
  assert.equal(flat(find(tree, (node) => node.type === "Pressable" && find(node, (child) => child.props?.testID === "score-card-note-1")).props.style).width, 115, "three to a row");
});

// 盲审第十轮 1.17：iPhone SE 上标题、提示、编号、时间条、图例一直占着上半屏，卡片只在下半屏里滚。
test("score: scrolling the overview takes the title, the hint and the legend away and keeps the numbers and the time bar", () => {
  const h = harness(project());
  const page = () => find(openOverview(h), (node) => node.props?.testID === "score-overview");
  const children = [page().props.children].flat().filter(Boolean);
  const pinned = page().props.stickyHeaderIndices;
  assert.equal(pinned.length, 1);
  const has = (testID) => (node) => Boolean(find(node, (child) => child.props?.testID === testID));
  assert.ok(has("score-cast-1")(children[pinned[0]]), "the numbers stay in reach");
  assert.ok(find(children[pinned[0]], (node) => node.type === "FormationTrack"), "so does the time bar");
  const scrolling = children.filter((_, index) => index !== pinned[0]);
  for (const testID of ["score-summary", "score-hint", "score-grid"]) assert.ok(scrolling.some(has(testID)), `${testID} scrolls`);
  assert.ok(scrolling.some((node) => find(node, (child) => child.type === "FormationLegend")), "the legend scrolls");
  assert.ok(flat(find(children[pinned[0]], has("score-cast-1")).props.style).backgroundColor, "cards passing underneath do not show through");

  // 停在顶上的时间条还能左右拖：拖着的时候这一页不跟着上下滚。
  assert.equal(page().props.scrollEnabled, true);
  stageTrack(h.render()).props.onDragChange(true);
  assert.equal(page().props.scrollEnabled, false);
  stageTrack(h.render()).props.onDragChange(false);
  assert.equal(page().props.scrollEnabled, true);
});

// 盲审第十轮 2.25：英文版卡片上的换位说明切在「No. 5, 6 forward, No. 1…」，谁往后、谁上场正好没了。
test("score: an old position after loss of tracking cannot announce an entrance or exit", () => {
  const person = { id: 1, name: "1", x: 20, y: 50 };
  const held = { id: 2, name: "2", x: 70, y: 50, trackingState: "lost", identityConfidence: 0 };
  const h = harness(project({ choreography: { title: "A", formations: [
    { ...formation("a", 2, 20), dancers: [person] },
    { ...formation("b", 6, 60), isAIGenerated: true, isManuallyEdited: false, dancers: [person, held] },
    { ...formation("c", 10, 80), dancers: [person] },
    { ...formation("d", 14, 80), dancers: [person] },
    { ...formation("e", 18, 80), dancers: [person, { ...held, id: -1, unidentified: true, name: "?" }] },
    { ...formation("f", 22, 80), dancers: [person, { ...held, trackingState: "tracked", identityConfidence: 1 }] },
    { ...formation("g", 26, 80), dancers: [person] },
  ] } }));
  const tree = openOverview(h);
  const notes = labels(tree).filter(item => /^队形 [23]/.test(item));
  assert.equal(notes.length, 2);
  for (const label of notes) assert.doesNotMatch(label, /上场|下场/);
  find(tree, (node) => node.props?.testID === "score-cast-2").props.onPress();
  const focused = h.render();
  assert.equal(cardNote(focused, 2), "这时没认出来");
  assert.equal(cardNote(focused, 3), "这时没认出来");
  assert.equal(cardNote(focused, 4), "这时没认出来");
  assert.equal(cardNote(focused, 7).replaceAll("\u2060", ""), "下场", "after a clear sighting manual removal counts again");
  find(focused, (node) => node.type === "Pressable" && find(node, (child) => child.props?.testID === "score-card-note-4")).props.onPress();
  assert.equal(find(h.render(), node => node.type === "FormationMotionStage").props.focusUncertain, true);
});

test("score: the note under a card is written out in full, one clause to a line", () => {
  const cast = (rows) => rows.map(([id, x, y]) => ({ id, name: String(id), x, y }));
  const work = () => harness(project({ choreography: { title: "A", formations: [
    { ...formation("a", 2, 20), dancers: cast([[1, 20, 30], [2, 40, 30], [3, 60, 70], [4, 80, 70]]) },
    { ...formation("b", 6, 60), dancers: cast([[1, 20, 70], [2, 40, 70], [3, 60, 30], [4, 80, 30], [5, 50, 90]]) },
  ] } }));
  const card = (tree) => find(tree, (node) => node.type === "Pressable" && find(node, (child) => child.props?.testID === "score-card-note-2"));
  const lines = (tree) => all(find(tree, (node) => node.props?.testID === "score-card-note-2"), (node) => node.type === "Text");
  const zh = openOverview(work());
  // 折行时从编号后面断开，「往前」两个字之间不折（中间夹着一个看不见的连接符）。
  assert.deepEqual(lines(zh).map(text), ["1、2 号往\u2060前", "3、4 号往\u2060后", "5 号上\u2060场"]);
  assert.ok(lines(zh).every((line) => line.props.numberOfLines === undefined), "nothing is cut off");
  assert.match(card(zh).props.accessibilityLabel, /，1、2 号往前，3、4 号往后 · 5 号上场$/, "read out as one line, without the joiner");

  const h = work();
  h.load("src/i18n/tx.ts").setTxLocale("en");
  button(h.render(), "Overview").props.onPress();
  const en = h.render();
  assert.deepEqual(lines(en).map(text), ["No. 1, 2 forward", "No. 3, 4 back", "No. 5 enters"]);
  assert.match(card(en).props.accessibilityLabel, /No\. 1, 2 forward, No\. 3, 4 back · No\. 5 enters$/);
});

test("score: English card and screen reader each count arrivals and departures separately", () => {
  const cast = (ids) => ids.map(id => ({ id, name: id === 2 ? "JK" : String(id), x: id * 20, y: 50 }));
  const formations = [[1, 2], [1, 3, 4], [1, 2]].map((ids, i) => ({ ...formation(String(i + 1), 2 + 4 * i, 20), dancers: cast(ids) }));
  const h = harness(project({ choreography: { formations } }));
  h.load("src/i18n/tx.ts").setTxLocale("en");
  button(h.render(), "Overview").props.onPress();
  const en = h.render();
  for (const [index, on, off] of [[2, "No. 3, 4 enter", "JK leaves"], [3, "JK enters", "No. 3, 4 leave"]]) {
    assert.equal(cardNote(en, index), on + " | " + off);
    const label = labels(en).find(item => item?.startsWith("Formation " + index + ","));
    assert.ok(label?.endsWith(on + ", " + off), label);
  }
});

// 盲审第十轮 4.3：小屏上「…等 6 人下场」从词中间折开：「下」一行、「场」一行。
test("score: a clause about more than five people folds after the people too, never inside the word", () => {
  const eight = (y) => Array.from({ length: 8 }, (_, index) => ({ id: index + 1, name: String(index + 1), x: 10 + index * 10, y }));
  const h = harness(project({ choreography: { title: "A", formations: [{ ...formation("a", 2, 20), dancers: eight(50) }, { ...formation("b", 6, 60), dancers: eight(50).slice(6) }] } }));
  assert.equal(cardNote(openOverview(h), 2), "1、2 号等 6 人下\u2060场");
});

// 盲审第十轮 4.2、5.3：起名 JK 的人，圆点和上面那一排都只写 JK，卡片却写「2 号往后」，这一页上找不到谁是 2 号。
test("score: someone whose dot shows a short name goes by it in the notes; a longer name stays below the dot and the note keeps the number", () => {
  const named = (y, z) => [{ id: 1, name: "1", x: 20, y }, { id: 2, name: "JK", x: 40, y }, { id: 3, name: "大伟", x: 60, y: z }, { id: 4, name: "4", x: 80, y: z }];
  const h = harness(project({ choreography: { title: "A", formations: [{ ...formation("a", 2, 20), dancers: named(30, 50) }, { ...formation("b", 6, 60), dancers: named(50, 30) }, { ...formation("c", 10, 20), dancers: named(50, 30).slice(2) }] } }));
  const tree = openOverview(h);
  const dots = ["1", "2", "3", "4"].map((id) => text(find(tree, (node) => node.props?.testID === `score-cast-${id}`)).split(" | ")[0]);
  assert.deepEqual(dots, ["1", "JK", "3", "4"], "what the row of dots calls them");
  assert.equal(cardNote(tree, 3), "1 号、JK 下\u2060场", "folds before the verb, not inside it");
  assert.match(labels(tree).find((label) => /^队形 3/.test(label)), /，1 号、JK 下场$/, "read out the same way");
});

/** 一览按这么大的窗口排好：给页面和卡片从多高开始排。 */
const measureOverview = (h, { width, height }) => {
  find(h.render(), (node) => node.props?.testID === "score-overview").props.onLayout({ nativeEvent: { layout: { width, height } } });
  find(h.render(), (node) => node.props?.testID === "score-grid").props.onLayout({ nativeEvent: { layout: { x: 16, y: 300, width: width - 32, height: 0 } } });
  return h.render();
};

// 盲审第十轮 4.1：滑到底点编号 3 只看一个人，说明从三四行变成一行，整页变矮往下掉，手指下面换成了「去检查」，再点一下就离开了一览。
test("score: picking one person keeps every card as tall as it was, so nothing under the finger moves", () => {
  const window = { ...PHONE };
  const h = harness(project({ choreography: { formations: [formation("a", 2, 20), formation("b", 6, 60)] } }), {}, window);
  openOverview(h);
  measureOverview(h, { width: 390, height: 700 });
  const note = (index) => find(h.render(), (node) => node.props?.testID === `score-card-note-${index}`);
  const kept = () => [1, 2].map((index) => flat(note(index).props.style).minHeight);
  const pick = (testID) => find(h.render(), (node) => node.props?.testID === testID).props.onPress();
  const draw = (...heights) => heights.forEach((height, at) => note(at + 1).props.onLayout?.({ nativeEvent: { layout: { height } } }));
  assert.deepEqual(kept(), [undefined, undefined], "watching everyone: as tall as the words need");
  draw(16, 48);
  pick("score-cast-1");
  assert.deepEqual(kept(), [16, 48]);
  // 只看一个人时的一行不算数：换一个人、再回来，留的还是看全部时的高度。
  draw(16, 16);
  pick("score-cast-2");
  assert.deepEqual(kept(), [16, 48]);
  button(h.render(), "看全部").props.onPress();
  assert.deepEqual(kept(), [undefined, undefined]);
  pick("score-cast-1");
  assert.deepEqual(kept(), [16, 48]);

  // 转了屏，卡片宽窄变了：量过的不能再用；按新的宽度量过以后又留得住。
  Object.assign(window, { width: 844, height: 390 });
  measureOverview(h, { width: 844, height: 300 });
  assert.deepEqual(kept(), [undefined, undefined], "a height measured on narrower cards is not used");
  button(h.render(), "看全部").props.onPress();
  draw(15, 30);
  pick("score-cast-1");
  assert.deepEqual(kept(), [15, 30]);

  // 改了队形，那张卡的话变了：只有它的旧高度作废。
  h.choreo.choreography = { formations: [formation("a", 2, 20), { ...formation("b", 6, 60), dancers: dancers(20).map((dancer) => ({ ...dancer, y: 80 })) }] };
  assert.deepEqual(kept(), [15, undefined]);
});

// 盲审第十轮 4.5：滑到后面点第 18 个去看，回来又从第 1 个开始。
test("score: coming back from a card puts the overview back where it was, once and without a slide", () => {
  const window = { ...PHONE };
  const result = (processedAt) => ({ processedAt, expectedPeople: 2, applicationStatus: "applied", segments: [], frames: [] });
  const h = harness(project({ projectId: "p1", autoAnalysis: result("t1") }), {}, window);
  const moves = [];
  const page = () => {
    const node = find(h.render(), (child) => child.props?.testID === "score-overview");
    if (node) node.props.ref.current = { scrollTo: (to) => { moves.push(to); } };
    return node;
  };
  const shown = () => flat(page().props.style).opacity !== 0;
  const scrollTo = (y) => page().props.onScroll({ nativeEvent: { contentOffset: { y } } });
  const contentIs = (height) => page().props.onContentSizeChange(390, height);
  const away = () => { find(h.render(), (node) => node.type === "Pressable" && /^队形 2/.test(node.props.accessibilityLabel ?? "")).props.onPress(); assert.equal(page(), null); };
  const back = () => { button(h.render(), "一览").props.onPress(); h.render(); };

  // 第一次进来从顶上开始，不等谁。
  back();
  measureOverview(h, { width: 390, height: 700 });
  contentIs(1700);
  assert.ok(shown());
  assert.deepEqual(moves, []);

  scrollTo(640);
  away();
  back();
  assert.ok(!shown(), "not drawn at the top first");
  contentIs(1700);
  assert.deepEqual(moves, [{ y: 640, animated: false }]);
  assert.ok(shown());
  contentIs(1800);
  assert.equal(moves.length, 1, "only once: it does not pull the page back later");

  // 没有那么长了：到底为止，不留一截空白。
  away();
  back();
  contentIs(1100);
  assert.deepEqual(moves.at(-1), { y: 400, animated: false });

  // 在另一页转了屏，排法变了：从顶上开始。
  scrollTo(400);
  away();
  Object.assign(window, { width: 844, height: 390 });
  moves.length = 0;
  back();
  assert.ok(shown());
  contentIs(900);
  assert.deepEqual(moves, []);

  // 就在这一页换回了之前的识别结果：回到顶上；离开再回来也是顶上。换作品一样。
  for (const change of [() => { h.choreo.autoAnalysis = result("t2"); }, () => { h.choreo.projectId = "p2"; }]) {
    scrollTo(300);
    moves.length = 0;
    change();
    page();
    assert.deepEqual(moves, [{ y: 0, animated: false }]);
    away();
    back();
    assert.ok(shown());
    contentIs(1700);
    assert.equal(moves.length, 1);
  }
});

// 同一条：转完圈直接换了页，不知道是成功了还是跳错了。写在标题下面本来就有的那一行里，不多占一行。
test("score: opened by itself when recognition finishes, the line under the title says so once", () => {
  const line = (tree) => text(find(tree, (node) => node.props?.testID === "score-summary"));
  const pending = project({ videoInfo: video, videoStatus: "loaded" });
  pending.choreography.formations[1] = { ...pending.choreography.formations[1], needsReview: true };
  const h = harness(pending, { params: { tab: "overview", entry: "auto", done: "1" } });
  let tree = h.render();
  assert.equal(line(tree), "识别好了：2 个队形 · 0:30");
  assert.equal(find(tree, (node) => node.props?.testID === "score-summary").props.accessibilityLiveRegion, "polite");
  const order = all(tree, (node) => node.props?.testID === "score-summary" || node.props?.testID === "score-hint" || /待确认，去检查$/.test(node.props?.accessibilityLabel ?? ""))
    .map((node) => node.props.testID ?? node.props.accessibilityLabel);
  assert.deepEqual(order, ["score-summary", "1 个队形待确认，去检查", "score-hint"], "what is left to confirm follows straight after");
  // 看过一眼、走开再回来：不再说。
  button(tree, "跟视频看").props.onPress();
  button(h.render(), "一览").props.onPress();
  assert.equal(line(h.render()), "2 个队形 · 0:30");
  // 打开一支早就识别过的作品：不说。
  assert.equal(line(harness(pending, { params: { tab: "overview", entry: "auto" } }).render()), "2 个队形 · 0:30");
  // 去检查了几个再回来：也不再说。
  const checked = harness(pending, { params: { tab: "overview", entry: "auto", done: "1" } });
  checked.render();
  checked.blur();
  assert.equal(line(checked.render()), "2 个队形 · 0:30");
});

// 设计稿 2.2：去检查待确认的队形，过去就停在第一个待确认的队形上（检查编号页跟着视频时间走）。
test("score: going to check pending formations puts the playhead on the first one", () => {
  const pending = project();
  pending.choreography.formations[1] = { ...pending.choreography.formations[1], needsReview: true };
  const h = harness(pending);
  const tree = openOverview(h);
  button(tree, "1 个队形待确认，去检查").props.onPress();
  assert.equal(h.editor.currentTime, 6, "the second formation starts at 6s");
  assert.equal(h.routes.at(-1), "back");
});

// 2026-12-24 盲审第三轮：检查编号页写「1 个队形、1 段过渡需要你确认」，这里只写「1 个队形待确认」；只剩过渡时这里干脆不提。
// 两页数同一个数：待确认的队形，加上队形确认过、只差走到它的那段过渡的卡。
test("score: the pending line counts what the review page counts, transitions included", () => {
  const transition = (to, needsReview) => ({ fromFormationId: "a", toFormationId: to, startTime: 4, endTime: 6, needsReview });
  const both = project({ formationTransitions: [transition("b", true)] });
  both.choreography.formations[0] = { ...both.choreography.formations[0], needsReview: true };
  assert.ok(button(openOverview(harness(both)), "1 个队形、1 段过渡待确认，去检查"));

  // 走向待确认队形的过渡跟着那个队形一起确认，不另算。
  const together = project({ formationTransitions: [transition("b", true)] });
  together.choreography.formations[1] = { ...together.choreography.formations[1], needsReview: true };
  assert.ok(button(openOverview(harness(together)), "1 个队形待确认，去检查"));

  // 队形都确认了，只剩一段过渡：以前这一行不出现。点了以后停在那段过渡走到的队形上。
  const h = harness(project({ formationTransitions: [transition("b", true)] }));
  button(openOverview(h), "1 段过渡待确认，去检查").props.onPress();
  assert.equal(h.editor.currentTime, 6, "the formation the pending transition leads to starts at 6s");
  assert.equal(h.routes.at(-1), "back");

  const none = openOverview(harness(project({ formationTransitions: [transition("b", false)] })));
  assert.doesNotMatch(text(none), /待确认/);
});

// 盲审第十轮 1.13、4.15：写着「1 段过渡待确认」，时间条和卡片上都没标是哪一段。时间条怎么画见 stageLabels.test.mjs。
test("score: the transition waiting to be confirmed is marked on the bar, in the legend, on the card it leads to and in the notes", () => {
  const transition = (from, to, needsReview) => ({ fromFormationId: from, toFormationId: to, startTime: 4, endTime: 6, needsReview });
  const three = (transitions, review = []) => project({ formationTransitions: transitions,
    choreography: { formations: [formation("a", 2, 20), formation("b", 6, 60), formation("c", 10, 20)].map((item) => ({ ...item, needsReview: review.includes(item.formationId) })) } });
  const card = (tree, index) => find(tree, (node) => node.type === "Pressable" && find(node, (child) => child.props?.testID === `score-card-note-${index}`));
  const notes = (tree, index) => all(find(tree, (node) => node.props?.testID === `score-card-note-${index}`), (node) => node.type === "Text");
  const marked = (tree, index) => notes(tree, index).some((line) => /\u00a0\?$/.test(text(line)));
  const h = harness(three([transition("a", "b", false), transition("b", "c", true)]));
  assert.deepEqual([...stageTrack(h.render()).props.pendingMoves], ["c"], "the watch tab's bar too");
  let tree = openOverview(h);
  assert.deepEqual([...stageTrack(tree).props.pendingMoves], ["c"]);
  assert.deepEqual([...find(tree, (node) => node.type === "FormationLegend").props.pendingMoves], ["c"]);
  const { STUDIO_COLORS } = h.load("src/constants/theme.ts");
  assert.ok(marked(tree, 3));
  assert.match(text(notes(tree, 3).at(-1)), /\u00a0\?$/, "at the very end of the note, never on a line by itself");
  assert.ok(notes(tree, 3).every((line) => line.props.numberOfLines === undefined), "a long note wraps, so the mark is never cut off");
  assert.ok(notes(tree, 3).every((line) => flat(line.props.style).color === STUDIO_COLORS.warning), "yellow like the stretch on the bar");
  assert.equal(marked(tree, 2), false);
  assert.ok(notes(tree, 2).every((line) => flat(line.props.style).color === STUDIO_COLORS.accent));
  assert.match(card(tree, 3).props.accessibilityLabel, /，过渡待确认$/);
  assert.doesNotMatch(card(tree, 2).props.accessibilityLabel, /待确认/);
  button(tree, "更多").props.onPress();
  button(h.render(), "看说明").props.onPress();
  const help = text(find(h.render(), (node) => node.type === "Modal"));
  assert.match(help, /换位说明后面的「\?」：走到这个队形的那段过渡还等你确认。/);
  assert.match(help, /黄色细线：这段过渡还等你确认。/);

  // 标出来的和上面那行字数的是同一些：走到待确认队形的过渡跟着队形一起确认，不另标（识别出来的过渡常常每段都待确认）。
  const mixed = harness(three([transition("a", "b", true), transition("b", "c", true)], ["b"]));
  tree = openOverview(mixed);
  assert.ok(button(tree, "1 个队形、1 段过渡待确认，去检查"));
  assert.deepEqual([...stageTrack(tree).props.pendingMoves], ["c"]);
  assert.equal(marked(tree, 2), false);

  // 都确认了：哪里都不标，说明里也不讲。
  const done = harness(three([transition("a", "b", false), transition("b", "c", false)]));
  tree = openOverview(done);
  assert.equal(stageTrack(tree).props.pendingMoves.size, 0);
  assert.equal(marked(tree, 3), false);
  button(tree, "更多").props.onPress();
  button(done.render(), "看说明").props.onPress();
  assert.doesNotMatch(text(find(done.render(), (node) => node.type === "Modal")), /黄色细线|换位说明后面/);
});

// 审查 41-1a 建议 1：从作品库打开时可能直接落到这一页，看的是还没换上的新识别结果就要说清楚。
test("score: a new result that has not replaced the formations yet says so and offers no editing", () => {
  const preview = { processedAt: "p", expectedPeople: 2, applicationStatus: "preview", formations: [formation("n", 1, 30)], segments: [], frames: [],
    identity: { colourCues: true, precheck: { S: 0.01, C: 0, U: 0, X: 0, comparablePairs: 12, tier: "poor" } } };
  const h = harness(project({ reviewSource: "preview", analysisPreview: preview }));
  const tree = openOverview(h);
  const notice = find(tree, (node) => node.props?.testID === "score-preview-notice");
  assert.match(text(notice), /还没换上/);
  assert.equal(find(tree, (node) => node.props?.testID === "score-tier-notice"), null, "one notice at a time");
  button(notice, "去检查").props.onPress();
  assert.equal(h.routes.at(-1), "back");
  assert.equal(find(openOverview(harness(project())), (node) => node.props?.testID === "score-preview-notice"), null);
});

// 审查 41-1a 建议 6：这一页在编辑器下面一直挂着，只看的那个人被去掉以后要回到看全部。
test("score: following a dancer who is then removed from the piece goes back to showing everyone", () => {
  const h = harness(project());
  let tree = openOverview(h);
  find(tree, (node) => node.props?.testID === "score-cast-1").props.onPress();
  tree = h.render();
  assert.match(cardNote(tree, 1), /^上场：/);
  const only2 = (item) => ({ ...item, dancers: item.dancers.filter((dancer) => dancer.id === 2) });
  h.choreo.choreography = { formations: h.choreo.choreography.formations.map(only2) };
  h.render();
  tree = h.render();
  assert.equal(cardNote(tree, 1), "开场", "no card is stuck on a dancer who is gone");
  assert.ok(all(tree, (node) => node.type === "MiniFormationStage").every((node) => node.props.focusId === null));
});

// 主人 2026-12-05 定：自动打开的编排谱（作品库打开已有队形的作品、第一次识别完），返回键直接回作品库；
// 存盘和收尾交给压在下面的向导页。从检查编号页点进来的照旧回检查编号页，「检查编号」「去检查」也照旧。
test("score: back goes straight to the library when the score opened by itself, and to checking numbers otherwise", () => {
  // 带视频识别出来的作品才有「检查编号」（手工作品没有，见下面单独的测试）。
  const auto = harness(project({ videoInfo: video, videoStatus: "loaded" }), { params: { tab: "overview", entry: "auto" } });
  let left = 0;
  const release = auto.load("src/state/pendingFormationOpen.ts").setWizardLeaveHandler(() => { left += 1; });
  button(auto.render(), "返回").props.onPress();
  assert.equal(left, 1, "the wizard underneath is asked to leave for the library");
  assert.deepEqual(auto.routes, [], "this page does not navigate by itself");
  button(auto.render(), "更多").props.onPress();
  button(find(auto.render(), (node) => node.props?.testID === "score-menu"), "检查编号").props.onPress();
  assert.equal(auto.routes.at(-1), "back", "checking numbers is still one step back");
  assert.equal(left, 1);
  release();
  button(auto.render(), "返回").props.onPress();
  assert.equal(auto.routes.at(-1), "back", "no wizard underneath: plain back");

  const manual = harness(project(), { params: { tab: "overview" } });
  let other = 0;
  const releaseOther = manual.load("src/state/pendingFormationOpen.ts").setWizardLeaveHandler(() => { other += 1; });
  button(manual.render(), "返回").props.onPress();
  assert.equal(other, 0, "opened from checking numbers: back returns there");
  assert.equal(manual.routes.at(-1), "back");
  releaseOther();
});

// 主人 2026-12-25 定：返回回到来的那一页（盲审第六轮 4.26）。这一页是自动打开的，从它去检查编号是往里走了一层：
// 留一个记号说是从哪个页签去的，检查编号页的返回键照它回来（那一半见 tests/backToWhereYouCameFrom.test.mjs）。
// 这一页是从检查编号页点进来的就不留：那时回检查编号页本来就是「返回」，留了两页会互相指着回不到首页。
test("score: going to check numbers from a score that opened by itself leaves a note of the tab to come back to", () => {
  const withVideo = project({ videoInfo: video, videoStatus: "loaded" });
  const viaMenu = (h) => {
    button(h.render(), "更多").props.onPress();
    button(find(h.render(), (node) => node.props?.testID === "score-menu"), "检查编号").props.onPress();
  };
  const auto = harness(withVideo, { params: { tab: "overview", entry: "auto" } });
  const origin = auto.load("src/state/pendingFormationOpen.ts");
  viaMenu(auto);
  assert.equal(auto.routes.at(-1), "back");
  assert.equal(origin.takeReviewOrigin(), "overview");
  assert.equal(origin.takeReviewOrigin(), null, "taken once");

  const watching = harness(withVideo, { params: { tab: "sync", entry: "auto" } });
  viaMenu(watching);
  assert.equal(watching.load("src/state/pendingFormationOpen.ts").takeReviewOrigin(), "sync");

  const fromReview = harness(withVideo, { params: { tab: "overview" } });
  viaMenu(fromReview);
  assert.equal(fromReview.routes.at(-1), "back");
  assert.equal(fromReview.load("src/state/pendingFormationOpen.ts").takeReviewOrigin(), null, "opened from checking numbers: going there is just back");

  // 「重新识别」也是从这一页往里走：视频页的返回键同样回来。
  const again = harness(withVideo, { params: { tab: "overview", entry: "auto" } });
  button(again.render(), "更多").props.onPress();
  button(find(again.render(), (node) => node.props?.testID === "score-menu"), "重新识别").props.onPress();
  const handover = again.load("src/state/pendingFormationOpen.ts");
  assert.equal(handover.takePendingWizardAction(), "prepare-video");
  assert.equal(handover.takeReviewOrigin(), "overview");
});

// 审查 41-1a 建议 10：网页版刷新后直接落在这一页，没有上一页可回时退到向导页。
test("score: leaving with nothing underneath goes to the wizard instead of doing nothing", () => {
  const h = harness(project(), { noBack: true });
  button(h.render(), "返回").props.onPress();
  assert.deepEqual(h.routes.at(-1), { replace: "/editor" });
});

test("score: a video that is likely to be recognised badly says so once, and points at checking numbers", () => {
  const run = { processedAt: "t1", expectedPeople: 2, applicationStatus: "applied", segments: [], frames: [],
    identity: { colourCues: true, precheck: { S: 0.01, C: 0, U: 0, X: 0, comparablePairs: 12, tier: "poor" } } };
  const h = harness(project({ autoAnalysis: run }));
  let tree = openOverview(h);
  const notice = find(tree, (node) => node.props?.testID === "score-tier-notice");
  assert.ok(notice);
  assert.match(text(notice), /这段视频可能认不太准/);
  assert.doesNotMatch(text(notice), /待确认/, "nothing is waiting");
  button(notice, "知道了").props.onPress();
  tree = h.render();
  assert.equal(find(tree, (node) => node.props?.testID === "score-tier-notice"), null);

  // 盲审第十轮 4.4：首页写着「1 个队形待确认」，点进来只有这条提醒，没有数，要点「知道了」才看得到。
  const pending = project({ autoAnalysis: run });
  pending.choreography.formations[1] = { ...pending.choreography.formations[1], needsReview: true };
  const waiting = harness(pending);
  assert.match(text(find(openOverview(waiting), (node) => node.props?.testID === "score-tier-notice")), /可能认不太准.* \| 1 个队形待确认 \| 去检查 \| 知道了$/);
  button(waiting.render(), "知道了").props.onPress();
  assert.ok(button(waiting.render(), "1 个队形待确认，去检查"), "the same words stay once the notice is gone");

  const good = harness(project({ autoAnalysis: { ...run, identity: { ...run.identity, precheck: { ...run.identity.precheck, S: 0.9, tier: "good" } } } }));
  assert.equal(find(openOverview(good), (node) => node.props?.testID === "score-tier-notice"), null);
});

test("sharing a pending rename does not follow the user to another page or a different project", async () => {
  for (const leave of ["blur", "reopen", "switch"]) {
    const state = project({ projectId: "first", sourceRevision: 4 });
    const h = harness(state);
    button(openOverview(h), "修改作品名称").props.onPress();
    find(h.render(), node => node.type === "TextInput" && node.props.accessibilityLabel === "作品名称").props.onChangeText("新作品名");
    button(h.render(), "更多").props.onPress();
    button(h.render(), "分享项目副本（.dance）").props.onPress();
    assert.equal(h.actions.at(-1).type, "RENAME_PROJECT");
    if (leave === "blur") { h.blur(); h.focus(); }
    else {
      if (leave === "reopen") state.sourceRevision++;
      else state.projectId = "second";
      h.render();
    }
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(!h.actions.includes("export"), leave);
  }
});

// 盲审第七轮 2.16 / 4.4：手工作品改名和分享只在「导入视频」那一页里有。
test("the piece can be renamed and shared from the overview, manual pieces included", async () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const h = harness(project({ choreography: { title: "未命名编舞", formations: project().choreography.formations } }));
  let tree = openOverview(h);
  button(tree, "修改作品名称").props.onPress();
  const input = () => find(h.render(), (node) => node.type === "TextInput" && node.props.accessibilityLabel === "作品名称");
  assert.equal(input().props.value, "未命名编舞");
  input().props.onChangeText("年会开场");
  input().props.onSubmitEditing();
  assert.deepEqual(h.actions, [{ type: "RENAME_PROJECT", payload: "年会开场" }]);
  assert.equal(input(), null);

  button(h.render(), "修改作品名称").props.onPress();
  input().props.onChangeText("写了一半就返回");
  button(h.render(), "返回").props.onPress();
  assert.deepEqual(h.actions.at(-1), { type: "RENAME_PROJECT", payload: "写了一半就返回" }, "leaving keeps what was typed");
  await tick();

  button(h.render(), "更多").props.onPress();
  button(h.render(), "分享项目副本（.dance）").props.onPress();
  assert.equal(h.actions.at(-1), "export");
  // 名字还在框里就点分享：先存，分享出去的是新名字。
  button(h.render(), "修改作品名称").props.onPress();
  input().props.onChangeText("分享前改的");
  button(h.render(), "更多").props.onPress();
  button(h.render(), "分享项目副本（.dance）").props.onPress();
  assert.deepEqual(h.actions.at(-1), { type: "RENAME_PROJECT", payload: "分享前改的" });
  await tick();
  assert.equal(h.actions.at(-1), "export");
  tree = h.render();
  assert.equal(find(tree, (node) => node.props?.testID === "score-menu"), null, "the menu closes");
});

// 盲审第九轮 4.50：在「跟视频看」点「改作品名」被带到一览，改完也不回来，还得自己找回刚才那一刻。
test("renaming from the … menu happens in place: same tab, same moment, and the music stops while typing", () => {
  const formations = project().choreography.formations;
  const h = harness(project({ choreography: { title: "未命名编舞", formations }, videoInfo: video, videoStatus: "loaded" }), { currentTime: 6.4, isPlaying: true });
  const input = () => find(h.render(), (node) => node.type === "TextInput" && node.props.accessibilityLabel === "作品名称");
  const onWatchTab = () => find(h.render(), (node) => node.props?.accessibilityRole === "tab" && node.props.accessibilityLabel === "跟视频看").props.accessibilityState.selected;
  const open = () => { button(h.render(), "更多").props.onPress(); button(h.render(), "改作品名").props.onPress(); };
  open();
  assert.equal(h.editor.isPlaying, false, "typing with the music on is no use to anybody");
  assert.ok(find(h.render(), (node) => node.type === "Modal"), "in a sheet over the page");
  assert.equal(find(h.render(), (node) => node.props?.testID === "score-menu"), null, "the menu is out of the way");
  assert.equal(input().props.value, "未命名编舞");
  // 空名字存不了；取消什么都不改。
  input().props.onChangeText("  ");
  assert.equal(button(h.render(), "保存名称").props.disabled, true);
  button(h.render(), "取消改名").props.onPress();
  assert.equal(input(), null);
  open();
  assert.equal(input().props.value, "未命名编舞", "what was typed and cancelled is not there next time");
  button(h.render(), "保存名称").props.onPress();
  assert.deepEqual(h.actions, [], "nothing changed: the default name does not become a name somebody chose");
  open();
  input().props.onChangeText(" 年会开场 ");
  button(h.render(), "保存名称").props.onPress();
  assert.deepEqual(h.actions, [{ type: "RENAME_PROJECT", payload: "年会开场" }]);
  assert.equal(input(), null, "the sheet is gone");
  assert.equal(onWatchTab(), true, "still on the tab it was opened on");
  assert.equal(stageTrack(h.render()).props.time, 6.4, "still at the same moment");
  // 一览里从菜单改也一样在原地；点标题就地改照旧（上面那条测试）。
  openOverview(h);
  open();
  assert.ok(find(h.render(), (node) => node.type === "Modal"));
  assert.equal(onWatchTab(), false);
});

// 盲审第九轮 1.15、3.13：改过站位的队形，视频里的人和图上的圆点对不上，中间那条却还写着「视频和队形一起走」。
test("where somebody changed the positions, the link bar says the stage follows the edit; elsewhere it says what it always did", () => {
  const LINKED = "已联动：视频和队形一起走", EDITED = "已联动：这一段你改过，照你改的画";
  const seen = (id, time, x) => ({ ...formation(id, time, x), isManuallyEdited: false, dancers: dancers(x).map((d) => ({ ...d, trackId: `dancer-${d.id}` })) });
  const recognised = [seen("a", 2, 20), seen("b", 10, 60), seen("c", 18, 30)];
  const segments = recognised.map((f) => ({ linkedFormationId: f.formationId, startTime: f.videoTime - 1, endTime: f.videoTime + 3 }));
  const run = { formations: recognised, segments, frames: [], sampleFps: 10, formationTransitions: [] };
  const at = (formations, time, extra = {}, editor = {}) => {
    const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations }, ...extra }), { currentTime: time, ...editor });
    const bar = find(h.render(), (node) => node.type === "Pressable" && node.props.accessibilityRole === "switch" && /已联动|已拆开/.test(node.props.accessibilityLabel));
    return { words: bar && text(bar).split(" | ")[0], hint: bar?.props.accessibilityHint, bar };
  };
  const [a, b, c] = recognised;
  const said = (formations, time) => at(formations, time).words;
  const edited = (patch) => [a, { ...b, isManuallyEdited: true, ...patch }, c];

  assert.equal(said(recognised, 10), LINKED);
  const moved = edited({ dancers: b.dancers.map((d) => d.id === 1 ? { ...d, x: 30 } : d) });
  assert.equal(said(moved, 10), EDITED, "holding the edited formation");
  assert.equal(said(moved, 8.5), EDITED, "walking into it");
  assert.equal(said(moved, 15.5), EDITED, "walking out of it");
  assert.equal(said(moved, 3), LINKED, "another formation nobody touched");
  assert.equal(said(moved, 18.5), LINKED);
  // 读屏也听得到；高度靠同一行字撑着，不多出一行。
  assert.equal(at(moved, 10).hint, EDITED);
  assert.equal(at(moved, 3).hint, undefined);
  const height = (time) => at(moved, time).bar.props.style.flat().filter(Boolean).find((s) => s.minHeight)?.minHeight;
  assert.equal(height(10), height(3));

  assert.equal(said(edited({ name: "开场" }), 10), LINKED, "only renamed");
  assert.equal(said(edited({ needsReview: false }), 10), LINKED, "only confirmed");
  const [one, two] = b.dancers;
  assert.equal(said(edited({ dancers: [{ ...one, id: 2, name: "2" }, { ...two, id: 1, name: "1" }] }), 10), LINKED, "numbers corrected: the tags on the video changed with them");
  assert.equal(said(edited({ dancers: [{ ...one, x: two.x, y: two.y }, { ...two, x: one.x, y: one.y }] }), 10), EDITED, "two people changed places in this formation only");
  assert.equal(said(edited({ dancers: [one] }), 10), EDITED, "somebody taken out");
  assert.equal(said([a, b, { ...formation("mine", 14, 50) }, c], 14.1), EDITED, "a formation the user added");
  assert.equal(said([a, { ...b, isManuallyEdited: true, startTime: 9, endTime: 16 }, c], 15), EDITED, "held longer than in the video");
  assert.equal(said([a, { ...b, isManuallyEdited: true, startTime: 9, endTime: 16 }, c], 11), LINKED, "the seconds it was held in the video anyway");

  // 视频放完以后只有队形，没有东西可以对；手工作品、拆开播放、视频放不了时也不说。
  const late = [a, b, c, { ...formation("late", 40, 50) }];
  assert.equal(said(late, 40.5), LINKED);
  assert.equal(at([formation("x", 2, 20), formation("y", 6, 60)], 2, { autoAnalysis: null }).words, LINKED);
  const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations: moved } }), { currentTime: 10 });
  button(h.render(), "已联动，点一下拆开").props.onPress();
  assert.match(text(h.render()), /已拆开：各播各的/);
});

// 盲审第七轮 4.3：改队形页的「播放队形」过来的。
test("opened from the editor to see the walk: it plays from the given moment, and editing goes back down to that editor", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const h = harness(project(), { params: { tab: "sync", from: "editor" } });
  const hand = h.load("src/state/pendingFormationOpen.ts");
  hand.setPendingPlayFrom(3.5);
  h.render();
  let tree = h.render();
  assert.equal(stageTrack(tree).props.time, 3.5);
  assert.ok(button(tree, "暂停"), "already playing");
  assert.equal(hand.takePendingPlayFrom(), null, "taken once");
  button(tree, "改这个队形").props.onPress();
  assert.equal(h.routes.at(-1), "back", "no second editor on top of the first: the two would fight over the selected formation");
  assert.equal(hand.takePendingEditTarget(), "a");
  assert.deepEqual(h.actions, []);
  // 「导入视频」要到向导页：中间那一页改队形一起收掉。
  button(h.render(), "更多").props.onPress();
  button(h.render(), "导入视频").props.onPress();
  assert.deepEqual(h.routes.at(-1), { dismissTo: "/editor" });
  assert.equal(hand.takePendingWizardAction(), "prepare-video");
  assert.equal(hand.takeReviewOrigin(), "sync");
});

test("a new name typed in the overview is in the piece before the page below saves it and leaves", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(project(), { params: { entry: "auto" } });
  const left = [];
  h.load("src/state/pendingFormationOpen.ts").setWizardLeaveHandler(() => left.push(h.actions.length));
  let tree = openOverview(h);
  button(tree, "修改作品名称").props.onPress();
  find(h.render(), (node) => node.type === "TextInput" && node.props.accessibilityLabel === "作品名称").props.onChangeText("年会开场");
  tree = h.render();
  button(tree, "返回").props.onPress();
  button(tree, "返回").props.onPress();
  assert.deepEqual(h.actions, [{ type: "RENAME_PROJECT", payload: "年会开场" }]);
  assert.deepEqual(left, [], "one tick later: the page below saves what it last rendered with");
  t.mock.timers.tick(1);
  assert.deepEqual(left, [1], "and only once");
  button(h.render(), "返回").props.onPress();
  assert.deepEqual(left, [1, 1], "nothing typed: at once");
});

test("检查编号 while the stage runs on its own time: the review page is told that moment", () => {
  const h = harness(project({ videoInfo: null, videoStatus: "error", autoAnalysis: { frames: [], segments: [] } }), { editor: { currentTime: 1 } });
  h.render();
  const card = (tree) => find(tree, (node) => node.type === "FormationMotionStage")?.props.time;
  button(h.render(), "下一个队形").props.onPress();
  const shown = card(h.render());
  assert.ok(shown > 1.5, String(shown));
  button(h.render(), "更多").props.onPress();
  button(h.render(), "检查编号").props.onPress();
  assert.equal(h.editor.currentTime, shown);
});

test("only the person being followed gets a next step; watching everyone stays uncluttered", () => {
  const h = harness(project());
  const stage = () => find(h.render(), (node) => node.type === "FormationMotionStage").props;
  button(h.render(), "下一个队形").props.onPress();
  assert.equal(stage().moment.phase, "hold");
  assert.equal(stage().nextStep, null);
  stage().onFocus(1);
  assert.ok(["move", "stay"].includes(stage().nextStep?.kind), JSON.stringify(stage().nextStep));
});

// 第十轮复查 2.1：视频作品按「直线走位」看，大家一起动身只是画成这样，不能写成准确到零点几秒的时刻。
test("a piece recognised from a video seen with Straight paths gives the start as 'about'; a hand-made one keeps the exact time", () => {
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1080, height: 1920 }, persons: [] });
  const run = { formations: [], segments: [{ linkedFormationId: "a", startTime: 1, endTime: 4.2 }, { linkedFormationId: "b", startTime: 6, endTime: 8 }], frames: [frame(0), frame(0.1)], sampleFps: 10, formationTransitions: [] };
  const said = (state, flags) => {
    const h = harness(project(state), { currentTime: 2.5, flags });
    find(h.render(), (node) => node.type === "FormationMotionStage").props.onFocus(1);
    return h.load("src/text/nextStepText.ts").nextStepText(find(h.render(), (node) => node.type === "FormationMotionStage").props.nextStep, "1 号");
  };
  assert.equal(said({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run }, { straight: true }), "约 0:04 走");
  assert.equal(said({}), "0:04.0 走");
});

// 标准队形照真实大小画以后（主人 2026-12-25）：站得挤的作品，小图缩成一团，看不出是什么队形、从哪来。
// 盲审第九轮 2.3：把一个人拖到台边，没动过的别的队形的小图也跟着缩成一团。
// 规矩改了：整个作品一个档（只看最近两人有多近），「不出画」由每张小图自己收，所以不再是「一个倍数管全部」。
test("overview: a tightly packed work is enlarged by one step; editing one formation leaves the other pictures alone; the stage keeps the real size", () => {
  const row = (gap, y = 50) => [0, 1, 2, 3].map((i) => ({ id: i + 1, name: String(i + 1), x: 50 + (i - 1.5) * gap, y }));
  const formations = [row(8), row(12, 60)].map((dancers, index) => ({ ...formation(index ? "b" : "a", 2 + index * 6, 20), dancers }));
  const h = harness(project({ choreography: { formations } }));
  button(h.render(), "一览").props.onPress();
  const tree = h.render();
  const minis = all(tree, (node) => node.type === "MiniFormationStage");
  assert.equal(new Set(minis.map((node) => node.props.zoom)).size, 1, "both fit: the same size, so which formation is wider can still be read");
  assert.ok(minis[0].props.zoom > 1.3, String(minis[0].props.zoom));
  assert.deepEqual(minis[0].props.dancers.map((dancer) => dancer.x), row(8).map((dancer) => dancer.x), "the positions themselves are not touched");

  const { cardZoom, thumbnailZoom, zoomedSpots } = h.load("src/components/stageMarks.ts");
  // 把一个人拖到最左边：只有这张小图变，别的一点不动。
  const three = [row(8), row(12, 60), row(9, 40)];
  const zooms = (list) => {
    const page = harness(project({ choreography: { formations: list.map((dancers, index) => ({ ...formation("abc"[index], 2 + index * 6, 20), dancers })) } }));
    return all(openOverview(page), (node) => node.type === "MiniFormationStage").map((node) => node.props.zoom);
  };
  const before = zooms(three);
  const after = zooms([three[0].map((d) => d.id === 1 ? { ...d, x: 2 } : d), three[1], three[2]]);
  assert.deepEqual(after.slice(1), before.slice(1), "untouched formations keep their size");
  assert.ok(after[0] < 1, `the edited one shrinks on its own until the person at the edge is in the picture, got ${after[0]}`);
  // 站在侧幕、台口（0 和 100）的人整个在画里：圆点半径 6。
  const edge = [{ x: 0, y: 50 }, { x: 100, y: 100 }, { x: 50, y: 0 }];
  for (const spot of zoomedSpots(edge, cardZoom(edge, 1))) assert.ok([spot.x, spot.y].every((at) => at >= 6 && at <= 94), JSON.stringify(spot));
  assert.equal(thumbnailZoom([row(20), row(24)]), 1, "a work that is spread out stays as it is");
  assert.equal(thumbnailZoom([]), 1);
  assert.equal(thumbnailZoom([[{ x: 50, y: 50 }]]), 1);
  // 只有一个队形里两个人叠着：不因为他们把整个作品撑大。
  const stacked = [...row(20).slice(0, 3), { x: 20, y: 50.5 }];
  assert.equal(thumbnailZoom([row(20), stacked, row(20)]), 1);
  // 挪一个人只会让中位数动一点点，不换档。
  assert.equal(thumbnailZoom([row(8), row(8.6), row(9)]), thumbnailZoom([row(8), row(8.6), row(10)]));
  // 再挤也不放到出画：最远的人离正中不超过 40。
  const crowded = [Array.from({ length: 12 }, (_, i) => ({ x: 50 + (i - 5.5) * 4, y: 50 }))];
  const farthest = Math.max(...zoomedSpots(crowded[0], cardZoom(crowded[0], thumbnailZoom(crowded))).map((spot) => Math.abs(spot.x - 50)));
  assert.ok(farthest > 22 && farthest <= 40, String(farthest));
});

// 盲审第八轮 1.17 / 2.14：检查页的视频上每个人都带编号，「跟视频看」一个也没有，对不上下面的圆点。
test("watch tab: everyone in the video carries their number, the followed person's stands out, and it follows the video's own time", () => {
  const tracked = (id, time, x, swap = false) => ({ ...formation(id, time, x), dancers: dancers(x).map((d) => ({ ...d, trackId: `dancer-${swap ? 3 - d.id : d.id}` })) });
  const person = (id, x) => ({ trackId: `dancer-${id}`, trackingState: "tracked", identityConfidence: 1, confidence: 0.9, keypoints: [], bbox: { x1: x - 50, y1: 200, x2: x + 50, y2: 900 }, footPoint: { x, y: 900 }, needsReview: false });
  const frames = Array.from({ length: 101 }, (_, k) => ({ timestamp: k / 10, imageSize: { width: 1000, height: 1000 }, persons: [person(1, 200 + k), person(2, 800)], needsReview: false }));
  const run = { formations: [], segments: [], frames, sampleFps: 10, formationTransitions: [] };
  const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: run, choreography: { formations: [tracked("a", 2, 20), tracked("b", 6, 60, true)] } }), { currentTime: 3 });
  const shown = () => find(h.render(), (node) => node.type === "VideoPanel").props.reviewLabels.map((label) => [label.dancerId, Math.round(label.normalizedX * 1000), label.highlighted === true]);
  assert.deepEqual(shown(), [[1, 230, false], [2, 800, false]]);
  find(h.render(), (node) => node.type === "FormationMotionStage").props.onFocus(2);
  assert.deepEqual(shown(), [[1, 230, false], [2, 800, true]]);
  h.editor.currentTime = 7;
  assert.deepEqual(shown(), [[1, 800, false], [2, 270, true]], "numbers come from the formation at that moment, as on the review page");

  // 拆开播放：视频停在 0:07，舞台自己走去别处，视频上的编号还是视频这一刻的。
  button(h.render(), "已联动，点一下拆开").props.onPress();
  button(h.render(), "上一个队形").props.onPress();
  assert.deepEqual(shown(), [[1, 800, false], [2, 270, true]]);

  assert.deepEqual(find(harness(project({ videoInfo: video, videoStatus: "loaded" })).render(), (node) => node.type === "VideoPanel").props.reviewLabels, [], "nothing recognised: no numbers");
});

// 盲审第八轮 2.15 / 3.7 / 4.12：给舞者起了名字，一览里只有编号，舞者不知道自己是几号。
test("overview: names are written under the numbers people pick from, and the line under the title says who is being followed", () => {
  const named = (item) => ({ ...item, dancers: item.dancers.map((dancer) => dancer.id === 2 ? { ...dancer, name: "欧阳子涵一二" + "三" } : dancer) });
  const h = harness(project({ choreography: { formations: project().choreography.formations.map(named) } }));
  let tree = openOverview(h);
  const chip = (id) => find(tree, (node) => node.props?.testID === `score-cast-${id}`);
  const summary = () => text(find(tree, (node) => node.props?.testID === "score-summary"));
  assert.equal(text(chip(2)), "2 | 欧阳子涵一二三", "in full, not cut to five characters as on the stage");
  assert.equal(chip(2).props.accessibilityLabel, "只看 2 号 欧阳子涵一二三");
  assert.equal(text(chip(1)), "1", "nobody named 1: just the number, once");
  assert.equal(chip(1).props.accessibilityLabel, "只看 1 号");
  assert.equal(summary(), "2 个队形 · 0:07");
  chip(2).props.onPress();
  tree = h.render();
  assert.equal(summary(), "欧阳子涵一二三（2 号）的走位 · 2 个队形 · 0:07");
  chip(1).props.onPress();
  tree = h.render();
  assert.equal(summary(), "1 号的走位 · 2 个队形 · 0:07");
});

// 盲审第十轮 1.20：「全部」选着的时候 1 到 6 号也都是实心蓝，看不出选的是哪个。
test("overview: only the chosen button is filled; the others are outlined in the colour the dancer has on the stage", () => {
  const coloured = (item) => ({ ...item, dancers: item.dancers.map((dancer) => dancer.id === 2 ? { ...dancer, color: "#F2C94C" } : dancer) });
  const h = harness(project({ choreography: { formations: project().choreography.formations.map(coloured) } }));
  const flat = (node) => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
  const dot = (tree, id) => flat(find(find(tree, (node) => node.props?.testID === `score-cast-${id}`), (node) => node.type === "View"));
  const everyone = (tree) => flat(button(tree, "看全部"));
  let tree = openOverview(h);
  assert.ok(everyone(tree).backgroundColor);
  assert.deepEqual([dot(tree, 1).backgroundColor, dot(tree, 2).backgroundColor], [undefined, undefined], "「全部」 is the only filled one");
  assert.deepEqual([dot(tree, 1).borderColor, dot(tree, 2).borderColor], ["#1F6FD6", "#F2C94C"]);
  find(tree, (node) => node.props?.testID === "score-cast-2").props.onPress();
  tree = h.render();
  assert.equal(everyone(tree).backgroundColor, undefined);
  assert.equal(dot(tree, 2).backgroundColor, "#F2C94C", "filled with his own colour, like his dot on the cards");
  assert.deepEqual([dot(tree, 1).backgroundColor, dot(tree, 1).borderColor], [undefined, "#1F6FD6"], "the others keep their colour too");
});

// 第八轮推送前的复查：名字是一两个字母或数字时，圆点里写的是名字。视频上写编号的话两边对不上，「5 号的走位」说的还是另一个人。
test("a short name is what the dot shows, so the video tag shows the same; the line about the followed person gives name and number", () => {
  const named = { "1": "JK", "2": "1" };
  const tracked = { ...formation("a", 2, 20), dancers: dancers(20).map((d) => ({ ...d, name: named[d.id], trackId: `dancer-${d.id}` })) };
  const person = (id, x) => ({ trackId: `dancer-${id}`, trackingState: "tracked", identityConfidence: 1, confidence: 0.9, keypoints: [], bbox: { x1: x - 50, y1: 200, x2: x + 50, y2: 900 }, footPoint: { x, y: 900 }, needsReview: false });
  const frames = Array.from({ length: 41 }, (_, k) => ({ timestamp: k / 10, imageSize: { width: 1000, height: 1000 }, persons: [person(1, 200), person(2, 800)], needsReview: false }));
  const h = harness(project({ videoInfo: video, videoStatus: "loaded", autoAnalysis: { formations: [], segments: [], frames, sampleFps: 10, formationTransitions: [] }, choreography: { formations: [tracked] } }), { currentTime: 2 });
  assert.deepEqual(find(h.render(), (node) => node.type === "VideoPanel").props.reviewLabels.map((label) => [label.dancerId, label.text]), [[1, "JK"], [2, "1"]]);
  let tree = openOverview(h);
  const chip = (id) => find(tree, (node) => node.props?.testID === `score-cast-${id}`);
  assert.equal(text(chip(2)), "1", "written once, in the dot");
  assert.equal(chip(2).props.accessibilityLabel, "只看 2 号 1");
  chip(2).props.onPress();
  tree = h.render();
  assert.match(text(find(tree, (node) => node.props?.testID === "score-summary")), /^1（2 号）的走位/);
});

// 盲审第九轮 1.22、2.19、3.23：说明是一大段小灰字，盖住舞台；在一览里点「？」又几乎看不出变化；左右按谁算、问号是什么都没写。
test("看说明: a sheet of short lines with drawn samples, listing only what this page of this work shows, gone when the tab changes", () => {
  const seen = (id, time, x, extra = {}) => ({ ...formation(id, time, x), isManuallyEdited: false, rawDancers: dancers(x),
    dancers: dancers(x).map((d) => ({ ...d, trackId: `dancer-${d.id}`, ...(extra[d.id] ?? {}) })) });
  const person = (id, x) => ({ trackId: `dancer-${id}`, trackingState: "tracked", identityConfidence: 1, confidence: 0.9, keypoints: [], bbox: { x1: x - 50, y1: 200, x2: x + 50, y2: 900 }, footPoint: { x, y: 900 }, needsReview: false });
  const frames = Array.from({ length: 101 }, (_, k) => ({ timestamp: k / 10, imageSize: { width: 1000, height: 1000 }, persons: [person(1, 200 + Math.max(0, Math.min(40, k - 40)) * 10), person(2, 800)], needsReview: false }));
  const work = (extra) => project({ videoInfo: video, videoStatus: "loaded",
    autoAnalysis: { formations: [], segments: [{ linkedFormationId: "a", startTime: 0, endTime: 4 }, { linkedFormationId: "b", startTime: 8, endTime: 10 }], frames, sampleFps: 10, formationTransitions: [] },
    choreography: { formations: [seen("a", 2, 20, extra), { ...seen("b", 9, 60), needsReview: true }] } });
  const lines = (tree) => Object.fromEntries(all(tree, (node) => /^stage-help-/.test(node.props?.testID ?? "")).map((node) => [node.props.testID.slice(11), text(node).split(" | ").at(-1)]));
  const sheet = (tree) => find(tree, (node) => node.type === "Modal");
  const openHelp = (h) => { button(h.render(), "更多").props.onPress(); button(h.render(), "看说明").props.onPress(); return h.render(); };

  const h = harness(work({ 1: { trackingState: "lost" }, 2: { depthUncertain: true } }), { currentTime: 3, isPlaying: true });
  let tree = openHelp(h);
  assert.equal(h.editor.isPlaying, false, "the sheet covers the stage: nothing runs on behind it");
  const watch = lines(sheet(tree));
  assert.match(watch.sides, /左右是从观众看过去的左右。开了镜像就反过来/);
  assert.match(watch.dashed, /路线是估的/);
  assert.match(watch.target, /^空心圈/);
  for (const key of ["lost", "ring", "hold", "pending", "move"]) assert.ok(watch[key], `${key} is on this page, so it is explained`);
  for (const key of ["tail", "from", "review", "number", "unknown", "estimated"]) assert.equal(watch[key], undefined, `${key} is not drawn here`);
  for (const sentence of Object.values(watch)) assert.ok(sentence.length <= 45, `one short sentence per sample: ${sentence}`);
  // 每条左边有一个画出来的小样，字是正文大小、正文颜色，不是小灰字。
  for (const row of all(sheet(tree), (node) => /^stage-help-/.test(node.props?.testID ?? ""))) {
    const [sample, words] = row.props.children;
    assert.ok(["Svg", "View", "Text"].includes(sample.type) && sample !== words);
    assert.equal(words.props.style.fontSize, 14);
    assert.equal(words.props.style.color, h.load("src/constants/theme.ts").STUDIO_COLORS.text);
  }
  // 手机上不超过屏幕的一多半，多的在里面滚动。
  const list = find(sheet(tree), (node) => node.type === "ScrollView");
  assert.ok(list.props.style.maxHeight < PHONE.height / 2, String(list.props.style.maxHeight));

  // 第十轮复查 2.6：开着「完整路线」，换位途中同一个编号有一深一淡两个圈，说明里没有淡的那套。
  assert.equal(watch.ahead, undefined, "nothing faint is drawn until Full paths is on");
  const full = harness(work({}), { currentTime: 3, flags: { fullPaths: true } });
  assert.match(lines(sheet(openHelp(full))).ahead, /^淡的线和圈：还没开始走/);
  button(full.render(), "关闭说明").props.onPress();
  button(full.render(), "一览").props.onPress();
  assert.equal(lines(sheet(openHelp(full))).ahead, undefined, "the small pictures have none");

  // 换页就收起；在一览里打开讲的是一览。
  button(tree, "一览").props.onPress();
  tree = h.render();
  assert.equal(sheet(tree), null, "it stays with the page it was opened on");
  const overview = lines(sheet(openHelp(h)));
  assert.match(overview.tail, /短尾巴/);
  assert.match(overview.review, /「\?」/);
  assert.match(overview.number, /第几个队形/);
  for (const key of ["ring", "solid", "dashed", "target", "focus", "wing"]) assert.equal(overview[key], undefined, `${key} is not drawn on the small pictures`);
  button(h.render(), "关闭说明").props.onPress();
  assert.equal(sheet(h.render()), null);
  // 只看一个人时小图画的是整条虚线和空心圈，不是短尾巴。
  find(h.render(), (node) => node.props?.testID === "score-cast-1").props.onPress();
  const following = lines(sheet(openHelp(h)));
  assert.equal(following.tail, undefined);
  assert.match(following.from, /上一个队形/);
  button(h.render(), "关闭说明").props.onPress();

  // 开着镜像：左右反过来，照实说。
  button(h.render(), "更多").props.onPress();
  find(h.render(), (node) => node.props?.accessibilityRole === "switch" && /^镜像已关闭/.test(node.props.accessibilityLabel)).props.onPress();
  assert.match(lines(sheet(openHelp(h))).sides, /开着镜像.*相反/);

  // 没有人带橙色圈、没有人认丢：不讲。手工作品的线是两点之间的直线，照实说。
  const plain = lines(sheet(openHelp(harness(work({}), { currentTime: 3 }))));
  assert.deepEqual([plain.ring, plain.lost], [undefined, undefined]);
  const manual = lines(sheet(openHelp(harness(project()))));
  assert.match(manual.dashed, /不是他实际走的路/);
  assert.deepEqual([manual.solid, manual.tidied], [undefined, undefined]);
  assert.match(manual.estimated, /手工摆的队形/);
  // 谁也没动过的作品，图上没有线、空心圈和短尾巴。
  const still = project({ choreography: { formations: [formation("a", 2, 20), formation("b", 6, 20)] } });
  const quiet = lines(sheet(openHelp(harness(still))));
  assert.deepEqual([quiet.dashed, quiet.target], [undefined, undefined]);
});
