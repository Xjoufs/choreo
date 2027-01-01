import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function createHarness({ platform = "ios" } = {}) {
  const store = new Map();
  const disk = new Map();
  const appStateListeners = new Set();
  const alerts = [];
  const sharedCalls = [];
  let writeGate = null;
  let copyHook = null;
  let cursor = 0;
  let effects = [];
  const slots = [];
  const editor = { currentTime: 2, playbackSpeed: 1, isPlaying: false };
  let state;
  let reducer;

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
    async copy(dest) {
      if (copyHook) {
        await copyHook(this, dest);
        return;
      }
      if (!disk.has(this.uri)) throw new Error(`missing ${this.uri}`);
      disk.set(dest.uri, disk.get(this.uri));
    }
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
      async getAllKeys() { return [...store.keys()]; },
      async getItem(key) { return store.has(key) ? store.get(key) : null; },
      async setItem(key, value) {
        const gate = writeGate;
        writeGate = null;
        if (gate) await gate.promise;
        store.set(key, value);
      },
      async removeItem(key) { store.delete(key); },
    },
    "expo-modules-core": { requireNativeModule: () => ({ prepareVideoBackup: () => false }) },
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
    "expo-sharing": {
      isAvailableAsync: async () => true,
      shareAsync: async (uri, options) => {
        sharedCalls.push({ uri, options, content: disk.get(uri) });
      },
    },
    useChoreography: {
      useChoreography: () => ({
        state,
        dispatch: (action) => {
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
    sharedCalls,
    load,
    ctx,
    get state() { return state; },
    set state(v) { state = v; },
    dispatch(action) {
      state = reducer(state, action);
      return state;
    },
    gateNextWrite() {
      writeGate = deferred();
      return writeGate;
    },
    setCopyHook(fn) {
      copyHook = fn;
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

test("C-01 (1a): orphan cleanup does not delete a video while preparePickedVideo is still copying, and unprotects it on completion or failure", async () => {
  const h = createHarness({ platform: "ios" });
  const videoStorage = h.load("src/services/projectVideoStorage.ts");
  const storage = h.load("src/services/projectStorage.ts");
  const activeDraft = h.load("src/services/activeDraftMedia.ts");

  const orphanMedia = "choreostage-media/video-1000.mov";
  h.disk.set(`file:///documents/${orphanMedia}`, "orphan");
  h.disk.set("file:///picker/large.mov", "large-video-bytes");

  // Simulate large file copy: destination appears in choreostage-media/ before copy() resolves.
  const copyGate = deferred();
  let destUri = null;
  h.setCopyHook(async (src, dest) => {
    destUri = dest.uri;
    h.disk.set(dest.uri, "partial-bytes");
    await copyGate.promise;
    h.disk.set(dest.uri, h.disk.get(src.uri));
  });

  const picking = videoStorage.preparePickedVideo(
    { uri: "file:///picker/large.mov", fileName: "large.mov", duration: 15000, width: 1920, height: 1080 },
    1_790_000_001_000,
  );
  await tick();
  assert.ok(destUri, "destination file should be created during copy");
  assert.equal(h.disk.has(destUri), true);

  // Trigger orphan cleanup while copy is still in flight.
  const deletedDuringCopy = await storage.cleanupUnusedProjectVideos();
  assert.deepEqual(deletedDuringCopy, [orphanMedia], "genuine orphan should still be cleaned");
  assert.equal(h.disk.has(destUri), true, "in-flight copied video must NOT be deleted by orphan cleanup");

  copyGate.resolve();
  const videoInfo = await picking;
  assert.equal(videoInfo.uri, destUri);
  assert.equal(h.disk.get(destUri), "large-video-bytes");
  assert.equal(activeDraft.getCopyingMediaPaths().size, 0, "copying set must be cleared after handoff");

  // Verify copy failure also unprotects partial destination so later cleanup can remove it.
  const failGate = deferred();
  let failedDestUri = null;
  h.setCopyHook(async (_src, dest) => {
    failedDestUri = dest.uri;
    h.disk.set(dest.uri, "broken-partial");
    await failGate.promise;
    throw new Error("disk full during copy");
  });

  const failingPick = videoStorage.preparePickedVideo(
    { uri: "file:///picker/large.mov", fileName: "large.mov", duration: 15000, width: 1920, height: 1080 },
    1_790_000_002_000,
  );
  await tick();
  await storage.cleanupUnusedProjectVideos();
  assert.equal(h.disk.has(failedDestUri), true, "file is protected while copy attempt is still running");

  failGate.resolve();
  await assert.rejects(failingPick, /disk full during copy/);
  assert.equal(activeDraft.getCopyingMediaPaths().size, 0, "copying set must be cleared after failed copy");

  const deletedAfterFail = await storage.cleanupUnusedProjectVideos();
  assert.equal(h.disk.has(failedDestUri), false, "abandoned partial file from failed copy can be cleaned up");
  assert.equal(deletedAfterFail.includes("choreostage-media/video-1790000002000.mov"), true);
});

test("C-01 (1b): orphan cleanup does not delete a legacy video while resolveProjectVideo is migrating it", async () => {
  const h = createHarness({ platform: "ios" });
  const videoStorage = h.load("src/services/projectVideoStorage.ts");
  const storage = h.load("src/services/projectStorage.ts");
  const activeDraft = h.load("src/services/activeDraftMedia.ts");

  const orphanMedia = "choreostage-media/video-2000.mp4";
  h.disk.set(`file:///documents/${orphanMedia}`, "orphan");
  h.disk.set("file:///legacy/clip.mp4", "legacy-video-bytes");

  const copyGate = deferred();
  let destUri = null;
  h.setCopyHook(async (src, dest) => {
    destUri = dest.uri;
    h.disk.set(dest.uri, "partial-legacy");
    await copyGate.promise;
    h.disk.set(dest.uri, h.disk.get(src.uri));
  });

  const resolving = videoStorage.resolveProjectVideo(undefined, "file:///legacy/clip.mp4", "mp4");
  await tick();
  assert.ok(destUri);
  assert.equal(h.disk.has(destUri), true);

  const deletedDuringMigration = await storage.cleanupUnusedProjectVideos();
  assert.deepEqual(deletedDuringMigration, [orphanMedia]);
  assert.equal(h.disk.has(destUri), true, "migrating legacy video must NOT be deleted during copy");

  copyGate.resolve();
  const resolved = await resolving;
  assert.equal(resolved.status, "ready");
  assert.equal(h.disk.get(resolved.uri), "legacy-video-bytes");
  assert.equal(activeDraft.getCopyingMediaPaths().size, 0, "copying set must be cleared after migration");

  // Failed legacy migration must also release copying lock so partial file can be cleaned.
  const failGate = deferred();
  let failedDestUri = null;
  h.setCopyHook(async (_src, dest) => {
    failedDestUri = dest.uri;
    h.disk.set(dest.uri, "partial-broken");
    await failGate.promise;
    throw new Error("copy failed");
  });
  const failingResolve = videoStorage.resolveProjectVideo(undefined, "file:///legacy/clip.mp4", "mp4");
  await tick();
  failGate.resolve();
  const failedRes = await failingResolve;
  assert.equal(failedRes.status, "relink");
  assert.equal(activeDraft.getCopyingMediaPaths().size, 0);
  await storage.cleanupUnusedProjectVideos();
  assert.equal(h.disk.has(failedDestUri), false);
});

test("C-01 (2): cleanupUnusedProjectVideos queues behind pending saveProject so switching projects never deletes the previous project's video", async () => {
  const h = createHarness({ platform: "ios" });
  h.load("src/services/projectVideoStorage.ts");
  const storage = h.load("src/services/projectStorage.ts");
  const { setActiveDraftMediaPaths } = h.load("src/services/activeDraftMedia.ts");

  const mediaA = "choreostage-media/video-5001.mov";
  const mediaB = "choreostage-media/video-5002.mov";
  const mediaOrphan = "choreostage-media/video-5000.mov";
  for (const m of [mediaA, mediaB, mediaOrphan]) {
    h.disk.set(`file:///documents/${m}`, `bytes-${m}`);
  }

  const stateA = {
    ...structuredClone(h.ctx.initialChoreographyState),
    projectId: "proj-a",
    revision: 1,
    savedRevision: null,
    choreography: { title: "Project A", formations: [makeFormation("f1")] },
    videoInfo: { uri: `file:///documents/${mediaA}`, mediaPath: mediaA, duration: 10, format: "mov", selectedAt: 5001 },
  };

  setActiveDraftMediaPaths([mediaA]);

  // Gate saveProject(stateA) inside writeQueue before projectIndex is updated.
  const writeGate = h.gateNextWrite();
  const savingA = storage.saveProject(stateA, { currentTime: 0, playbackSpeed: 1, isPlaying: false });
  await tick();

  // Switch active draft to Project B while Project A's save is still pending in writeQueue.
  setActiveDraftMediaPaths([mediaB]);
  let cleanupSettled = false;
  const cleaning = storage.cleanupUnusedProjectVideos().then((deleted) => {
    cleanupSettled = true;
    return deleted;
  });

  await tick();
  await tick();
  assert.equal(cleanupSettled, false, "cleanupUnusedProjectVideos must wait for pending saveProject in writeQueue");
  assert.equal(h.disk.has(`file:///documents/${mediaA}`), true, "Project A video must NOT be deleted while saveProject is pending");

  // Release saveProject(stateA) -> index updates with mediaA -> queued cleanup runs afterward.
  writeGate.resolve();
  const [, deleted] = await Promise.all([savingA, cleaning]);

  assert.equal(h.disk.has(`file:///documents/${mediaA}`), true, "saved Project A video must survive cleanup");
  assert.equal(h.disk.has(`file:///documents/${mediaB}`), true, "active Project B draft video must survive cleanup");
  assert.equal(h.disk.has(`file:///documents/${mediaOrphan}`), false, "unreferenced orphan video must be cleaned after save");
  assert.deepEqual(deleted, [mediaOrphan]);
});

test("C-01 (2b): ProjectAutoSaver switching projects while previous auto-save is in-flight preserves previous project's video", async () => {
  const h = createHarness({ platform: "ios" });
  h.load("src/services/projectVideoStorage.ts");
  const storage = h.load("src/services/projectStorage.ts");
  const { default: ProjectAutoSaver } = h.load("src/state/ProjectAutoSaver.tsx");

  const mediaA = "choreostage-media/video-6001.mov";
  const mediaB = "choreostage-media/video-6002.mov";
  const mediaOrphan = "choreostage-media/video-6000.mov";
  for (const m of [mediaA, mediaB, mediaOrphan]) {
    h.disk.set(`file:///documents/${m}`, `bytes-${m}`);
  }

  // Dirty Project A with mediaA
  h.dispatch({ type: "ADD_FORMATION", payload: makeFormation("fa1") });
  h.dispatch({
    type: "RELINK_VIDEO",
    payload: { uri: `file:///documents/${mediaA}`, mediaPath: mediaA, duration: 10, format: "mov", selectedAt: 6001 },
  });
  h.render(() => ProjectAutoSaver());

  // Flush Project A on background while gating its storage write
  const writeGate = h.gateNextWrite();
  h.emitAppState("background");
  await tick();

  // Switch to Project B (with mediaB) before Project A's write finishes -> triggers ProjectAutoSaver cleanup effect
  h.dispatch({
    type: "RESTORE_PROJECT_DATA",
    payload: {
      projectId: "proj-b",
      project: { title: "Project B" },
      formations: [makeFormation("fb1")],
      videoInfo: { uri: `file:///documents/${mediaB}`, mediaPath: mediaB, duration: 12, format: "mov", selectedAt: 6002 },
      videoStatus: "loaded",
      calibration: null,
      autoAnalysis: null,
      analysisPreview: null,
      selectedFormationId: "fb1",
      isSaved: true,
    },
  });
  h.render(() => ProjectAutoSaver());
  await tick();
  await tick();

  assert.equal(h.disk.has(`file:///documents/${mediaA}`), true, "Project A video must not be deleted before its save completes");

  writeGate.resolve();
  await tick();
  await tick();
  await tick();

  assert.equal(h.disk.has(`file:///documents/${mediaA}`), true, "Project A video must remain on disk after queued cleanup");
  assert.equal(h.disk.has(`file:///documents/${mediaB}`), true, "Project B video must remain on disk");
  assert.equal(h.disk.has(`file:///documents/${mediaOrphan}`), false, "orphan video must still be swept");
  h.unmount();
});

test("C-06: exportProject shares .dance with UTI com.choreostage.dance and mimeType application/json", async () => {
  const h = createHarness({ platform: "ios" });
  const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");

  h.dispatch({ type: "RENAME_PROJECT", payload: "Spring Showcase" });
  h.dispatch({ type: "ADD_FORMATION", payload: makeFormation("f1") });

  const actions = h.render(() => useProjectFileActions());
  await actions.exportProject();

  assert.equal(h.alerts.length, 0);
  assert.equal(h.sharedCalls.length, 1);
  assert.match(h.sharedCalls[0].uri, /Spring Showcase\.dance$/);
  assert.equal(h.sharedCalls[0].options?.UTI, "com.choreostage.dance");
  assert.equal(h.sharedCalls[0].options?.mimeType, "application/json");
});
