import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const sourceRoot = process.env.CHOREO_SOURCE_ROOT ?? process.cwd();
let harnessSource = readFileSync(path.join(sourceRoot, "tests/projectLifecycle.test.mjs"), "utf8")
  .replace('import test from "node:test";', 'const test = () => {};')
  .replace('createRequire(import.meta.url)', `createRequire(${JSON.stringify(pathToFileURL(path.join(sourceRoot, "package.json")).href)})`)
  .replace('const filename = path.resolve(file);', `const filename = path.resolve(${JSON.stringify(sourceRoot)}, file);`);
harnessSource += "\nexport { harness, projectState, editorState, formation, find, deferred, tick };\n";
const { harness, projectState, editorState, formation, find, deferred, tick } = await import(`data:text/javascript;base64,${Buffer.from(harnessSource).toString("base64")}`);

function dirtyState() {
  const state = projectState();
  state.revision = 1;
  state.savedRevision = null;
  state.choreography.formations = [formation("f1", 0)];
  state.choreography.formations[0].dancers[0].x = 99;
  return state;
}

function choice(h, text) {
  const button = h.alerts.at(-1)?.[2]?.find((item) => item.text === text);
  assert.ok(button, `Expected visible choice: ${text}`);
  return button.onPress?.();
}

async function home(h) {
  const component = h.load("app/index.tsx").default;
  h.render(component); h.focus(); await tick();
  return h.render(component);
}

// 项目始终自动保存：离开当前项目前先把最后的改动存上，存上了就直接继续，不再弹窗。
// 只有存不上时才问「取消 / 不保存继续 / 保存并继续（重试）」。
async function waitFor(predicate, label) {
  for (let i = 0; i < 200 && !predicate(); i += 1) await tick();
  assert.ok(predicate(), label);
}
function failNextWrite(h) {
  const write = h.gateNextWrite();
  write.reject(new Error("disk full"));
  write.promise.catch(() => {});
  return write;
}
const restores = (h) => h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA").length;

test("opening a project removed in another visible web page refreshes recent projects without switching drafts", async t => {
  const prior = process.env.EXPO_OS;
  process.env.EXPO_OS = "web";
  t.after(() => { if (prior === undefined) delete process.env.EXPO_OS; else process.env.EXPO_OS = prior; });
  const h = harness(), peer = harness();
  const key = "@react-native-async-storage/async-storage";
  Object.assign(peer.stubs[key], h.stubs[key]);
  await peer.storage.saveProject(projectState("old", "Old"), editorState());
  const screen = h.load("app/index.tsx").default;
  const card = title => find(h.render(screen), node => node.props?.accessibilityLabel?.startsWith("打开项目 " + title + "，"));
  await home(h);
  await waitFor(() => card("Old"), "the original card is visible");

  await peer.storage.deleteProject("old", (await peer.storage.getProjectList())[0]);
  await peer.storage.saveProject(projectState("new", "New"), editorState());
  const before = h.disk;
  await card("Old").props.onPress();
  assert.equal(h.alerts.at(-1)?.[1], "未找到项目");
  await waitFor(() => !card("Old") && card("New"), "a missing project triggers a fresh list, including the other page's new work");
  assert.equal(h.disk, before);
  assert.equal(restores(h), 0);
  assert.deepEqual(h.routes, []);
  await card("New").props.onPress();
  assert.equal(restores(h), 1);
  assert.deepEqual(h.routes, ["/editor"]);
});

test("a read error keeps the saved card available for retry", async () => {
  const h = harness();
  await h.storage.saveProject(projectState(), editorState());
  const before = h.disk;
  const screen = h.load("app/index.tsx").default;
  const open = () => find(h.render(screen), node => node.props?.accessibilityLabel?.startsWith("打开项目 First project，"));
  await home(h);
  h.failNextRead(new Error("temporary read failure"));
  await open().props.onPress();
  assert.equal(h.alerts.at(-1)?.[0], "项目读取失败");
  assert.equal(restores(h), 0);
  assert.deepEqual(h.routes, []);
  assert.equal(h.disk, before);
  await open().props.onPress();
  assert.equal(restores(h), 1);
  assert.deepEqual(h.routes, ["/editor"]);
});

test("F01 reopening a saved project first saves the current draft, without asking", async () => {
  const h = harness();
  const original = dirtyState(); original.choreography.formations[0].dancers[0].x = 20;
  await h.storage.saveProject(original, editorState());
  h.state = dirtyState();
  const tree = await home(h);
  await find(tree, (node) => node.props?.accessibilityLabel?.startsWith("打开项目 First project，")).props.onPress();
  assert.equal(h.alerts.length, 0, "a successful save needs no confirmation");
  assert.equal(restores(h), 1);
  assert.notEqual(h.disk, null);
});

for (const label of ["手工创建项目", "打开群舞队形示例项目", "导入舞蹈视频并创建项目"]) {
  test(`F01 ${label} asks only when the draft cannot be saved, and cancel performs no picker or restore`, async () => {
    const h = harness(); h.state = dirtyState();
    let pickerCalls = 0;
    h.stubs.useVideoPicker.useVideoPicker = () => ({ isRealPickerAvailable: true, isLoading: false,
      pickVideo: async () => { pickerCalls += 1; return { status: "cancelled" }; } });
    const tree = await home(h);
    failNextWrite(h);
    const pending = find(tree, (node) => node.props?.accessibilityLabel === label).props.onPress();
    await waitFor(() => h.alerts.length > 0, "a failed save must ask before replacing the draft");
    assert.equal(h.alerts.at(-1)[0], "未能保存");
    assert.equal(restores(h), 0);
    choice(h, "取消"); await pending;
    assert.equal(pickerCalls, 0);
    assert.equal(h.routes.length, 0);
  });
}

test("F01 a failed save prevents new project creation and preserves the dirty data", async () => {
  const h = harness(); h.state = dirtyState();
  const tree = await home(h);
  failNextWrite(h);
  const pending = find(tree, (node) => node.props?.accessibilityLabel === "手工创建项目").props.onPress();
  await waitFor(() => h.alerts.length > 0, "the failed automatic save must be visible");
  const retry = h.gateNextWrite();
  choice(h, "保存并继续"); await tick(); retry.reject(new Error("disk full"));
  await pending; await tick();
  assert.equal(restores(h), 0);
  assert.equal(h.routes.length, 0);
  assert.equal(h.disk, null);
  // 2026-12-23 盲审：只说「项目保存失败」，不说原因也不说怎么办。认得出是空间不够就明说，并说明修改还在。
  const failure = h.alerts.find((alert) => alert[0] === "保存失败");
  assert.match(failure[1], /存储空间不够/);
  assert.match(failure[1], /修改还在/);
});

test("F01 after a failed save, discard explicitly permits replacement and a retry saves the draft first", async () => {
  for (const decision of ["不保存继续", "保存并继续"]) {
    const h = harness(); h.state = dirtyState();
    const tree = await home(h);
    failNextWrite(h);
    const pending = find(tree, (node) => node.props?.accessibilityLabel === "手工创建项目").props.onPress();
    await waitFor(() => h.alerts.length > 0, "dialog after failed save");
    choice(h, decision); await pending; await tick();
    assert.equal(restores(h), 1);
    if (decision === "保存并继续") {
      const saved = await h.storage.loadProject("project-a");
      assert.equal(saved.formations[0].dancers[0].x, 99);
    } else {
      assert.equal(h.disk, null);
    }
  }
});

test("F01 .dance import saves the draft before opening the picker; a failed save can cancel it", async () => {
  const h = harness(); h.state = dirtyState();
  let calls = 0;
  h.stubs["expo-document-picker"].getDocumentAsync = async () => { calls += 1; return { canceled: true }; };
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  failNextWrite(h);
  const pending = h.render(hook).importProject();
  await waitFor(() => h.alerts.length > 0, "dialog after failed save");
  assert.equal(calls, 0); choice(h, "取消"); await pending;
  assert.equal(calls, 0);
});

for (const lifecycle of ["switch", "unmount", "cancel", "new-request"]) {
  test(`F02 a late import is ignored after ${lifecycle}`, async () => {
    const h = harness();
    const read = deferred();
    let reads = 0;
    const older = h.storage.exportProjectJSON(projectState("older", "Older import"), editorState());
    const newer = h.storage.exportProjectJSON(projectState("newer", "Newer import"), editorState());
    h.stubs["expo-file-system"].File = class { async text() { return ++reads === 1 ? read.promise : newer; } };
    const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
    const actions = h.render(hook);
    const pending = actions.importProject(); await tick();
    if (lifecycle === "switch") { h.state = projectState("other", "Other project"); h.render(hook); }
    if (lifecycle === "unmount") h.unmount();
    if (lifecycle === "cancel") {
      assert.equal(typeof actions.cancelPendingImport, "function");
      actions.cancelPendingImport();
    }
    if (lifecycle === "new-request") await actions.importProject();
    read.resolve(older); await pending;
    const restores = h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA");
    assert.deepEqual(restores.map((action) => action.payload.project.title), lifecycle === "new-request" ? ["Newer import"] : []);
    // 2026-11-28（设计稿 M-10）：不带视频的作品导入后直接打开，不再弹"请重新选择原视频"。
    assert.equal(h.alerts.length, 0);
  });
}

test("F02 a picker result cannot start a read after project switch", async () => {
  const h = harness(); const picker = deferred(); let reads = 0;
  h.stubs["expo-document-picker"].getDocumentAsync = () => picker.promise;
  h.stubs["expo-file-system"].File = class { async text() { reads += 1; return h.importJSON; } };
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const pending = h.render(hook).importProject(); await tick();
  h.state = projectState("other"); h.render(hook);
  picker.resolve({ canceled: false, assets: [{ uri: "old.dance" }] }); await pending;
  assert.equal(reads, 0); assert.equal(h.alerts.length, 0);
});

test("F04 missing video metadata survives import save and local reopen with relink error", async () => {
  const h = harness(); const original = projectState();
  original.videoInfo = { uri: "file:///video.mov", mediaPath: "choreostage-media/video-1.mov", duration: 120,
    format: "mov", selectedAt: 1, fileSize: 512, width: 1920, height: 1080 };
  original.choreography.formations = [formation("f1", 50)];
  h.importJSON = h.storage.exportProjectJSON(original, editorState());
  await h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions).importProject();
  const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const restored = h.actions.reduce(choreographyReducer, initialChoreographyState);
  assert.equal(restored.videoInfo, null); assert.equal(restored.videoStatus, "error");
  await h.storage.saveProject(restored, editorState());
  const file = await h.storage.loadProject(restored.projectId);
  assert.deepEqual(file.video, JSON.parse(h.importJSON).video);
  const next = harness(h.disk);
  await find(await home(next), (node) => node.props?.accessibilityLabel?.startsWith("打开项目 First project，")).props.onPress();
  const reopened = next.actions.find((action) => action.type === "RESTORE_PROJECT_DATA");
  assert.equal(reopened.payload.videoStatus, "error");
  assert.equal(reopened.payload.videoMetadata.duration, 120);
  assert.equal(reopened.payload.videoError.code, "VIDEO_MISSING");
  assert.equal(file.formations[0].videoTime, 50);
});

test("F01 saved draft baseline survives hook remount and playback does not dirty it", async () => {
  const h = harness(); h.state = dirtyState();
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  assert.equal(await h.render(hook).save(), true);
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  const saved = h.actions.reduce(choreographyReducer, dirtyState());
  h.unmount();
  const next = harness(); next.state = saved;
  const playedEditor = { ...editorState(), currentTime: 117, isPlaying: false };
  next.stubs.useEditor.useEditor = () => ({ state: playedEditor, dispatch() {} });
  next.stubs.useEditor.useEditorStateRef = () => ({ current: playedEditor });
  const actions = next.render(next.load("src/hooks/useProjectFileActions.ts").useProjectFileActions);
  assert.equal(actions.hasUnsavedChanges, false);
  assert.equal(await actions.confirmProjectChange(), true);
  assert.equal(next.alerts.length, 0);
  const edited = choreographyReducer(saved, {
    type: "UPDATE_FORMATION_DANCERS",
    payload: {
      formationId: saved.choreography.formations[0].formationId,
      dancers: saved.choreography.formations[0].dancers.map((d, i) => (i === 0 ? { ...d, x: 75 } : d)),
    },
  });
  next.state = edited;
  assert.equal(next.render(next.load("src/hooks/useProjectFileActions.ts").useProjectFileActions).hasUnsavedChanges, true);
});

test("F01 edits while saving remain dirty rather than marking a newer snapshot saved", async () => {
  const h = harness(); h.state = dirtyState();
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const gate = h.gateNextWrite(); const pending = h.render(hook).save(); await tick();
  const newer = choreographyReducer(dirtyState(), {
    type: "UPDATE_FORMATION_DANCERS",
    payload: {
      formationId: "f1",
      dancers: dirtyState().choreography.formations[0].dancers.map((d, i) => (i === 0 ? { ...d, x: 75 } : d)),
    },
  });
  h.state = newer; h.render(hook); gate.resolve();
  assert.equal(await pending, true);
  h.state = h.actions.reduce(choreographyReducer, newer);
  assert.equal(h.render(hook).hasUnsavedChanges, true);
  assert.equal((await h.storage.loadProject("project-a")).formations[0].dancers[0].x, 99);
});

test("F01 saving before new video selection survives the save acknowledgement render", async () => {
  const h = harness(); h.state = dirtyState(); const picker = deferred();
  h.stubs.useVideoPicker.useVideoPicker = () => ({ isRealPickerAvailable: true, isLoading: false, pickVideo: () => picker.promise });
  const component = h.load("app/index.tsx").default;
  const pending = find(await home(h), (node) => node.props?.accessibilityLabel === "导入舞蹈视频并创建项目").props.onPress();
  await waitFor(() => h.disk !== null, "the draft is saved automatically before picking a new video");
  assert.equal(h.alerts.length, 0);
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  h.state = h.actions.reduce(choreographyReducer, dirtyState()); h.render(component);
  picker.resolve({ status: "success", videoInfo: { uri: "file:///new.mov", duration: 5, format: "mov", selectedAt: 1 } });
  await pending;
  assert.equal(restores(h), 1);
  assert.equal((await h.storage.loadProject("project-a")).formations[0].dancers[0].x, 99);
});

test("F02 editing the active project while import reads prevents an unapproved overwrite", async () => {
  const h = harness(); const gate = deferred();
  h.stubs["expo-file-system"].File = class { async text() { return gate.promise; } };
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const pending = h.render(hook).importProject(); await tick();
  h.state = dirtyState(); h.render(hook);
  gate.resolve(h.storage.exportProjectJSON(projectState("older"), editorState())); await pending;
  assert.equal(h.actions.filter((action) => action.type === "RESTORE_PROJECT_DATA").length, 0);
  assert.equal(h.alerts.length, 0);
});

test("F04 local missing references remain intact while portable exports redact local references", () => {
  const h = harness();
  const { projectFileToRestoreData } = h.load("src/services/projectRestore.ts");
  const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const video = { uri: "file:///private/old.mov", mediaPath: "choreostage-media/video-1.mov", duration: 120, format: "mov", width: 1920, selectedAt: "2026-01-01T00:00:00.000Z" };
  const restored = projectFileToRestoreData({ project: { title: "Missing", bpm: 120, timeSignature: "4/4", dancerCount: 0 }, video },
    { projectId: "local", videoInfo: null, videoStatus: "error" });
  const state = choreographyReducer(initialChoreographyState, { type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  const local = h.storage.stateToProjectFile(state, editorState());
  assert.deepEqual(local.video, { ...video, requiresRelink: true });
  const portable = JSON.parse(h.storage.exportProjectJSON(state, editorState()));
  assert.equal(portable.video.duration, 120);
  assert.equal(portable.video.uri, undefined); assert.equal(portable.video.mediaPath, undefined);
  assert.equal(portable.video.requiresRelink, true);
});

test("small hand placements survive local and portable copies without changing either set of recognised coordinates", async () => {
  const h = harness();
  const { choreographyReducer: reduce, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const { projectFileToRestoreData } = h.load("src/services/projectRestore.ts");
  const { formationsForView, handPlacedFormations } = h.load("src/cv/viewOptions.ts");
  const card = { ...formation("a", 2), isAIGenerated: true, isManuallyEdited: false };
  card.rawDancers = card.dancers.map(d => ({ ...d, x: d.x + 5 }));
  const run = { applicationStatus: "preview", expectedPeople: 2, formations: [card], formationTransitions: [],
    segments: [{ linkedFormationId: "a", dancers: card.dancers }], frames: [] };
  const state = reduce(projectState(), { type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: run, replaceExisting: true });
  const moved = reduce(state, { type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "a",
    dancers: card.dancers.map(d => d.id === 1 ? { ...d, x: 20.01 } : d) } });
  const named = reduce(moved, { type: "RENAME_DANCER", payload: { dancerId: 1, name: "蓝" } });
  await h.storage.saveProject(named, editorState());
  const restore = file => reduce(initialChoreographyState, { type: "RESTORE_PROJECT_DATA",
    payload: projectFileToRestoreData(file, { videoInfo: null, videoStatus: "none" }).choreography });
  const local = restore(await h.storage.loadProject(named.projectId));
  const json = h.storage.exportProjectJSON(local, editorState());
  const portable = restore(h.storage.importProjectJSON(json, "external"));
  for (const copy of [local, portable]) {
    const cards = copy.choreography.formations;
    const found = copy.autoAnalysis.formations;
    const shown = formationsForView(cards, true, handPlacedFormations(cards, found))[0];
    assert.deepEqual([found[0].dancers[0].x, cards[0].rawDancers[0].x, cards[0].dancers[0].x], [20, 25, 20.01]);
    assert.deepEqual([shown.dancers[0].x, shown.dancers[0].name], [20.01, "蓝"]);
  }
  const malformed = JSON.parse(json);
  malformed.formations[0].positionEdited = "true";
  const rejected = h.storage.importProjectJSON(JSON.stringify(malformed), "external");
  assert.equal(rejected.formations[0].positionEdited, undefined);
});

test("sharing after dancer removal, replacement or renaming leaves former names on the device", async () => {
  const h = harness();
  const { choreographyReducer: reduce, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const { projectFileToRestoreData } = h.load("src/services/projectRestore.ts");
  const { refitWithVacancies } = h.load("src/cv/vacatedSpots.ts");
  const { formationsForView, handPlacedFormations } = h.load("src/cv/viewOptions.ts");
  const run = () => {
    const card = { ...formation("a", 2, 4), isAIGenerated: true, isManuallyEdited: false };
    card.rawDancers = card.dancers.map(d => ({ ...d, x: d.x + 1 }));
    return { applicationStatus: "preview", expectedPeople: 4, formations: [card], formationTransitions: [],
      segments: [{ linkedFormationId: "a", dancers: card.dancers }], frames: [] };
  };
  const apply = state => reduce(state, { type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: run(), replaceExisting: true });
  const rename = (state, name) => reduce(state, { type: "RENAME_DANCER", payload: { dancerId: 1, name } });
  const edit = (state, change) => reduce(state, { type: "REFIT_FORMATIONS",
    payload: refitWithVacancies(state.choreography.formations, "a", "all", change) });
  const named = rename(apply(projectState()), "旧名");
  const removed = edit(named, { kind: "remove", ids: [1] });
  const replaced = edit(removed, { kind: "add", dancer: { id: 1, name: "1" } });
  // 旧档没有逐帧证据，只有用户明确指定同号时才把旧名带到新分析里。
  const waiting = reduce(named, { type: "SET_AUTO_FORMATION_ANALYSIS", payload: run() });
  const adopted = reduce(waiting, { type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: waiting.analysisPreview,
    expectedPreview: waiting.analysisPreview, replaceExisting: true, carryByNumber: true });
  assert.equal(adopted.autoAnalysis.segments[0].dancers[0].name, "旧名");
  const first = people => people.find(d => d.id === 1)?.name;
  for (const [state, expected] of [[removed, undefined], [replaced, "1"], [rename(adopted, "现名"), "现名"], [rename(adopted, ""), "1"]]) {
    await h.storage.saveProject(state, editorState());
    const restore = file => reduce(initialChoreographyState, { type: "RESTORE_PROJECT_DATA",
      payload: projectFileToRestoreData(file, { videoInfo: null, videoStatus: "none" }).choreography });
    const opened = restore(await h.storage.loadProject(state.projectId));
    const before = structuredClone(opened);
    const json = h.storage.exportProjectJSON(opened, editorState());
    assert.deepEqual(opened, before);
    assert.ok(h.storage.serializeProjectRecord(opened, editorState()).json.includes("旧名"));
    assert.equal(json.includes("旧名"), false);
    const copy = h.storage.importProjectJSON(json, "external");
    const placed = handPlacedFormations(copy.formations, copy.autoAnalysis.formations);
    assert.equal(first(copy.formations[0].dancers), expected);
    assert.equal(first(formationsForView(copy.formations, true, placed)[0].dancers), expected);
    assert.equal(copy.formations[0].rawDancers[0].x, 21);
    assert.equal(h.storage.exportProjectJSON(restore(copy), editorState()).includes("旧名"), false);
  }
});

test("portable names stay local to each card and independent preview, including legacy previews", () => {
  const h = harness();
  const cards = (a, b) => [a, b].map((name, i) => {
    const card = formation(String(i), i * 4);
    card.dancers[0].name = name;
    card.dancers.push({ id: -1 - i, name: "?", x: 88, y: 38, unidentified: true });
    card.rawDancers = card.dancers.map(d => ({ ...d, x: d.x + 1 }));
    return card;
  });
  const run = (formations, applicationStatus) => ({ formations, applicationStatus, frames: [],
    segments: [...formations.map(f => ({ linkedFormationId: f.formationId, dancers: f.dancers })),
      { linkedFormationId: "old", startTime: 9, endTime: 13 }] });
  const state = projectState();
  const current = cards("开场甲", "结尾乙");
  const preview = run(cards("预览甲", "预览乙"), "preview");
  state.choreography.formations = current;
  state.autoAnalysis = run([...current].reverse(), "applied");
  state.analysisPreview = preview;
  for (const draft of [state, { ...state, autoAnalysis: preview, analysisPreview: null }]) {
    const shared = JSON.parse(h.storage.exportProjectJSON(draft, editorState()));
    assert.deepEqual(shared.formations, current);
    assert.deepEqual(shared.analysisPreview.formations, preview.formations);
    assert.deepEqual(shared.analysisPreview.segments, preview.segments);
    if (draft === state) {
      assert.deepEqual(shared.autoAnalysis.formations, state.autoAnalysis.formations);
      assert.deepEqual(shared.autoAnalysis.segments, state.autoAnalysis.segments);
    }
  }
});

test("F01 metadata-only imports are unsaved while a pristine launch remains clean", async () => {
  const h = harness();
  const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
  const { projectFileToRestoreData } = h.load("src/services/projectRestore.ts");
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  h.state = initialChoreographyState;
  assert.equal(h.render(hook).hasUnsavedChanges, false);
  const restored = projectFileToRestoreData({
    project: { title: "Imported empty choreography", bpm: 90, timeSignature: "3/4", dancerCount: 0 },
    editor: { ...editorState(), lastBeat: 32, lastSegment: "Stage", beatMarkers: [1, 4, 8],
      confirmedIds: [2], correctionPointsMap: {}, correctedPathsMap: {} },
  }, { videoInfo: null, videoStatus: "none" });
  const imported = choreographyReducer(initialChoreographyState, { type: "RESTORE_PROJECT_DATA", payload: restored.choreography });
  h.state = imported;
  assert.equal(h.render(hook).hasUnsavedChanges, true);
  failNextWrite(h);
  const pending = h.render(hook).confirmProjectChange();
  await waitFor(() => h.alerts.length > 0, "dialog after failed save");
  choice(h, "取消"); assert.equal(await pending, false);
  assert.equal(imported.choreography.title, "Imported empty choreography");
  assert.equal(await h.render(hook).save(), true);
  const saved = h.actions.reduce(choreographyReducer, imported);
  h.state = saved;
  assert.equal(h.render(hook).hasUnsavedChanges, false);
  h.state = choreographyReducer(saved, { type: "RENAME_PROJECT", payload: "Edited title" });
  assert.equal(h.render(hook).hasUnsavedChanges, true, "title alone is an edit");
});

// KW-2：存盘期间又来一次保存 / 返回，不能把「存上了」说成「未能保存」；同一个修订号只写一次盘。
const recordWrites = (h) => {
  const storage = h.stubs["@react-native-async-storage/async-storage"];
  const setItem = storage.setItem; const keys = [];
  storage.setItem = async (key, value) => { if (key.startsWith("choreostage.project.")) keys.push(key); return setItem(key, value); };
  return keys;
};

test("KW-2 two overlapping leave confirmations with a working disk give no alert and share one write", async () => {
  const h = harness(); h.state = dirtyState();
  const writes = recordWrites(h);
  const actions = h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions);
  const gate = h.gateNextWrite();
  const first = actions.confirmProjectChange(); await tick();
  const second = actions.confirmProjectChange(); await tick();
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(h.alerts.length, 0, "a save that reached the disk is never reported as a failure");
  assert.equal(writes.length, 1, "the same revision is written once");
  assert.equal(h.actions.filter((action) => action.type === "MARK_PROJECT_SAVED").length, 1);
  assert.equal((await h.storage.loadProject("project-a")).formations[0].dancers[0].x, 99);
});

test("KW-2 two overlapping saves of one revision both report success", async () => {
  const h = harness(); h.state = dirtyState();
  const writes = recordWrites(h);
  const actions = h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions);
  const gate = h.gateNextWrite();
  const first = actions.save({ silent: true }); await tick();
  const second = actions.save({ silent: true }); await tick();
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(writes.length, 1);
  assert.equal(h.alerts.length, 0);
});

test("KW-2 an edit between two saves writes both revisions and neither is reported as failed", async () => {
  const h = harness(); h.state = dirtyState();
  const { choreographyReducer } = h.load("src/state/ChoreographyContext.tsx");
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  const gate = h.gateNextWrite();
  const first = h.render(hook).save({ silent: true }); await tick();
  h.state = choreographyReducer(dirtyState(), { type: "RENAME_PROJECT", payload: "Newer title" });
  const second = h.render(hook).save({ silent: true }); await tick();
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(h.alerts.length, 0);
  assert.equal((await h.storage.loadProject("project-a")).project.title, "Newer title");
  assert.deepEqual(h.actions.filter((action) => action.type === "MARK_PROJECT_SAVED").map((action) => action.payload.revision), [2],
    "only the newest revision is marked saved");
});

test("KW-2 two overlapping leave confirmations with a failing disk ask exactly once", async () => {
  const h = harness(); h.state = dirtyState();
  const actions = h.render(h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions);
  failNextWrite(h);
  const first = actions.confirmProjectChange();
  const second = actions.confirmProjectChange();
  await waitFor(() => h.alerts.length > 0, "the failed save must ask");
  await tick(); await tick();
  assert.equal(h.alerts.length, 1, "one failed save, one question");
  choice(h, "取消");
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
});

// 审查 C-02：找视频（旧项目还要拷贝）之后再核对一次请求还算不算数；打开作品时入口不能连点。
test("opening a saved work re-checks the request after the video is resolved and blocks double taps", () => {
  const source = readFileSync("app/index.tsx", "utf8");
  const body = source.slice(source.indexOf("const loadProjectById"), source.indexOf("const featuredProject"));
  const afterResolve = body.slice(body.indexOf("await resolveProjectVideo("));
  assert.match(afterResolve.slice(0, afterResolve.indexOf("const videoInfo")), /request !== projectRequest\.current/);
  assert.match(source, /const handleLoadProject = async \(id: string\) => \{\s*if \(busy\) return;/);
  // 2026-12-24 走查 A-9：准备视频或正在打开时，别的入口都先不能点（以前还能点，点了刚选的视频被悄悄丢掉）。
  assert.match(source, /const busy = isLoading \|\| starting \|\| opening !== null;/);
  assert.match(source, /const importDisabled = !isRealPickerAvailable \|\| busy;/);
  // 设置、手工创建、.dance、首卡、首卡删除、列表行、列表行删除、示例：八个入口都跟着 busy 停用。
  assert.equal((source.match(/disabled=\{busy\}/g) ?? []).length, 8);
  // 「正在打开」写在被点的那一个上，不再出现在「打开 .dance 文件」按钮上（走查 A-2）。
  assert.match(source, /opening === "file" \? tx\("正在打开…"\) : tx\("打开 \.dance 文件"\)/);
  assert.match(source, /opening === featuredProject\.id \? tx\("正在打开…"\) : projectStatus\(featuredProject\)/);
  assert.match(source, /if \(opening === project\.id\) lines\[lines\.length - 1\] = tx\("正在打开…"\);/);
});
