// 三步向导（导入 → 分析 → 复核）界面测试共用的宿主：执行真实的页面组件、hook 和 reducer，
// 只把 React 调度、原生控件、路由、选视频和文件操作换成替身。
// overrides：editor / analysis / platform / pickVideo / projectActions / stubs，见函数体。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { animatedStub, uiStubs } from "./uiStubs.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

// Native widgets are host nodes; execute production components and their callbacks.
export function harness(initialState, overrides = {}) {
  let state = initialState;
  let cursor = 0;
  const slots = [];
  let effects = [];
  let focusCleanup;
  let focusCallbacks = [];
  /** 这一页是不是最上面那一页（useIsFocused）；测试用 setFocused 把别的页盖上来。 */
  let screenFocused = true;
  const actions = [];
  const routes = [];
  const alerts = [];
  const prompts = [];
  const appStateListeners = new Set();
  const appState = {
    currentState: overrides.appState ?? "active",
    addEventListener(type, listener) {
      if (type === "change") appStateListeners.add(listener);
      return { remove() { appStateListeners.delete(listener); } };
    },
  };
  const setAppState = (next) => {
    appState.currentState = next;
    for (const listener of [...appStateListeners]) listener(next);
  };
  const element = (type, props) => typeof type === "function"
    ? type(props ?? {}) : { type, props: props ?? {} };
  const memo = (factory, deps) => {
    const i = cursor++;
    const prior = slots[i];
    if (!prior || !deps || deps.some((dep, j) => !Object.is(dep, prior.deps?.[j]))) {
      slots[i] = { value: factory(), deps };
    }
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
    useLayoutEffect: (callback, deps) => react.useEffect(callback, deps),
  };
  const editor = { currentTime: 0, isPlaying: false, playbackSpeed: 1, ...overrides.editor };
  const editorDispatch = (action) => {
    if (action.type === "SET_CURRENT_TIME") editor.currentTime = action.payload;
    if (action.type === "SET_PLAYING") editor.isPlaying = action.payload;
  };
  const navigationPlayback = [];
  let reducer;
  const dispatch = (action) => {
    actions.push(action);
    state = reducer(state, action);
  };
  const controllers = {
    status: "idle", error: null, engineLabel: "test",
    peopleRequest: null, interrupted: null, restart() {},
    hasDetectionCache: false, savedNamings: 0, namingHistoryLength: 0, namingIndex: 0,
    expectedPeople: null, typicalDetectedCount: null,
    changeExpectedPeople: async () => ({ ok: true }),
    cancel() {}, apply() {}, retry: async () => {}, run: async () => {},
    ...overrides.analysis,
  };
  const stubs = {
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    "react-native": {
      ...Object.fromEntries(["ActivityIndicator", "Image", "Modal", "Pressable", "ScrollView", "Text", "TextInput", "View", "SafeAreaView"].map((name) => [name, name])),
      StyleSheet: { create: (styles) => styles },
      ...animatedStub(),
      Dimensions: { get: () => ({ width: 390, height: 844 }), addEventListener: () => ({ remove() {} }) },
      useWindowDimensions: () => overrides.window ?? { width: 390, height: 844 },
      Alert: { alert: (...args) => alerts.push(args), prompt: (...args) => prompts.push(args) },
      AppState: appState,
      Platform: { OS: overrides.platform ?? "web", isPad: overrides.isPad ?? false },
      // 点名画面的缩放 / 拖动：回调直接交出来，由测试按触摸顺序调用。
      PanResponder: { create: (config) => ({ panHandlers: config }) },
    },
    "@expo/vector-icons": { Feather: "Feather" },
    // 点名画面的镜子线灰区（新视频适配第二批）用 react-native-svg 画。
    "react-native-svg": { __esModule: true, default: "Svg", Line: "Line", Polygon: "Polygon", Rect: "Rect", G: "G", Circle: "Circle", Text: "SvgText" },
    "expo-router": {
      router: { push: (route) => { navigationPlayback.push(editor.isPlaying); routes.push(route); },
        dismissTo: (route) => { navigationPlayback.push(editor.isPlaying); routes.push(route); } },
      useIsFocused: () => screenFocused,
      useFocusEffect: (callback) => { focusCallbacks.push(callback); return react.useEffect(() => {
        const cleanup = callback();
        let active = true;
        focusCleanup = () => {
          if (!active) return;
          active = false;
          cleanup?.();
        };
        return focusCleanup;
      }, [callback]); },
    },
    useChoreography: { useChoreography: () => ({ state, dispatch }) },
    useEditor: {
      useEditor: () => ({ state: editor, dispatch: editorDispatch }),
      useEditorDispatch: () => editorDispatch,
      useEditorStateRef: () => ({ get current() { return editor; } }),
    },
    useLeaveGuard: { useLeaveGuard: () => () => {}, get leaveQuestion() { return load("src/hooks/useLeaveGuard.ts").leaveQuestion; } },
    useVideoPicker: { useVideoPicker: () => ({ pickVideo: overrides.pickVideo ?? (async () => ({ status: "cancel" })) }) },
    useProjectFileActions: { useProjectFileActions: () => ({ confirmProjectChange: async () => true, cancelPendingImport() {}, cancelPendingProjectChange() {}, ...overrides.projectActions }) },
    useAutoFormationAnalysis: { useAutoFormationAnalysis: () => controllers },
    ChoreoPose: { getConfiguredNativePoseEngine: () => "coreml" },
    ...Object.fromEntries(["VideoPanel", "FormationReviewSequence", "ReviewTransport", "ReviewStep", "VideoStep", "AnalysisStep", "WorkflowProgress", "ProjectOverflowMenu", "PoseDebugBar"].map((name) => [name, { __esModule: true, default: name }])),
    // 公共组件的动效是呈现，替身见 uiStubs.mjs。
    ...uiStubs(element),
    // 检测结果的磁盘缓存：测试里不碰文件系统，读不到（等于缓存被系统清掉）。
    detectionCache: { __esModule: true, detectionCacheKey: (uri, revision) => `${uri}#${revision}`,
      saveDetectionCache() {}, loadDetectionCache: async () => null },
    ...overrides.stubs,
  };
  const cache = new Map();
  function load(file) {
    const filename = path.resolve(sourceRoot, file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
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
  const stateModule = load("src/state/ChoreographyContext.tsx");
  reducer = stateModule.choreographyReducer;
  state ??= stateModule.initialChoreographyState;
  return {
    load, actions, routes, alerts, prompts, controllers, dispatch, react, editor, navigationPlayback, setAppState,
    blur() { focusCleanup?.(); },
    /** 别的页盖到这一页上面（false）或者回到这一页（true）。 */
    setFocused(value) { screenFocused = value; },
    /** 从别的页回到这一页：上一次渲染里登记的「获得焦点时做的事」再做一遍。 */
    focus() { focusCallbacks.slice().forEach((callback) => callback()); },
    unmount() { slots.forEach((slot) => {
      if (typeof slot?.cleanup === "function") {
        slot.cleanup();
        slot.cleanup = undefined;
      }
    }); },
    get state() { return state; },
    render(component, props) {
      cursor = 0;
      effects = [];
      focusCallbacks = [];
      const result = component(props);
      effects.forEach(({ slot }) => slot.cleanup?.());
      effects.forEach(({ slot, callback }) => { slot.cleanup = callback(); });
      return result;
    },
  };
}
