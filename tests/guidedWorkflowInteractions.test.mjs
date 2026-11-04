import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

// Native widgets are host nodes; execute production components and their callbacks.
function harness(initialState, overrides = {}) {
  let state = initialState;
  let cursor = 0;
  const slots = [];
  let effects = [];
  let focusCleanup;
  const actions = [];
  const routes = [];
  const alerts = [];
  const prompts = [];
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
    cancel() {}, apply() {}, retry: async () => {}, run: async () => {},
    ...overrides.analysis,
  };
  const stubs = {
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-native": {
      ...Object.fromEntries(["Pressable", "ScrollView", "Text", "View", "SafeAreaView"].map((name) => [name, name])),
      StyleSheet: { create: (styles) => styles },
      Alert: { alert: (...args) => alerts.push(args), prompt: (...args) => prompts.push(args) },
      Platform: { OS: overrides.platform ?? "web" },
    },
    "@expo/vector-icons": { Feather: "Feather" },
    "expo-router": {
      router: { push: (route) => { navigationPlayback.push(editor.isPlaying); routes.push(route); },
        dismissTo: (route) => { navigationPlayback.push(editor.isPlaying); routes.push(route); } },
      useFocusEffect: (callback) => react.useEffect(() => {
        const cleanup = callback();
        let active = true;
        focusCleanup = () => {
          if (!active) return;
          active = false;
          cleanup?.();
        };
        return focusCleanup;
      }, [callback]),
    },
    useChoreography: { useChoreography: () => ({ state, dispatch }) },
    useEditor: {
      useEditor: () => ({ state: editor, dispatch: editorDispatch }),
      useEditorDispatch: () => editorDispatch,
      useEditorStateRef: () => ({ get current() { return editor; } }),
    },
    useVideoPicker: { useVideoPicker: () => ({ pickVideo: overrides.pickVideo ?? (async () => ({ status: "cancel" })) }) },
    useProjectFileActions: { useProjectFileActions: () => ({ confirmProjectChange: async () => true, cancelPendingImport() {}, cancelPendingProjectChange() {} }) },
    useAutoFormationAnalysis: { useAutoFormationAnalysis: () => controllers },
    ChoreoPose: {
      getConfiguredNativePoseEngine: () => "mediapipe",
      runNativeAutoFormationAnalysis: overrides.runNative ?? (async () => { throw new Error("decode failed"); }),
    },
    ...Object.fromEntries(["VideoPanel", "FormationReviewSequence", "ReviewStep", "VideoStep", "AnalysisStep", "WorkflowProgress", "ProjectOverflowMenu"].map((name) => [name, { __esModule: true, default: name }])),
    // Entry animation is presentation only; render its children as a plain container.
    FadeInView: { __esModule: true, default: "FadeInView" },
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
    load, actions, routes, alerts, prompts, controllers, dispatch, react, editor, navigationPlayback,
    blur() { focusCleanup?.(); },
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
      const result = component(props);
      effects.forEach(({ slot }) => slot.cleanup?.());
      effects.forEach(({ slot, callback }) => { slot.cleanup = callback(); });
      return result;
    },
  };
}

test("effect harness cleans changed effects before new setup and only once on unmount", () => {
  const h = harness();
  const calls = [];
  const component = ({ version }) => {
    for (const name of ["first", "second"]) h.react.useEffect(() => {
      calls.push(`setup ${name} ${version}`);
      return () => calls.push(`cleanup ${name} ${version}`);
    }, [version]);
  };
  h.render(component, { version: 1 });
  h.render(component, { version: 1 });
  h.render(component, { version: 2 });
  assert.deepEqual(calls, ["setup first 1", "setup second 1", "cleanup first 1", "cleanup second 1", "setup first 2", "setup second 2"]);
  h.unmount();
  h.unmount();
  assert.deepEqual(calls.slice(6), ["cleanup first 2", "cleanup second 2"]);
});

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}

function manualProject() {
  const base = harness().state;
  return {
    ...base,
    choreography: { ...base.choreography, formations: [{
      formationId: "manual-1", name: "Manual", videoTime: 2,
      dancers: [{ id: 1, name: "One", x: 20, y: 80 }],
      isAIGenerated: false, isManuallyEdited: true,
    }] },
  };
}

test("reopened manual project opens its existing formation without a video", () => {
  const h = harness(manualProject());
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = find(h.render(screen), (node) => node.type === "ReviewStep");
  assert.ok(review, "Existing manual work must show the review sequence");
  review.props.onOpenFormation("manual-1");
  assert.equal(h.state.selectedFormationId, "manual-1");
  assert.deepEqual(h.routes[0], { pathname: "/formation/[formationId]", params: { formationId: "manual-1" } });
});

test("opening, creating and leaving formations pause before navigation", async () => {
  for (const action of ["onOpenFormation", "onCreateFormation", "home"]) {
    const h = harness(manualProject(), { editor: { isPlaying: true, currentTime: 13 } });
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    const tree = h.render(screen);
    if (action === "home") await find(tree, (node) => node.props?.accessibilityLabel === "返回首页").props.onPress();
    else find(tree, (node) => node.type === "ReviewStep").props[action]("manual-1");
    assert.deepEqual(h.navigationPlayback, [false], action);
    assert.equal(h.editor.isPlaying, false);
    if (action === "onCreateFormation") assert.equal(h.state.choreography.formations.at(-1).videoTime, 13);
  }
});

test("retry selection pauses and seeks to zero before starting analysis", async () => {
  let observed;
  const h = harness(manualProject(), { editor: { isPlaying: true, currentTime: 13 }, analysis: {
    retry: async () => { observed = { ...h.editor }; },
  } });
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = find(h.render(screen), (node) => node.type === "ReviewStep");
  await review.props.onRetryAnalysis();
  assert.equal(observed.isPlaying, false);
  assert.equal(observed.currentTime, 0);
});

test("zero-result preview never announces ready and does not replace current formations", () => {
  for (const withExisting of [false, true]) {
    const state = manualProject();
    if (!withExisting) state.choreography.formations = [];
    state.reviewSource = "preview";
    state.analysisPreview = { formations: [], formationTransitions: [], frames: [],
      targetCoverage: { totalFrameCount: 66, usableFrameCount: 1, firstRejectedTime: 0.9843166666666666 } };
    if (process.env.CHOREO_REAL_EXPORT) {
      state.analysisPreview = JSON.parse(readFileSync(process.env.CHOREO_REAL_EXPORT, "utf8")).analysisPreview;
    }
    const originalPreview = JSON.stringify(state.analysisPreview);
    const h = harness(state);
    const screen = h.load("src/components/workflow/ReviewStep.tsx").default;
    const tree = h.render(screen, { pendingApplication: true });
    assert.ok(find(tree, (node) => node.type === "Text" && node.props.children === "未生成可用队形"));
    assert.equal(find(tree, (node) => node.type === "Text" && node.props.children === "队形已经准备好"), null);
    assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "使用这些队形"), null);
    assert.equal(JSON.stringify(h.state.analysisPreview), originalPreview);
    assert.equal(h.state.choreography.formations.length, withExisting ? 1 : 0);
  }
});

test("leaving analysis or restoring another project ignores late success and failure", async () => {
  for (const leave of ["blur", "unmount", "restore", "relink"]) {
    for (const fails of [false, true]) {
      let complete;
      const h = harness(manualProject(), { runNative: () => new Promise((resolve, reject) => {
        complete = fails ? reject : resolve;
      }) });
      const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
      const run = h.render(hook).run({ uri: "file:///old.mov", duration: 30 });
      await Promise.resolve();
      selectTargets(h, hook);
      await Promise.resolve();
      if (leave === "restore") {
        h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: {
          videoInfo: { uri: "file:///new.mov" }, videoStatus: "loaded", calibration: null,
          confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, formations: [],
          formationMarkers: [], selectedFormationId: null,
        } });
        h.render(hook);
      } else if (leave === "relink") {
        h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///relinked.mov" } });
        h.render(hook);
      } else h[leave]();
      complete(fails ? new Error("late error") : { formations: manualProject().choreography.formations, formationTransitions: [] });
      await run;
      assert.equal(h.state.analysisPreview ?? null, null, leave);
      assert.equal(h.state.autoAnalysis, null, leave);
      assert.equal(h.alerts.length, 0, `${leave} must suppress late alerts`);
    }
  }
});

function selectTargets(h, hook, count = 4) {
  for (let i = 0; i < count; i++) h.render(hook).selectTarget({ x: (i + 1) / (count + 1), y: .5 });
  h.render(hook).confirmTargets();
}

test("analysis waits for explicit first-frame selection and forwards numbered points", async () => {
  let received;
  const h = harness(manualProject(), { runNative: async (request) => {
    received = request;
    return { formations: manualProject().choreography.formations, formationTransitions: [] };
  } });
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const pending = h.render(hook).run({ uri: "file:///three-performers.mov", duration: 65 });
  await Promise.resolve();
  assert.equal(received, undefined);
  assert.equal(h.render(hook).targetSelection.expectedPeople, 4);
  h.render(hook).confirmTargets();
  await Promise.resolve();
  assert.equal(received, undefined, "partial selection must not enter native code");
  selectTargets(h, hook);
  await pending;
  assert.deepEqual(received.targetPoints, [1, 2, 3, 4].map((n) => ({ x: n / 5, y: .5 })));
  assert.equal(h.render(hook).targetSelection, null);
});

test("cancel, source change and leaving settle pending selection without native calls", async () => {
  for (const leave of ["cancel", "blur", "unmount", "relink"]) {
    let nativeCalls = 0;
    const h = harness(manualProject(), { runNative: async () => { nativeCalls++; } });
    const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    const pending = h.render(hook).run({ uri: "file:///old.mov", duration: 65 });
    await Promise.resolve();
    const old = h.render(hook);
    if (leave === "cancel") old.cancel();
    else if (leave === "relink") {
      h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///new.mov" } });
      h.render(hook);
    } else h[leave]();
    old.confirmTargets();
    await pending;
    assert.equal(nativeCalls, 0, leave);
  }
});

test("zero safe formations retain raw analysis for export instead of losing diagnostics", async () => {
  const diagnosticRun = { formations: [], formationTransitions: [], frames: [{ timestamp: 0 }],
    targetCoverage: { usableFrameCount: 0, totalFrameCount: 66, firstRejectedTime: 0 } };
  const h = harness(manualProject(), { runNative: async () => diagnosticRun });
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const pending = h.render(hook).run({ uri: "file:///failed-targets.mov", duration: 65 });
  await Promise.resolve();
  selectTargets(h, hook);
  await pending;
  assert.equal(h.state.analysisPreview, diagnosticRun);
  assert.equal(h.state.choreography.formations[0].formationId, "manual-1");
  assert.match(h.alerts[0][0], /不足|未生成/);
});

test("reducer rejects stale analysis tickets after a source change or newer request", () => {
  const h = harness(manualProject());
  const ticket = { sourceRevision: h.state.sourceRevision, requestId: "old" };
  h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: ticket });
  h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: { ...ticket, requestId: "new" } });
  const before = h.state;
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", ticket, payload: {
    applicationStatus: "preview", formations: manualProject().choreography.formations,
  } });
  assert.equal(h.state, before);
});

test("an invalid iOS dancer prompt cannot alert after cancellation or leaving its source", async () => {
  for (const leave of ["cancel", "blur", "unmount", "restore", "relink"]) {
    let nativeCalls = 0;
    const h = harness(manualProject(), { platform: "ios", runNative: async () => { nativeCalls++; } });
    const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    const run = h.render(hook).run({ uri: "file:///old.mov", duration: 30 });
    const submit = h.prompts[0][2].find((button) => button.text === "开始分析").onPress;
    if (leave === "cancel") h.render(hook).cancel();
    else if (leave === "restore" || leave === "relink") {
      h.dispatch(leave === "restore" ? { type: "RESTORE_PROJECT_DATA", payload: {
        videoInfo: null, videoStatus: "idle", calibration: null, confirmedIds: [],
        correctionPointsMap: {}, correctedPathsMap: {}, formations: [], formationMarkers: [], selectedFormationId: null,
      } } : { type: "RELINK_VIDEO", payload: { uri: "file:///original.mov" } });
      h.render(hook);
    } else h[leave]();
    const before = h.state;
    submit("invalid");
    await run;
    assert.equal(nativeCalls, 0, leave);
    assert.equal(h.state, before, leave);
    assert.deepEqual(h.alerts, [], `${leave}: stale prompt must not show a new validation alert`);
  }
  const current = harness(manualProject(), { platform: "ios" });
  const hook = current.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const run = current.render(hook).run({ uri: "file:///current.mov", duration: 30 });
  current.prompts[0][2][1].onPress("invalid");
  await run;
  assert.equal(current.alerts[0][0], "人数无效");
  assert.equal(current.state.activeAnalysisRequestId, null);
});

test("a newer reducer request suppresses old hook success and failure alerts", async () => {
  for (const fails of [false, true]) {
    let complete;
    const h = harness(manualProject(), { runNative: () => new Promise((resolve, reject) => {
      complete = fails ? reject : resolve;
    }) });
    const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    const run = h.render(hook).run({ uri: "file:///old.mov", duration: 30 });
    await Promise.resolve();
    selectTargets(h, hook);
    await Promise.resolve();
    h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: { sourceRevision: h.state.sourceRevision, requestId: "newer-owner" } });
    h.render(hook);
    const before = h.state;
    const actionCount = h.actions.length;
    complete(fails ? new Error("stale failure") : { formations: manualProject().choreography.formations, formationTransitions: [] });
    await run;
    assert.equal(h.state, before);
    assert.equal(h.actions.length, actionCount);
    assert.deepEqual(h.alerts, []);
  }
});

test("cancel then retry keeps the new analysis active when the old result arrives", async () => {
  for (const fails of [false, true]) {
    const pending = [];
    const state = manualProject();
    state.videoInfo = { uri: "file:///current.mov", duration: 30 };
    const h = harness(state, { runNative: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) });
    const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    const oldRun = h.render(hook).run(state.videoInfo);
    await Promise.resolve();
    selectTargets(h, hook);
    await Promise.resolve();
    h.render(hook).cancel();
    const retry = h.render(hook).retry();
    await Promise.resolve();
    selectTargets(h, hook);
    await Promise.resolve();
    const active = h.state.activeAnalysisRequestId;
    const before = h.state;
    pending[0][fails ? "reject" : "resolve"](fails ? new Error("old failure") : { formations: state.choreography.formations, formationTransitions: [] });
    await oldRun;
    assert.equal(h.state, before);
    assert.equal(h.state.activeAnalysisRequestId, active);
    assert.equal(h.render(hook).status, "running");
    assert.deepEqual(h.alerts, []);
    const analysis = { applicationStatus: "preview", formations: state.choreography.formations, formationTransitions: [] };
    pending[1].resolve(analysis);
    await retry;
    assert.equal(h.state.analysisPreview, analysis);
    assert.equal(h.state.activeAnalysisRequestId, null);
    assert.equal(h.render(hook).status, "success");
    assert.deepEqual(h.alerts.map((args) => args[0]), ["分析完成，请核对覆盖范围"]);
  }
});

test("keeping current work retains a separate preview and allows reopening and undoing application", () => {
  const h = harness(manualProject());
  const preview = { applicationStatus: "preview", processedAt: "preview-1", frames: [], sampleFps: 1,
    formations: [{ ...manualProject().choreography.formations[0], formationId: "preview-1" }],
    formationMarkers: [], formationTransitions: [], segments: [],
  };
  const current = h.state.choreography.formations;
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: preview });
  assert.equal(h.state.autoAnalysis, null);
  assert.equal(h.state.analysisPreview, preview);
  assert.equal(h.state.choreography.formations, current);
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  h.render(hook).apply();
  h.alerts.at(-1)[2].find((button) => button.style === "cancel").onPress();
  assert.equal(h.state.reviewSource, "current");
  assert.equal(h.state.analysisPreview, preview);
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "preview" });
  h.render(hook).apply();
  h.alerts.at(-1)[2].find((button) => button.style === "destructive").onPress();
  assert.equal(h.state.choreography.formations, preview.formations);
  assert.equal(h.state.analysisPreview, null);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations, current);
  assert.equal(h.state.analysisPreview, preview);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations, preview.formations);
});

test("review switches between editable current formations and the retained preview", () => {
  const state = manualProject();
  state.analysisPreview = { applicationStatus: "preview", formations: [{ ...state.choreography.formations[0], formationId: "pending" }], formationTransitions: [], frames: [], sampleFps: 1 };
  state.reviewSource = "preview";
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: true, onSelectReviewSource: (source) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload: source }) };
  h.render(component, props);
  let tree = h.render(component, props);
  assert.deepEqual(find(tree, (node) => node.type === "FormationReviewSequence").props.formations.map((f) => f.formationId), ["pending"]);
  find(tree, (node) => node.props?.accessibilityLabel === "当前队形").props.onPress();
  h.render(component, props);
  tree = h.render(component, props);
  assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "打开编辑").props.disabled, false);
  assert.deepEqual(find(tree, (node) => node.type === "FormationReviewSequence").props.formations.map((f) => f.formationId), ["manual-1"]);
  find(tree, (node) => node.props?.accessibilityLabel === "分析预览").props.onPress();
  assert.equal(h.state.reviewSource, "preview");
});

function renderedText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join(" ");
  return renderedText(node.props?.children);
}

function luminance(hex) {
  const rgb = hex.replace("#", "").match(/../g).map((channel) => parseInt(channel, 16) / 255);
  const linear = rgb.map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
}

test("selected review source uses readable colors and keeps its selected state", () => {
  const state = manualProject();
  state.analysisPreview = { formations: state.choreography.formations, formationTransitions: [], frames: [], sampleFps: 1 };
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onSelectReviewSource: (source) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload: source }) };
  for (const label of ["当前队形", "分析预览"]) {
    let tree = h.render(component, props);
    find(tree, (node) => node.props?.accessibilityLabel === label).props.onPress();
    tree = h.render(component, props);
    const button = find(tree, (node) => node.props?.accessibilityLabel === label);
    assert.equal(button.props.accessibilityState.selected, true);
    assert.equal(button.props["aria-selected"], true);
    const foreground = luminance(button.props.children.props.style.color);
    const background = luminance(button.props.style.backgroundColor);
    assert.ok((Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) >= 4.5);
  }
});

test("preview guidance matches available actions with and without current work or video", () => {
  for (const hasCurrent of [true, false]) for (const hasVideo of [true, false]) {
    const state = manualProject();
    const preview = state.choreography.formations.map((f) => ({ ...f, formationId: "preview" }));
    if (!hasCurrent) state.choreography.formations = [];
    state.analysisPreview = { formations: preview, formationTransitions: [], frames: [], sampleFps: 1 };
    state.reviewSource = "preview";
    state.videoStatus = hasVideo ? "loaded" : "none";
    state.videoInfo = hasVideo ? { uri: "file:///video.mov", duration: 10 } : null;
    const h = harness(state);
    const component = h.load("src/components/workflow/ReviewStep.tsx").default;
    const props = { pendingApplication: true, onSelectReviewSource: (source) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload: source }) };
    h.render(component, props);
    const tree = h.render(component, props);
    assert.match(renderedText(tree), /分析预览 · 尚未采用/);
    assert.doesNotMatch(renderedText(tree), /可以继续编辑|进入编辑页微调/);
    assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "打开编辑"), null);
    if (hasCurrent) {
      find(tree, (node) => node.props?.accessibilityLabel === "返回当前队形").props.onPress();
      assert.equal(h.state.reviewSource, "current");
    } else {
      assert.match(renderedText(tree), /采用后才能编辑/);
      assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "返回当前队形"), null);
    }
  }
});

test("preview identity correction never changes a current formation with the same id", () => {
  const current = manualProject();
  const formation = current.choreography.formations[0];
  const issue = { issueId: "identity", dancerId: 1, reason: "identity-ambiguous", status: "open",
    candidateDancerIds: [1, 2], sourceTrackIds: [], startTime: 0, endTime: 2, confidence: .4 };
  formation.dancers.push({ id: 2, name: "Two", x: 80, y: 80 });
  formation.reviewIssues = [issue];
  current.analysisPreview = { applicationStatus: "preview", processedAt: "new", frames: [], sampleFps: 1,
    formations: [{ ...formation }], formationMarkers: [], formationTransitions: [], segments: [] };
  const h = harness(current);
  h.dispatch({ type: "RESOLVE_FORMATION_REVIEW_ISSUE", target: { source: "preview", processedAt: "new" },
    payload: { formationId: formation.formationId, issueId: "identity", dancerId: 2 } });
  assert.equal(h.state.choreography.formations[0], formation);
  assert.equal(h.state.analysisPreview.formations[0].dancers[0].x, 80);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.analysisPreview.formations[0].dancers[0].x, 20);
});

test("undoing a current edit preserves a preview generated afterwards", () => {
  const h = harness(manualProject());
  const formation = h.state.choreography.formations[0];
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: formation.formationId,
    dancers: formation.dancers.map((dancer) => ({ ...dancer, x: 30 })) } });
  const preview = { applicationStatus: "preview", processedAt: "latest", formations: [formation], formationMarkers: [], formationTransitions: [], segments: [] };
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: preview });
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 20);
  assert.equal(h.state.analysisPreview, preview);
  const newer = { ...preview, processedAt: "newer" };
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: newer });
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 30);
  assert.equal(h.state.analysisPreview, newer);
});

test("analysis failure stays visible alongside existing manual work", () => {
  const h = harness(manualProject(), { analysis: { status: "failed", error: "30 frames failed" } });
  const tree = h.render(h.load("src/screens/GuidedProjectEditor.tsx").default);
  const review = find(tree, (node) => node.type === "ReviewStep");
  assert.ok(review);
  assert.equal(review.props.analysisError, "30 frames failed");
});

test("formation list provides a home action without changing project content", async () => {
  const h = harness(manualProject());
  const before = h.state;
  const tree = h.render(h.load("src/screens/GuidedProjectEditor.tsx").default);
  await find(tree, (node) => node.props?.accessibilityLabel === "返回首页").props.onPress();
  assert.deepEqual(h.routes, ["/"]);
  assert.equal(h.state, before);
});

test("manual project can return to video preparation and then its formations", () => {
  const h = harness(manualProject());
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = find(h.render(screen), (node) => node.type === "ReviewStep");
  assert.equal(typeof review.props.onPrepareVideo, "function");
  review.props.onPrepareVideo();
  const video = find(h.render(screen), (node) => node.type === "VideoStep");
  assert.ok(video, "Video preparation and calibration stay reachable");
  video.props.onReviewFormations();
  assert.ok(find(h.render(screen), (node) => node.type === "ReviewStep"));
});

test("relink callback distinguishes success from canceled and failed picks", async () => {
  for (const status of ["cancel", "load_failed", "success"]) {
    let canceled = 0;
    const videoInfo = { uri: "file:///original.mov", duration: 30, format: "mov" };
    const h = harness(undefined, {
      pickVideo: async () => ({ status, videoInfo }),
      analysis: { cancel: () => { canceled++; } },
    });
    const tree = h.render(h.load("src/screens/GuidedProjectEditor.tsx").default);
    const step = find(tree, (node) => node.type === "VideoStep");
    step.props.onRelinkVideo();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(canceled, status === "success" ? 1 : 0);
    assert.deepEqual(h.actions.map((action) => action.type), status === "success" ? ["RELINK_VIDEO"] : []);
  }
});

test("empty stored preview cannot reach the replacement confirmation", () => {
  const state = manualProject();
  state.analysisPreview = { applicationStatus: "preview", formations: [] };
  const h = harness(state);
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  h.render(hook).apply();
  assert.equal(h.actions.length, 0);
  assert.equal(h.alerts[0][0], "无法应用分析");
  assert.equal(h.alerts.some((args) => args[2]?.some((button) => button.style === "destructive")), false);
});

test("failed analysis preserves existing work and cancel ignores its late result", async () => {
  const state = manualProject();
  const h = harness(state);
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const failedRun = h.render(hook).run({ uri: "file:///video.mov", duration: 30 });
  await Promise.resolve();
  selectTargets(h, hook);
  await failedRun;
  const failed = h.render(hook);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /decode failed/);
  assert.deepEqual(h.state, state);
  assert.equal(h.actions.some((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS"), false);

  let finish;
  const late = harness(state, { runNative: () => new Promise((resolve) => { finish = resolve; }) });
  const lateHook = late.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const run = late.render(lateHook).run({ uri: "file:///old.mov", duration: 30 });
  await Promise.resolve();
  selectTargets(late, lateHook);
  await Promise.resolve();
  late.render(lateHook).cancel();
  finish({ formations: state.choreography.formations, formationTransitions: [] });
  await run;
  assert.equal(late.actions.some((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS"), false);
  assert.equal(late.render(lateHook).status, "idle");
});

test("missing video blocks identity confirmation while leaving manual editing reachable", () => {
  const state = manualProject();
  const formation = state.choreography.formations[0];
  formation.dancers.push({ id: 2, name: "Two", x: 80, y: 80 });
  formation.needsReview = true;
  formation.reviewIssues = [{ issueId: "identity-1", dancerId: 1, reason: "identity-ambiguous", status: "open", candidateDancerIds: [1, 2], sourceTrackIds: ["track-1"], startTime: 0, endTime: 2, confidence: 0.5 }];
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  let resolved = 0;
  let opened;
  let relinked = false;
  let prepared = false;
  const props = { pendingApplication: false, onResolveIssue: () => { resolved++; }, onOpenFormation: (id) => { opened = id; }, onRelinkVideo: () => { relinked = true; }, onPrepareVideo: () => { prepared = true; } };
  h.render(component, props);
  const tree = h.render(component, props);
  const identityButton = find(tree, (node) => node.props?.accessibilityLabel === "改为舞者 2");
  assert.ok(!identityButton || identityButton.props.disabled, "Identity controls require a playable video");
  identityButton?.props.onPress();
  assert.equal(resolved, 0);
  const edit = find(tree, (node) => node.props?.accessibilityLabel === "打开编辑");
  assert.ok(edit && !edit.props.disabled);
  edit.props.onPress();
  assert.equal(opened, "manual-1");
  const relink = find(tree, (node) => node.props?.accessibilityLabel === "重新关联视频");
  assert.ok(relink, "A missing source needs a visible relink action in Review");
  relink.props.onPress();
  assert.equal(relinked, true);
  const prepare = find(tree, (node) => node.props?.accessibilityLabel === "视频与分析");
  assert.ok(prepare);
  prepare.props.onPress();
  assert.equal(prepared, true);
});
