// 改队形页，盲审第七轮：填错的时间切走就没了（4.22）、镜像时左右反没说明（4.19；第九轮 3.6 起这一页自己就跟着镜像，见 editorMirrored.test.mjs）、手工作品看不了走位（4.3）、改不了名（2.16 / 4.4）。
import assert from "node:assert/strict";
import test from "node:test";
import { harness as editorHarness, press } from "./support/formationEditorHarness.mjs";

const harness = (options = {}) => editorHarness({ screen: true, liveEditor: true, extendedRouter: true, ...options });
const byLabel = (h, label) => h.nodes().find((n) => n.props.accessibilityLabel === label);
const flatText = (value) => Array.isArray(value) ? value.map(flatText).join("") : typeof value === "string" || typeof value === "number" ? String(value) : "";
const alertsShown = (h) => h.nodes().filter((n) => n.props.accessibilityRole === "alert").map((n) => flatText(n.props.children));
const formation = (id, name, startTime, endTime) => ({ formationId: id, name, videoTime: startTime, startTime, endTime,
  dancers: [{ id: 1, name: "1", x: 50, y: 50 }], isManuallyEdited: true, isAIGenerated: false });
const START = "队形开始时间（分:秒）";
const END = "队形结束时间（分:秒）";
/** 队形 1（Manual）0–8、队形 2（开场）10–11、队形 3（队形 3）20–24，停在队形 2。 */
function three(options) {
  const h = harness(options);
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "开场", 10, 11) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "队形 3", 20, 24) });
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "f1", startTime: 0, endTime: 8 } });
  h.render();
  if (byLabel(h, "切换到队形 2：开场").props.accessibilityState.selected !== true) press(h, "切换到队形 2：开场");
  h.render();
  return h;
}
const typeRange = (h, start, end) => {
  if (!byLabel(h, START)) press(h, "修改队形时间");
  byLabel(h, START).props.onFocus();
  byLabel(h, START).props.onChangeText(start); h.render();
  byLabel(h, END).props.onChangeText(end); h.render();
};

test("a refused time followed by a tap on another formation: the page says what was not saved and why", () => {
  const h = three();
  typeRange(h, "4", "20");
  byLabel(h, END).props.onSubmitEditing(); h.render();
  assert.match(alertsShown(h).join(), /和“Manual”（0:00–0:08）撞上了。它前面没空了：排到它后面，或先把它往后挪。/, "it starts at 0:00: nothing fits before it");
  // 真机上点别处不一定让输入框先失焦：光标还在框里。
  press(h, "切换到队形 1：Manual"); h.render();
  assert.match(alertsShown(h).join(), /^开场 的时间没改成 4–20：这段时间和“Manual”（0:00–0:08）撞上了/, "used to disappear without a word");
  const second = h.state.choreography.formations.find((item) => item.formationId === "f2");
  assert.deepEqual([second.startTime, second.endTime], [10, 11]);
  press(h, "切换到队形 3：队形 3"); h.render();
  assert.deepEqual(alertsShown(h), [], "said once");
});

test("a hand-made formation whose end is only estimated blocks nothing but its own start, and the page says so", () => {
  const h = harness();
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f2", "开场", 10) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("f3", "队形 3", 20) });
  h.render(); press(h, "切换到队形 3：队形 3"); h.render();
  typeRange(h, "9", "12"); press(h, "确定队形时间");
  assert.match(alertsShown(h).join(), /这段时间盖住了“开场”开始的那一刻（0:10）。换一段空着的时间，排在它前面或后面都行。/);
  typeRange(h, "0", "4"); press(h, "确定队形时间");
  assert.match(alertsShown(h).join(), /盖住了“Manual”开始的那一刻（0:00）。它前面没空了：排到它后面，或先把它往后挪。/);
  typeRange(h, "10.5", "12"); press(h, "确定队形时间");
  assert.deepEqual(alertsShown(h), [], "inside the time it was shown to take: it gives way, as the sentence said");
  const third = h.state.choreography.formations.find((item) => item.formationId === "f3");
  assert.deepEqual([third.startTime, third.endTime], [10.5, 12]);
});

test("a good time followed at once by a tap on another formation is kept", () => {
  const h = three();
  typeRange(h, "9", "12");
  press(h, "切换到队形 1：Manual"); h.render();
  const second = h.state.choreography.formations.find((item) => item.formationId === "f2");
  assert.deepEqual([second.startTime, second.endTime], [9, 12], "the field had not lost focus yet");
  assert.deepEqual(alertsShown(h), []);
});

test("with mirroring on in the watch page, the editor follows it instead of saying that it does not", () => {
  const editor = (h) => h.nodes().find((n) => n.type === "FormationEditor").props;
  assert.equal(editor(three({ mirrored: true })).mirrored, true);
  assert.equal(editor(three({ mirrored: true })).idleHint, undefined);
  assert.equal(editor(three()).mirrored, false);
});

test("a piece without video can be played from the editor, starting just before people walk into this formation", () => {
  const h = three({ entry: "auto" });
  const hand = h.load("src/state/pendingFormationOpen.ts");
  press(h, "播放队形");
  assert.deepEqual(h.routes.at(-1), { push: { pathname: "/formation-sync", params: { tab: "sync", from: "editor" } } });
  assert.equal(hand.takePendingPlayFrom(), 7.5, "formation 1 is held until 0:08");
  // 在那边点了「改这个队形」退回来：换到那一个。
  hand.setPendingEditTarget("f3");
  h.focus(); h.render(); h.render();
  assert.equal(h.state.selectedFormationId, "f3");
  assert.equal(byLabel(h, "切换到队形 3：队形 3").props.accessibilityState.selected, true);

  // 盲审第八轮 4.2：从编排谱进来的以前是退回去播，那一页的返回键回作品库，刚做的改动再也撤不回来。
  const overScore = three();
  press(overScore, "播放队形");
  assert.deepEqual(overScore.routes.at(-1), { push: { pathname: "/formation-sync", params: { tab: "sync", from: "editor" } } }, "opened from the score: the editor stays below, so back returns to it");

  const video = three();
  video.state.videoInfo = { uri: "file:///clip.mp4", duration: 60, width: 1920, height: 1080 };
  video.render();
  assert.equal(byLabel(video, "播放队形"), undefined, "with a video the video itself is on this page");
  assert.equal(byLabel(harness(), "播放队形"), undefined, "one formation: nothing to walk between");
});

test("the piece can be renamed by tapping its name in the editor, and going back keeps a half-typed name", () => {
  const h = three();
  press(h, "修改作品名称");
  byLabel(h, "作品名称").props.onChangeText("年会开场"); h.render();
  press(h, "返回");
  assert.equal(h.state.choreography.title, "年会开场");
  assert.deepEqual(h.routes.at(-1), { back: true });
});

// 盲审第八轮 4.9：标题写「Untitled piece」，点铅笔弹出来的框里是「未命名编舞」。
test("in English the piece-name box opens with the name shown in the title, and saving it untouched names nothing", () => {
  const h = three();
  h.dispatch({ type: "RENAME_PROJECT", payload: "未命名编舞" });
  const { setTxLocale } = h.load("src/i18n/tx.ts");
  setTxLocale("en"); h.render();
  press(h, "Rename piece");
  const box = byLabel(h, "Piece name");
  assert.equal(box.props.value, "Untitled piece");
  box.props.onSubmitEditing(); h.render();
  assert.equal(h.state.choreography.title, "未命名编舞", "still the default name, which each language writes its own way");
  // 自动带的号也一样（盲审第九轮 4.51）。
  h.dispatch({ type: "RENAME_PROJECT", payload: "未命名编舞 2" }); h.render();
  press(h, "Rename piece");
  assert.equal(byLabel(h, "Piece name").props.value, "Untitled piece 2");
  byLabel(h, "Piece name").props.onSubmitEditing(); h.render();
  assert.equal(h.state.choreography.title, "未命名编舞 2");
  setTxLocale("zh");
});

/* 推送前自己审出来的几处：光标一直没离开时间框（真机上点按钮不让输入框失焦）时。 */

test("deleting right after typing a time: the time is kept, and the banner with 撤销 is there", () => {
  // 手机上时间那一行打开时没有删除按钮；平板上两样一直都在。
  const h = three({ windowSize: { width: 834, height: 1194 } });
  typeRange(h, "9", "12");
  press(h, "删除这个队形");
  h.flushLongPress(); h.render();
  h.alerts.at(-1)[2].find((item) => item.style === "destructive").onPress(); h.render(); h.render();
  assert.equal(h.state.choreography.formations.some((item) => item.formationId === "f2"), false);
  assert.match(h.nodes().filter((node) => node.type === "Text").map((node) => flatText(node.props.children)).join("|") + JSON.stringify(h.nodes().filter((node) => node.type === "NoticeBar" || node.props.text).map((node) => node.props.text)), /已删除“开场”/);
  press(h, "撤销这次修改"); h.render();
  const back = h.state.choreography.formations.find((item) => item.formationId === "f2");
  assert.deepEqual([back.startTime, back.endTime], [9, 12]);
});

test("a second time typed without the cursor ever leaving the field is settled too", () => {
  const h = three();
  typeRange(h, "9", "12");
  press(h, "切换到队形 3：队形 3"); h.render();
  // 平板上时间那一行一直在，光标也一直在框里：不会再报一次 onFocus。
  if (!byLabel(h, END)) press(h, "修改队形时间");
  byLabel(h, END).props.onChangeText("30"); h.render();
  press(h, "切换到队形 1：Manual"); h.render();
  assert.equal(h.state.choreography.formations.find((item) => item.formationId === "f3").endTime, 30);
});

test("while an error covers the title, tapping it does not open the name field hidden underneath", () => {
  const h = three();
  const reach = () => {
    const holder = h.nodes().find((node) => node.type === "View" && h.nodes(node.props.children).some((child) => child.props?.accessibilityLabel === "修改作品名称") && node.props.pointerEvents !== undefined && node.props.testID === undefined);
    return holder.props.pointerEvents;
  };
  assert.equal(reach(), "auto");
  typeRange(h, "4", "20");
  byLabel(h, END).props.onSubmitEditing(); h.render();
  assert.equal(reach(), "none");
});

// 第八轮推送前的复查：开始框里刚填的时间把队形挪到了前面，紧接着点「播放」，以前照挪之前的位置播。
test("a start typed just before pressing play counts: it plays from the way into the formation at its new place", () => {
  const h = three();
  press(h, "切换到队形 3：队形 3"); h.render();
  if (!byLabel(h, START)) press(h, "修改队形时间");
  byLabel(h, START).props.onFocus();
  byLabel(h, START).props.onChangeText("8.4"); h.render();
  press(h, "播放队形"); h.render();
  h.flushLongPress(); h.render();
  const third = h.state.choreography.formations.find((item) => item.formationId === "f3");
  assert.deepEqual([third.startTime, third.endTime], [8.4, 9.2], "moved in front of 开场, with time left to walk to it");
  assert.equal(h.load("src/state/pendingFormationOpen.ts").takePendingPlayFrom(), 6.9,
    "half a second before leaving formation 1 (0:07.4: it always leaves a second to walk, since round 10 whether anyone moves or not), not formation 2");
});
