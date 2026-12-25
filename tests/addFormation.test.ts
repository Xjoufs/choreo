// 「加一个队形」只有一套规则（src/utils/addFormation.ts）：编辑器的「添加队形」和检查页的「加队形」都走它。
import assert from "node:assert/strict";
import test from "node:test";

import { buildFormationTimeline } from "../src/cv/formationTimeline";
import type { Formation } from "../src/types/formation";
import { addedFormationEffect, withFormationAdded, withFormationRemoved } from "../src/cv/planFormationRange";
import { addedFormationText, timeEffectText } from "../src/text/formationTimeText";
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

test("with a video, a moment that already has a formation adds after that formation; a moment after the video is fine", () => {
  const formations = [formation("a", 5)];
  const base = { formations, ranges: spans(formations), videoUri: "file:///v.mov", videoDuration: 30, formationId: "new" };
  // 盲审第九轮 3.3、4.25：打开一个队形，视频就停在它的时刻，这时点「添加」以前只会被拒绝。
  const parked = planAddedFormation({ ...base, videoTime: 5 + FORMATION_MIN_GAP - 0.01 });
  assert.equal(parked.kind === "add" && parked.formation.videoTime, 9, "four seconds after the start of the one it is parked on");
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
  // 还没到末尾、停在它中间：也接在它后面，说得出是谁。
  const inside = planAddedFormation({ ...base, videoTime: 45 });
  assert.deepEqual(inside.kind === "add" && [inside.formation.videoTime, inside.after], [50, last]);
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
// 第九轮复查：播着播着停下来，多半就停在一个队形中间。以前拒绝、教人先改时间；现在加在它后面，它的起止不动。
test("with a video, a moment inside another formation's time adds after that formation; a moment between two formations is free", () => {
  const formations = [formation("a", 4.1), formation("b", 44.8)];
  const holds = [{ linkedFormationId: "a", startTime: 0, endTime: 5.2 }, { linkedFormationId: "b", startTime: 42.2, endTime: 47.9 }];
  const base = { formations, ranges: spans(formations, holds), videoUri: "file:///v.mov", videoDuration: 48, formationId: "new" };
  const inside = planAddedFormation({ ...base, videoTime: 45.5 });
  assert.deepEqual(inside.kind === "add" && [inside.after?.formationId, inside.formation.videoTime, inside.shorten], ["b", 49.9, undefined]);
  // 视频拖到最后（播放器停在 47.87）是另一回事：视频放完了，新队形接在队形 7 后面、排到视频之后（主人 2026-12-25）。队形 7 不动。
  const atEnd = planAddedFormation({ ...base, videoTime: 47.87 });
  assert.equal(atEnd.kind === "add" && atEnd.formation.videoTime, 49.9);
  if (atEnd.kind !== "add") return;
  assert.deepEqual(spans([...formations, atEnd.formation], holds).map((span) => [span.formationId, span.start, span.end]),
    [["a", 0, 5.2], ["b", 42.2, 47.9], ["new", 49.9, 50.9]]);
  const early = planAddedFormation({ ...base, videoTime: 2 });
  assert.equal(early.kind === "add" && early.formation.videoTime, 7.2, "anywhere in the hold, not only near its moment");
  const between = planAddedFormation({ ...base, videoTime: 20 });
  assert.equal(between.kind, "add");
  if (between.kind !== "add") return;
  const after = spans([...formations, between.formation], holds);
  assert.deepEqual(after.filter((span) => !span.estimated).map((span) => [span.formationId, span.start, span.end]), [["a", 0, 5.2], ["b", 42.2, 47.9]],
    "the recognised holds are as long as before");
  // 人定的起止也一样算；只是推算出来的那一段（手工队形没定过起止）不算，就加在那一刻。
  const set: Formation = { ...formation("c", 30), startTime: 28, endTime: 36 };
  const withSet = [...formations, set];
  const afterSet = planAddedFormation({ ...base, formations: withSet, ranges: spans(withSet, holds), videoTime: 35 });
  assert.equal(afterSet.kind === "add" && afterSet.formation.videoTime, 38);
  const loose = [...formations, formation("c", 30)];
  const free = planAddedFormation({ ...base, formations: loose, ranges: spans(loose, holds), videoTime: 35 });
  assert.equal(free.kind === "add" && free.formation.videoTime, 35);
});

// 盲审第八轮 2.1 / 2.10：片尾加的第一个队形是 0:48–0:49，离上一个只有 0.1 秒；把它改到 0:50–0:54 以后再加一个，
// 又落在 0:48、插到它前面，改时间也越不过去。
test("片尾接着加：第一个也留出走位的时间，第二个接在第一个后面", () => {
  const seven = formation("seven", 44.8);
  const holds = [{ linkedFormationId: "seven", startTime: 42.2, endTime: 47.9 }];
  const video = { videoUri: "file:///v.mov", videoDuration: 48, formationId: "new" };
  const first = planAddedFormation({ ...video, formations: [seven], ranges: spans([seven], holds), videoTime: 48 });
  assert.equal(first.kind === "add" && first.formation.videoTime, 49.9, "队形 7 站到 0:47.9，留两秒走位");
  const tail: Formation = { ...formation("tail", 50), startTime: 50, endTime: 54 };
  const formations = [seven, tail];
  // 手工加的（没定过起止）也一样：反复拖到视频末尾再加，一个接一个往后排，不挤进前两个中间。
  const loose = [formation("a", 0), formation("b", 47.8), formation("c", 51.8)];
  const again = planAddedFormation({ ...video, formations: loose, ranges: spans(loose), videoTime: 48 });
  assert.equal(again.kind === "add" && again.formation.videoTime, 55.8);
  // 视频拖到最右（0:48），或者正停在片尾那个队形上（0:50）：都接在最后一个后面。
  for (const videoTime of [48, 47.9, 50, 52, 54]) {
    const next = planAddedFormation({ ...video, formations, ranges: spans(formations, holds), videoTime, copyFrom: tail });
    assert.equal(next.kind === "add" && next.formation.videoTime, 56, `停在 ${videoTime}`);
  }
});

// 盲审第八轮 4.7：手工编的舞比后来加的视频长，时间条停在 1:00 的空档里点「加队形」，加到了 0:48（视频末尾）。
test("视频比舞短：播放头停在视频之后的空档里，新队形就加在那一刻", () => {
  const own = (id: string, start: number, end: number): Formation => ({ ...formation(id, start), startTime: start, endTime: end });
  const formations = [own("a", 0, 10), own("b", 20, 30), own("c", 90, 100), own("d", 110, 120)];
  const at = (videoTime: number) => planAddedFormation({
    formations, ranges: spans(formations), videoUri: "file:///v.mov", videoDuration: 48, videoTime, formationId: "new" });
  const timeOf = (videoTime: number) => { const plan = at(videoTime); return plan.kind === "add" ? plan.formation.videoTime : plan.kind; };
  assert.equal(timeOf(60), 60);
  assert.equal(timeOf(48), 48, "视频末尾那一刻离前后都远：照放在那一刻");
  assert.equal(timeOf(95), 102, "停在队形 c 里：接在它后面、d 之前，不排到整支舞最后");
  assert.equal(timeOf(115), 122, "停在最后一个里：接在最后");
  assert.equal(timeOf(25), 32, "视频里面也一样：接在 b 后面");
});

// 盲审第八轮 4.1：A 0:00–0:10、B 0:20–0:30、C 1:00–1:10，选中 B 点「添加队形」，新队形排到最后（1:12）。
test("没有视频：新队形接在正开着的那个后面；后面放不下才排到最后", () => {
  const own = (id: string, start: number, end: number): Formation => ({ ...formation(id, start), startTime: start, endTime: end });
  const formations = [own("a", 0, 10), own("b", 20, 30), own("c", 60, 70)];
  const add = (list: Formation[], copyFrom?: Formation) => {
    const plan = planAddedFormation({ formations: list, ranges: spans(list), videoTime: 0, copyFrom, formationId: "new" });
    assert.equal(plan.kind, "add");
    return plan.kind === "add" ? [plan.placement, plan.formation.videoTime] : [];
  };
  assert.deepEqual(add(formations, formations[1]), ["insert", 32]);
  assert.deepEqual(add(formations, formations[2]), ["append", 72], "正开着最后一个：接在最后");
  assert.deepEqual(add(formations), ["append", 72], "没说开着哪个：接在最后");
  // 没定过起止的（每隔 4 秒一个）：挤在两个中间，三个各站一秒、各走一秒。
  const loose = [formation("a", 0), formation("b", 4), formation("c", 8)];
  assert.deepEqual(add(loose, loose[0]), ["insert", 2]);
  const plan = planAddedFormation({ formations: loose, ranges: spans(loose), videoTime: 0, copyFrom: loose[0], formationId: "new" });
  if (plan.kind !== "add") return;
  const after = [...loose, plan.formation].sort((a, b) => a.videoTime - b.videoTime);
  assert.deepEqual(spans(after).slice(0, 3).map((span) => [span.formationId, span.start, span.end]), [["a", 0, 1], ["new", 2, 3], ["b", 4, 6]]);
  assert.deepEqual(plan.formation.dancers, loose[0].dancers);
  // 再在 a 后面加一个就没地方了（只剩一秒）：排到最后，不把谁挤成一瞬间。
  assert.deepEqual(add(after, after[0]), ["append", 12]);
  // 前后两个定过起止、中间只留了两秒走位：从前一个的结尾借一秒。
  const tight = [own("a", 0, 8), own("b", 10, 15)];
  assert.deepEqual(add(tight, tight[0]), ["insert", 8], "前一个定好的结尾提前一秒，让出走过来的时间（盲审第九轮 3.3）");
  const borrowed = planAddedFormation({ formations: tight, ranges: spans(tight), videoTime: 0, copyFrom: tight[0], formationId: "new" });
  assert.deepEqual(borrowed.kind === "add" && borrowed.shorten, { formationId: "a", start: 0, end: 7 });
  // 前一个本来就只有两秒，再借就剩不到一半：还是排到最后。
  const brief = [own("a", 0, 2), own("b", 3, 8)];
  assert.deepEqual(add(brief, brief[0]), ["append", 10]);
});

// 盲审第九轮 3.3 / 3.4：在队形 3 点「添加」只得到「这个时刻已经有队形了」，要自己把视频拖进 0:19.1–0:20.9 那条约 14 像素宽的
// 空档；加出来只站 0.6 秒，提示只说「已添加」。
test("站在一个队形点「添加」：就加在它和下一个之间，放不下就从它的结尾借时间，并说清楚", () => {
  const formations = [formation("队形 3 · 方阵", 16), formation("队形 4 · 一排", 23)];
  const holds = [{ linkedFormationId: "队形 3 · 方阵", startTime: 13.8, endTime: 19.1 }, { linkedFormationId: "队形 4 · 一排", startTime: 20.9, endTime: 26.3 }];
  const ranges = spans(formations, holds);
  const base = { formations, ranges, videoUri: "file:///v.mov", videoDuration: 48, formationId: "new", copyFrom: formations[0] };
  const told = (plan: ReturnType<typeof planAddedFormation>) => {
    assert.equal(plan.kind, "add");
    if (plan.kind !== "add") throw new Error("not added");
    const after = withFormationAdded(formations, plan.formation, plan.shorten);
    const effect = addedFormationEffect(ranges, after, holds, 48, "new");
    return { spans: spans(after, holds).map((span) => [span.start, span.end]), text: timeEffectText(effect, (_name, position) => `队形 ${position}`) };
  };
  // 打开队形 3 时视频停在它的代表时刻，改完起止停在那一头，播到一半停在中间：都算「站在队形 3」。
  for (const videoTime of [16, 13.8, 19.1, 17.5]) {
    const { spans: times, text } = told(planAddedFormation({ ...base, videoTime }));
    assert.deepEqual(times, [[13.8, 17.9], [18.9, 19.9], [20.9, 26.3]], `停在 ${videoTime}`);
    assert.equal(text, "，队形 1 跟着改到 0:17.9 结束。这里只够站 1 秒，想久一点就把旁边的队形让开些");
  }
  // 特意拖进空档里：就放在那一刻；离前一个不到 1 秒，让前一个早一点结束，不然大家一下跳过来。
  const inGap = told(planAddedFormation({ ...base, videoTime: 19.6 }));
  assert.deepEqual(inGap.spans, [[13.8, 18.6], [19.6, 20.2], [20.9, 26.3]]);
  assert.match(inGap.text, /队形 1 跟着改到 0:18.6 结束。这里只够站 0.6 秒/);
  // 站在最后一个上：接在它后面，排到视频之后也行。
  const last = planAddedFormation({ ...base, videoTime: 23, copyFrom: formations[1] });
  assert.deepEqual(last.kind === "add" && [last.formation.videoTime, last.shorten], [28.3, undefined]);
});

// 盲审第九轮复查：开着队形 3、视频停在队形 4 里点「添加」，说「已加在队形 4 后面」，摆的却是队形 3 的站位，也没说从哪来，看着像加错了。
test("站位不是从它接着的那个队形复制来的：提示里总说清是哪一个；就是从它来的、又有别的要说，不重复", () => {
  const formations = [formation("a", 16), formation("b", 23), formation("c", 30)];
  const holds = [["a", 13.8, 19.1], ["b", 20.9, 26.3], ["c", 28, 32]].map(([id, start, end]) =>
    ({ linkedFormationId: id as string, startTime: start as number, endTime: end as number }));
  const ranges = spans(formations, holds);
  const said = (open: number, videoTime: number) => {
    const plan = planAddedFormation({ formations, ranges, videoUri: "file:///v.mov", videoDuration: 48, videoTime, copyFrom: formations[open], formationId: "new" });
    if (plan.kind !== "add") throw new Error("not added");
    assert.equal(plan.copiedFrom, formations[open]);
    const effect = addedFormationEffect(ranges, withFormationAdded(formations, plan.formation, plan.shorten), holds, 48, "new");
    return addedFormationText(plan, effect, (name) => name, formations[open].name);
  };
  assert.match(said(0, 23), /^已加在“b”后面（0:26），站位复制自“a”，b 跟着改到 0:25 结束。/);
  assert.match(said(1, 23), /^已加在“b”后面（0:26），b 跟着改到 0:25 结束。/);
  assert.match(said(0, 20), /^已在 0:20 添加队形，站位复制自“a”，a 跟着改到 0:19 结束。/);
  assert.equal(said(2, 30), "已加在“c”后面（0:34），站位复制自“c”", "没别的要说：照旧说一句");
});

test("前一个太短、借不出时间：不加，说清和哪一个挨得太近", () => {
  const own = (id: string, start: number, end: number): Formation => ({ ...formation(id, start), startTime: start, endTime: end });
  const formations = [own("a", 0, 2), own("b", 3, 8)];
  const plan = planAddedFormation({ formations, ranges: spans(formations), videoUri: "file:///v.mov", videoDuration: 48, videoTime: 0, formationId: "new" });
  assert.deepEqual(plan.kind === "no-room" && [plan.previous.formationId, plan.next.formationId], ["a", "b"]);
});

// 第九轮合并后复查：加一个队形借走前一个 1 秒，又把它删掉，前一个还停在借走后的时间。
test("删掉加进来的队形：借的时间还回去；借出去的那个后来改过、中间又隔了一个、存档里写坏了，都不动", () => {
  const formations = [formation("a", 16), formation("b", 23)];
  const lend = (list: Formation[]) => withFormationAdded(list, formation("new", 18.9), { formationId: "a", start: 13.8, end: 17.9 });
  const of = (list: Formation[], id = "a") => { const f = list.find((item) => item.formationId === id)!; return [f.startTime, f.endTime]; };

  const added = lend(formations);
  assert.deepEqual(of(added), [13.8, 17.9]);
  assert.deepEqual(withFormationRemoved(added, "new"), formations, "没定过起止的，又按识别出来的算");

  const own = [{ ...formations[0], startTime: 13, endTime: 20 }, formations[1]];
  assert.deepEqual(withFormationRemoved(lend(own), "new"), own, "人定过的起止照原样回来");

  const edited = added.map((item) => item.formationId === "a" ? { ...item, startTime: 14, endTime: 17 } : item);
  assert.deepEqual(of(withFormationRemoved(edited, "new")), [14, 17]);

  const between = [...added, formation("mid", 18.2)].sort((a, b) => a.videoTime - b.videoTime);
  assert.deepEqual(of(withFormationRemoved(between, "new")), [13.8, 17.9], "时间已经让给中间那个了");

  for (const borrowed of [null, 3, {}, { from: "a" }, { from: "a", start: 13.8, end: 17.9 }, { from: "a", start: 13.8, end: 17.9, before: { videoTime: "16" } }]) {
    const broken = added.map((item) => item.formationId === "new" ? { ...item, borrowed } as unknown as Formation : item);
    assert.deepEqual(of(withFormationRemoved(broken, "new")), [13.8, 17.9], JSON.stringify(borrowed));
  }
  assert.deepEqual(withFormationRemoved(formations, "b"), [formations[0]], "没借过时间的照旧只是去掉");
});
