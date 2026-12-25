import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness, press, tap } from "./support/formationEditorHarness.mjs";
import { harness as playerHarness } from "./support/videoPlayerHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());

// Reuse the existing React/host adapter, but execute the chosen source tree's
// components, hooks and reducer. Business decisions are never stubbed.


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

test("F07 new timepoint copies positions without copying the review flag or hiding transitions", () => {
  const h = harness({ screen: true });
  addSecond(h);
  const original = h.state.choreography.formations[1];
  original.needsReview = true;
  h.dispatch({ type: "SET_FORMATION_TRANSITIONS", payload: [{ transitionId: "t1", fromFormationId: "f1", toFormationId: "f2", startTime: 1, endTime: 19, needsReview: true }] });
  h.render();
  const { buildReviewSequence } = loadModule("src/components/workflow/reviewSequenceModel.ts");
  // 没有视频时新队形接在正开着的那个后面（盲审第八轮 4.1）：先开最后一个。
  press(h, "切换到队形 2：Second"); press(h, "添加队形");
  const created = h.state.choreography.formations.find(f => !["f1", "f2"].includes(f.formationId));
  const sequence = buildReviewSequence(h.state.choreography.formations, h.state.formationTransitions);
  console.log("NEW_FORMATION", JSON.stringify({ times: h.state.choreography.formations.map(f => f.videoTime), needsReview: created.needsReview, visibleTransitions: sequence.filter(i => i.type === "transition").map(i => i.id) }));
  assert.ok(created.videoTime > 20 && created.videoTime < 30);
  assert.deepEqual(created.dancers, original.dancers);
  assert.equal(created.needsReview ?? false, false);
  assert.equal(original.needsReview, true);
  assert.deepEqual(sequence.filter(i => i.type === "transition").map(i => i.id), ["t1"]);
  assert.ok(h.editorActions.some(a => a.type === "SET_CURRENT_TIME" && a.payload === created.videoTime));
});

test("F07 time can be edited and undone; invalid/crossing times do not erase adjacent transitions", () => {
  const h = harness({ screen: true });
  addSecond(h);
  h.dispatch({ type: "SET_FORMATION_TRANSITIONS", payload: [{ transitionId: "t1", fromFormationId: "f1", toFormationId: "f2", startTime: 1, endTime: 19, needsReview: true }] });
  h.render();
  // 没有视频时新队形接在正开着的那个后面（盲审第八轮 4.1）：先开最后一个。
  press(h, "切换到队形 2：Second"); press(h, "添加队形");
  const createdId = h.state.selectedFormationId;
  const created = () => h.state.choreography.formations.find(f => f.formationId === createdId);
  const originalTime = created().videoTime;
  // 2026-12-25：一个队形是从几秒到几秒的一段。时间是起止两个框，写进 startTime / endTime。
  const changeStart = value => {
    // 手机上时间是名字行里的小按钮，点开才是输入框（2026-12-23）。
    const box = () => h.nodes().find(n => n.props.accessibilityLabel === "队形开始时间（分:秒）");
    if (!box()) press(h, "修改队形时间");
    assert.ok(box(), "new formation needs a usable time editor");
    box().props.onChangeText(value); h.render(); press(h, "确定队形时间");
  };
  changeStart("25");
  assert.equal(created().startTime, 25);
  assert.ok(created().videoTime >= 25 && created().videoTime <= created().endTime, "the representative frame stays inside the span");
  assert.ok(h.editorActions.some(a => a.type === "SET_CURRENT_TIME" && a.payload === 25));
  h.nodes().find(n => n.type === "FormationEditor").props.onUndo(); h.render();
  assert.equal(created().startTime, undefined);
  assert.equal(created().videoTime, originalTime);
  // 20 正好是前一个队形开始的那一刻。10 是空着的：手工队形可以排到前一个的前面去（18a4fa5），不在这里试。
  for (const value of ["", "abc", "-1", "20"]) {
    changeStart(value);
    assert.equal(created().startTime, undefined, `${value} must not apply`);
    assert.equal(created().videoTime, originalTime);
  }
  assert.ok(h.nodes().some(n => n.props.accessibilityRole === "alert"), "invalid input needs visible feedback");
  const { buildReviewSequence } = loadModule("src/components/workflow/reviewSequenceModel.ts");
  assert.deepEqual(buildReviewSequence(h.state.choreography.formations, h.state.formationTransitions).filter(i => i.type === "transition").map(i => i.id), ["t1"]);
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

// 队形的时间只有一条改法：SET_FORMATION_RANGE（起止两头）。老的「只改一个时刻」SET_FORMATION_TIME 已删。
test("F07 reducer rejects invalid and crossing ranges and records one valid undo; a range after the video is fine", () => {
  const h = harness({ screen: true });
  addSecond(h);
  h.state.videoInfo = { uri: "file:///clip.mp4", duration: 30 };
  const f2 = () => h.state.choreography.formations.find(f => f.formationId === "f2");
  // 不是数、开始为负、早过前一个队形、结束不晚于开始：都不收。
  for (const [startTime, endTime] of [[Number.NaN, 22], [-1, 22], [0, 22], [24, 24]]) {
    h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f2", startTime, endTime } });
    assert.deepEqual([f2().videoTime, f2().startTime, f2().endTime], [20, undefined, undefined]);
  }
  // 主人 2026-12-25：队形可以排到视频结束之后（以前结束比视频长度大就不收）。
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f2", startTime: 24, endTime: 31 } });
  assert.deepEqual([f2().startTime, f2().endTime], [24, 31]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  // 手工队形可以越过后一个，排到空着的那一段去，先后跟着换（盲审第八轮 4.1）；盖住别的队形的开始不收。
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 15, endTime: 26 } });
  assert.equal(h.state.choreography.formations.find(f => f.formationId === "f1").videoTime, 0);
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 25, endTime: 26 } });
  assert.deepEqual(h.state.choreography.formations.map(f => f.formationId), ["f2", "f1"]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f2", startTime: 25, endTime: 27 } });
  assert.deepEqual([f2().videoTime, f2().startTime, f2().endTime], [25, 25, 27]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual([f2().videoTime, f2().startTime, f2().endTime], [20, undefined, undefined]);
});

test("F07 retiming invalidates old adjacent transition confirmation and undo restores its evidence", () => {
  const h = harness({ screen: true });
  addSecond(h);
  const transition = { transitionId: "t1", fromFormationId: "f1", toFormationId: "f2", startTime: 1, endTime: 19, duration: 18, confidence: 0.9, needsReview: false };
  h.dispatch({ type: "SET_FORMATION_TRANSITIONS", payload: [transition] });
  h.state.autoAnalysis = { formations: h.state.choreography.formations, formationTransitions: [transition], segments: [] };
  // 起止改到 4–5 秒：代表时刻（原来 20）被甩到外面，贴到最近的一头 5。
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f2", startTime: 4, endTime: 5 } });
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
