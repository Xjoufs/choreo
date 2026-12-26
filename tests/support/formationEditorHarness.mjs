// 队形编辑页界面测试共用的宿主：执行真实的 FormationEditor / FormationEditorScreen、hook 和 reducer，
// 只把 React 调度、原生控件、路由和播放器状态换成替身。
// 选项：liveEditor（播放器状态可读可写）、extendedRouter（路由带 dismissTo / back / canGoBack）、
// storage（本机记的开关，键到字符串；几个宿主传同一个就是同一台手机）、
// before（加载组件之前先派发动作，也能先加载别的模块）。所有派给播放器的动作都记在 editorActions 里。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { animatedStub, HOOKLESS_UI, uiStubs } from "./uiStubs.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const HOOKLESS_COMPONENTS = new Set(["RefitBar", "PanelContent", ...HOOKLESS_UI]);
const sourceRoot = process.env.FORMATION_EDITOR_SOURCE_ROOT || path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());

// Run the production component, hook and reducer. Only React scheduling and
// native/DOM host surfaces are substituted; no gesture or history logic is mocked.
export function harness({ platform = "ios", workspace = false, screen = false, before = null, liveEditor = false, extendedRouter = false, lazyRoute = false, entry = null, mirrored = false, rawView = false, onUndo, onRedo, hapticError = null, dancers = [{ id: 1, name: "1", x: 50, y: 50 }], rawDancers, onNotice, undoEnabled, stageNotices, projectId = "p1", storage = new Map(), windowSize = { width: 390, height: 844 }, project = {} } = {}) {
  let cursor = 0;
  const slots = [];
  let effects = [];
  /** 编辑器每次报上来的「舞台上方那一行有没有按钮」（onStageRowBusy），按先后。 */
  const rowBusy = [];
  let tree;
  let handlers;
  let creations = 0;
  let state;
  const actions = [];
  const alerts = [];
  const haptics = [];
  const routes = []; const editorActions = []; const editorState = { currentTime: 0, isPlaying: false };
  let routeId = "f1";
  let focusCallback = null;
  /** 页面这会儿拦着离开时的回调（usePreventRemove）；没拦就是 null。 */
  let leaveGuard = null;
  let lateRouteId = null;
  const timers = new Map();
  /** 每次 setTimeout 要等多久。 */
  const waits = [];
  let timerId = 0;
  const geometry = { x: 30, y: 180, width: 200, height: 200 };
  const listeners = new Map();
  const pencil = { handlers: null };
  // 网页的 window 有滚动位置；React Native 的全局 window 没有 scrollX / scrollY（是 undefined）。
  const window = {
    ...(platform === "web" ? { scrollX: 11, scrollY: 90 } : {}),
    addEventListener(name, callback) { listeners.set(name, callback); }, removeEventListener(name) { listeners.delete(name); }, confirm: () => true,
  };
  // RN 0.88（Expo SDK 58）新架构里，原生视图的 ref 是 ReactNativeElement，也有 getBoundingClientRect（相对窗口，含 transform）。
  // 以前这里只给网页装 getBoundingClientRect，等于按旧版 RN 测原生：真机上的拖动坏了测试却全绿。
  const stage = {
    measureInWindow(callback) { callback(geometry.x, geometry.y, geometry.width, geometry.height); },
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ x: geometry.x, y: geometry.y, left: geometry.x, top: geometry.y, width: geometry.width, height: geometry.height }),
  };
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
      if (!prior || !deps || deps.some((dep, j) => !Object.is(dep, prior.deps?.[j]))) {
        const slot = { deps, cleanup: prior?.cleanup };
        slots[i] = slot;
        effects.push({ slot, callback });
      }
    },
  };
  react.useLayoutEffect = react.useEffect;
  const element = (type, props, key) => {
    if (props?.ref) props.ref.current = stage;
    return { type, props: props ?? {}, key };
  };
  let reducer;
  const dispatch = (action) => { actions.push(action); state = reducer(state, action); };
  const stubs = {
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0, ...windowSize.insets }) },
    "react-native": {
      ...Object.fromEntries(["ActivityIndicator", "Modal", "View", "Text", "TextInput", "Pressable", "ScrollView"].map((name) => [name, name])),
      StyleSheet: { create: (value) => value, absoluteFill: {}, hairlineWidth: 1 },
      ...animatedStub(),
      Platform: { OS: platform }, useWindowDimensions: () => windowSize,
      PanResponder: { create(value) { handlers = value; creations++; return { panHandlers: value }; } },
      Alert: { alert: (...args) => alerts.push(args) },
    },
    "@expo/vector-icons": { Feather: "Feather", MaterialCommunityIcons: "MaterialCommunityIcons" },
    "@react-native-async-storage/async-storage": { __esModule: true, default: { getItem: async (key) => storage.get(key) ?? null, setItem: async (key, value) => { storage.set(key, value); } } },
    "expo-haptics": { async selectionAsync() { haptics.push("selection"); if (hapticError) throw hapticError; }, async impactAsync() { haptics.push("impact"); }, ImpactFeedbackStyle: { Light: "light" } },
    "expo-router": { useLocalSearchParams: () => ({ formationId: routeId, ...(entry ? { entry } : {}) }),
      usePreventRemove(prevent, callback) { leaveGuard = prevent ? callback : null; return () => { leaveGuard = null; }; },
      // 回到这一页时做的事：测试里挂载算一次，再要就调 focus()。
      useFocusEffect: (callback) => { focusCallback = callback; react.useEffect(() => callback(), [callback]); }, router: { push(value) { routes.push({ push: value }); }, ...(extendedRouter ? { dismissTo(value) { routes.push({ dismissTo: value }); }, back() { routes.push({ back: true }); }, canGoBack: () => true } : {}), replace(value) { routes.push(value); if (value.params) routeId = value.params.formationId; },
      // 换队形是原地换（只改这一页的参数）。记成和以前一样的样子，断言不用分两种写。
      // lazyRoute：页面参数晚一拍才到（真机上路由和作品数据不一定同一帧更新），由测试调 flushRoute() 送达。
      setParams(params) { routes.push({ pathname: "/formation/[formationId]", params }); if (!params.formationId) return; if (lazyRoute) lateRouteId = params.formationId; else routeId = params.formationId; } } },
    ...uiStubs(element),
    useEditor: liveEditor
      ? (() => { const send = (action) => { editorActions.push(action);
          if (action.type === "SET_CURRENT_TIME" || action.type === "SET_PLAYBACK_TIME") editorState.currentTime = action.payload;
          if (action.type === "SET_PLAYING") editorState.isPlaying = action.payload; };
          return { useEditor: () => ({ state: editorState, dispatch: send }), useEditorDispatch: () => send, useEditorStateRef: () => ({ current: editorState }) }; })()
      : { useEditor: () => ({ dispatch: (action) => { editorActions.push(action); } }), useEditorDispatch: () => (action) => { editorActions.push(action); }, useEditorStateRef: () => ({ current: { currentTime: 0, isPlaying: false } }) },
    useMirrorView: { useMirrorView: () => [mirrored, () => {}] },
    // 「怎么看」的开关存在本机里（storage）。只有「原始站位」由 rawView 直接给：它是别的页面开的，进来时已经读到了。
    get useProjectViewFlag() {
      const real = load("src/hooks/useProjectViewFlag.ts");
      return { ...real, useProjectViewFlag: (flag, projectId) => flag === "raw" ? [rawView, () => {}, true] : real.useProjectViewFlag(flag, projectId) };
    },
    useProjectFileActions: { useProjectFileActions: () => ({ save: async () => {}, saveStatus: "saved" }) },
    Header: { __esModule: true, default: "Header" },
    VideoPanel: { __esModule: true, default: "VideoPanel" },
    FormationEditor: { __esModule: true, default: "FormationEditor" },
    "react-native-svg": { __esModule: true, default: "Svg", Text: "SvgText", Rect: "Rect", Line: "Line", G: "G", Circle: "Circle" },
    useChoreography: { useChoreography: () => ({ state, dispatch }) },
    DancerMarker: { __esModule: true, default: "DancerMarker" },
    // Apple Pencil 双击 / 捏一下：原生模块在平台边界，这里记下编辑区订阅的回调，由测试直接触发。
    pencil: { subscribePencilGestures(callbacks) { pencil.handlers = callbacks; return () => { pencil.handlers = null; }; } },
    FormationStageBackdrop: { __esModule: true, default: "FormationStageBackdrop" },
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
      if (path.basename(specifier) in stubs) return stubs[path.basename(specifier)];
      if (!specifier.startsWith(".")) return require(specifier);
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base + ".ts", base + ".tsx", path.join(base, "index.ts")].find(existsSync);
      assert.ok(target, `Missing production dependency ${base}`);
      return load(target);
    };
    new Function("require", "module", "exports", "window", "setTimeout", "clearTimeout", output)(
      localRequire, module, module.exports, window,
      (callback, wait) => { timers.set(++timerId, callback); waits.push(wait); return timerId; },
      (id) => timers.delete(id),
    );
    return module.exports;
  }
  const stateModule = load("src/state/ChoreographyContext.tsx");
  reducer = stateModule.choreographyReducer;
  state = { ...stateModule.initialChoreographyState, selectedFormationId: "f1", choreography: {
    ...stateModule.initialChoreographyState.choreography,
    formations: [{ formationId: "f1", name: "Manual", videoTime: 0, dancers, isManuallyEdited: true, isAIGenerated: false, ...(rawDancers ? { rawDancers } : {}) }],
  }, ...project };
  if (before) before({ dispatch, load, get state() { return state; } });
  const component = load(screen ? "src/screens/FormationEditorScreen.tsx" : "src/components/FormationEditor.tsx").default;
  function render() {
    cursor = 0; effects = [];
    tree = component({ showToolbar: false, showFooter: false, workspace, projectId, onUndo, onRedo, onNotice, undoEnabled, stageNotices, mirrored, onStageRowBusy: (busy) => { rowBusy.push(busy); } });
    effects.forEach(({ slot }) => slot.cleanup?.());
    effects.forEach(({ slot, callback }) => { slot.cleanup = callback(); });
    return tree;
  }
  function nodes(node = tree) {
    if (Array.isArray(node)) return node.filter(child => child != null).flatMap((child) => nodes(child));
    if (!node || typeof node !== "object") return [];
    // 没有 hook 的纯展示组件直接展开，测试才能点到里面的按钮；带 hook 的公共组件用 uiStubs 里的替身。
    if (typeof node.type === "function" && HOOKLESS_COMPONENTS.has(node.type.name)) return [node, ...nodes(node.type(node.props))];
    // 外层交给编辑器去摆的内容（队形条、浮在舞台上沿的提示条）也算在页面里。
    return [node, ...nodes(node.props?.children ?? null), ...nodes(node.props?.formationStrip ?? null), ...nodes(node.props?.stageNotices ?? null)];
  }
  render();
  (nodes().find((node) => node.props.testID === "formation-stage-touch") ?? nodes().find((node) => node.props.onLayout))?.props.onLayout({ nativeEvent: { layout: geometry } });
  return {
    render, nodes, dispatch, actions, alerts, haptics, routes, editorActions, editorState, geometry, window, listeners, pencil, stage, rowBusy,
    // 测试要切界面语言时拿这一份宿主里的 tx 模块（每个宿主各有一份）。
    load,
    get state() { return state; }, get handlers() { return handlers; }, get creations() { return creations; },
    dancer() { return state.choreography.formations.find((f) => f.formationId === state.selectedFormationId)?.dancers[0]; },
    marker() { return nodes().find((node) => node.type === "DancerMarker")?.props.dancer; },
    point(x, y, { local = true, client = true } = {}) {
      const pageX = geometry.x + x * geometry.width / 100 + (platform === "web" ? window.scrollX : 0);
      const pageY = geometry.y + y * geometry.height / 100 + (platform === "web" ? window.scrollY : 0);
      return { nativeEvent: { pageX, pageY, touches: [{}],
        ...(platform === "web" && client ? { clientX: pageX - window.scrollX, clientY: pageY - window.scrollY } : {}),
        ...(local ? { locationX: x * geometry.width / 100, locationY: y * geometry.height / 100 } : {}),
      } };
    },
    waits,
    /** 正在等的计时器走一次，回调里再排的留到下一次：一次就是「按着又过了一拍」。 */
    flushLongPress() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach((callback) => callback()); },
    /** 盖在上面的页收掉、回到这一页。 */
    focus() { focusCallback?.(); },
    /** 安卓返回键、右滑返回：不经过页面上的返回按钮；页面没拦就走了。 */
    systemBack() { const go = () => routes.push({ back: true }); if (leaveGuard) leaveGuard({ repeat: go }); else go(); },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
    /** 离开这一页再进来：清理跑一遍，页面自己的状态从头来；模块里记的东西（编辑会话）和作品数据都还在。 */
    remount() { slots.forEach((slot) => slot?.cleanup?.()); slots.length = 0; timers.clear(); return render(); },
    flushRoute() { if (lateRouteId) { routeId = lateRouteId; lateRouteId = null; } },
  };
}

export const press = (h, label) => {
  const control = h.nodes().find((node) => node.props.accessibilityLabel === label);
  assert.ok(control, `Missing action: ${label}`);
  assert.notEqual(control.props.disabled, true);
  control.props.onPress(); h.render();
};
export const tap = (h, x, y) => {
  h.handlers.onPanResponderGrant(h.point(x, y)); h.render();
  h.handlers.onPanResponderRelease(h.point(x, y)); h.render();
};
