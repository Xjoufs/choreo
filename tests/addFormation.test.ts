// 「加一个队形」只有一套规则（src/utils/addFormation.ts）：编辑器的「添加队形」和检查页的「加队形」都走它。
import assert from "node:assert/strict";
import test from "node:test";

import { buildFormationTimeline } from "../src/cv/formationTimeline";
import type { Formation } from "../src/types/formation";
import { addedFormationName, FORMATION_MIN_GAP, planAddedFormation } from "../src/utils/addFormation";

/** 各个队形占着哪一段时间：页面上就是这么算了交给 planAddedFormation 的。 */
const spans = (formations: Formation[], holds?: Parameters<typeof buildFormationTimeline>[1]) => buildFormationTimeline(formations, holds);

const formation = (formationId: string, videoTime: number, ids: number[] = [1, 2]): Formation => ({
  formationId, name: formationId, videoTime, isAIGenerated: false, isManuallyEdited: true,
  dancers: ids.map((id) => ({ id, name: String(id), x: 10 * id + videoTime, y: 50 })),
});

test("a project without a video appends after the last formation instead of asking to move a video that is not there", () => {
  // 2026-12-23 盲审：手工项目点「加队形」被拦在「请先把视频拖到别的时刻」，可项目没有视频。
  const formations = [formation("a", 0), formation("b", 4, [1, 2, 3])];
  const plan = planAddedFormation({ formations, ranges: spans(formations), videoUri: null, videoTime: 0, formationId: "new" });
  assert.equal(plan.kind, "add");
  if (plan.kind !== "add") return;
  assert.equal(plan.placement, "append");
  assert.equal(plan.formation.videoTime, 8, "four seconds after the last one");
  assert.equal(plan.formation.name, "队形 3");
  assert.deepEqual(plan.formation.dancers, formations[1].dancers, "positions come from the formation nearest in time: the last one");
  assert.notEqual(plan.formation.dancers[0], formations[1].dancers[0], "copied, not shared");
  assert.equal(plan.formation.isManuallyEdited, true);
});

// 主人 2026-12-25：队形可以排到视频结束之后。以前知道视频多长就把新队形挤在末尾之前，挤不下就说「末尾已到视频终点」。
test("a mock video address counts as no video, and a known length no longer caps where the new formation lands", () => {
  const plan = planAddedFormation({ formations: [formation("a", 9)], ranges: spans([formation("a", 9)]), videoUri: "mock://demo", videoTime: 3, videoDuration: 10, formationId: "new" });
  assert.equal(plan.kind === "add" && plan.formation.videoTime, 13, "four seconds after the last one, past the 10-second length");
  const atEnd = planAddedFormation({ formations: [formation("a", 10)], ranges: spans([formation("a", 10)]), videoTime: 0, videoDuration: 10, formationId: "new" });
  assert.equal(atEnd.kind === "add" && atEnd.formation.videoTime, 14);
});

test("with a video the new formation goes to the moment the video shows, named after that moment", () => {
  const formations = [formation("a", 0), formation("b", 20, [1, 2, 3])];
  const plan = planAddedFormation({ formations, ranges: spans(formations), videoUri: "file:///v.mov", videoTime: 14.504, videoDuration: 60, formationId: "new" });
  assert.equal(plan.kind, "add");
  if (plan.kind !== "add") return;
  assert.equal(plan.placement, "insert");
  assert.equal(plan.formation.videoTime, 14.5);
  // 盲审第六轮 3.14：名字按整秒写（原来是「新队形 0:14.5」，拖到 0:47.87 就叫「新队形 0:47.87」）；精确的时刻在时间框里。
  assert.equal(plan.formation.name, "新队形 0:14");
  assert.equal(addedFormationName(47.87), "新队形 0:47");
  assert.equal(addedFormationName(185.2, "一排"), "新队形 3:05 · 一排", "save-this-moment uses the same name, with the shape after it");
  assert.deepEqual(plan.formation.dancers, formations[1].dancers, "nearest in time is the one at 20 s");
  const fromCurrent = planAddedFormation({ formations, ranges: spans(formations), videoUri: "file:///v.mov", videoTime: 14.5, copyFrom: formations[0], formationId: "new" });
  assert.deepEqual(fromCurrent.kind === "add" && fromCurrent.formation.dancers, formations[0].dancers, "the editor copies the formation being edited");
});

test("with a video, a moment that already has a formation is refused with the reason; a moment after the video is fine", () => {
  const formations = [formation("a", 5)];
  const base = { formations, ranges: spans(formations), videoUri: "file:///v.mov", videoDuration: 30, formationId: "new" };
  const clash = planAddedFormation({ ...base, videoTime: 5 + FORMATION_MIN_GAP - 0.01 });
  assert.equal(clash.kind, "clash");
  assert.equal(clash.kind === "clash" && clash.clash, formations[0]);
  assert.equal(planAddedFormation({ ...base, videoTime: 5 + FORMATION_MIN_GAP }).kind, "add");
  const after = planAddedFormation({ ...base, videoTime: 31 });
  assert.equal(after.kind === "add" && after.formation.videoTime, 31, "the timeline may run past the 30-second video");
  assert.equal(after.kind === "add" && after.formation.name, "新队形 0:31");
  assert.deepEqual(planAddedFormation({ ...base, videoTime: Number.NaN }), { kind: "out-of-range" });
  assert.deepEqual(planAddedFormation({ ...base, videoTime: -1 }), { kind: "out-of-range" });
});

// 主人 2026-12-25（盲审第六轮 2.1）：视频放完后还能接着加队形。以前停在视频末尾、末尾又正好有队形时只会被拦：
// 「这一刻是它的…先把它的结束时间改早」，视频比舞短的时候后面的队形加不进去。
test("at the end of the video, a taken moment no longer refuses: the new formation goes after the last one, past the video", () => {
  // 末尾队形从 44 秒站到视频结束（48 秒）。
  const last: Formation = { ...formation("z", 46), startTime: 44, endTime: 48 };
  const formations = [formation("a", 5), last];
  const base = { formations, ranges: spans(formations), videoUri: "file:///v.mov", videoDuration: 48, formationId: "new" };
  for (const videoTime of [48, 47.85]) {
    const plan = planAddedFormation({ ...base, videoTime });
    assert.equal(plan.kind === "add" && plan.placement, "insert");
    assert.equal(plan.kind === "add" && plan.formation.videoTime, 50, "two seconds of walking after the last one ends");
    assert.equal(plan.kind === "add" && plan.formation.name, "新队形 0:50");
  }
  // 还没到末尾：照旧说清这一刻是谁的。
  const inside = planAddedFormation({ ...base, videoTime: 45 });
  assert.equal(inside.kind === "clash" && inside.clash, last);
  // 接着再加：每次都接在最后一个后面。
  const more = [...formations, formation("y", 50)];
  const next = planAddedFormation({ ...base, formations: more, ranges: spans(more), videoTime: 48 });
  assert.equal(next.kind === "add" && next.formation.videoTime, 54);
  // 末尾这一刻离一个没定起止的队形太近，也一样接到后面。
  const near = [formation("a", 5), formation("b", 47.8)];
  const beside = planAddedFormation({ ...base, formations: near, ranges: spans(near), videoTime: 48 });
  assert.equal(beside.kind === "add" && beside.formation.videoTime, 51.8);
});

test("a video played to its very end still takes a formation there", () => {
  // 视频播到头，时刻正好等于长度；长度取整后变大的那些（183.467 → 183.47）以前被说成「不在视频范围内」。
  for (const duration of [183.467, 12.3456, 60.005, 183.462]) {
    for (const formations of [[], [formation("a", 5)]]) {
      const plan = planAddedFormation({ formations, ranges: spans(formations), videoUri: "file:///v.mov", videoTime: duration, videoDuration: duration, formationId: "new" });
      assert.equal(plan.kind, "add", `duration ${duration}`);
      assert.ok(plan.kind === "add" && Math.abs(duration - plan.formation.videoTime) < 0.01);
    }
  }
});

test("the first formation of an empty project is 队形 1 with nobody on stage", () => {
  const withVideo = planAddedFormation({ formations: [], ranges: [], videoUri: "file:///v.mov", videoTime: 12, formationId: "new" });
  assert.deepEqual(withVideo, { kind: "add", placement: "append", formation: {
    formationId: "new", name: "队形 1", videoTime: 12, dancers: [], isAIGenerated: false, isManuallyEdited: true } });
  const manual = planAddedFormation({ formations: [], ranges: [], videoTime: 7, formationId: "new" });
  assert.equal(manual.kind === "add" && manual.formation.videoTime, 0);
});

// 2026-12-25 主人定：一个队形是从几秒到几秒的一段。盲审第六轮 2.3：手工项目把队形 1 定成 0:00–0:08，点「添加队形」，
// 新队形是 0:04–0:05，落在队形 1 里面，队形 1 显示成 0:00–0:02，没有任何提示。
test("without a video the new formation starts after the last one has ended, and nobody's time is cut", () => {
  const first: Formation = { ...formation("a", 0), startTime: 0, endTime: 8 };
  const plan = planAddedFormation({ formations: [first], ranges: spans([first]), videoUri: null, videoTime: 0, formationId: "b" });
  assert.equal(plan.kind === "add" && plan.formation.videoTime, 10, "two seconds to walk after 0:08");
  if (plan.kind !== "add") return;
  const after = spans([first, plan.formation]);
  assert.deepEqual([after[0].start, after[0].end], [0, 8], "the range the user set stays as it is");
  assert.ok(after[1].start >= after[0].end);
  // 接着把队形 2 定成 0:10–0:15 再加：从 0:17 起，不是 0:14。
  const second: Formation = { ...plan.formation, videoTime: 10, startTime: 10, endTime: 15 };
  const next = planAddedFormation({ formations: [first, second], ranges: spans([first, second]), videoUri: null, videoTime: 0, formationId: "c" });
  assert.equal(next.kind === "add" && next.formation.videoTime, 17);
  // 没定过结束时间的照旧：比末尾的开始晚四秒。
  const loose = [formation("a", 0), formation("b", 4)];
  const kept = planAddedFormation({ formations: loose, ranges: spans(loose), videoUri: null, videoTime: 0, formationId: "c" });
  assert.equal(kept.kind === "add" && kept.formation.videoTime, 8);
  // 末尾队形的结束已经顶到给定的长度：照样接在后面（主人 2026-12-25：可以排到视频结束之后）。
  const full: Formation = { ...formation("a", 2), startTime: 2, endTime: 10 };
  const past = planAddedFormation({ formations: [full], ranges: spans([full]), videoTime: 0, videoDuration: 10, formationId: "b" });
  assert.equal(past.kind === "add" && past.formation.videoTime, 12);
});

// 有视频时是同一件事：视频停在队形 7 的站定段里（42.2–47.9）点「添加」，以前照加，队形 7 被改短成 42.2–46.3。
test("with a video, a moment inside another formation's time is already taken; a moment between two formations is free", () => {
  const formations = [formation("a", 4.1), formation("b", 44.8)];
  const holds = [{ linkedFormationId: "a", startTime: 0, endTime: 5.2 }, { linkedFormationId: "b", startTime: 42.2, endTime: 47.9 }];
  const base = { formations, ranges: spans(formations, holds), videoUri: "file:///v.mov", videoDuration: 48, formationId: "new" };
  const inside = planAddedFormation({ ...base, videoTime: 45.5 });
  assert.equal(inside.kind, "clash");
  assert.deepEqual(inside.kind === "clash" && [inside.clash.formationId, inside.within], ["b", { start: 42.2, end: 47.9 }]);
  // 视频拖到最后（播放器停在 47.87）是另一回事：视频放完了，新队形接在队形 7 后面、排到视频之后（主人 2026-12-25）。队形 7 不动。
  const atEnd = planAddedFormation({ ...base, videoTime: 47.87 });
  assert.equal(atEnd.kind === "add" && atEnd.formation.videoTime, 49.9);
  if (atEnd.kind !== "add") return;
  assert.deepEqual(spans([...formations, atEnd.formation], holds).map((span) => [span.formationId, span.start, span.end]),
    [["a", 0, 5.2], ["b", 42.2, 47.9], ["new", 49.9, 50.9]]);
  assert.equal(planAddedFormation({ ...base, videoTime: 2 }).kind, "clash", "anywhere in the hold, not only near its moment");
  const between = planAddedFormation({ ...base, videoTime: 20 });
  assert.equal(between.kind, "add");
  if (between.kind !== "add") return;
  const after = spans([...formations, between.formation], holds);
  assert.deepEqual(after.filter((span) => !span.estimated).map((span) => [span.formationId, span.start, span.end]), [["a", 0, 5.2], ["b", 42.2, 47.9]],
    "the recognised holds are as long as before");
  // 人定的起止也一样算；只是推算出来的那一段（手工队形没定过起止）不拦。
  const set: Formation = { ...formation("c", 30), startTime: 28, endTime: 36 };
  const withSet = [...formations, set];
  assert.equal(planAddedFormation({ ...base, formations: withSet, ranges: spans(withSet, holds), videoTime: 35 }).kind, "clash");
  const loose = [...formations, formation("c", 30)];
  assert.equal(planAddedFormation({ ...base, formations: loose, ranges: spans(loose, holds), videoTime: 35 }).kind, "add");
});
