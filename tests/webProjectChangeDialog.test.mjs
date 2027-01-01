import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { animatedStub, uiStubs } from "./support/uiStubs.mjs";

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
function harness(t, platform = "web", store = new Map()) {
  let state;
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
  globalThis.window = { addEventListener() {}, removeEventListener() {}, confirm: (message) => { confirms.push(message); return false; } };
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
    useLayoutEffect: (callback, deps) => react.useEffect(callback, deps),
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
      StyleSheet: { create: (styles) => styles }, Platform: { OS: platform }, ...animatedStub(),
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
    "expo-document-picker": { __esModule: true },
    "expo-file-system": { File: class {}, Paths: {} },
    "expo-sharing": {},
    "@expo/vector-icons": { Feather: "Feather" },
    "react-native-svg": { __esModule: true, default: "Svg", Line: "Line", Polygon: "Polygon", Rect: "Rect", G: "G", Circle: "Circle", Text: "SvgText" },
    "expo-linear-gradient": { LinearGradient: "LinearGradient" },
    "expo-router": { router: { push: (route) => routes.push(route), dismissTo: (route) => routes.push(route) },
      useFocusEffect: (callback) => { focus = callback; } },
    ...Object.fromEntries(["StageArtwork", "FormationViewerStage", "AnalysisStep", "ProjectOverflowMenu", "ReviewStep", "VideoStep", "WorkflowProgress", "PoseDebugBar"]
      .map((name) => [name, { __esModule: true, default: name }])),
    // 公共组件的动效是呈现，替身见 support/uiStubs.mjs。
    ...uiStubs(element),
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
    storage: stubs["@react-native-async-storage/async-storage"],
    picker: stubs["expo-document-picker"],
    gateWrite() { gate = deferred(); return gate; },
    // 浏览器历史返回走真实的路由守卫。这里只替代 expo-router 的拦截和放行回调。
    guardHistory(busyMessage = null, withAutoSave = false) {
      const { useLeaveGuard } = load("src/hooks/useLeaveGuard.ts");
      const listeners = new Set();
      if (withAutoSave) {
        stubs["react-native"].AppState = {
          addEventListener(_, listener) {
            listeners.add(listener);
            return { remove: () => listeners.delete(listener) };
          },
        };
      }
      const AutoSaver = withAutoSave && load("src/state/ProjectAutoSaver.tsx").default;
      let onBack;
      const history = { left: 0, back: () => onBack(), inactive: () => listeners.forEach(fn => fn("inactive")) };
      const repeat = () => { history.left++; };
      stubs["expo-router"].usePreventRemove = (prevent, handle) => {
        onBack = prevent ? () => handle({ repeat }) : repeat;
        return () => { onBack = repeat; };
      };
      render(() => {
        const actions = hook();
        if (AutoSaver) AutoSaver();
        history.allow = useLeaveGuard({ save: actions.save, busyMessage });
        return actions;
      });
      return history;
    },
    // 编排谱留在栈中，队形编辑页有自己的一份 hook。返回只卸载后者，两页共用真正的 reducer。
    openEditor() {
      let start, editor;
      render(() => {
        const score = hook();
        start = cursor;
        editor = hook();
        return score;
      });
      return {
        get actions() { return editor; },
        back() {
          slots.splice(start).forEach(slot => slot?.cleanup?.());
          render(hook);
        },
      };
    },
    dispatch(action) { state = reducer(state, action); },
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

async function conflictHarness(t) {
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = "web";
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const store = new Map();
  const h = harness(t, "web", store);
  const peer = harness(t, "web", store);
  h.failWrites = peer.failWrites = 0;
  const id = h.state.projectId;
  const key = `choreostage.project.${id}.v2`;
  assert.equal(await h.render().save(), true);
  await peer.load("src/services/projectStorage.ts").loadProject(id);
  peer.state = { ...h.state, revision: 2, choreography: { ...h.state.choreography, title: "Other tab" } };
  assert.equal(await peer.render().save(), true);
  h.state = { ...h.state, revision: 2, choreography: { ...h.state.choreography, title: "My tab" } };
  return { h, key, id, store, original: store.get(key) };
}

test("a stale web draft can be saved as a separate local work, including a retry after storage was full", async t => {
  const { h, key, id, store, original } = await conflictHarness(t);
  assert.equal(await h.render().save({ silent: true }), false);
  assert.match(text(h.dialog()), /另一页.*未保存/);
  assert.equal(h.render().hasUnsavedChanges, true);
  h.failWrites = 1;
  button(h, "另存为新作品").props.onPress();
  await settle();
  assert.match(text(h.dialog()), /另存失败/);
  assert.equal(h.state.projectId, id);
  assert.equal(h.render().hasUnsavedChanges, true);
  const saveCopy = button(h, "另存为新作品");
  saveCopy.props.onPress();
  saveCopy.props.onPress();
  await settle();
  const copyId = h.state.projectId;
  assert.notEqual(copyId, id);
  assert.equal(h.render().hasUnsavedChanges, false);
  assert.match(h.state.choreography.title, /My tab.*副本/);
  assert.equal(h.dialog(), null);
  h.state = { ...h.state, revision: 3, choreography: { ...h.state.choreography, title: "Edited copy" } };
  assert.equal(await h.render().save(), true);
  assert.equal(store.get(key), original);
  assert.equal(JSON.parse(store.get(`choreostage.project.${copyId}.v2`)).project.title, "Edited copy");
  assert.equal(JSON.parse(store.get("choreostage.projects.index.v2")).entries.length, 2);
});

test("conflict dialog keeps the copy open and a newer edit stays dirty until the next save", async t => {
  const { h, key, id, store, original } = await conflictHarness(t);
  const request = h.render().confirmProjectChange();
  await settle();
  assert.match(text(h.dialog()), /另一页/);
  const block = h.gateWrite();
  button(h, "另存为新作品").props.onPress();
  await settle();
  h.state = { ...h.state, revision: 3, choreography: { ...h.state.choreography, title: "While saving" } };
  h.render();
  block.resolve();
  await settle();
  assert.equal(await request, false);
  assert.notEqual(h.state.projectId, id);
  assert.equal(h.state.savedRevision, 2);
  assert.equal(h.state.choreography.title, "While saving");
  assert.equal(h.render().hasUnsavedChanges, true);
  assert.equal(await h.render().save(), true);
  assert.equal(store.get(key), original);
  assert.equal(h.render().hasUnsavedChanges, false);
});

test("older save success cannot label an edit made before or after completion as saved", async t => {
  const store = new Map();
  const h = harness(t, "web", store);
  const key = `choreostage.project.${h.state.projectId}.v2`;
  h.failWrites = 0;
  const block = h.gateWrite();
  const first = h.render().save();
  await settle();
  h.dispatch({ type: "RENAME_PROJECT", payload: "During write" });
  h.render();
  block.resolve();
  assert.equal(await first, true);
  assert.equal(JSON.parse(store.get(key)).project.title, "Unsaved project");
  assert.equal(h.render().hasUnsavedChanges, true);
  assert.notEqual(h.render().saveStatus, "saved");
  assert.equal(await h.render().save(), true);
  assert.equal(h.render().saveStatus, "saved");
  h.dispatch({ type: "RENAME_PROJECT", payload: "After write" });
  assert.equal(JSON.parse(store.get(key)).project.title, "During write");
  assert.notEqual(h.render().saveStatus, "saved");
  assert.equal(await h.render().save(), true);
  assert.equal(JSON.parse(store.get(key)).project.title, "After write");
  assert.equal(h.render().saveStatus, "saved");
});

for (const fail of [false, true]) {
  test(`returning to the score during a copy keeps its ${fail ? "retry" : "identity"} and later edits`, async t => {
    const { h, id, store, key, original } = await conflictHarness(t);
    assert.equal(await h.render().save({ silent: true }), false);
    const editor = h.openEditor();
    const gate = h.gateWrite();
    const copy = editor.actions.saveAsCopy();
    await settle();
    editor.back();
    h.dispatch({ type: "RENAME_PROJECT", payload: "Newer title" });
    h.render();
    if (fail) gate.reject(new Error("disk full"));
    else gate.resolve();
    assert.equal(await copy, !fail);
    if (fail) {
      assert.equal(h.state.projectId, id);
      assert.match(text(h.dialog()), /另存失败/);
      assert.equal(await h.render().saveAsCopy(), true);
    } else {
      assert.notEqual(h.state.projectId, id);
      assert.equal(h.state.savedRevision, 2);
      assert.equal(h.state.choreography.title, "Newer title");
      assert.equal(h.render().hasUnsavedChanges, true);
      assert.notEqual(h.render().saveStatus, "saved");
    }
    const copyId = h.state.projectId;
    assert.notEqual(copyId, id);
    h.dispatch({ type: "RENAME_PROJECT", payload: "Final title" });
    assert.equal(await h.render().save(), true);
    assert.equal(h.state.projectId, copyId);
    assert.equal(JSON.parse(store.get(`choreostage.project.${copyId}.v2`)).project.title, "Final title");
    assert.equal(JSON.parse(store.get("choreostage.projects.index.v2")).entries.length, 2);
    assert.equal(store.get(key), original);
    assert.deepEqual(h.alerts, []);
  });
}

for (const fail of [false, true]) {
  test(`an ordinary save retried in the editor reports ${fail ? "failure" : "success"} on the score after going back`, async t => {
    const h = harness(t);
    assert.equal(await h.render().save({ silent: true }), false);
    const editor = h.openEditor();
    const gate = h.gateWrite();
    const retry = editor.actions.save();
    await settle();
    editor.back();
    if (fail) gate.reject(new Error("disk full"));
    else gate.resolve();
    assert.equal(await retry, !fail);
    assert.equal(h.render().saveStatus, fail ? "error" : "saved");
    assert.equal(h.render().hasUnsavedChanges, fail);
    assert.deepEqual(h.alerts, [], "never pop an alert from an unmounted page");
  });
}

for (const fail of [false, true]) {
  test(`history back during an explicit copy keeps edits without a false failure before ${fail ? "retry" : "success"}`, async t => {
    const { h, id, store, key, original } = await conflictHarness(t);
    assert.equal(await h.render().save({ silent: true }), false);
    const editor = h.openEditor();
    const gate = h.gateWrite();
    t.after(() => gate.resolve());
    const copy = editor.actions.saveAsCopy();
    await settle();
    h.dispatch({ type: "RENAME_PROJECT", payload: "Later edit" });
    editor.back();
    const history = h.guardHistory();
    const draft = h.state;
    history.back();
    await settle();
    history.back();
    await settle();
    assert.equal(history.left, 0);
    assert.equal(h.state, draft);
    assert.equal(h.render().saveStatus, "saving");
    assert.deepEqual(h.alerts, [], "the copy is still writing, so there is no failure or discard decision");
    if (fail) gate.reject(new Error("disk full"));
    else gate.resolve();
    assert.equal(await copy, !fail);
    h.render();
    if (fail) {
      assert.equal(h.state.projectId, id);
      assert.match(text(h.dialog()), /另存失败/);
      history.back();
      await settle();
      assert.deepEqual(h.alerts.map(([title]) => title), ["未能保存"], "a later real failure may ask again");
      h.alerts.pop()[2].find(action => action.text === "留下").onPress();
      await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(h.render().hasUnsavedChanges, true);
      assert.equal(await h.render().saveAsCopy(), true);
    } else {
      assert.equal(h.render().hasUnsavedChanges, true);
      assert.equal(h.state.choreography.title, "Later edit");
    }
    assert.equal(history.left, 0, "a pending back request does not silently leave after the copy finishes");
    assert.notEqual(h.state.projectId, id);
    h.render();
    history.back();
    await settle();
    assert.equal(history.left, 1);
    assert.deepEqual(h.alerts, []);
    assert.equal(h.render().hasUnsavedChanges, false);
    assert.match(JSON.parse(store.get(`choreostage.project.${h.state.projectId}.v2`)).project.title, /^Later edit/);
    assert.equal(JSON.parse(store.get("choreostage.projects.index.v2")).entries.length, 2);
    assert.equal(store.get(key), original);
  });
}

test("a copy started while history back waits for the original write supersedes its failure", async t => {
  const { h, store, key, original } = await conflictHarness(t);
  assert.equal(await h.render().save({ silent: true }), false);
  const history = h.guardHistory();
  const gate = h.gateWrite();
  t.after(() => gate.resolve());
  history.back();
  const copy = h.render().saveAsCopy();
  await settle();
  assert.equal(h.render().saveStatus, "saving");
  assert.deepEqual(h.alerts.map(([title]) => title), []);
  gate.resolve();
  assert.equal(await copy, true);
  assert.equal(history.left, 0);
  assert.equal(h.render().hasUnsavedChanges, false);
  assert.equal(store.get(key), original);
});

test("choosing to keep a copy while a previous discard answer settles cannot discard that draft", async t => {
  const { h, store, key, original } = await conflictHarness(t);
  const history = h.guardHistory();
  history.back();
  await settle();
  h.alerts[0][2].find(action => action.text === "仍然离开").onPress();
  const gate = h.gateWrite();
  t.after(() => gate.resolve());
  const copy = h.render().saveAsCopy();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(history.left, 0);
  assert.equal(h.render().hasUnsavedChanges, true);
  gate.resolve();
  assert.equal(await copy, true);
  assert.equal(store.get(key), original);
});

test("history back rechecks pending copies after a busy-task confirmation", async t => {
  const { h, store, key, original } = await conflictHarness(t);
  const history = h.guardHistory("还在识别");
  history.back();
  const gate = h.gateWrite();
  t.after(() => gate.resolve());
  const copy = h.render().saveAsCopy();
  await settle();
  h.alerts[0][2].find(action => action.text === "放弃并离开").onPress();
  await new Promise(resolve => setTimeout(resolve, 5));
  history.back();
  await settle();
  assert.deepEqual(h.alerts.map(([title]) => title), ["放弃这次识别？"]);
  assert.equal(history.left, 0);
  gate.resolve();
  assert.equal(await copy, true);
  assert.equal(store.get(key), original);
});

test("a different mounted page cannot replace a pending copy with a save or a leave request", async t => {
  const { h, id, store, key, original } = await conflictHarness(t);
  assert.equal(await h.render().save({ silent: true }), false);
  const editor = h.openEditor();
  const gate = h.gateWrite();
  const copy = editor.actions.saveAsCopy();
  await settle();
  const score = h.render();
  const attempts = await Promise.all([settled(score.save()), settled(score.confirmProjectChange()), settled(score.saveAsCopy())]);
  gate.resolve();
  assert.equal(await copy, true);
  await settle();
  assert.deepEqual(attempts, [false, false, false]);
  assert.notEqual(h.state.projectId, id);
  assert.equal(h.render().hasUnsavedChanges, false);
  assert.equal(store.get(key), original);
});

for (const change of ["project", "reopen", "video"]) {
  test(`a copy finishing after the editor closes cannot change the new ${change} or its save feedback`, async t => {
    const { h, id, key, store, original } = await conflictHarness(t);
    assert.equal(await h.render().save({ silent: true }), false);
    const editor = h.openEditor();
    const gate = h.gateWrite();
    const copy = editor.actions.saveAsCopy();
    await settle();
    editor.back();
    if (change === "video") h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///new.mov", format: "mov", duration: 20 } });
    else h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: { projectId: change === "reopen" ? id : "other", isSaved: true,
      project: { title: "Reopened" }, formations: [], videoStatus: "none", videoInfo: null } });
    h.render();
    h.dispatch({ type: "RENAME_PROJECT", payload: "New source" });
    const service = h.load("src/state/projectSaveService.ts");
    service.setProjectSaveStatus("error", h.state.projectId);
    const before = h.state;
    if (change === "project") gate.resolve();
    else gate.reject(new Error("disk full"));
    assert.equal(await copy, false, "an old request can finish on disk but must not report success on the new source");
    assert.equal(h.state, before);
    assert.equal(h.render().saveStatus, "error");
    assert.equal(h.render().saveConflict, undefined);
    assert.equal(service.getProjectSaveStatus(h.state.projectId), "error");
    assert.equal(store.get(key), original);
  });
}

async function queuedDemo(t, platform, automatic) {
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = platform;
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const store = new Map();
  const h = harness(t, platform, store);
  h.failWrites = 0;
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: createEditableProject("demo").choreography });
  const history = h.guardHistory(null, true);
  const save = () => automatic ? history.inactive() : h.render().save({ silent: true });
  const put = h.storage.setItem;
  let indexes = 0;
  h.storage.setItem = async (key, value) => {
    if (key === "choreostage.projects.index.v2" && ++indexes === 2) throw new Error("disk full");
    return put(key, value);
  };
  const gate = h.gateWrite();
  t.after(() => gate.resolve());
  h.dispatch({ type: "RENAME_PROJECT", payload: "First" });
  h.render();
  const first = save();
  await settle();
  h.dispatch({ type: "RENAME_PROJECT", payload: "Second" });
  h.render();
  const second = save();
  gate.resolve();
  await Promise.all([first, second]);
  await settle();
  const storage = h.load("src/services/projectStorage.ts");
  const items = await storage.getProjectList();
  assert.deepEqual(items.map(item => item.title), ["First"]);
  assert.equal(h.render().saveStatus, "error");
  assert.equal(h.render().hasUnsavedChanges, true);
  assert.equal(h.state.choreography.title, "Second");
  return { h, store, storage, history, id: items[0].id };
}

for (const platform of ["web", "ios"]) {
  for (const automatic of [true, false]) {
    test(platform + " queued demo failure retries its committed copy, automatic=" + automatic, async t => {
      const { h, storage, id } = await queuedDemo(t, platform, automatic);
      const createdAt = (await storage.loadProject(id)).createdAt;
      h.dispatch({ type: "RENAME_PROJECT", payload: "Third" });
      assert.equal(await h.render().save({ silent: true }), true);
      assert.equal(h.state.projectId, id);
      assert.equal(h.state.isDemo, false);
      assert.equal(h.render().hasUnsavedChanges, false);
      assert.deepEqual((await storage.getProjectList()).map(item => item.id), [id]);
      const saved = await storage.loadProject(id);
      assert.equal(saved.createdAt, createdAt);
      assert.equal(saved.project.title, "Third");
    });
  }
}

test("relink before the first demo save finishes still uses its copy after the write settles", async t => {
  const h = harness(t);
  h.failWrites = 0;
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: createEditableProject("demo").choreography });
  h.dispatch({ type: "RENAME_PROJECT", payload: "Demo edit" });
  const gate = h.gateWrite();
  t.after(() => gate.resolve());
  const first = h.render().save();
  await settle();
  h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///new.mov", format: "mov", duration: 10 } });
  h.render();
  gate.resolve();
  assert.equal(await first, false);
  assert.equal(h.render().hasUnsavedChanges, true);
  const storage = h.load("src/services/projectStorage.ts");
  const [original] = await storage.getProjectList();
  assert.equal(await h.render().save(), true);
  assert.deepEqual((await storage.getProjectList()).map(item => item.id), [original.id]);
  assert.equal((await storage.loadProject(original.id)).video.duration, 10);
});

test("a newer tab edit of the demo copy requires an explicit independent copy", async t => {
  const { h, store, id, history } = await queuedDemo(t, "web", true);
  const peer = harness(t, "web", store);
  peer.failWrites = 0;
  const file = await peer.load("src/services/projectStorage.ts").loadProject(id);
  const { projectFileToRestoreData } = peer.load("src/services/projectRestore.ts");
  peer.dispatch({ type: "RESTORE_PROJECT_DATA", payload: projectFileToRestoreData(file, {
    projectId: id, videoInfo: null, videoStatus: "none",
  }).choreography });
  peer.dispatch({ type: "RENAME_PROJECT", payload: "Other tab" });
  assert.equal(await peer.render().save(), true);
  const key = `choreostage.project.${id}.v2`;
  const original = store.get(key);
  assert.equal(await h.render().save({ silent: true }), false);
  assert.equal(h.render().saveConflict, "conflict");
  const gate = h.gateWrite();
  t.after(() => gate.resolve());
  const copy = h.render().saveAsCopy();
  await settle();
  history.inactive();
  assert.equal(h.load("src/state/projectSaveService.ts").isSavingProjectCopy(h.state), true);
  gate.resolve();
  assert.equal(await copy, true);
  await settle();
  assert.notEqual(h.state.projectId, id);
  assert.equal(store.get(key), original);
  assert.equal(h.state.savedAsCopyEvent.conflict, true);
  assert.equal(JSON.parse(store.get(`choreostage.project.${h.state.projectId}.v2`)).project.title, "Second（副本）");
});

test("a demo copy can leave after saving before the page has rendered its new id", async t => {
  const h = harness(t);
  h.failWrites = 0;
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: createEditableProject("demo").choreography });
  const original = h.state.projectId;
  h.dispatch({ type: "RENAME_PROJECT", payload: "First copy" });
  assert.equal(await h.render().confirmProjectChange(), true);
  assert.notEqual(h.state.projectId, original);
  assert.equal(h.render().hasUnsavedChanges, false);
});

for (const manualFirst of [false, true]) {
  test(`a demo copy accepts the latest write across a redraw, manual first=${manualFirst}`, async t => {
    const h = harness(t);
    h.failWrites = 0;
    h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: h.load("src/services/projectRestore.ts").createEditableProject("demo").choreography });
    const history = h.guardHistory(null, true);
    const first = h.gateWrite();
    const later = deferred();
    t.after(() => { first.resolve(); later.resolve(); });
    const put = h.storage.setItem;
    let writes = 0;
    h.storage.setItem = async (key, value) => {
      if (key === "choreostage.projects.pending.v2" && ++writes === 2) await later.promise;
      return put(key, value);
    };
    h.dispatch({ type: "RENAME_PROJECT", payload: "First" });
    const actions = h.render();
    const older = manualFirst ? actions.save() : history.inactive();
    await settle();
    h.dispatch({ type: "RENAME_PROJECT", payload: "Second" });
    const newer = h.render();
    const latest = manualFirst ? history.inactive() : newer.confirmProjectChange();
    first.resolve();
    await settle();
    assert.equal(writes, 2);
    assert.equal(h.render().hasUnsavedChanges, true);
    later.resolve();
    if (manualFirst) assert.equal(await older, true);
    else assert.equal(await latest, true);
    await settle();
    assert.equal(h.render().hasUnsavedChanges, false);
    const rows = await h.load("src/services/projectStorage.ts").getProjectList();
    assert.deepEqual(rows.map(row => [row.id, row.title]), [[h.state.projectId, "Second"]]);
  });
}

for (const editAgain of [false, true]) {
  test(`a demo copy finishes rendering during file selection, later edit=${editAgain}`, async t => {
    const h = harness(t);
    h.failWrites = 0;
    h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: h.load("src/services/projectRestore.ts").createEditableProject("demo").choreography });
    h.dispatch({ type: "RENAME_PROJECT", payload: "Saved first" });
    const pick = deferred();
    let picked = false;
    h.picker.getDocumentAsync = () => { picked = true; return pick.promise; };
    const importing = h.render().importProject();
    await settle();
    assert.equal(picked, true);
    assert.equal(h.state.isDemo, false);
    h.render().acknowledgeSaveCreatedCopy();
    if (editAgain) h.dispatch({ type: "RENAME_PROJECT", payload: "Newer edit" });
    h.render();
    const file = { text: async () => JSON.stringify({ version: "1.0", project: { title: "Imported" },
      formations: [{ formationId: "f", name: "Test", videoTime: 0, dancers: [{ id: 1, name: "Dancer 1", x: 36, y: 40 }] }] }) };
    pick.resolve({ canceled: false, assets: [{ uri: "file:///sample.dance", file }] });
    assert.equal(await importing, !editAgain, JSON.stringify(h.alerts));
    assert.equal(h.state.choreography.title, editAgain ? "Newer edit" : "Imported");
  });
}

test("the first demo save and a relink while writing still share one automatic copy", async t => {
  const h = harness(t);
  h.failWrites = 0;
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: createEditableProject("demo").choreography });
  h.dispatch({ type: "RENAME_PROJECT", payload: "Demo edit" });
  const gate = h.gateWrite();
  const first = h.render().save();
  await settle();
  h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///new.mov", format: "mov", duration: 10 } });
  const next = h.render().save();
  gate.resolve();
  assert.equal(await first, false);
  assert.equal(await next, true);
  const storage = h.load("src/services/projectStorage.ts");
  assert.deepEqual((await storage.getProjectList()).map(item => item.id), [h.state.projectId]);
  assert.equal((await storage.loadProject(h.state.projectId)).video.duration, 10);
});

test("a manual success timer cannot clear a later autosave error", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(t);
  h.failWrites = 0;
  assert.equal(await h.render().save(), true);
  h.state = { ...h.state, revision: 2 };
  const service = h.load("src/state/projectSaveService.ts");
  service.setProjectSaveStatus("error", h.state.projectId);
  t.mock.timers.tick(2100);
  assert.equal(service.getProjectSaveStatus(h.state.projectId), "error");
  assert.equal(h.render().saveStatus, "error");
});

test("leaving during an explicit copy cannot supersede it and the saved notice expires on the new ID", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { h, key, id, store, original } = await conflictHarness(t);
  assert.equal(await h.render().save({ silent: true }), false);
  const block = h.gateWrite();
  const saved = h.render().saveAsCopy();
  await settle();
  const leave = h.render().confirmProjectChange();
  block.resolve();
  await settle();
  assert.equal(await saved, true);
  assert.equal(await settled(leave), false);
  assert.notEqual(h.state.projectId, id);
  assert.equal(h.render().saveStatus, "saved");
  assert.equal(store.get(key), original);
  assert.equal(JSON.parse(store.get("choreostage.projects.index.v2")).entries.length, 2);
  t.mock.timers.tick(2100);
  assert.equal(h.render().saveStatus, "idle");
});

test("reloading the same ID clears stale conflict and saving states before the next edit", async t => {
  const { h, id } = await conflictHarness(t);
  assert.equal(await h.render().save({ silent: true }), false);
  for (const status of ["conflict", "saving"]) {
    const service = h.load("src/state/projectSaveService.ts");
    service.setProjectSaveStatus(status, id);
    h.state = { ...h.state, sourceRevision: h.state.sourceRevision + 1, revision: 0, savedRevision: 0 };
    h.render();
    h.state = { ...h.state, revision: 1 };
    assert.equal(h.render().saveStatus, "idle");
    assert.equal(service.getProjectSaveStatus(id), "idle");
  }
});

test("a later background conflict cannot hide a failed explicit copy", async t => {
  const { h, id } = await conflictHarness(t);
  h.render();
  const service = h.load("src/state/projectSaveService.ts");
  const { ProjectChangedError } = h.load("src/services/projectStorage.ts");
  service.setProjectSaveStatus("copy-error", id);
  service.setProjectSaveStatus("error", id, new ProjectChangedError());
  assert.match(text(h.dialog()), /另存失败/);
});

async function failedLeave(t, via) {
  const h = harness(t);
  h.failWrites = 0;
  const history = h.guardHistory(null, true);
  assert.equal(await h.render().save({ silent: true }), true);
  h.render();
  const original = h.disk;
  h.dispatch({ type: "RENAME_PROJECT", payload: "Draft B" });
  h.failWrites = 1;
  const actions = h.render();
  const request = via === "page" ? actions.confirmProjectChange() : history.back();
  await settle();
  assert.equal(h.render().saveStatus, "error");
  if (via === "page") assert.equal(h.render().pendingProjectChange, true);
  else assert.equal(h.alerts[0][0], "未能保存");
  return { h, original, history, request };
}

for (const via of ["page", "history"]) {
  test(`failed leave via ${via} cannot autosave before discard or after leaving`, async t => {
    const { h, original, history, request } = await failedLeave(t, via);
    history.inactive();
    await settle();
    assert.equal(h.disk, original);
    if (via === "page") {
      await h.render().resolveProjectChange("discard");
      assert.equal(await request, true);
      history.allow();
    } else {
      h.alerts[0][2].find(button => button.text === "仍然离开").onPress();
      await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(history.left, 1);
    }
    assert.equal(h.render().hasUnsavedChanges, false);
    history.inactive();
    await settle();
    assert.equal(h.disk, original);
  });
}

test("failed leave via page blocks history until cancelled, then background saves resume", async t => {
  const { h, original, history, request } = await failedLeave(t, "page");
  history.back();
  await settle();
  assert.equal(history.left, 0);
  assert.equal(h.disk, original);
  await h.render().resolveProjectChange("cancel");
  assert.equal(await request, false);
  history.inactive();
  await settle();
  assert.match(h.disk, /Draft B/);
  assert.equal(h.render().hasUnsavedChanges, false);
});

test("failed leave via history blocks a second page request but never a newer edit", async t => {
  const { h, original, history } = await failedLeave(t, "history");
  assert.equal(await h.render().confirmProjectChange(), false);
  assert.equal(h.disk, original);
  h.dispatch({ type: "RENAME_PROJECT", payload: "Draft C" });
  h.render();
  history.inactive();
  await settle();
  assert.match(h.disk, /Draft C/);
  h.alerts[0][2].find(button => button.text === "仍然离开").onPress();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(history.left, 0);
});

test("failed leave via simultaneous page and history shares one decision and releases it on cancel", async t => {
  const h = harness(t);
  const history = h.guardHistory(null, true);
  const request = h.render().confirmProjectChange();
  history.back();
  await settle();
  const page = h.render().pendingProjectChange;
  assert.equal(Number(page) + h.alerts.length, 1);
  history.inactive();
  await settle();
  assert.equal(h.writes, 0);
  if (page) {
    await h.render().resolveProjectChange("cancel");
  } else {
    h.alerts[0][2].find(button => button.style === "cancel").onPress();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(await request, false);
  assert.equal(history.left, 0);
  history.inactive();
  await settle();
  assert.equal(h.render().hasUnsavedChanges, false);
  assert.ok(h.writes > 0);
});

test("failed leave via history cannot dispatch or navigate after unmount", async t => {
  const { h, history } = await failedLeave(t, "history");
  h.unmount();
  h.alerts[0][2].find(button => button.text === "仍然离开").onPress();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(history.left, 0);
  assert.notEqual(h.state.revision, h.state.savedRevision);
});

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
