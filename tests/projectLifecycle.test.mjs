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

/** 卡片上的按钮：读屏念的名字是「打开项目 作品名，几人，几个队形，…」（盲审第九轮：同名的几支要听得出是哪一支）。 */
const cardButton = (verb, title) => (node) => node.props?.accessibilityLabel?.startsWith(`${verb} ${title}，`) === true;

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
  const card = find(h.render(screen), cardButton("打开项目", "First project"));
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
  const card = find(h.render(screen), cardButton("打开项目", "First project"));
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
  const card = (title) => visibleText(find(h.render(screen), cardButton("打开项目", title)));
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
    assert.ok(labels.some((label) => label.startsWith("Open project Untitled piece, ")), labels.join(" | "));
    assert.ok(labels.some((label) => label.startsWith("Delete project Untitled piece, ")));
    assert.deepEqual(labels.filter((label) => /[\u4e00-\u9fff]/.test(label)), []);
  } finally { setTxLocale("zh"); }
});

// 盲审第九轮 2.9 / 1.19：同一天做的几版名字都一样，卡片上只有人数和日期，分不出是哪一支。
const HAND_MADE = { videoInfo: null, videoStatus: "none" };
const VIDEO_48 = { uri: "file:///dance.mov", duration: 48, format: "mov", width: 1920, height: 1080 };
const recognizedFormation = (id, time, count) => ({ ...formation(id, time, count), isAIGenerated: true, isManuallyEdited: false });
/** 存进真的存储再从列表里取出来，首页拿到的就是这样一条。savedAt 换成说好的时刻。 */
async function listed(h, state, savedAt) {
  await h.storage.saveProject(state, editorState());
  return { ...(await h.storage.getProjectList()).find((entry) => entry.id === state.projectId), savedAt: savedAt.toISOString() };
}
const handMade = (id, title, formations) => ({ ...projectState(id, title), ...HAND_MADE, choreography: { title, formations } });
const recognized = (id, title, formations, run = analysis("applied")) => ({ ...projectState(id, title), videoInfo: VIDEO_48, videoStatus: "loaded",
  choreography: { title, formations }, autoAnalysis: run });

test("home cards tell same-named works apart: dancers, formations, length, video or by hand, and the time of day", async () => {
  const h = harness();
  const { projectCardLines } = h.load("src/text/projectCardText.ts");
  const now = new Date(2026, 11, 25, 22, 0);
  const lines = async (state, savedAt = new Date(2026, 11, 25, 20, 41)) => Object.values(projectCardLines(await listed(h, state, savedAt), now));
  assert.deepEqual(await lines(recognized("v", "未命名编舞", [recognizedFormation("a", 1, 6), recognizedFormation("b", 9, 5)])), ["6 人 · 2 个队形 · 0:48", "视频 · 今天 20:41"]);
  // 手工作品的长度和编排谱上写的一样：到最后一个队形结束。
  assert.deepEqual(await lines(handMade("m", "未命名编舞", [formation("a", 0, 5), formation("b", 10, 5), formation("c", 74, 5)])), ["5 人 · 3 个队形 · 1:15", "手工 · 今天 20:41"]);
  // 只有一个手工队形、没定过起止：没有长度可写，不写 0:01。
  assert.deepEqual(await lines(handMade("one", "未命名编舞", [formation("a", 0, 5)])), ["5 人 · 1 个队形", "手工 · 今天 20:41"]);
  assert.deepEqual(await lines(handMade("own", "未命名编舞", [{ ...formation("a", 0, 5), startTime: 0, endTime: 30 }])), ["5 人 · 1 个队形 · 0:30", "手工 · 今天 20:41"]);
  // 点「手工创建」又退出来的那种：不写「0 人」。
  assert.deepEqual(await lines(handMade("e", "未命名编舞", [formation("a", 0, 0)])), ["还没加人", "手工 · 今天 20:41"]);
  // 视频多长还不知道：不拿最后一个队形的时刻冒充。
  assert.deepEqual(await lines({ ...recognized("u", "未命名编舞", [recognizedFormation("a", 1, 6)]), videoInfo: { ...VIDEO_48, duration: 0 } }), ["6 人 · 1 个队形", "视频 · 今天 20:41"]);

  const when = async (date) => (await lines(handMade("m", "未命名编舞", [formation("a", 0, 5)]), date))[1];
  assert.equal(await when(new Date(2026, 11, 25, 0, 5)), "手工 · 今天 00:05");
  assert.equal(await when(new Date(2026, 11, 24, 23, 59)), "手工 · 昨天 23:59", "yesterday by the calendar, not by 24 hours");
  assert.equal(await when(new Date(2026, 11, 23, 23, 59)), "手工 · 12/23");
  assert.equal(await when(new Date(2025, 11, 25, 20, 41)), "手工 · 2025/12/25");
});

test("home reads out what tells same-named works apart, for opening and for deleting", async () => {
  const h = harness();
  await h.storage.saveProject(handMade("m", "未命名编舞", [formation("a", 0, 5), formation("b", 10, 5), formation("c", 74, 5)]), editorState());
  await h.storage.saveProject(recognized("v", "未命名编舞", [recognizedFormation("a", 1, 6)]), editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const labels = []; find(h.render(screen), (node) => { if (/^(打开|删除)项目/.test(node.props?.accessibilityLabel ?? "")) labels.push(node.props.accessibilityLabel.replace(/\d\d:\d\d/, "HH:MM")); return false; });
  assert.deepEqual(labels, [
    "打开项目 未命名编舞，6 人，1 个队形，长 48 秒，有视频，今天 HH:MM 改过",
    "删除项目 未命名编舞，6 人，1 个队形，长 48 秒，有视频，今天 HH:MM 改过",
    "打开项目 未命名编舞，5 人，3 个队形，长 1 分 15 秒，手工创建的，今天 HH:MM 改过",
    "删除项目 未命名编舞，5 人，3 个队形，长 1 分 15 秒，手工创建的，今天 HH:MM 改过",
  ]);
});

// 盲审第十轮 4.14：还有 5 个队形没确认，首页也写绿点「可继续编辑」，接手的人以为都做完了。
const waiting = (item) => ({ ...item, needsReview: true });
const INDEX_KEY = "choreostage.projects.index.v2";

test("home says how many formations are still to be confirmed, and goes green only when none are", async () => {
  const h = harness();
  const { STUDIO_COLORS } = h.load("src/constants/theme.ts");
  const link = (from, to, needsReview) => ({ fromFormationId: from, toFormationId: to, startTime: 4, endTime: 6, needsReview });
  const preview = { ...analysis("preview"), formations: [recognizedFormation("fresh", 0, 6)] };
  const naming = { expectedPeople: 6, clicks: [{ pts: 1, points: [] }], skipped: [], mirrorExclusion: null, finished: false };
  const three = (review, formationTransitions = []) => ({
    ...recognized("v", "主打", ["a", "b", "c"].map((id, index) => ({ ...recognizedFormation(id, index * 8 + 1, 6), needsReview: review.includes(id) }))), formationTransitions });
  // 首页两种样子：最近的一支是大卡片，其余在下面的列表里。先存要看的，再存一支别的，它就到列表里。
  const look = async (state) => {
    const screen = h.load("app/index.tsx").default;
    const card = async () => { h.render(screen); h.focus(); await tick(); return find(h.render(screen), cardButton("打开项目", "主打")); };
    const styleOf = (node) => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean));
    await h.storage.saveProject(state, editorState());
    const featured = await card();
    const dot = find(featured, (node) => { const { width, height } = node.props?.style ? styleOf(node) : {}; return width !== undefined && width === height && width <= 8; });
    await h.storage.saveProject({ ...projectState("other", "别的"), ...HAND_MADE, choreography: { title: "别的", formations: [formation("x", 0, 2)] } }, editorState());
    const row = await card();
    const yellow = find(row, (node) => node.type === "Text" && styleOf(node).color === STUDIO_COLORS.warning);
    assert.equal(row.props.accessibilityLabel.replace(/(今天 )?\d\d:\d\d/, ""), featured.props.accessibilityLabel.replace(/(今天 )?\d\d:\d\d/, ""));
    return { featured: visibleText(featured), green: styleOf(dot).backgroundColor === STUDIO_COLORS.success, list: yellow && visibleText(yellow), spoken: featured.props.accessibilityLabel };
  };

  let seen = await look(three(["a", "b"]));
  assert.match(seen.featured, /2 个队形待确认/);
  assert.doesNotMatch(seen.featured, /可继续编辑/);
  assert.equal(seen.green, false);
  assert.equal(seen.list, "2 个队形待确认");
  assert.match(seen.spoken, /，2 个队形待确认$/, "said out loud too");

  // 和一览标题下面数的是同一份：走到待确认队形的过渡不另算；只剩过渡没确认也还没做完。
  seen = await look(three(["b"], [link("a", "b", true), link("b", "c", true)]));
  assert.equal(seen.list, "1 个队形、1 段过渡待确认");
  seen = await look(three([], [link("a", "b", false), link("b", "c", true)]));
  assert.equal(seen.list, "1 段过渡待确认");
  assert.equal(seen.green, false);

  seen = await look(three([], [link("a", "b", false), link("b", "c", false)]));
  assert.match(seen.featured, /可继续编辑/);
  assert.doesNotMatch(seen.featured + seen.spoken, /待确认/);
  assert.equal(seen.green, true);
  assert.equal(seen.list, null);

  // 后半句照旧接着写。数的是现在这一份，不是还没换上的那份。
  seen = await look({ ...three(["a"]), analysisPreview: { ...preview, formations: preview.formations.map(waiting) }, reviewSource: "preview" });
  assert.match(seen.featured, /1 个队形待确认 · 有新识别结果/);
  seen = await look({ ...three(["a"]), unfinishedNaming: naming });
  assert.match(seen.featured, /1 个队形待确认 · 重新识别没做完/);
  seen = await look({ ...three([]), unfinishedNaming: naming });
  assert.match(seen.featured, /可继续编辑 · 重新识别没做完/);
});

test("works saved before the summary had a pending count get one from their record, once; unreadable ones keep the old words", async () => {
  const h = harness();
  await h.storage.saveProject(recognized("v", "主打", [waiting(recognizedFormation("a", 1, 6)), recognizedFormation("b", 9, 6)]), editorState());
  await h.storage.saveProject(recognized("lost", "读不出", [waiting(recognizedFormation("a", 1, 6))]), editorState());
  await h.storage.saveProject(handMade("empty", "空的", []), editorState());
  const index = JSON.parse(h.store.get(INDEX_KEY));
  assert.deepEqual(index.entries.map((entry) => entry.summary.pending), [undefined, { formations: 1, transitionsAlone: 0 }, { formations: 1, transitionsAlone: 0 }], "a work without formations has nothing to count");
  for (const entry of index.entries) delete entry.summary.pending;
  h.store.set(INDEX_KEY, JSON.stringify(index));
  h.store.set(`${PROJECT_KEY_PREFIX}lost${PROJECT_KEY_SUFFIX}`, "{ not json");

  const old = harness(h.disk);
  const { projectStatus } = old.load("src/text/projectCardText.ts");
  const status = async () => Object.fromEntries((await old.storage.getProjectList()).map((entry) => [entry.id, projectStatus(entry)]));
  const before = await status();
  assert.deepEqual([before.v, before.lost], ["可继续编辑", "可继续编辑"], "the list does not wait for the records");
  assert.equal(await old.storage.fillPendingCounts(), true);
  const after = await status();
  assert.deepEqual([after.v, after.lost], ["1 个队形待确认", "可继续编辑"]);
  assert.equal(await old.storage.fillPendingCounts(), false, "neither is read a second time");

  // 写回了摘要：下次打开直接就有。
  const later = harness(old.disk);
  assert.equal(later.load("src/text/projectCardText.ts").projectStatus((await later.storage.getProjectList()).find((entry) => entry.id === "v")), "1 个队形待确认");
  assert.deepEqual(JSON.parse(old.store.get(INDEX_KEY)).entries.map((entry) => entry.id), index.entries.map((entry) => entry.id), "the order stays");

  // 首页自己会去补：先照旧说法出来，再换上。
  const home = harness(h.disk);
  const screen = home.load("app/index.tsx").default;
  home.render(screen); home.focus(); await tick(); await tick();
  assert.match(visibleText(find(home.render(screen), cardButton("打开项目", "主打"))), /1 个队形待确认/);
});

// 升级前存的作品，摘要里没有长度和「有没有识别结果」：不写长度，也不为了它去读整份存档；识别出来的照样说会删掉识别结果。
test("works saved before the summary had a length still list without one, and are not re-read for it", async () => {
  const h = harness();
  await h.storage.saveProject(recognized("v", "未命名编舞", [recognizedFormation("a", 1, 6)]), editorState());
  await h.storage.saveProject(handMade("m", "未命名编舞", [formation("a", 0, 5), formation("b", 10, 5)]), editorState());
  const indexKey = "choreostage.projects.index.v2";
  const index = JSON.parse(h.store.get(indexKey));
  for (const entry of index.entries) { delete entry.summary.duration; delete entry.summary.recognized; }
  h.store.set(indexKey, JSON.stringify(index));
  for (const id of ["v", "m"]) h.store.delete(`${PROJECT_KEY_PREFIX}${id}${PROJECT_KEY_SUFFIX}`);
  const old = harness(h.disk);
  const { projectCardLines, deleteProjectQuestion } = old.load("src/text/projectCardText.ts");
  const [manual, video] = await old.storage.getProjectList();
  assert.equal(projectCardLines(manual, new Date()).content, "5 人 · 2 个队形");
  assert.equal(projectCardLines(video, new Date()).content, "6 人 · 1 个队形");
  assert.match(deleteProjectQuestion(video, new Date()).detail, /队形和识别结果会一起删掉/);
  assert.doesNotMatch(deleteProjectQuestion(manual, new Date()).detail, /识别|视频/);
});

// 盲审第九轮 2.18 / 3.27：删一支空的手工作品也说「识别结果」和「相册里的原视频」；同名时弹窗里看不出删的是哪一支。
test("the delete question says which work it is and only names what that work really has", async () => {
  const h = harness();
  const { deleteProjectQuestion } = h.load("src/text/projectCardText.ts");
  const { setTxLocale } = h.load("src/i18n/tx.ts");
  const now = new Date(2026, 11, 25, 22, 0);
  const at = new Date(2026, 11, 25, 20, 41);
  const works = {
    empty: await listed(h, handMade("e", "未命名编舞 2", [formation("a", 0, 0)]), at),
    manual: await listed(h, handMade("m", "未命名编舞", [formation("a", 0, 5), formation("b", 10, 5), formation("c", 74, 5)]), at),
    video: await listed(h, recognized("v", "开场", [recognizedFormation("a", 1, 6), recognizedFormation("b", 9, 6)]), at),
    withVideoOnly: await listed(h, recognized("w", "开场", [formation("a", 1, 6)], null), at),
    unfinished: await listed(h, { ...recognized("u", "未命名编舞", [], null), videoInfo: { ...VIDEO_48, scanned: true } }, at),
    numbering: await listed(h, { ...recognized("n", "未命名编舞", [], null), unfinishedNaming: { expectedPeople: 4, clicks: [{ pts: 1, points: [] }], skipped: [], mirrorExclusion: null, finished: false } }, at),
    single: await listed(h, recognized("s", "Solo", [recognizedFormation("a", 1, 1)]), at),
  };
  const ask = (name) => { const { title, detail } = deleteProjectQuestion(works[name], now); return [title, ...detail.split("\n")]; };
  assert.deepEqual(ask("empty"), ["删除“未命名编舞 2”？", "空作品，里面还没有人，手工创建的，今天 20:41 改过。", "删除后找不回来。"]);
  assert.deepEqual(ask("manual"), ["删除“未命名编舞”？", "5 人，3 个队形，长 1:15，手工创建的，今天 20:41 改过。", "里面的队形会一起删掉，删除后找不回来。"]);
  assert.deepEqual(ask("video"), ["删除“开场”？", "6 人，2 个队形，长 0:48，有视频，今天 20:41 改过。", "队形和识别结果会一起删掉，删除后找不回来。相册里的原视频不受影响。"]);
  assert.equal(ask("withVideoOnly")[2], "里面的队形会一起删掉，删除后找不回来。相册里的原视频不受影响。");
  assert.deepEqual(ask("unfinished").slice(1), ["识别没做完，长 0:48，有视频，今天 20:41 改过。", "做到一半的识别会一起删掉，删除后找不回来。相册里的原视频不受影响。"]);
  assert.equal(ask("numbering")[1], "识别没做完，点名点完了 1 次，4 人，长 0:48，有视频，今天 20:41 改过。");
  setTxLocale("en");
  try {
    assert.deepEqual(ask("empty"), ["Delete “Untitled piece 2”?", "Empty piece, no dancers in it yet, made by hand, changed today at 8:41 PM.", "It can't be recovered once deleted."]);
    assert.deepEqual(ask("single").slice(1), ["1 dancer, 1 formation, 0:48 long, with video, changed today at 8:41 PM.",
      "Its formation and recognition results are deleted with it and can't be recovered. The original video in your photo library is not affected."]);
    assert.equal(ask("manual")[2], "Its formations are deleted with it and can't be recovered.");
    assert.equal(ask("numbering")[1], "Recognition not finished, 1 numbering round done, 4 dancers, 0:48 long, with video, changed today at 8:41 PM.");
    for (const name of Object.keys(works)) assert.doesNotMatch(ask(name).slice(1).join(""), /[\u4e00-\u9fff]/, name);
  } finally { setTxLocale("zh"); }
});

test("deleting one of two same-named works asks about the one whose bin was tapped", async () => {
  const h = harness();
  await h.storage.saveProject(handMade("m", "未命名编舞", [formation("a", 0, 5)]), editorState());
  await h.storage.saveProject(handMade("e", "未命名编舞", [formation("a", 0, 0)]), editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const bin = find(h.render(screen), (node) => /^删除项目 未命名编舞，5 人/.test(node.props?.accessibilityLabel ?? ""));
  const asked = [];
  const priorConfirm = globalThis.confirm;
  try {
    globalThis.confirm = (message) => { asked.push(message); return true; };
    await bin.props.onPress(); await tick();
  } finally { globalThis.confirm = priorConfirm; }
  assert.match(asked[0], /^删除“未命名编舞”？\n5 人，1 个队形，手工创建的，今天 \d\d:\d\d 改过。\n里面的队形会一起删掉，删除后找不回来。$/);
  assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.id), ["e"]);
});

// 盲审第九轮 1.19 / 3.27 / 4.51：新建的作品全叫「未命名编舞」。
test("a new work gets the next free number after the untitled ones already saved, by hand and from a video", async () => {
  const h = harness();
  h.stubs.useVideoPicker.useVideoPicker = () => ({ isRealPickerAvailable: true, isLoading: false, pickVideo: async () => ({ status: "success", videoInfo: { ...VIDEO_48, uri: "file:///new.mov" } }) });
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const press = async (label) => { await find(h.render(screen), (node) => node.props?.accessibilityLabel === label).props.onPress(); await tick();
    return h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA").at(-1).payload; };
  assert.equal((await press("手工创建项目")).project.title, "未命名编舞", "the first one has no number");
  await h.storage.saveProject(projectState("a", "未命名编舞"), editorState());
  await h.storage.saveProject(projectState("b", "未命名编舞"), editorState());
  await h.storage.saveProject(projectState("c", "未命名编舞 2 改"), editorState());
  // 首页手里的列表还是旧的（刚存上的它没读到）：名字照此刻存着的算。
  assert.equal((await press("手工创建项目")).project.title, "未命名编舞 2");
  await h.storage.saveProject(projectState("d", "未命名编舞 7"), editorState());
  assert.equal((await press("导入舞蹈视频并创建项目")).project.title, "未命名编舞 8");
  assert.equal((await press("打开群舞队形示例项目")).project.title, "群舞队形练习");
  assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.title).sort(), ["未命名编舞", "未命名编舞", "未命名编舞 2 改", "未命名编舞 7"], "works already saved keep their names");
});

test("a numbered default name still counts as not named: an untouched new work is not kept, and English shows it translated", async () => {
  const h = harness();
  const { hasProjectContent } = h.load("src/state/projectDraft.ts");
  const { displayProjectTitle } = h.load("src/text/displayNames.ts");
  const { nextProjectTitle } = h.load("src/services/projectIdentity.ts");
  const { setTxLocale } = h.load("src/i18n/tx.ts");
  const titled = (title) => ({ ...projectState("a", title), videoInfo: null });
  const second = nextProjectTitle(["未命名编舞"]);
  assert.equal(hasProjectContent(titled("未命名编舞")), false);
  assert.equal(hasProjectContent(titled(second)), false);
  assert.equal(hasProjectContent({ ...titled(second), videoInfo: VIDEO_48 }), true, "a picked video is saved even with the numbered default title");
  assert.equal(hasProjectContent(titled("未命名编舞 初稿")), true, "the user typed something of his own");
  assert.equal(displayProjectTitle(second), "未命名编舞 2");
  setTxLocale("en");
  try {
    assert.equal(displayProjectTitle(second), "Untitled piece 2");
    assert.equal(displayProjectTitle("未命名编舞 初稿"), "未命名编舞 初稿");
  } finally { setTxLocale("zh"); }
});

// 停在首页放了一夜：第二天回到 App，「今天 20:41」要重新写成「昨天 20:41」。
test("home refreshes its cards when the app comes back to the foreground, and stops listening once it is left", async () => {
  const h = harness();
  const listeners = new Set();
  h.stubs["react-native"].AppState = { addEventListener: (_type, listener) => { listeners.add(listener); return { remove: () => listeners.delete(listener) }; } };
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  await h.storage.saveProject(projectState(), editorState());
  assert.equal(find(h.render(screen), cardButton("打开项目", "First project")), null);
  for (const listener of listeners) listener("background");
  await tick();
  assert.equal(find(h.render(screen), cardButton("打开项目", "First project")), null);
  for (const listener of listeners) listener("active");
  await tick();
  assert.ok(find(h.render(screen), cardButton("打开项目", "First project")));
  h.blur();
  assert.equal(listeners.size, 0);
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
  const remove = () => find(h.render(screen), cardButton("删除项目", "First project"));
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
  assert.equal(find(after, cardButton("打开项目", "First project")), null, "the card is gone without leaving the page");
  assert.ok(find(after, cardButton("打开项目", "Second project")));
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
  assert.ok(find(h.render(screen), cardButton("打开项目", "First project")));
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
  await manual.props.onPress();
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
  assert.equal(find(h.render(screen), cardButton("打开项目", "First project")), null);
  h.blur();
  await h.storage.saveProject(projectState(), editorState());
  h.focus();
  await tick();
  const card = find(h.render(screen), cardButton("打开项目", "First project"));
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
  const byLabel = (label) => find(h.render(screen), (node) => node.props?.accessibilityLabel === label || node.props?.accessibilityLabel?.startsWith(`${label}，`));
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

test("a card in the list swaps its last line for “opening”, so the cards below do not jump", async () => {
  const h = harness();
  await h.storage.saveProject(handMade("m", "未命名编舞", [formation("a", 0, 5), formation("b", 10, 5)]), editorState());
  await h.storage.saveProject(projectState(), editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const row = () => find(h.render(screen), cardButton("打开项目", "未命名编舞"));
  const lines = (node) => { const out = []; (function walk(n) { if (n?.type === "Text") out.push(visibleText(n)); else [n?.props?.children].flat(Infinity).filter((child) => child && typeof child === "object").forEach(walk); })(node); return out; };
  assert.deepEqual(lines(row()).map((line) => line.replace(/\d\d:\d\d$/, "HH:MM")), ["未命名编舞", "5 人 · 2 个队形 · 0:11", "手工 · 今天 HH:MM"]);
  const opening = row().props.onPress();
  assert.deepEqual(lines(row()), ["未命名编舞", "5 人 · 2 个队形 · 0:11", "正在打开…"]);
  await opening;
});

test("legacy imports use fixed project and editor defaults instead of the previous editor", async () => {
  const h = harness();
  h.importJSON = JSON.stringify({ version: "0.1.0", project: {}, formations: [] });
  await h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions).importProject();
  const restored = h.actions.find((action) => action.type === "RESTORE_PROJECT_DATA").payload;
  assert.deepEqual(restored.project, { title: "未命名编舞" });
  assert.deepEqual(h.editorActions[0].payload, { currentTime: 0, playbackSpeed: 1, isPlaying: false });
});
