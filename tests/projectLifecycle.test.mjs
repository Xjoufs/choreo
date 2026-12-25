import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// 别的测试会把这个文件当文本改写后再加载（data: 地址），相对路径在那里解析不了，所以用绝对地址。
const { animatedStub, uiStubs } = await import(pathToFileURL(path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd(), "tests/support/uiStubs.mjs")).href);

const require = createRequire(import.meta.url);
const ts = require("typescript");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

const LEGACY_KEY = "choreostage.projects.v1";
const PROJECT_KEY_PREFIX = "choreostage.project.";
const PROJECT_KEY_SUFFIX = ".v2";

function storedProjectIds(h) {
  return [...h.store.keys()]
    .filter((key) => key.startsWith(PROJECT_KEY_PREFIX) && key.endsWith(PROJECT_KEY_SUFFIX))
    .map((key) => key.slice(PROJECT_KEY_PREFIX.length, -PROJECT_KEY_SUFFIX.length))
    .sort();
}

function harness(initialDisk = null) {
  const store = new Map();
  const loadDisk = (value) => {
    store.clear();
    if (value == null) return;
    if (value instanceof Map) {
      for (const [k, v] of value.entries()) store.set(k, v);
      return;
    }
    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.__v2Store && typeof parsed.__v2Store === "object") {
          for (const [k, v] of Object.entries(parsed.__v2Store)) store.set(k, v);
          return;
        }
      } catch {
        // Invalid or raw v1 storage payload
      }
      store.set(LEGACY_KEY, value);
    }
  };
  loadDisk(initialDisk);
  let readError = null;
  let writeGate = null;
  let state = projectState();
  let cursor = 0;
  let effects = [];
  let focus;
  let blur;
  const slots = [];
  const actions = [];
  const editorActions = [];
  const alerts = [];
  const routes = [];
  const element = (type, props) => typeof type === "function"
    ? type(props ?? {}) : { type, props: props ?? {} };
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
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "@react-native-async-storage/async-storage": {
      async getItem(key) {
        if (readError) {
          const error = readError;
          readError = null;
          throw error;
        }
        return store.has(key) ? store.get(key) : null;
      },
      async setItem(key, value) {
        const gate = writeGate;
        writeGate = null;
        if (gate) await gate.promise;
        store.set(key, value);
      },
      async removeItem(key) {
        store.delete(key);
      },
    },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    "react-native": {
      ...Object.fromEntries(["ActivityIndicator", "Pressable", "SafeAreaView", "ScrollView", "Text", "View"].map((name) => [name, name])),
      Alert: { alert: (...args) => alerts.push(args) },
      StyleSheet: { create: (styles) => styles }, Platform: { OS: "web" }, ...animatedStub(),
    },
    "@expo/vector-icons": { Feather: "Feather" },
    "expo-linear-gradient": { LinearGradient: "LinearGradient" },
    "expo-router": { router: { push: (route) => routes.push(route) }, useFocusEffect: (callback) => { focus = callback; } },
    StageArtwork: { __esModule: true, default: "StageArtwork" },
    // 公共组件的动效是呈现，替身见 support/uiStubs.mjs。
    ...uiStubs(element),
    FormationViewerStage: { __esModule: true, default: "FormationViewerStage" },
    "expo-document-picker": { getDocumentAsync: async () => ({ canceled: false, assets: [{ uri: "import.dance" }] }) },
    "expo-file-system": { File: class { async text() { return h.importJSON; } }, Paths: {} },
    "expo-sharing": {},
    LanguageContext: { },
    useChoreography: { useChoreography: () => ({ state, dispatch: (action) => actions.push(action) }) },
    useEditor: {
      useEditor: () => ({ state: editorState(), dispatch: (action) => editorActions.push(action) }),
      useEditorDispatch: () => (action) => editorActions.push(action),
      useEditorStateRef: () => ({ get current() { return editorState(); } }),
    },
    useVideoPicker: { useVideoPicker: () => ({ isRealPickerAvailable: false, isLoading: false }) },
  };
  const cache = new Map();
  function load(file) {
    const filename = path.resolve(file);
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
  const h = {
    load, stubs, actions, editorActions, alerts, routes, importJSON: "",
    store,
    get disk() {
      if (store.size === 0) return null;
      if (store.size === 1 && store.has(LEGACY_KEY)) return store.get(LEGACY_KEY);
      return JSON.stringify({ __v2Store: Object.fromEntries(store) });
    },
    set disk(value) { loadDisk(value); },
    set state(value) { state = value; },
    failNextRead(error) { readError = error; },
    gateNextWrite() { writeGate = deferred(); return writeGate; },
    focus() { blur?.(); blur = focus(); },
    blur() { blur?.(); blur = null; },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
    render(hook) {
      cursor = 0;
      effects = [];
      const result = hook();
      effects.forEach((effect) => effect());
      return result;
    },
  };
  h.storage = load("src/services/projectStorage.ts");
  return h;
}

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}

function visibleText(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  return [node.props?.children].flat(Infinity).map(visibleText).join(" ");
}

function formation(id, time, count = 2) {
  return { formationId: id, name: id, videoTime: time, isAIGenerated: false, isManuallyEdited: true,
    dancers: Array.from({ length: count }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 20 + i * 20, y: 40 })) };
}

test("list summaries use actual earliest current formations and preserve old records without writing", async () => {
  const h = harness();
  const state = projectState();
  state.choreography.formations = [formation("late", 9), formation("first", 1)];
  state.analysisPreview = { ...analysis("preview"), formations: [formation("preview", 0, 6)] };
  state.reviewSource = "preview";
  await h.storage.saveProject(state, editorState());
  const savedRecord = h.store.get(`${PROJECT_KEY_PREFIX}project-a${PROJECT_KEY_SUFFIX}`);
  assert.equal(JSON.parse(savedRecord).summary, undefined);

  const reopened = harness(h.disk);
  const before = reopened.disk;
  const [entry] = await reopened.storage.getProjectList();
  assert.equal(entry.summary?.formation?.formationId, "first");
  assert.equal(entry.summary.hasFormations, true);
  assert.equal(entry.summary.hasPreview, true);
  assert.equal(entry.dancerCount, 2);
  assert.equal(reopened.disk, before);

  // Stale v1 metadata (dancerCount = 99) is recomputed from actual formations on migration
  const staleV1 = JSON.stringify({
    entries: [{ id: "project-a", title: "First project", savedAt: "2026-01-02T03:04:05.000Z", dancerCount: 99, hasVideo: false, hasCalibration: false }],
    records: { "project-a": savedRecord },
  });
  const migrated = harness(staleV1);
  const [migratedEntry] = await migrated.storage.getProjectList();
  assert.equal(migratedEntry.summary?.formation?.formationId, "first");
  assert.equal(migratedEntry.dancerCount, 2);
  assert.equal(migrated.store.get(`${PROJECT_KEY_PREFIX}project-a${PROJECT_KEY_SUFFIX}`), savedRecord);
});

// 盲审第七轮 3.4：选了「保留现在的」退出，再打开落在「新识别的」上，像是自己改的都没了；首页还一直写着「有新识别结果」。
test("keeping the current formations is saved: the project reopens on them and the library stops saying a new result is waiting", async () => {
  const h = harness();
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  const { hasUnsavedProjectChanges } = h.load("src/state/projectDraft.ts");
  const waiting = { ...projectState(), choreography: { title: "First project", formations: [formation("mine", 1)] },
    analysisPreview: { ...analysis("preview"), formations: [formation("fresh", 0, 6)] }, reviewSource: "preview" };
  await h.storage.saveProject(waiting, editorState());
  assert.equal((await h.storage.getProjectList())[0].summary.hasPreview, true, "a new result nobody has decided on is still announced");

  const kept = choreographyReducer(waiting, { type: "SET_REVIEW_SOURCE", payload: "current" });
  assert.equal(hasUnsavedProjectChanges(kept), true, "the choice itself is something to save");
  assert.equal(choreographyReducer(kept, { type: "SET_REVIEW_SOURCE", payload: "current" }), kept, "choosing it again changes nothing");
  await h.storage.saveProject(kept, editorState());
  const file = await h.storage.loadProject("project-a");
  assert.equal(file.reviewSource, "current");
  assert.equal(file.analysisPreview.formations[0].formationId, "fresh", "the new result is still there to look at");
  assert.equal((await h.storage.getProjectList())[0].summary.hasPreview, false);
});

// 盲审第七轮 3.3 / 4.8：换下来的那一份要一直找得回来，退出重开也一样。
test("the replaced formations survive saving and reopening, and are left out of a shared copy", async () => {
  const h = harness();
  const replacedWork = { formations: [formation("mine", 1), formation("mine-2", 5)],
    autoAnalysis: { ...analysis("applied"), frames: [{ timestamp: 0, frameIndex: 0, imageSize: { width: 1, height: 1 }, persons: [] }] },
    formationTransitions: [{ transitionId: "t", fromFormationId: "mine", toFormationId: "mine-2", startTime: 1, endTime: 5, duration: 4 }] };
  const state = { ...projectState(), choreography: { title: "First project", formations: [formation("fresh", 0, 6)] }, replacedWork };
  await h.storage.saveProject(state, editorState());
  const { replacedWork: back } = await h.storage.loadProject("project-a");
  assert.deepEqual(back.formations.map((item) => [item.formationId, item.videoTime, item.dancers.length]), [["mine", 1, 2], ["mine-2", 5, 2]]);
  assert.equal(back.autoAnalysis.frames.length, 1);
  assert.deepEqual(back.formationTransitions.map((item) => item.transitionId), ["t"]);
  const { projectFileToRestoreData } = h.load("src/services/projectRestore.ts");
  assert.equal(projectFileToRestoreData(await h.storage.loadProject("project-a"), { projectId: "project-a", videoInfo: null, videoStatus: "idle" })
    .choreography.replacedWork.formations.length, 2);

  const shared = h.storage.stateToProjectFile(state, editorState(), { portable: true });
  assert.equal("replacedWork" in shared, false, "a shared .dance holds the current work only");
  // 坏的、空的记录当作没有；没有这一项的旧文件照常打开。
  const read = (value) => h.storage.importProjectJSON(JSON.stringify({ ...shared, replacedWork: value }));
  for (const broken of [undefined, null, 3, {}, { formations: "x" }, { formations: [] }]) assert.equal("replacedWork" in read(broken), false);
});

test("preview-only, empty and corrupt projects retain honest list summaries", async () => {
  const h = harness();
  const state = projectState();
  state.analysisPreview = { ...analysis("preview"), formations: [formation("preview", 2, 3)] };
  await h.storage.saveProject(state, editorState());
  await h.storage.saveProject(projectState("empty"), editorState());
  const previewRecord = h.store.get(`${PROJECT_KEY_PREFIX}project-a${PROJECT_KEY_SUFFIX}`);
  const emptyRecord = h.store.get(`${PROJECT_KEY_PREFIX}empty${PROJECT_KEY_SUFFIX}`);
  const v1WithCorrupt = JSON.stringify({
    entries: [
      { id: "empty", title: "First project", savedAt: "2026-01-02T03:04:05.000Z", dancerCount: 0, hasVideo: false, hasCalibration: false },
      { id: "project-a", title: "First project", savedAt: "2026-01-02T03:04:05.000Z", dancerCount: 3, hasVideo: false, hasCalibration: false },
      { id: "bad", title: "Broken", savedAt: "2026-01-01", dancerCount: 6, hasVideo: false, hasCalibration: false },
    ],
    records: { empty: emptyRecord, "project-a": previewRecord, bad: "not JSON" },
  });
  const reopened = harness(v1WithCorrupt);
  const entries = await reopened.storage.getProjectList();
  assert.equal(entries.length, 3);
  assert.equal(entries[0].summary?.formation, null);
  assert.equal(entries[0].summary.hasFormations, false);
  assert.equal(entries[1].summary.hasFormations, false);
  assert.equal(entries[1].summary.hasPreview, true);
  assert.equal(entries[1].summary.formation.formationId, "preview");
  assert.equal(entries[1].dancerCount, 3);
  assert.equal(entries[2].summary.unreadable, true);
  assert.equal(entries[2].summary.formation, null);
});

test("home renders actual dancers and editable state without calibration", async () => {
  const h = harness();
  const state = projectState();
  state.choreography.formations = [formation("manual", 0)];
  await h.storage.saveProject(state, editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const card = find(h.render(screen), (node) => node.props?.accessibilityLabel === "打开项目 First project");
  assert.match(visibleText(card), /可继续编辑/);
  assert.doesNotMatch(visibleText(card), /等待校正/);
  assert.deepEqual(find(card, (node) => node.type === "FormationViewerStage")?.props.dancers, state.choreography.formations[0].dancers);
});

// 主人 2026-12-25：识别一做完就存项目。没填人数、没点名就离开的作品会出现在首页，以前这张卡写「暂无队形」「0 人」，像空的。
test("home: a work left after its video was scanned says it is not finished, not that it is empty", async () => {
  const h = harness();
  const state = projectState();
  state.choreography.formations = [];
  state.autoAnalysis = null; state.analysisPreview = null; state.formationTransitions = [];
  state.videoInfo = { uri: "file:///dance.mov", duration: 45, format: "mov", width: 1920, height: 1080, scanned: true };
  state.videoStatus = "loaded";
  await h.storage.saveProject(state, editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const card = find(h.render(screen), (node) => node.props?.accessibilityLabel === "打开项目 First project");
  assert.match(visibleText(card), /识别没做完，点开接着做/);
  assert.doesNotMatch(visibleText(card), /0 人|0\s+人|暂无队形|尚未创建队形/);
  assert.ok(find(card, (node) => node.props?.testID === "unfinished-thumbnail"));
});

// 主人 2026-12-25（盲审第七轮 1.4）：点名每点完一次就存，首页看得出点到哪了、点开能接着点。
test("home: a work left in the middle of numbering says how many rounds are done", async () => {
  const h = harness();
  const naming = { expectedPeople: 4, clicks: [1, 5].map((pts) => ({ pts, points: [{ dancer: 1, x: .2, y: .5 }] })), skipped: [], mirrorExclusion: null, finished: false };
  const video = { uri: "file:///dance.mov", duration: 45, format: "mov", width: 1920, height: 1080, scanned: true };
  const bare = { ...projectState("bare", "Half numbered"), videoInfo: video, videoStatus: "loaded", unfinishedNaming: naming };
  const dancers = [{ id: 1, name: "1", x: 50, y: 50 }];
  const redo = { ...projectState("redo", "Numbered again"), videoInfo: video, videoStatus: "loaded", unfinishedNaming: naming };
  redo.choreography = { ...redo.choreography, formations: [{ formationId: "a", name: "队形 1", videoTime: 1, dancers, isAIGenerated: true, isManuallyEdited: false }] };
  await h.storage.saveProject(bare, editorState());
  await h.storage.saveProject(redo, editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const card = (title) => visibleText(find(h.render(screen), (node) => node.props?.accessibilityLabel === `打开项目 ${title}`));
  assert.match(card("Half numbered"), /点名点完了 2 次，点开接着点/);
  assert.match(card("Half numbered"), /4 人/, "the count he already entered");
  assert.match(card("Numbered again"), /可继续编辑 · 重新识别没做完/);
  assert.match(card("Numbered again"), /1 人/, "the formations it has now, not the count of the unfinished recognition");
});

test("home in English: what is read out for a card uses the same name the card shows, also when deleting", async () => {
  const h = harness();
  await h.storage.saveProject(projectState("one", "未命名编舞"), editorState());
  const { setTxLocale } = h.load("src/i18n/tx.ts");
  setTxLocale("en");
  try {
    const screen = h.load("app/index.tsx").default;
    h.render(screen); h.focus(); await tick();
    const tree = h.render(screen);
    const labels = []; find(tree, (node) => { if (node.props?.accessibilityLabel) labels.push(node.props.accessibilityLabel); return false; });
    assert.ok(labels.includes("Open project Untitled piece"), labels.join(" | "));
    assert.ok(labels.includes("Delete project Untitled piece"));
    assert.deepEqual(labels.filter((label) => /[\u4e00-\u9fff]/.test(label)), []);
  } finally { setTxLocale("zh"); }
});

// 2026-11-24 盲审：别人发来的 .dance 只能先建一个项目、再从它的菜单里打开，原来那个项目成了空壳留在列表里。
test("home opens a .dance copy directly and goes to the project; cancelling the picker stays on home", async () => {
  const h = harness();
  h.importJSON = h.storage.exportProjectJSON(projectState(), editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const open = find(h.render(screen), (node) => node.props?.accessibilityLabel === "打开 .dance 项目文件");
  assert.ok(open, "home offers it");
  await open.props.onPress(); await tick();
  assert.ok(h.actions.some((action) => action.type === "RESTORE_PROJECT_DATA"));
  assert.deepEqual(h.routes.at(-1), "/editor");
  const bad = harness();
  bad.importJSON = "not a project";
  const badScreen = bad.load("app/index.tsx").default;
  bad.render(badScreen); bad.focus(); await tick();
  await find(bad.render(badScreen), (node) => node.props?.accessibilityLabel === "打开 .dance 项目文件").props.onPress(); await tick();
  assert.equal(bad.routes.length, 0, "a file that is not a project does not navigate anywhere");
});

// 2026-11-23 盲审：项目删不掉，试手的空项目和同名项目只增不减。
test("home can delete a saved project after a confirmation, and cancelling keeps it", async () => {
  const h = harness();
  const first = projectState();
  first.choreography.formations = [formation("manual", 0)];
  await h.storage.saveProject(first, editorState());
  const second = { ...projectState(), projectId: "project-second", choreography: { ...projectState().choreography, title: "Second project", formations: [formation("other", 0)] } };
  await h.storage.saveProject(second, editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const remove = () => find(h.render(screen), (node) => node.props?.accessibilityLabel === "删除项目 First project");
  assert.ok(remove(), "every saved project offers delete");
  const asked = [];
  const priorConfirm = globalThis.confirm;
  try {
    globalThis.confirm = (message) => { asked.push(message); return false; };
    await remove().props.onPress(); await tick();
    assert.match(asked[0], /First project/);
    assert.equal((await h.storage.getProjectList()).length, 2, "cancel keeps the project");
    globalThis.confirm = () => true;
    await remove().props.onPress(); await tick();
  } finally { globalThis.confirm = priorConfirm; }
  assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.title), ["Second project"]);
  const after = h.render(screen);
  assert.equal(find(after, (node) => node.props?.accessibilityLabel === "打开项目 First project"), null, "the card is gone without leaving the page");
  assert.ok(find(after, (node) => node.props?.accessibilityLabel === "打开项目 Second project"));
});

test("home distinguishes read failure from empty and retry restores saved cards", async () => {
  const source = harness();
  await source.storage.saveProject(projectState(), editorState());
  const h = harness(source.disk);
  h.failNextRead(new Error("read failed"));
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const failed = h.render(screen);
  assert.match(visibleText(failed), /项目列表读取失败/);
  assert.doesNotMatch(visibleText(failed), /还没有保存的项目/);
  const retry = find(failed, (node) => node.props?.accessibilityLabel === "重试加载项目");
  assert.ok(retry);
  await retry.props.onPress(); await tick();
  assert.ok(find(h.render(screen), (node) => node.props?.accessibilityLabel === "打开项目 First project"));
});

test("demo and manual entries restore independent editable projects without mock video or autosave", async () => {
  const h = harness();
  const screen = h.load("app/index.tsx").default;
  const tree = h.render(screen);
  const demo = find(tree, (node) => node.props?.accessibilityLabel === "打开群舞队形示例项目");
  demo.props.onPress();
  const first = h.actions.find((action) => action.type === "RESTORE_PROJECT_DATA").payload;
  assert.equal(first.formations[0]?.dancers.length, 6);
  assert.equal(first.videoInfo, null);
  assert.equal(first.autoAnalysis, null);
  assert.equal(first.analysisPreview, null);
  assert.equal(first.formations[0].isAIGenerated, false);
  assert.equal(first.project.title, "群舞队形练习");
  // 审查 D-01：首页只推一次 /editor，要打开的队形交给向导页挂载后再进。
  assert.deepEqual(h.routes.slice(-1), ["/editor"]);
  assert.equal(h.load("src/state/pendingFormationOpen.ts").takePendingFormationOpen(), first.formations[0].formationId);
  const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const restored = choreographyReducer(initialChoreographyState, { type: "RESTORE_PROJECT_DATA", payload: first });
  assert.equal(restored.choreography.formations[0].dancers.length, 6);
  assert.equal(restored.selectedFormationId, first.formations[0].formationId);
  first.formations[0].dancers[0].x = 99;
  demo.props.onPress();
  const second = h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA").at(-1).payload;
  assert.notEqual(second.projectId, first.projectId);
  assert.notEqual(second.formations[0].dancers[0].x, 99);
  const manual = find(tree, (node) => node.props?.accessibilityLabel === "手工创建项目");
  assert.ok(manual);
  manual.props.onPress();
  const third = h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA").at(-1).payload;
  assert.equal(third.formations.length, 1);
  assert.deepEqual(third.formations[0].dancers, []);
  assert.equal(third.videoInfo, null);
  assert.equal(h.editorActions.at(-1).payload.isPlaying, false);
  assert.equal(h.disk, null);
});

function projectState(id = "project-a", title = "First project") {
  return {
    projectId: id,
    projectCreatedAt: "2026-01-02T03:04:05.000Z",
    revision: 0,
    savedRevision: 0,
    sourceRevision: 0,
    choreography: { title, bpm: 98, timeSignature: "3/4", dancers: [], formations: [], beatMarkers: [1, 2.5], waveform: [] },
    confirmedIds: [2], correctionPointsMap: {}, correctedPathsMap: {},
    videoInfo: null, calibration: null, autoAnalysis: null, analysisPreview: null,
    reviewSource: "current", formationTransitions: [],
    formationEditHistoryPast: [], formationEditHistoryFuture: [],
  };
}

function editorState() {
  return { beat: 6, segment: "Video", selectedId: 2, editMode: "Move", pathStrength: 60, visible: false, solo: true, currentTime: 3, playbackSpeed: 0.5, isPlaying: true, selectedPointIndex: 3 };
}

function analysis(applicationStatus) {
  return {
    engine: "coreml", platform: "ios", model: "pose-960-coreml", sampleFps: 1, expectedPeople: 1,
    processedAt: "2026-01-03T00:00:00.000Z", applicationStatus,
    frames: [], segments: [], formations: [], formationTransitions: [],
    nativeDiagnostics: { source: "native", inputUri: "file:///private/container/video.mov" },
  };
}

test("repeated and reopened saves update the same local record and retain its creation date", async () => {
  const h = harness();
  const state = projectState();
  assert.equal(await h.storage.saveProject(state, editorState()), "project-a");
  await h.storage.saveProject(projectState("project-b", "Other"), editorState());
  state.choreography.title = "Edited";
  state.projectCreatedAt = "2026-09-08T00:00:00.000Z";
  await h.storage.saveProject(state, editorState());
  assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.id), ["project-a", "project-b"]);
  const reopened = harness(h.disk);
  const file = await reopened.storage.loadProject("project-a");
  assert.equal(file.createdAt, "2026-01-02T03:04:05.000Z");
  assert.equal(file.project.title, "Edited");
  await reopened.storage.saveProject(state, editorState());
  assert.equal((await reopened.storage.getProjectList()).length, 2);
});

test("overlapping saves serialize immutable call-time snapshots and newest save wins", async () => {
  const h = harness();
  const firstState = projectState();
  const gate = h.gateNextWrite();
  const first = h.storage.saveProject(firstState, editorState());
  await tick();
  const secondState = projectState("project-a", "Newest requested");
  const second = h.storage.saveProject(secondState, editorState());
  secondState.choreography.title = "Mutation after save call";
  await tick();
  gate.resolve();
  await Promise.all([first, second]);
  const reopened = harness(h.disk);
  const file = await reopened.storage.loadProject("project-a");
  assert.ok(file, "The stable local ID must address the saved project");
  assert.equal(file.project.title, "Newest requested");
  assert.deepEqual(file.editor.beatMarkers, []);
  assert.equal((await reopened.storage.getProjectList()).length, 1);
});

// KW-3 / smooth-1：一次保存只把项目序列化一遍，旧存档只当回滚用的原文；没变的逐帧数据连这一遍都不重做。
test("an ordinary edit saves without parsing any record or serialising the unchanged frames again", async (t) => {
  const h = harness();
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  const recordKey = `${PROJECT_KEY_PREFIX}project-a${PROJECT_KEY_SUFFIX}`;
  let frameSerialisations = 0;
  const frame = (timestamp) => ({ timestamp, imageSize: { width: 1920, height: 1080 }, persons: [], needsReview: false,
    toJSON() { frameSerialisations += 1; const { toJSON: _own, ...plain } = this; return plain; } });
  const first = { ...projectState(), autoAnalysis: { ...analysis("applied"), sampleFps: 10, frames: [frame(0), frame(0.1), frame(0.2)] } };
  first.choreography.formations = [formation("f1", 0)];
  await h.storage.saveProject(first, editorState());
  assert.equal(frameSerialisations, 3, "the first save serialises every frame exactly once");
  const firstRecord = h.store.get(recordKey);

  const edited = choreographyReducer(first, { type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1",
    dancers: first.choreography.formations[0].dancers.map((dancer, index) => (index === 0 ? { ...dancer, x: 77 } : dancer)) } });
  assert.equal(edited.autoAnalysis.frames, first.autoAnalysis.frames, "a formation edit keeps the frames array");
  edited.projectCreatedAt = "2031-05-06T00:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-03-04T05:06:07.000Z") });
  const parsedTexts = [];
  const realParse = JSON.parse;
  JSON.parse = (text, ...rest) => { parsedTexts.push(text); return realParse(text, ...rest); };
  try {
    await h.storage.saveProject(edited, editorState());
  } finally { JSON.parse = realParse; }
  const record = h.store.get(recordKey);
  assert.equal(frameSerialisations, 3, "unchanged frames are not serialised again");
  assert.ok(!parsedTexts.includes(firstRecord) && !parsedTexts.includes(record), "no stored record is parsed during a save");
  // 写下去的字节和「整份直接 JSON.stringify」一模一样；创建时间仍以存档里的为准。
  const plain = JSON.stringify({ ...h.storage.stateToProjectFile(edited, editorState()), createdAt: "2026-01-02T03:04:05.000Z" });
  assert.equal(record, plain);
  assert.equal(JSON.parse(record).formations[0].dancers[0].x, 77);
  assert.deepEqual(await h.storage.loadProject("project-a"), h.storage.importProjectJSON(plain));

  // 重开 App 后第一次保存：创建时间从旧存档开头读，仍然不解析整份存档。
  const reopened = harness(h.disk);
  const again = choreographyReducer(edited, { type: "RENAME_PROJECT", payload: "Renamed" });
  const reopenedTexts = [];
  JSON.parse = (text, ...rest) => { reopenedTexts.push(text); return realParse(text, ...rest); };
  try {
    await reopened.storage.saveProject(again, editorState());
  } finally { JSON.parse = realParse; }
  assert.ok(!reopenedTexts.includes(record), "the previous record is kept as raw text only");
  const rewritten = reopened.store.get(recordKey);
  assert.equal(rewritten, JSON.stringify({ ...reopened.storage.stateToProjectFile(again, editorState()), createdAt: "2026-01-02T03:04:05.000Z" }));
});

// 索引写失败时，原来那份存档按原文放回去（不经过解析再生成）。
test("a failed index write restores the previous record text byte for byte", async () => {
  const h = harness();
  const recordKey = `${PROJECT_KEY_PREFIX}project-a${PROJECT_KEY_SUFFIX}`;
  await h.storage.saveProject(projectState(), editorState());
  const before = h.store.get(recordKey);
  const setItem = h.stubs["@react-native-async-storage/async-storage"].setItem;
  h.stubs["@react-native-async-storage/async-storage"].setItem = async (key, value) => {
    if (key.includes("index")) throw new Error("index write failed");
    return setItem(key, value);
  };
  await assert.rejects(h.storage.saveProject(projectState("project-a", "Lost edit"), editorState()), /index write failed/);
  h.stubs["@react-native-async-storage/async-storage"].setItem = setItem;
  assert.equal(h.store.get(recordKey), before);
});

test("failed save rolls back cached data and the queue accepts a later successful save", async () => {
  const h = harness();
  await h.storage.saveProject(projectState(), editorState());
  const originalDisk = h.disk;
  const gate = h.gateNextWrite();
  const failed = h.storage.saveProject(projectState("project-a", "Failed edit"), editorState());
  const rejection = assert.rejects(failed, /disk full/);
  await tick();
  gate.reject(new Error("disk full"));
  await rejection;
  assert.equal(h.disk, originalDisk);
  assert.equal((await h.storage.loadProject("project-a")).project.title, "First project");
  assert.equal((await h.storage.getProjectList())[0].title, "First project");
  await h.storage.saveProject(projectState("project-a", "Recovered"), editorState());
  assert.equal((await h.storage.loadProject("project-a")).project.title, "Recovered");
});

test("failed initial read rejects the save and a retry preserves existing projects", async () => {
  const initialDisk = JSON.stringify({
    entries: [{ id: "existing-project", title: "Saved work" }],
    records: { "existing-project": JSON.stringify({ version: "0.1.0", project: { title: "Saved work" } }) },
  });
  const h = harness(initialDisk);
  h.failNextRead(new Error("transient read failed"));
  await assert.rejects(h.storage.saveProject(projectState(), editorState()), /transient read failed/);
  assert.equal(h.disk, initialDisk);

  assert.equal(await h.storage.saveProject(projectState(), editorState()), "project-a");
  assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.id), ["project-a", "existing-project"]);
  assert.equal((await h.storage.loadProject("existing-project")).project.title, "Saved work");
  assert.deepEqual(storedProjectIds(h), ["existing-project", "project-a"]);
});

test("invalid persisted stores reject reads and writes without replacing disk or caching partial data", async () => {
  for (const invalidDisk of [
    "{broken", "", "null", "[]", "{}",
    JSON.stringify({ entries: {}, records: {} }),
    JSON.stringify({ entries: [null], records: {} }),
    JSON.stringify({ entries: [{ id: "partial-project", title: "Partial" }], records: null }),
    JSON.stringify({ entries: [], records: [] }),
    JSON.stringify({ entries: [], records: { "partial-project": 42 } }),
  ]) {
    const h = harness(invalidDisk);
    await assert.rejects(h.storage.getProjectList(), undefined, invalidDisk);
    await assert.rejects(h.storage.saveProject(projectState(), editorState()), undefined, invalidDisk);
    assert.equal(h.disk, invalidDisk);

    h.disk = JSON.stringify({ entries: [], records: {} });
    await h.storage.saveProject(projectState(), editorState());
    assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.id), ["project-a"]);
    assert.deepEqual(storedProjectIds(h), ["project-a"]);
  }
});

test("failed insertion and deletion leave the saved project list unchanged", async () => {
  const h = harness();
  await h.storage.saveProject(projectState(), editorState());
  for (const operation of [
    () => h.storage.saveProject(projectState("project-b"), editorState()),
    () => h.storage.deleteProject("project-a"),
  ]) {
    const gate = h.gateNextWrite();
    const rejection = assert.rejects(operation(), /storage unavailable/);
    await tick();
    gate.reject(new Error("storage unavailable"));
    await rejection;
    assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.id), ["project-a"]);
    assert.deepEqual(storedProjectIds(h), ["project-a"]);
  }
  await h.storage.deleteProject("project-a");
  assert.deepEqual(await h.storage.getProjectList(), []);
});

test("existing saved snapshots survive updates to a different project", async () => {
  const legacyJSON = JSON.stringify({ version: "0.1.0", project: { title: "Old snapshot" } });
  const h = harness(JSON.stringify({ entries: [{ id: "proj_123", title: "Old snapshot" }], records: { proj_123: legacyJSON } }));
  await h.storage.saveProject(projectState(), editorState());
  assert.equal(h.store.get(`${PROJECT_KEY_PREFIX}proj_123${PROJECT_KEY_SUFFIX}`), legacyJSON);
  assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.id), ["project-a", "proj_123"]);
});

test("legacy preview moves to the pending slot and both runs redact portable diagnostics", () => {
  const h = harness();
  const state = { ...projectState(), autoAnalysis: analysis("preview"), reviewSource: undefined };
  const file = h.storage.importProjectJSON(h.storage.exportProjectJSON(state, editorState()));
  assert.equal(file.autoAnalysis, null);
  assert.equal(file.analysisPreview.applicationStatus, "preview");
  assert.equal(file.reviewSource, "preview");
  assert.equal(file.analysisPreview.nativeDiagnostics.inputUri, "file://[device-path-redacted]/video.mov");
  state.autoAnalysis = analysis("applied");
  state.analysisPreview = analysis("preview");
  state.reviewSource = "current";
  const exported = JSON.parse(h.storage.exportProjectJSON(state, editorState()));
  assert.equal(exported.projectId, undefined);
  assert.equal(exported.projectCreatedAt, undefined);
  assert.equal(exported.autoAnalysis.nativeDiagnostics.inputUri, "file://[device-path-redacted]/video.mov");
  assert.equal(exported.analysisPreview.nativeDiagnostics.inputUri, "file://[device-path-redacted]/video.mov");
  assert.equal(exported.reviewSource, "current");
});

test("old-format previews normalize native frames when imported into the pending slot", () => {
  const h = harness();
  const legacy = analysis("preview");
  delete legacy.engine;
  legacy.frames = [{
    timestamp: 0, imageSize: { width: 100, height: 100 },
    persons: [{ id: "legacy-track", confidence: 0.8, bbox: { x: 10, y: 20, width: 30, height: 60 }, footPoint: { x: 25, y: 80 }, keypoints: [] }],
  }];
  const file = h.storage.importProjectJSON(JSON.stringify({
    version: "0.1.0", project: { title: "Legacy" }, formations: [], autoAnalysis: legacy,
  }));
  assert.equal(file.autoAnalysis, null);
  assert.equal(file.reviewSource, "preview");
  assert.equal(file.analysisPreview.engine, "coreml");
  assert.equal(file.analysisPreview.frames[0].persons[0].trackId, "legacy-track");
  assert.equal(file.analysisPreview.frames[0].persons[0].bbox.x2, 40);
  assert.equal(file.analysisPreview.frames[0].needsReview, true);
});

test("import restores project metadata and editor state with a fresh local identity", async () => {
  const h = harness();
  h.importJSON = h.storage.exportProjectJSON(projectState(), editorState());
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  await h.render(hook).importProject();
  const restored = h.actions.find((action) => action.type === "RESTORE_PROJECT_DATA").payload;
  assert.deepEqual(restored.project, { title: "First project" });
  assert.ok(restored.projectId);
  assert.notEqual(restored.projectId, "project-a");
  assert.equal(h.editorActions[0].payload.isPlaying, false);
  assert.equal(h.editorActions[0].payload.currentTime, 3);
  await h.render(hook).importProject();
  assert.notEqual(h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA")[1].payload.projectId, restored.projectId);
});

test("save completion after switching projects does not change status or announce success", async () => {
  const h = harness();
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const gate = h.gateNextWrite();
  const saving = h.render(hook).save();
  await tick();
  h.state = projectState("project-b");
  h.render(hook);
  gate.resolve();
  await saving;
  assert.equal(h.render(hook).saveStatus, "idle");
  assert.deepEqual(h.alerts, []);
  assert.equal((await h.storage.getProjectList())[0].id, "project-a");
});

test("save failure after switching projects does not show an unrelated error", async () => {
  const h = harness();
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const gate = h.gateNextWrite();
  const saving = h.render(hook).save();
  await tick();
  h.state = projectState("project-b");
  h.render(hook);
  gate.reject(new Error("disk full"));
  await saving;
  assert.equal(h.render(hook).saveStatus, "idle");
  assert.deepEqual(h.alerts, []);
});

test("saving shows its status in place without a popup and unmounted saves stay quiet", async () => {
  const h = harness();
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  await h.render(hook).save();
  assert.equal(h.render(hook).saveStatus, "saved");
  assert.equal(h.alerts.length, 0, "saving is automatic: success is shown in place, never as a popup");
  h.unmount();

  const late = harness();
  const gate = late.gateNextWrite();
  const saving = late.render(late.load("src/hooks/useProjectFileActions.ts").useProjectFileActions).save();
  await tick();
  late.unmount();
  gate.resolve();
  await saving;
  assert.deepEqual(late.alerts, []);
  assert.equal((await late.storage.getProjectList())[0].id, "project-a");
});

test("home focus refreshes saved cards and reopening retains identity and metadata", async () => {
  const h = harness();
  const screen = h.load("app/index.tsx").default;
  h.render(screen);
  h.focus();
  await tick();
  assert.equal(find(h.render(screen), (node) => node.props?.accessibilityLabel === "打开项目 First project"), null);
  h.blur();
  await h.storage.saveProject(projectState(), editorState());
  h.focus();
  await tick();
  const card = find(h.render(screen), (node) => node.props?.accessibilityLabel === "打开项目 First project");
  assert.ok(card, "Returning home must show projects saved while the screen was unfocused");
  await card.props.onPress();
  const restored = h.actions.find((action) => action.type === "RESTORE_PROJECT_DATA").payload;
  assert.equal(restored.projectId, "project-a");
  assert.equal(restored.projectCreatedAt, "2026-01-02T03:04:05.000Z");
  assert.deepEqual(restored.project, { title: "First project" });
  assert.equal(restored.videoStatus, "none");
  assert.equal(h.editorActions[0].payload.isPlaying, false);
  assert.deepEqual(h.routes, ["/editor"]);
});

// 2026-12-24 走查 A-2 / A-9：点作品卡，「正在打开」却出现在「打开 .dance 文件」按钮上；
// 正忙的时候别的入口还能点，点了会把正在准备的视频悄悄丢掉。
test("while a work is opening, the tapped card says so and every other entry waits", async () => {
  const h = harness();
  const screen = h.load("app/index.tsx").default;
  h.render(screen);
  await h.storage.saveProject(projectState(), editorState());
  h.focus();
  await tick();
  const byLabel = (label) => find(h.render(screen), (node) => node.props?.accessibilityLabel === label);
  const textOf = (node) => { const out = []; (function walk(n) { if (typeof n === "string") out.push(n); else if (n && typeof n === "object") [n.props?.children].flat(Infinity).forEach(walk); })(node); return out.join(""); };
  assert.equal(byLabel("手工创建项目").props.disabled, false);
  const opening = byLabel("打开项目 First project").props.onPress();
  const card = byLabel("打开项目 First project");
  assert.match(textOf(card), /正在打开…/, "the card that was tapped says it is opening");
  assert.equal(card.props.accessibilityState.busy, true);
  assert.doesNotMatch(textOf(byLabel("打开 .dance 项目文件")), /正在打开/, "not the button for .dance files");
  for (const label of ["手工创建项目", "打开 .dance 项目文件", "打开群舞队形示例项目", "打开设置", "导入舞蹈视频并创建项目"]) {
    assert.equal(byLabel(label).props.disabled, true, `${label} waits`);
  }
  assert.equal(byLabel("删除项目 First project"), null, "the bin of the opening card gives way to the spinner");
  await opening;
  assert.equal(byLabel("手工创建项目").props.disabled, false, "free again afterwards");
  assert.doesNotMatch(textOf(byLabel("打开项目 First project")), /正在打开/);
});

test("legacy imports use fixed project and editor defaults instead of the previous editor", async () => {
  const h = harness();
  h.importJSON = JSON.stringify({ version: "0.1.0", project: {}, formations: [] });
  await h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions).importProject();
  const restored = h.actions.find((action) => action.type === "RESTORE_PROJECT_DATA").payload;
  assert.deepEqual(restored.project, { title: "未命名编舞" });
  assert.deepEqual(h.editorActions[0].payload, { currentTime: 0, playbackSpeed: 1, isPlaying: false });
});
