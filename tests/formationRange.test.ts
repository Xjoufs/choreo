import assert from "node:assert/strict";
import test from "node:test";

import {
  buildFormationTimeline, formationRangeProblem, legendTrackKinds, ownRangeOf, snapTimeToBlock, stageAtTime, timelineDuration, timelineSegments,
} from "../src/cv/formationTimeline";
import { buildReviewSequence } from "../src/components/workflow/reviewSequenceModel";
import { planFormationRange, planOrderSwap } from "../src/cv/planFormationRange";
import { planAddedFormation } from "../src/utils/addFormation";
import { timeEffectText } from "../src/text/formationTimeText";
import { describeMoment } from "../src/text/stageMomentText";
import { importProjectJSON } from "../src/services/projectStorage";
import { choreographyReducer, initialChoreographyState, type ChoreographyState } from "../src/state/ChoreographyContext";
import type { Formation } from "../src/types/formation";

// 2026-12-25 主人定：「一个队形应该是多少秒到多少秒，这不是摆 pose，是在队形里跳舞」。
// 一个队形是一段时间：起止时间看得到、改得了，各页都从 buildFormationTimeline 取。
// 盲审第五轮 3.1 / 3.2：改队形页只能改一个时刻，改了一览里的起止不变；改到原范围外，队形变成 0 秒、前面多一段「空档」。

const formation = (id: string, time: number, extra: Partial<Formation> = {}): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: time, isAIGenerated: true, isManuallyEdited: false,
  dancers: [{ id: 1, name: "1", x: 40, y: 50 }, { id: 2, name: "2", x: 60, y: 50 }], ...extra,
});

/** 盲审预览用的那段视频的前三个队形：识别出来的站定段和代表时刻。 */
const F1 = formation("f1", 4.1);
const F2 = formation("f2", 8.7);
const F3 = formation("f3", 14.8);
const holds = [
  { linkedFormationId: "f1", startTime: 0, endTime: 5.2 },
  { linkedFormationId: "f2", startTime: 6.8, endTime: 12.2 },
  { linkedFormationId: "f3", startTime: 13.8, endTime: 19.1 },
];
const ranges = (formations: Formation[], spans = holds) =>
  buildFormationTimeline(formations, spans).map((block) => [block.formationId, block.start, block.end]);

const segment = (hold: typeof holds[number]) => ({
  segmentId: `segment-${hold.linkedFormationId}`, ...hold, representativeTime: (hold.startTime + hold.endTime) / 2,
  confidence: 0.9, lowConfidence: false, needsReview: false, expectedPeople: 2, detectedPeople: 2,
  sourceFrameTimestamps: [hold.startTime, hold.endTime], dancers: F1.dancers,
});
const transition = (from: Formation, to: Formation) => ({
  transitionId: `t-${from.formationId}-${to.formationId}`, fromFormationId: from.formationId, toFormationId: to.formationId,
  startTime: from.videoTime, endTime: to.videoTime, duration: to.videoTime - from.videoTime, needsReview: false, paths: [],
});
function recognisedState(): ChoreographyState {
  const formations = [F1, F2, F3];
  const transitions = [transition(F1, F2), transition(F2, F3)];
  return {
    ...initialChoreographyState,
    projectId: "p", videoMetadata: { duration: 48 } as ChoreographyState["videoMetadata"],
    choreography: { title: "t", formations },
    formationTransitions: transitions as unknown as ChoreographyState["formationTransitions"],
    autoAnalysis: {
      segments: holds.map(segment), formations, formationTransitions: transitions, frames: [],
    } as unknown as ChoreographyState["autoAnalysis"],
  };
}
const setRange = (state: ChoreographyState, formationId: string, startTime: number, endTime: number) =>
  choreographyReducer(state, { type: "SET_FORMATION_RANGE", payload: { formationId, startTime, endTime } });
const rangesOf = (state: ChoreographyState) => ranges(state.choreography.formations, state.autoAnalysis?.segments ?? []);

test("没改过的队形：起止时间就是识别出来的站定段", () => {
  assert.deepEqual(ranges([F1, F2, F3]), [["f1", 0, 5.2], ["f2", 6.8, 12.2], ["f3", 13.8, 19.1]]);
});

test("人定了起止时间，一览、跟视频看用的时间线就跟着变；前后两个队形不动", () => {
  const state = setRange(recognisedState(), "f2", 7.5, 12.7);
  assert.deepEqual(rangesOf(state), [["f1", 0, 5.2], ["f2", 7.5, 12.7], ["f3", 13.8, 19.1]]);
  const changed = state.choreography.formations.find((item) => item.formationId === "f2")!;
  assert.deepEqual([changed.startTime, changed.endTime, changed.videoTime, changed.isManuallyEdited], [7.5, 12.7, 8.7, false]);
  assert.equal(changed.nameEdited, undefined);
  assert.deepEqual(changed.dancers, F2.dancers, "仅改起止不改变站位，也不把这张卡当作手摆");
  assert.equal(buildFormationTimeline(state.choreography.formations, holds)[1].estimated, false);
});

test("自动名格式的手改名字不随读档时的旧 V 字修正改写", () => {
  const read = importProjectJSON(JSON.stringify({
    version: "2.0", project: { title: "彩虹桥", bpm: 120, timeSignature: "4/4", dancerCount: 2 },
    formations: [{ ...F2, name: "队形 2 · V 字形", nameEdited: true, shape: "v", templateId: "v-5" }],
  }))!;
  assert.equal(read.formations[0].name, "队形 2 · V 字形");
});

test("冲突来源只读回有效的原站定时间，不能用损坏的记录吞掉正常队形", () => {
  const origin = { startTime: 6.8, endTime: 12.2, representativeTime: 8.7 };
  const read = (value: unknown) => importProjectJSON(JSON.stringify({
    version: "2.0", project: { title: "彩虹桥", bpm: 120, timeSignature: "4/4", dancerCount: 2 },
    formations: [{ ...F2, nameEdited: "true", rebuildOrigin: value, startTime: 12.4, endTime: 13 }],
  }))!.formations[0];
  const good = read({ ...origin, thumbnail: "unused" });
  assert.deepEqual(good.rebuildOrigin, origin);
  assert.equal(good.nameEdited, undefined);
  for (const invalid of [null, { ...origin, startTime: -1 }, { ...origin, endTime: 6.8 },
    { ...origin, representativeTime: 20 }, { ...origin, representativeTime: "8.7" }]) {
    assert.equal(read(invalid).rebuildOrigin, undefined);
  }
});

test("代表画面时刻总在这一段里面：被甩到外面时贴到最近的一头，前后两段过渡标成待确认", () => {
  const state = setRange(recognisedState(), "f2", 10, 13);
  const changed = state.choreography.formations.find((item) => item.formationId === "f2")!;
  assert.equal(changed.videoTime, 10);
  assert.deepEqual(state.formationTransitions.map((item) => [item.startTime, item.endTime, item.needsReview]),
    [[4.1, 10, true], [10, 14.8, true]]);
});

test("改起止时间可以撤销", () => {
  const before = recognisedState();
  const after = setRange(before, "f2", 7.5, 13);
  const undone = choreographyReducer(after, { type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(rangesOf(undone), rangesOf(before));
  assert.equal(ownRangeOf(undone.choreography.formations[1]), null);
});

test("不能伸进前后两个队形、不能比 0.1 秒还短；不收的时候什么都不变", () => {
  const state = recognisedState();
  const timeline = buildFormationTimeline(state.choreography.formations, holds);
  assert.deepEqual(formationRangeProblem(timeline, "f2", 5, 12), { kind: "before-previous", limit: 5.2 });
  assert.deepEqual(formationRangeProblem(timeline, "f2", 7, 14), { kind: "after-next", limit: 13.8 });
  assert.deepEqual(formationRangeProblem(timeline, "f2", 9, 9), { kind: "too-short" });
  assert.deepEqual(formationRangeProblem(timeline, "f2", 9, 8), { kind: "too-short" });
  assert.deepEqual(formationRangeProblem(timeline, "f2", Number.NaN, 8), { kind: "invalid" });
  assert.deepEqual(formationRangeProblem(timeline, "nobody", 1, 2), { kind: "invalid" });
  // 正好顶到前后两个队形的边是可以的（要走动的话，时间线从前一个的结尾让出走位的时间，见第九轮 3.2）。
  assert.equal(formationRangeProblem(timeline, "f2", 5.2, 13.8), null);
  for (const [start, end] of [[5, 12], [7, 14], [9, 9], [Number.NaN, 8]] as const) assert.equal(setRange(state, "f2", start, end), state);
  assert.equal(setRange(state, "f2", 6.8, 12.2), state, "和现在的起止一样：不算改动");
});

test("盲审第五轮 3.2：把代表时刻改到后一个队形的站定段里，这个队形不再塌成 0 秒", () => {
  const moved = formation("f2", 14);
  const [, second, third] = buildFormationTimeline([F1, moved, F3], holds);
  assert.ok(second.end - second.start >= 0.3, `队形 2 是 ${second.start}–${second.end}`);
  assert.ok(third.start >= second.end - 1e-9, "和队形 3 不重叠");
});

test("手工队形（没有站定段）：起止是推算的，定了一个以后它前面那个推算的结束时间跟着让", () => {
  const manual = [formation("m1", 0), formation("m2", 10), formation("m3", 20)];
  const state: ChoreographyState = { ...initialChoreographyState, projectId: "p", choreography: { title: "t", formations: manual } };
  const before = buildFormationTimeline(manual, undefined);
  assert.ok(before.every((block) => block.estimated));
  // 可以早过前一个队形推算出来的结束时间，只要不早过它的开始。
  assert.equal(formationRangeProblem(before, "m2", 4, 12), null);
  assert.deepEqual(formationRangeProblem(before, "m2", 0, 12), { kind: "before-previous", limit: 0.1, previousStart: 0 },
    "拦住的是前一个队形的开始，不是列表上那个会让开的结束时间");
  const after = setRange(state, "m2", 4, 12);
  const timeline = buildFormationTimeline(after.choreography.formations, undefined);
  assert.deepEqual([timeline[1].start, timeline[1].end, timeline[1].estimated], [4, 12, false]);
  assert.ok(timeline[0].end <= 4 + 1e-9, `前一个队形推算到 ${timeline[0].end}`);
  assert.equal(after.choreography.formations[1].videoTime, 10, "代表时刻本来就在里面，不动");
});

test("存下来再打开，起止时间还在；读不成一段的（只有一头、结束不晚于开始）一起去掉", () => {
  const file = (formations: unknown[]) => JSON.stringify({
    version: "2.0", project: { title: "t", bpm: 120, timeSignature: "4/4", dancerCount: 2 }, formations, formationMarkers: [],
  });
  const kept = importProjectJSON(file([{ ...F2, startTime: 7.5, endTime: 13 }]));
  assert.deepEqual([kept?.formations[0].startTime, kept?.formations[0].endTime], [7.5, 13]);
  for (const broken of [{ startTime: 7.5 }, { startTime: 9, endTime: 9 }, { startTime: "7", endTime: 13 }, { startTime: -1, endTime: 5 }]) {
    const read = importProjectJSON(file([{ ...F2, ...broken }]))!;
    assert.equal("startTime" in read.formations[0], false, JSON.stringify(broken));
    assert.equal("endTime" in read.formations[0], false, JSON.stringify(broken));
  }
  const old = importProjectJSON(file([F2]))!;
  assert.equal("startTime" in old.formations[0], false, "旧项目原样打开");
});

// 主人 2026-12-25（盲审第六轮 2.1）：带视频的项目里，队形可以排到视频结束之后，视频放完以后只播队形。
// 以前结束时间一过视频长度就报「超出了视频长度」，视频比舞短的时候后面的队形排不进去。
test("队形可以排到视频结束之后：最后一个队形能拉长到视频之外，也能整段排在视频之后", () => {
  const state = recognisedState();   // 视频 48 秒，最后一个队形 f3 从 13.8 秒开始
  const longer = setRange(state, "f3", 14, 55);
  assert.deepEqual(rangesOf(longer)[2], ["f3", 14, 55], "结束时间过了视频末尾，照收");
  const formations = [...state.choreography.formations, formation("coda", 52)];
  const later = choreographyReducer(state, { type: "INSERT_FORMATION", payload: formation("coda", 52) });
  assert.deepEqual(later.choreography.formations.map((item) => item.formationId), ["f1", "f2", "f3", "coda"], "视频之后的时刻也能加队形");
  // 排在视频之后的队形，推算的站定时长和没有视频时一样（一秒），不被压成一小段。
  const coda = buildFormationTimeline(formations, holds, 48)[3];
  assert.deepEqual([coda.start, coda.end], [52, 53]);
  const moved = setRange(later, "coda", 50, 58);
  assert.deepEqual(rangesOf(moved)[3], ["coda", 50, 58]);
  assert.equal(timelineDuration(buildFormationTimeline(moved.choreography.formations, holds, 48), 48), 58, "整条时间轴跟着变长");
});

// 盲审第六轮 2.7：视频（0:48）拖到最后点「添加」，新队形写成 0:47.87–0:48.87；打开时间框不改直接点「确定」，
// 报「超出了视频长度（0:48）」。页面自己给出的起止被自己拦了。
test("在视频里面开始的最后一个队形，推算的结束不超过视频末尾；原样确认不算改", () => {
  const late = formation("late", 47.2);
  const formations = [F1, F2, F3, late];
  assert.deepEqual(ranges(formations)[3], ["late", 47.2, 48.2], "不知道视频多长：站最短的一秒");
  const block = (time: number, duration: number) => buildFormationTimeline([F1, formation("late", time)], holds, duration)[1];
  assert.deepEqual([block(47.2, 48).start, block(47.2, 48).end], [47.2, 48]);
  assert.deepEqual([block(30, 48).start, block(30, 48).end], [30, 31], "离末尾还远的不受影响");
  // 离末尾不到最短的一段：仍然成一段（比视频长出一点点），原样确认照样通过。
  const edge = buildFormationTimeline([F1, formation("late", 47.95)], holds, 48);
  assert.ok(edge[1].end > edge[1].start);
  assert.equal(formationRangeProblem(edge, "late", edge[1].start, edge[1].end), null);
  // 正好在视频末尾开始的队形已经是「视频之后」的了：照常站一秒。
  assert.deepEqual([block(48, 48).start, block(48, 48).end], [48, 49]);
  // 没传视频长度算出来的那一段（47.2–48.2）原样确认通过；动了一头，另一头照样要合规矩。
  const loose = buildFormationTimeline(formations, holds);
  assert.equal(formationRangeProblem(loose, "late", 47.2, 48.2), null);
  assert.deepEqual(formationRangeProblem(loose, "late", 13, 48.2), { kind: "before-previous", limit: loose[2].end });
});

// 盲审第六轮 2.4：手工项目，队形 2 定成 0:04–0:08、队形 3 定成 0:20–0:30。0:11 时标题写「空档：队形 2 之后，这段没有识别到
// 站定的队形」，人停在队形 2 的位置，0:17 才开始走；一览的图例也列着「空档」。人写的「到 0:08」就是大家开始走的时刻。
test("人定了结束时间的队形：从那一刻起就是换位，一直走到下一个队形开始；手工项目里不出「空档」", () => {
  const there = [{ id: 1, name: "1", x: 20, y: 30 }, { id: 2, name: "2", x: 80, y: 70 }];
  const manual = [formation("a", 0), formation("b", 4, { startTime: 4, endTime: 8 }), formation("c", 20, { startTime: 20, endTime: 30, dancers: there })];
  const timeline = buildFormationTimeline(manual, undefined);
  assert.deepEqual(timeline.map((block) => [block.start, block.end]), [[0, 2], [4, 8], [20, 30]]);
  const at = (time: number) => stageAtTime(timeline, time);
  assert.deepEqual([at(11).phase, at(11).block?.formationId, at(11).next?.formationId], ["move", "b", "c"]);
  assert.equal(describeMoment(at(11)), "换位中：队形 b → 队形 c");
  assert.equal(at(8.5).phase, "move", "0:08 一过就在走");
  // 匀着走完这 12 秒：到一半（0:14）时正好走到一半。
  assert.ok(Math.abs(at(14).dancers[0].x - (40 + 20) / 2) < 1e-6);
  assert.equal(at(14).progress, 0.5);
  /** 两个队形之间的时段（站定、最后一个队形之后的不列）。 */
  const between = (blocks: typeof timeline) => timelineSegments(blocks, 30)
    .filter((segment) => segment.kind !== "hold" && segment.kind !== "after").map((segment) => [segment.kind, segment.start, segment.end]);
  assert.deepEqual(between(timeline), [["move", 2, 4], ["move", 8, 20]]);
  assert.deepEqual(legendTrackKinds(timeline, { realPaths: false }), { still: false, gap: false }, "时间条上没有空档，图例也不列");

  // 没定过起止的手工队形照旧：站到下一个队形前留出走位的时间（最多 3 秒），中间也没有空档。
  const loose = buildFormationTimeline([formation("a", 0), formation("b", 4), formation("c", 20)], undefined);
  assert.deepEqual(between(loose), [["move", 2, 4], ["move", 17, 20]]);
  assert.deepEqual(legendTrackKinds(loose, { realPaths: false }), { still: false, gap: false });

  // 识别出来的站定段后面照旧：没识别到站定的那一段是空档，最后 3 秒换位，图例列「空档」。
  const recognised = buildFormationTimeline([F1, F3], holds);
  assert.deepEqual(between(recognised), [["gap", 5.2, 10.8], ["move", 10.8, 13.8]]);
  assert.equal(describeMoment(stageAtTime(recognised, 8)), "空档：队形 f1 之后，这段没有识别到站定的队形");
  assert.deepEqual(legendTrackKinds(recognised, { realPaths: false }), { still: false, gap: true });
  // 识别的项目里人把队形 1 的结束定在 0:04：从 0:04 起就是换位。
  const set = buildFormationTimeline([{ ...F1, videoTime: 3, startTime: 0, endTime: 4 }, F3], holds);
  assert.deepEqual(between(set), [["move", 4, 13.8]]);
});

// 盲审第六轮 3.4：把第一个队形改成 0:02 开始，在时间条最左端点一下，跳到 0:04（它的代表时刻）。48 秒的视频在手机上
// 2 秒只有十几个点宽，这段空白整个落在「离队形块不到 14 点就吸过去」的范围里，点哪儿都被吸走，回不到开头。
test("点时间条：第一个队形之前、最后一个队形之后的空白里，点得离时间条那一头更近就留在原处", () => {
  const first = { ...F1, startTime: 2, endTime: 5.2 };
  const timeline = buildFormationTimeline([first, F2, F3], holds);
  const segments = timelineSegments(timeline, 48);
  const tolerance = 2;
  for (const given of [undefined, segments]) {
    assert.equal(snapTimeToBlock(timeline, 0.1, tolerance, given), 0.1, "最左端：这是要回开头");
    assert.equal(snapTimeToBlock(timeline, 0.9, tolerance, given), 0.9);
    assert.equal(snapTimeToBlock(timeline, 1.4, tolerance, given), 4.1, "紧挨着队形块的那一半照旧吸到它上面");
  }
  // 末尾也一样：要知道时间条到哪儿结束（给了时段才知道）。
  assert.equal(snapTimeToBlock(timeline, 19.6, tolerance, segments), 14.8, "紧挨着最后一个队形：吸到它上面");
  const tail = buildFormationTimeline([F1, F2, F3], holds);
  const short = timelineSegments(tail, 21);
  assert.equal(snapTimeToBlock(tail, 20.8, tolerance, short), 20.8, "离结尾更近：留在原处");
  assert.equal(snapTimeToBlock(tail, 19.5, tolerance, short), 14.8);
  // 两个队形之间的空白不变：离哪个近吸到哪个。
  assert.equal(snapTimeToBlock(timeline, 12.5, tolerance), 8.7);
  assert.equal(snapTimeToBlock(timeline, 13.5, tolerance), 14.8);
});


test("two neighbouring formations that read the same are told apart by their numbers", () => {
  const named = (id: string, name: string, startTime: number, endTime: number) => formation(id, startTime, { name, startTime, endTime });
  const line = (first: string, second: string) => describeMoment(stageAtTime(buildFormationTimeline([named("a", first, 0, 2), named("b", second, 5, 8)], undefined), 3.5));
  assert.equal(line("副歌", "副歌"), "换位中：队形 1 → 队形 2");
  assert.equal(line("Second verse left", "Second verse right"), "换位中：队形 1 → 队形 2", "the same once shortened");
  assert.equal(line("主歌", "副歌"), "换位中：主歌 → 副歌");
});

test("盲审第七轮：改了时间，自动名「新队形 0:49」里的时刻跟着改；形状、副本照留，人起的名字不动", () => {
  const names = ["新队形 0:10", "新队形 0:20 · 一排", "副歌 0:30", "新队形 0:40 (副本)"];
  const formations = names.map((name, index) => ({ ...formation(`m${index}`, (index + 1) * 10), name }));
  let state: ChoreographyState = { ...initialChoreographyState, projectId: "p", choreography: { title: "t", formations } };
  const nameOf = (id: string) => state.choreography.formations.find((item) => item.formationId === id)!.name;
  state = setRange(state, "m0", 4, 12);
  assert.equal(nameOf("m0"), "新队形 0:04", "和列表上写的开始时间一样");
  state = setRange(state, "m1", 15.4, 25);
  assert.equal(nameOf("m1"), "新队形 0:15 · 一排");
  state = setRange(state, "m2", 28, 33);
  assert.equal(nameOf("m2"), "副歌 0:30");
});

// 盲审第八轮 4.1：A 0:00–0:10、B 0:20–0:30、C 1:00–1:10，再加一个，填 0:40–0:50 被拦：
// 「最早只能从 1:10 开始：前一个队形站到那时」。那一段明明空着；想把两段对调也只能删了重摆。
const byHand = (id: string, startTime: number, endTime: number) =>
  formation(id, startTime, { isAIGenerated: false, startTime, endTime, name: `队形 ${id}` });
test("手工队形：改到一段空着的时间就排到那里去，先后跟着时间走，可以撤销", () => {
  const formations = [byHand("1", 0, 10), byHand("2", 20, 30), byHand("3", 60, 70), byHand("4", 72, 73)];
  const state: ChoreographyState = {
    ...initialChoreographyState, projectId: "p", choreography: { title: "t", formations },
    formationTransitions: [transition(formations[1], formations[2]), transition(formations[2], formations[3])] as unknown as ChoreographyState["formationTransitions"],
  };
  const inserted = setRange(state, "4", 40, 50);
  assert.deepEqual(rangesOf(inserted), [["1", 0, 10], ["2", 20, 30], ["4", 40, 50], ["3", 60, 70]]);
  assert.deepEqual(inserted.choreography.formations.map((item) => [item.formationId, item.videoTime]), [["1", 0], ["2", 20], ["4", 40], ["3", 60]]);
  assert.deepEqual(inserted.formationTransitions.map((item) => item.toFormationId), ["3"], "不再相邻的过渡去掉，没有倒着走的时间");
  assert.deepEqual(rangesOf(choreographyReducer(inserted, { type: "UNDO_FORMATION_EDIT" })), rangesOf(state));
  // 往后挪也一样：开头那个挪到最后。
  assert.deepEqual(rangesOf(setRange(state, "1", 80, 90)).map(([id]) => id), ["2", "3", "4", "1"]);
});

test("手工队形：那一段有别人站着就不收，说的是挡在那里的那一个", () => {
  const formations = [byHand("1", 0, 10), byHand("2", 20, 30), byHand("3", 60, 70), byHand("4", 72, 73)];
  const timeline = buildFormationTimeline(formations, undefined);
  const problem = (start: number, end: number) => formationRangeProblem(timeline, "4", start, end);
  assert.deepEqual(problem(25, 40), { kind: "before-previous", limit: 30 }, "开头落在 2 里面：等它站完");
  assert.deepEqual(problem(40, 65), { kind: "after-next", limit: 60 }, "结尾伸进 3 里面：在它开始之前结束");
  assert.deepEqual(problem(65, 73), { kind: "before-previous", limit: 70 });
  assert.deepEqual(problem(50, 80), { kind: "before-previous", limit: 70 }, "整个盖住 3，它现在排在前面");
  assert.deepEqual(formationRangeProblem(timeline, "1", 15, 40), { kind: "after-next", limit: 20 }, "整个盖住 2，它现在排在后面");
  assert.deepEqual(formationRangeProblem(timeline, "2", 60, 70), { kind: "after-next", limit: 60 }, "正好撞上现在的下一个：照现在的先后说");
  assert.equal(problem(30, 60), null);
  // 没定过结束的只留住它开始的那一下，后面推算的会让开。
  const loose = buildFormationTimeline([byHand("1", 0, 10), formation("2", 20), formation("3", 60), byHand("4", 72, 73)], undefined);
  assert.equal(formationRangeProblem(loose, "4", 25, 30), null);
  assert.deepEqual(formationRangeProblem(loose, "4", 20, 30), { kind: "before-previous", limit: 20.1, previousStart: 20 });
});

test("识别出来的队形不能越过前后两个；同一个作品里手工加的可以", () => {
  const state = recognisedState();
  assert.equal(setRange(state, "f2", 30, 35), state);
  const coda = choreographyReducer(state, { type: "INSERT_FORMATION", payload: byHand("coda", 40, 45) });
  const moved = setRange(coda, "coda", 5.5, 6.5);
  assert.deepEqual(rangesOf(moved).map(([id]) => id), ["f1", "coda", "f2", "f3"]);
  assert.equal(moved.formationTransitions.length, 2, "识别出来的过渡留着");
  assert.deepEqual(formationRangeProblem(buildFormationTimeline(coda.choreography.formations, holds), "coda", 10, 13), { kind: "before-previous", limit: 12.2 });
});

// ---- 盲审第九轮 3.2：结束时间填到下一个的开始，换位时间是 0，大家在台上瞬移 ----
const spread = (id: string, time: number, xs: [number, number], extra: Partial<Formation> = {}) =>
  formation(id, time, { dancers: [{ id: 1, name: "1", x: xs[0], y: 50 }, { id: 2, name: "2", x: xs[1], y: 50 }], ...extra });

test("给走位让出卡尾后，点回这一张的落点还在本卡内，保留原视频代表帧和整段步行时间",()=>{
  for (const stamp of [5.2,5.21,5.29,5.48,5.87]) {
    const left=spread("f1",stamp,[40,60]),right=spread("f2",7.8,[20,80],{startTime:6.21,endTime:8.8});
    const cards=[left,right],saved=structuredClone(cards);
    const segments=[{linkedFormationId:"f1",startTime:3.91,endTime:6.1},
      {linkedFormationId:"f2",startTime:7.2,endTime:8.8}];
    const timeline=buildFormationTimeline(cards,segments,10);
    assert.deepEqual([timeline[0].end,timeline[0].endBeforeWalk,timeline[1].start],[5.2,6.1,6.21]);
    assert.equal(timeline[0].time,5.2);
    assert.equal(buildReviewSequence(cards,[],timeline)[0].time,5.2);
    assert.equal(buildReviewSequence(cards,[])[0].time,stamp);
    assert.equal(snapTimeToBlock(timeline,5.25,.2),5.2);
    assert.equal(stageAtTime(timeline,timeline[0].time).phase,"hold");
    assert.equal(stageAtTime(timeline,5.25).phase,"move");
    assert.deepEqual(cards,saved);
    assert.equal(buildFormationTimeline([left],segments,10)[0].time,stamp);
  }
});

test("队形的结束填到下一个的开始：最后 1 秒让出来走位，大家走过去，不是一下跳过去", () => {
  const moving = [spread("f1", 4.1, [40, 60]), spread("f2", 8.7, [20, 80]), spread("f3", 14.8, [45, 55])];
  const base = recognisedState();
  const state = setRange({ ...base, choreography: { ...base.choreography, formations: moving } }, "f2", 6.8, 13.8);
  const timeline = buildFormationTimeline(state.choreography.formations, holds);
  assert.deepEqual([timeline[1].start, timeline[1].end, timeline[1].endBeforeWalk], [6.8, 12.8, 13.8]);
  assert.deepEqual([timeline[2].start, timeline[2].end], [13.8, 19.1], "后一个队形不动：到位的时刻常常是踩着拍子的");
  const middle = stageAtTime(timeline, 13.3);
  const one = middle.dancers.find((dancer) => dancer.id === 1)!;
  assert.ok(one.x > 21 && one.x < 44, `1 号正在路上，得到 ${one.x}`);
  assert.ok(timelineSegments(timeline, 48).some((item) => item.kind === "move" && item.start >= 12.8 - 1e-6 && item.end <= 13.8 + 1e-6));
  // 存的还是人填的；能填到哪仍按人填的算，不会一次一秒地吃进来。
  assert.equal(state.choreography.formations[1].endTime, 13.8);
  assert.deepEqual(formationRangeProblem(timeline, "f3", 13.5, 19.1), { kind: "before-previous", limit: 13.8 });

  // 后一个的开始提前到前一个识别出来的结束：也是前一个让。
  const early = setRange({ ...base, choreography: { ...base.choreography, formations: moving } }, "f3", 12.2, 19.1);
  assert.deepEqual(rangesOf(early).slice(1), [["f2", 6.8, 11.2], ["f3", 12.2, 19.1]]);
});

test("一个八拍一个队形、首尾相接地填：每一段最后 1 秒走位；很短的那段让一半；识别出来、没改过的不让", () => {
  const own = (id: string, startTime: number, endTime: number, xs: [number, number]) => spread(id, startTime, xs, { startTime, endTime });
  const counted = [own("a", 0, 8, [40, 60]), own("b", 8, 16, [20, 80]), own("c", 16, 16.8, [45, 55]), own("d", 16.8, 24, [10, 90])];
  assert.deepEqual(ranges(counted, []), [["a", 0, 7], ["b", 8, 15], ["c", 16, 16.4], ["d", 16.8, 24]]);
  // 盲审第十轮 2.1：以前站位一样就不让，后来拖一下 b 里的人，a 填好的结束就悄悄从 0:08 变成 0:07。让不让只看时间。
  const still = [own("a", 0, 8, [40, 60]), own("b", 8, 16, [40, 60])];
  const moved = [still[0], { ...still[1], dancers: still[1].dancers.map((dancer) => ({ ...dancer, y: dancer.y - 20 })) }];
  assert.deepEqual(ranges(still, []), [["a", 0, 7], ["b", 8, 16]]);
  assert.deepEqual(ranges(moved, []), ranges(still, []));
  const tight = [{ linkedFormationId: "f1", startTime: 0, endTime: 5.2 }, { linkedFormationId: "f2", startTime: 5.5, endTime: 12 }];
  assert.deepEqual(ranges([spread("f1", 4, [40, 60]), spread("f2", 8, [20, 80])], tight), [["f1", 0, 5.2], ["f2", 5.5, 12]], "视频里就是走得这么快");
});

// 盲审第九轮 2.11 / 3.5：改后一个队形的开始，前一个推算出来的结束跟着变（0:14 → 0:12.5），提示只说「时间已改为 0:13–0:17」。
test("改时间动到了别的队形，说得出是哪一个、改到几秒；加出来的队形和改时间是同一步撤销", () => {
  const nameOf = (_name: string, position: number) => `队形 ${position}`;
  const manual = [spread("a", 0, [40, 60]), spread("b", 4, [20, 80]), spread("c", 12, [45, 55]), spread("d", 16, [10, 90])];
  const plan = planFormationRange(manual, undefined, 48, { formationId: "d", startTime: 13, endTime: 17 })!;
  assert.deepEqual([plan.own.start, plan.own.end], [13, 17]);
  assert.equal(timeEffectText(plan, nameOf), "，队形 3 跟着改到 0:12.5 结束");
  // 往后挪也一样：前一个站得更久了。
  const later = planFormationRange(manual, undefined, 48, { formationId: "d", startTime: 18, endTime: 20 })!;
  assert.match(timeEffectText(later, nameOf), /^，队形 3 跟着改到 0:1\d(\.\d)? 结束$/);
  // 没动到别人：什么都不多说。
  const alone = planFormationRange([F1, F2, F3], holds, 48, { formationId: "f2", startTime: 7.5, endTime: 12 })!;
  assert.equal(timeEffectText(alone, nameOf), "");
  // 自己的结束让出了走位的时间，也说。
  const full = planFormationRange([spread("f1", 4.1, [40, 60]), spread("f2", 8.7, [20, 80]), spread("f3", 14.8, [45, 55])], holds, 48,
    { formationId: "f2", startTime: 6.8, endTime: 13.8 })!;
  assert.equal(timeEffectText(full, nameOf), "，最后 1 秒留给大家走到下一个队形");
  // 只改了开始、整段往后挪，后面放不下，结束是替人缩短的：说只够站几秒。人自己填这么短的不说（第九轮复查）。
  const brief = planFormationRange([F1, F2, F3], holds, 48, { formationId: "f2", startTime: 12.5, endTime: 13.1 })!;
  assert.equal(timeEffectText(brief, nameOf), "");
  assert.equal(timeEffectText({ ...brief, cramped: true }, nameOf), "。这里只够站 0.6 秒，想久一点就把旁边的队形让开些");

  const state = recognisedState();
  const added = choreographyReducer(state, { type: "INSERT_FORMATION", payload: formation("new", 12) });
  assert.equal(added.choreography.formations.find(f => f.formationId === "f2")!.isManuallyEdited, false, "给新卡让路不算重新摆过");
  assert.deepEqual(rangesOf(added).slice(1, 3), [["f2", 6.8, 11], ["new", 12, 12.9]]);
  assert.deepEqual(rangesOf(choreographyReducer(added, { type: "UNDO_FORMATION_EDIT" })), rangesOf(state));
});

// 盲审第十轮 2.4：在 0:24–0:40 的副歌后面加一个（占了它最后 3 秒），再把新的挪到 1:00，副歌一直停在 0:37。
test("加队形时占了前一个的结尾：新的挪走或删掉，前一个自己回到原来的结束，提示里也说", () => {
  const nameOf = (_name: string, position: number) => `队形 ${position}`;
  const own = (id: string, startTime: number, endTime: number) => formation(id, startTime, { startTime, endTime });
  const base = { ...recognisedState(), autoAnalysis: null, formationTransitions: [] } as unknown as ChoreographyState;
  const typed = { ...base, choreography: { ...base.choreography, formations: [own("verse", 8, 24), own("chorus", 24, 40), own("bridge", 40, 52)] } };
  const spansOf = (state: ChoreographyState) => ranges(state.choreography.formations, []);
  const added = choreographyReducer(typed, { type: "INSERT_FORMATION", payload: formation("copy", 38) });
  assert.deepEqual(spansOf(added), [["verse", 8, 23], ["chorus", 24, 37], ["copy", 38, 39], ["bridge", 40, 52]]);
  // 新的那个自己的起止照样能改：前后都按现在的样子算。
  assert.deepEqual(spansOf(setRange(added, "copy", 37.5, 39)).slice(1, 3), [["chorus", 24, 36.5], ["copy", 37.5, 39]]);
  assert.deepEqual(formationRangeProblem(buildFormationTimeline(added.choreography.formations, []), "copy", 30, 39), { kind: "before-previous", limit: 37 });
  // 只改副歌的开始：结束框里写着 0:37，没动过，原来的 0:40 不丢。
  const later = setRange(added, "chorus", 25, 37);
  assert.deepEqual(spansOf(later)[1], ["chorus", 25, 37]);

  const away = planFormationRange(added.choreography.formations, [], null, { formationId: "copy", startTime: 60, endTime: 70 })!;
  assert.equal(timeEffectText(away, nameOf), "，队形 2 跟着改到 0:39 结束");
  assert.deepEqual(spansOf(setRange(added, "copy", 60, 70)), [["verse", 8, 23], ["chorus", 24, 39], ["bridge", 40, 52], ["copy", 60, 70]]);
  assert.deepEqual(spansOf(setRange(later, "copy", 60, 70))[1], ["chorus", 25, 39]);
  assert.deepEqual(spansOf(choreographyReducer(added, { type: "DELETE_FORMATION", payload: "copy" })), spansOf(typed));
});

test("加在识别出来的队形站着的那段里：代表时刻留在它前面，先后不反；挪走以后回到识别出来的起止", () => {
  const state = recognisedState();
  const late = { ...state, choreography: { ...state.choreography, formations: state.choreography.formations.map((item) =>
    item.formationId === "f2" ? { ...item, videoTime: 12.1 } : item) } };
  const added = choreographyReducer(late, { type: "INSERT_FORMATION", payload: formation("new", 11.5) });
  assert.deepEqual(rangesOf(added).slice(1, 3), [["f2", 6.8, 10.5], ["new", 11.5, 12.6]]);
  const f2 = added.choreography.formations.find((item) => item.formationId === "f2")!;
  assert.deepEqual([f2.videoTime, f2.startTime, f2.endTime], [10.5, undefined, undefined]);
  assert.deepEqual(rangesOf(setRange(added, "new", 30, 35))[1], ["f2", 6.8, 12.2]);
});

test("添加计划从上一张借时间时，以让路后的代表时刻判断间距，不能提示已添加却没有新卡", () => {
  for (const time of [11.4, 11.8, 12.1]) {
    const state = recognisedState();
    const middle = { ...F2, videoTime: time };
    const formations = [F1, middle, F3];
    const before = { ...state, choreography: { ...state.choreography, formations } };
    const plan = planAddedFormation({ formations, ranges: buildFormationTimeline(formations, holds), videoUri: "file:///test.mov",
      videoTime: time, videoDuration: 48, formationId: "new", copyFrom: middle });
    assert.ok(plan.kind === "add" && plan.placement === "insert");
    assert.equal(plan.formation.videoTime, 11.8);
    const added = choreographyReducer(before, { type: "INSERT_FORMATION", payload: plan.formation });
    assert.deepEqual(added.choreography.formations.map(f => [f.formationId, f.videoTime]), [["f1", 4.1], ["f2", 10.8], ["new", 11.8], ["f3", 14.8]]);
    const undo = choreographyReducer(added, { type: "UNDO_FORMATION_EDIT" });
    assert.deepEqual(undo.choreography.formations, formations);
  }
});

test("插入新卡时原卡代表时刻提前，进入原卡的过渡不能还走到旧时刻", () => {
  const state = recognisedState();
  const middle = { ...F2, videoTime: 12.1 };
  const formations = [F1, middle, F3];
  const transitions = [transition(F1, middle), transition(middle, F3)] as unknown as ChoreographyState["formationTransitions"];
  const before = { ...state, choreography: { ...state.choreography, formations }, formationTransitions: transitions,
    autoAnalysis: { ...state.autoAnalysis!, formations, formationTransitions: transitions } };
  const after = choreographyReducer(before, { type: "INSERT_FORMATION", payload: formation("new", 11.5) });
  for (const incoming of [after.formationTransitions[0], after.autoAnalysis!.formationTransitions[0]]) {
    assert.equal(incoming.endTime, 10.5);
    assert.equal(incoming.duration, 10.5 - 4.1);
    assert.equal(incoming.needsReview, true);
  }
  assert.equal(after.formationTransitions[1].fromFormationId, "new");
  assert.equal(after.formationTransitions[1].needsReview, false);
  const undo = choreographyReducer(after, { type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(undo.formationTransitions, transitions);
  assert.deepEqual(undo.autoAnalysis!.formationTransitions, transitions);
});

// 盲审第十轮 2.2：桥段要排到副歌前面，先改哪一个都被另一个挡住，提示教的办法也走不通。
test("和紧挨着的手工队形对调先后：填的那个照填，另一个长短不变、挪到空出来的地方；一步撤销", () => {
  const own = (id: string, startTime: number, endTime: number) => formation(id, startTime, { startTime, endTime });
  const list = [own("verse", 8, 24), own("chorus", 24, 40), own("bridge", 40, 52), own("last", 52, 70)];
  const plan = (id: string, startTime: number, endTime: number, formations = list) =>
    planOrderSwap(formations, undefined, null, { formationId: id, startTime, endTime });
  const spansAfter = (found: ReturnType<typeof plan>) => found && ranges([...found.formations].sort((a, b) => a.videoTime - b.videoTime), []);
  const earlier = plan("bridge", 24, 36);
  assert.deepEqual(spansAfter(earlier), [["verse", 8, 23], ["bridge", 24, 35], ["chorus", 36, 51], ["last", 52, 70]]);
  assert.deepEqual([earlier!.own.index, earlier!.swapped.index, earlier!.swapped.start], [2, 3, 36]);
  // 从另一头填也行：副歌往后挪，桥段补到前面。
  assert.deepEqual(spansAfter(plan("chorus", 36, 52)), [["verse", 8, 23], ["bridge", 24, 35], ["chorus", 36, 51], ["last", 52, 70]]);
  // 照页面上写着的结束填（桥段写的是 0:51，最后 1 秒让给了走位）：也算盖过了它。
  assert.deepEqual(spansAfter(plan("chorus", 36, 51)), [["verse", 8, 23], ["bridge", 24, 35], ["chorus", 36, 51], ["last", 52, 70]]);
  assert.equal(plan("chorus", 36, 50), null, "只盖住一部分，不是想换");
  // 填得短一点：另一个顶到原来那一段的末尾，不留在半中间。
  assert.deepEqual(spansAfter(plan("bridge", 24, 34))!.slice(1, 3), [["bridge", 24, 34], ["chorus", 36, 51]]);
  // 放不下、越过不止一个、只是把一头伸长、本来就空着：都不是对调。
  assert.equal(plan("bridge", 24, 38), null, "副歌放不回去");
  assert.equal(plan("bridge", 8, 20), null, "越过了两个");
  assert.equal(plan("bridge", 30, 52), null);
  assert.equal(plan("chorus", 24, 45), null);
  assert.equal(plan("last", 80, 90), null);
  // 起止没定过的（一个接一个加出来的）：换到对方原来开始的时刻。
  const loose = [formation("1", 0), formation("2", 4), formation("3", 8), formation("4", 12)];
  assert.deepEqual(spansAfter(plan("3", 4, 6, loose)), [["1", 0, 2], ["3", 4, 6], ["2", 8, 10], ["4", 12, 13]]);
  // 识别出来的先后是视频里的，不换。
  assert.equal(planOrderSwap([F1, F2, F3], holds, 48, { formationId: "f3", startTime: 6.8, endTime: 12 }), null);

  const base = { ...recognisedState(), autoAnalysis: null, formationTransitions: [] } as unknown as ChoreographyState;
  const state = { ...base, choreography: { ...base.choreography, formations: list } };
  const swap = { formationId: "bridge", startTime: 24, endTime: 36 };
  assert.equal(choreographyReducer(state, { type: "SET_FORMATION_RANGE", payload: swap }), state, "没问过人就不换");
  const swapped = choreographyReducer(state, { type: "SET_FORMATION_RANGE", payload: swap, swapOrder: true });
  assert.deepEqual(swapped.choreography.formations.map((item) => [item.formationId, item.startTime, item.endTime]),
    [["verse", 8, 24], ["bridge", 24, 36], ["chorus", 36, 52], ["last", 52, 70]]);
  assert.deepEqual(choreographyReducer(swapped, { type: "UNDO_FORMATION_EDIT" }).choreography.formations, list);
});

// 盲审第九轮 3.14：在队形 3 和 4 之间加了一个，检查页还说「只差从「队形 3」走到这里的这段过渡」。
test("两个队形之间加进来、或挪进来一个：走到后一个的过渡从它算起，撤销后回到原来的", () => {
  const steps = (state: ChoreographyState) => state.formationTransitions.map((item) => [item.fromFormationId, item.toFormationId, item.startTime, item.endTime, item.needsReview]);
  const base = recognisedState();
  const pending = { ...base, formationTransitions: base.formationTransitions.map((item) => ({ ...item, needsReview: item.toFormationId === "f3" })) };
  const added = choreographyReducer(pending, { type: "INSERT_FORMATION", payload: formation("new", 13) });
  assert.deepEqual(steps(added), [["f1", "f2", 4.1, 8.7, false], ["new", "f3", 13, 14.8, true]]);
  assert.deepEqual(steps(choreographyReducer(added, { type: "UNDO_FORMATION_EDIT" })), steps(pending));
  // 接在最后的不影响中间的过渡。
  const coda = choreographyReducer(pending, { type: "INSERT_FORMATION", payload: formation("coda", 30) });
  assert.deepEqual(steps(coda), steps(pending));
  // 手工队形从最后挪到队形 2 和 3 之间，也一样。
  const moved = setRange(coda, "coda", 12.4, 13.2);
  assert.deepEqual(moved.choreography.formations.map((item) => item.formationId), ["f1", "f2", "coda", "f3"]);
  assert.deepEqual(steps(moved), [["f1", "f2", 4.1, 8.7, false], ["coda", "f3", 12.4, 14.8, true]]);
});

function pendingWalk() {
  const base = recognisedState();
  const walks = base.formationTransitions.map(t => ({ ...t, needsReview: t.toFormationId === "f3" }));
  return { ...base, formationTransitions: walks, autoAnalysis: { ...base.autoAnalysis!, formationTransitions: walks } };
}

test("插入的手工卡移走或删除，原来待确认的过渡还在，撤销重做都能找回对应的前卡", () => {
  const source = pendingWalk();
  const added = choreographyReducer(source, { type: "INSERT_FORMATION", payload: byHand("X", 13, 13.3) });
  for (const next of [setRange(added, "X", 21, 23), choreographyReducer(added, { type: "DELETE_FORMATION", payload: "X" })]) {
    assert.deepEqual(next.formationTransitions, source.formationTransitions);
    assert.deepEqual(next.autoAnalysis!.formationTransitions, source.formationTransitions);
    const undo = choreographyReducer(next, { type: "UNDO_FORMATION_EDIT" });
    assert.deepEqual(undo.formationTransitions, added.formationTransitions);
    assert.deepEqual(choreographyReducer(undo, { type: "REDO_FORMATION_EDIT" }).formationTransitions, source.formationTransitions);
  }
});

test("手工卡挪进识别段之间，分析记录只引用自己的队形，确认结果在删卡后保留", () => {
  const source = pendingWalk();
  const appended = choreographyReducer(source, { type: "INSERT_FORMATION", payload: byHand("X", 29, 30) });
  const moved = setRange(appended, "X", 12.4, 13.2);
  const inbound = moved.formationTransitions.find(t => t.toFormationId === "f3")!;
  assert.equal(inbound.fromFormationId, "X");
  assert.equal(inbound.needsReview, true);
  assert.deepEqual(moved.autoAnalysis!.formationTransitions, source.formationTransitions);
  const confirmed = choreographyReducer(moved, { type: "CONFIRM_TRANSITION_REVIEW", payload: inbound.transitionId });
  const removed = choreographyReducer(confirmed, { type: "DELETE_FORMATION", payload: "X" });
  for (const walks of [removed.formationTransitions, removed.autoAnalysis!.formationTransitions]) {
    assert.deepEqual(walks, source.formationTransitions.map(t => ({ ...t, needsReview: false })));
  }
});

test("连续加两张手工卡只重接到最近的前卡，删掉识别卡本身仍清除它的进出过渡", () => {
  const source = pendingWalk();
  const first = choreographyReducer(source, { type: "INSERT_FORMATION", payload: byHand("X", 12.4, 12.6) });
  const second = choreographyReducer(first, { type: "INSERT_FORMATION", payload: byHand("Y", 13, 13.3) });
  const back = choreographyReducer(second, { type: "DELETE_FORMATION", payload: "Y" });
  assert.deepEqual(back.formationTransitions, first.formationTransitions);
  assert.deepEqual(choreographyReducer(back, { type: "DELETE_FORMATION", payload: "X" }).formationTransitions, source.formationTransitions);
  const removed = choreographyReducer(source, { type: "DELETE_FORMATION", payload: "f2" });
  assert.deepEqual(removed.formationTransitions, []);
  assert.deepEqual(removed.autoAnalysis!.formationTransitions, []);
});

test("先删原卡或先删临时卡，结果相同，不能把原卡的过渡转到更早的卡上", () => {
  const added = choreographyReducer(pendingWalk(), { type: "INSERT_FORMATION", payload: byHand("X", 13, 13.3) });
  for (const sequence of [["X", "f2"], ["f2", "X"]]) {
    const after = sequence.reduce<ChoreographyState>((s, payload) => choreographyReducer(s, { type: "DELETE_FORMATION", payload }), added);
    assert.deepEqual(after.formationTransitions, []);
    assert.deepEqual(after.autoAnalysis!.formationTransitions, []);
  }
});

test("移走临时卡后按原过渡的确认状态显示，保留临时卡期间前卡真正改过的时间", () => {
  const source = recognisedState();
  const appended = choreographyReducer(source, { type: "INSERT_FORMATION", payload: byHand("X", 29, 30) });
  const moved = setRange(appended, "X", 12.4, 13.2);
  for (const retime of [false, true]) {
    const before = retime ? setRange(moved, "f2", 9.2, 12.2) : moved;
    const after = choreographyReducer(before, { type: "DELETE_FORMATION", payload: "X" });
    const direct = retime ? setRange(source, "f2", 9.2, 12.2) : source;
    assert.deepEqual(after.formationTransitions, direct.formationTransitions);
    assert.deepEqual(after.autoAnalysis!.formationTransitions, direct.autoAnalysis!.formationTransitions);
  }
});

test("旧档在中间加卡会改写过渡 ID，重排还会把手工卡写进分析，确认和移走后两层保持一致", () => {
  const added = choreographyReducer(pendingWalk(), { type: "INSERT_FORMATION", payload: byHand("X", 13, 13.3) });
  const legacy = added.formationTransitions.map(t => t.fromFormationId === "X" ? { ...t, transitionId: "transition-X-f3" } : t);
  for (const inAnalysis of [false, true]) {
    const old = { ...added, formationTransitions: legacy, autoAnalysis: { ...added.autoAnalysis!,
      formationTransitions: inAnalysis ? legacy : added.autoAnalysis!.formationTransitions } };
    const done = choreographyReducer(old, { type: "CONFIRM_TRANSITION_REVIEW", payload: "transition-X-f3" });
    const moved = setRange(done, "X", 21, 23);
    const retimed = setRange(old, "f2", 9.2, 12.2);
    const removed = choreographyReducer(retimed, { type: "DELETE_FORMATION", payload: "X" });
    for (const [state, start, pending] of [[moved, 8.7, false], [removed, 9.2, true]] as const) {
      for (const walks of [state.formationTransitions, state.autoAnalysis!.formationTransitions]) {
        const walk = walks.find(t => t.toFormationId === "f3")!;
        assert.deepEqual([walk.fromFormationId, walk.startTime, walk.endTime, walk.needsReview], ["f2", start, 14.8, pending]);
        assert.equal(walk.duration, 14.8 - start);
      }
    }
  }
});

test("多条过渡到同一张卡，精确 ID 只确认对应一条，不能按终点猜旧档对应关系", () => {
  const source = pendingWalk();
  const other = { ...source.formationTransitions[1], transitionId: "another", fromFormationId: "f1" };
  const both = [...source.formationTransitions, other];
  const state = { ...source, formationTransitions: both, autoAnalysis: { ...source.autoAnalysis, formationTransitions: both } };
  const done = choreographyReducer(state, { type: "CONFIRM_TRANSITION_REVIEW", payload: "another" });
  assert.deepEqual(done.autoAnalysis!.formationTransitions.map(t => t.needsReview), [false, true, false]);
  const added = choreographyReducer(state, { type: "INSERT_FORMATION", payload: byHand("X", 13, 13.3) });
  const legacy = added.formationTransitions.map(t => t.transitionId === "another" ? { ...t, transitionId: "transition-X-f3" } : t);
  const uncertain = choreographyReducer({ ...added, formationTransitions: legacy },
    { type: "CONFIRM_TRANSITION_REVIEW", payload: "transition-X-f3" });
  assert.deepEqual(uncertain.autoAnalysis!.formationTransitions.map(t => t.needsReview), [false, true, true]);
});

test("临时卡不在原作品中的旧过渡，即使 ID 恰好按端点生成，不能擅自确认其他卡", () => {
  const state = pendingWalk();
  const legacy = state.formationTransitions.map(t => t.toFormationId !== "f3" ? t :
    { ...t, fromFormationId: "absent", transitionId: "transition-absent-f3" });
  const done = choreographyReducer({ ...state, formationTransitions: legacy },
    { type: "CONFIRM_TRANSITION_REVIEW", payload: "transition-absent-f3" });
  assert.equal(done.autoAnalysis!.formationTransitions[1].needsReview, true);
});
