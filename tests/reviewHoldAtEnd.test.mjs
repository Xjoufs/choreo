// 盲审第五轮 4.7：检查页停在「4/7 · 队形 4（待确认）」，点播放看了十来秒，页面悄悄换成后面的队形，
// 这时点「正确」确认的是没看过的队形，队形 4 还待确认。这里执行真实的 ReviewTransport：
// 播到待确认队形站定段的最后一刻就停下；停过以后再点播放接着走，和以前一样跟着换。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

function setup({ hold = "a" } = {}) {
  const h = harness(undefined, { platform: "ios", stubs: { FormationMotionStage: { FormationTrack: "FormationTrack" } } });
  const Transport = h.load("src/components/workflow/ReviewTransport.tsx").default;
  const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
  const dancers = [{ id: 1, name: "1", x: 40, y: 50 }, { id: 2, name: "2", x: 60, y: 50 }];
  // a 站定 0–4；b 站定 6–10；c 紧接着 b，站定 10–14。
  const timeline = buildFormationTimeline(
    [["a", 2], ["b", 8], ["c", 12]].map(([formationId, videoTime]) => ({ formationId, name: formationId, videoTime, dancers })),
    [["a", 0, 4], ["b", 6, 10], ["c", 10, 14]].map(([linkedFormationId, startTime, endTime]) => ({ linkedFormationId, startTime, endTime })));
  const followed = [];
  const held = [];
  const props = { timeline, duration: 20, canPlay: true, holdFormationId: hold, onPlayheadFormation: (id) => followed.push(id), onHeldAtEnd: (id, time) => held.push([id, time]) };
  Object.assign(h.editor, { currentTime: 0, isPlaying: false, seekRequestId: 0 });
  const render = () => h.render(Transport, props);
  /** 播放器报一次时间（播着的时候每 0.1 秒左右一次）。 */
  const tick = (time) => { h.editor.currentTime = time; render(); };
  const seek = (time) => { h.editor.currentTime = time; h.editor.seekRequestId += 1; render(); };
  const play = () => { h.editor.isPlaying = true; render(); };
  return { h, props, followed, held, render, tick, seek, play };
}

test("playing a formation that still waits for a decision stops at the end of its hold, and the page stays on it", () => {
  const s = setup();
  s.seek(2);
  assert.deepEqual(s.followed, ["a"]);
  s.play();
  for (const time of [2.1, 3, 3.9]) s.tick(time);
  assert.equal(s.h.editor.isPlaying, true, "still inside the hold: keeps playing");
  s.tick(4.05);
  assert.equal(s.h.editor.isPlaying, false, "the hold is over: stop here");
  assert.deepEqual(s.held, [["a", 4.05]]);
  assert.equal(s.h.editor.currentTime, 4.05, "b starts two seconds later, so nothing has to be wound back");
  assert.deepEqual(s.followed, ["a"], "the page was never told to move on");
});

// 盲审第十轮 4.15：检查页的时间条上也要看得出还没确认的是哪一段过渡；怎么画见 stageLabels.test.mjs。
test("the review page's time bar is told which transition still waits", () => {
  const s = setup();
  s.props.pendingMoves = new Set(["b"]);
  const find = (node) => !node || typeof node !== "object" ? null : node.type === "FormationTrack" ? node : [node.props?.children].flat(Infinity).map(find).find(Boolean) ?? null;
  assert.equal(find(s.render()).props.pendingMoves, s.props.pendingMoves);
});

test("pressing play again after the stop carries on, and the page follows as before", () => {
  const s = setup();
  s.seek(2); s.play(); s.tick(3.9); s.tick(4.05);
  assert.equal(s.h.editor.isPlaying, false);
  s.play();
  for (const time of [4.2, 5, 5.9, 6.1]) s.tick(time);
  assert.equal(s.h.editor.isPlaying, true, "the second press is the user's choice to go on");
  assert.deepEqual(s.followed, ["a", "b"]);
  assert.equal(s.held.length, 1);
});

test("when the next formation starts right away, the video is wound back to this formation's last moment", () => {
  const s = setup({ hold: "b" });
  s.seek(8); s.play(); s.tick(9.9); s.tick(10.05);
  assert.equal(s.h.editor.isPlaying, false);
  assert.equal(s.h.editor.currentTime, 9.95, "10.05 already belongs to c: back to b");
  assert.deepEqual(s.held, [["b", 9.95]]);
  assert.deepEqual(s.followed, ["b"], "c was never shown");
  s.render();
  assert.deepEqual(s.followed, ["b"], "and winding back does not announce b a second time");
});

test("it does not stop when play was pressed at the very end, when the video was dragged past, or on a confirmed formation", () => {
  const late = setup();
  late.seek(3.8); late.play(); late.tick(3.9); late.tick(4.05);
  assert.equal(late.h.editor.isPlaying, true, "started 0.2 s before the end: the user wants what comes after");

  const dragged = setup();
  dragged.seek(2); dragged.play(); dragged.tick(2.1); dragged.seek(7); dragged.tick(7.1);
  assert.equal(dragged.h.editor.isPlaying, true, "a jump over the end is not playing through it");
  assert.deepEqual(dragged.followed, ["a", "b"]);

  const confirmed = setup({ hold: null });
  confirmed.seek(2); confirmed.play(); confirmed.tick(3.9); confirmed.tick(4.05); confirmed.tick(6.1);
  assert.equal(confirmed.h.editor.isPlaying, true);
  assert.deepEqual(confirmed.followed, ["a", "b"]);
  assert.deepEqual(confirmed.held, []);
});

test("playback that walked in from an earlier formation still stops at the end of the pending one; the last formation never stops", () => {
  const s = setup({ hold: null });
  s.seek(2); s.play(); s.tick(4.05); s.tick(6.1);
  assert.deepEqual(s.followed, ["a", "b"]);
  // 页面跟到了 b，b 还待确认：复核页把它交下来。
  s.props.holdFormationId = "b";
  s.tick(9.9); s.tick(10.05);
  assert.equal(s.h.editor.isPlaying, false);
  assert.deepEqual(s.held, [["b", 9.95]]);

  const last = setup({ hold: "c" });
  last.seek(12); last.play(); last.tick(13.9); last.tick(14.05); last.tick(15);
  assert.equal(last.h.editor.isPlaying, true, "nothing comes after it, so there is nothing to protect");
  assert.deepEqual(last.held, []);
});

// 盲审第六轮 2.6 / 3.1 / 4.8：「跟视频看」盖在检查页上面时检查页还挂着，播放状态是全 App 共用的。
// 在那一页点「一起播放」，从 0:08 播到队形 2 的末尾 0:12 就停住，按钮变回「一起播放」，没有一句说明：
// 是底下这条播放条替它停的。
test("while another page covers the review page, its transport does not stop the shared playback", () => {
  const s = setup();
  s.h.setFocused(false);
  s.seek(2); s.play();
  for (const time of [2.1, 3, 3.9, 4.05, 4.2, 5, 6.1]) s.tick(time);
  assert.equal(s.h.editor.isPlaying, true, "the page on top is playing: nothing underneath may stop it");
  assert.deepEqual(s.held, [], "and the review page does not claim it stopped here");
  assert.equal(s.h.editor.currentTime, 6.1, "the playhead is not wound back either");
  // 回到检查页以后照旧：再从这个队形里面播，到末尾停。
  s.h.setFocused(true);
  s.h.editor.isPlaying = false; s.render();
  s.seek(2); s.play(); s.tick(3.9); s.tick(4.05);
  assert.equal(s.h.editor.isPlaying, false);
  assert.deepEqual(s.held, [["a", 4.05]]);
});
