import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function createHarness({ platform = "ios" } = {}) {
  const store = new Map();
  const disk = new Map();
  const appStateListeners = new Set();
  const alerts = [];
  let cursor = 0;
  let effects = [];
  const slots = [];
  let editor = { currentTime: 4, playbackSpeed: 1, isPlaying: false };
  let state;
  let reducer;
  const dispatched = [];

  const join = (...parts) => parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");

  class FakeFile {
    constructor(...parts) {
      this.uri = join(...parts);
      this.name = this.uri.split("/").pop();
    }
    get exists() { return disk.has(this.uri); }
    create() { disk.set(this.uri, ""); }
    delete() { disk.delete(this.uri); }
    async text() { return disk.get(this.uri) ?? ""; }
    async write(content) { disk.set(this.uri, content); }
    async copy(dest) { disk.set(dest.uri, disk.get(this.uri)); }
  }

  class FakeDirectory {
    constructor(...parts) { this.uri = join(...parts); }
    get exists() {
      const prefix = `${this.uri}/`;
      for (const key of disk.keys()) {
        if (key.startsWith(prefix)) return true;
      }
      return false;
    }
    create() {}
    list() {
      const prefix = `${this.uri}/`;
      const entries = [];
      for (const key of disk.keys()) {
        if (key.startsWith(prefix)) {
          const rest = key.slice(prefix.length);
          if (!rest.includes("/")) entries.push(new FakeFile(key));
        }
      }
      return entries;
    }
  }

  const Paths = {
    document: new FakeDirectory("file:///documents"),
    cache: new FakeDirectory("file:///caches"),
  };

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
      Platform: { OS: platform },
      Alert: { alert: (...args) => alerts.push(args) },
      AppState: {
        currentState: "active",
        addEventListener(_event, listener) {
          appStateListeners.add(listener);
          return { remove: () => appStateListeners.delete(listener) };
        },
      },
    },
    "expo-file-system": { File: FakeFile, Directory: FakeDirectory, Paths },
    "expo-document-picker": { getDocumentAsync: async () => ({ canceled: true }) },
    "expo-sharing": {},
    useChoreography: {
      useChoreography: () => ({
        state,
        dispatch: (action) => {
          dispatched.push(action);
          state = reducer(state, action);
        },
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
    disk,
    alerts,
    dispatched,
    load,
    ctx,
    get state() { return state; },
    set state(v) { state = v; },
    dispatch(action) {
      dispatched.push(action);
      state = reducer(state, action);
      return state;
    },
    emitAppState(next) {
      for (const listener of [...appStateListeners]) listener(next);
    },
    render(fn) {
      cursor = 0;
      effects = [];
      const res = fn();
      effects.forEach((e) => e());
      return res;
    },
    unmount() {
      slots.forEach((slot) => slot?.cleanup?.());
    },
  };
}

function makeFormation(id, time = 0) {
  return {
    formationId: id,
    name: id,
    videoTime: time,
    isAIGenerated: false,
    isManuallyEdited: true,
    dancers: [{ id: 1, name: "1", x: 30, y: 50 }],
  };
}

test("B2 reducer increments revision on content edits only and hasUnsavedProjectChanges never calls JSON.stringify", () => {
  const h = createHarness();
  const { hasUnsavedProjectChanges } = h.load("src/state/projectDraft.ts");

  assert.equal(h.state.revision, 0);
  assert.equal(h.state.savedRevision, 0);
  assert.equal(hasUnsavedProjectChanges(h.state), false);

  // Non-content actions do NOT bump revision
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f1" });
  h.dispatch({ type: "SET_VIDEO_STATUS", payload: "loading" });
  h.dispatch({ type: "SET_VIDEO_ERROR", payload: { code: "VIDEO_MISSING", message: "missing" } });
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
  h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: { sourceRevision: h.state.sourceRevision, requestId: "req-1" } });
  h.dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: "req-1" });
  assert.equal(h.state.revision, 0);
  assert.equal(hasUnsavedProjectChanges(h.state), false);

  // Content edit bumps revision
  h.dispatch({ type: "ADD_FORMATION", payload: makeFormation("f1") });
  assert.equal(h.state.revision, 1);
  assert.equal(hasUnsavedProjectChanges(h.state), true);

  // No-op rename does NOT bump revision
  const beforeNoop = h.state.revision;
  h.dispatch({ type: "RENAME_PROJECT", payload: h.state.choreography.title });
  assert.equal(h.state.revision, beforeNoop);

  // Real rename bumps revision
  h.dispatch({ type: "RENAME_PROJECT", payload: "New Title" });
  assert.equal(h.state.revision, 2);

  // Attach a poison toJSON getter: hasUnsavedProjectChanges must NOT invoke JSON.stringify!
  const poisoned = {
    ...h.state,
    choreography: {
      ...h.state.choreography,
      formations: [{ ...makeFormation("f1"), toJSON() { throw new Error("must not stringify"); } }],
    },
  };
  assert.equal(hasUnsavedProjectChanges(poisoned), true);

  // Marking saved at revision 2 makes it clean without JSON.stringify
  const marked = h.ctx.choreographyReducer(poisoned, {
    type: "MARK_PROJECT_SAVED",
    payload: { projectId: poisoned.projectId, revision: 2 },
  });
  assert.equal(hasUnsavedProjectChanges(marked), false);
});

test("B2 ProjectAutoSaver flushes on background and useProjectFileActions autoSave option is a no-op", async () => {
  const h = createHarness();
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");
  const { default: ProjectAutoSaver } = h.load("src/state/ProjectAutoSaver.tsx");

  // Make project dirty with content
  h.dispatch({ type: "ADD_FORMATION", payload: makeFormation("f1") });
  h.dispatch({ type: "RENAME_PROJECT", payload: "Auto Saved Piece" });

  // Render useProjectFileActions({ autoSave: true }) — should NOT register an AppState auto-saver
  h.render(() => useProjectFileActions({ autoSave: true }));
  h.emitAppState("background");
  await tick();
  await tick();
  assert.equal(h.store.size, 0, "useProjectFileActions({ autoSave: true }) must be a no-op");
  h.unmount();

  // Now mount global ProjectAutoSaver in a fresh harness and flush on background
  const h2 = createHarness();
  const { default: AutoSaver } = h2.load("src/state/ProjectAutoSaver.tsx");
  const storage = h2.load("src/services/projectStorage.ts");
  h2.dispatch({ type: "ADD_FORMATION", payload: makeFormation("f1") });
  h2.dispatch({ type: "RENAME_PROJECT", payload: "Global Auto Saved" });
  h2.render(() => AutoSaver());

  h2.emitAppState("background");
  await tick();
  await tick();

  const list = await storage.getProjectList();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, "Global Auto Saved");
  assert.equal(h2.state.savedRevision, h2.state.revision);
  h2.unmount();
});

test("B2 orphan video cleanup removes unreferenced media after deleteProject and RELINK_VIDEO while protecting shared and active draft videos", async () => {
  const h = createHarness({ platform: "ios" });
  const storage = h.load("src/services/projectStorage.ts");
  const { setActiveDraftMediaPaths } = h.load("src/services/activeDraftMedia.ts");

  const mediaA = "choreostage-media/video-1001.mov";
  const mediaB = "choreostage-media/video-1002.mov";
  const mediaShared = "choreostage-media/video-1003.mov";
  const mediaDraft = "choreostage-media/video-1004.mov";
  const mediaRelinked = "choreostage-media/video-1005.mov";

  for (const m of [mediaA, mediaB, mediaShared, mediaDraft, mediaRelinked]) {
    h.disk.set(`file:///documents/${m}`, "bytes");
  }

  // Project 1 uses mediaA, Project 2 uses mediaShared, Project 3 also uses mediaShared
  const stateWithVideo = (id, title, mediaPath) => ({
    ...structuredClone(h.ctx.initialChoreographyState),
    projectId: id,
    choreography: { title, formations: [makeFormation("f1")] },
    videoInfo: { uri: `file:///documents/${mediaPath}`, mediaPath, duration: 10, format: "mov", selectedAt: 1000 },
  });

  await storage.saveProject(stateWithVideo("p1", "P1", mediaA), { currentTime: 0, playbackSpeed: 1, isPlaying: false });
  await storage.saveProject(stateWithVideo("p2", "P2", mediaShared), { currentTime: 0, playbackSpeed: 1, isPlaying: false });
  await storage.saveProject(stateWithVideo("p3", "P3", mediaShared), { currentTime: 0, playbackSpeed: 1, isPlaying: false });

  // Current in-memory draft holds mediaDraft (unsaved!)
  setActiveDraftMediaPaths([mediaDraft]);

  // Delete p1 -> mediaA and unreferenced mediaB are deleted, mediaShared & mediaDraft & mediaRelinked? Wait: mediaRelinked isn't referenced yet!
  // Protect mediaRelinked as not created yet until relink step.
  h.disk.delete(`file:///documents/${mediaRelinked}`);

  await storage.deleteProject("p1");
  assert.equal(h.disk.has(`file:///documents/${mediaA}`), false, "deleted project's exclusive video must be cleaned up");
  assert.equal(h.disk.has(`file:///documents/${mediaB}`), false, "orphan video must be cleaned up");
  assert.equal(h.disk.has(`file:///documents/${mediaShared}`), true, "shared video must be kept");
  assert.equal(h.disk.has(`file:///documents/${mediaDraft}`), true, "in-memory draft video must be protected");

  // Delete p2 -> p3 still references mediaShared, so mediaShared MUST stay!
  await storage.deleteProject("p2");
  assert.equal(h.disk.has(`file:///documents/${mediaShared}`), true, "video still referenced by p3 must not be deleted");

  // Now relink p3 from mediaShared to mediaRelinked and save -> mediaShared becomes orphan and is deleted!
  h.disk.set(`file:///documents/${mediaRelinked}`, "new-bytes");
  const p3State = h.ctx.choreographyReducer(stateWithVideo("p3", "P3", mediaShared), {
    type: "RELINK_VIDEO",
    payload: { uri: `file:///documents/${mediaRelinked}`, mediaPath: mediaRelinked, duration: 12, format: "mov", selectedAt: 2000 },
  });
  setActiveDraftMediaPaths([mediaRelinked]);
  await storage.saveProject(p3State, { currentTime: 0, playbackSpeed: 1, isPlaying: false });
  assert.equal(h.disk.has(`file:///documents/${mediaShared}`), false, "replaced video after RELINK_VIDEO must be cleaned up");
  assert.equal(h.disk.has(`file:///documents/${mediaRelinked}`), true, "relinked video must be kept");
});

test("B2+B3 ProjectAutoSaver forks edited demo on background save and sweeps replaced unsaved draft media on RELINK_VIDEO", async () => {
  const h = createHarness({ platform: "ios" });
  const { default: ProjectAutoSaver } = h.load("src/state/ProjectAutoSaver.tsx");
  const { createEditableProject } = h.load("src/services/projectRestore.ts");
  const { getProjectSaveStatus } = h.load("src/state/projectSaveService.ts");

  const restored = createEditableProject("demo");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  const demoId = h.state.projectId;

  h.render(() => ProjectAutoSaver());
  // Viewing demo without edit and backgrounding must NOT save
  h.emitAppState("background");
  await tick();
  await tick();
  assert.equal(h.store.size, 0, "unedited demo must not auto-save on background");

  // Edit demo and background -> forks to a new project with copy suffix and savedAsCopyEvent
  const formation = h.state.choreography.formations[0];
  h.dispatch({
    type: "UPDATE_FORMATION_DANCERS",
    payload: {
      formationId: formation.formationId,
      dancers: formation.dancers.map((d, i) => (i === 0 ? { ...d, x: 77 } : d)),
    },
  });
  h.render(() => ProjectAutoSaver());
  h.emitAppState("background");
  await tick();
  await tick();

  assert.notEqual(h.state.projectId, demoId);
  assert.equal(h.state.isDemo, false);
  assert.equal(h.state.choreography.title, "群舞队形练习（副本）");
  assert.equal(h.state.savedAsCopyEvent?.projectId, h.state.projectId);
  assert.equal(getProjectSaveStatus(h.state.projectId), "saved");

  // Unsaved draft RELINK_VIDEO swaps mediaPath -> ProjectAutoSaver sweeps old unreferenced file
  const oldMedia = "choreostage-media/video-8001.mov";
  const newMedia = "choreostage-media/video-8002.mov";
  h.disk.set(`file:///documents/${oldMedia}`, "old");
  h.disk.set(`file:///documents/${newMedia}`, "new");
  h.dispatch({
    type: "RELINK_VIDEO",
    payload: { uri: `file:///documents/${oldMedia}`, mediaPath: oldMedia, duration: 10, format: "mov", selectedAt: 8001 },
  });
  h.render(() => ProjectAutoSaver());
  h.dispatch({
    type: "RELINK_VIDEO",
    payload: { uri: `file:///documents/${newMedia}`, mediaPath: newMedia, duration: 10, format: "mov", selectedAt: 8002 },
  });
  h.render(() => ProjectAutoSaver());
  await tick();
  await tick();
  assert.equal(h.disk.has(`file:///documents/${oldMedia}`), false, "unreferenced replaced draft media must be cleaned up");
  assert.equal(h.disk.has(`file:///documents/${newMedia}`), true, "active draft media must stay protected");
  h.unmount();
});
