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

test("web shows pending counts even with a full disk, keeps deletion checks and retries after space returns", async t => {
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = "web";
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const h = harness();
  const work = recognized("v", "主打", [waiting(recognizedFormation("a", 1, 6))]);
  await h.storage.saveProject(work, editorState());
  const index = JSON.parse(h.store.get(INDEX_KEY));
  delete index.entries[0].summary.pending;
  const original = JSON.stringify(index);
  h.store.set(INDEX_KEY, original);
  const old = harness(h.disk);
  const disk = old.stubs["@react-native-async-storage/async-storage"];
  const write = disk.setItem;
  disk.setItem = async () => { throw new Error("disk full"); };
  assert.equal(await old.storage.fillPendingCounts(), true);
  const [row] = await old.storage.getProjectList();
  assert.deepEqual(row.summary.pending, { formations: 1, transitionsAlone: 0 });
  assert.equal(old.store.get(INDEX_KEY), original);
  disk.setItem = write;
  // 用户在空间不足时看到的提示不能改变本次删除核对的磁盘版本。
  await old.storage.deleteProject("v", row);
  assert.deepEqual(await old.storage.getProjectList(), []);

  const retry = harness(h.disk);
  const storage = retry.stubs["@react-native-async-storage/async-storage"];
  const persist = storage.setItem;
  storage.setItem = async () => { throw new Error("disk full"); };
  await retry.storage.fillPendingCounts();
  storage.setItem = persist;
  await retry.storage.fillPendingCounts();
  assert.equal(JSON.parse(retry.store.get(INDEX_KEY)).entries[0].summary.pending.formations, 1);
});

test("old review counts cannot read an uncommitted body if saving the index rolls back", async () => {
  const seed = harness();
  const work = waiting => recognized("v", "主打", [{ ...recognizedFormation("a", 1, 6), needsReview: waiting }]);
  await seed.storage.saveProject(work(true), editorState());
  await seed.storage.saveProject(recognized("a", "其他", [recognizedFormation("b", 1, 6)]), editorState());
  const index = JSON.parse(seed.store.get(INDEX_KEY));
  for (const entry of index.entries) delete entry.summary.pending;
  seed.store.set(INDEX_KEY, JSON.stringify(index));
  const old = harness(seed.disk);
  const disk = old.stubs["@react-native-async-storage/async-storage"];
  const { getItem, setItem } = disk;
  const readingFirst = deferred(), finishFirst = deferred(), rejectSave = deferred();
  disk.getItem = async key => {
    if (key === PROJECT_KEY_PREFIX + "a" + PROJECT_KEY_SUFFIX) {
      readingFirst.resolve();
      await finishFirst.promise;
    }
    return getItem(key);
  };
  disk.setItem = async (key, value) => {
    if (key === INDEX_KEY) {
      disk.setItem = setItem;
      await rejectSave.promise;
      throw new Error("index rejected");
    }
    return setItem(key, value);
  };
  const pending = old.storage.fillPendingCounts();
  await readingFirst.promise;
  const rollback = assert.rejects(old.storage.saveProject(work(false), editorState()), /index rejected/);
  await tick();
  finishFirst.resolve();
  await tick();
  rejectSave.resolve();
  await Promise.all([pending, rollback]);
  assert.equal((await old.storage.loadProject("v")).formations[0].needsReview, true);
  assert.equal((await old.storage.getProjectList()).find(row => row.id === "v").summary.pending.formations, 1);
});

test("a temporary read failure does not mark the old body broken, and overlapping refreshes both see the count", async () => {
  const h = harness();
  await h.storage.saveProject(recognized("v", "主打", [waiting(recognizedFormation("a", 1, 6))]), editorState());
  const index = JSON.parse(h.store.get(INDEX_KEY));
  delete index.entries[0].summary.pending;
  h.store.set(INDEX_KEY, JSON.stringify(index));
  const old = harness(h.disk);
  const disk = old.stubs["@react-native-async-storage/async-storage"];
  const { getItem, setItem } = disk;
  let reads = 0, writes = 0;
  const gate = deferred();
  disk.getItem = async key => {
    if (key === PROJECT_KEY_PREFIX + "v" + PROJECT_KEY_SUFFIX) {
      if (++reads === 1) throw new Error("busy");
      await gate.promise;
    }
    return getItem(key);
  };
  disk.setItem = async (key, value) => {
    if (key === INDEX_KEY) writes++;
    return setItem(key, value);
  };
  assert.equal(await old.storage.fillPendingCounts(), false);
  const both = [old.storage.fillPendingCounts(), old.storage.fillPendingCounts()];
  await tick();
  gate.resolve();
  assert.deepEqual(await Promise.all(both), [true, true]);
  assert.equal(writes, 1);
  assert.equal((await old.storage.getProjectList())[0].summary.pending.formations, 1);
});

for (const legacy of [false, true]) test(`web never applies an old review count to a replacement record while reading the body (legacy=${legacy})`, async t => {
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = "web";
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const h = harness();
  await h.storage.saveProject(recognized("v", "主打", [waiting(recognizedFormation("a", 1, 6))]), editorState());
  const index = JSON.parse(h.store.get(INDEX_KEY));
  delete index.entries[0].summary.pending;
  h.store.set(INDEX_KEY, JSON.stringify(index));
  const replacement = harness();
  await replacement.storage.saveProject(recognized("v", "新版", [recognizedFormation("b", 1, 6)]), editorState());
  const next = JSON.parse(replacement.store.get(INDEX_KEY));
  delete next.entries[0].summary.pending;
  if (legacy) {
    delete index.entries[0].writeId;
    delete next.entries[0].writeId;
    next.entries[0].savedAt = index.entries[0].savedAt;
    h.store.set(INDEX_KEY, JSON.stringify(index));
  }
  const disk = h.stubs["@react-native-async-storage/async-storage"];
  const read = disk.getItem;
  const key = PROJECT_KEY_PREFIX + "v" + PROJECT_KEY_SUFFIX;
  disk.getItem = async name => {
    const old = await read(name);
    if (name === key) {
      disk.getItem = read;
      h.store.set(key, replacement.store.get(key));
      h.store.set(INDEX_KEY, JSON.stringify(next));
    }
    return old;
  };
  await h.storage.fillPendingCounts();
  assert.equal((await h.storage.getProjectList())[0].summary.pending, undefined);
  assert.equal(h.store.get(INDEX_KEY), JSON.stringify(next));
  await h.storage.fillPendingCounts();
  assert.equal((await h.storage.getProjectList())[0].summary.pending.formations, 0);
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

test("new work titles use the local date and next number for that day, ignoring edited and legacy names", () => {
  const { nextProjectTitle } = harness().load("src/services/projectIdentity.ts");
  const early = new Date(2026, 2, 4, 0, 2);
  const late = new Date(2026, 2, 4, 23, 58);
  const saved = ["未命名编舞 20", "2026-03-03 9", "2026-03-04", "2026-03-04 19 改", "2026-03-04 02"];
  assert.equal(nextProjectTitle(saved, early), "2026-03-04 1");
  const numbered = [...saved, "2026-03-04 10", "2026-03-04 2", "2026-03-04 10"];
  assert.equal(nextProjectTitle(numbered, late), "2026-03-04 11");
  assert.equal(nextProjectTitle(numbered, new Date(2026, 2, 5)), "2026-03-05 1");
});

test("a new work gets today's next free number from the saved list, by hand and from a video", async () => {
  const h = harness();
  h.stubs.useVideoPicker.useVideoPicker = () => ({ isRealPickerAvailable: true, isLoading: false, pickVideo: async () => ({ status: "success", videoInfo: { ...VIDEO_48, uri: "file:///new.mov" } }) });
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const press = async (label) => { await find(h.render(screen), (node) => node.props?.accessibilityLabel === label).props.onPress(); await tick();
    return h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA").at(-1).payload; };
  const first = (await press("手工创建项目")).project.title;
  assert.match(first, /^\d{4}-\d{2}-\d{2} 1$/);
  const date = first.slice(0, 10);
  await h.storage.saveProject(projectState("a", "未命名编舞"), editorState());
  await h.storage.saveProject(projectState("b", "未命名编舞"), editorState());
  await h.storage.saveProject(projectState("c", "未命名编舞 2 改"), editorState());
  await h.storage.saveProject(projectState("first", first), editorState());
  // 首页手里的列表还是旧的（刚存上的它没读到）：名字照此刻存着的算。
  assert.equal((await press("手工创建项目")).project.title, date + " 2");
  await h.storage.saveProject(projectState("d", date + " 7"), editorState());
  assert.equal((await press("导入舞蹈视频并创建项目")).project.title, date + " 8");
  assert.equal((await press("打开群舞队形示例项目")).project.title, "群舞队形练习");
  assert.deepEqual((await h.storage.getProjectList()).map((entry) => entry.title).sort(), [first, date + " 7", "未命名编舞", "未命名编舞", "未命名编舞 2 改"], "works already saved keep their names");
});

test("dated and legacy default names leave blank works empty and preserve custom names in both languages", async () => {
  const h = harness();
  const { hasProjectContent } = h.load("src/state/projectDraft.ts");
  const { displayProjectTitle } = h.load("src/text/displayNames.ts");
  const { nextProjectTitle } = h.load("src/services/projectIdentity.ts");
  const { setTxLocale } = h.load("src/i18n/tx.ts");
  const titled = (title) => ({ ...projectState("a", title), videoInfo: null });
  const second = nextProjectTitle(["2028-02-29 1"], new Date(2028, 1, 29));
  assert.equal(hasProjectContent(titled("未命名编舞")), false);
  assert.equal(hasProjectContent(titled("未命名编舞 2")), false);
  assert.equal(hasProjectContent(titled(second)), false);
  assert.equal(hasProjectContent({ ...titled(second), videoInfo: VIDEO_48 }), true, "a picked video is saved even with the numbered default title");
  assert.equal(hasProjectContent(titled("未命名编舞 初稿")), true, "the user typed something of his own");
  for (const custom of ["2028-02-29", "2028-02-29 2 初稿", "2028-02-29 02", "2028-02-29 0", "2027-02-29 2"]) {
    assert.equal(hasProjectContent(titled(custom)), true, custom);
  }
  assert.equal(displayProjectTitle(second), "2028-02-29 2");
  assert.equal(displayProjectTitle("未命名编舞 2"), "未命名编舞 2");
  setTxLocale("en");
  try {
    assert.equal(displayProjectTitle(second), "2028-02-29 2");
    assert.equal(displayProjectTitle("未命名编舞 2"), "Untitled piece 2");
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

async function nativeDeletePage(t) {
  const prior = process.env.EXPO_OS;
  // 同一用例可建多个页面，按注册顺序执行的 after 只需还原一次。
  if (prior !== "ios") {
    process.env.EXPO_OS = "ios";
    t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  }
  const h = harness();
  t.after(() => h.unmount());
  h.stubs["react-native"].Platform.OS = "ios";
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  let current = projectState("main", "主作品");
  current.choreography.formations = [formation("f1", 0)];
  await h.storage.saveProject(current, editorState());
  const dispatch = (action) => { h.actions.push(action); current = choreographyReducer(current, action); };
  h.stubs.useChoreography.useChoreography = () => ({ state: current, dispatch });
  const screen = h.load("app/index.tsx").default;
  const render = () => h.render(screen);
  render(); h.focus(); await tick();
  const button = (prefix) => find(render(), (node) => node.props?.accessibilityLabel?.startsWith(prefix))?.props;
  const remove = () => button("删除项目 主作品，").onPress();
  const answer = (label) => h.alerts.at(-1)[2].find((b) => b.text === label).onPress();
  return { h, render, button, remove, answer, dispatch, get state() { return current; } };
}

test("home deletion: a card cannot reopen during deletion and lose the changes made after reopening", async (t) => {
  const page = await nativeDeletePage(t);
  const { h, button, remove, answer, render, dispatch } = page;
  const gate = h.gateNextWrite();
  const deleting = remove();
  answer("删除"); await tick();
  const card = button("打开项目 主作品，");
  // 原生读正文不需要等删除写完。模拟重开后立即改名，再等删除那一笔落盘。
  if (card && !card.disabled) {
    await card.onPress();
    if (h.routes.length) {
      h.blur();
      dispatch({ type: "RENAME_PROJECT", payload: "重开后改的名字" });
      render();
    }
  }
  gate.resolve(); await deleting;
  if (h.routes.length) assert.equal(page.state.choreography.title, "重开后改的名字");
  assert.deepEqual(h.routes, [], "删除中的项目不能又被打开");
  assert.equal(await h.storage.loadProject("main"), null);
  assert.notEqual(page.state.projectId, "main", "正常删除后清空原先打开的干净草稿");
  assert.equal(button("打开项目 主作品，"), undefined);
  assert.equal(button("手工创建项目").disabled, false);
});

test("home deletion: old callbacks also wait, cancelling or failing unlocks the same work", async (t) => {
  const { h, button, remove, answer } = await nativeDeletePage(t);
  const oldOpen = button("打开项目 主作品，").onPress;
  const oldDemo = button("打开群舞队形示例项目").onPress;
  const cancelled = remove();
  answer("取消"); await cancelled;
  assert.equal(button("打开项目 主作品，").disabled, false);
  const gate = h.gateNextWrite();
  const deleting = remove();
  answer("删除"); await tick();
  await oldOpen(); await oldDemo();
  assert.deepEqual(h.routes, []);
  for (const label of ["打开项目 主作品，", "删除项目 主作品，", "打开 .dance 项目文件", "手工创建项目"]) {
    assert.equal(button(label).disabled, true, label);
  }
  gate.reject(new Error("storage failure")); await deleting;
  assert.equal(h.alerts.at(-1)[0], "删除失败");
  assert.equal((await h.storage.loadProject("main")).formations.length, 1);
  assert.equal(button("打开项目 主作品，").disabled, false);
  await button("打开项目 主作品，").onPress();
  assert.deepEqual(h.routes, ["/editor"]);
});

test("home deletion: a stale confirmation or unfinished edit cannot authorize deleting the active draft", async (t) => {
  for (const when of ["before", "confirm", "blur"]) {
    const page = await nativeDeletePage(t);
    const { h, remove, answer, dispatch, render } = page;
    const edit = () => { dispatch({ type: "RENAME_PROJECT", payload: "未保存的修改" }); render(); };
    if (when === "before") edit();
    const deleting = remove();
    if (when === "confirm") edit();
    if (when === "blur") h.blur();
    answer("删除"); await deleting;
    assert.equal((await h.storage.loadProject("main"))?.formations.length, 1, when);
    assert.equal(page.state.projectId, "main");
    if (when !== "blur") assert.equal(page.state.choreography.title, "未保存的修改");
  }
});

test("home deletion: a completed delete cannot clear a newer revision or another source with the same ID", async (t) => {
  for (const reopen of [false, true]) {
    const page = await nativeDeletePage(t);
    const { h, remove, answer, dispatch, render } = page;
    const gate = h.gateNextWrite();
    const deleting = remove();
    answer("删除"); await tick();
    if (reopen) dispatch({ type: "RESTORE_PROJECT_DATA", payload: { ...page.state, project: page.state.choreography,
      formations: page.state.choreography.formations, isSaved: true } });
    else dispatch({ type: "RENAME_PROJECT", payload: "刚刚改过" });
    render();
    const newer = page.state;
    gate.resolve(); await deleting;
    assert.equal(page.state, newer, "删除的是先前确认过的存档，不清空后来这份草稿");
  }
});

test("home never deletes the newer body behind an interrupted save's old summary", async () => {
  const old = harness();
  await old.storage.saveProject(handMade("main", "草稿", [formation("f1", 0)]), editorState());
  const index = old.store.get("choreostage.projects.index.v2");
  const cards = Array.from({ length: 7 }, (_, i) => formation(`f${i + 1}`, i * 3));
  await old.storage.saveProject(handMade("main", "定稿", cards), editorState());
  old.store.set("choreostage.projects.index.v2", index);
  const h = harness(old.disk);
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const dialogs = [];
  const saved = { confirm: globalThis.confirm, alert: globalThis.alert };
  try {
    globalThis.confirm = text => { dialogs.push(text); return true; };
    globalThis.alert = text => dialogs.push(text);
    const bin = title => find(h.render(screen), cardButton("删除项目", title));
    await bin("草稿").props.onPress(); await tick();
    assert.deepEqual(storedProjectIds(h), ["main"]);
    assert.equal((await h.storage.loadProject("main")).formations.length, 7);
    assert.match(dialogs[1], /没有删除/);
    const reopened = await harness(h.disk).storage.getProjectList();
    assert.deepEqual(reopened.map(e => [e.title, e.formationCount]), [["定稿", 7]]);
    await bin("定稿").props.onPress(); await tick();
    assert.match(dialogs[2], /7 个队形/);
    assert.deepEqual(storedProjectIds(h), []);
  } finally { Object.assign(globalThis, saved); }
});

test("delete checks the exact displayed version inside the write queue, even for a same-name edit", async () => {
  const h = harness();
  const save = x => {
    const f = formation("f1", 0, 2);
    f.dancers[0].x = x;
    return h.storage.saveProject(handMade("main", "同一支舞", [f]), editorState());
  };
  await save(10);
  const [row] = await h.storage.getProjectList();
  const gate = h.gateNextWrite();
  const saving = save(80);
  const removing = h.storage.deleteProject("main", row);
  gate.resolve();
  await saving;
  await assert.rejects(removing, h.storage.ProjectChangedError);
  assert.equal((await harness(h.disk).storage.loadProject("main")).formations[0].dancers[0].x, 80);
  const [fresh] = await h.storage.getProjectList();
  await h.storage.saveProject(projectState("other", "另一个作品"), editorState());
  await h.storage.deleteProject("main", fresh);
  assert.deepEqual(storedProjectIds(h), ["other"], "saving another project does not invalidate this confirmation");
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

test("旧档分排记录受损仍可拖动、减员和保存，原始站位及有效分排不变", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const { choreographyReducer: reduce, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const { refitWithVacancies } = h.load("src/cv/vacatedSpots.ts");
  const base = { ...formation("bad", 2, 3), name: "副歌", shape: "rows", rawDancers: formation("raw", 2, 3).dancers };
  const valid = { ...base, formationId: "good", videoTime: 8, shapeRows: [1, 2] };
  for (const shapeRows of ["1-2", {}, 3, [1, null], [-1, 2], [1.5, 1.5]]) {
    const cards = [{ ...base, shapeRows }, valid];
    const applied = { ...analysis("applied"), formations: cards };
    h.importJSON = JSON.stringify({ version: "0.1.0", project: { title: "旧作品" }, formations: cards,
      autoAnalysis: applied, analysisPreview: { ...applied, applicationStatus: "preview" },
      replacedWork: { formations: cards, autoAnalysis: applied } });
    assert.equal(await h.render(hook).importProject(), true);
    const restored = reduce(initialChoreographyState, h.actions.at(-1));
    const moved = reduce(restored, { type: "UPDATE_FORMATION_DANCERS", payload: {
      formationId: "bad", dancers: base.dancers.map((d, i) => i ? d : { ...d, x: 77 }),
    } });
    assert.equal(moved.choreography.formations[0].dancers[0].x, 77);
    const removed = reduce(restored, { type: "REFIT_FORMATIONS", payload:
      refitWithVacancies(restored.choreography.formations, "bad", "this", { kind: "remove", ids: [2] }) });
    assert.deepEqual(removed.choreography.formations[0].dancers.map(d => d.id), [1, 3]);
    await h.storage.saveProject(moved, editorState());
    const opened = await h.storage.loadProject(moved.projectId);
    const shared = h.storage.importProjectJSON(h.storage.exportProjectJSON(moved, editorState()));
    for (const work of [opened, shared]) {
      assert.equal(work.formations[0].name, "副歌");
      assert.equal(work.formations[0].dancers[0].x, 77);
      assert.deepEqual(work.formations[0].rawDancers, base.rawDancers);
      assert.deepEqual(work.formations[1].shapeRows, [1, 2]);
    }
    for (const layer of [opened.autoAnalysis, opened.analysisPreview, opened.replacedWork, opened.replacedWork.autoAnalysis,
      shared.autoAnalysis, shared.analysisPreview]) {
      assert.equal(layer.formations[0].shapeRows, undefined);
      assert.deepEqual(layer.formations[0].dancers, base.dancers);
      assert.deepEqual(layer.formations[1].shapeRows, [1, 2]);
    }
  }
});

test("队形 ID 重复的旧档保留所有站位，编辑、删除只作用于点到的一张，重开不再变号", async () => {
  const h = harness();
  const key = "choreostage.project.project-a.v2";
  await h.storage.saveProject(projectState(), editorState());
  const cards = [formation("a", 0), formation("a", 10), formation("c", 20)];
  const raw = JSON.stringify({ ...JSON.parse(h.store.get(key)), formations: cards });
  h.store.set(key, raw);
  const opening = harness(h.disk);
  const loaded = await opening.storage.loadProject("project-a");
  assert.equal(opening.store.get(key), raw, "只读旧档不改写原文");
  assert.deepEqual(loaded.formations.map(f => [f.videoTime, f.dancers]), cards.map(f => [f.videoTime, f.dancers]));
  const { choreographyReducer: reduce, initialChoreographyState } = opening.load("src/state/ChoreographyContext.tsx");
  const restored = opening.load("src/services/projectRestore.ts").projectFileToRestoreData(loaded,
    { projectId: "project-a", videoInfo: null, videoStatus: "none" });
  const state = reduce(initialChoreographyState, { type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  const second = state.choreography.formations[1];
  const edited = reduce(state, { type: "UPDATE_FORMATION_DANCERS", payload: {
    formationId: second.formationId, dancers: second.dancers.map(d => ({ ...d, x: 77 })),
  } });
  assert.deepEqual(edited.choreography.formations.map(f => f.dancers[0].x), [20, 77, 20]);
  const deleted = reduce(edited, { type: "DELETE_FORMATION", payload: "a" });
  assert.deepEqual(deleted.choreography.formations.map(f => f.videoTime), [10, 20]);
  await opening.storage.saveProject(deleted, editorState());
  const reopened = await harness(opening.disk).storage.loadProject("project-a");
  assert.deepEqual(reopened.formations.map(f => f.formationId), [second.formationId, "c"]);
  assert.equal(reopened.formations[0].dancers[0].x, 77);
});

test("队形 ID 只修同一列表里的坏号，不串联预览、原分析、备份，也不占用已有站定和过渡的引用", () => {
  const { storage } = harness();
  const cards = ["a", "a", "", " ", 7, null, undefined, "recovered-1"].map((id, i) => formation(id, i));
  const transition = { transitionId: "walk", fromFormationId: "a", toFormationId: "recovered-2", startTime: 0, endTime: 9 };
  const segment = { linkedFormationId: "recovered-3", startTime: 10, endTime: 11, dancers: [] };
  const run = { ...analysis("applied"), formations: [...cards, formation("recovered-4", 9)], segments: [segment] };
  const json = JSON.stringify({ version: "0.1.0", project: { title: "旧版" }, formations: cards, autoAnalysis: run,
    formationTransitions: [transition], analysisPreview: { ...run, applicationStatus: "preview" },
    replacedWork: { formations: cards, autoAnalysis: run } });
  const opened = storage.importProjectJSON(json);
  const lists = file => [file.formations, file.autoAnalysis.formations, file.analysisPreview.formations,
    file.replacedWork.formations, file.replacedWork.autoAnalysis.formations].map(list => list.map(f => f.formationId));
  const assigned = lists(opened);
  const repaired = assigned.flatMap(ids => ids.slice(1, 7));
  assert.ok(repaired.every(id => typeof id === "string" && id.trim().length > 0));
  assert.equal(new Set(repaired).size, 30);
  for (const ids of assigned) {
    assert.equal(ids[0], "a");
    assert.equal(ids[7], "recovered-1");
  }
  for (const id of ["a", "recovered-1", "recovered-2", "recovered-3", "recovered-4"]) assert.ok(!repaired.includes(id));
  assert.deepEqual(opened.formationTransitions, [transition]);
  assert.equal(opened.autoAnalysis.segments[0].linkedFormationId, segment.linkedFormationId);
  assert.deepEqual(lists(storage.importProjectJSON(json)), assigned);
  assert.deepEqual(lists(storage.importProjectJSON(JSON.stringify(opened))), assigned);
});

function restoreReview(h, file) {
  const { choreographyReducer: reduce, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const restored = h.load("src/services/projectRestore.ts").projectFileToRestoreData(file,
    { projectId: "project-a", videoInfo: null, videoStatus: "none" });
  const state = reduce(initialChoreographyState, { type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  return action => reduce(state, action);
}

for (const ids of [["a", "a"], ["", "b"], ["", ""]]) {
  test(`队形 ID 修复后按唯一代表帧保留两段站定，分别确认 ${JSON.stringify(ids)}`, () => {
    const h = harness();
    const cards = ids.map((id, i) => waiting(recognizedFormation(id, 2 + 10 * i, 1)));
    const segments = cards.map((card, i) => waiting({ linkedFormationId: card.formationId, representativeTime: card.videoTime,
      dancers: card.dancers, startTime: 10 * i, endTime: 10 * i + 5 }));
    const run = { ...analysis("applied"), formations: [...cards].reverse(), segments };
    const file = h.storage.importProjectJSON(JSON.stringify({ version: "0.1.0", project: { title: "旧版" }, formations: cards,
      autoAnalysis: run, analysisPreview: { ...run, applicationStatus: "preview" }, replacedWork: { formations: cards, autoAnalysis: run } }));
    const confirm = restoreReview(h, file);
    const repaired = file.formations.map(f => f.formationId);
    const timeline = h.load("src/cv/formationTimeline.ts").buildFormationTimeline(file.formations, file.autoAnalysis.segments, 20);
    for (const index of [0, 1]) {
      const next = confirm({ type: "CONFIRM_FORMATION_REVIEW", payload: repaired[index] });
      assert.deepEqual(next.autoAnalysis.segments.map(s => s.needsReview), [index !== 0, index !== 1]);
      assert.deepEqual(next.autoAnalysis.formations.map(f => f.needsReview), [index !== 1, index !== 0]);
      assert.deepEqual(next.analysisPreview.segments.map(s => s.needsReview), [true, true]);
      assert.deepEqual(next.replacedWork.autoAnalysis.segments.map(s => s.needsReview), [true, true]);
    }
    assert.deepEqual(timeline.map(b => [b.start, b.end, b.estimated]), [[0, 5, false], [10, 15, false]]);
    const refs = run => run.segments.map(s => s.linkedFormationId);
    assert.deepEqual(refs(file.autoAnalysis), repaired);
    assert.deepEqual(refs(file.analysisPreview), file.analysisPreview.formations.map(f => f.formationId).reverse());
    assert.deepEqual(refs(file.replacedWork.autoAnalysis), file.replacedWork.formations.map(f => f.formationId));
    const newIds = [file.autoAnalysis, file.analysisPreview, file.replacedWork.autoAnalysis].flatMap(refs).filter(id => !ids.includes(id));
    assert.equal(new Set(newIds).size, newIds.length, "不串联独立预览与备份");
    const reopened = h.storage.importProjectJSON(JSON.stringify(file));
    assert.deepEqual(refs(reopened.autoAnalysis), repaired);
  });
}

test("队形 ID 重号但代表帧不唯一、时间不符或作品是手工卡时，不凭空建立关联", () => {
  const h = harness();
  const cards = [2, 12].map(t => recognizedFormation("a", t, 1));
  const segments = cards.map(card => ({ linkedFormationId: "a", representativeTime: card.videoTime, startTime: 0, endTime: 15 }));
  for (const [work, holds] of [[cards, [segments[0], segments[0]]], [cards, [segments[0], { ...segments[1], startTime: 13 }]],
    [[cards[0], formation("a", 12)], segments]]) {
    const file = h.storage.importProjectJSON(JSON.stringify({ version: "0.1.0", project: {}, formations: work,
      autoAnalysis: { ...analysis("applied"), formations: cards, segments: holds } }));
    const second = file.formations[1].formationId;
    assert.notEqual(file.autoAnalysis.formations[1].formationId, second);
    assert.ok(file.autoAnalysis.segments.every(s => s.linkedFormationId !== second));
  }
});

test("队形 ID 重号且归属不明，确认首卡不误标另一段或手工卡背后的旧分析", () => {
  const h = harness();
  const cards = [2, 12].map(t => waiting(recognizedFormation("a", t, 1)));
  const holds = cards.map(card => waiting({ linkedFormationId: "a", representativeTime: card.videoTime,
    startTime: card.videoTime - 2, endTime: card.videoTime + 3, dancers: card.dancers }));
  const missing = holds.map(({ representativeTime, ...rest }) => rest);
  for (const [work, source, segments] of [[cards, cards, missing], [cards, [cards[0]], holds],
    [[formation("a", 2), formation("a", 12)], [...cards].reverse(), holds]]) {
    const file = h.storage.importProjectJSON(JSON.stringify({ version: "0.1.0", project: {}, formations: work,
      autoAnalysis: { ...analysis("applied"), formations: source, segments } }));
    assert.equal(file.formations[0].formationId, "a");
    const next = restoreReview(h, file)({ type: "CONFIRM_FORMATION_REVIEW", payload: "a" });
    assert.deepEqual(next.autoAnalysis.segments.map(s => s.needsReview), [true, true]);
    assert.ok(next.autoAnalysis.formations.every(f => f.needsReview));
    assert.deepEqual(file.autoAnalysis.segments.map(s => [s.startTime, s.endTime, s.dancers]),
      holds.map(s => [s.startTime, s.endTime, s.dancers]));
    const reopened = h.storage.importProjectJSON(JSON.stringify(file));
    assert.deepEqual(reopened.autoAnalysis, file.autoAnalysis);
  }
});

test("旧档重号但原分析缺卡或只剩孤段时，确认作品不会替另一段作决定", () => {
  const h = harness();
  const cards = [2, 12].map(t => waiting(recognizedFormation("a", t, 1)));
  const holds = cards.map(card => waiting({ linkedFormationId: "a", representativeTime: card.videoTime,
    startTime: card.videoTime - 2, endTime: card.videoTime + 3, dancers: card.dancers }));
  const unrelated = waiting(recognizedFormation("z", 12, 1));
  for (const [source, segments] of [[[], holds], [[unrelated], holds], [cards, [holds[1]]], [[], [holds[1]]]]) {
    const file = h.storage.importProjectJSON(JSON.stringify({ version: "0.1.0", project: {}, formations: cards,
      autoAnalysis: { ...analysis("applied"), formations: source, segments } }));
    const saved = h.storage.importProjectJSON(JSON.stringify(file));
    assert.deepEqual(saved.autoAnalysis, file.autoAnalysis);
    const confirm = restoreReview(h, saved);
    for (const card of saved.formations) {
      const state = confirm({ type: "CONFIRM_FORMATION_REVIEW", payload: card.formationId });
      assert.equal(state.choreography.formations.filter(f => f.confirmed).length, 1);
      assert.deepEqual(state.autoAnalysis.segments.map(s => s.needsReview), segments.map(() => true));
      assert.deepEqual(state.autoAnalysis.segments.map(s => [s.startTime, s.endTime, s.dancers]),
        segments.map(s => [s.startTime, s.endTime, s.dancers]));
    }
  }
});

test("过渡 ID 重号只确认选中的一段，作品和分析按起止卡对齐，重开保持独立", () => {
  const h = harness();
  const cards = ["a", "b", "c", "d"].map((id, i) => formation(id, i * 10));
  const walks = ["walk", "walk", "recovered-transition-1"].map((transitionId, i) => waiting({ transitionId,
    fromFormationId: cards[i].formationId, toFormationId: cards[i + 1].formationId, startTime: 10 * i + 3, endTime: 10 * i + 9 }));
  const run = { ...analysis("applied"), formations: cards, formationTransitions: [...walks].reverse() };
  const opened = h.storage.importProjectJSON(JSON.stringify({ version: "0.1.0", project: {}, formations: cards,
    formationTransitions: walks, autoAnalysis: run, analysisPreview: { ...run, applicationStatus: "preview" } }));
  const confirm = restoreReview(h, opened);
  for (const index of [0, 1]) {
    const next = confirm({ type: "CONFIRM_TRANSITION_REVIEW", payload: opened.formationTransitions[index].transitionId });
    assert.deepEqual(next.formationTransitions.map(t => t.needsReview), [index !== 0, index !== 1, true]);
    assert.deepEqual(next.autoAnalysis.formationTransitions.map(t => t.needsReview), [true, index !== 1, index !== 0]);
    assert.deepEqual(next.analysisPreview.formationTransitions.map(t => t.needsReview), [true, true, true]);
  }
  assert.equal(opened.formationTransitions[0].transitionId, "walk");
  assert.equal(opened.formationTransitions[2].transitionId, "recovered-transition-1");
  assert.deepEqual(h.storage.importProjectJSON(JSON.stringify(opened)).formationTransitions, opened.formationTransitions);
});

test("队形 ID 在同一毫秒重复时，新建、选中和删除仍能区分两张手工卡", () => {
  const h = harness();
  const { planAddedFormation } = h.load("src/utils/addFormation.ts");
  const { choreographyReducer: reduce, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const add = (state, card) => reduce(state, { type: "ADD_FORMATION", payload: card });
  const old = add(initialChoreographyState, formation("form-123", 0));
  const plan = planAddedFormation({ formations: old.choreography.formations, ranges: [], videoTime: 0, formationId: "form-123" });
  assert.equal(plan.placement, "append");
  const next = add(old, plan.formation);
  const removed = reduce(next, { type: "DELETE_FORMATION", payload: plan.formation.formationId });
  assert.deepEqual(removed.choreography.formations, old.choreography.formations);
  assert.equal(next.choreography.formations.length, 2);
  assert.equal(next.choreography.formations[1].formationId, plan.formation.formationId);
  assert.equal(add(next, plan.formation), next, "重复到达的追加动作不增加撤销项");
  assert.equal(add(next, formation(" ", 8)), next);
});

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

test("sharing a vacancy leaves former names on this device and preserves the current cast and replacement positions", () => {
  const h = harness();
  const { choreographyReducer: reduce } = h.load("src/state/ChoreographyContext.tsx");
  const { refitWithVacancies, addOptions, FILL_GAP_KEY } = h.load("src/cv/vacatedSpots.ts");
  const state = projectState();
  state.choreography.formations = [formation("a", 0), formation("b", 3)];
  state.choreography.formations[1].dancers[0].x = 31;
  const rename = (draft, dancerId, name) => reduce(draft, { type: "RENAME_DANCER", payload: { dancerId, name } });
  const cast = rename(rename(state, 1, "Former dancer"), 2, "Former label");
  const removed = reduce(cast, { type: "REFIT_FORMATIONS",
    payload: refitWithVacancies(cast.choreography.formations, "a", "all", { kind: "remove", ids: [1] }) });
  const edited = rename(removed, 2, "Visible dancer");
  const before = structuredClone(edited);
  const local = h.storage.serializeProjectRecord(edited, editorState()).json;
  assert.ok(local.includes("Former dancer") && local.includes("Former label"));
  const shared = h.storage.exportProjectJSON(edited, editorState());
  assert.equal(shared.includes("Former"), false);
  const reopened = h.storage.importProjectJSON(shared);
  assert.equal(reopened.formations.length, 2);
  for (const [i, card] of reopened.formations.entries()) {
    const fill = addOptions(card, { id: 1, name: "New dancer" })[0];
    assert.equal(fill.key, FILL_GAP_KEY);
    assert.equal(fill.dancers.find(d => d.id === 1).name, "New dancer");
    assert.equal(fill.dancers.find(d => d.id === 1).x, i === 0 ? 20 : 31);
    assert.equal(fill.dancers.find(d => d.id === 2).name, "Visible dancer");
  }
  assert.deepEqual(edited, before);
});

test("legacy thumbnails are excluded from portable cards, applied analysis and preview without changing the local record", () => {
  const h = harness();
  const state = projectState();
  const cards = [formation("a", 0), formation("b", 3)];
  cards[0].thumbnail = "data:image/png;base64,cHJpdmF0ZQ==";
  cards[1].thumbnail = "file:///private/old-preview.jpg";
  cards[1].vacated = { before: [{ ...cards[1].dancers[0], name: "Former" }], after: [] };
  state.choreography.formations = cards;
  state.autoAnalysis = { ...analysis("applied"), formations: cards };
  state.analysisPreview = { ...analysis("preview"), formations: cards };
  const shared = h.storage.stateToProjectFile(state, editorState(), { portable: true });
  for (const set of [shared.formations, shared.autoAnalysis.formations, shared.analysisPreview.formations]) {
    assert.equal(set.length, 2);
    assert.ok(set.every(card => !("thumbnail" in card)));
    assert.equal(set[1].vacated.before[0].name, "1");
    assert.deepEqual(set[0].dancers, cards[0].dancers);
  }
  assert.doesNotMatch(h.storage.exportProjectJSON(state, editorState()), /old-preview|data:image|Former/);
  const local = JSON.parse(h.storage.serializeProjectRecord(state, editorState()).json);
  for (const set of [local.formations, local.autoAnalysis.formations, local.analysisPreview.formations]) {
    assert.deepEqual(set, cards);
  }
});

test("legacy diagnostics and private cache fields stay local in both current and preview portable exports", () => {
  const h = harness();
  const state = projectState("local", "Keep my title / file:///example");
  const secret = "file:///PRIVATE_TEST/cache.mov?token=PRIVATE_TEST";
  const frame = {
    timestamp: 2, persons: [], needsReview: true, imageSize: { width: 720, height: 480 },
    matchingDiagnostics: [{ trackId: "person-1", targetDancerId: 1, reason: secret,
      candidates: [{ detectionIndex: 1, score: 0.95, reason: secret }] }],
  };
  state.choreography.formations = [formation("a", 1)];
  state.videoMetadata = { format: "mov", duration: 10, cacheUri: secret };
  state.calibration = { calibrated: true, corners: Array.from({ length: 4 }, (_, x) => ({ x, y: 1, uri: secret })),
    sourceSize: { width: 720, height: 480, imageUri: secret } };
  state.autoAnalysis = { ...analysis("applied"), frames: [frame], diagnostics: { inputUri: secret },
    descriptors: secret, nativeDiagnostics: {
      source: "native", inputUri: "file:///PRIVATE_TEST/safe.mov?token=PRIVATE_TEST", debugPath: secret,
      durationSeconds: 10, frameExtractionFailures: [{ requestedTimestamp: 2, message: secret }],
      tracking: { mode: "continuous-video-frames", firstLosses: [{ trackId: "person-1", timestamp: 2, reason: secret }] },
    },
  };
  state.analysisPreview = { ...state.autoAnalysis, applicationStatus: "preview" };
  const before = structuredClone(state);
  const editor = editorState();
  const stable = obj => ({ ...obj, modifiedAt: "" });
  const original = h.storage.serializeProjectRecord(state, editor);
  assert.ok(original.json.includes("PRIVATE_TEST"));
  const shared = JSON.parse(h.storage.exportProjectJSON(state, editor));
  assert.equal(JSON.stringify(shared).includes("PRIVATE_TEST"), false);
  assert.equal(shared.project.title, state.choreography.title);
  assert.deepEqual(shared.formations, state.choreography.formations);
  assert.equal(shared.calibration.corners[2].x, 2);
  assert.equal(shared.video.duration, 10);
  for (const run of [shared.autoAnalysis, shared.analysisPreview]) {
    assert.equal(run.nativeDiagnostics.inputUri, "file://[device-path-redacted]/safe.mov");
    assert.equal(run.nativeDiagnostics.frameExtractionFailures[0].requestedTimestamp, 2);
    assert.equal(run.nativeDiagnostics.tracking.firstLosses[0].trackId, "person-1");
    assert.equal(run.frames[0].frameIndex, 2);
    assert.equal(run.frames[0].matchingDiagnostics[0].candidates[0].score, 0.95);
  }
  assert.deepEqual(stable(shared), stable(JSON.parse(JSON.stringify(h.storage.stateToProjectFile(state, editor, { portable: true })))));
  assert.deepEqual(stable(shared), stable(JSON.parse(h.storage.serializeProjectRecord(state, editor, { portable: true }).json)));
  assert.deepEqual(stable(JSON.parse(h.storage.serializeProjectRecord(state, editor).json)), stable(JSON.parse(original.json)));
  const fresh = structuredClone(state);
  assert.deepEqual(stable(JSON.parse(h.storage.exportProjectJSON(fresh, editor))), stable(shared));
  assert.deepEqual(stable(JSON.parse(h.storage.serializeProjectRecord(fresh, editor).json)), stable(JSON.parse(original.json)));
  assert.deepEqual(state, before);
});

test("a diagnostic URI cannot forward photo IDs, encoded directories, embedded bytes or a host as a file name", () => {
  const h = harness();
  for (const url of [
    "ph://PRIVATE_TEST", "data:video/mp4;base64,PRIVATE_TEST", "https://PRIVATE_TEST.mov?token=abc",
    "file:///folder/PRIVATE_TEST%2Fclip.mov", "content://folder/PRIVATE_TEST%3AAlbum%2Fclip.mp4",
    "file:///folder/PRIVATE_TEST%252Fclip.mov", "blob:https://example.test/PRIVATE_TEST",
  ]) {
    const state = { ...projectState(), autoAnalysis: analysis("applied") };
    state.autoAnalysis.nativeDiagnostics.inputUri = url;
    const file = h.storage.exportProjectJSON(state, editorState());
    assert.equal(file.includes("PRIVATE_TEST"), false, url);
    assert.equal(state.autoAnalysis.nativeDiagnostics.inputUri, url);
  }
});

test("a legacy calibration rectangle still projects correctly and survives portable export as four corners", () => {
  const h = harness();
  const { calibratedVideoToStage, calibratedStageProjection } = h.load("src/utils/stageCoords.ts");
  const state = projectState();
  const calibration = {
    calibrated: true, sourceSize: { width: 600, height: 400 },
    corners: [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 400 }, { x: 0, y: 400 }],
    targetRect: { x: 10, y: 20, width: 60, height: 70 },
  };
  state.calibration = calibration;
  const local = h.storage.stateToProjectFile(state, editorState());
  assert.deepEqual(local.calibration, calibration);
  const opened = h.storage.importProjectJSON(JSON.stringify(local)).calibration;
  const shared = JSON.parse(h.storage.exportProjectJSON(state, editorState()));
  assert.deepEqual(shared.calibration.targetRect, [{ x: 10, y: 20 }, { x: 70, y: 20 }, { x: 70, y: 90 }, { x: 10, y: 90 }]);
  for (const shape of [opened, shared.calibration]) {
    for (const point of [calibratedVideoToStage(300, 200, 600, 400, shape), calibratedStageProjection(300, 200, shape)]) {
      assert.ok(Math.abs(point.x - 40) < 1e-6 && Math.abs(point.y - 55) < 1e-6);
    }
  }
});

test("incomplete calibration cannot break a restored project, projection or re-export", () => {
  const h = harness();
  const { calibratedVideoToStage, calibratedStageProjection } = h.load("src/utils/stageCoords.ts");
  const state = projectState();
  const corners = [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 90 }, { x: 10, y: 90 }];
  for (const invalid of [{}, { corners: [null, null, null, null] }, { corners, targetRect: [null] }]) {
    state.calibration = { calibrated: true, ...invalid };
    const local = h.storage.serializeProjectRecord(state, editorState());
    const opened = h.storage.importProjectJSON(local.json);
    assert.ok(opened);
    assert.equal(opened.calibration, null);
    assert.equal(calibratedStageProjection(30, 30, state.calibration), null);
    assert.deepEqual(calibratedVideoToStage(30, 30, 100, 100, state.calibration), calibratedVideoToStage(30, 30, 100, 100, null));
    assert.equal(JSON.parse(h.storage.exportProjectJSON(state, editorState())).calibration, null);
  }
  state.calibration = { calibrated: true, corners };
  const opened = h.storage.importProjectJSON(h.storage.serializeProjectRecord(state, editorState()).json);
  assert.deepEqual(opened.calibration.corners, corners);
  assert.deepEqual(opened.calibration.sourceSize, { width: 0, height: 0 });
  assert.equal(JSON.parse(h.storage.exportProjectJSON(state, editorState())).calibration.calibrated, true);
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

for (const entry of ["importProject", "importProjectFromUri"]) {
  test(`外来作品 ${entry} 遇到坏卡或同卡舞者重号时不切换，不丢掉卡片或让两人一起被编辑`, async (t) => {
    const h = harness();
    t.after(() => h.unmount());
    const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
    const card = formation("A", 1);
    const duplicate = { ...card, dancers: [card.dancers[0], { ...card.dancers[1], id: 1, name: "乙" }] };
    const load = () => h.render(hook)[entry]("file:///Inbox/rehearsal.dance");
    const previous = h.disk;
    for (const [cards, reason] of [
      [[duplicate], /编号重复/],
      [[card, { ...card, videoTime: "4", startTime: 3, endTime: 5 }], /时间/],
      [[{ ...card, videoTime: null }], /时间/],
      [[{ ...card, videoTime: -1 }], /时间/],
      [[card, null, formation("C", 8)], /队形/],
      [{ A: card }, /队形/],
      [[{ ...card, dancers: {} }], /舞者/],
      [[{ ...card, dancers: [card.dancers[0], null] }], /舞者/],
    ]) {
      h.importJSON = JSON.stringify({ version: "0.1.0", project: { title: "排练" }, formations: cards });
      assert.equal(await load(), false, JSON.stringify(cards));
      assert.equal(h.alerts.at(-1)[0], "导入失败");
      assert.match(h.alerts.at(-1)[1], reason);
      assert.ok(h.storage.importProjectJSON(h.importJSON), "本机旧作品保留原有容错读取");
      assert.deepEqual(h.actions, []);
      assert.deepEqual(h.editorActions, []);
      assert.equal(h.disk, previous);
    }
    // 同一个人跨卡、可修复的卡号、重合时间、旧版借用已知编号的匿名位都不构成同卡真人重号。
    const anonymous = { ...duplicate.dancers[1], name: "?", unidentified: true };
    h.importJSON = JSON.stringify({ version: 1, project: {}, formations: [
      { ...card, dancers: [card.dancers[0], anonymous, { ...anonymous, id: undefined, x: 70 }] }, card, formation("C", 8, 0),
    ] });
    assert.equal(await load(), true);
    const restored = h.actions.at(-1).payload.formations;
    assert.equal(new Set(restored.map(c => c.formationId)).size, 3);
    assert.equal(new Set(restored[0].dancers.map(d => d.id)).size, 3);
    assert.deepEqual(restored[1].dancers, card.dancers);
    assert.deepEqual(restored[2].dancers, []);
  });
}

test("外来作品中的原始站位、预览及可换回的旧稿不能在采用后产生同卡重号", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const card = formation("A", 1);
  const duplicate = { ...card, dancers: card.dancers.map(d => ({ ...d, id: 1 })) };
  const preview = { ...analysis("preview"), formations: [duplicate] };
  const load = extra => {
    h.importJSON = JSON.stringify({ version: 1, project: {}, formations: [card], ...extra });
    return h.render(hook).importProject();
  };
  for (const extra of [
    { formations: [{ ...card, rawDancers: duplicate.dancers }] },
    { analysisPreview: preview },
    { autoAnalysis: preview },
    { autoAnalysis: preview, analysisPreview: "old" },
    { replacedWork: { formations: [duplicate] } },
  ]) {
    assert.equal(await load(extra), false);
    assert.match(h.alerts.at(-1)[1], /编号重复/);
    assert.deepEqual(h.actions, []);
    assert.deepEqual(h.editorActions, []);
  }
  assert.equal(await load({
    formations: [{ ...card, rawDancers: [...card.dancers, null] }],
    analysisPreview: { ...preview, formations: [card] },
    replacedWork: { formations: [card] },
  }), true, "同一个编号在不同列表中是正常的，旧档原始站位仍可跳过无坐标的坏项");
  const work = h.actions.at(-1).payload;
  assert.deepEqual(work.formations[0].rawDancers, card.dancers);
  assert.deepEqual(work.analysisPreview.formations[0].dancers, card.dancers);
  assert.deepEqual(work.replacedWork.formations[0].dancers, card.dancers);
});

test("播放进度受损时从零播放，保存重开和分享不会带回错误进度", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const { advanceStageClock } = h.load("src/utils/stageClock.ts");
  const formations = [formation("A", 0), formation("B", 12)].map(card => ({ ...card, needsReview: false }));
  for (const currentTime of ["2", "错", -60, true, [], { toString: null }]) {
    h.importJSON = JSON.stringify({ version: 1, project: {}, formations, editor: { currentTime, playbackSpeed: 0.75 } });
    assert.equal(await h.render(hook).importProject(), true);
    const editor = h.editorActions.at(-1).payload;
    assert.deepEqual(editor, { currentTime: 0, playbackSpeed: 0.75, isPlaying: false });
    assert.equal(advanceStageClock(editor.currentTime, 0, 100, true, 13).time, 0.1);
  }
  const restored = choreographyReducer(initialChoreographyState, h.actions.at(-1));
  const editor = h.editorActions.at(-1).payload;
  await h.storage.saveProject(restored, editor);
  for (const file of [await h.storage.loadProject(restored.projectId), JSON.parse(h.storage.exportProjectJSON(restored, editor))]) {
    assert.equal(file.editor.currentTime, 0);
    assert.equal(file.editor.playbackSpeed, 0.75);
    assert.deepEqual(file.formations, formations);
  }
});

test("播放倍速只回退坏值，视频之后的进度与合法小数原样保留", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const file = { version: 1, project: {}, formations: [formation("A", 0), formation("B", 12)], video: { duration: 4.5, format: "mov" } };
  const open = async (playbackSpeed, expected) => {
    h.importJSON = JSON.stringify({ ...file, editor: { currentTime: 9.125, playbackSpeed } });
    assert.equal(await h.render(hook).importProjectFromUri("file:///Inbox/tempo.dance"), true);
    assert.deepEqual(h.editorActions.at(-1).payload, { currentTime: 9.125, playbackSpeed: expected, isPlaying: false });
  };
  for (const bad of [100, 0.00001, -1, 0, true, "2", [2], {}, { toString: null }]) await open(bad, 1);
  for (const speed of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2]) await open(speed, speed);
});

test("播放资料损坏的旧库仍能列出作品并打开，保留视频引用且不改写正文", async (t) => {
  const mediaPath = "choreostage-media/video-7.mov";
  const malformed = { toString: null };
  const original = JSON.stringify({ version: 1, project: { title: "排练" }, formations: [formation("A", 0), formation("B", 12)],
    editor: { currentTime: malformed, playbackSpeed: malformed }, video: { duration: malformed, format: "mov", mediaPath } });
  const legacy = harness(JSON.stringify({ entries: [{ id: "old", title: "排练", savedAt: "2026-01-01T00:00:00.000Z" }], records: { old: original } }));
  t.after(() => legacy.unmount());
  const [entry] = await legacy.storage.getProjectList();
  assert.equal(entry.formationCount, 2);
  assert.equal(entry.summary.duration, undefined);
  const v2 = harness(legacy.disk);
  t.after(() => v2.unmount());
  for (const h of [legacy, v2]) {
    const file = await h.storage.loadProject("old");
    assert.equal(file.editor.currentTime, 0);
    assert.equal(file.editor.playbackSpeed, 1);
    assert.equal(file.video.duration, undefined);
    assert.equal(file.video.mediaPath, mediaPath);
    assert.equal(file.video.format, "mov");
    assert.equal(h.store.get("choreostage.project.old.v2"), original);
  }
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

test("浏览器从选中的 .dance 文件读入，取消、读失败和迟到的选择都不覆盖作品", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const picked = text => ({ canceled: false, assets: [{ uri: "blob:preview", file: { text } }] });
  const file = title => h.storage.exportProjectJSON(projectState("src", title), editorState());
  let selection = { canceled: true };
  h.stubs["expo-document-picker"].getDocumentAsync = async () => selection;
  h.stubs["expo-file-system"].File = class { constructor() { throw new Error("native file unavailable"); } };
  const choose = () => h.render(hook).importProject();
  assert.equal(await choose(), false);
  assert.deepEqual(h.alerts, []);
  selection = picked(async () => { throw new Error("read failed"); });
  assert.equal(await choose(), false);
  assert.equal(h.alerts[0][0], "导入失败");
  const previous = deferred();
  selection = picked(() => previous.promise);
  const pending = choose();
  await tick();
  selection = picked(async () => file("本次选择"));
  assert.equal(await choose(), true);
  previous.resolve(file("旧选择"));
  assert.equal(await pending, false);
  assert.deepEqual(h.actions.filter(a => a.type === "RESTORE_PROJECT_DATA").map(a => a.payload.project.title), ["本次选择"]);
});

for (const [title, duration] of [["未命名编舞", 48], ["未命名编舞 2", 0]]) {
  test(`只有待重新关联视频的 .dance 离开后仍能从作品库重开（${title}）`, async (t) => {
    const h = harness();
    t.after(() => h.unmount());
    const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
    const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
    const source = recognized("original", title, [], null);
    source.videoInfo = { ...VIDEO_48, duration, mediaPath: "choreostage-media/video-7.mov", scanned: true };
    h.importJSON = h.storage.exportProjectJSON(source, editorState());
    assert.equal(await h.render(hook).importProject(), true);
    const restored = choreographyReducer(initialChoreographyState, h.actions.find(a => a.type === "RESTORE_PROJECT_DATA"));
    h.state = restored;
    assert.notEqual(restored.projectId, source.projectId);
    assert.equal(restored.videoInfo, null);
    assert.equal(restored.videoError.code, "VIDEO_MISSING");
    assert.equal(await h.render(hook).confirmProjectChange(), true);

    const reopened = harness(h.disk);
    t.after(() => reopened.unmount());
    const list = await reopened.storage.getProjectList();
    assert.deepEqual(list.map(entry => entry.id), [restored.projectId]);
    assert.equal(list[0].hasVideo, true);
    const screen = reopened.load("app/index.tsx").default;
    reopened.render(screen); reopened.focus(); await tick();
    await find(reopened.render(screen), cardButton("打开项目", title)).props.onPress();
    const opened = reopened.actions.find(a => a.type === "RESTORE_PROJECT_DATA").payload;
    assert.equal(opened.projectId, restored.projectId);
    assert.deepEqual(opened.formations, []);
    assert.equal(opened.videoInfo, null);
    assert.equal(opened.videoError.code, "VIDEO_MISSING");
    assert.deepEqual(opened.videoMetadata, { duration, format: "mov", width: 1920, height: 1080, requiresRelink: true });
  });
}

test("只有待重新关联视频的 .dance 写盘失败时可留在当前作品并重试", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  h.importJSON = h.storage.exportProjectJSON(recognized("original", "未命名编舞", [], null), editorState());
  assert.equal(await h.render(hook).importProjectFromUri("file:///Inbox/draft.dance"), true);
  const restored = choreographyReducer(initialChoreographyState, h.actions.find(a => a.type === "RESTORE_PROJECT_DATA"));
  h.state = restored;
  const disk = h.stubs["@react-native-async-storage/async-storage"];
  const write = disk.setItem;
  disk.setItem = async () => { disk.setItem = write; throw new Error("disk full"); };
  const leaving = h.render(hook).confirmProjectChange();
  await tick();
  const cancel = h.alerts.at(-1)?.[2]?.find(button => button.style === "cancel");
  assert.ok(cancel, "未保存时必须允许取消离开");
  cancel.onPress();
  assert.equal(await leaving, false);
  assert.deepEqual(await h.storage.getProjectList(), []);
  assert.equal(await h.render(hook).confirmProjectChange(), true);
  assert.deepEqual((await h.storage.getProjectList()).map(entry => entry.id), [restored.projectId]);
});

test("本机仅视频作品丢失媒体后改回默认名，离开会保存新名字和原路径", async (t) => {
  const home = harness();
  t.after(() => home.unmount());
  const source = recognized("local", "排练", [], null);
  const mediaPath = "choreostage-media/video-7.mov";
  source.videoInfo = { ...VIDEO_48, mediaPath };
  await home.storage.saveProject(source, editorState());
  const screen = home.load("app/index.tsx").default;
  home.render(screen); home.focus(); await tick();
  await find(home.render(screen), cardButton("打开项目", "排练")).props.onPress();
  const open = home.actions.find(action => action.type === "RESTORE_PROJECT_DATA");
  assert.equal(open.payload.videoInfo, null);
  assert.equal(open.payload.videoError.code, "VIDEO_MISSING");
  assert.equal(open.payload.videoMetadata.requiresRelink, false, "上次存盘时视频还在");

  const editor = harness(home.disk);
  t.after(() => editor.unmount());
  const { choreographyReducer, initialChoreographyState } = editor.load("src/state/ChoreographyContext.tsx");
  const loaded = choreographyReducer(initialChoreographyState, open);
  editor.state = choreographyReducer(loaded, { type: "RENAME_PROJECT", payload: "未命名编舞 2" });
  const hook = editor.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  assert.equal(await editor.render(hook).confirmProjectChange(), true);
  const reopened = harness(editor.disk);
  const file = await reopened.storage.loadProject("local");
  assert.equal(file.project.title, "未命名编舞 2");
  assert.equal(file.video.mediaPath, mediaPath);
  assert.equal(file.video.requiresRelink, true);
  assert.deepEqual((await reopened.storage.getProjectList()).map(p => p.id), ["local"]);
});

test("本机仅视频作品待重连时仍排除空白、模拟视频和损坏的描述", () => {
  const { hasProjectContent } = harness().load("src/state/projectDraft.ts");
  const missing = { ...projectState("empty", "未命名编舞"), videoStatus: "error", videoError: { code: "VIDEO_MISSING" } };
  const video = { duration: 0, format: "mov", mediaPath: "choreostage-media/video-1.mov" };
  assert.equal(hasProjectContent({ ...missing, videoMetadata: video }), true);
  assert.equal(hasProjectContent({ ...missing, videoMetadata: { duration: 48, format: "mov", uri: "file:///old.mov" } }), true);
  assert.equal(hasProjectContent({ ...missing, videoMetadata: video, videoInfo: { uri: "mock://demo" } }), false);
  for (const videoMetadata of [null, {}, { ...video, duration: -1 }, { ...video, duration: "48" }, { ...video, format: " " },
    { ...video, mediaPath: 42 }, { ...video, mediaPath: "../wrong.mov" }, { duration: 48, format: "mov", uri: "mock://demo" }]) {
    assert.equal(hasProjectContent({ ...missing, videoMetadata }), false, JSON.stringify(videoMetadata));
  }
});

test("文件仅有坏视频描述时不报导入成功，原作品不变，零时长和有站位的文件仍能导入", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  let resets = 0;
  const load = (video, formations = []) => {
    h.importJSON = JSON.stringify({ version: 1, project: { title: "未命名编舞" }, video, formations });
    return h.render(() => hook({ beforeProjectRestore: () => { resets++; } })).importProject();
  };
  for (const video of [{}, { duration: -1, format: "mp4" }, { duration: 42, format: " " },
    { duration: "48", format: "mov" }, { duration: { toString: null }, format: "mov" }]) {
    assert.equal(await load(video), false);
    assert.equal(h.alerts.at(-1)[0], "导入失败");
    assert.match(h.alerts.at(-1)[1], /视频/);
    assert.equal(resets, 0);
    assert.deepEqual(h.actions, []);
    assert.deepEqual(h.editorActions, []);
  }
  assert.equal(await load({ duration: 0, format: "mov" }), true);
  assert.equal(await load({}, [formation("A", 0)]), true);
  assert.equal(await load({ duration: { toString: null }, format: "mov" }, [formation("A", 0)]), true);
  assert.equal(h.actions.at(-1).payload.videoMetadata.duration, undefined);
  assert.equal(resets, 3);
});

test("空白或损坏的视频描述不会单独创建作品", () => {
  const h = harness();
  const { hasProjectContent } = h.load("src/state/projectDraft.ts");
  const empty = projectState("empty", "未命名编舞");
  for (const videoMetadata of [null, {}, { requiresRelink: true }, { requiresRelink: true, duration: -1, format: "mov" },
    { requiresRelink: true, duration: "48", format: "mov" }, { requiresRelink: true, duration: 0, format: " " }]) {
    assert.equal(hasProjectContent({ ...empty, videoMetadata }), false);
  }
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

// 手工创建要等作品列表读完才能给新作排号。让首页的首次读取停在存储边界。
function waitingHome(t, state = projectState()) {
  const h = harness();
  t.after(() => h.unmount());
  h.state = state;
  const gate = deferred();
  const storage = h.stubs["@react-native-async-storage/async-storage"];
  const read = storage.getItem;
  storage.getItem = async (key) => { await gate.promise; return read(key); };
  let picks = 0;
  h.stubs.useVideoPicker.useVideoPicker = () => ({ isRealPickerAvailable: true, isLoading: false,
    pickVideo: async () => { picks += 1; return { status: "success", videoInfo: VIDEO_48 }; } });
  const screen = h.load("app/index.tsx").default;
  const render = () => h.render(screen);
  render(); h.focus();
  const button = (label) => find(render(), (node) => node.props?.accessibilityLabel === label).props;
  return { h, render, button, release: gate.resolve, get picks() { return picks; } };
}

test("home entry: waiting for a manual title blocks the picker and creates just one work", async (t) => {
  const { h, button, release } = waitingHome(t);
  const pending = button("手工创建项目").onPress();
  await tick();
  assert.deepEqual(h.routes, []);
  for (const label of ["打开 .dance 项目文件", "手工创建项目", "打开群舞队形示例项目", "打开设置", "导入舞蹈视频并创建项目"]) {
    assert.equal(button(label).disabled, true, label);
  }
  release();
  await pending;
  assert.deepEqual(h.routes, ["/editor"]);
  assert.equal(h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA").length, 1);
  assert.equal(button("打开 .dance 项目文件").disabled, false);
});

test("home entry: a file picker already opened before the next render supersedes the waiting manual title", async (t) => {
  const { h, button, release } = waitingHome(t);
  const pick = deferred();
  h.stubs["expo-document-picker"].getDocumentAsync = () => pick.promise;
  h.importJSON = JSON.stringify({ version: "0.1.0", project: { title: "另选的作品" }, formations: [formation("chosen", 1)] });
  const open = button("打开 .dance 项目文件").onPress;
  const manual = button("手工创建项目").onPress();
  const importing = open();
  await tick();
  release();
  await manual;
  assert.deepEqual(h.routes, [], "不能在选文件期间跳到手工项目");
  pick.resolve({ canceled: false, assets: [{ uri: "chosen.dance" }] });
  await importing;
  assert.deepEqual(h.routes, ["/editor"]);
  assert.deepEqual(h.actions.filter((a) => a.type === "RESTORE_PROJECT_DATA").map((a) => a.payload.project.title), ["另选的作品"]);
});

test("home entry: a manual title cannot replace a reopened or newly edited draft", async (t) => {
  for (const change of ["edit", "reopen"]) {
    const state = projectState();
    const { h, button, render, release } = waitingHome(t, state);
    const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
    const pending = button("手工创建项目").onPress();
    await tick();
    h.state = choreographyReducer(state, change === "edit" ? { type: "RENAME_PROJECT", payload: "刚改过" } :
      { type: "RESTORE_PROJECT_DATA", payload: { ...state, project: state.choreography, formations: [], isSaved: true } });
    render(); release(); await pending;
    assert.deepEqual(h.actions, [], change);
    assert.deepEqual(h.routes, [], change);
  }
});

test("home entry: leaving before the title or file returns cannot launch a picker or restore a work", async (t) => {
  for (const label of ["导入舞蹈视频并创建项目", "打开 .dance 项目文件"]) {
    const page = waitingHome(t);
    const { h } = page;
    const pick = deferred();
    h.stubs["expo-document-picker"].getDocumentAsync = () => pick.promise;
    h.importJSON = JSON.stringify({ version: "0.1.0", project: { title: "过期文件" }, formations: [formation("old", 1)] });
    const pending = page.button(label).onPress();
    await tick();
    h.blur(); page.release(); pick.resolve({ canceled: false, assets: [{ uri: "late.dance" }] });
    await pending;
    assert.equal(page.picks, 0);
    assert.deepEqual(h.actions, []);
    assert.deepEqual(h.routes, []);
  }
});

test("home entry: opening a work detects a change of review source without reading every frame", async (t) => {
  const h = harness();
  t.after(() => h.unmount());
  const state = projectState();
  let reads = 0;
  state.analysisPreview = { ...analysis("preview"), get frames() { reads += 1; return []; } };
  h.state = state;
  await h.storage.saveProject(projectState("b", "旧作"), editorState());
  const screen = h.load("app/index.tsx").default;
  h.render(screen); h.focus(); await tick();
  const gate = deferred();
  const storage = h.stubs["@react-native-async-storage/async-storage"];
  const read = storage.getItem;
  storage.getItem = async (key) => { await gate.promise; return read(key); };
  const open = () => find(h.render(screen), cardButton("打开项目", "旧作")).props.onPress();
  const pending = open();
  await tick();
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  const changed = choreographyReducer(state, { type: "SET_REVIEW_SOURCE", payload: "preview" });
  h.state = changed;
  h.render(screen); gate.resolve(); await pending;
  assert.deepEqual(h.routes, []);
  assert.deepEqual(h.actions, []);
  assert.equal(reads, 0);
  // 上次选择已经存好，下面只看跨项目检查会不会把原稿的帧重读一遍。
  h.state = choreographyReducer(changed, { type: "MARK_PROJECT_SAVED", payload: {
    projectId: changed.projectId, sourceRevision: changed.sourceRevision, revision: changed.revision,
  } });
  await open();
  assert.deepEqual(h.routes, ["/editor"]);
  assert.equal(reads, 0);
});

test("home entry: video checks versions without reading frames and still guards older unversioned drafts", async (t) => {
  for (const legacy of [false, true]) {
    const state = projectState();
    let reads = 0;
    state.autoAnalysis = { ...analysis("applied"), get frames() { reads += 1; return []; } };
    if (legacy) { delete state.revision; delete state.savedRevision; }
    const page = waitingHome(t, state);
    if (legacy) state.savedDraftFingerprint = page.h.load("src/state/projectDraft.ts").projectDraftFingerprint(state);
    const pending = page.button("导入舞蹈视频并创建项目").onPress();
    await tick();
    if (legacy) state.choreography.title = "旧草稿的新名字";
    page.render(); page.release(); await pending;
    assert.equal(page.picks, legacy ? 0 : 1);
    assert.deepEqual(page.h.routes, legacy ? [] : ["/editor"]);
    if (!legacy) assert.equal(reads, 0);
  }
});

for (const field of ["reviewSource", "replacedWork"]) {
  test(`home entry: legacy drafts retain a newer ${field} while the title is pending`, async (t) => {
    const state = projectState();
    delete state.revision;
    delete state.savedRevision;
    state.analysisPreview = analysis("preview");
    state.reviewSource = "current";
    const page = waitingHome(t, state);
    state.savedDraftFingerprint = page.h.load("src/state/projectDraft.ts").projectDraftFingerprint(state);
    const pending = page.button("手工创建项目").onPress();
    await tick();
    if (field === "reviewSource") state.reviewSource = "preview";
    else state.replacedWork = { formations: [formation("old", 2)], autoAnalysis: null, formationTransitions: [] };
    page.render();
    page.release();
    await pending;
    assert.deepEqual(page.h.routes, []);
    assert.deepEqual(page.h.actions, []);
  });
}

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
