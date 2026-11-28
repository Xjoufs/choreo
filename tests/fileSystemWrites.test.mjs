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
  class File {
    constructor(...parts) { this.uri = join(...parts); }
    get exists() { return disk.has(this.uri); }
    create() { disk.set(this.uri, ""); }
    write(content) { return later(() => disk.set(this.uri, content)); }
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

function videoStorage() {
  const fs = sdk58FileSystem();
  const load = loader({ "expo-file-system": fs.module, "react-native": { Platform: { OS: "ios" } } });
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
  .replace('const filename = path.resolve(file);', `const filename = path.resolve(${JSON.stringify(sourceRoot)}, file);`)
  .replace('load, actions, editorActions, alerts, routes, importJSON: "",', 'load, stubs, actions, editorActions, alerts, routes, importJSON: "",');
harnessSource += "\nexport { harness, projectState, editorState };\n";
const { harness, projectState, editorState } = await import(`data:text/javascript;base64,${Buffer.from(harnessSource).toString("base64")}`);

test("a shared .dance copy holds the whole project when the share sheet opens", async () => {
  const h = harness();
  const fs = sdk58FileSystem();
  const shared = [];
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

test("the Core ML debug log export shares a written file", async () => {
  const fs = sdk58FileSystem();
  const shared = [];
  const alerts = [];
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
      shareAsync: async (uri) => { shared.push(fs.disk.get(uri)); },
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
});
