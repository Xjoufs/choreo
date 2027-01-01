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
      async getAllKeys() { return [...store.keys()]; },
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
    "expo-modules-core": { requireNativeModule: name => {
      assert.equal(name, "ChoreoPose");
      return { prepareVideoBackup: () => false };
    } },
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
    asyncStorage: stubs["@react-native-async-storage/async-storage"],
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

for (const [label, reference] of [
  ["同名本机视频", { mediaPath: "choreostage-media/video-123.mov" }],
  ["旧设备 URI", { uri: "file:///cache/source.mov" }],
  ["损坏的路径", { mediaPath: 17 }],
]) {
  test(`外部 .dance 不能带入${label}，保存重开后仍需用户重新关联`, async (t) => {
    const h = createHarness();
    t.after(() => h.unmount());
    const storage = h.load("src/services/projectStorage.ts");
    const { resolveProjectVideo } = h.load("src/services/projectVideoStorage.ts");
    const { useProjectFileActions } = h.load("src/hooks/useProjectFileActions.ts");
    const editor = { currentTime: 0, playbackSpeed: 1, isPlaying: false };
    const mediaPath = "choreostage-media/video-123.mov";
    const local = { mediaPath, uri: `file:///documents/${mediaPath}`, duration: 12, format: "mov", scanned: true };
    h.disk.set(local.uri, "another work");
    h.disk.set("file:///cache/source.mov", "unrelated video");
    const originalId = await storage.saveProject({ ...h.state, videoInfo: local }, editor);

    const metadata = { duration: 48, format: "mov", fileSize: 12345, width: 1280, height: 720, selectedAt: "2026-01-01T00:00:00.000Z" };
    const uri = "file:///Inbox/shared.dance";
    h.disk.set(uri, JSON.stringify({
      version: "0.1.0", project: { title: "Guest" }, formations: [makeFormation("part", 3)],
      video: { ...metadata, ...reference, requiresRelink: false, scanned: true },
    }));
    assert.equal(await h.render(useProjectFileActions).importProjectFromUri(uri), true);
    assert.equal(h.state.videoStatus, "error");
    const id = await storage.saveProject(h.state, editor);
    assert.notEqual(id, originalId);
    const { video, formations } = await storage.loadProject(id);
    assert.equal((await resolveProjectVideo(video.mediaPath, video.uri, video.format)).status, "relink");
    assert.deepEqual(video, { ...metadata, requiresRelink: true });
    assert.equal(formations[0].videoTime, 3);
    assert.equal(h.state.videoMetadata.mediaPath, undefined);
    assert.equal(h.state.videoMetadata.uri, undefined);
    assert.equal(h.state.videoMetadata.scanned, undefined);

    const original = await storage.loadProject(originalId);
    assert.equal(original.video.scanned, true);
    assert.equal((await resolveProjectVideo(original.video.mediaPath)).uri, local.uri);
    assert.equal(h.disk.get(local.uri), "another work");
  });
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

test("the first video draft saves immediately, quick replacement stays in one project, and completed calibration survives reopening", async (t) => {
  const h = createHarness();
  t.after(() => h.unmount());
  const { default: AutoSaver } = h.load("src/state/ProjectAutoSaver.tsx");
  const storage = h.load("src/services/projectStorage.ts");
  const pick = n => {
    const mediaPath = `choreostage-media/video-${n}.mov`;
    const uri = `file:///documents/${mediaPath}`;
    h.disk.set(uri, `video-${n}`);
    return { uri, mediaPath, duration: 30, format: "mov", selectedAt: n, width: 1920, height: 1080 };
  };
  const first = pick(1);
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: {
    videoInfo: first, videoStatus: "loaded", calibration: null, formations: [], autoAnalysis: null,
    analysisPreview: null, formationTransitions: [], selectedFormationId: null,
  } });
  h.render(AutoSaver);
  const id = h.state.projectId;
  await tick();
  assert.equal((await storage.loadProject(id))?.video?.mediaPath, first.mediaPath, "do not wait for background, exit, detection or the edit timer");
  assert.equal(h.state.savedRevision, h.state.revision);
  const second = pick(2);
  h.dispatch({ type: "REPLACE_VIDEO", payload: second });
  h.render(AutoSaver);
  const third = pick(3);
  h.dispatch({ type: "REPLACE_VIDEO", payload: third });
  h.render(AutoSaver);
  await tick();
  assert.deepEqual((await storage.getProjectList()).map(p => p.id), [id]);
  assert.equal((await storage.loadProject(id)).video.mediaPath, third.mediaPath);
  assert.deepEqual([...h.disk.keys()], [third.uri]);
  const calibration = { calibrated: true, corners: [{ x: .1, y: .2 }, { x: .9, y: .2 }, { x: 1, y: .9 }, { x: 0, y: .9 }],
    sourceSize: { width: 1920, height: 1080 }, targetRect: { x: 0, y: 0, width: 100, height: 100 } };
  h.dispatch({ type: "SET_CALIBRATION", payload: calibration });
  h.render(AutoSaver);
  h.emitAppState("background");
  await tick();
  h.unmount();
  await storage.cleanupUnusedProjectVideos();
  assert.equal(h.disk.get(third.uri), "video-3");
  const saved = await storage.loadProject(id);
  const restored = h.load("src/services/projectRestore.ts").projectFileToRestoreData(saved, {
    projectId: id, videoInfo: third, videoStatus: "loaded",
  });
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  assert.deepEqual(h.state.calibration, calibration);
  assert.equal(h.state.videoInfo.scanned, undefined);
});

test("a failed save of a replacement video preserves the last good file and the active draft for retry", async (t) => {
  const h = createHarness();
  t.after(() => h.unmount());
  const { default: AutoSaver } = h.load("src/state/ProjectAutoSaver.tsx");
  const storage = h.load("src/services/projectStorage.ts");
  const { getProjectSaveStatus } = h.load("src/state/projectSaveService.ts");
  const video = n => ({ uri: `file:///documents/choreostage-media/video-${n}.mov`, mediaPath: `choreostage-media/video-${n}.mov`, duration: 30, format: "mov", selectedAt: n });
  const first = video(1), second = video(2);
  const id = h.state.projectId;
  h.disk.set(first.uri, "old");
  h.dispatch({ type: "REPLACE_VIDEO", payload: first });
  h.render(AutoSaver);
  await tick();
  const put = h.store.set.bind(h.store);
  h.store.set = (key, value) => {
    if (key === "choreostage.projects.index.v2") throw new Error("disk full");
    return put(key, value);
  };
  h.disk.set(second.uri, "new");
  h.dispatch({ type: "REPLACE_VIDEO", payload: second });
  h.render(AutoSaver);
  await tick();
  assert.equal(getProjectSaveStatus(id), "error");
  assert.notEqual(h.state.revision, h.state.savedRevision);
  assert.equal((await storage.loadProject(id)).video.mediaPath, first.mediaPath);
  assert.equal(h.disk.get(first.uri), "old");
  assert.equal(h.disk.get(second.uri), "new");
  h.store.set = put;
  h.emitAppState("inactive");
  await tick();
  assert.equal(getProjectSaveStatus(id), "saved");
  assert.equal((await storage.loadProject(id)).video.mediaPath, second.mediaPath);
  assert.deepEqual([...h.disk.keys()], [second.uri]);
});

test("连续换两次视频，最后一次写索引失败时，上一次成功保存的视频仍能打开", async (t) => {
  const h = createHarness();
  t.after(() => h.unmount());
  const { default: AutoSaver } = h.load("src/state/ProjectAutoSaver.tsx");
  const storage = h.load("src/services/projectStorage.ts");
  const id = h.state.projectId;
  const pick = n => {
    const mediaPath = `choreostage-media/video-${n}.mov`;
    const uri = `file:///documents/${mediaPath}`;
    h.disk.set(uri, `video-${n}`);
    h.dispatch({ type: "REPLACE_VIDEO", payload: { uri, mediaPath, duration: 30, format: "mov", selectedAt: n } });
    h.render(AutoSaver);
    return { mediaPath, uri };
  };
  const first = pick(1);
  await tick();
  const put = h.store.set.bind(h.store);
  h.store.set = (key, value) => {
    if (key === "choreostage.projects.index.v2" && value.includes("video-3.mov")) throw new Error("disk full");
    return put(key, value);
  };
  const middle = pick(2);
  const latest = pick(3);
  await tick();
  assert.equal((await storage.loadProject(id)).video.mediaPath, middle.mediaPath);
  assert.equal(h.disk.get(middle.uri), "video-2", "已提交的视频不能被更早排队的清理删掉");
  assert.equal(h.disk.get(latest.uri), "video-3", "仍在编辑的草稿可重试");
  assert.equal(h.disk.has(first.uri), false);
  h.store.set = put;
  h.emitAppState("inactive");
  await tick();
  assert.equal((await storage.loadProject(id)).video.mediaPath, latest.mediaPath);
  assert.deepEqual([...h.disk.keys()], [latest.uri]);
  h.unmount();
  await storage.deleteProject(id);
  assert.equal(h.disk.size, 0, "失败的写入不能永久占用视频");
});

function mediaLibrary(previous) {
  const h = createHarness();
  if (previous) {
    for (const [key, value] of previous.store) h.store.set(key, value);
    for (const [uri, bytes] of previous.disk) h.disk.set(uri, bytes);
  }
  const storage = h.load("src/services/projectStorage.ts");
  const video = n => {
    const mediaPath = `choreostage-media/video-${n}.mov`;
    return { mediaPath, uri: `file:///documents/${mediaPath}`, duration: 30, format: "mov" };
  };
  const save = (projectId, n) => {
    h.disk.set(video(n).uri, `video-${n}`);
    return storage.saveProject({ ...h.state, projectId, videoInfo: video(n) }, { currentTime: 0, playbackSpeed: 1 });
  };
  return { ...h, storage, video, save };
}

test("清理视频：写索引和回滚都失败后，当场清理和重启后删除别的作品都保留正文引用", async () => {
  const h = mediaLibrary();
  await h.save("other", 7);
  await h.save("mine", 1);
  const put = h.asyncStorage.setItem;
  let full = false;
  h.asyncStorage.setItem = async (key, value) => {
    if (key === "choreostage.projects.index.v2") full = true;
    if (full) throw new Error("disk full");
    await put(key, value);
  };
  await assert.rejects(h.save("mine", 2), /disk full/);
  h.asyncStorage.setItem = put;
  assert.equal((await h.storage.loadProject("mine")).video.mediaPath, h.video(2).mediaPath);
  const restarted = mediaLibrary(h);
  await h.storage.cleanupUnusedProjectVideos();
  assert.equal(h.disk.get(h.video(2).uri), "video-2");
  await restarted.storage.deleteProject("other");
  assert.equal(restarted.disk.get(h.video(2).uri), "video-2");
  assert.equal(restarted.disk.get(h.video(1).uri), "video-1", "索引和正文不一致时两份都保留");
  assert.deepEqual(await restarted.storage.getAllReferencedVideoMediaPaths(), new Set([h.video(1).mediaPath, h.video(2).mediaPath]));
  assert.equal(restarted.disk.has(h.video(7).uri), false);
  await restarted.save("mine", 3);
  assert.deepEqual([...restarted.disk.keys()], [h.video(3).uri], "重试成功后旧视频能正常清理");
});

test("清理视频：首次保存写完正文即中断，新版恢复索引，旧版没有标记时同样保护正文引用", async () => {
  const h = mediaLibrary();
  const put = h.asyncStorage.setItem;
  let restarted;
  h.asyncStorage.setItem = async (key, value) => {
    if (key === "choreostage.projects.index.v2") restarted = mediaLibrary(h);
    await put(key, value);
  };
  await h.save("new", 4);
  const legacy = mediaLibrary(restarted);
  assert.equal(legacy.store.delete("choreostage.projects.pending.v2"), true);
  assert.deepEqual(await legacy.storage.getProjectList(), []);
  assert.deepEqual((await restarted.storage.getProjectList()).map(row => row.id), ["new"]);
  for (const copy of [legacy, restarted]) {
    copy.disk.set(h.video(5).uri, "orphan");
    assert.deepEqual(await copy.storage.cleanupUnusedProjectVideos(), [h.video(5).mediaPath]);
    assert.equal(copy.disk.get(h.video(4).uri), "video-4");
  }
});

test("清理视频：核查失败先不删，随后重试。无候选不读正文，已核查的长记录不重复读取", async () => {
  const h = mediaLibrary();
  await h.save("mine", 1);
  const key = "choreostage.project.mine.v2";
  const record = JSON.parse(h.store.get(key));
  h.store.set(key, JSON.stringify({ padding: "x".repeat(1024 * 1024), ...record }));
  const restarted = mediaLibrary(h);
  const { storage, asyncStorage } = restarted;
  const get = asyncStorage.getItem;
  let reads = 0;
  asyncStorage.getItem = async requested => {
    if (requested === key && ++reads === 1) throw new Error("disk unavailable");
    return get(requested);
  };
  await storage.cleanupUnusedProjectVideos();
  assert.equal(reads, 0);
  restarted.disk.set(h.video(2).uri, "orphan");
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), []);
  assert.equal(restarted.disk.has(h.video(2).uri), true);
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), [h.video(2).mediaPath]);
  restarted.disk.set(h.video(3).uri, "another orphan");
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), [h.video(3).mediaPath]);
  assert.equal(reads, 2);
});

test("清理视频：列举存档失败或正文受损时不猜路径，恢复后能读转义过的引用", async () => {
  const h = mediaLibrary();
  const { storage, asyncStorage, disk, store, video } = h;
  const keys = asyncStorage.getAllKeys;
  const record = "choreostage.project.unlisted.v2";
  disk.set(video(1).uri, "video-1");
  disk.set(video(2).uri, "orphan");
  asyncStorage.getAllKeys = async () => { throw new Error("storage unavailable"); };
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), []);
  asyncStorage.getAllKeys = keys;
  store.set(record, "{broken");
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), []);
  store.set(record, JSON.stringify({ version: "0.1.0", project: { title: "Guest" },
    video: { mediaPath: video(1).mediaPath } }).replace("/", "\\/"));
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), [video(2).mediaPath]);
  assert.equal(disk.get(video(1).uri), "video-1");
});

test("清理视频：核查期间新增的草稿和拷贝仍受保护", async () => {
  const h = mediaLibrary();
  const { setActiveDraftMediaPaths, addCopyingMediaPath } = h.load("src/services/activeDraftMedia.ts");
  for (const n of [1, 2, 3]) h.disk.set(h.video(n).uri, "bytes");
  const keys = h.asyncStorage.getAllKeys;
  h.asyncStorage.getAllKeys = async () => {
    setActiveDraftMediaPaths([h.video(1).mediaPath]);
    addCopyingMediaPath(h.video(2).mediaPath);
    return keys();
  };
  assert.deepEqual(await h.storage.cleanupUnusedProjectVideos(), [h.video(3).mediaPath]);
});

function pendingLegacyLibrary(records) {
  const h = mediaLibrary();
  h.store.set("choreostage.projects.v1", JSON.stringify({ entries: [], records }));
  const put = h.asyncStorage.setItem;
  h.asyncStorage.setItem = async (key, value) => {
    if (key.endsWith(".v2")) throw new Error("disk full");
    await put(key, value);
  };
  return { ...h, restoreWrites() { h.asyncStorage.setItem = put; } };
}

test("旧存档清理：迁移失败时保留 v1 未列入索引的正文引用，仍可清理、改存和重试迁移", async () => {
  const h = pendingLegacyLibrary({
    mine: JSON.stringify({ version: "0.1.0", project: { title: "旧作" },
      video: { duration: 30, format: "mov", mediaPath: "choreostage-media/video-1.mov" } }),
  });
  const { storage, disk, video } = h;
  disk.set(video(1).uri, "mine");
  disk.set(video(2).uri, "orphan");
  assert.deepEqual(await storage.getProjectList(), []);
  assert.equal(storage.getStorageMigrationStatus(), "pending-retry");
  assert.equal((await storage.loadProject("mine")).video.mediaPath, video(1).mediaPath);
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), [video(2).mediaPath]);
  assert.deepEqual(await storage.getAllReferencedVideoMediaPaths(), new Set([video(1).mediaPath]));
  assert.equal(await storage.retryStorageMigration(), false);
  await h.save("mine", 3);
  await storage.cleanupUnusedProjectVideos();
  assert.deepEqual([...disk.keys()], [video(3).uri]);
  h.restoreWrites();
  assert.equal(await storage.retryStorageMigration(), true);
  assert.equal(storage.getStorageMigrationStatus(), "migrated");
  assert.deepEqual(await storage.getAllReferencedVideoMediaPaths(), new Set([video(3).mediaPath]));
  assert.equal((await storage.loadProject("mine")).video.mediaPath, video(3).mediaPath);
  await storage.deleteProject("mine");
  assert.equal(disk.size, 0);
});

test("旧存档清理：迁移失败且 v1 正文受损时暂停删除，移除损坏记录后恢复", async () => {
  const { storage, disk, video } = pendingLegacyLibrary({ damaged: "{broken" });
  disk.set(video(1).uri, "unknown");
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), []);
  assert.equal(storage.getStorageMigrationStatus(), "pending-retry");
  assert.equal(disk.size, 1);
  await storage.deleteProject("damaged");
  assert.equal(disk.size, 0);
});

test("旧存档清理：仅存本机 URI 时排队、保存和重启都保留原件，不补写可播放路径或导出本机信息", async () => {
  const h = mediaLibrary();
  const { storage, disk, video } = h;
  const state = { ...h.state, projectId: "mine", videoInfo: null,
    videoMetadata: { uri: video(1).uri, duration: 30, format: "mov" } };
  disk.set(video(1).uri, "mine");
  disk.set(video(2).uri, "orphan");
  const queued = storage.cleanupUnusedProjectVideos();
  await storage.saveProject(state, {});
  assert.deepEqual(await queued, [video(2).mediaPath]);
  const index = JSON.parse(h.store.get("choreostage.projects.index.v2"));
  assert.equal(index.entries[0].mediaPath, null);
  const portable = JSON.parse(storage.exportProjectJSON(state, {}));
  assert.equal(portable.video.uri, undefined);
  assert.equal(portable.video.mediaPath, undefined);
  assert.equal(portable.video.requiresRelink, true);
  for (const lib of [h, mediaLibrary(h)]) {
    const { video: saved } = await lib.storage.loadProject("mine");
    assert.equal(saved.mediaPath, undefined);
    assert.equal(saved.uri, video(1).uri);
    assert.equal(saved.requiresRelink, true);
    const get = lib.asyncStorage.getItem;
    let reads = 0;
    lib.asyncStorage.getItem = async key => {
      if (key === "choreostage.project.mine.v2") reads++;
      return get(key);
    };
    assert.deepEqual(await lib.storage.getAllReferencedVideoMediaPaths(), new Set([video(1).mediaPath]));
    lib.disk.set(video(3).uri, "orphan");
    assert.deepEqual(await lib.storage.cleanupUnusedProjectVideos(), [video(3).mediaPath]);
    assert.equal(reads, lib === h ? 0 : 1, "保存后用原有缓存，重启后只核查一次");
    assert.equal(lib.disk.get(video(1).uri), "mine");
    await lib.storage.deleteProject("mine");
    assert.equal(lib.disk.size, 0);
  }
});

test("旧存档清理：迁移前后均保留本机 URI，外部链接、主机名和查询参数不占用同名视频", async () => {
  const make = uri => JSON.stringify({ version: "0.1.0", project: { title: "旧作" },
    video: { uri, duration: 30, format: "mov" } });
  const h = pendingLegacyLibrary({
    mine: make("file:///documents/choreostage-media/video-1.mov"),
    remote: make("https://remote/choreostage-media/video-2.mov"),
    host: make("file://remote/choreostage-media/video-3.mov"),
    query: make("file:///documents/a.mov?uri=/choreostage-media/video-4.mov"),
  });
  const { storage, disk, video } = h;
  for (const n of [1, 2, 3, 4]) disk.set(video(n).uri, "bytes");
  assert.deepEqual(await storage.cleanupUnusedProjectVideos(), [2, 3, 4].map(n => video(n).mediaPath));
  assert.equal(storage.getStorageMigrationStatus(), "pending-retry");
  h.restoreWrites();
  assert.equal(await storage.retryStorageMigration(), true);
  assert.deepEqual(await storage.getAllReferencedVideoMediaPaths(), new Set([video(1).mediaPath]));
  const { video: saved } = await storage.loadProject("mine");
  const resolved = await h.load("src/services/projectVideoStorage.ts")
    .resolveProjectVideo(saved.mediaPath, saved.uri, saved.format);
  assert.equal(resolved.status, "ready");
  assert.notEqual(resolved.uri, saved.uri, "旧版本机视频仍由原有流程复制迁移");
  assert.equal(disk.get(resolved.uri), "bytes");
});

test("旧存档清理：合规文件名不要求数字，按本机文件名保护编码的空格，不误认查询参数和越界路径", async () => {
  const h = mediaLibrary();
  const dir = "file:///documents/choreostage-media/";
  const sources = {
    old: { uri: dir + "video-a.mov" },
    space: { uri: dir + "%E8%88%9E%20A.MOV?asset=1#preview" },
    dotted: { mediaPath: "choreostage-media/./clip.m4v" },
    double: { mediaPath: "choreostage-media//dance.mp4" },
    query: { uri: dir + "video-a.mov?uri=/choreostage-media/unused.mov" },
    fragment: { uri: "file:///documents/a.mov#/choreostage-media/unused.mov" },
    traversal: { uri: dir + "%2e%2e/choreostage-media/unused.mov" },
    separator: { uri: dir + "nested%2Funused.mov" },
    malformed: { uri: dir + "%xy.mov" },
  };
  for (const [id, video] of Object.entries(sources)) {
    h.store.set(`choreostage.project.${id}.v2`, JSON.stringify({ version: "0.1.0", project: { title: id }, video }));
  }
  const kept = ["video-a.mov", "舞 A.MOV", "clip.m4v", "dance.mp4"];
  for (const name of [...kept, "unused.mov"]) h.disk.set(dir + name, name);
  assert.deepEqual(await h.storage.cleanupUnusedProjectVideos(), ["choreostage-media/unused.mov"]);
  assert.deepEqual(await h.storage.getAllReferencedVideoMediaPaths(), new Set(kept.map(name => "choreostage-media/" + name)));
  const { video } = await h.storage.loadProject("old");
  const resolved = await h.load("src/services/projectVideoStorage.ts").resolveProjectVideo(video.mediaPath, video.uri);
  assert.equal(resolved.status, "ready");
  assert.equal(h.disk.get(resolved.uri), "video-a.mov");
});

test("同一视频有多笔排队的存档，前一笔写完不提前解除后一笔的保护", async () => {
  const h = createHarness();
  const storage = h.load("src/services/projectStorage.ts");
  const save = (projectId, n) => {
    const mediaPath = `choreostage-media/video-${n}.mov`;
    const uri = `file:///documents/${mediaPath}`;
    h.disk.set(uri, `video-${n}`);
    return storage.saveProject({ ...h.state, projectId, videoInfo: { uri, mediaPath, duration: 30, format: "mov" } }, {});
  };
  await Promise.all([save("one", 1), save("one", 2), save("two", 1)]);
  const shared = "file:///documents/choreostage-media/video-1.mov";
  assert.equal(h.disk.get(shared), "video-1");
  await storage.deleteProject("one");
  assert.deepEqual([...h.disk.keys()], [shared]);
  await storage.deleteProject("two");
  assert.equal(h.disk.size, 0);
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
