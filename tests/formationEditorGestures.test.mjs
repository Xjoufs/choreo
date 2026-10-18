import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = process.env.FORMATION_EDITOR_SOURCE_ROOT || process.cwd();

// Run the production component, hook and reducer. Only React scheduling and
// native/DOM host surfaces are substituted; no gesture or history logic is mocked.
function harness({ platform = "ios", workspace = false, screen = false, onUndo, onRedo, hapticError = null, dancers = [{ id: 1, name: "1", x: 50, y: 50 }] } = {}) {
  let cursor = 0;
  const slots = [];
  let effects = [];
  let tree;
  let handlers;
  let creations = 0;
  let state;
  const actions = [];
  const alerts = [];
  const haptics = [];
  const routes = [];
  let routeId = "f1";
  const timers = new Map();
  let timerId = 0;
  const geometry = { x: 30, y: 180, width: 200, height: 200 };
  const listeners = new Map();
  const window = { scrollX: 11, scrollY: 90, addEventListener(name, callback) { listeners.set(name, callback); }, removeEventListener(name) { listeners.delete(name); }, confirm: () => true };
  const stage = {
    measureInWindow(callback) { callback(geometry.x, geometry.y, geometry.width, geometry.height); },
    addEventListener() {}, removeEventListener() {},
    ...(platform === "web" ? { getBoundingClientRect: () => ({ left: geometry.x, top: geometry.y, width: geometry.width, height: geometry.height }) } : {}),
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
  const element = (type, props) => {
    if (props?.ref) props.ref.current = stage;
    return { type, props: props ?? {} };
  };
  let reducer;
  const dispatch = (action) => { actions.push(action); state = reducer(state, action); };
  const stubs = {
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-native": {
      ...Object.fromEntries(["View", "Text", "TextInput", "Pressable", "ScrollView"].map((name) => [name, name])),
      StyleSheet: { create: (value) => value, absoluteFill: {}, hairlineWidth: 1 },
      Platform: { OS: platform }, useWindowDimensions: () => ({ width: 390, height: 844 }),
      PanResponder: { create(value) { handlers = value; creations++; return { panHandlers: value }; } },
      Alert: { alert: (...args) => alerts.push(args) },
    },
    "@expo/vector-icons": { Feather: "Feather", MaterialCommunityIcons: "MaterialCommunityIcons" },
    "expo-haptics": { async selectionAsync() { haptics.push("selection"); if (hapticError) throw hapticError; } },
    "expo-router": { useLocalSearchParams: () => ({ formationId: routeId }), router: { replace(value) { routes.push(value); if (value.params) routeId = value.params.formationId; } } },
    useEditor: { useEditor: () => ({ dispatch: () => {} }), useEditorDispatch: () => () => {} },
    useProjectFileActions: { useProjectFileActions: () => ({ save: async () => {}, saveStatus: "saved" }) },
    Header: { __esModule: true, default: "Header" },
    VideoPanel: { __esModule: true, default: "VideoPanel" },
    FormationEditor: { __esModule: true, default: "FormationEditor" },
    "react-native-svg": { __esModule: true, default: "Svg", Text: "SvgText", Rect: "Rect", Line: "Line", G: "G" },
    useChoreography: { useChoreography: () => ({ state, dispatch }) },
    DancerMarker: { __esModule: true, default: "DancerMarker" },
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
      (callback) => { timers.set(++timerId, callback); return timerId; },
      (id) => timers.delete(id),
    );
    return module.exports;
  }
  const stateModule = load("src/state/ChoreographyContext.tsx");
  reducer = stateModule.choreographyReducer;
  state = { ...stateModule.initialChoreographyState, selectedFormationId: "f1", choreography: {
    ...stateModule.initialChoreographyState.choreography,
    formations: [{ formationId: "f1", name: "Manual", videoTime: 0, dancers, isManuallyEdited: true, isAIGenerated: false }],
  } };
  const component = load(screen ? "src/screens/FormationEditorScreen.tsx" : "src/components/FormationEditor.tsx").default;
  function render() {
    cursor = 0; effects = [];
    tree = component({ showToolbar: false, showFooter: false, workspace, onUndo, onRedo });
    effects.forEach(({ slot }) => slot.cleanup?.());
    effects.forEach(({ slot, callback }) => { slot.cleanup = callback(); });
    return tree;
  }
  function nodes(node = tree) {
    if (Array.isArray(node)) return node.filter(child => child != null).flatMap((child) => nodes(child));
    if (!node || typeof node !== "object") return [];
    return [node, ...nodes(node.props?.children ?? null), ...nodes(node.props?.formationStrip ?? null)];
  }
  render();
  (nodes().find((node) => node.props.testID === "formation-stage-touch") ?? nodes().find((node) => node.props.onLayout))?.props.onLayout({ nativeEvent: { layout: geometry } });
  return {
    render, nodes, dispatch, actions, alerts, haptics, routes, geometry, window, listeners,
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
    flushLongPress() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach((callback) => callback()); },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
  };
}

const press = (h, label) => {
  const control = h.nodes().find((node) => node.props.accessibilityLabel === label);
  assert.ok(control, `Missing action: ${label}`);
  assert.notEqual(control.props.disabled, true);
  control.props.onPress(); h.render();
};
const tap = (h, x, y) => {
  h.handlers.onPanResponderGrant(h.point(x, y)); h.render();
  h.handlers.onPanResponderRelease(h.point(x, y)); h.render();
};

test("web workspace keyboard history uses the same route-aware actions as its buttons", () => {
  const calls = [];
  const h = harness({ workspace: true, platform: "web", onUndo: () => calls.push("undo"), onRedo: () => calls.push("redo") });
  for (const key of ["z", "y"]) h.listeners.get("keydown")({ key, ctrlKey: true, preventDefault() {} });
  assert.deepEqual(calls, ["undo", "redo"]);
  assert.equal(h.actions.length, 0);
});

test("workspace route adds a real formation copy and switches through continuous pills", () => {
  const h = harness({ screen: true });
  const editor = h.nodes().find(n => n.type === "FormationEditor");
  assert.equal(editor.props.workspace, true);
  press(h, "添加队形");
  assert.equal(h.state.choreography.formations.length, 2);
  const copy = h.state.choreography.formations[1];
  assert.notEqual(copy.formationId, "f1");
  assert.deepEqual(copy.dancers, h.state.choreography.formations[0].dancers);
  assert.equal(h.state.selectedFormationId, copy.formationId);
  h.nodes().find(n => n.type === "FormationEditor").props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.length, 1);
  assert.equal(h.routes.at(-1).params.formationId, "f1");
  h.nodes().find(n => n.type === "FormationEditor").props.onRedo(); h.render();
  assert.equal(h.state.choreography.formations.length, 2);
  assert.equal(h.state.selectedFormationId, copy.formationId);
  press(h, "切换到队形 1：Manual");
  assert.equal(h.state.selectedFormationId, "f1");
  assert.equal(h.routes.at(-1).params.formationId, "f1");
});

test("workspace toolbar keeps all twelve reference tools in order with honest unavailable states", () => {
  const h = harness({ workspace: true });
  const row = h.nodes().find(n => n.props.testID === "formation-main-toolbar");
  assert.ok(row);
  assert.equal(row.props.horizontal, true);
  const buttons = h.nodes(row).filter(n => n.props.accessibilityRole === "button");
  assert.deepEqual(buttons.map(n => n.props.accessibilityLabel), ["舞者", "位置", "预设", "编队动作", "评论", "3D视图", "道具", "幽灵舞者", "导航", "设置", "舞者设置", "舞台设置"]);
  for (const label of ["评论", "3D视图", "道具"]) {
    const control = buttons.find(n => n.props.accessibilityLabel === label);
    assert.equal(control.props.disabled, true);
    assert.match(control.props.accessibilityHint, /尚未实现/);
    assert.ok(h.nodes(control).some(n => n.props.children === "未实现"));
  }
});

test("workspace tool panel floats above the persistent toolbar without resizing the stage", () => {
  const h = harness({ workspace: true });
  const before = h.nodes().find(n => n.props.testID === "formation-stage-frame").props.style;
  press(h, "舞者");
  assert.ok(h.nodes().some(n => n.props.testID === "formation-main-toolbar"));
  const panel = h.nodes().find(n => n.props.testID === "formation-tool-panel");
  assert.equal(panel.props.style.position, "absolute");
  assert.equal(h.nodes().find(n => n.props.accessibilityLabel === "舞者").props.accessibilityState.selected, true);
  assert.deepEqual(h.nodes().find(n => n.props.testID === "formation-stage-frame").props.style, before);
  press(h, "舞台设置");
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "关闭网格吸附"));
  press(h, "关闭工具面板");
  assert.ok(!h.nodes().some(n => n.props.testID === "formation-tool-panel"));
});

test("workspace formation actions mirror only selected dancers in one undoable edit", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 25, y: 35 }, { id: 2, name: "2", x: 60, y: 55 }] });
  tap(h, 25, 35); press(h, "编队动作"); press(h, "左右镜像");
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[75, 35], [60, 55]]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  press(h, "撤销");
  assert.equal(h.dancer().x, 25);
});

test("workspace ghost layer references the previous formation without editing or selecting it", () => {
  const h = harness({ workspace: true });
  press(h, "幽灵舞者");
  assert.equal(h.nodes().find(n => n.props.accessibilityLabel === "显示上一队形").props.disabled, true);
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: [{ id: 1, name: "1", x: 70, y: 70 }] } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" }); h.render(); h.render();
  press(h, "幽灵舞者"); press(h, "显示上一队形");
  const layer = h.nodes().find(n => n.props.testID === "formation-ghost-layer");
  assert.ok(layer);
  assert.equal(h.nodes(layer).find(n => n.type === "DancerMarker").props.dancer.x, 50);
  const count = h.actions.length;
  tap(h, 50, 50);
  assert.equal(h.actions.length, count);
  assert.equal(h.dancer().x, 70);
  assert.ok(!h.nodes().some(n => n.type === "DancerMarker" && n.props.isSelected));
  press(h, "幽灵舞者"); press(h, "隐藏上一队形");
  assert.ok(!h.nodes().some(n => n.props.testID === "formation-ghost-layer"));
});

test("workspace settings can mute selection haptics without disabling selection", () => {
  const h = harness({ workspace: true });
  press(h, "设置"); press(h, "关闭选中震动"); tap(h, 50, 50);
  assert.equal(h.haptics.length, 0);
  assert.equal(h.nodes().find(n => n.type === "DancerMarker").props.isSelected, true);
  press(h, "设置"); press(h, "开启选中震动"); tap(h, 50, 50);
  assert.equal(h.haptics.length, 1);
});

test("workspace navigation callbacks keep the formation route and selection together", () => {
  const h = harness({ screen: true });
  assert.equal(h.nodes().find(n => n.type === "FormationEditor").props.onPreviousFormation, undefined);
  press(h, "添加队形");
  const second = h.state.selectedFormationId;
  h.nodes().find(n => n.type === "FormationEditor").props.onPreviousFormation(); h.render();
  assert.equal(h.state.selectedFormationId, "f1");
  assert.equal(h.routes.at(-1).params.formationId, "f1");
  h.nodes().find(n => n.type === "FormationEditor").props.onNextFormation(); h.render();
  assert.equal(h.state.selectedFormationId, second);
  assert.equal(h.routes.at(-1).params.formationId, second);
});

test("workspace blank tap only clears selection; explicit addition mode adds", () => {
  const h = harness({ workspace: true });
  tap(h, 10, 10);
  assert.equal(h.state.choreography.formations[0].dancers.length, 1);
  press(h, "舞者"); press(h, "添加舞者"); tap(h, 10, 10);
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
  press(h, "结束添加"); tap(h, 80, 80);
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
});

test("workspace multi-selection drag preserves spacing and commits one undo", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 50, y: 60 }] });
  press(h, "舞台设置"); press(h, "关闭网格吸附");
  tap(h, 30, 40); tap(h, 50, 60);
  assert.equal(h.nodes().filter((n) => n.type === "DancerMarker" && n.props.isSelected).length, 2);
  h.handlers.onPanResponderGrant(h.point(30, 40));
  h.handlers.onPanResponderMove(h.point(40, 45), {}); h.render();
  assert.equal(h.actions.length, 0);
  h.handlers.onPanResponderRelease(h.point(40, 45)); h.render();
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[40, 45], [60, 65]]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  press(h, "撤销");
  assert.deepEqual(h.state.choreography.formations[0].dancers.map(d => [d.x, d.y]), [[30, 40], [50, 60]]);
});

test("workspace long press opens dancer actions; blank long press box-selects", () => {
  const h = harness({ workspace: true });
  h.handlers.onPanResponderGrant(h.point(50, 50)); h.flushLongPress(); h.render();
  assert.equal(h.alerts.length, 0);
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "添加舞者"));
  h.handlers.onPanResponderRelease(h.point(50, 50)); h.render();
  h.handlers.onPanResponderGrant(h.point(20, 20)); h.flushLongPress(); h.render();
  h.handlers.onPanResponderMove(h.point(80, 80), {}); h.render();
  h.handlers.onPanResponderRelease(h.point(80, 80)); h.render();
  assert.equal(h.nodes().filter(n => n.type === "DancerMarker" && n.props.isSelected).length, 1);
  assert.equal(h.actions.length, 0);
});

test("workspace snapping happens on release only; outside drop restores original", () => {
  const h = harness({ workspace: true });
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(54, 54), {}); h.render();
  assert.deepEqual([h.marker().x, h.marker().y], [54, 54]);
  h.handlers.onPanResponderRelease(h.point(54, 54)); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [57.14, 50]);
  h.handlers.onPanResponderGrant(h.point(57.14, 50));
  h.handlers.onPanResponderRelease(h.point(120, 50)); h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [57.14, 50]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

test("workspace partial drag keeps unselected dancers visible and unchanged", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 30, y: 40 }, { id: 2, name: "2", x: 70, y: 60 }] });
  h.handlers.onPanResponderGrant(h.point(30, 40));
  h.handlers.onPanResponderMove(h.point(40, 45), {}); h.render();
  const markers = h.nodes().filter(n => n.type === "DancerMarker");
  assert.equal(markers.length, 2);
  assert.deepEqual([markers[1].props.dancer.x, markers[1].props.dancer.y], [70, 60]);
});

test("workspace hit testing chooses the closest dancer in rectangular screen pixels", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 52.5, y: 50 }, { id: 2, name: "2", x: 50, y: 53 }] });
  h.geometry.width = 350; h.geometry.height = 200;
  h.nodes().find(n => n.props.testID === "formation-stage-touch").props.onLayout({ nativeEvent: { layout: h.geometry } });
  tap(h, 50, 50);
  assert.deepEqual(h.nodes().filter(n => n.type === "DancerMarker" && n.props.isSelected).map(n => n.props.dancer.id), [2]);
});

test("workspace rectangular SVG explicitly fills the same touch bounds", () => {
  const h = harness({ workspace: true });
  const svg = h.nodes().find(n => n.type === "Svg");
  assert.equal(svg.props.width, "100%");
  assert.equal(svg.props.height, "100%");
  assert.equal(svg.props.preserveAspectRatio, "none");
});

test("workspace off-center pinch keeps its content anchored between the fingers", () => {
  const h = harness({ workspace: true });
  const pinch = (gap) => ({ nativeEvent: { touches: [{ pageX: 90 - gap / 2, pageY: 250 }, { pageX: 90 + gap / 2, pageY: 250 }] } });
  h.handlers.onPanResponderGrant(pinch(50));
  h.handlers.onPanResponderMove(pinch(100), {}); h.render();
  const frame = h.nodes().find(n => n.props.testID === "formation-stage-frame");
  assert.deepEqual(frame?.props.style.transform, [{ translateX: 40 }, { translateY: 30 }]);
  assert.equal(h.actions.length, 0);
});

test("native workspace pinch uses the current origin after an ancestor moves without layout", () => {
  const h = harness({ workspace: true });
  h.geometry.y += 40;
  const pinch = (gap) => ({ nativeEvent: { touches: [
    { pageX: 130 - gap / 2, pageY: 320, locationX: 100 - gap / 2, locationY: 100 },
    { pageX: 130 + gap / 2, pageY: 320, locationX: 100 + gap / 2, locationY: 100 },
  ] } });
  h.handlers.onPanResponderGrant(pinch(50));
  h.handlers.onPanResponderMove(pinch(100), {}); h.render();
  const frame = h.nodes().find(n => n.props.testID === "formation-stage-frame");
  assert.deepEqual(frame.props.style.transform, [{ translateX: 0 }, { translateY: 0 }]);
  assert.equal(h.actions.length, 0);
});

test("workspace pinch zoom never moves dancers or adds history", () => {
  const h = harness({ workspace: true });
  const pinch = (gap) => ({ nativeEvent: { touches: [{ pageX: 50, pageY: 250 }, { pageX: 50 + gap, pageY: 250 }] } });
  h.handlers.onPanResponderGrant(pinch(50));
  h.handlers.onPanResponderMove(pinch(100), {}); h.render();
  h.handlers.onPanResponderRelease({ nativeEvent: { touches: [] } }); h.render();
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "缩放 200%"));
  assert.equal(h.actions.length, 0);
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  press(h, "适合屏幕");
  assert.ok(h.nodes().some(n => n.props.accessibilityLabel === "缩放 100%"));
});

test("iOS selection haptic fires once per dancer grab, never on drag or release", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  assert.deepEqual(h.haptics, ["selection"]);
  for (const x of [55, 60, 70]) {
    h.handlers.onPanResponderMove(h.point(x, 50), {});
    h.render();
  }
  h.handlers.onPanResponderRelease(h.point(70, 50));
  h.render();
  assert.equal(h.haptics.length, 1);
  h.handlers.onPanResponderGrant(h.point(70, 50));
  h.handlers.onPanResponderRelease(h.point(70, 50));
  assert.equal(h.haptics.length, 2);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

test("selection haptic ignores blank, outside, multitouch and Web gestures", () => {
  const h = harness();
  for (const point of [h.point(10, 10), h.point(-10, -10), {
    nativeEvent: { ...h.point(50, 50).nativeEvent, touches: [{}, {}] },
  }]) {
    h.handlers.onPanResponderGrant(point);
    h.handlers.onPanResponderTerminate();
  }
  assert.equal(h.haptics.length, 0);
  const web = harness({ platform: "web" });
  web.handlers.onPanResponderGrant(web.point(50, 50));
  web.handlers.onPanResponderRelease(web.point(50, 50));
  assert.equal(web.haptics.length, 0);
});

test("rejected selection haptic does not interrupt drag or create unhandled rejection", async () => {
  const h = harness({ hapticError: new Error("Haptics unavailable") });
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderRelease(h.point(60, 55));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.haptics, ["selection"]);
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 55]);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
});

test("blank tap adds once, but blank swipe and out-and-back swipe never add", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(15, 15));
  h.handlers.onPanResponderRelease(h.point(15, 15));
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
  h.render();
  for (const end of [80, 20]) {
    h.handlers.onPanResponderGrant(h.point(20, 20));
    h.handlers.onPanResponderMove(h.point(80, 20), {});
    h.handlers.onPanResponderRelease(h.point(end, 20));
  }
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
});

test("marker-edge drag previews the retained grab offset without committing", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50));
  h.render();
  h.handlers.onPanResponderMove(h.point(60, 53), {});
  h.render();
  assert.ok(Math.abs(h.marker().x - 56) < 1e-9);
  assert.equal(h.marker().y, 53);
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  assert.equal(h.actions.length, 0);
});

test("release commits its final position once and one undo restores the whole drag", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50));
  for (const x of [60, 70, 75]) {
    h.handlers.onPanResponderMove(h.point(x, 50), {});
    h.render();
  }
  h.handlers.onPanResponderRelease(h.point(84, 60));
  h.render();
  assert.deepEqual([h.dancer().x, h.dancer().y], [80, 60]);
  assert.equal(h.actions.length, 1);
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.deepEqual([h.dancer().x, h.dancer().y], [80, 60]);
});

test("release-only displacement is not lost when no move event arrives", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50));
  h.handlers.onPanResponderRelease(h.point(64, 50));
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 50]);
});

test("termination restores the initial visual point without a commit or undo entry", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(80, 80), {});
  h.render();
  h.handlers.onPanResponderTerminate();
  h.render();
  assert.deepEqual([h.marker().x, h.marker().y], [50, 50]);
  assert.equal(h.actions.length, 0);
  assert.equal(h.state.formationEditHistoryPast.length, 0);
});

for (const platform of ["ios", "web"]) {
  test(`${platform} drag clamps the dancer at every edge, not the pointer before its offset`, () => {
    const h = harness({ platform });
    h.handlers.onPanResponderGrant(h.point(54, 50));
    h.handlers.onPanResponderMove(h.point(120, -10), {});
    h.render();
    assert.deepEqual([h.marker().x, h.marker().y], [100, 0]);
    h.handlers.onPanResponderRelease(h.point(-10, 120));
    assert.deepEqual([h.dancer().x, h.dancer().y], [0, 100]);
  });
}

test("native stage-relative touch survives video collapse without another layout measurement", () => {
  const h = harness();
  h.geometry.y = 60;
  h.handlers.onPanResponderGrant(h.point(54, 50));
  h.handlers.onPanResponderRelease(h.point(64, 50));
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 50]);
});

test("native page-only events still use the measured screen origin", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(54, 50, { local: false }));
  h.handlers.onPanResponderMove(h.point(64, 50, { local: false }), {});
  h.handlers.onPanResponderRelease(h.point(74, 50, { local: false }));
  assert.deepEqual([h.dancer().x, h.dancer().y], [70, 50]);
});

test("web scrolling uses current bounding rect and page fallback when client coordinates are absent", () => {
  const h = harness({ platform: "web" });
  h.geometry.y = 40;
  h.window.scrollY = 350;
  h.handlers.onPanResponderGrant(h.point(54, 50, { client: false }));
  h.handlers.onPanResponderRelease(h.point(64, 50, { client: false }));
  assert.deepEqual([h.dancer().x, h.dancer().y], [60, 50]);
});

test("a responder stays stable and commits through current callbacks without overwriting another dancer edit", () => {
  const h = harness();
  const initial = h.handlers;
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(60, 50), {});
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [h.dancer(), { id: 2, name: "2", x: 10, y: 10 }] } });
  h.render();
  assert.equal(h.handlers, initial);
  assert.equal(h.creations, 1);
  initial.onPanResponderRelease(h.point(70, 50));
  assert.equal(h.state.choreography.formations[0].dancers.length, 2);
  assert.equal(h.dancer().x, 70);
});

test("changing formation cancels an in-flight drag rather than editing the new formation", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.handlers.onPanResponderMove(h.point(70, 50), {});
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 1, dancers: [{ id: 1, name: "1", x: 20, y: 20 }] } });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f2" });
  h.render();
  h.handlers.onPanResponderRelease(h.point(80, 50));
  assert.deepEqual([h.dancer().x, h.dancer().y], [20, 20]);
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 50);
});

test("long-press deletion consumes release even when released on blank space", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.render();
  h.flushLongPress();
  assert.equal(h.alerts.length, 1);
  h.alerts[0][2].find((button) => button.style === "destructive").onPress();
  h.render();
  h.handlers.onPanResponderRelease(h.point(80, 80));
  assert.equal(h.state.choreography.formations[0].dancers.length, 0);
  assert.equal(h.actions.length, 1);
});

test("unmount clears a pending long press", () => {
  const h = harness();
  h.handlers.onPanResponderGrant(h.point(50, 50));
  h.unmount();
  h.flushLongPress();
  assert.equal(h.alerts.length, 0);
});

test("selection exposes half-unit nudges and an edge nudge does not add history", () => {
  const h = harness({ dancers: [{ id: 1, name: "1", x: 100, y: 50 }] });
  h.handlers.onPanResponderGrant(h.point(100, 50));
  h.handlers.onPanResponderRelease(h.point(100, 50));
  h.render();
  const nudge = (label) => {
    const button = h.nodes().find((node) => node.props.accessibilityLabel === label);
    assert.ok(button, `Missing precision control ${label}`);
    button.props.onPress();
    h.render();
  };
  nudge("向右微调 0.5");
  assert.equal(h.actions.length, 0);
  nudge("向左微调 0.5");
  nudge("向上微调 0.5");
  assert.deepEqual([h.dancer().x, h.dancer().y], [99.5, 49.5]);
  assert.equal(h.state.formationEditHistoryPast.length, 2);
});

for (const platform of ["ios", "web"]) {
  test(`${platform} selection-induced stage movement is not a pointer drag`, () => {
    const h = harness({ platform });
    const down = h.point(50, 50);
    h.handlers.onPanResponderGrant(down);
    h.render();
    h.geometry.x -= 7.5;
    // The finger/mouse has not moved; only its coordinates relative to the
    // newly positioned touch surface changed after the controls appeared.
    const up = { nativeEvent: { ...down.nativeEvent, locationX: down.nativeEvent.locationX + 7.5 } };
    h.handlers.onPanResponderRelease(up);
    assert.deepEqual([h.dancer().x, h.dancer().y], [50, 50]);
    assert.equal(h.actions.length, 0);
    assert.equal(h.state.formationEditHistoryPast.length, 0);
  });

  test(`${platform} drag uses grant dimensions and final page displacement despite layout changes`, () => {
    const h = harness({ platform });
    const down = h.point(54, 50);
    h.handlers.onPanResponderGrant(down);
    h.render();
    h.geometry.x -= 7.5;
    h.geometry.width = 180;
    const move = { nativeEvent: { ...down.nativeEvent,
      pageX: down.nativeEvent.pageX + 20,
      clientX: down.nativeEvent.clientX === undefined ? undefined : down.nativeEvent.clientX + 20,
      locationX: down.nativeEvent.locationX + 27.5,
    } };
    h.handlers.onPanResponderMove(move, { dx: 20, dy: 0 });
    h.render();
    assert.ok(Math.abs(h.marker().x - 60) < 1e-9);
    assert.equal(h.actions.length, 0);
    const up = { nativeEvent: { ...move.nativeEvent,
      pageX: down.nativeEvent.pageX + 40,
      clientX: down.nativeEvent.clientX === undefined ? undefined : down.nativeEvent.clientX + 40,
      locationX: down.nativeEvent.locationX + 47.5,
    } };
    h.handlers.onPanResponderRelease(up, { dx: 20, dy: 0 });
    assert.deepEqual([h.dancer().x, h.dancer().y], [70, 50]);
    assert.equal(h.state.formationEditHistoryPast.length, 1);
  });
}
