// 检查页停在哪个队形上：换一份结果看、点「换成新的」、从编排谱过来（盲审第七轮 3.5 / 4.9、3.6 / 4.5 / 4.6、2.14）。
import assert from "node:assert/strict";
import test from "node:test";

import { harness } from "./support/guidedWorkflowHarness.mjs";

const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes)
  : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
const find = (tree, match) => nodes(tree).find(match);
const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label);

/** spans：[开始, 结束, 代表画面的那一刻, 待确认]。 */
const formations = (prefix, spans) => spans.map(([startTime, endTime, videoTime, needsReview], index) => ({
  formationId: `${prefix}${index + 1}`, name: `队形 ${index + 1} · 一排`, videoTime, startTime, endTime, needsReview, isAIGenerated: true, isManuallyEdited: false,
  dancers: [{ id: 1, x: 20 + index, y: 50, name: "1" }],
}));
const analysis = (list, applicationStatus) => ({ engine: "coreml", platform: "ios", model: "m", sampleFps: 10, expectedPeople: 1, processedAt: "2026-12-25T00:00:00Z",
  applicationStatus, targetPoints: [], targetCoverage: { totalFrameCount: 1, usableFrameCount: 1 }, frames: [], segments: [], formations: list, formationTransitions: [] });

const OLD = formations("old", [[0, 5, 4, false], [7, 12, 8, false], [14, 19, 16, false], [21, 26, 22, false]]);
const NEW = formations("new", [[0, 5, 3, false], [7.4, 12, 10, true], [14.2, 19, 15, true], [21, 26, 24, true]]);

function page({ props = {}, time = 0, preview = NEW } = {}) {
  const base = harness();
  const initial = base.state;
  const h = harness({ ...initial, projectId: "p", videoStatus: "loaded", videoInfo: { uri: "file:///stage.mov", duration: 48 },
    choreography: { ...initial.choreography, formations: OLD }, selectedFormationId: "old1", autoAnalysis: analysis(OLD, "applied"),
    analysisPreview: analysis(preview, "preview"), reviewSource: "preview" }, { editor: { currentTime: time } });
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const given = { pendingApplication: true, onSelectReviewSource: (source) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload: source }), ...props };
  const render = (next = {}) => { Object.assign(given, next); h.render(component, given); return h.render(component, given); };
  const selected = () => find(render(), (node) => node.type === "FormationReviewSequence").props.selectedItemId;
  return { h, render, selected };
}

test("looking at the other result stays on the same moment: only the positions change, there and back", () => {
  const { h, render, selected } = page();
  assert.equal(selected(), "new2", "opens on the first formation to confirm");
  labelled(render(), "现在的").props.onPress();
  // 点下去的这一次渲染就已经对了，不先闪一帧别的队形。
  assert.equal(selected(), "old2", "used to go to formation 1");
  assert.equal(h.editor.currentTime, 10, "the video did not move");

  find(render(), (node) => node.type === "ReviewTransport").props.onStep(1);
  assert.equal(selected(), "old3");
  assert.equal(h.editor.currentTime, 16);
  labelled(render(), "新识别的").props.onPress();
  assert.equal(selected(), "new3", "used to go to the first formation to confirm (new2)");
  assert.equal(h.editor.currentTime, 16);
  labelled(render(), "现在的").props.onPress();
  assert.equal(selected(), "old3");
  assert.equal(h.editor.currentTime, 16);
});

test("when the other result has nobody standing still at this moment, the nearest formation is shown and the video moves only to its edge", () => {
  const { h, render, selected } = page();
  selected();
  labelled(render(), "现在的").props.onPress();
  h.editor.currentTime = 7.1;
  labelled(render(), "新识别的").props.onPress();
  assert.equal(selected(), "new2", "formation 2 starts at 7.4 here; not back to formation 1");
  assert.ok(Math.abs(h.editor.currentTime - 7.45) < 1e-9, String(h.editor.currentTime));
  labelled(render(), "现在的").props.onPress();
  assert.equal(selected(), "old2");
});

test("a formation only one result has: the video stays there, so switching back returns to the formation being compared", () => {
  // 新的那份在 0:29–0:33 多认出一个；现在的那份 0:26 就结束了。
  const { h, render, selected } = page({ preview: [...NEW, ...formations("extra", [[29, 33, 31, true]])] });
  selected();
  for (let i = 0; i < 3; i += 1) find(render(), (node) => node.type === "ReviewTransport").props.onStep(1);
  assert.deepEqual([selected(), h.editor.currentTime], ["extra1", 31]);
  labelled(render(), "现在的").props.onPress();
  assert.equal(h.editor.currentTime, 31, "used to go back five seconds, to 0:26");
  assert.equal(selected(), "old4", "the last one that has begun, as everywhere on this page");
  labelled(render(), "新识别的").props.onPress();
  assert.deepEqual([selected(), h.editor.currentTime], ["extra1", 31]);
});

test("a new result without any formation: the page still shows the current ones, on the same moment", () => {
  const { h, render, selected } = page({ preview: [] });
  labelled(render(), "现在的").props.onPress();
  for (let i = 0; i < 2; i += 1) find(render(), (node) => node.type === "ReviewTransport").props.onStep(1);
  assert.deepEqual([selected(), h.editor.currentTime], ["old3", 16]);
  labelled(render(), "新识别的").props.onPress();
  assert.deepEqual([selected(), h.editor.currentTime], ["old3", 16]);
});

test("a formation added from this page is the one shown when coming back from the editor", () => {
  let created;
  const { h, render, selected } = page({ props: { onCreateFormation: (select) => {
    created = formations("added", [[30, 32, 30, false]])[0];
    h.dispatch({ type: "ADD_FORMATION", payload: created });
    select(created.formationId);
    h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: created.formationId });
  } } });
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, replaceExisting: true });
  h.dispatch({ type: "SET_VIDEO_STATUS", payload: "error" });
  selected();
  labelled(render(), "在视频此刻加一个队形").props.onPress();
  render();
  h.setFocused(false);
  render();
  h.setFocused(true);
  assert.equal(selected(), "added1");
});

test("tapping the tab that is already open changes nothing", () => {
  const { h, render, selected } = page();
  selected();
  find(render(), (node) => node.type === "ReviewTransport").props.onStep(1);
  assert.equal(selected(), "new3");
  labelled(render(), "新识别的").props.onPress();
  assert.equal(selected(), "new3", "used to jump back to the first formation to confirm");
  assert.equal(h.editor.currentTime, 15);
});

test("both results have a line under the title, so the page does not shift between them", () => {
  const { render } = page();
  const text = (tree) => JSON.stringify(nodes(tree).filter((node) => node.type === "Text").map((node) => node.props.children));
  assert.match(text(render()), /原来的队形还没动，满意再换。/);
  labelled(render(), "现在的").props.onPress();
  assert.match(text(render()), /作品里现在用的是这一份。/);
});

test("replacing keeps the page on the formation the video is on, although the work's own selection goes back to the first", () => {
  const { h, render, selected } = page();
  selected();
  find(render(), (node) => node.type === "ReviewTransport").props.onStep(1);
  assert.equal(selected(), "new3");
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, replaceExisting: true });
  assert.equal(h.state.selectedFormationId, "new1", "the store selects the first formation");
  assert.equal(selected(), "new3", "used to show formation 1 over a video at 0:15");
  assert.equal(h.editor.currentTime, 15);
});

test("a formation switched in the editor, which lies over this page, is still followed on the way back", () => {
  const { h, render, selected } = page();
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, replaceExisting: true });
  selected();
  h.setFocused(false);
  render();
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "new4" });
  render();
  h.setFocused(true);
  assert.equal(selected(), "new4");
});

// 盲审第十轮 1.3 / 4.9：在改队形页点「添加」再撤销，压在下面的这一页把视频拨到了下一个队形，再点「添加」就加错地方。
test("undoing 添加 in the editor lying over this page: the video is left to the editor, and this page shows the one open there", () => {
  const { h, render, selected } = page();
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, replaceExisting: true });
  assert.equal(selected(), "new2");
  h.setFocused(false); render();
  h.editor.currentTime = 11.4;
  const added = formations("added", [[12, 13, 12.2, false]])[0];
  h.dispatch({ type: "ADD_FORMATION", payload: added });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "added1" });
  h.editor.currentTime = 12.2;
  render();
  assert.equal(selected(), "added1", "follows the editor");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "new2" });
  h.editor.currentTime = 11.4;
  render();
  assert.deepEqual([selected(), h.editor.currentTime], ["new2", 11.4], "used to move the video to formation 3");
  // 在那边删掉开着的队形、再撤销，也一样只跟着显示。
  h.dispatch({ type: "DELETE_FORMATION", payload: "new2" });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "new3" });
  h.editor.currentTime = 15; render();
  assert.deepEqual([selected(), h.editor.currentTime], ["new3", 15]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "new2" });
  h.editor.currentTime = 11.4; render();
  assert.deepEqual([selected(), h.editor.currentTime], ["new2", 11.4]);
  h.setFocused(true);
  assert.deepEqual([selected(), h.editor.currentTime], ["new2", 11.4], "back on this page: the same formation, the same moment");
});

test("检查编号 tapped in the watch page, first visit: opens the formation at that moment; at the very start, or uncovered another way, the first to confirm", () => {
  const from = (time, asked = true) => {
    const { h, render, selected } = page({ props: { inBackground: true } });
    h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, replaceExisting: true });
    render();
    h.editor.currentTime = time;
    if (asked) h.load("src/state/pendingFormationOpen.ts").setReviewAtPlayhead();
    render({ inBackground: false });
    return { id: selected(), time: h.editor.currentTime };
  };
  assert.deepEqual(from(23), { id: "new4", time: 23 }, "used to open the first formation to confirm, at 0:10");
  assert.deepEqual(from(2), { id: "new1", time: 2 }, "also when that formation needs no confirming");
  assert.deepEqual(from(0), { id: "new2", time: 10 });
  assert.deepEqual(from(23, false), { id: "new2", time: 10 }, "without asking for this moment");
});

test("in the watch page: back returns to the formation that was waiting here, 检查编号 opens the one on screen there", () => {
  const visit = (time, asked) => {
    const { h, render, selected } = page({ props: { onOpenSync(_tab, options) { options.beforeOpen(); } } });
    h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, replaceExisting: true });
    assert.equal(selected(), "new2");
    labelled(render(), "跟视频看").props.onPress();
    h.editor.currentTime = time;
    if (asked) h.load("src/state/pendingFormationOpen.ts").setReviewAtPlayhead();
    h.focus();
    return { id: selected(), time: h.editor.currentTime };
  };
  assert.deepEqual(visit(23, false), { id: "new2", time: 10 }, "back: to the one that was waiting, the video goes back with it");
  assert.deepEqual(visit(23, true), { id: "new4", time: 23 }, "used to go back to new2 as well");
});
