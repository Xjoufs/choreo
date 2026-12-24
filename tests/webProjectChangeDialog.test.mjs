import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT || process.cwd());
const tick = () => new Promise((resolve) => setImmediate(resolve));
// 项目自动保存：confirmProjectChange 先静默存一次，存不上才弹这个对话框。
// 这些用例默认让那一次自动保存失败，好测对话框本身。
const settle = async () => { for (let i = 0; i < 20; i += 1) await tick(); };
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

// Run the production hook, reducer, persistence and dialog; stub only platform APIs.
function harness(t, platform = "web") {
  let state;
  const store = new Map();
  let gate = null;
  let writes = 0;
  let failWrites = 1;
  let cursor = 0;
  let effects = [];
  let focus;
  let blur;
  const slots = [];
  const alerts = [];
  const confirms = [];
  const routes = [];
  const oldWindow = globalThis.window;
  globalThis.window = { confirm: (message) => { confirms.push(message); return false; } };
  const memo = (factory, deps) => {
    const index = cursor++;
    const prior = slots[index];
    if (!prior || !deps || deps.some((dep, i) => !Object.is(dep, prior.deps?.[i]))) {
      slots[index] = { value: factory(), deps };
    }
    return slots[index].value;
  };
  const react = {
    ...require("react"),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef: (value) => memo(() => ({ current: value }), []),
    useMemo: memo,
    useCallback: (callback, deps) => memo(() => callback, deps),
    useEffect(callback, deps) {
      const index = cursor++;
      const prior = slots[index];
      if (!prior || !deps || deps.some((dep, i) => !Object.is(dep, prior.deps?.[i]))) {
        effects.push(() => {
          prior?.cleanup?.();
          slots[index] = { deps, cleanup: callback() };
        });
      }
    },
  };
  const element = (type, props) => typeof type === "function"
    ? type(props ?? {}) : { type, props: props ?? {} };
  const stubs = {
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    "react-native": {
      ...Object.fromEntries(["ActivityIndicator", "Modal", "Pressable", "SafeAreaView", "ScrollView", "Text", "View"].map((name) => [name, name])),
      Alert: { alert: (...args) => alerts.push(args) },
      StyleSheet: { create: (styles) => styles }, Platform: { OS: platform },
    },
    "@react-native-async-storage/async-storage": {
      async getItem(key) { return store.has(key) ? store.get(key) : null; },
      async setItem(key, value) {
        if (failWrites > 0) { failWrites -= 1; throw new Error("disk full"); }
        writes += 1;
        const pending = gate;
        gate = null;
        if (pending) await pending.promise;
        store.set(key, value);
      },
      async removeItem(key) { store.delete(key); },
    },
    "expo-document-picker": {},
    "expo-file-system": { File: class {}, Paths: {} },
    "expo-sharing": {},
    "@expo/vector-icons": { Feather: "Feather" },
    "react-native-svg": { __esModule: true, default: "Svg", Line: "Line", Polygon: "Polygon", Rect: "Rect", G: "G", Circle: "Circle", Text: "SvgText" },
    "expo-linear-gradient": { LinearGradient: "LinearGradient" },
    "expo-router": { router: { push: (route) => routes.push(route), dismissTo: (route) => routes.push(route) },
      useFocusEffect: (callback) => { focus = callback; } },
    ...Object.fromEntries(["StageArtwork", "FormationViewerStage", "AnalysisStep", "ProjectOverflowMenu", "ReviewStep", "VideoStep", "WorkflowProgress", "PoseDebugBar"]
      .map((name) => [name, { __esModule: true, default: name }])),
    // Motion wrappers are presentation only: a scaling Pressable and a plain entry container.
    PressableScale: { __esModule: true, default: "Pressable" },
    FadeInView: { __esModule: true, default: "FadeInView" },
    useLeaveGuard: { useLeaveGuard: () => () => {} },
    useVideoPicker: { useVideoPicker: () => ({ pickVideo: async () => ({ status: "cancelled" }), isRealPickerAvailable: false, isLoading: false }) },
    useAutoFormationAnalysis: { useAutoFormationAnalysis: () => ({ status: "idle", cancel: () => {} }) },
    LanguageContext: { },
    useChoreography: { useChoreography: () => ({ state, dispatch: (action) => { state = reducer(state, action); } }) },
    useEditor: {
      useEditor: () => ({ state: editor, dispatch: () => {} }),
      useEditorDispatch: () => () => {},
      useEditorStateRef: () => ({ get current() { return editor; } }),
    },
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
    new Function("require", "module", "exports", output)(localRequire, module, module.exports);
    return module.exports;
  }
  const { choreographyReducer: reducer, initialChoreographyState } = load("src/state/ChoreographyContext.tsx");
  state = structuredClone(initialChoreographyState);
  state.choreography.title = "Unsaved project";
  state.revision = 1;
  state.savedRevision = null;
  state.savedDraftFingerprint = null;
  const editor = { beat: 6, segment: "Video", selectedId: 2, editMode: "Move", pathStrength: 60, visible: true,
    solo: false, currentTime: 3, playbackSpeed: 1, isPlaying: false, selectedPointIndex: null };
  const hook = load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  let rendered = hook;
  function render(component = rendered) {
    rendered = component;
    cursor = 0;
    effects = [];
    const result = rendered();
    effects.forEach((effect) => effect());
    return result;
  }
  const h = {
    render, load, alerts, confirms, routes,
    get state() { return state; },
    set state(value) { state = value; },
    get writes() { return writes; },
    set failWrites(value) { failWrites = value; },
    get disk() { return store.size === 0 ? null : JSON.stringify(Object.fromEntries(store)); },
    focus() { blur?.(); blur = focus?.(); },
    blur() { blur?.(); blur = null; },
    gateWrite() { gate = deferred(); return gate; },
    dialog() {
      const actions = render();
      assert.equal(typeof actions.pendingProjectChange, "boolean", "hook must expose the actual pending confirmation state");
      const Dialog = load("src/components/workflow/ProjectChangeDialog.tsx").default;
      return Dialog({ actions });
    },
    unmount() { blur?.(); blur = null; slots.forEach((slot) => slot?.cleanup?.()); },
  };
  t.after(() => { h.unmount(); if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow; });
  return h;
}

function all(node, predicate) {
  if (!node || typeof node !== "object") return [];
  return [...(predicate(node) ? [node] : []), ...[node.props?.children].flat(Infinity).flatMap((child) => all(child, predicate))];
}
function text(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node && typeof node === "object" ? [node.props?.children].flat(Infinity).map(text).join(" ") : "";
}
function button(h, label) {
  const found = all(h.dialog(), (node) => node.type === "Pressable" && node.props.accessibilityLabel === label)[0];
  assert.ok(found, `Missing real dialog button: ${label}`);
  return found;
}
async function settled(promise) {
  return Promise.race([promise, tick().then(() => "pending")]);
}

test("web dirty request stays pending without invoking either browser confirm", async (t) => {
  const h = harness(t);
  const request = h.render().confirmProjectChange(); await settle();
  assert.deepEqual(h.confirms, [], "One three-choice dialog must replace both browser confirms");
  assert.equal(await settled(request), "pending");
  const tree = h.dialog();
  assert.equal(all(tree, (node) => node.type === "Modal" && node.props.visible).length, 1);
  assert.equal(all(tree, (node) => node.type === "Modal")[0].props.accessibilityLabel, "未能保存");
  assert.deepEqual(all(tree, (node) => node.type === "Pressable").map((node) => node.props.accessibilityLabel),
    ["取消", "不保存继续", "保存并继续"]);
  button(h, "取消").props.onPress();
  assert.equal(await request, false);
  assert.equal(h.render().pendingProjectChange, false);
  assert.equal(h.disk, null);
});

test("discard callback allows the project action without writing storage", async (t) => {
  const h = harness(t);
  const before = structuredClone(h.state);
  const request = h.render().confirmProjectChange(); await settle();
  button(h, "不保存继续").props.onPress();
  assert.equal(await request, true);
  assert.deepEqual(h.state, before);
  assert.equal(h.writes, 0);
  assert.equal(h.render().pendingProjectChange, false);
});

test("the save choice has at least 4.5:1 text contrast against its actual button background", async (t) => {
  const h = harness(t);
  void h.render().confirmProjectChange(); await settle();
  const save = button(h, "保存并继续");
  const label = all(save, (node) => node.type === "Text")[0];
  const flatten = (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
  const luminance = (hex) => hex.slice(1).match(/../g).map((channel) => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
  const foreground = luminance(flatten(label.props.style).color);
  const background = luminance(flatten(save.props.style).backgroundColor);
  const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  assert.ok(ratio >= 4.5, `Save label contrast ${ratio.toFixed(2)}:1 must reach 4.5:1`);
});

test("save callback waits for persistence, disables all choices and ignores duplicate save", async (t) => {
  const h = harness(t);
  const gate = h.gateWrite();
  const request = h.render().confirmProjectChange(); await settle();
  const save = button(h, "保存并继续");
  save.props.onPress();
  save.props.onPress();
  await tick();
  assert.equal(await settled(request), "pending");
  assert.equal(h.writes, 1);
  assert.ok(all(h.dialog(), (node) => node.type === "Pressable").every((node) => node.props.disabled));
  gate.resolve();
  assert.equal(await request, true);
  assert.equal(h.render().hasUnsavedChanges, false);
  assert.equal(h.render().pendingProjectChange, false);
  assert.ok(h.disk.includes("Unsaved project"));
});

test("failed save resolves false and leaves visible feedback on the unchanged project", async (t) => {
  const h = harness(t);
  const before = structuredClone(h.state);
  const gate = h.gateWrite();
  const request = h.render().confirmProjectChange(); await settle();
  button(h, "保存并继续").props.onPress();
  await tick(); gate.reject(new Error("disk full"));
  assert.equal(await request, false);
  assert.deepEqual(h.state, before);
  assert.equal(h.disk, null);
  assert.equal(h.render().pendingProjectChange, false);
  const error = all(h.dialog(), (node) => node.props.accessibilityRole === "alert")[0];
  assert.match(text(error), /未能保存/);
});

// 盲测第 3 轮 4.8：选了「不保存继续」回到首页，顶上还挂着红字「保存失败，当前项目未离开…」，重开 App 才消失。
// 红字说的是「眼前这份修改还没存上」：人真的离开、这份草稿作废以后就没有这回事了，不跟到首页，也不跟到下次打开。
// 第 4 轮复查：选了不保存、接着的动作却没做成（关掉了选文件的窗口），人还在项目里、修改还在屏幕上，红字不能跟着消失。
for (const platform of ["web", "ios"]) {
  test(`${platform}: the save error stays while the unsaved edits are still on screen, and goes once the person has left`, async (t) => {
    const h = harness(t, platform);
    const request = h.render().confirmProjectChange(); await settle();
    assert.equal(h.render().saveStatus, "error", "the silent save before leaving failed");
    if (platform === "web") button(h, "不保存继续").props.onPress();
    else h.alerts[0][2][1].onPress();
    assert.equal(await request, true);
    assert.equal(h.render().saveStatus, "error", "chose not to save, but has not left yet");
    if (platform === "web") assert.ok(all(h.dialog(), (node) => node.props.accessibilityRole === "alert")[0], "the strip is still there");
    const { discardProjectDraft } = h.load("src/state/projectSaveService.ts");
    const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
    discardProjectDraft(h.state, (action) => { h.state = choreographyReducer(h.state, action); });
    assert.equal(h.render().saveStatus, "idle");
    if (platform === "web") assert.equal(h.dialog(), null, "no error strip is left on the page the user lands on");
  });
}

// 存盘服务里记着的「保存失败」是按项目记的：同一个项目重新从存储里读出来（没有没存的修改）时，不能把上一回的红字带回来。
test("a project with nothing unsaved never shows a save error left over from earlier", async (t) => {
  const h = harness(t);
  h.failWrites = 1;
  assert.equal(await h.render().save({ silent: true }), false);
  assert.equal(h.render().saveStatus, "error");
  h.state = { ...h.state, savedRevision: h.state.revision };
  assert.equal(h.render().hasUnsavedChanges, false);
  assert.equal(h.render().saveStatus, "idle");
  assert.equal(h.dialog(), null);
});

// 盲测第 4 轮：「不保存继续」离开后回到首页，再点开同一个项目，又弹一次「未能保存」（做了两遍都一样）。
// 离开时返回守卫会把这份草稿记成「不再算没存的修改」（tests/leaveGuard.test.mjs），这里用真的 reducer 和真的存盘服务走一遍后半段。
test("after leaving without saving, opening a project again neither asks nor writes", async (t) => {
  const h = harness(t);
  h.failWrites = 99;
  const first = h.render().confirmProjectChange(); await settle();
  button(h, "不保存继续").props.onPress();
  assert.equal(await first, true);
  const { discardProjectDraft } = h.load("src/state/projectSaveService.ts");
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  discardProjectDraft(h.state, (action) => { h.state = choreographyReducer(h.state, action); });
  assert.equal(h.render().hasUnsavedChanges, false);
  const again = h.render().confirmProjectChange(); await settle();
  assert.equal(await settled(again), true, "no second question");
  assert.equal(h.render().pendingProjectChange, false);
  assert.equal(h.dialog(), null);
  assert.equal(h.disk, null, "the discarded edits are not written later either");
});

test("a draft that was not saved counts as unsaved again as soon as it is edited", async (t) => {
  const h = harness(t);
  const { discardProjectDraft } = h.load("src/state/projectSaveService.ts");
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  const dispatch = (action) => { h.state = choreographyReducer(h.state, action); };
  dispatch({ type: "DISCARD_UNSAVED_CHANGES", payload: { projectId: h.state.projectId, revision: h.state.revision + 1 } });
  assert.equal(h.render().hasUnsavedChanges, true, "a decision about an older or newer version of the draft does not apply");
  dispatch({ type: "DISCARD_UNSAVED_CHANGES", payload: { projectId: "someone-else", revision: h.state.revision } });
  assert.equal(h.render().hasUnsavedChanges, true);
  discardProjectDraft(h.state, dispatch);
  assert.equal(h.render().hasUnsavedChanges, false);
  dispatch({ type: "RENAME_PROJECT", payload: "Edited again" });
  assert.equal(h.render().hasUnsavedChanges, true);
});

test("cancelling keeps the save error visible, because the changes are still unsaved", async (t) => {
  const h = harness(t);
  const request = h.render().confirmProjectChange(); await settle();
  button(h, "取消").props.onPress();
  assert.equal(await request, false);
  assert.equal(h.render().saveStatus, "error");
});

// 盲测第 3 轮 4.9：自动保存失败时（没有人要离开项目）红字写「当前项目未离开。请重试保存，或再次选择不保存继续。」，
// 上面没有任何能点的东西。网页上和 iPhone 上说同一句话，点一下就是重试。
test("the web save-error strip says what happened and retries when pressed", async (t) => {
  const h = harness(t);
  h.failWrites = 1;
  assert.equal(await h.render().save({ silent: true }), false);
  const strip = all(h.dialog(), (node) => node.props.accessibilityRole === "alert")[0];
  assert.equal(strip.type, "Pressable");
  assert.equal(strip.props.accessibilityLabel, "未能保存到本机，点此重试");
  assert.match(text(strip), /最近的修改还没存上/);
  assert.doesNotMatch(text(strip), /未离开|不保存继续/);
  assert.equal(h.writes, 0);
  strip.props.onPress(); await settle();
  assert.ok(h.writes > 0, "pressing the strip saves again");
  assert.notEqual(h.render().saveStatus, "error");
  assert.equal(h.dialog(), null);
});

test("Modal close request (Escape) cancels without editing or saving", async (t) => {
  const h = harness(t);
  const request = h.render().confirmProjectChange(); await settle();
  all(h.dialog(), (node) => node.type === "Modal")[0].props.onRequestClose();
  assert.equal(await request, false);
  assert.equal(h.writes, 0);
});

for (const kind of ["project", "sourceRevision", "fingerprint"]) {
  test(`pending request is rejected when ${kind} changes`, async (t) => {
    const h = harness(t);
    const request = h.render().confirmProjectChange(); await settle();
    const discard = button(h, "不保存继续");
    h.state = { ...h.state,
      ...(kind === "project" ? { projectId: "different-project" } : {}),
      ...(kind === "sourceRevision" ? { sourceRevision: h.state.sourceRevision + 1 } : {}),
      ...(kind === "fingerprint" ? { revision: h.state.revision + 1, choreography: { ...h.state.choreography, title: "Newer edit" } } : {}),
    };
    h.render();
    discard.props.onPress();
    assert.equal(await request, false);
    assert.equal(h.render().pendingProjectChange, false);
    assert.equal(h.writes, 0);
  });
}

test("unmount immediately settles an open request false", async (t) => {
  const h = harness(t);
  const request = h.render().confirmProjectChange(); await settle();
  h.unmount();
  assert.equal(await settled(request), false);
  assert.equal(h.writes, 0);
});

test("a new request cancels the previous request and owns its own decision", async (t) => {
  const h = harness(t);
  h.failWrites = 2;
  const first = h.render().confirmProjectChange(); await settle();
  const second = h.render().confirmProjectChange(); await settle();
  assert.equal(await settled(first), false);
  assert.equal(await settled(second), "pending");
  button(h, "不保存继续").props.onPress();
  assert.equal(await second, true);
});

test("switching projects while saving cannot authorize leaving the new project", async (t) => {
  const h = harness(t);
  const gate = h.gateWrite();
  const request = h.render().confirmProjectChange(); await settle();
  button(h, "保存并继续").props.onPress();
  await tick();
  h.state = { ...h.state, projectId: "different-project" };
  h.render();
  assert.equal(await settled(request), false);
  gate.resolve(); await tick();
  assert.equal(h.render().pendingProjectChange, false);
  assert.equal(h.render().saveStatus, "idle");
  assert.deepEqual(h.alerts, []);
});

test("iPhone retains the original three Alert choices and does not open the web dialog", async (t) => {
  const h = harness(t, "ios");
  const request = h.render().confirmProjectChange(); await settle();
  assert.deepEqual(h.confirms, []);
  assert.deepEqual(h.alerts[0][2].map(({ text, style }) => ({ text, style })), [
    { text: "取消", style: "cancel" }, { text: "不保存继续", style: "destructive" }, { text: "保存并继续", style: undefined },
  ]);
  assert.notEqual(h.render().pendingProjectChange, true);
  h.alerts[0][2][0].onPress();
  assert.equal(await request, false);
});

for (const [file, label] of [["app/index.tsx", "手工创建项目"], ["src/screens/GuidedProjectEditor.tsx", "返回首页"]]) {
  test(`${file} renders the real dialog and cancels it on blur without navigating`, async (t) => {
    const h = harness(t);
    const screen = h.load(file).default;
    const tree = h.render(screen);
    h.focus(); await tick();
    const action = all(tree, (node) => node.type === "Pressable" && node.props.accessibilityLabel === label)[0];
    assert.ok(action);
    const navigation = action.props.onPress(); await settle();
    assert.equal(all(h.render(), (node) => node.type === "Modal" && node.props.visible).length, 1);
    h.blur();
    assert.notEqual(await settled(navigation), "pending");
    assert.equal(all(h.render(), (node) => node.type === "Modal" && node.props.visible).length, 0);
    assert.deepEqual(h.routes, []);
    assert.deepEqual(h.confirms, []);
  });
}

test("an unchanged draft continues immediately without rendering a dialog", async (t) => {
  const h = harness(t);
  h.state.savedRevision = h.state.revision;
  h.state.savedDraftFingerprint = h.load("src/state/projectDraft.ts").projectDraftFingerprint(h.state);
  assert.equal(await h.render().confirmProjectChange(), true);
  assert.equal(h.render().pendingProjectChange, false);
  assert.equal(h.dialog(), null);
  assert.equal(h.writes, 0);
});

for (const close of ["unmount", "Escape"]) {
  test(`${close} during save cancels leaving, not the already authorized storage write`, async (t) => {
    const h = harness(t);
    const gate = h.gateWrite();
    const request = h.render().confirmProjectChange(); await settle();
    button(h, "保存并继续").props.onPress();
    await tick();
    if (close === "unmount") h.unmount();
    else all(h.dialog(), (node) => node.type === "Modal")[0].props.onRequestClose();
    assert.equal(await settled(request), false);
    gate.resolve(); await tick();
    assert.equal(await request, false);
    assert.ok(h.disk.includes("Unsaved project"));
    if (close === "unmount") assert.deepEqual(h.alerts, []);
  });
}
