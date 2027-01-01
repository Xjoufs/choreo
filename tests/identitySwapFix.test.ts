// 2026-11-30 修编号串号（.workflow/id-swap/20-design.md 第一节）：跟踪器封锁、并框事件、把握度 0.8、
// 同号矛盾切开重跑、挤成一团后补点名、对调终点、存取清洗。
import assert from "node:assert/strict";
import test from "node:test";

import { pickNextAnchorChoice } from "../src/cv/anchorChoice";
import { prepareIdentityVideo, runIdentity } from "../src/cv/identity";
import type { IdentityLabel, IdentityRawFrame } from "../src/cv/identity";
import { splitTrackletsAt } from "../src/cv/identity/atoms";
import { mainModelParams, prepareFrames } from "../src/cv/identity/prepare";
import { trackDetections } from "../src/cv/identity/tracker";
import { buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { INFERRED_IDENTITY_CONFIDENCE, buildIdentityPoseFrames } from "../src/cv/identityFrames";
import {
  swapKeepingEdits,
  swapInFormation,
  identityDoubtEvents,
  identityDoubts,
  nextConfirmationTime,
  rebuildWithSwap,
  swapRangeAt,
  swapDancersFrom,
  withMergeEvents,
} from "../src/cv/runCorrections";
import { correctionsAsClicks } from "../src/cv/namingAfterSwaps";
import type { VideoDetectionResult } from "../src/types/videoDetection";
import { importProjectJSON } from "../src/services/projectStorage";
import { normalizeStoredCorrections, normalizeStoredMergeEvents } from "../src/services/storedAnalysisNormalization";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../src/types/nativePose";

const box = (cx: number, h: number, w = 120): [number, number, number, number] => [cx - w / 2, 600 - h, cx + w / 2, 600];
const det = (b: [number, number, number, number]) => ({ bbox: b, score: 0.9, hist: null, valid: null });

/**
 * 4 号（高 360）站在 x = 540；2 号（高 300）从 380 往右走，0.4 秒起被 4 号挡住（两人一个框），
 * 0.6 秒分开：x = 500 是 2 号（掉头了），x = 580 是 4 号。4 号的轨迹对两个框分不清；
 * 2 号的丢失轨迹按原速度外推正好落在 4 号的框上（test2-b 85.1 秒的情形）。
 */
function mergeSplitFrames(): IdentityRawFrame[] {
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 10; i += 1) {
    const t = i / 10;
    const detections = i <= 4
      ? [det(box(540, 360)), det(box(380 + 400 * t, 300))]
      : i === 5
        ? [det(box(540, 360, 160))]
        : [det(box(500, 300)), det(box(580, 360))];
    frames.push({ frameIndex: i, pts: t, detections });
  }
  return frames;
}

test("1.1 并框分开那一帧：有歧义的框被封锁，丢失的轨迹不能接走", () => {
  const params = mainModelParams("auto");
  const prepared = prepareFrames(mergeSplitFrames(), params);
  const { tracklets, trackletOf, mergeEvents } = trackDetections(prepared, params.tracker!);
  const at = (pos: number, cx: number) => {
    for (let g = prepared.frameStart[pos]; g < prepared.frameStart[pos + 1]; g += 1) {
      if (Math.abs((prepared.bbox[g * 4] + prepared.bbox[g * 4 + 2]) / 2 - cx) < 1) return g;
    }
    return -1;
  };
  const twoBefore = trackletOf[at(3, 500)];
  const fourBefore = trackletOf[at(3, 540)];
  // 改前：2 号的丢失轨迹在找回轮接走了 4 号 0.6 秒的框（x = 580）
  assert.notEqual(trackletOf[at(6, 580)], twoBefore, "the lost track must not take the blocked box");
  assert.notEqual(trackletOf[at(6, 580)], fourBefore, "the ambiguous track itself stops too");
  assert.notEqual(trackletOf[at(6, 500)], twoBefore);
  // 两个框当帧各自另起新轨迹
  assert.notEqual(trackletOf[at(6, 500)], trackletOf[at(6, 580)]);
  assert.equal(tracklets.length, 4);
  // 并框事件：0.4 秒 2 号的轨迹丢了，它上一帧挨着继续存在的 4 号轨迹
  assert.equal(mergeEvents.length, 1);
  assert.equal(mergeEvents[0].time, 0.4);
  assert.deepEqual(mergeEvents[0].lost, [twoBefore]);
  assert.deepEqual(mergeEvents[0].kept, [fourBefore]);
});

test("1.4 切开轨迹：继续存在的那条在事件那一帧切开，其余不动", () => {
  const video = prepareIdentityVideo(mergeSplitFrames(), { width: 1000, height: 700 }, { hz: 10, colourCues: false, tracking: "auto" });
  const event = video.mergeEvents![0];
  const split = splitTrackletsAt(video, video.tracklets, [event]);
  assert.equal(split.tracklets.length, video.tracklets.length + 1);
  const kept = video.tracklets[event.kept[0]];
  const before = Array.from(kept).filter((g) => video.detPos[g] < event.pos);
  const after = Array.from(kept).filter((g) => video.detPos[g] >= event.pos);
  assert.ok(before.length > 0 && after.length > 0);
  assert.notEqual(split.trackletOf[before[0]], split.trackletOf[after[0]]);
  assert.equal(split.trackletOf[before[0]], split.trackletOf[before[before.length - 1]]);
});

/** 1 号站在 540；2 号从 380 往右走，0.4–0.6 秒被 1 号挡住，0.7 秒在另一边出来（跟踪器找回同一条轨迹）。 */
function recoveredFrames(): IdentityRawFrame[] {
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 40; i += 1) {
    const t = i / 10;
    const detections = [det(box(540, 360))];
    if (i <= 3 || i >= 7) detections.push(det(box(380 + 400 * t, 300)));
    frames.push({ frameIndex: i, pts: t, detections });
  }
  return frames;
}

test("1.3 把握度 0.8 的来源：被挡后找回的轨迹、只有前一侧点名，之后的号带并框事件时刻", () => {
  const video = prepareIdentityVideo(recoveredFrames(), { width: 1000, height: 700 }, { hz: 10, colourCues: false, tracking: "auto" });
  const clicks = [{ pts: 0, points: [{ dancer: 1, x: 0.54, y: 0.6 }, { dancer: 2, x: 0.38, y: 0.7 }] }];
  const result = runIdentity(video, 2, clicks);
  assert.deepEqual(result.mergeEvents, [{ time: 0.4, dancers: [1, 2], tracks: ["tl1", "tl0"] }]);
  const of = (pos: number, dancer: number) => result.labels.find((l) => l.pos === pos && l.dancer === dancer);
  // 2 号：挡住之前是点名直接传播（1），找回之后是推断的（0.8 的来源）
  assert.equal(of(2, 2)?.mergeTime, undefined);
  assert.equal(of(10, 2)?.mergeTime, 0.4);
  // 1 号一直被跟着，没有被找回：不降
  assert.equal(of(10, 1)?.mergeTime, undefined);
  // 后面再点一次名、两侧都证实了：不降
  const confirmed = runIdentity(video, 2, [...clicks, { pts: 3, points: [{ dancer: 1, x: 0.54, y: 0.6 }, { dancer: 2, x: (380 + 1200) / 1000, y: 0.7 }] }]);
  assert.equal(confirmed.labels.find((l) => l.pos === 10 && l.dancer === 2)?.mergeTime, undefined);

  // 抽样帧：带 mergeTime 的号把握度 0.8，其余 1
  const detection: VideoDetectionResult = {
    source: "native", engine: "coreml", platform: "ios", model: "m", detectionFps: 10, durationSeconds: 3.9,
    imageSize: { width: 1000, height: 700 },
    frames: recoveredFrames().map((f) => ({ timestamp: f.pts, detections: f.detections.map((d) => ({
      bbox: { x1: d.bbox[0], y1: d.bbox[1], x2: d.bbox[2], y2: d.bbox[3] }, score: d.score,
      footPoint: { x: (d.bbox[0] + d.bbox[2]) / 2, y: d.bbox[3] }, hist: null, valid: null })) })),
  };
  const poseFrames = buildIdentityPoseFrames(detection, result.labels, 2, 10);
  const person = (t: number, dancer: number) => poseFrames.find((f) => Math.abs(f.timestamp - t) < 0.01)?.persons.find((p) => p.targetDancerId === dancer);
  assert.equal(INFERRED_IDENTITY_CONFIDENCE, 0.8);
  assert.equal(person(1.0, 2)?.identityConfidence, 0.8);
  assert.equal(person(1.0, 1)?.identityConfidence, 1);
  assert.equal(person(0.2, 2)?.identityConfidence, 1);
});

test("1.4 不出矛盾时只跑一遍，没有切开事件", () => {
  const video = prepareIdentityVideo(recoveredFrames(), { width: 1000, height: 700 }, { hz: 10, colourCues: false, tracking: "auto" });
  const clicks = [{ pts: 0, points: [{ dancer: 1, x: 0.54, y: 0.6 }, { dancer: 2, x: 0.38, y: 0.7 }] }];
  const result = runIdentity(video, 2, clicks);
  assert.equal(result.stats.passes, 1);
  assert.deepEqual(result.conflictEvents, []);
});

// ---------- 逐帧编号上的对调、终点、待确认 ----------

const WIDTH = 1000;
const HEIGHT = 500;

/**
 * 两个人：0–3 秒站着，3–5 秒走位，5–9 秒站着。labels 的 mergeTime 由 inferred 决定（编号 → 从哪一帧起是推断的）。
 */
function twoHolds(inferred: Map<number, number> = new Map(), mergeEvents?: Array<{ time: number; dancers: number[] }>): AutoFormationAnalysisRun {
  const frames = [];
  for (let step = 0; step <= 90; step += 1) {
    const t = step / 10;
    const k = t <= 3 ? 0 : t >= 5 ? 1 : (t - 3) / 2;
    const xs = [200 + 400 * k, 500 + 350 * k];
    frames.push({ timestamp: t, detections: xs.map((x) => ({
      bbox: { x1: x - 40, y1: 100, x2: x + 40, y2: 400 }, score: 0.9, footPoint: { x, y: 400 }, hist: null, valid: null })) });
  }
  const detection: VideoDetectionResult = { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml",
    detectionFps: 10, durationSeconds: 9, imageSize: { width: WIDTH, height: HEIGHT }, frames };
  const labels: IdentityLabel[] = [];
  frames.forEach((_f, pos) => [0, 1].forEach((d) => {
    const dancer = d + 1;
    const from = inferred.get(dancer);
    labels.push({ pos, det: d, dancer, source: "hard", ...(from !== undefined && pos / 10 >= from ? { mergeTime: from } : {}) });
  }));
  const run = buildAnchoredAnalysisRun({ sampleFps: 10,
    detection, inputUri: "file:///a.mov", expectedPeople: 2, labels, anchorTimes: [0], usableClicks: [2], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [{ x: 0.2, y: 0.8 }, { x: 0.5, y: 0.8 }], calibration: null,
    clicks: [{ pts: 0, points: [{ dancer: 1, x: 0.2, y: 0.5 }, { dancer: 2, x: 0.5, y: 0.5 }] }],
  });
  return withMergeEvents({ ...run, applicationStatus: "applied" }, mergeEvents);
}

const idAt = (frames: NativePoseFrameDetection[], time: number, x: number) =>
  frames.find((frame) => Math.abs(frame.timestamp - time) < 0.01)?.persons
    .find((person) => Math.abs(person.footPoint.x - x) < 1)?.targetDancerId;

test("1.6 swapDancersFrom：给了终点只换 [time, endTime)，不给照旧换到结尾", () => {
  const run = twoHolds();
  const bounded = swapDancersFrom(run.frames, 1, 1, 2, 2);
  assert.equal(idAt(bounded, 0.5, 200), 1);
  assert.equal(idAt(bounded, 1, 200), 2, "from time on swapped");
  assert.equal(idAt(bounded, 1.9, 200), 2);
  assert.equal(idAt(bounded, 2, 200), 1, "endTime itself is not swapped");
  assert.equal(idAt(bounded, 7, 600), 1);
  const open = swapDancersFrom(run.frames, 1, 1, 2);
  assert.equal(idAt(open, 7, 600), 2);
  // 终点不晚于起点、不是有限数：当作没有终点
  assert.deepEqual(swapDancersFrom(run.frames, 1, 1, 2, 1), open);
  assert.deepEqual(swapDancersFrom(run.frames, 1, 1, 2, Number.NaN), open);
});

test("1.6 rebuildWithSwap / swapKeepingEdits 带终点：记进 corrections，终点之后的编号不变", () => {
  const run = twoHolds();
  const rebuilt = rebuildWithSwap(run, null, 1, 1, 2, { endTime: 4 });
  assert.deepEqual(rebuilt.identity?.corrections, [{ time: 1, a: 1, b: 2, endTime: 4 }]);
  assert.equal(idAt(rebuilt.frames, 2, 200), 2);
  assert.equal(idAt(rebuilt.frames, 7, 600), 1);
  // 不传终点：和以前完全一样
  const legacy = rebuildWithSwap(run, null, 1, 1, 2);
  assert.deepEqual(legacy.identity?.corrections, [{ time: 1, a: 1, b: 2 }]);
  assert.equal(idAt(legacy.frames, 7, 600), 2);
  const outcome = swapKeepingEdits(run, null, { formations: run.formations, transitions: run.formationTransitions }, 1, 1, 2, undefined, { endTime: 4 });
  assert.ok(outcome);
  assert.deepEqual(outcome.analysis.identity?.corrections, [{ time: 1, a: 1, b: 2, endTime: 4, placed: false }]);
  assert.equal(idAt(outcome.analysis.frames, 7, 600), 1);
});

test("1.6 nextConfirmationTime：下一次点名与涉及两人的下一次并框事件取较早者", () => {
  // 6.5：起点后 1 秒以内的并框不当终点（CROWDING_END_MIN_GAP_SECONDS，审查 2026-11-30 建议 2）。
  const run = twoHolds(new Map(), [{ time: 4.2, dancers: [1, 2] }, { time: 6.5, dancers: [2, 3] }]);
  const withNamings = { ...run, identity: { ...run.identity!, anchorTimes: [0, 5], clicks: [] } };
  assert.deepEqual(nextConfirmationTime(withNamings, 1, 1, 2), { time: 4.2, kind: "crowding" });
  assert.deepEqual(nextConfirmationTime(withNamings, 4.5, 1, 2), { time: 5, kind: "naming" });
  assert.deepEqual(nextConfirmationTime(withNamings, 5, 1, 2), { time: 6.5, kind: "crowding" }, "event involving b only");
  assert.deepEqual(nextConfirmationTime(withNamings, 5.8, 1, 2), null, "an event within 1 s of the start is not an end");
  assert.deepEqual(nextConfirmationTime(withNamings, 5, 1, 4), null, "nothing later involves 1 or 4");
  // 旧项目：没有并框事件，只看点名（anchorTimes 与 clicks 的并集）
  const old = { ...run, identity: { ...run.identity!, anchorTimes: [0], clicks: [{ pts: 8, points: [] }], mergeEvents: undefined } };
  assert.deepEqual(nextConfirmationTime(old, 1, 1, 2), { time: 8, kind: "naming" });
  assert.equal(nextConfirmationTime(null, 1, 1, 2), null);
});

test("1.6 correctionsAsClicks：有终点时取之后两人已分开的帧，范围外不转；首尾相接的两条都不出错", () => {
  const run = twoHolds();
  const size = { width: WIDTH, height: HEIGHT };
  // 两人一直分得开：有终点时就是 time 那一帧
  const bounded = correctionsAsClicks(run.frames, [{ time: 1, a: 1, b: 2, endTime: 4 }], size, 0.1);
  assert.equal(bounded.length, 1);
  assert.equal(bounded[0].pts, 1);
  // 首尾相接（「一直改到结尾」= 从终点再加一条不带终点的）
  const chained = correctionsAsClicks(run.frames, [{ time: 1, a: 1, b: 2, endTime: 4 }, { time: 4, a: 1, b: 2 }], size, 0.1);
  assert.deepEqual(chained.map((click) => click.pts), [1, 4]);
  // 两人挤在一起（框相交）的那段：找不到分开的帧就不转
  const crowded = run.frames.map((frame) => frame.timestamp >= 1 && frame.timestamp < 4
    ? { ...frame, persons: frame.persons.map((p) => ({ ...p, bbox: { x1: 300, y1: 100, x2: 400, y2: 400 } })) }
    : frame);
  assert.deepEqual(correctionsAsClicks(crowded, [{ time: 1, a: 1, b: 2, endTime: 4 }], size, 0.1), []);
  const later = correctionsAsClicks(crowded, [{ time: 1, a: 1, b: 2, endTime: 6 }], size, 0.1);
  assert.equal(later.length, 1);
  assert.ok(Math.abs(later[0].pts - 4) < 1e-6, "first separated frame after the crowding");
});

// 审查 2026-11-30 必须改 1：「一直改到结尾」那条从上一条终点起，终点常常正好是点名或两人挤在一起，
// 补点名重跑时不能因此丢掉。
test("延长出来的对调在终点恰好是点名或两人挤在一起时，补点名重跑仍能换算成点名", () => {
  const run = twoHolds();
  const size = { width: WIDTH, height: HEIGHT };
  const chain = [{ time: 1, a: 1, b: 2, endTime: 4 }, { time: 4, a: 1, b: 2 }];
  // 终点 4 秒正好是一次点名：延长那条落到离点名至少 1 秒的帧
  const atNaming = correctionsAsClicks(run.frames, chain, size, 0.1, [4]);
  assert.equal(atNaming.length, 2);
  assert.ok(atNaming[1].pts >= 5 - 1e-6 && atNaming[1].pts < 5.1 + 1e-6, `at least 1 s after the naming, got ${atNaming[1].pts}`);
  // 终点 4 秒起两人挤在一起到 4.5 秒：延长那条落到分开后的第一帧
  const crowded = run.frames.map((frame) => frame.timestamp >= 4 - 1e-6 && frame.timestamp < 4.5
    ? { ...frame, persons: frame.persons.map((p) => ({ ...p, bbox: { x1: 300, y1: 100, x2: 400, y2: 400 } })) }
    : frame);
  const atCrowd = correctionsAsClicks(crowded, chain, size, 0.1);
  assert.equal(atCrowd.length, 2);
  assert.ok(Math.abs(atCrowd[1].pts - 4.5) < 1e-6, `got ${atCrowd[1].pts}`);
});

test("1.3 identityDoubts：0.8 的帧超过站定时段一半才算没把握；identityDoubtEvents 给出原因", () => {
  // 2 号从 3.5 秒起都是推断的（第二个队形整段 0.8）；两人 4 秒挤到一起过
  const inferred = twoHolds(new Map([[2, 3.5]]), [{ time: 1, dancers: [1, 2] }, { time: 4, dancers: [1, 2] }]);
  const [first, second] = inferred.formations.map((f) => f.formationId);
  assert.equal(identityDoubts(inferred).get(first), undefined);
  assert.deepEqual(identityDoubts(inferred).get(second), [2]);
  // 原因：站定开始前、上一次点名之后最近的一次
  assert.deepEqual(identityDoubtEvents(inferred, second), [{ time: 4, dancers: [1, 2] }]);
  assert.deepEqual(identityDoubtEvents(inferred, first), []);
  // 只有站定时段最后一小段是 0.8：不算
  const segment = inferred.segments.find((s) => s.linkedFormationId === second)!;
  const tail = twoHolds(new Map([[2, segment.endTime - 0.3]]));
  assert.equal(identityDoubts(tail).get(tail.formations[1].formationId), undefined);
  // 没有 0.8 的：和以前一样
  assert.equal(identityDoubts(twoHolds()).size, 0);
  // 没有并框事件（旧项目）：原因为空
  assert.deepEqual(identityDoubtEvents(twoHolds(new Map([[2, 3.5]])), second), []);
});

test("只换一张队形的编号时，外观复核证据只随对应时间的原框换号", () => {
  const run = twoHolds(), cards = run.formations;
  assert.equal(cards.length,2);
  const original = cards.map(f => ({ time:f.videoTime, dancer:1, det:0 }));
  run.identity!.reviewedExclusions = structuredClone(original);
  const card = cards[0].formationId;
  const changed = swapInFormation(run,card,1,2);
  assert.deepEqual(changed.identity?.reviewedExclusions,[{ ...original[0], dancer:2 },original[1]]);
  const back = swapInFormation(changed,card,1,2);
  assert.deepEqual(back.identity?.reviewedExclusions,original);
  assert.deepEqual(run.identity?.reviewedExclusions,original);
});

test("1.2 withMergeEvents：只存涉及 ≥ 2 个有号的人的事件，按时间排序、最多 200 条", () => {
  const run = twoHolds();
  const events = [{ time: 3, dancers: [2, 1] }, { time: 1, dancers: [1] }, { time: 2 }, { time: 0.5, dancers: [1, 2, 2] }];
  assert.deepEqual(withMergeEvents(run, events).identity?.mergeEvents, [{ time: 0.5, dancers: [1, 2] }, { time: 3, dancers: [1, 2] }]);
  assert.equal(withMergeEvents(run, []).identity?.mergeEvents, undefined);
  const many = Array.from({ length: 250 }, (_, i) => ({ time: 250 - i, dancers: [1, 2] }));
  const stored = withMergeEvents(run, many).identity?.mergeEvents ?? [];
  assert.equal(stored.length, 200);
  assert.equal(stored[0].time, 1);
});

test("存取清洗：旧存档（没有 mergeEvents、corrections 没有 endTime）照常读入；坏条目丢掉", () => {
  assert.deepEqual(normalizeStoredCorrections([{ time: 3, a: 1, b: 2 }, { time: 4, a: 2, b: 3, endTime: 6 }, { time: 5, a: 1, b: 2, endTime: 5 },
    { time: Number.NaN, a: 1, b: 2 }, { time: 1, a: 1, b: 1 }, "x"]),
  [{ time: 3, a: 1, b: 2 }, { time: 4, a: 2, b: 3, endTime: 6 }, { time: 5, a: 1, b: 2 }]);
  assert.deepEqual(normalizeStoredCorrections(undefined), []);
  assert.equal(normalizeStoredMergeEvents(undefined), undefined);
  assert.deepEqual(normalizeStoredMergeEvents([{ time: 9, dancers: [3, 1, 3] }, { time: 2, dancers: [1] }, { time: "x", dancers: [1, 2] }, null]),
    [{ time: 9, dancers: [1, 3] }]);

  const run = twoHolds();
  const { mergeEvents: _none, ...oldIdentity } = run.identity!;
  const oldFile = { version: "1", project: { title: "旧" }, autoAnalysis: { ...run, identity: { ...oldIdentity, corrections: [{ time: 4, a: 1, b: 2 }] } } };
  const parsed = importProjectJSON(JSON.stringify(oldFile));
  assert.ok(parsed?.autoAnalysis?.identity);
  assert.deepEqual(parsed.autoAnalysis.identity.corrections, [{ time: 4, a: 1, b: 2 }]);
  assert.equal("mergeEvents" in parsed.autoAnalysis.identity, false);
  // 读入后照常能算终点（没有并框事件时只看点名）
  assert.equal(nextConfirmationTime(parsed.autoAnalysis, 1, 1, 2), null);

  const { corrections: _gone, ...noCorrections } = oldIdentity;
  const older = importProjectJSON(JSON.stringify({ ...oldFile, autoAnalysis: { ...run, identity: noCorrections } }));
  assert.deepEqual(older?.autoAnalysis?.identity?.corrections, []);

  const newFile = { ...oldFile, autoAnalysis: { ...run, identity: { ...oldIdentity,
    corrections: [{ time: 1, a: 1, b: 2, endTime: 4 }, { time: 4, a: 1, b: 2 }],
    mergeEvents: [{ time: 4.2, dancers: [2, 1] }, { time: 1, dancers: [7] }] } } };
  const reread = importProjectJSON(JSON.stringify(newFile));
  assert.deepEqual(reread?.autoAnalysis?.identity?.corrections, [{ time: 1, a: 1, b: 2, endTime: 4 }, { time: 4, a: 1, b: 2 }]);
  assert.deepEqual(reread?.autoAnalysis?.identity?.mergeEvents, [{ time: 4.2, dancers: [1, 2] }]);
});

test("1.5 三人挤成一团之后补点名：原因 after-crowding，时刻在分开之后约 0.5 秒", () => {
  // 1、2、3 号从左右走到中间挤成一个框（2.0–2.9 秒），3.0 秒分开、再走开；4、5 号一直站在两边
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i <= 120; i += 1) {
    const t = i / 10;
    const detections = [det(box(100, 300, 80)), det(box(900, 300, 80))];
    if (t < 2 || t >= 3) {
      const spread = t < 2 ? 60 + (2 - t) * 100 : 60 + Math.min(1.4, t - 3) * 100;
      detections.push(det(box(500 - spread, 300, 80)), det(box(500, 300, 80)), det(box(500 + spread, 300, 80)));
    } else {
      detections.push(det(box(500, 320, 200)));
    }
    frames.push({ frameIndex: i, pts: t, detections });
  }
  const video = prepareIdentityVideo(frames, { width: 1000, height: 700 }, { hz: 10, colourCues: false, tracking: "auto" });
  assert.ok((video.mergeEvents ?? []).some((e) => e.tracks.length >= 3), "a three-person crowding event is recorded");
  // 认人结果：每帧按从左到右给号（挤在一起的那几帧只有 3 个框，缺 2 个号）。
  // 5、10、12 秒（网格上的候选）都被换掉过（rejected），缺号段没有可点的时刻，只剩挤成一团这一条候选。
  const labels: IdentityLabel[] = [];
  for (let pos = 0; pos < video.frameCount; pos += 1) {
    const gs: number[] = [];
    for (let g = video.frameStart[pos]; g < video.frameStart[pos + 1]; g += 1) gs.push(g);
    gs.sort((p, q) => video.bbox[p * 4] - video.bbox[q * 4]);
    gs.forEach((g, rank) => labels.push({ pos, det: video.detRawIndex[g], dancer: rank + 1, source: "hard" }));
  }
  const choice = pickNextAnchorChoice(video, 5, [0.5], [5, 10, 12], labels, { minGapS: 1 });
  assert.ok(choice);
  assert.equal(choice.reason.kind, "after-crowding");
  if (choice.reason.kind !== "after-crowding") return;
  assert.ok(choice.time >= choice.reason.to + 0.45 - 1e-6, `picked ${choice.time} after separation ${choice.reason.to}`);
  assert.ok(choice.reason.from >= 1.9 && choice.reason.from <= 2.1);
  // 矛盾事件：原因带 conflict
  const withConflict = pickNextAnchorChoice(video, 5, [0.5, 3.5], [], labels, { minGapS: 1, conflictEvents: [{ time: 6, dancers: [1, 2] }] });
  assert.ok(withConflict && withConflict.reason.kind === "after-crowding");
  if (withConflict?.reason.kind === "after-crowding") assert.equal(withConflict.reason.conflict, true);
});

// 盲审第七轮 1.2 / 2.15：停在队形 4 的 0:22 对调 3、4 号，按钮写「从 22.4 秒到 30.0 秒」：队形 4 变成 0:22 开始，
// 30.0 秒那次点名又把后面的斜线从中间切成两段，7 个队形变 8 个。站定的队形里没人换位，对调要么整个换、要么不换。
test("对调从哪到哪：不从队形中间切开，换完队形的个数和起止不变", () => {
  const base = twoHolds();
  const [first, second] = base.segments;
  const identity = { ...base.identity!, clicks: [{ pts: 0, points: [] }, { pts: second.startTime + 1.5, points: [] }] };
  const run = { ...base, identity };
  const ranges = (r: AutoFormationAnalysisRun) => r.segments.map((hold) => [hold.startTime, hold.endTime]);

  // 停在第二个队形里：从它开始之前换起。它里面那次点名不算终点（用户正在说这个队形错了），后面没有别的了就到结尾。
  const late = swapRangeAt(run, second.startTime + 1, 1, 2);
  assert.ok(late.start > first.endTime && late.start <= second.startTime, JSON.stringify(late));
  assert.equal(late.end, null);
  // 停在第一个队形里：从头换起，换到点了名的第二个队形开始之前。
  const early = swapRangeAt(run, first.startTime + 1, 1, 2);
  assert.equal(early.start, 0);
  assert.equal(early.end?.kind, "naming");
  assert.ok(early.end!.time > first.endTime && early.end!.time <= second.startTime, JSON.stringify(early));
  for (const range of [late, early]) {
    const swapped = rebuildWithSwap(run, null, range.start, 1, 2, { endTime: range.end?.time });
    assert.deepEqual(ranges(swapped), ranges(run), "队形的个数、起止都不变");
  }
  // 停在换位途中：就从这一刻换起，终点不会比起点早。
  const middle = (first.endTime + second.startTime) / 2;
  const moving = swapRangeAt(run, middle, 1, 2);
  assert.equal(moving.start, middle);
  assert.ok(moving.end!.time > middle && moving.end!.time <= second.startTime);

  // 两人在后面的队形里又挤到一起：离它开始近，那个队形不换；离它结束近，那个队形整个换完。换位途中挤到一起：就在那一刻止。
  const crowded = (time: number) => swapRangeAt({ ...base, identity: { ...base.identity!, mergeEvents: [{ time, dancers: [1, 2] }] } }, first.startTime + 1, 1, 2);
  assert.ok(crowded(second.startTime + 0.3).end!.time <= second.startTime);
  assert.equal(crowded(second.endTime - 0.3).end, null, "后面没有队形了：到结尾");
  assert.deepEqual(crowded(middle).end, { time: middle, kind: "crowding" });
});

test("对调换在两人离得最近的那一刻：画面上走的路线不会一下跳开", () => {
  const run = twoHolds();
  const [first, second] = run.segments;
  // 换位途中（3–5 秒）让两人在 4 秒时并排，其余时候离得远。
  const frames = run.frames.map((frame) => ({ ...frame, persons: frame.persons.map((person) => {
    if (person.targetDancerId !== 2) return person;
    const other = frame.persons.find((item) => item.targetDancerId === 1)!;
    const gap = 60 + Math.abs(frame.timestamp - 4) * 200;
    return { ...person, bbox: { ...person.bbox, x1: other.bbox.x1 + gap, x2: other.bbox.x2 + gap } };
  }) }));
  assert.ok(first.endTime < 4 && second.startTime > 4, "4 秒在换位途中（前提检查）");
  assert.equal(swapRangeAt({ ...run, frames }, second.startTime + 1, 1, 2).start, 4);
});
