import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

// Expo SDK 56 made File.copy() / Directory.copy() return a Promise and SDK 58 did the same for
// File.write(); copySync() / writeSync() keep the old blocking behaviour. These tests drive the
// production call sites against a file system with exactly that split, so an un-awaited write or
// copy shows up as a missing or empty file at the moment the app hands it on.

const sourceRoot = process.env.CHOREO_SOURCE_ROOT ?? process.cwd();
const require = createRequire(pathToFileURL(path.join(sourceRoot, "package.json")).href);
const ts = require("typescript");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function sdk58FileSystem() {
  const disk = new Map();
  const failingCopies = new Set();
  const later = (work) => new Promise((resolve, reject) => setImmediate(() => {
    try { work(); resolve(); } catch (error) { reject(error); }
  }));
  const join = (...parts) => parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
  let now = 0;
  const changed = new Map();
  class File {
    get modificationTime() { return changed.get(this.uri) ?? 0; }
    get size() {
      const value = disk.get(this.uri);
      return typeof value === "string" ? Buffer.byteLength(value) : value?.byteLength ?? 0;
    }
    constructor(...parts) { this.uri = join(...parts); }
    get name() { return this.uri.split("/").at(-1); }
    get exists() { return disk.has(this.uri); }
    create() { disk.set(this.uri, ""); }
    delete() { disk.delete(this.uri); }
    async bytes() { return disk.get(this.uri).slice(); }
    write(content) { return later(() => { changed.set(this.uri, ++now); disk.set(this.uri, content); }); }
    writeSync(content) { disk.set(this.uri, content); }
    copy(destination) { return later(() => this.copySync(destination)); }
    copySync(destination) {
      if (!disk.has(this.uri) || failingCopies.has(this.uri)) throw new Error(`cannot copy ${this.uri}`);
      disk.set(destination.uri, disk.get(this.uri));
    }
    async text() { return disk.get(this.uri); }
  }
  class Directory {
    constructor(...parts) { this.uri = join(...parts); }
    create() {}
    list() {
      return [...disk.keys()].filter(key => key.startsWith(this.uri + "/") && !key.slice(this.uri.length + 1).includes("/"))
        .map(key => new File(key));
    }
    delete() {
      for (const key of disk.keys()) if (key.startsWith(this.uri + "/")) disk.delete(key);
    }
  }
  const Paths = { document: new Directory("file:///documents"), cache: new Directory("file:///caches") };
  return { disk, failingCopies, module: { File, Directory, Paths } };
}

function loader(stubs) {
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
  return load;
}

function detectionStorage() {
  const fs = sdk58FileSystem();
  const cache = loader({ "expo-file-system": fs.module })("src/services/detectionCache.ts");
  const scan = (n) => ({
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml",
    detectionFps: 10, durationSeconds: 1, imageSize: { width: 100, height: 50 },
    frames: [{ timestamp: 0, detections: [n, null, n + 1].map((value, i) => ({
      bbox: { x1: n + i, y1: 0, x2: n + i + 5, y2: 10 }, score: 0.9, footPoint: { x: n + i, y: 10 },
      hist: value === null ? null : new Float32Array([value, 0, 1]), valid: value === null ? null : [true, false, true],
    })) }],
  });
  const policy = { engine: "coreml" };
  return {
    ...fs, scan, cache, policy,
    save: (n) => cache.saveDetectionCache("video", scan(n), policy),
    load: () => cache.loadDetectionCache("video", policy),
    file: (ext) => [...fs.disk.keys()].find(key => key.endsWith(ext)),
  };
}

test("a second project keeps the first usable and unrelated files intact, but only three pairs fit", async () => {
  const { disk, scan, cache, policy } = detectionStorage();
  const foreign = "file:///caches/choreo-detect-foreign-notes.txt";
  disk.set(foreign, "keep me");
  for (const [i, key] of ["A", "B", "C"].entries()) await cache.saveDetectionCache(key, scan(i+1), policy);
  for (const [i, key] of ["A", "B", "C"].entries()) assert.deepEqual(await cache.loadDetectionCache(key, policy), scan(i+1));
  assert.equal(disk.get(foreign), "keep me");
  await cache.saveDetectionCache("D", scan(4), policy);
  assert.equal(disk.size, 7);
  assert.equal(await cache.loadDetectionCache("A", policy), null);
  for (const [i, key] of ["B", "C", "D"].entries()) assert.deepEqual(await cache.loadDetectionCache(key, policy), scan(i+2));
});

test("detection cache keys survive container changes but never reuse a changed file size or empty scan", async () => {
  const { disk, scan, save, load, cache, policy } = detectionStorage();
  const mediaPath = "choreostage-media/video-123.mov";
  const key = (base, fileSize) => cache.detectionCacheKey({ uri: base + mediaPath, mediaPath, fileSize });
  await cache.saveDetectionCache(key("file:///a/", 123), scan(5), policy);
  assert.deepEqual(await cache.loadDetectionCache(key("file:///b/", 123), policy), scan(5));
  assert.equal(await cache.loadDetectionCache(key("file:///b/", 456), policy), null);
  await save(1);
  const path = [...disk.keys()].find(k => k.endsWith(".json") && JSON.parse(disk.get(k)).key === "video");
  const blob = JSON.parse(disk.get(path));
  blob.frames[0].d = [];
  blob.histWidth = 0;
  blob.histTag = 2166136261;
  disk.set(path, JSON.stringify(blob));
  disk.set(path.replace(/json$/, "bin"), new Uint8Array());
  assert.equal(await load(), null);
  await save(2);
  await cache.saveDetectionCache("video", { ...scan(3), model: "obsolete" }, policy);
  assert.equal(await load(), null);
  assert.equal(disk.size, 2);
});

test("native scans must match video, producer and model content before a detection cache hit", async () => {
  const { disk, file, scan, load, save, cache, policy } = detectionStorage();
  await save(1);
  const path = file(".json");
  const original = disk.get(path);
  const manifest = JSON.parse(readFileSync("modules/choreo-pose/ios/pose-960.manifest.json", "utf8"));
  for (const mutate of [
    data => { data.version = 2; },
    data => { delete data.modelRevision; },
    data => { data.modelRevision = "obsolete"; },
    data => { data.key = "other"; },
    data => { data.meta.model = "unknown"; },
    data => { data.meta.model = "pose-960-coreml-cpu"; },
    data => { data.meta.source = "mock"; },
    data => { delete data.meta.source; },
    data => { data.meta.engine = "vision-2d"; },
    data => { data.meta.platform = "other"; },
    data => { data.meta.detectionFps = 15; },
  ]) {
    const data = JSON.parse(original);
    mutate(data);
    disk.set(path, JSON.stringify(data));
    assert.equal(await load(), null, String(mutate));
  }
  disk.set(path, original);
  assert.equal(JSON.parse(original).modelRevision, "pose-960-coreml:" + manifest.files.map(file => file.sha256).join(":"));
  assert.equal(await cache.loadDetectionCache("video", { engine: "vision-2d", system: "18" }), null);
  assert.equal(await cache.loadDetectionCache("video", { ...policy, model: "pose-960-coreml-cpu" }), null);
  const cpu = { ...scan(2), checkedOnPad: true, model: "pose-960-coreml-cpu" };
  await cache.saveDetectionCache("ipad", cpu, { ...policy, pad: true });
  assert.deepEqual(await cache.loadDetectionCache("ipad", { ...policy, pad:true }), cpu);
  assert.equal(await cache.loadDetectionCache("ipad", policy), null);
  const vision = { ...scan(2), engine: "vision-2d", model: "apple-vision-2d" };
  const apple = { engine: "vision-2d", system: "18.4" };
  await cache.saveDetectionCache("vision", vision, apple);
  assert.deepEqual(await cache.loadDetectionCache("vision", apple), vision);
  assert.equal(await cache.loadDetectionCache("vision", { ...apple, system: "18.5" }), null);
  assert.equal(await cache.loadDetectionCache("vision", { engine: "vision-2d" }), null);
});

test("detection cache rejects equal-size colour replacement and unknown producers", async () => {
  const { disk, file, scan, save, load, cache, policy } = detectionStorage();
  await save(1);
  const bin = file(".bin");
  const saved = disk.get(bin).slice();
  await save(2);
  disk.set(bin, saved);
  assert.equal(await load(), null, "same row count, previous colour samples");
  for (const bad of [{ source: "mock" }, { model: "legacy" }, { engine: "vision-2d" }]) {
    await cache.saveDetectionCache("unknown", { ...scan(2), ...bad }, policy);
    assert.equal(await cache.loadDetectionCache("unknown", policy), null);
  }
});

test("detection cache charges both files, caps reads and removes only older pairs under space pressure", async () => {
  const { disk, module: { File }, scan, cache, policy } = detectionStorage();
  const size = Object.getOwnPropertyDescriptor(File.prototype, "size").get;
  const charges = new Map();
  Object.defineProperty(File.prototype, "size", { get() {
    return charges.get(this.uri) ?? size.call(this);
  }});
  await cache.saveDetectionCache("A", scan(1), policy);
  await cache.saveDetectionCache("B", scan(2), policy);
  for (const key of disk.keys()) charges.set(key, 24 * 1024 * 1024);
  await cache.saveDetectionCache("C", scan(3), policy);
  assert.equal(await cache.loadDetectionCache("A", policy), null);
  assert.ok(await cache.loadDetectionCache("B", policy));
  assert.ok(await cache.loadDetectionCache("C", policy));
  for (const key of disk.keys()) charges.set(key, 64 * 1024 * 1024);
  let reads=0;
  File.prototype.bytes = async () => { reads++; return new Uint8Array(); };
  assert.equal(await cache.loadDetectionCache("B", policy), null);
  assert.equal(reads, 0, "oversize rejected before allocating the binary");
});

test("a failed metadata write and stale files never expose a partial pair or evict another usable scan", async () => {
  const { disk, module: { File }, scan, cache, policy } = detectionStorage();
  await cache.saveDetectionCache("A",scan(1),policy);
  disk.set("file:///caches/choreo-detect-9.bin",new Uint8Array(4));
  const write=File.prototype.write;
  File.prototype.write=async function(data) {
    await write.call(this,data);
    if (this.name.endsWith(".json")) throw new Error("full");
  };
  await cache.saveDetectionCache("B",scan(2),policy);
  assert.equal(await cache.loadDetectionCache("B",policy),null);
  assert.deepEqual(await cache.loadDetectionCache("A",policy),scan(1));
  assert.equal(disk.size,2);
  File.prototype.write=write;
  await cache.saveDetectionCache("C",scan(3),policy);
  assert.deepEqual(await cache.loadDetectionCache("C",policy),scan(3));
});

test("detection cache rejects partial or surplus colour data and broken row indices on disk", async () => {
  const { disk, save, load, file, scan } = detectionStorage();
  await save(1);
  assert.deepEqual(await load(), scan(1));
  const bin = file(".bin"), json = file(".json");
  const bytes = disk.get(bin);
  for (const length of [0, 12, 23, 25, 28, 36]) {
    const altered = new Uint8Array(length);
    altered.set(bytes.subarray(0, length));
    disk.set(bin, altered);
    assert.equal(await load(), null, `binary length ${length}`);
  }
  disk.set(bin, bytes);
  const original = disk.get(json);
  for (const index of [0, 2, -2, 0.5, "1", null]) {
    const broken = JSON.parse(original);
    broken.frames[0].d[2][7] = index;
    disk.set(json, JSON.stringify(broken));
    assert.equal(await load(), null, `descriptor index ${index}`);
  }
});

test("detection cache rejects unusable image dimensions, sample rates, rows and widths", async () => {
  const { disk, save, load, file } = detectionStorage();
  await save(1);
  const json = file(".json");
  const original = disk.get(json);
  for (const change of [
    data => { delete data.meta.imageSize; },
    data => { data.meta.imageSize.width = null; },
    data => { data.meta.detectionFps = 0; },
    data => { data.frames[0].d[0][1] = null; },
    data => { data.frames[0].d[0].pop(); },
    data => { data.histWidth = "3"; },
  ]) {
    const broken = JSON.parse(original);
    change(broken);
    disk.set(json, JSON.stringify(broken));
    assert.equal(await load(), null, String(change));
  }
});

test("detection cache accepts aligned and unaligned byte views and owns its decoded data", async () => {
  const { module: { File }, save, load, scan, disk, file } = detectionStorage();
  await save(1);
  const bytes = disk.get(file(".bin"));
  for (const start of [0, 1, 4]) {
    const buffer = new Uint8Array(bytes.length + 11).fill(255);
    buffer.set(bytes, start);
    File.prototype.bytes = async () => buffer.subarray(start, start + bytes.length);
    const loaded = await load();
    buffer.fill(0);
    assert.deepEqual(loaded, scan(1));
  }
});

test("detection cache never publishes an unfinished binary write and recovers on the next scan", async () => {
  const { module: { File }, save, load, file, scan, disk } = detectionStorage();
  await save(1);
  const write = File.prototype.write;
  let metadataVisible;
  File.prototype.write = async function (data) {
    if (this.name.endsWith(".bin")) {
      await write.call(this, data.slice(0, 12));
      metadataVisible = file(".json") !== undefined;
      throw new Error("no space");
    }
    await write.call(this, data);
  };
  await save(2);
  assert.equal(metadataVisible, false, "no readable metadata during replacement");
  assert.equal(await load(), null);
  File.prototype.write = write;
  await save(3);
  assert.deepEqual(await load(), scan(3));
});

test("detection cache keeps equal-size scans separate across overlapping reads and writes", async () => {
  const { module: { File }, save, load, scan } = detectionStorage();
  await save(1);
  const bytes = File.prototype.bytes;
  let next;
  File.prototype.bytes = async function () {
    const oldBytes = await bytes.call(this);
    next = save(2);
    await tick();
    await tick();
    return oldBytes;
  };
  const first = await load();
  File.prototype.bytes = bytes;
  await next;
  assert.deepEqual(first, scan(1));
  assert.deepEqual(await load(), scan(2));
});

function videoStorage(bridge = { prepareVideoBackup: () => false }) {
  const fs = sdk58FileSystem();
  const load = loader({
    "expo-file-system": fs.module, "react-native": { Platform: { OS: "ios" } },
    "expo-modules-core": { requireNativeModule: () => bridge },
  });
  return { disk: fs.disk, failingCopies: fs.failingCopies, storage: load("src/services/projectVideoStorage.ts") };
}

test("a picked video is fully copied into the project folder before its path is handed out", async () => {
  const { disk, storage } = videoStorage();
  disk.set("file:///picker/clip.mov", "video bytes");
  const video = await storage.preparePickedVideo(
    { uri: "file:///picker/clip.mov", fileName: "clip.mov", duration: 12000, width: 1920, height: 1080 },
    1_790_000_000_000,
  );
  assert.ok(video.mediaPath);
  assert.equal(disk.get(video.uri), "video bytes", "the returned uri must already hold the copied video");
});

test("a legacy project video is fully migrated before the project reopens on it", async () => {
  const { disk, storage } = videoStorage();
  disk.set("file:///old/tmp/clip.mp4", "old video bytes");
  const resolved = await storage.resolveProjectVideo(undefined, "file:///old/tmp/clip.mp4", "mp4");
  assert.equal(resolved.status, "ready");
  assert.equal(disk.get(resolved.uri), "old video bytes", "the migrated uri must already hold the video");
});

test("a legacy video that cannot be copied asks for a relink instead of failing later", async () => {
  const { disk, failingCopies, storage } = videoStorage();
  disk.set("file:///old/tmp/locked.mp4", "x");
  failingCopies.add("file:///old/tmp/locked.mp4");
  const resolved = await storage.resolveProjectVideo(undefined, "file:///old/tmp/locked.mp4", "mp4");
  await tick();
  assert.equal(resolved.status, "relink");
});

// Reuse the lifecycle harness (real hook, real project storage; only platform modules replaced).
let harnessSource = readFileSync(path.join(sourceRoot, "tests/projectLifecycle.test.mjs"), "utf8")
  .replace('import test from "node:test";', 'const test = () => {};')
  .replace('createRequire(import.meta.url)', `createRequire(${JSON.stringify(pathToFileURL(path.join(sourceRoot, "package.json")).href)})`)
  .replace('const filename = path.resolve(file);', `const filename = path.resolve(${JSON.stringify(sourceRoot)}, file);`);
harnessSource += "\nexport { harness, projectState, editorState, formation, analysis };\n";
const { harness, projectState, editorState, formation, analysis } = await import(`data:text/javascript;base64,${Buffer.from(harnessSource).toString("base64")}`);

function shareFixture() {
  const h = harness();
  const fs = sdk58FileSystem();
  const shared = [];
  h.stubs["react-native"].Platform.OS = "ios";
  Object.assign(h.stubs["expo-file-system"], fs.module);
  Object.assign(h.stubs["expo-sharing"], {
    isAvailableAsync: async () => true,
    shareAsync: async uri => { shared.push(fs.disk.get(uri)); },
  });
  const state = projectState();
  state.choreography.formations = [formation("a", 1), formation("b", 3)];
  h.state = state;
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  return { h, fs, state, shared, render: () => h.render(hook) };
}

test("sharing an unreadable local card warns before any write and cancellation leaves the draft intact", async () => {
  const { h, fs, state, shared, render } = shareFixture();
  state.choreography.formations[1].dancers[1].id = 1;
  const before = JSON.stringify(state);
  const request = render().exportProject();
  await tick();
  assert.equal(h.alerts.length, 1);
  const [title, message, buttons] = h.alerts[0];
  assert.match(title, /无法.*导入/);
  assert.match(message, /当前队形.*第 2 张/);
  assert.match(message, /编号重复/);
  assert.equal(fs.disk.size, 0);
  buttons.find(button => button.style === "cancel").onPress();
  await request;
  assert.deepEqual(shared, []);
  assert.equal(fs.disk.size, 0);
  assert.equal(JSON.stringify(state), before);
});

test("a damaged preview is identified in either storage layout; only explicit confirmation keeps a repair copy", async () => {
  for (const field of ["analysisPreview", "autoAnalysis"]) {
    const { h, fs, state, shared, render } = shareFixture();
    state[field] = { ...analysis("preview"), formations: [formation("c", "2")] };
    const { setTxLocale } = h.load("src/i18n/tx.ts");
    setTxLocale("en");
    try {
      const request = render().exportProject();
      await tick();
      assert.equal(h.alerts.length, 1);
      const [title, message, buttons] = h.alerts[0];
      assert.match(title, /cannot be imported/i);
      assert.match(message, /preview.*1/i);
      assert.match(message, /time/i);
      assert.equal(fs.disk.size, 0);
      buttons.find(button => button.style !== "cancel").onPress();
      await request;
      assert.equal(shared.length, 1);
      assert.equal(JSON.parse(shared[0]).analysisPreview.formations[0].videoTime, "2");
      assert.equal(h.storage.importProjectJSON(shared[0], "external"), "time");
    } finally { setTxLocale("zh"); }
  }
});

test("a share warning cannot authorize another revision, reopened work, or a closed editor", async () => {
  for (const change of ["revision", "sourceRevision", "unmount"]) {
    const { h, fs, state, shared, render } = shareFixture();
    const second = state.choreography.formations[1];
    second.rawDancers = second.dancers.map(person => ({ ...person, id: 1 }));
    const request = render().exportProject();
    await tick();
    assert.equal(h.alerts.length, 1);
    if (change === "unmount") h.unmount();
    else { h.state = { ...state, [change]: 1 }; render(); }
    h.alerts[0][2].find(button => button.style !== "cancel").onPress();
    await request;
    assert.deepEqual(shared, []);
    assert.equal(fs.disk.size, 0);
  }
});

test("private replaced cards and legacy anonymous numbers do not block a usable copy", async () => {
  const { h, state, shared, render } = shareFixture();
  state.replacedWork = { formations: [formation("broken", -1)], autoAnalysis: null };
  Object.assign(state.choreography.formations[0].dancers[1], { id: 1, unidentified: true });
  await render().exportProject();
  assert.deepEqual(h.alerts, []);
  assert.equal(shared.length, 1);
  const result = h.storage.importProjectJSON(shared[0], "external");
  assert.equal(result?.formations.length, 2);
  assert.equal(result.replacedWork, undefined);
});

test("a delayed menu action cannot mix an old project's formations with a newly opened project's playback", async () => {
  const { h, fs, state, shared, render } = shareFixture();
  const pressed = render().exportProject;
  h.state = { ...state, sourceRevision: 1 };
  render();
  await pressed();
  assert.deepEqual(shared, []);
  assert.equal(fs.disk.size, 0);
  assert.deepEqual(h.alerts, []);
});

test("leaving during a file write or a sharing availability check discards only that pending copy", async () => {
  for (const cause of ["unmount", "changed", "error", "background", "inactive", "unavailable"]) {
    const { h, fs, state, shared, render } = shareFixture();
    const native = h.stubs["react-native"];
    native.AppState = { currentState: "active" };
    const outside = "file:///caches/other.dance";
    fs.disk.set(outside, "keep");
    let available = 0;
    h.stubs["expo-sharing"].isAvailableAsync = async () => {
      available++;
      if (cause === "unavailable") { h.unmount(); return false; }
      if (cause === "background" || cause === "inactive") native.AppState.currentState = cause;
      return true;
    };
    const request = render().exportProject();
    if (cause === "unmount") h.unmount();
    if (cause === "changed" || cause === "error") {
      h.state = { ...state, projectId: "other" };
      render();
      if (cause === "error") h.stubs["expo-sharing"].isAvailableAsync = async () => { throw new Error("obsolete"); };
    }
    await request;
    assert.equal(available, ["unavailable", "background", "inactive"].includes(cause) ? 1 : 0, cause);
    assert.deepEqual(shared, [], cause);
    assert.deepEqual(h.alerts, [], cause);
    assert.deepEqual([...fs.disk], [[outside, "keep"]], cause);
  }
});

test("an editor that lost focus while writing a copy cannot open the system sheet on top of its successor", async () => {
  const { fs, shared, render } = shareFixture();
  let current = true;
  const request = render().exportProject(() => current);
  current = false;
  await request;
  assert.deepEqual(shared, []);
  assert.equal(fs.disk.size, 0);
  await render().exportProject();
  assert.equal(shared.length, 1);
});

test("a shared .dance copy holds the whole project when the share sheet opens", async () => {
  const h = harness();
  const fs = sdk58FileSystem();
  const shared = [];
  // 这个宿主默认是网页；写文件、开分享面板是手机上的事。
  h.stubs["react-native"].Platform.OS = "ios";
  Object.assign(h.stubs["expo-file-system"], fs.module);
  Object.assign(h.stubs["expo-sharing"], {
    isAvailableAsync: async () => true,
    shareAsync: async (uri) => { shared.push(fs.disk.get(uri)); },
  });
  h.state = projectState();
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  await h.render(hook).exportProject();
  assert.equal(shared.length, 1);
  const withoutClock = (json) => ({ ...JSON.parse(json), modifiedAt: null });
  assert.deepEqual(withoutClock(shared[0]), withoutClock(h.storage.exportProjectJSON(projectState(), editorState())));
  assert.deepEqual(h.alerts, []);
});

test("two shares whose names clean to the same filename cannot change an already opened attachment", async () => {
  const h = harness();
  const fs = sdk58FileSystem();
  h.stubs["react-native"].Platform.OS = "ios";
  Object.assign(h.stubs["expo-file-system"], fs.module);
  let release, opened;
  const gate = new Promise(resolve => { release = resolve; });
  const first = new Promise(resolve => { opened = resolve; });
  const results = [];
  Object.assign(h.stubs["expo-sharing"], {
    isAvailableAsync: async () => true,
    shareAsync: async uri => {
      opened();
      await gate;
      results.push([uri, JSON.parse(fs.disk.get(uri)).project.title]);
    },
  });
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  h.state = projectState("one", "演出/上午");
  const a = h.render(hook).exportProject();
  await first;
  h.state = projectState("two", "演出:上午");
  const b = h.render(hook).exportProject();
  await tick();
  release();
  await Promise.all([a, b]);
  assert.deepEqual(h.alerts, []);
  assert.deepEqual(results.map(r => r[1]), ["演出/上午", "演出:上午"]);
  assert.notEqual(results[0][0], results[1][0]);
  assert.ok(results.every(([uri]) => decodeURIComponent(uri).endsWith("/演出 上午.dance")));
  for (const [uri, title] of results) assert.equal(JSON.parse(fs.disk.get(uri)).project.title, title);
  const extra = "file:///caches/演出 上午.dance";
  fs.disk.set(extra, "previous unrelated file");
  await h.render(hook).exportProject();
  assert.equal(fs.disk.get(extra), "previous unrelated file");
  assert.deepEqual([...fs.disk.keys()].sort(), [extra, results[2][0]].sort());
});

test("failed exports clean up only their own temporary data and a manual export URL stays readable", async () => {
  const h = harness();
  const fs = sdk58FileSystem();
  h.stubs["react-native"].Platform.OS = "ios";
  Object.assign(h.stubs["expo-file-system"], fs.module);
  const sharing = h.stubs["expo-sharing"];
  sharing.isAvailableAsync = async () => false;
  h.state = projectState("manual", "Manual");
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  await h.render(hook).exportProject();
  const [manual] = fs.disk.keys();
  assert.ok(h.alerts[0][1].includes(manual));
  const original = fs.disk.get(manual);
  sharing.isAvailableAsync = async () => true;
  sharing.shareAsync = async () => { throw new Error("interrupted"); };
  await h.render(hook).exportProject();
  assert.deepEqual([...fs.disk.entries()], [[manual, original]]);
  fs.module.File.prototype.write = async () => { throw new Error("ENOSPC"); };
  await h.render(hook).exportProject();
  assert.deepEqual([...fs.disk.entries()], [[manual, original]]);
});

test("a long file name never ends in half of a Unicode character", () => {
  const h = harness();
  const { shareFileName } = h.load("src/hooks/useProjectFileActions.ts");
  const title = "甲".repeat(59) + "🎉";
  assert.equal(shareFileName(title), title);
  assert.ok(Buffer.byteLength(shareFileName("🎉".repeat(80)) + ".dance") <= 255);
});

// 作品名自动带号以后：分享出去的文件叫界面上看到的那个名字，文件里存的仍是中文默认名（对方的界面照自己的语言显示）。
test("the shared file is named as the piece reads on screen, and the default name inside stays the stored one", async () => {
  for (const [locale, fileName] of [["zh", "未命名编舞 2.dance"], ["en", "Untitled piece 2.dance"]]) {
    const h = harness();
    const fs = sdk58FileSystem();
    const shared = [];
    h.stubs["react-native"].Platform.OS = "ios";
    Object.assign(h.stubs["expo-file-system"], fs.module);
    Object.assign(h.stubs["expo-sharing"], { isAvailableAsync: async () => true, shareAsync: async (uri) => { shared.push([uri, JSON.parse(fs.disk.get(uri)).project.title]); } });
    h.state = projectState("a", "未命名编舞 2");
    const { setTxLocale } = h.load("src/i18n/tx.ts");
    setTxLocale(locale);
    try { await h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions).exportProject(); } finally { setTxLocale("zh"); }
    assert.equal(shared.length, 1);
    assert.ok(decodeURIComponent(shared[0][0]).endsWith(`/${fileName}`), shared[0][0]);
    assert.equal(shared[0][1], "未命名编舞 2");
  }
});

// 盲测第 2 轮 3.28：分享失败只弹「错误 / 导出失败」。现在说清项目没事、为什么失败、接下来怎么办。
test("a failed share says the project is untouched, why it failed when that is known, and what to do next", async () => {
  const run = async ({ os = "ios", shareAsync = async () => {}, write } = {}) => {
    const h = harness();
    const fs = sdk58FileSystem();
    h.stubs["react-native"].Platform.OS = os;
    if (os !== "web") Object.assign(h.stubs["expo-file-system"], fs.module);
    if (write) fs.module.File.prototype.write = write;
    Object.assign(h.stubs["expo-sharing"], { isAvailableAsync: async () => true, shareAsync });
    h.state = projectState();
    const before = h.disk;
    await h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions).exportProject();
    assert.equal(h.alerts.length, 1, "one message");
    assert.equal(h.disk, before, "sharing never touches the stored project");
    assert.deepEqual(h.actions, [], "nor the open project");
    return h.alerts[0];
  };

  const unknown = await run({ shareAsync: async () => { throw new Error("Cannot determine currently presented view controller"); } });
  assert.equal(unknown[0], "项目副本没有分享出去");
  assert.match(unknown[1], /这次没有分享出去。项目本身没有受影响/);
  assert.match(unknown[1], /请再试一次/);
  assert.match(unknown[1], /技术信息：Cannot determine currently presented view controller/);

  const full = await run({ write: async () => { throw new Error("ENOSPC: no space left on device"); } });
  assert.match(full[1], /存储空间不够，要分享的那份文件写不出来。项目本身没有受影响。清出一些空间后再分享一次。/);

  // 网页（盲测用的那个环境）：expo-file-system 是空壳，分享一定不成；直接说这里用不了，不抛一句技术报错。
  const web = await run({ os: "web" });
  assert.equal(web[0], "项目副本没有分享出去");
  assert.match(web[1], /这台设备或这个浏览器用不了分享，文件没有发出去。项目本身没有受影响。/);
  assert.doesNotMatch(web[1], /技术信息|is not a function/);
});

test("an unverified iOS video backup setting blocks copies but leaves existing project videos readable", async () => {
  for (const bridge of [null, { prepareVideoBackup: () => undefined }, { prepareVideoBackup: () => { throw new Error("blocked"); } }]) {
    const { disk, storage } = videoStorage(bridge);
    const path = "choreostage-media/video-123.mov";
    const uri = "file:///documents/" + path;
    disk.set(uri, "original");
    disk.set("file:///picker/new.mov", "new");
    await assert.rejects(storage.preparePickedVideo({ uri: "file:///picker/new.mov" }, 456));
    assert.equal((await storage.resolveProjectVideo(undefined, "file:///picker/new.mov")).status, "relink");
    assert.deepEqual(await storage.resolveProjectVideo(path), { status: "ready", uri, mediaPath: path });
    assert.equal(disk.size, 2);
    assert.equal(disk.get(uri), "original");
  }
});

test("the Core ML debug log export shares a written file, and a failed export reads like any other failed share", async () => {
  const fs = sdk58FileSystem();
  const shared = [];
  const alerts = [];
  let shareFailure = null;
  const element = (type, props) => (typeof type === "function" ? type(props ?? {}) : { type, props: props ?? {} });
  const react = {
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (value) => ({ current: value }),
    useEffect: () => {},
  };
  const load = loader({
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    "react-native": {
      ...Object.fromEntries(["Pressable", "ScrollView", "Text", "View"].map((name) => [name, name])),
      Alert: { alert: (...args) => alerts.push(args) },
      Platform: { OS: "ios", select: (choices) => choices.ios ?? choices.default },
      StyleSheet: { create: (styles) => styles },
    },
    "expo-file-system": fs.module,
    "expo-sharing": {
      isAvailableAsync: async () => true,
      shareAsync: async (uri) => { if (shareFailure) throw shareFailure; shared.push(fs.disk.get(uri)); },
    },
    ChoreoPose: { isPoseDebugEnabled: () => true, readPoseDebugSnapshot: () => ({ frames: 3 }) },
    poseDebugFormat: { formatPoseDebugLine: () => "line", poseDebugFilePath: () => null },
  });
  const tree = load("src/components/workflow/PoseDebugBar.tsx").default();
  const button = [tree.props.children].flat(Infinity).find((child) => child?.props?.accessibilityLabel === "导出调试日志");
  button.props.onPress();
  for (let i = 0; i < 5 && shared.length === 0 && alerts.length === 0; i += 1) await tick();
  assert.deepEqual(alerts, []);
  assert.deepEqual(shared.map((content) => JSON.parse(content)), [{ frames: 3 }]);
  assert.equal(fs.disk.has("file:///caches/debug-pose.json"), true);
  assert.equal(fs.disk.has("file:///documents/debug-pose.json"), false);

  shareFailure = Object.assign(new Error("Share canceled"), { name: "AbortError" });
  button.props.onPress();
  for (let i = 0; i < 5 && alerts.length === 0; i += 1) await tick();
  assert.deepEqual(alerts, [["导出失败", "这次分享被取消了，文件没有发出去。项目本身没有受影响；需要的话再分享一次。"]]);
});
