import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const LEGACY_KEY = "choreostage.projects.v1";
const INDEX_KEY = "choreostage.projects.index.v2";
const recordKey = (id) => `choreostage.project.${id}.v2`;

function createStorageHarness(initialStore = {}) {
  const store = initialStore instanceof Map ? initialStore : new Map(Object.entries(initialStore));
  const reads = [];
  const writes = [];
  const removals = [];
  const snapshots = [];
  let failOnSet = null;
  let failOnGet = null;
  let corruptReadback = null;

  const asyncStorage = {
    async getAllKeys() { return [...store.keys()]; },
    async getItem(key) {
      reads.push(key);
      if (failOnGet && failOnGet(key)) throw new Error(`read failed for ${key}`);
      if (corruptReadback && corruptReadback(key)) return "corrupted-readback";
      return store.has(key) ? store.get(key) : null;
    },
    async setItem(key, value) {
      writes.push(key);
      if (failOnSet && failOnSet(key)) throw new Error(`write failed for ${key}`);
      store.set(key, value);
      snapshots.push({ key, disk: Object.fromEntries(store) });
    },
    async removeItem(key) {
      removals.push(key);
      store.delete(key);
      snapshots.push({ key, disk: Object.fromEntries(store) });
    },
  };

  const stubs = {
    "@react-native-async-storage/async-storage": asyncStorage,
    "react-native": { Platform: { OS: "web" } },
    "expo-file-system": { File: class {}, Directory: class {}, Paths: {} },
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

  return {
    asyncStorage,
    store,
    reads,
    writes,
    removals,
    snapshots,
    setFailOnSet(fn) { failOnSet = fn; },
    setFailOnGet(fn) { failOnGet = fn; },
    setCorruptReadback(fn) { corruptReadback = fn; },
    storage: load("src/services/projectStorage.ts"),
  };
}

function makeFormation(id, time, count = 2) {
  return {
    formationId: id,
    name: id,
    videoTime: time,
    isAIGenerated: false,
    isManuallyEdited: true,
    dancers: Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      name: String(i + 1),
      x: 20 + i * 20,
      y: 40,
    })),
  };
}

function makeState(id, title, formations = [makeFormation("f1", 1, 3)]) {
  return {
    projectId: id,
    projectCreatedAt: "2026-01-02T03:04:05.000Z",
    revision: 0,
    savedRevision: 0,
    sourceRevision: 0,
    activeAnalysisRequestId: null,
    choreography: { title, formations },
    videoInfo: null,
    videoMetadata: null,
    videoStatus: "none",
    videoError: undefined,
    calibration: null,
    selectedFormationId: formations[0]?.formationId ?? null,
    autoAnalysis: null,
    analysisPreview: null,
    reviewSource: "current",
    formationTransitions: [],
    formationEditHistoryPast: [],
    formationEditHistoryFuture: [],
  };
}

const editor = { currentTime: 2, playbackSpeed: 1, isPlaying: false };

function webTabs(t) {
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = "web";
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const a = createStorageHarness();
  const b = createStorageHarness(a.store);
  return { a, b, A: a.storage, B: b.storage };
}

test("web tabs keep both new works, including a simultaneous insert and an unrelated confirmed delete", async t => {
  const { a, A, B } = webTabs(t);
  await A.saveProject(makeState("old", "Old"), editor);
  const [row] = await B.getProjectList();
  await Promise.all([A.saveProject(makeState("a", "A"), editor), B.saveProject(makeState("b", "B"), editor)]);
  await A.saveProject(makeState("c", "C"), editor);
  await B.deleteProject("old", row);
  assert.deepEqual(JSON.parse(a.store.get(INDEX_KEY)).entries.map(e => e.id).sort(), ["a", "b", "c"]);
  assert.deepEqual((await A.getProjectList()).map(e => e.id).sort(), ["a", "b", "c"]);
  assert.equal(a.store.has(recordKey("old")), false);
});

test("web list refresh, canceled open and retry never authorize overwriting a newer last card", async t => {
  const { a, b, A, B } = webTabs(t);
  const state = makeState("p", "Work", [makeFormation("a", 1), makeFormation("b", 4)]);
  await A.saveProject(state, editor);
  const [row] = await B.getProjectList();
  const old = await B.loadProject("p");
  state.choreography.formations[1].dancers[0].x = 87;
  await A.saveProject(state, editor);
  const original = a.store.get(recordKey("p"));
  await B.getProjectList();
  await B.loadProject("p", () => {}); // 找视频期间另选了作品，原请求没有进入编辑器。
  await B.saveProject(makeState("q", "Q"), editor);
  const stale = makeState("p", "Renamed", old.formations);
  for (let i = 0; i < 2; i++) await assert.rejects(B.saveProject(stale, editor), B.ProjectChangedError);
  await assert.rejects(B.deleteProject("p", row), B.ProjectChangedError);
  assert.equal(a.store.get(recordKey("p")), original);
  assert.equal(b.writes.includes(recordKey("p")), false);
  const reopened = await B.loadProject("p");
  assert.equal(reopened.formations[1].dancers[0].x, 87);
  const updated = makeState("p", "Reopened", reopened.formations);
  await B.saveProject(updated, editor);
  await B.saveProject(updated, editor);
  assert.equal((await A.loadProject("p")).project.title, "Reopened");
});

test("web editor cannot restore a project deleted in another tab on its next autosave", async t => {
  const { a, A, B } = webTabs(t);
  await A.saveProject(makeState("p", "Old"), editor);
  await B.loadProject("p");
  await A.deleteProject("p", (await A.getProjectList())[0]);
  await assert.rejects(B.saveProject(makeState("p", "New"), editor), B.ProjectChangedError);
  assert.equal(a.store.has(recordKey("p")), false);
  assert.deepEqual(await B.getProjectList(), []);
});

test("web fallback keeps an untimed v1 record stable across migration in another tab", async t => {
  const { a, A, B } = webTabs(t);
  const file = A.stateToProjectFile(makeState("p", "Old"), editor);
  delete file.modifiedAt;
  a.store.set(LEGACY_KEY, JSON.stringify({
    entries: [{ id: "p", title: "Old" }], records: { p: JSON.stringify(file) },
  }));
  a.setFailOnSet(key => key === INDEX_KEY);
  await A.loadProject("p");
  assert.equal(A.getStorageMigrationStatus(), "pending-retry");
  const [row] = await A.getProjectList();
  assert.equal(row.savedAt, "", "a reload time is not a save time");
  await B.getProjectList();
  a.setFailOnSet(null);
  await A.saveProject(makeState("p", "Edited"), editor);
  assert.equal((await B.loadProject("p")).project.title, "Edited");
});

test("an interrupted delete preserves the title and time held only in the legacy index", async () => {
  const title = "Only in index";
  const savedAt = "2025-09-09T01:23:45.000Z";
  const original = JSON.stringify({ version: "0.1.0", project: {}, formations: [] });
  const h = createStorageHarness({ [LEGACY_KEY]: JSON.stringify({
    entries: [{ id: "p", title, savedAt }], records: { p: original },
  }) });
  const [row] = await h.storage.getProjectList();
  await h.storage.deleteProject("p", row);
  const during = h.snapshots.find(s => s.key === INDEX_KEY && JSON.parse(s.disk[INDEX_KEY]).deleting);
  const next = createStorageHarness(during.disk);
  const [restored] = await next.storage.getProjectList();
  assert.equal(restored.title, title);
  assert.equal(restored.savedAt, savedAt);
  assert.equal(next.store.get(recordKey("p")), original);
});

test("web tabs can edit an older unversioned record and retry a rejected index write without losing another work", async t => {
  const { a, b, A, B } = webTabs(t);
  const state = makeState("p", "Legacy");
  const file = A.stateToProjectFile(state, editor);
  a.store.set(LEGACY_KEY, JSON.stringify({
    entries: [{ id: "p", title: "Legacy", savedAt: file.modifiedAt, dancerCount: 3 }],
    records: { p: JSON.stringify(file) },
  }));
  await A.loadProject("p");
  await B.loadProject("p");
  await A.saveProject(makeState("q", "New"), editor);
  b.setFailOnSet(key => key === INDEX_KEY);
  await assert.rejects(B.saveProject(makeState("p", "Attempt"), editor), /write failed/);
  b.setFailOnSet(null);
  await B.saveProject(makeState("p", "Retry"), editor);
  assert.deepEqual((await A.getProjectList()).map(e => e.title), ["Retry", "New"]);
  await assert.rejects(A.saveProject(state, editor), A.ProjectChangedError);
});

for (const operation of ["first", "update", "delete"]) {
  test(`restart between writes during ${operation} recovers only the affected project and does not discard its body`, async () => {
    const h = createStorageHarness();
    await h.storage.saveProject(makeState("other", "Other"), editor);
    if (operation !== "first") await h.storage.saveProject(makeState("main", "Old"), editor);
    const start = h.snapshots.length;
    if (operation === "delete") {
      const [row] = await h.storage.getProjectList();
      await h.storage.deleteProject("main", row);
    } else {
      await h.storage.saveProject(makeState("main", "Latest", [makeFormation("a", 2), makeFormation("b", 6)]), editor);
    }
    const frames = h.snapshots.slice(start);
    assert.ok(frames.some(s => s.key === recordKey("main")));
    assert.ok(frames.some(s => s.key === INDEX_KEY));
    for (const { key, disk } of frames) {
      const reopened = createStorageHarness(disk);
      const row = (await reopened.storage.getProjectList()).find(e => e.id === "main");
      assert.ok(!reopened.reads.includes(recordKey("other")), key);
      const text = disk[recordKey("main")];
      const actual = text ? JSON.parse(text) : null;
      assert.equal(row?.title, actual?.project.title, key);
      assert.equal(row?.formationCount, actual?.formations.length, key);
      assert.equal(reopened.store.get(recordKey("main")), text, key);
      assert.equal(reopened.store.get(recordKey("other")), disk[recordKey("other")]);
      const again = createStorageHarness(Object.fromEntries(reopened.store));
      assert.deepEqual(await again.storage.getProjectList(), await reopened.storage.getProjectList());
      assert.ok(!again.reads.includes(recordKey("main")), "a completed recovery returns to index-only startup");
    }
  });
}

test("unmarked legacy bodies are neither deleted nor silently brought back by unrelated saves", async () => {
  const prior = createStorageHarness();
  await prior.storage.saveProject(makeState("lost", "Possible interrupted deletion"), editor);
  const text = prior.store.get(recordKey("lost"));
  const h = createStorageHarness({ [recordKey("lost")]: text });
  assert.deepEqual(await h.storage.getProjectList(), []);
  await h.storage.saveProject(makeState("new", "New"), editor);
  assert.deepEqual((await h.storage.getProjectList()).map(row => row.id), ["new"]);
  assert.equal(h.store.get(recordKey("lost")), text);
});

test("an interrupted rename of a previously untitled record does not lock unrelated projects", async () => {
  const h = createStorageHarness();
  await h.storage.saveProject(makeState("other", "Other"), editor);
  const index = JSON.parse(h.store.get(INDEX_KEY));
  index.entries.push({ id: "old", summary: { hasFormations: false } });
  h.store.set(INDEX_KEY, JSON.stringify(index));
  h.store.set(recordKey("old"), JSON.stringify({ version: "0.1.0", project: {}, formations: [] }));
  const editing = createStorageHarness(Object.fromEntries(h.store));
  await editing.storage.saveProject(makeState("old", "Renamed"), editor);
  const disk = editing.snapshots.find(s => s.key === recordKey("old")).disk;
  const recovered = createStorageHarness(disk);
  assert.equal((await recovered.storage.loadProject("other")).project.title, "Other");
  assert.deepEqual((await recovered.storage.getProjectList()).map(e => e.title), ["Renamed", "Other"]);
  const newer = JSON.parse(disk[recordKey("old")]);
  newer.modifiedAt = "2001-01-01T00:00:00Z";
  const wrongVersion = createStorageHarness({ ...disk, [recordKey("old")]: JSON.stringify(newer) });
  await assert.rejects(wrongVersion.storage.getProjectList(), /storage is invalid/);
  assert.deepEqual(wrongVersion.writes, []);
});

test("deleting from a full store can start by shrinking the index without reserving more space", async () => {
  const h = createStorageHarness();
  await h.storage.saveProject(makeState("main", "Main"), editor);
  await h.storage.saveProject(makeState("other", "Other"), editor);
  const [row] = await h.storage.getProjectList();
  h.setFailOnSet(key => !h.store.has(key));
  await h.storage.deleteProject(row.id, row);
  assert.equal(h.store.has(recordKey(row.id)), false);
  assert.deepEqual((await createStorageHarness(Object.fromEntries(h.store)).storage.getProjectList()).map(e => e.id), ["main"]);
});

test("iOS restoring a small legacy body after a rejected index write cannot destroy the larger file first", async t => {
  const old = createStorageHarness();
  await old.storage.saveProject(makeState("p", "Old", []), editor);
  const body = old.store.get(recordKey("p"));
  assert.ok(body.length <= 1024);
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = "ios";
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const h = createStorageHarness(Object.fromEntries(old.store));
  let refused = false;
  h.setFailOnSet(key => {
    if (key !== INDEX_KEY || refused) return false;
    refused = true;
    return true;
  });
  await assert.rejects(h.storage.saveProject(makeState("p", "Large", [makeFormation("large", 4, 32)]), editor), /write failed/);
  const writes = h.snapshots.filter(s => s.key === recordKey("p"));
  assert.equal(writes.length, 2);
  assert.ok(writes.every(s => s.disk[recordKey("p")].length > 1024));
  assert.equal(h.store.get(recordKey("p")).trimEnd(), body);
  assert.equal((await createStorageHarness(Object.fromEntries(h.store)).storage.loadProject("p")).project.title, "Old");
});

test("iOS shrinking an external project or index never switches it to inline between writes", async t => {
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = "ios";
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const native = readFileSync("node_modules/@react-native-async-storage/async-storage/ios/RNCAsyncStorage.mm", "utf8");
  const limit = Number(native.match(/RCTInlineValueThreshold = (\d+);/)[1]);
  const h = createStorageHarness();
  await h.storage.saveProject(makeState("main", "Long", [makeFormation("a", 4, 32)]), editor);
  assert.ok(h.store.get(recordKey("main")).length > limit);
  assert.ok(h.store.get(INDEX_KEY).length > limit);
  const short = makeState("main", "Small", []);
  await h.storage.saveProject(short, editor);
  assert.equal(JSON.parse(h.store.get(recordKey("main"))).project.title, "Small");
  assert.ok(h.store.get(recordKey("main")).length > limit);
  assert.ok(h.store.get(INDEX_KEY).length > limit);
  assert.equal(h.storage.exportProjectJSON(short, editor).endsWith("}"), true);
});

test("B1 fresh v2 storage stores each project under its own key and lists from index only", async () => {
  const h = createStorageHarness();
  await h.storage.saveProject(makeState("p1", "Alpha", [makeFormation("f1", 0, 2), makeFormation("f2", 4, 2)]), editor);
  await h.storage.saveProject(makeState("p2", "Beta", [makeFormation("f3", 1, 4)]), editor);

  assert.equal(h.store.has(LEGACY_KEY), false, "fresh writes must not create v1 key");
  assert.equal(h.store.has(INDEX_KEY), true, "index key must exist");
  assert.equal(h.store.has(recordKey("p1")), true, "p1 must have its own v2 key");
  assert.equal(h.store.has(recordKey("p2")), true, "p2 must have its own v2 key");

  const rawIndex = JSON.parse(h.store.get(INDEX_KEY));
  const indexEntryP1 = rawIndex.entries.find((e) => e.id === "p1");
  assert.equal(indexEntryP1.formationCount, 2);
  assert.equal(indexEntryP1.title, "Alpha");
  assert.equal("autoAnalysis" in indexEntryP1, false, "index must not embed full project analysis");

  const reopened = createStorageHarness(Object.fromEntries(h.store));
  const list = await reopened.storage.getProjectList();
  assert.deepEqual(list.map((e) => e.id), ["p2", "p1"]);
  assert.equal(list[1].formationCount, 2);
  assert.equal(reopened.reads.includes(recordKey("p1")), false, "getProjectList must not read per-project records");
  assert.equal(reopened.reads.includes(recordKey("p2")), false, "getProjectList must not read per-project records");
  assert.equal(reopened.storage.getStorageMigrationStatus(), "none");

  const loaded = await reopened.storage.loadProject("p1");
  assert.equal(loaded.project.title, "Alpha");
  assert.equal(loaded.formations.length, 2);
});

test("B1 all-or-nothing v1 to v2 migration verifies every record and removes v1 on success", async () => {
  const seed = createStorageHarness();
  const p1File = seed.storage.stateToProjectFile(makeState("p1", "Legacy One", [makeFormation("f1", 0, 2)]), editor);
  const p2File = seed.storage.stateToProjectFile(makeState("p2", "Legacy Two", [makeFormation("f2", 2, 5)]), editor);
  const v1Blob = JSON.stringify({
    entries: [
      { id: "p1", title: "Legacy One", savedAt: p1File.modifiedAt, dancerCount: 2, hasVideo: false, hasCalibration: false },
      { id: "p2", title: "Legacy Two", savedAt: p2File.modifiedAt, dancerCount: 5, hasVideo: false, hasCalibration: false },
    ],
    records: {
      p1: JSON.stringify(p1File),
      p2: JSON.stringify(p2File),
    },
  });

  const h = createStorageHarness({ [LEGACY_KEY]: v1Blob });
  const list = await h.storage.getProjectList();
  assert.deepEqual(list.map((e) => e.id), ["p1", "p2"]);
  assert.equal(h.storage.getStorageMigrationStatus(), "migrated");
  assert.equal(h.store.has(LEGACY_KEY), false, "v1 key must be removed after verified migration");
  assert.equal(h.store.has(INDEX_KEY), true);
  assert.equal(h.store.has(recordKey("p1")), true);
  assert.equal(h.store.has(recordKey("p2")), true);
  assert.equal((await h.storage.loadProject("p2")).project.title, "Legacy Two");
});

function oldLibrary() {
  const small = JSON.stringify({ version: "0.1.0", project: {}, formations: [makeFormation("f", 0)],
    video: { mediaPath: "choreostage-media/video-101.mov", duration: 12, format: "mov" } });
  const large = JSON.stringify({ version: "0.1.0", project: { title: "演出" }, formations: [makeFormation("a", 1)],
    replacedWork: { formations: [makeFormation("b", 2, 24)], formationTransitions: [] } });
  return JSON.stringify({ entries: [{ id: "keep", title: "保留" }, { id: "large", title: "演出" }],
    records: { keep: small, large } });
}

function useIOSStorage(t) {
  const previous = process.env.EXPO_OS;
  process.env.EXPO_OS = "ios";
  t.after(() => { if (previous === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = previous; });
}

test("a late error removing v1 must not erase the verified v2 library", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  const remove = h.asyncStorage.removeItem;
  h.asyncStorage.removeItem = async key => {
    await remove(key);
    if (key === LEGACY_KEY) throw new Error("manifest write failed after unlink");
  };
  assert.deepEqual((await h.storage.getProjectList()).map(row => row.title), ["保留", "演出"]);
  const cold = createStorageHarness(h.store);
  assert.deepEqual((await cold.storage.getProjectList()).map(row => row.title), ["保留", "演出"]);
  assert.equal((await cold.storage.loadProject("large")).replacedWork.formations[0].dancers.length, 24);
  assert.equal((await cold.storage.loadProject("keep")).video.mediaPath, "choreostage-media/video-101.mov");
});

test("if v1 removal fails before touching the old store, deleting a work during fallback leaves no readable v2 copy", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  const remove = h.asyncStorage.removeItem;
  h.asyncStorage.removeItem = async key => {
    if (key === LEGACY_KEY) throw new Error("removal refused");
    await remove(key);
  };
  const row = (await h.storage.getProjectList()).find(entry => entry.id === "large");
  assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");
  await h.storage.deleteProject("large", row);
  h.asyncStorage.removeItem = remove;
  assert.equal(await h.storage.retryStorageMigration(), true);
  const cold = createStorageHarness(h.store);
  assert.equal(await cold.storage.loadProject("large"), null);
  assert.equal((await cold.storage.loadProject("keep")).project.title, "保留");
});

test("iOS migration rolls back a body or index that became visible before its write rejected", async t => {
  useIOSStorage(t);
  for (const failed of [recordKey("keep"), recordKey("large"), INDEX_KEY]) {
    const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
    const write = h.asyncStorage.setItem;
    h.asyncStorage.setItem = async (key, value) => {
      await write(key, value);
      if (key === failed) throw new Error("manifest rejected after native mutation");
    };
    const rows = await h.storage.getProjectList();
    assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");
    assert.deepEqual([...h.store.keys()], [LEGACY_KEY], failed);
    const id = failed === recordKey("keep") ? "keep" : "large";
    await h.storage.deleteProject(id, rows.find(row => row.id === id));
    h.asyncStorage.setItem = write;
    assert.equal(await h.storage.retryStorageMigration(), true);
    const cold = createStorageHarness(h.store);
    assert.equal(await cold.storage.loadProject(id), null);
    assert.equal((await cold.storage.getProjectList()).length, 1);
  }
});

test("iOS migration rollback preserves pre-existing independent contents even on an early refusal", async t => {
  useIOSStorage(t);
  const existing = JSON.stringify({ ...JSON.parse(JSON.parse(oldLibrary()).records.large), project: { title: "原稿" } });
  for (const failed of [recordKey("keep"), INDEX_KEY]) {
    const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary(), [recordKey("keep")]: existing });
    h.setFailOnSet(key => key === failed);
    await h.storage.getProjectList();
    assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");
    assert.equal(h.store.get(recordKey("keep")), existing);
    assert.equal(h.store.has(recordKey("large")), false);
    assert.equal(h.store.get(LEGACY_KEY), oldLibrary());
  }
});

test("iOS successful migration preserves both large and small legacy bodies verbatim", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  await h.storage.getProjectList();
  assert.equal(h.storage.getStorageMigrationStatus(), "migrated");
  for (const [id, json] of Object.entries(JSON.parse(oldLibrary()).records)) {
    assert.equal(h.store.get(recordKey(id)), json);
  }
});

test("iOS migration retries cleanup once without changing the original small body", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  const key = recordKey("keep");
  let attempts = 0;
  const remove = h.asyncStorage.removeItem;
  h.setFailOnSet(k => k === INDEX_KEY);
  h.asyncStorage.removeItem = async k => {
    if (key === k && ++attempts === 1) throw new Error("cleanup refused before unlink");
    await remove(k);
  };
  const row = (await h.storage.getProjectList()).find(item => item.id === "keep");
  const temp = h.snapshots.find(s => s.key === key).disk[key];
  assert.equal(temp, JSON.parse(oldLibrary()).records.keep);
  assert.equal(attempts, 2);
  assert.equal(h.store.has(key), false);
  await h.storage.deleteProject("keep", row);
  assert.equal(await createStorageHarness(h.store).storage.loadProject("keep"), null);
});

test("iOS migration also flushes the cleanup if the in-memory key was already removed", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  const key = recordKey("keep");
  const { removeItem, setItem } = h.asyncStorage;
  h.setFailOnSet(k => k === INDEX_KEY);
  let rejected = false;
  let persisted = null;
  h.asyncStorage.setItem = async (k, value) => {
    await setItem(k, value);
    if (k === key && value.length <= 1024) persisted = value;
  };
  h.asyncStorage.removeItem = async k => {
    if (!h.store.has(k)) return; // no manifest change, so no flush
    await removeItem(k);
    if (k !== key) return;
    if (!rejected) { rejected = true; throw new Error("manifest did not persist removal"); }
    persisted = null;
  };
  const row = (await h.storage.getProjectList()).find(item => item.id === "keep");
  assert.equal(rejected, true);
  await h.storage.deleteProject("keep", row);
  assert.equal(persisted, null);
});

test("iOS migration leaves an untouched inline original byte-for-byte intact on write refusal", async t => {
  useIOSStorage(t);
  const prior = JSON.parse(oldLibrary()).records.keep;
  const key = recordKey("large");
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary(), [key]: prior });
  let refused = false;
  h.setFailOnSet(k => k === key && !refused && (refused = true));
  await h.storage.getProjectList();
  assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");
  assert.equal(h.store.get(key), prior);
  assert.equal(h.writes.filter(k => k === key).length, 1);
});

test("restoring a prior inline work after migration never unlinks its only external copy first", async t => {
  useIOSStorage(t);
  const key = recordKey("large");
  const prior = JSON.parse(oldLibrary()).records.keep;
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary(), [key]: prior });
  h.setFailOnSet(k => k === INDEX_KEY);
  await h.storage.getProjectList();
  assert.ok(prior.length <= 1024 && h.snapshots.find(s => s.key === key).disk[key].length > 1024);
  assert.equal(h.store.get(key).trimEnd(), prior);
  assert.ok(h.store.get(key).length > 1024);
});

test("web migration failure also restores an independent pre-existing body without padding", async t => {
  const { a, A } = webTabs(t);
  const prior = JSON.parse(oldLibrary()).records.keep;
  a.store.set(LEGACY_KEY, oldLibrary());
  a.store.set(recordKey("large"), prior);
  a.setFailOnSet(key => key === INDEX_KEY);
  await A.getProjectList();
  assert.equal(a.store.get(recordKey("large")), prior);
  assert.equal(A.getStorageMigrationStatus(), "pending-retry");
});

test("an ambiguous v1 cleanup error preserves verified data until the next successful read", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  const remove = h.asyncStorage.removeItem;
  h.asyncStorage.removeItem = async key => {
    await remove(key);
    if (key === LEGACY_KEY) {
      h.setFailOnGet(k => k === LEGACY_KEY);
      throw new Error("manifest failed");
    }
  };
  await assert.rejects(h.storage.getProjectList(), /read failed/);
  assert.ok(h.store.has(INDEX_KEY) && h.store.has(recordKey("keep")) && h.store.has(recordKey("large")));
  h.setFailOnGet(null);
  assert.deepEqual((await h.storage.getProjectList()).map(row => row.title), ["保留", "演出"]);
});

test("iOS v1 fallback stays external after removing a large work", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  h.setFailOnSet(key => key === INDEX_KEY);
  await h.storage.getProjectList();
  await h.storage.deleteProject("large");
  const raw = h.store.get(LEGACY_KEY);
  assert.ok(raw.trimEnd().length <= 1024, "the remaining work fits inside the manifest");
  assert.ok(raw.length > 1024, "do not unlink the original external file before updating the manifest");
  const next = createStorageHarness(h.store);
  assert.deepEqual((await next.storage.getProjectList()).map(row => row.title), ["保留"]);
});

test("a later iOS preference write cannot commit a failed v1 deletion or hide the next successful save", async t => {
  useIOSStorage(t);
  const initial = JSON.parse(oldLibrary());
  initial.entries.pop();
  delete initial.records.large;
  const inline = JSON.stringify(initial);
  assert.ok(inline.length <= 1024);
  const h = createStorageHarness({ [LEGACY_KEY]: inline });
  h.setFailOnSet(key => key === INDEX_KEY);
  await h.storage.getProjectList();
  // iOS 先修改内存清单，最后才整体写回。外部文件若已登记，后续只改文件，不重写清单。
  const { setItem } = h.asyncStorage;
  let manifest = inline, external, reject = true;
  h.asyncStorage.setItem = async (key, value) => {
    if (key !== LEGACY_KEY) return setItem(key, value);
    if (value.length > 1024) {
      external = value;
      if (manifest === null) return;
      manifest = null;
    } else manifest = value;
    if (reject) { reject = false; throw new Error("manifest full"); }
    h.store.set(key, manifest ?? external);
  };
  await assert.rejects(h.storage.deleteProject("keep"), /manifest full/);
  // 在下一次保存前切换镜像等无关偏好，整份清单会再次落盘。
  assert.equal(manifest ?? external, inline);
  await h.storage.saveProject(makeState("keep", "保存成功"), editor);
  const next = createStorageHarness(h.store);
  assert.equal((await next.storage.loadProject("keep")).project.title, "保存成功");
});

test("retry on iOS cannot migrate a deletion rejected by disk but visible in the native cache", async t => {
  useIOSStorage(t);
  const h = createStorageHarness({ [LEGACY_KEY]: oldLibrary() });
  h.setFailOnSet(key => key === INDEX_KEY);
  await h.storage.getProjectList();
  h.setFailOnSet(null);
  const { setItem, getItem } = h.asyncStorage;
  let cached;
  h.asyncStorage.setItem = async (key, value) => {
    if (key === LEGACY_KEY) { cached = value; throw new Error("write rejected"); }
    return setItem(key, value);
  };
  h.asyncStorage.getItem = async key => key === LEGACY_KEY && cached ? cached : getItem(key);
  await assert.rejects(h.storage.deleteProject("keep"), /write rejected/);
  assert.equal(h.store.get(LEGACY_KEY), oldLibrary());
  assert.equal(await h.storage.retryStorageMigration(), true);
  const cold = createStorageHarness(h.store);
  assert.deepEqual((await cold.storage.getProjectList()).map(row => row.title), ["保留", "演出"]);
  assert.equal((await cold.storage.loadProject("keep")).video.mediaPath, "choreostage-media/video-101.mov");
});

test("B1 failed migration stays completely on v1 for reads and writes and succeeds on retryStorageMigration", async () => {
  const seed = createStorageHarness();
  const p1File = seed.storage.stateToProjectFile(makeState("p1", "Legacy One"), editor);
  const p2File = seed.storage.stateToProjectFile(makeState("p2", "Legacy Two"), editor);
  const v1Blob = JSON.stringify({
    entries: [
      { id: "p1", title: "Legacy One", savedAt: p1File.modifiedAt, dancerCount: 3, hasVideo: false, hasCalibration: false },
      { id: "p2", title: "Legacy Two", savedAt: p2File.modifiedAt, dancerCount: 3, hasVideo: false, hasCalibration: false },
    ],
    records: {
      p1: JSON.stringify(p1File),
      p2: JSON.stringify(p2File),
    },
  });

  const h = createStorageHarness({ [LEGACY_KEY]: v1Blob });
  // Fail writing the second project during migration
  h.setFailOnSet((key) => key === recordKey("p2"));

  const list = await h.storage.getProjectList();
  assert.deepEqual(list.map((e) => e.id), ["p1", "p2"], "all projects remain visible via v1 fallback");
  assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");
  assert.equal(h.store.has(LEGACY_KEY), true, "v1 key must stay intact on failed migration");
  assert.equal(h.store.has(INDEX_KEY), false, "v2 index must not exist after failed migration");
  assert.equal(h.store.has(recordKey("p1")), false, "partial v2 project key should be rolled back");

  // Writes during this session must continue going to v1!
  await h.storage.saveProject(makeState("p1", "Edited On V1"), editor);
  assert.equal(JSON.parse(h.store.get(LEGACY_KEY)).entries[0].title, "Edited On V1");
  assert.equal((await h.storage.loadProject("p1")).project.title, "Edited On V1");
  assert.equal(h.store.has(INDEX_KEY), false);

  // Retry while still failing returns false and stays pending-retry
  assert.equal(await h.storage.retryStorageMigration(), false);
  assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");

  // Clear failure and retry -> migrates everything including the v1 edit!
  h.setFailOnSet(null);
  assert.equal(await h.storage.retryStorageMigration(), true);
  assert.equal(h.storage.getStorageMigrationStatus(), "migrated");
  assert.equal(h.store.has(LEGACY_KEY), false);
  assert.equal(h.store.has(INDEX_KEY), true);
  assert.equal((await h.storage.loadProject("p1")).project.title, "Edited On V1");
  assert.equal((await h.storage.loadProject("p2")).project.title, "Legacy Two");
});

test("B1 migration fails and falls back to v1 when readback verification mismatches", async () => {
  const seed = createStorageHarness();
  const p1File = seed.storage.stateToProjectFile(makeState("p1", "Verify Me"), editor);
  const v1Blob = JSON.stringify({
    entries: [{ id: "p1", title: "Verify Me", savedAt: p1File.modifiedAt, dancerCount: 3, hasVideo: false, hasCalibration: false }],
    records: { p1: JSON.stringify(p1File) },
  });

  const h = createStorageHarness({ [LEGACY_KEY]: v1Blob });
  h.setCorruptReadback((key) => key === recordKey("p1"));

  const list = await h.storage.getProjectList();
  assert.equal(list.length, 1);
  assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");
  assert.equal(h.store.has(LEGACY_KEY), true);
});

test("B1 legacy records without a title or video migrate to a readable index without rewriting their bodies", async () => {
  const records = {
    absent: JSON.stringify({ version: "0.1.0", project: {}, formations: [] }),
    empty: JSON.stringify({ version: "0.1.0", project: { title: null }, video: { format: "mov", duration: 8 } }),
    named: JSON.stringify({ version: "0.1.0", project: { title: "Name in file" } }),
    indexed: JSON.stringify({ version: "0.1.0", project: { title: "Old name" } }),
  };
  const entries = Object.keys(records).map((id) => ({ id, title: id === "indexed" ? "Name in index" : "" }));
  const h = createStorageHarness({ [LEGACY_KEY]: JSON.stringify({ entries, records }) });
  const first = await h.storage.getProjectList();
  assert.equal(h.storage.getStorageMigrationStatus(), "migrated");
  assert.deepEqual(first.map(e => e.hasVideo), [false, true, false, false]);
  const reopened = createStorageHarness(Object.fromEntries(h.store));
  const list = await reopened.storage.getProjectList();
  assert.deepEqual(list.map(({ title, hasVideo }) => [title, hasVideo]), [
    ["未命名编舞", false], ["未命名编舞", true], ["Name in file", false], ["Name in index", false],
  ]);
  for (const [id, raw] of Object.entries(records)) {
    assert.equal(reopened.store.get(recordKey(id)), raw);
    assert.ok(!reopened.reads.includes(recordKey(id)), "newly migrated index needs no repair");
  }
});

test("a title held only in the legacy index survives opening, sharing and an unrelated edit", async () => {
  const title = "冬季汇演";
  const entries = [
    { id: "other", title: "未命名编舞 3" }, { id: "p", title },
    { id: "named", title: "Stale" }, { id: "blank", title: "  " },
    { id: "empty", title: "Stale" }, { id: "default", title: "Stale" },
  ];
  const record = title => JSON.stringify({ version: "0.1.0", project: { title }, formations: [makeFormation("f", 1)] });
  const records = {
    p: record(), other: record(null), named: record("Current"), blank: record(),
    empty: record(""), default: record("未命名编舞"),
  };
  const legacy = JSON.stringify({ entries, records });
  const h = createStorageHarness({ [LEGACY_KEY]: legacy });
  h.setFailOnSet(key => key === recordKey("p"));
  assert.equal((await h.storage.loadProject("p")).project.title, title);
  assert.equal(h.storage.getStorageMigrationStatus(), "pending-retry");
  assert.equal(h.store.get(LEGACY_KEY), legacy);
  h.setFailOnSet(null);
  assert.equal(await h.storage.retryStorageMigration(), true);

  const reopened = createStorageHarness(h.store);
  const file = await reopened.storage.loadProject("p");
  assert.equal(file.project.title, title);
  assert.equal((await reopened.storage.loadProject("other")).project.title, "未命名编舞 3");
  assert.equal((await reopened.storage.loadProject("named")).project.title, "Current");
  assert.equal((await reopened.storage.loadProject("blank")).project.title, undefined);
  assert.equal((await reopened.storage.loadProject("empty")).project.title, "");
  assert.equal((await reopened.storage.loadProject("default")).project.title, "未命名编舞");
  assert.equal(reopened.storage.importProjectJSON(records.p, "external").project.title, undefined);
  assert.deepEqual(reopened.writes, []);
  file.formations[0].dancers[0].name = "小童";
  const edited = makeState("p", file.project.title, file.formations);
  assert.equal(JSON.parse(reopened.storage.exportProjectJSON(edited, editor)).project.title, title);
  await reopened.storage.saveProject(edited, editor);
  const next = createStorageHarness(h.store);
  assert.equal((await next.storage.getProjectList()).find(row => row.id === "p").title, title);
  assert.equal(JSON.parse(next.store.get(recordKey("p"))).project.title, title);
  assert.equal((await next.storage.loadProject("p")).formations[0].dancers[0].name, "小童");
  assert.equal(next.store.get(recordKey("other")), records.other);
});

test("B1 a previously migrated index with a missing title recovers only the affected legacy entries", async () => {
  const h = createStorageHarness();
  await h.storage.saveProject(makeState("healthy", "Healthy"), editor);
  const index = JSON.parse(h.store.get(INDEX_KEY));
  for (const [id, title] of [["a", undefined], ["b", null]]) {
    index.entries.push({ id, title, hasVideo: true, summary: { formation: null, hasFormations: false, hasPreview: false, unreadable: false } });
    h.store.set(recordKey(id), JSON.stringify({ version: "0.1.0", project: { title }, formations: [] }));
  }
  h.store.set(INDEX_KEY, JSON.stringify(index));
  const recovered = createStorageHarness(Object.fromEntries(h.store));
  const list = await recovered.storage.getProjectList();
  assert.deepEqual(list.map(({ title, hasVideo }) => [title, hasVideo]), [
    ["Healthy", false], ["未命名编舞", false], ["未命名编舞", false],
  ]);
  assert.ok(!recovered.reads.includes(recordKey("healthy")));
  assert.deepEqual(recovered.writes, [], "listing alone must not overwrite the legacy store");
  assert.equal((await recovered.storage.loadProject("healthy")).formations.length, 1);
  await recovered.storage.saveProject(makeState("new", "New"), editor);
  const reopened = createStorageHarness(Object.fromEntries(recovered.store));
  assert.deepEqual((await reopened.storage.getProjectList()).map(e => e.id), ["new", "healthy", "a", "b"]);
  for (const id of ["a", "b", "healthy"]) {
    assert.equal(reopened.store.get(recordKey(id)), h.store.get(recordKey(id)));
    assert.ok(!reopened.reads.includes(recordKey(id)), "next save persists a complete index");
  }
});

test("B1 malformed indexes or unverifiable missing titles still block reads and writes without touching disk", async () => {
  const legacy = JSON.stringify({ version: "0.1.0", project: {} });
  const named = JSON.stringify({ version: "0.1.0", project: { title: "Named" } });
  for (const [title, body] of [[42, legacy], [false, legacy], [null, "{bad"], [undefined, undefined], [null, named]]) {
    const h = createStorageHarness({
      [INDEX_KEY]: JSON.stringify({ version: 2, entries: [{ id: "p1", title, summary: {} }] }),
      ...(body === undefined ? {} : { [recordKey("p1")]: body }),
    });
    await assert.rejects(h.storage.getProjectList(), /Saved project storage is invalid/);
    await assert.rejects(h.storage.saveProject(makeState("new", "New"), editor), /Saved project storage is invalid/);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.removals, []);
  }
});
