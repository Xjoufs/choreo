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
  const store = new Map(Object.entries(initialStore));
  const reads = [];
  const writes = [];
  const removals = [];
  let failOnSet = null;
  let failOnGet = null;
  let corruptReadback = null;

  const asyncStorage = {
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
    },
    async removeItem(key) {
      removals.push(key);
      store.delete(key);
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
    store,
    reads,
    writes,
    removals,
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
