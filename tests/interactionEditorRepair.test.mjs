import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());

// Reuse the existing React/host adapter, but execute the chosen source tree's
// components, hooks and reducer. Business decisions are never stubbed.
const editorSource = readFileSync(path.join(sourceRoot, "tests/formationEditorGestures.test.mjs"), "utf8");
const editorHarnessSource = editorSource.slice(editorSource.indexOf("function harness("), editorSource.indexOf('test("'))
  .replace("const routes = [];", "const routes = []; const editorActions = [];")
  .replace("useEditor: () => ({ dispatch: () => {} }), useEditorDispatch: () => () => {}", "useEditor: () => ({ dispatch: action => editorActions.push(action) }), useEditorDispatch: () => action => editorActions.push(action)")
  .replace("render, nodes, dispatch, actions, alerts, haptics, routes, geometry, window, listeners,", "render, nodes, dispatch, actions, alerts, haptics, routes, editorActions, geometry, window, listeners,");
const { harness, press, tap } = new Function("require", "assert", "ts", "sourceRoot", "path", "existsSync", "readFileSync",
  `${editorHarnessSource}; return { harness, press, tap };`)(require, assert, ts, sourceRoot, path, existsSync, readFileSync);

const playerSource = readFileSync(path.join(sourceRoot, "tests/videoPlayerLifecycle.test.mjs"), "utf8");
const playerHarnessSource = playerSource.slice(playerSource.indexOf("function harness("), playerSource.indexOf('test("'));
const playerHarness = new Function("require", "assert", "ts", "root", "path", "readFileSync", `${playerHarnessSource}; return harness;`)(require, assert, ts, sourceRoot, path, readFileSync);

function loadModule(relative, extra = "") {
  const module = { exports: {} };
  const output = ts.transpileModule(readFileSync(path.join(sourceRoot, relative), "utf8") + extra, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  new Function("module", "exports", "require", output)(module, module.exports, require);
  return module.exports;
}

function addSecond(h) {
  h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "f2", name: "Second", videoTime: 20,
    dancers: [{ id: 1, name: "1", x: 70, y: 70 }], isManuallyEdited: true, isAIGenerated: false } });
  h.render();
}

test("F05 selecting a formation pauses and seeks its reference time", () => {
  const h = harness({ screen: true });
  addSecond(h);
  h.editorActions.length = 0;
  press(h, "切换到队形 2：Second");
  press(h, "展开视频参考");
  console.log("FORMATION_NAVIGATION", JSON.stringify({ selectedId: h.state.selectedFormationId, editorActions: h.editorActions }));
  assert.equal(h.state.selectedFormationId, "f2");
  assert.ok(h.editorActions.some(a => a.type === "SET_PLAYING" && a.payload === false));
  assert.ok(h.editorActions.some(a => a.type === "SET_CURRENT_TIME" && a.payload === 20));
  h.editorActions.length = 0;
  h.nodes().find(n => n.type === "FormationEditor").props.onPreviousFormation(); h.render();
  assert.ok(h.editorActions.some(a => a.type === "SET_CURRENT_TIME" && a.payload === 0));
});

test("F06 explicit sub-threshold and repeated seeks execute without playback-feedback seeks", () => {
  const h = playerHarness();
  h.render({ seekRequestId: 0 });
  h.player.currentTime = 10;
  h.listeners.timeUpdate({ currentTime: 10 });
  h.render({ currentTime: 10 });
  h.render({ currentTime: 10.5, seekRequestId: 1 });
  console.log("EXPLICIT_SMALL_SEEK", JSON.stringify({ requested: 10.5, actual: h.player.currentTime, playing: h.player.playing }));
  assert.equal(h.player.currentTime, 10.5);
  assert.equal(h.player.playing, false);
  h.player.currentTime = 10.6;
  h.listeners.timeUpdate({ currentTime: 10.6 });
  h.render({ currentTime: 10.6 });
  assert.equal(h.player.currentTime, 10.6);
  h.render({ currentTime: 10.5, seekRequestId: 2 });
  assert.equal(h.player.currentTime, 10.5);
  h.player.currentTime = 10.55;
  h.render({ currentTime: 10.5, seekRequestId: 3 });
  assert.equal(h.player.currentTime, 10.5, "same-time seek is still an explicit command");
  h.listeners.timeUpdate({ currentTime: 10.5 });
  h.player.currentTime = 10.6;
  h.render({ currentTime: 10.5 });
  assert.equal(h.player.currentTime, 10.6, "native feedback must not rewind the player");
  h.listeners.timeUpdate({ currentTime: 12 });
  h.player.currentTime = 12;
  h.render({ currentTime: 10.6 });
  assert.equal(h.player.currentTime, 12, "a delayed feedback render must not be treated as an explicit seek");
});

test("F06 mounting and replacing a source applies even a small initial seek", () => {
  const h = playerHarness();
  h.render({ currentTime: 0.5, seekRequestId: 1 });
  assert.equal(h.player.currentTime, 0.5);
  h.listeners.timeUpdate({ currentTime: 0.5 });
  h.render({ uri: "file:///replacement.mp4", currentTime: 0.6, seekRequestId: 1 });
  assert.equal(h.player.currentTime, 0.6, "the new native player must receive the current target");
  assert.equal(h.player.playing, false);
});

test("F06 playback feedback does not consume an explicit seek version", () => {
  const { editorReducer, initialEditorState } = loadModule("src/state/EditorContext.tsx", "\nexport { editorReducer, initialEditorState };\n");
  let state = editorReducer(initialEditorState, { type: "SET_CURRENT_TIME", payload: 10.5 });
  const version = state.seekRequestId;
  state = editorReducer(state, { type: "SET_PLAYBACK_TIME", payload: 10.6 });
  console.log("SEEK_VERSION", JSON.stringify({ version, afterFeedback: state.seekRequestId, currentTime: state.currentTime }));
  assert.equal(state.currentTime, 10.6);
  assert.equal(state.seekRequestId, version);
  state = editorReducer(state, { type: "SET_CURRENT_TIME", payload: 10.5 });
  assert.equal(state.seekRequestId, version + 1);
});

test("F06 restoring a project time issues a seek even when the URI and time are unchanged", () => {
  const { editorReducer, initialEditorState } = loadModule("src/state/EditorContext.tsx", "\nexport { editorReducer, initialEditorState };\n");
  let state = editorReducer(initialEditorState, { type: "SET_CURRENT_TIME", payload: 10 });
  const version = state.seekRequestId;
  state = editorReducer(state, { type: "RESTORE_EDITOR", payload: { currentTime: 10, isPlaying: false } });
  assert.equal(state.seekRequestId, version + 1);
  state = editorReducer(state, { type: "RESTORE_EDITOR", payload: { isPlaying: false } });
  assert.equal(state.seekRequestId, version + 1, "unrelated restore fields do not seek");
});

test("F07 new timepoint copies positions without duplicating review evidence or hiding transitions", () => {
  const h = harness({ screen: true });
  addSecond(h);
  const original = h.state.choreography.formations[0];
  original.needsReview = true;
  original.reviewIssues = [{ issueId: "missing-1", dancerId: 1, reason: "missing-dancer", startTime: 0, endTime: 1, confidence: 0.2, sourceTrackIds: ["track-1"], status: "open" }];
  h.dispatch({ type: "SET_FORMATION_TRANSITIONS", payload: [{ transitionId: "t1", fromFormationId: "f1", toFormationId: "f2", startTime: 1, endTime: 19, needsReview: true }] });
  h.render();
  const { buildReviewSequence } = loadModule("src/components/workflow/reviewSequenceModel.ts");
  press(h, "添加队形");
  const created = h.state.choreography.formations.find(f => !["f1", "f2"].includes(f.formationId));
  const sequence = buildReviewSequence(h.state.choreography.formations, h.state.formationTransitions, 30);
  console.log("NEW_FORMATION", JSON.stringify({ times: h.state.choreography.formations.map(f => f.videoTime), issues: created.reviewIssues, needsReview: created.needsReview, visibleTransitions: sequence.filter(i => i.type === "transition").map(i => i.id) }));
  assert.ok(created.videoTime > 20 && created.videoTime < 30);
  assert.deepEqual(created.dancers, original.dancers);
  assert.equal(created.needsReview ?? false, false);
  assert.deepEqual(created.reviewIssues ?? [], []);
  assert.equal(original.reviewIssues[0].issueId, "missing-1");
  assert.deepEqual(sequence.filter(i => i.type === "transition").map(i => i.id), ["t1"]);
  assert.ok(h.editorActions.some(a => a.type === "SET_CURRENT_TIME" && a.payload === created.videoTime));
});

test("F07 time can be edited and undone; invalid/crossing times do not erase adjacent transitions", () => {
  const h = harness({ screen: true });
  addSecond(h);
  h.dispatch({ type: "SET_FORMATION_TRANSITIONS", payload: [{ transitionId: "t1", fromFormationId: "f1", toFormationId: "f2", startTime: 1, endTime: 19, needsReview: true }] });
  h.render();
  press(h, "添加队形");
  const createdId = h.state.selectedFormationId;
  const originalTime = h.state.choreography.formations.find(f => f.formationId === createdId).videoTime;
  const changeTime = value => {
    const input = h.nodes().find(n => n.props.accessibilityLabel === "队形时间（秒）");
    assert.ok(input, "new formation needs a usable time editor");
    input.props.onChangeText(value); h.render(); press(h, "应用队形时间");
  };
  changeTime("25");
  assert.equal(h.state.choreography.formations.find(f => f.formationId === createdId).videoTime, 25);
  assert.ok(h.editorActions.some(a => a.type === "SET_CURRENT_TIME" && a.payload === 25));
  h.nodes().find(n => n.type === "FormationEditor").props.onUndo(); h.render();
  assert.equal(h.state.choreography.formations.find(f => f.formationId === createdId).videoTime, originalTime);
  for (const value of ["", "abc", "-1", "20", "10"]) {
    changeTime(value);
    assert.equal(h.state.choreography.formations.find(f => f.formationId === createdId).videoTime, originalTime);
  }
  assert.ok(h.nodes().some(n => n.props.accessibilityRole === "alert"), "invalid input needs visible feedback");
  const { buildReviewSequence } = loadModule("src/components/workflow/reviewSequenceModel.ts");
  assert.deepEqual(buildReviewSequence(h.state.choreography.formations, h.state.formationTransitions, 30).filter(i => i.type === "transition").map(i => i.id), ["t1"]);
});

test("F07 a full video tail reports why adding a new timepoint is unavailable", () => {
  const h = harness({ screen: true });
  addSecond(h);
  h.state.videoInfo = { uri: "file:///clip.mp4", duration: 20 };
  h.render();
  press(h, "添加队形");
  console.log("FULL_VIDEO_TAIL", JSON.stringify({ count: h.state.choreography.formations.length, messages: h.nodes().filter(n => n.props.accessibilityRole === "alert").map(n => n.props.children) }));
  assert.equal(h.state.choreography.formations.length, 2);
  assert.ok(h.nodes().some(n => n.props.accessibilityRole === "alert"));
});

test("F07 reducer rejects duplicate, crossing and out-of-media times and records one valid undo", () => {
  const h = harness({ screen: true });
  addSecond(h);
  h.state.videoInfo = { uri: "file:///clip.mp4", duration: 30 };
  for (const value of [Number.NaN, -1, 0, 31]) {
    h.dispatch({ type: "SET_FORMATION_TIME", payload: { formationId: "f2", videoTime: value } });
    assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 20);
  }
  h.dispatch({ type: "SET_FORMATION_TIME", payload: { formationId: "f1", videoTime: 25 } });
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f1").videoTime, 0);
  h.dispatch({ type: "SET_FORMATION_TIME", payload: { formationId: "f2", videoTime: 25 } });
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 25);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f2").videoTime, 20);
});

test("F07 retiming invalidates old adjacent transition confirmation and undo restores its evidence", () => {
  const h = harness({ screen: true });
  addSecond(h);
  const transition = { transitionId: "t1", fromFormationId: "f1", toFormationId: "f2", startTime: 1, endTime: 19, duration: 18, confidence: 0.9, needsReview: false };
  h.dispatch({ type: "SET_FORMATION_TRANSITIONS", payload: [transition] });
  h.state.autoAnalysis = { formations: h.state.choreography.formations, formationTransitions: [transition], segments: [] };
  h.dispatch({ type: "SET_FORMATION_TIME", payload: { formationId: "f2", videoTime: 5 } });
  const { buildReviewSequence } = loadModule("src/components/workflow/reviewSequenceModel.ts");
  const times = buildReviewSequence(h.state.choreography.formations, h.state.formationTransitions).map(item => item.time);
  console.log("RETIMED_TRANSITION", JSON.stringify({ times, transition: h.state.formationTransitions[0] }));
  assert.deepEqual(times, [0, 2.5, 5]);
  assert.deepEqual(h.state.formationTransitions[0], { ...transition, startTime: 0, endTime: 5, duration: 5, needsReview: true });
  assert.deepEqual(h.state.autoAnalysis.formationTransitions, h.state.formationTransitions);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations[1].videoTime, 20);
  assert.deepEqual(h.state.formationTransitions, [transition]);
  assert.deepEqual(h.state.autoAnalysis.formationTransitions, [transition]);
});

test("F08 changing an identity color updates every formation and undo restores all", () => {
  const h = harness({ workspace: true });
  addSecond(h);
  tap(h, 50, 50);
  press(h, "选中舞者颜色");
  press(h, "设置选中颜色 #EB5757");
  const colors = h.state.choreography.formations.map(f => f.dancers[0].color ?? "#2F80ED");
  console.log("GLOBAL_COLOR", JSON.stringify({ colors, action: h.actions.at(-1).type }));
  assert.deepEqual(colors, ["#EB5757", "#EB5757"]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.render();
  assert.deepEqual(h.state.choreography.formations.map(f => f.dancers[0].color ?? "#2F80ED"), ["#2F80ED", "#2F80ED"]);
});

for (const target of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "DIV", isContentEditable: true }]) {
  test(`F14 text undo stays with ${target.tagName}${target.isContentEditable ? " contentEditable" : ""}`, () => {
    const h = harness({ workspace: true, platform: "web" });
    tap(h, 50, 50); press(h, "位置"); press(h, "向右微调 0.5");
    let prevented = false;
    h.listeners.get("keydown")({ key: "z", ctrlKey: true, target, preventDefault() { prevented = true; } }); h.render();
    console.log("TEXT_UNDO", JSON.stringify({ target, beforeX: 50.5, afterX: h.dancer().x, prevented }));
    assert.equal(h.dancer().x, 50.5);
    assert.equal(prevented, false);
    h.listeners.get("keydown")({ key: "z", ctrlKey: true, target: { tagName: "DIV" }, preventDefault() {} }); h.render();
    assert.equal(h.dancer().x, 50);
  });
}
