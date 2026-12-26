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
  .replace('const filename = path.resolve(file);', `const filename = path.resolve(${JSON.stringify(sourceRoot)}, file);`);
harnessSource += "\nexport { harness, projectState, editorState };\n";
const { harness, projectState, editorState } = await import(`data:text/javascript;base64,${Buffer.from(harnessSource).toString("base64")}`);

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

  shareFailure = Object.assign(new Error("Share canceled"), { name: "AbortError" });
  button.props.onPress();
  for (let i = 0; i < 5 && alerts.length === 0; i += 1) await tick();
  assert.deepEqual(alerts, [["导出失败", "这次分享被取消了，文件没有发出去。项目本身没有受影响；需要的话再分享一次。"]]);
});
