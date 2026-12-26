import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function createHarness() {
  const store = new Map();
  const alerts = [];
  let cursor = 0;
  let effects = [];
  const slots = [];
  let state;
  let reducer;
  const editor = { currentTime: 0, playbackSpeed: 1, isPlaying: false };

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

  const stubs = {
    react,
    "react/jsx-runtime": { jsx: (t, p) => ({ type: t, props: p ?? {} }), jsxs: (t, p) => ({ type: t, props: p ?? {} }), Fragment: "Fragment" },
    "@react-native-async-storage/async-storage": {
      async getItem(key) { return store.has(key) ? store.get(key) : null; },
      async setItem(key, value) { store.set(key, value); },
      async removeItem(key) { store.delete(key); },
    },
    "react-native": {
      Platform: { OS: "ios" },
      Alert: { alert: (...args) => alerts.push(args) },
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    },
    "expo-file-system": { File: class {}, Directory: class {}, Paths: {} },
    "expo-document-picker": { getDocumentAsync: async () => ({ canceled: true }) },
    "expo-sharing": {},
    useChoreography: {
      useChoreography: () => ({
        state,
        dispatch: (action) => { state = reducer(state, action); },
      }),
    },
    useEditor: {
      useEditor: () => ({ state: editor, dispatch: () => {} }),
      useEditorDispatch: () => () => {},
      useEditorStateRef: () => ({ get current() { return editor; } }),
    },
  };

  const cache = new Map();
  function load(file) {
    const filename = path.resolve(file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    }).outputText;
    const localRequire = (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      if (path.basename(specifier) in stubs) return stubs[path.basename(specifier)];
      if (!specifier.startsWith(".")) return require(specifier);
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base + ".ts", base + ".tsx", path.join(base, "index.ts")].find(existsSync);
      assert.ok(target, `Missing dependency ${base}`);
      return load(target);
    };
    new Function("require", "module", "exports", output)(localRequire, module, module.exports);
    return module.exports;
  }

  const ctx = load("src/state/ChoreographyContext.tsx");
  reducer = ctx.choreographyReducer;
  state = structuredClone(ctx.initialChoreographyState);

  return {
    store,
    alerts,
    load,
    get state() { return state; },
    set state(v) { state = v; },
    dispatch(action) { state = reducer(state, action); return state; },
    render(fn) {
      cursor = 0;
      effects = [];
      const res = fn();
      effects.forEach((e) => e());
      return res;
    },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
  };
}

test("B3 demo opens as saved and unedited view never persists to storage", async () => {
  const h = createHarness();
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  const { hasUnsavedProjectChanges } = h.load("src/state/projectDraft.ts");
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");

  const restored = createEditableProject("demo");
  assert.equal(restored.choreography.isSaved, true);
  assert.equal(restored.choreography.isDemo, true);

  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  assert.equal(h.state.savedRevision, h.state.revision);
  assert.equal(h.state.isDemo, true);
  assert.equal(hasUnsavedProjectChanges(h.state), false);

  const actions = h.render(useProjectFileActions);
  assert.equal(actions.hasUnsavedChanges, false);
  assert.equal(await actions.confirmProjectChange(), true);
  assert.equal(h.store.size, 0, "viewing demo without editing must not write to storage");
  h.unmount();
});

test("B3 first edit on demo saves as a new copy with （副本） suffix and sets lastSaveCreatedCopy", async () => {
  const h = createHarness();
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");
  const storage = h.load("src/services/projectStorage.ts");

  const restored = createEditableProject("demo");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  const originalDemoId = h.state.projectId;
  const formation = h.state.choreography.formations[0];

  // First edit: move a dancer
  h.dispatch({
    type: "UPDATE_FORMATION_DANCERS",
    payload: {
      formationId: formation.formationId,
      dancers: formation.dancers.map((d, i) => (i === 0 ? { ...d, x: 55 } : d)),
    },
  });
  assert.equal(h.render(useProjectFileActions).hasUnsavedChanges, true);

  const saved = await h.render(useProjectFileActions).save();
  assert.equal(saved, true);
  assert.notEqual(h.state.projectId, originalDemoId, "first demo save must assign a new project id");
  assert.equal(h.state.isDemo, false);
  assert.equal(h.state.choreography.title, "群舞队形练习（副本）");

  const afterSave = h.render(useProjectFileActions);
  assert.ok(afterSave.lastSaveCreatedCopy, "must expose copy-created event");
  assert.equal(afterSave.lastSaveCreatedCopy.projectId, h.state.projectId);
  assert.equal(afterSave.lastSaveCreatedCopy.title, "群舞队形练习（副本）");
  afterSave.acknowledgeSaveCreatedCopy();
  assert.equal(h.render(useProjectFileActions).lastSaveCreatedCopy, null);

  // Second edit saves to the SAME copy id (no duplicate project)
  const copyId = h.state.projectId;
  h.dispatch({
    type: "UPDATE_FORMATION_DANCERS",
    payload: {
      formationId: formation.formationId,
      dancers: formation.dancers.map((d, i) => (i === 0 ? { ...d, x: 66 } : d)),
    },
  });
  assert.equal(await h.render(useProjectFileActions).save(), true);
  assert.equal(h.state.projectId, copyId);
  const list = await storage.getProjectList();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, copyId);
  assert.equal(list[0].title, "群舞队形练习（副本）");
  h.unmount();
});

test("B3 first edit on demo after renaming keeps the custom title without appending （副本）", async () => {
  const h = createHarness();
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");

  const restored = createEditableProject("demo");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  const originalDemoId = h.state.projectId;

  h.dispatch({ type: "RENAME_PROJECT", payload: "春晚开场" });
  assert.equal(await h.render(useProjectFileActions).save(), true);
  assert.notEqual(h.state.projectId, originalDemoId);
  assert.equal(h.state.choreography.title, "春晚开场");
  assert.equal(h.render(useProjectFileActions).lastSaveCreatedCopy?.title, "春晚开场");
  h.unmount();
});

test("a just-picked video survives leaving before any scan, without pretending detection has finished", async () => {
  const h = createHarness();
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");
  const storage = h.load("src/services/projectStorage.ts");
  const videoInfo = { uri: "file:///video.mov", mediaPath: "choreostage-media/video-1.mov", duration: 30, format: "mov", selectedAt: 1 };
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: {
    videoInfo, videoStatus: "loaded", calibration: null, formations: [], autoAnalysis: null,
    analysisPreview: null, formationTransitions: [], selectedFormationId: null,
  } });
  assert.equal(await h.render(useProjectFileActions).confirmProjectChange(), true);
  const list = await storage.getProjectList();
  assert.deepEqual(list.map(p => p.id), [h.state.projectId]);
  assert.equal(h.load("src/text/projectCardText.ts").projectStatus(list[0]), "识别没做完，点开接着做");
  const file = await storage.loadProject(h.state.projectId);
  assert.equal(file.video.mediaPath, videoInfo.mediaPath);
  assert.equal(file.video.uri, undefined);
  assert.equal(file.video.scanned, undefined);
  assert.equal(file.video.requiresRelink, false);
  assert.deepEqual(file.formations, []);
  h.unmount();
});

test("B3 hasProjectContent excludes empty and mock video drafts but includes formations, preview, calibration, or custom title", async () => {
  const h = createHarness();
  const { hasProjectContent } = h.load("src/state/projectDraft.ts");
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");

  assert.equal(hasProjectContent(h.state), false);
  h.dispatch({
    type: "RESTORE_PROJECT_DATA",
    payload: {
      videoInfo: { uri: "mock://video.mov", duration: 30, format: "mov", selectedAt: 1 },
      videoStatus: "loaded",
      calibration: null,
      formations: [],
      autoAnalysis: null,
      analysisPreview: null,
      formationTransitions: [],
      selectedFormationId: null,
    },
  });
  assert.equal(hasProjectContent(h.state), false, "a synthetic video alone does not create an empty project");
  assert.equal(await h.render(useProjectFileActions).confirmProjectChange(), true);
  assert.equal(h.store.size, 0, "leaving an otherwise empty mock project must not persist it");

  // Adding calibration makes it non-empty
  const withCalibration = {
    ...h.state,
    calibration: {
      calibrated: true,
      corners: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
      sourceSize: { width: 100, height: 100 },
    },
  };
  assert.equal(hasProjectContent(withCalibration), true);

  // Renaming makes it non-empty
  const withTitle = { ...h.state, choreography: { ...h.state.choreography, title: "已命名草稿" } };
  assert.equal(hasProjectContent(withTitle), true);

  // Adding analysisPreview makes it non-empty
  const withPreview = { ...h.state, analysisPreview: { formations: [] } };
  assert.equal(hasProjectContent(withPreview), true);

  // Adding a formation makes it non-empty
  const withFormation = {
    ...h.state,
    choreography: { ...h.state.choreography, formations: [{ formationId: "f1", name: "队形 1", videoTime: 0, dancers: [] }] },
  };
  assert.equal(hasProjectContent(withFormation), true);
  h.unmount();
});

// 主人 2026-12-25（盲审第六轮 4.1、4.2、4.5）：逐帧找人做完就把作品存下来。以前只导入了视频的作品退出时不入库，
// 等了几分钟的结果跟着没了，回来要重新导入、重新等。
test("逐帧找完人的作品不算空：退出时存下来，存档带着记号，发给别人的文件不带", async () => {
  const h = createHarness();
  const { hasProjectContent } = h.load("src/state/projectDraft.ts");
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");
  const storage = h.load("src/services/projectStorage.ts");
  h.dispatch({
    type: "RESTORE_PROJECT_DATA",
    payload: {
      videoInfo: { uri: "file:///video.mov", mediaPath: "choreostage-media/video-1.mov", duration: 30, format: "mov", selectedAt: 1 },
      videoStatus: "loaded", calibration: null, formations: [], autoAnalysis: null, analysisPreview: null,
      formationTransitions: [], selectedFormationId: null,
    },
  });
  const empty = h.state;
  h.dispatch({ type: "MARK_VIDEO_SCANNED", payload: { uri: "file:///another.mov" } });
  assert.equal(h.state, empty, "别的视频的记号不算数");

  h.dispatch({ type: "MARK_VIDEO_SCANNED", payload: { uri: "file:///video.mov" } });
  assert.equal(h.state.videoInfo.scanned, true);
  assert.equal(hasProjectContent(h.state), true);
  assert.notEqual(h.state.revision, empty.revision, "算一次改动，自动保存才会动");
  assert.equal(h.state.sourceRevision, empty.sourceRevision, "不算换了视频：识别手里的逐帧结果不能因此被扔掉");
  const marked = h.state;
  h.dispatch({ type: "MARK_VIDEO_SCANNED", payload: { uri: "file:///video.mov" } });
  assert.equal(h.state, marked, "已经有记号就不再算改动");
  h.dispatch({ type: "SET_VIDEO_DURATION", payload: { uri: "file:///video.mov", duration: 31 } });
  assert.equal(h.state.videoInfo.scanned, true, "量出真实时长时记号还在");

  const editor = { currentTime: 0, playbackSpeed: 1, isPlaying: false };
  assert.equal(storage.stateToProjectFile(h.state, editor).video.scanned, true);
  assert.equal("scanned" in JSON.parse(storage.exportProjectJSON(h.state, editor)).video, false,
    "逐帧结果只在这台手机上，发给别人的文件不说「找完人了」");

  assert.equal(await h.render(useProjectFileActions).confirmProjectChange(), true);
  assert.equal(h.store.size > 0, true, "离开时存下来了");
  assert.equal([...h.store.values()].some((value) => String(value).includes('"scanned":true')), true);

  // 换了视频：新视频还没找过人
  h.dispatch({ type: "REPLACE_VIDEO", payload: { uri: "file:///new.mov", duration: 20, format: "mov", selectedAt: 2 } });
  assert.equal(h.state.videoInfo.scanned, undefined);
  h.unmount();
});

// 主人 2026-12-25（盲审第七轮 1.4）：点名每点完一次就存。作品里的字段是 unfinishedNaming。
test("点到一半的点名：跟着作品存档、读回来还在；换视频、出结果就清掉，发给别人的文件不带", async () => {
  const h = createHarness();
  const storage = h.load("src/services/projectStorage.ts");
  const { projectFileToRestoreData } = h.load("src/services/projectRestore.ts");
  const { hasProjectContent } = h.load("src/state/projectDraft.ts");
  const editor = { currentTime: 0, playbackSpeed: 1, isPlaying: false };
  const uri = "file:///video.mov";
  h.dispatch({ type: "REPLACE_VIDEO", payload: { uri, duration: 30, format: "mov", selectedAt: 1 } });
  const line = { a: { x: .1, y: 0 }, b: { x: .1, y: 1 }, sidePoint: { x: 0, y: .5 } };
  const naming = { expectedPeople: 2, skipped: [4.5], mirrorExclusion: line, finished: true,
    clicks: [{ pts: 3, points: [{ dancer: 1, x: .3, y: .5 }, { dancer: 2, x: .6, y: .5 }] }, { pts: 9, points: [{ dancer: 1, x: .4, y: .5 }] }] };
  const before = h.state;
  h.dispatch({ type: "SAVE_NAMING", payload: { uri: "file:///another.mov", naming } });
  h.dispatch({ type: "SAVE_NAMING", payload: { uri, naming: null } });
  assert.equal(h.state, before, "别的视频的点名不算；本来就没有，清一遍也不算改动");
  h.dispatch({ type: "SAVE_NAMING", payload: { uri, naming } });
  assert.notEqual(h.state.revision, before.revision);
  assert.equal(h.state.sourceRevision, before.sourceRevision);
  assert.equal(hasProjectContent(h.state), true);

  const text = JSON.stringify(storage.stateToProjectFile(h.state, editor));
  assert.deepEqual(storage.importProjectJSON(text).unfinishedNaming, naming);
  assert.equal("unfinishedNaming" in JSON.parse(storage.exportProjectJSON(h.state, editor)), false, "配着自己手机上的视频，发给别人没用");
  const restored = projectFileToRestoreData(storage.importProjectJSON(text), { videoInfo: h.state.videoInfo, videoStatus: "loaded", projectId: "p" });
  assert.deepEqual(restored.choreography.unfinishedNaming, naming);

  // 坏了的当没点过：拿半对的点去认人，编号会整段错。
  const broken = (change) => storage.importProjectJSON(JSON.stringify({ ...JSON.parse(text), unfinishedNaming: { ...naming, ...change } }));
  for (const change of [{ expectedPeople: 0 }, { expectedPeople: 99 }, { expectedPeople: 1 }, { clicks: [] }, { clicks: [{ pts: "3", points: [] }] }]) {
    const file = broken(change);
    assert.ok(file, "作品照常打开");
    assert.equal(file.unfinishedNaming, undefined, JSON.stringify(change));
  }
  assert.equal(broken({ mirrorExclusion: { a: { x: 9, y: 0 } } }).unfinishedNaming.mirrorExclusion, null, "镜子线坏了只丢线");
  assert.equal(storage.importProjectJSON(JSON.stringify({ ...JSON.parse(text), unfinishedNaming: undefined })).unfinishedNaming, undefined, "旧文件没有这一项");

  // 重新选同一段视频（原文件找不到了）：识别结果都留着，点过的也留着。
  h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///again.mov", duration: 30, format: "mov", selectedAt: 2 } });
  assert.deepEqual(h.state.unfinishedNaming, naming);
  const half = h.state;
  h.dispatch({ type: "REPLACE_VIDEO", payload: { uri: "file:///new.mov", duration: 20, format: "mov", selectedAt: 3 } });
  assert.equal(h.state.unfinishedNaming, null, "换了一段视频：原来点的不算数");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: { ...restored.choreography, videoInfo: half.videoInfo } });
  assert.deepEqual(h.state.unfinishedNaming, naming);
  h.unmount();
});
