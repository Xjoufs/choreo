// 盲审第十轮 1.3 / 4.9：撤销、重做以后，视频和眼前的队形对得上；撤掉的那一步挪过视频，就放回做之前停的地方。
import assert from "node:assert/strict";
import test from "node:test";
import { harness as editorHarness, press } from "./support/formationEditorHarness.mjs";

const formation = (id, name, startTime, endTime, videoTime) => ({ formationId: id, name, videoTime, startTime, endTime,
  dancers: [{ id: 1, name: "1", x: 50, y: 50 }], isManuallyEdited: true, isAIGenerated: false });
/** 页面参数晚一拍才到（真机和网页都是这样）：中间那一拍也要画。 */
const settle = (h) => { h.render(); h.flushRoute(); h.render(); h.render(); };
const editor = (h) => h.nodes().find((node) => node.type === "FormationEditor").props;
const undo = (h) => { editor(h).onUndo(); settle(h); };
const redo = (h) => { editor(h).onRedo(); settle(h); };
/** 队形 1 站 0–6、队形 2 站 8–16、队形 3 站 20–26；开着队形 2，视频停在 t。 */
function open(t) {
  const h = editorHarness({ screen: true, liveEditor: true, extendedRouter: true, lazyRoute: true, project: { projectId: "p", videoInfo: { uri: "file:///clip.mp4", duration: 48, width: 1920, height: 1080 } } });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 6 } });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "队形 2 · 方阵", 8, 16, 10) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "队形 3 · 方阵", 20, 26, 22) });
  h.remount(); press(h, "切换到队形 2：队形 2 · 方阵"); settle(h);
  h.editorState.currentTime = t;
  return h;
}
const at = (h) => [h.state.selectedFormationId, h.editorState.currentTime];

const added = (h) => h.state.choreography.formations.find((item) => !["f1", "f2", "f3"].includes(item.formationId));
const setStart = (h, text) => {
  if (!h.nodes().some((node) => node.props.accessibilityLabel === "队形开始时间（分:秒）")) press(h, "修改队形时间");
  h.nodes().find((node) => node.props.accessibilityLabel === "队形开始时间（分:秒）").props.onChangeText(text); h.render();
  press(h, "确定队形时间"); settle(h);
};

test("undoing 添加 puts the video back where it was when 添加 was pressed, so adding again adds in the same place", () => {
  const h = open(9.4);
  press(h, "添加队形"); settle(h);
  const first = added(h);
  assert.deepEqual(at(h), [first.formationId, first.videoTime]);
  assert.notEqual(first.videoTime, 9.4);
  undo(h);
  assert.deepEqual(at(h), ["f2", 9.4], "used to stop at 10, the formation's own moment; from the check page even at formation 3");
  redo(h);
  assert.deepEqual(at(h), [first.formationId, first.videoTime], "redo goes to the one that was added");
  undo(h);
  assert.deepEqual(at(h), ["f2", 9.4]);
  press(h, "添加队形"); settle(h);
  assert.equal(added(h).videoTime, first.videoTime, "the same place as the first time");
});

test("the video was moved by hand after 添加: undo leaves it if it is inside the formation that is open, and brings it there if not", () => {
  const h = open(9.4);
  press(h, "添加队形"); settle(h);
  h.editorState.currentTime = 8.6;
  undo(h);
  assert.deepEqual(at(h), ["f2", 8.6]);
  redo(h);
  h.editorState.currentTime = 30;
  undo(h);
  assert.deepEqual(at(h), ["f2", 10]);
});

test("undoing a deletion or a new time also puts the video back; the page parameter arriving late does not move it again", () => {
  const h = open(9.4);
  press(h, "删除这个队形");
  h.alerts.at(-1)[2].find((item) => item.style === "destructive").onPress(); settle(h);
  assert.deepEqual(at(h), ["f3", 22]);
  undo(h);
  assert.deepEqual(at(h), ["f2", 9.4]);
  setStart(h, "7");
  assert.deepEqual(at(h), ["f2", 7], "a new start is shown on the video");
  undo(h);
  assert.deepEqual(at(h), ["f2", 9.4]);
});

test("a start past the next formation asks to swap the two; undoing the swap puts the video back too", () => {
  const h = open(9.4);
  setStart(h, "21");
  const answer = h.alerts.at(-1);
  answer[2].find((item) => item.text === "对调").onPress(); settle(h);
  assert.deepEqual(h.state.choreography.formations.map((item) => item.formationId), ["f1", "f3", "f2"]);
  const moved = h.state.choreography.formations[2];
  assert.equal(h.editorState.currentTime, moved.startTime, "the swapped formation's start is shown on the video");
  undo(h);
  assert.deepEqual(h.state.choreography.formations.map((item) => item.formationId), ["f1", "f2", "f3"]);
  assert.deepEqual(at(h), ["f2", 9.4], "the picture goes back with it");
});

test("undoing a drag does not move a video that is already inside this formation; one that is elsewhere comes to it", () => {
  const h = open(9.4);
  const drag = (x) => { h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f2", dancers: [{ id: 1, name: "1", x, y: 50 }] } }); h.render(); };
  drag(30); undo(h);
  assert.deepEqual(at(h), ["f2", 9.4], "used to jump to 10 on every undo");
  drag(30); h.editorState.currentTime = 40; undo(h);
  assert.deepEqual(at(h), ["f2", 10]);
});
