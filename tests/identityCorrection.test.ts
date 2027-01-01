// 主人 2026-11-30：作品里有手动改过的队形时点「对调」，视频上的编号圆点一个都不变（只换了已有队形里的站位）。
// 对调改逐帧编号。只改名或起止的卡仍按新编号重算。亲手摆过的站位保留并提示核对。
import assert from "node:assert/strict";
import test from "node:test";

import type { VideoDetectionResult } from "../src/types/videoDetection";
import type { IdentityLabel } from "../src/cv/identity";
import { buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { canReverseScopedSwap, previewFromOutcome, swapKeepingEdits, withRenumberedReason } from "../src/cv/runCorrections";
import { refitWithVacancies } from "../src/cv/vacatedSpots";
import { formationsForView, handPlacedFormations } from "../src/cv/viewOptions";
import type { RefitChange } from "../src/cv/formationRefit";
import { describeReviewReason } from "../src/components/workflow/reviewReasonText";
import { normalizeReviewReasons } from "../src/services/storedAnalysisNormalization";
import { exportProjectJSON, importProjectJSON, serializeProjectRecord } from "../src/services/projectStorage";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";
import type { Formation, FormationDancer } from "../src/types/formation";

const WIDTH = 1000;
const HEIGHT = 500;

/** 两个人：0–3 秒站在 (200, 500)，3–5 秒走位，5–9 秒站在 (600, 850)。 */
function twoHolds(): AutoFormationAnalysisRun {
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
  frames.forEach((_f, pos) => [0, 1].forEach((det) => labels.push({ pos, det, dancer: det + 1, source: "appearance" })));
  const run = buildAnchoredAnalysisRun({ sampleFps: 10,
    detection, inputUri: "file:///a.mov", expectedPeople: 2, labels, anchorTimes: [0], usableClicks: [2], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [{ x: 0.2, y: 0.8 }, { x: 0.5, y: 0.8 }], calibration: null,
  });
  return { ...run, applicationStatus: "applied" };
}

const idAt = (run: AutoFormationAnalysisRun, time: number, x: number) =>
  run.frames.find((frame) => Math.abs(frame.timestamp - time) < 0.01)?.persons
    .find((person) => Math.abs(person.footPoint.x - x) < 1)?.targetDancerId;

test("改号终点以后的同一批自动站位也保留原来的取位窗，不能改动原始站位视图",()=>{
  const r=twoHolds(),old=r.formations[1],span=r.segments[1];
  const time=span.sourceFrameTimestamps.find(t=>t>span.startTime && Math.abs(t-old.videoTime)>.1)!;
  assert.ok(time>4 && time<span.endTime);
  const card={...old,videoTime:time,rawDancers:(old.rawDancers??old.dancers).map(d=>({...d,x:d.x+2}))};
  const hold={...span,representativeTime:time,positionFrameTimestamps:[time]};
  const run={...r,formations:[r.formations[0],card],segments:[r.segments[0],hold]};
  const outcome=swapKeepingEdits(run,null,{formations:run.formations,transitions:run.formationTransitions},
    0,1,2,undefined,{endTime:4})!;
  assert.deepEqual(outcome.analysis.formations[outcome.analysis.formations.length-1].rawDancers,card.rawDancers);
  assert.equal(outcome.formations[outcome.formations.length-1].videoTime,time);
  assert.deepEqual(outcome.analysis.segments[outcome.analysis.segments.length-1].positionFrameTimestamps,[time]);
  assert.equal(idAt(outcome.analysis,1,200),2);
  assert.equal(idAt(outcome.analysis,7,600),1);
});

test("限段改号不重新挑选区间外同一批原始帧的代表画面和站位", () => {
  const ref=twoHolds();
  const old=ref.formations[0],span=ref.segments[0];
  const at=span.sourceFrameTimestamps.find(t=>Math.abs(t-span.representativeTime)>.1 && t>span.startTime)!;
  assert.ok(at>span.startTime && at<span.endTime);
  // 模拟较早一次分析在同一站定段选了另一张原画，归整前位置也随所选样本不同。
  const card={...old,videoTime:at,rawDancers:(old.rawDancers??old.dancers).map(d=>({...d,x:d.x+1}))};
  const hold={...span,representativeTime:at,positionFrameTimestamps:[at]};
  const run={...ref,formations:[card,ref.formations[1]],segments:[hold,ref.segments[1]]};
  const change=(r:AutoFormationAnalysisRun)=>swapKeepingEdits(r,null,
    {formations:r.formations,transitions:r.formationTransitions},4,1,2,undefined,{endTime:8})!;
  const saved=structuredClone(run);
  const result=change(run);
  assert.deepEqual(run,saved);
  assert.deepEqual(result.formations[0],card);
  assert.deepEqual(result.analysis.formations[0].rawDancers,card.rawDancers);
  assert.equal(result.analysis.formations[0].videoTime,at);
  assert.equal(result.analysis.segments[0].representativeTime,at);
  assert.deepEqual(result.analysis.segments[0].positionFrameTimestamps,[at]);
  // 段时间看似一样但采样来源已经不同，不能照搬原来的识别。
  const other=change({...run,segments:[{...hold,sourceFrameTimestamps:hold.sourceFrameTimestamps.slice(1)},run.segments[1]]});
  assert.equal(other.analysis.formations[0].videoTime,old.videoTime);
  assert.deepEqual(other.analysis.formations[0].rawDancers,old.rawDancers);
});

test("a swap after manual edits changes the per-frame numbers and keeps the edited formation, marked to confirm", () => {
  const run = twoHolds();
  assert.equal(run.formations.length, 2, "fixture: two held formations");
  const [first, second] = run.formations;
  const edited = { ...second, isManuallyEdited: true, dancers: second.dancers.map((d) => ({ ...d, y: d.y + 1 })) };
  const current = { formations: [first, edited], transitions: run.formationTransitions };
  const outcome = swapKeepingEdits(run, null, current, 4, 1, 2);
  assert.ok(outcome);
  // 视频上的编号（逐帧）从 4 秒起换了，之前不变。
  assert.equal(idAt(outcome.analysis, 2, 200), 1);
  assert.equal(idAt(outcome.analysis, 7, 600), 2, "the left person after 4 s is now No. 2");
  assert.deepEqual(outcome.analysis.identity?.corrections, [{ time: 4, a: 1, b: 2, placed: false }]);
  // 4 秒之前的队形原样；手动改过的队形保留原样、不出现重算的同时段队形，并标「编号改过」。
  assert.equal(outcome.formations.length, 2);
  assert.deepEqual(outcome.formations[0], first);
  const kept = outcome.formations[1];
  assert.equal(kept.formationId, edited.formationId);
  assert.deepEqual(kept.dancers, edited.dancers);
  assert.equal(kept.needsReview, true);
  // before：记下改号以前不用确认，换回来能照那时恢复（盲审第十轮 4.6）。
  assert.deepEqual(kept.reviewReasons?.[0], { kind: "renumbered", dancerIds: [1, 2], time: 4, before: { swaps: 0 } });
  assert.equal(outcome.keptManual, 1);
  assert.equal(describeReviewReason(kept.reviewReasons), "编号改过，这个手动改的队形没有自动更新，请核对 1、2 号。");
  assert.deepEqual(outcome.transitions.map((t) => [t.fromFormationId, t.toFormationId]), [[first.formationId, edited.formationId]]);
});

test("a swap after manual edits rebuilds the later formations that were not edited", () => {
  const run = twoHolds();
  const [first, second] = run.formations;
  const current = { formations: [{ ...first, isManuallyEdited: true }, second], transitions: run.formationTransitions };
  const outcome = swapKeepingEdits(run, null, current, 4, 1, 2);
  assert.ok(outcome);
  assert.equal(outcome.keptManual, 0);
  const later = outcome.formations[1];
  const left = [...later.dancers].sort((p, q) => p.x - q.x)[0];
  assert.equal(left.id, 2, "the rebuilt later formation uses the new numbers");
  assert.equal(outcome.formations[0].isManuallyEdited, true, "the edited earlier formation is untouched");
});

test("swapping inside one formation also swaps that formation's per-frame numbers", () => {
  const run = twoHolds();
  const [first, second] = run.formations;
  const current = { formations: [first, { ...second, isManuallyEdited: true }], transitions: run.formationTransitions };
  const outcome = swapKeepingEdits(run, null, current, second.videoTime, 1, 2, { formationId: second.formationId });
  assert.ok(outcome);
  assert.equal(idAt(outcome.analysis, 7, 600), 2);
  assert.equal(idAt(outcome.analysis, 2, 200), 1, "other formations' frames stay");
});

// ── 盲审第五轮第 1 条：只在一个队形里对调以后，队形图换了，视频上的编号在这一段里没换（段外反而换了），
//    「几号是谁」的小图整支舞都换了。三处要一致：这一段里视频编号跟着队形图换，段外和小图都不变。 ──
import { buildReviewVideoLabels } from "../src/components/workflow/reviewVideoOverlay";
import { buildDancerReference } from "../src/cv/dancerReference";
import { normalizeStoredCorrections } from "../src/services/storedAnalysisNormalization";

/** 复核页此刻贴在视频上的编号：[编号, 这个人在画面里的横坐标]。 */
const shownAt = (run: AutoFormationAnalysisRun, dancers: AutoFormationAnalysisRun["formations"][number]["dancers"], time: number) =>
  buildReviewVideoLabels({ frames: run.frames, dancers, currentTime: time, sampleFps: run.sampleFps })
    .map((label) => [label.dancerId, Math.round(label.normalizedX * WIDTH)]);

test("只在一个队形里对调：视频上的编号在这个队形的时段里跟着队形图换，时段外不变", () => {
  const run = twoHolds();
  const [first, second] = run.formations;
  const hold = run.segments.find((segment) => segment.linkedFormationId === second.formationId)!;
  assert.ok(hold.startTime > 4 && hold.endTime >= 7, "fixture: 4 秒还在走位，7 秒已经站定");
  assert.deepEqual(shownAt(run, second.dancers, 7), [[1, 600], [2, 850]]);
  const outcome = swapKeepingEdits(run, null, { formations: [first, second], transitions: run.formationTransitions },
    second.videoTime, 1, 2, { formationId: second.formationId })!;
  const shown = outcome.formations[1].dancers;
  assert.ok(shown.find((d) => d.id === 1)!.x > shown.find((d) => d.id === 2)!.x, "队形图：1 号现在是右边的人");
  assert.deepEqual(shownAt(outcome.analysis, shown, 7), [[1, 850], [2, 600]], "视频：这个队形站定时，右边的人也是 1 号");
  assert.deepEqual(shownAt(outcome.analysis, shown, 4), [[1, 400], [2, 675]], "还显示着这个队形、视频拖回它站定之前：编号没有对调");
  assert.deepEqual(shownAt(outcome.analysis, outcome.formations[0].dancers, 2), [[1, 200], [2, 500]], "前一个队形不变");
  // 识别结果里的那一份（还没采用的预览显示的是它）也一样。
  assert.deepEqual(shownAt(outcome.analysis, outcome.analysis.formations[1].dancers, 7), [[1, 850], [2, 600]]);
  assert.deepEqual(outcome.analysis.segments[1].dancers.map((d) => d.trackId), run.segments[1].dancers.map((d) => d.trackId));
});

test("只在一个队形里对调：「几号是谁」的小图是整支舞的，不跟着换，点名那一刻正好在这个队形里也一样", () => {
  const run = twoHolds();
  const [first, second] = run.formations;
  const current = { formations: [first, second], transitions: run.formationTransitions };
  const hold = run.segments.find((segment) => segment.linkedFormationId === first.formationId)!;
  assert.ok(hold.startTime <= 0 && hold.endTime > 0, "fixture: 点名的 0 秒在第一个队形的站定段里");
  const before = buildDancerReference(run)!;
  assert.ok(before.dancerBoxes[0]!.x2 < before.dancerBoxes[1]!.x1, "fixture: 1 号的小图是左边的人");

  const once = swapKeepingEdits(run, null, current, first.videoTime, 1, 2, { formationId: first.formationId })!;
  assert.deepEqual(shownAt(once.analysis, once.formations[0].dancers, 2), [[1, 500], [2, 200]], "这个队形里视频编号换了");
  assert.deepEqual(buildDancerReference(once.analysis), before, "小图没换");
  // 存盘再打开，记录还在（形状不对的丢掉）。
  assert.deepEqual(normalizeStoredCorrections(JSON.parse(JSON.stringify(once.analysis.identity!.scopedSwaps))), once.analysis.identity!.scopedSwaps);
  assert.equal(once.analysis.identity!.corrections.length, 0, "不算整支舞的对调，重新认人时不带它");

  // 再对调回来：回到原样，记录也清掉。
  const back = swapKeepingEdits(once.analysis, null, { formations: once.formations, transitions: once.transitions },
    first.videoTime, 1, 2, { formationId: first.formationId })!;
  assert.deepEqual(buildDancerReference(back.analysis), before);
  assert.deepEqual(back.analysis.identity!.scopedSwaps ?? [], []);
  assert.deepEqual(back.analysis.frames, run.frames);

  // 整支舞的对调照旧会换小图：从头起这两个人的编号都换了。
  const whole = swapKeepingEdits(run, null, current, 0, 1, 2)!;
  const swappedBoxes = [before.dancerBoxes[1], before.dancerBoxes[0]];
  assert.deepEqual(buildDancerReference(whole.analysis)!.dancerBoxes, swappedBoxes);
  // 先只在这个队形里对调，再从头整支舞对调：小图跟整支舞的走。
  const both = swapKeepingEdits(once.analysis, null, { formations: once.formations, transitions: once.transitions }, 0, 1, 2)!;
  assert.deepEqual(buildDancerReference(both.analysis)!.dancerBoxes, swappedBoxes);
});

/** 三个人原地站 6 秒（一个队形），0 秒点名。 */
function threeStanding(): AutoFormationAnalysisRun {
  const xs = [200, 500, 800];
  const frames = [];
  for (let step = 0; step <= 60; step += 1) {
    frames.push({ timestamp: step / 10, detections: xs.map((x) => ({
      bbox: { x1: x - 40, y1: 100, x2: x + 40, y2: 400 }, score: 0.9, footPoint: { x, y: 400 }, hist: null, valid: null })) });
  }
  const labels: IdentityLabel[] = frames.flatMap((_f, pos) => xs.map((_x, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })));
  const run = buildAnchoredAnalysisRun({ sampleFps: 10,
    detection: { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10, durationSeconds: 6, imageSize: { width: WIDTH, height: HEIGHT }, frames },
    inputUri: "file:///a.mov", expectedPeople: 3, labels, anchorTimes: [0], usableClicks: [3], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: xs.map((x) => ({ x: x / WIDTH, y: 0.8 })), calibration: null,
  });
  return { ...run, applicationStatus: "applied" };
}

// 盲审第十轮 4.13：把 1、4 对调以后，视频里红衣是 4 号，正下面的小图里红衣还是 1 号。
test("小图和视频说同一件事：看哪个队形，几号的小图就是那个队形里视频上标着几号的人", () => {
  const run = twoHolds();
  const [first, second] = run.formations;
  const current = { formations: [first, second], transitions: run.formationTransitions };
  /** 小图里 n 号的人框中心，和视频上（取图那一刻）标着 n 号的人的横坐标。 */
  const sameAsVideo = (outcome: ReturnType<typeof swapKeepingEdits>, index: number) => {
    const formation = outcome!.formations[index];
    const reference = buildDancerReference(outcome!.analysis, formation)!;
    return reference.dancerBoxes.map((box, dancer) => [Math.round((box!.x1 + box!.x2) / 2 * WIDTH), reference.dancerTimes[dancer]]);
  };
  const untouched = { analysis: run, ...current } as NonNullable<ReturnType<typeof swapKeepingEdits>>;
  assert.deepEqual([sameAsVideo(untouched, 0), sameAsVideo(untouched, 1)], [[[200, 0], [500, 0]], [[200, 0], [500, 0]]], "没对调过：都取点名那一刻");

  // 整支舞从 4 秒起对调：前一个队形照旧；后一个队形里点名时的编号对不上了，取它自己那一刻。
  const later = swapKeepingEdits(run, null, current, 4, 1, 2)!;
  assert.deepEqual(sameAsVideo(later, 0), [[200, 0], [500, 0]]);
  const at = later.formations[1].videoTime;
  assert.deepEqual(shownAt(later.analysis, later.formations[1].dancers, at), [[1, 850], [2, 600]]);
  assert.deepEqual(sameAsVideo(later, 1), [[850, at], [600, at]]);

  // 从头对调整支舞：点名那一刻也换过，两个队形都还用点名的画面。
  const whole = swapKeepingEdits(run, null, current, 0, 1, 2)!;
  assert.deepEqual([sameAsVideo(whole, 0), sameAsVideo(whole, 1)], [[[500, 0], [200, 0]], [[500, 0], [200, 0]]]);

  // 只在这个队形里对调：只有它自己的小图换。点名就在这个队形里的，还用点名那一刻。
  const here = swapKeepingEdits(run, null, current, first.videoTime, 1, 2, { formationId: first.formationId })!;
  assert.deepEqual([sameAsVideo(here, 0), sameAsVideo(here, 1)], [[[500, 0], [200, 0]], [[200, 0], [500, 0]]]);
  const there = swapKeepingEdits(run, null, current, second.videoTime, 1, 2, { formationId: second.formationId })!;
  assert.deepEqual(sameAsVideo(there, 0), [[200, 0], [500, 0]]);
  assert.deepEqual(sameAsVideo(there, 1), [[850, second.videoTime], [600, second.videoTime]]);
  // 换回来：和没动过一样。
  const back = swapKeepingEdits(there.analysis, null, { formations: there.formations, transitions: there.transitions },
    second.videoTime, 1, 2, { formationId: second.formationId })!;
  assert.deepEqual(sameAsVideo(back, 1), [[200, 0], [500, 0]]);
});

test("用户自己加的队形里只换两个人的站位：小图也跟着视频上的牌子换；那一刻看不见的人留着点名时的小图", () => {
  const run = twoHolds();
  const [, second] = run.formations;
  const [one, two] = second.dancers;
  const added = { videoTime: 4, dancers: [{ ...one, trackId: two.trackId }, { ...two, trackId: one.trackId }] };
  assert.deepEqual(shownAt(run, added.dancers, 4), [[1, 675], [2, 400]]);
  const centres = (reference: NonNullable<ReturnType<typeof buildDancerReference>>) =>
    reference.dancerBoxes.map((box, dancer) => [Math.round((box!.x1 + box!.x2) / 2 * WIDTH), reference.dancerTimes[dancer]]);
  assert.deepEqual(centres(buildDancerReference(run, added)!), [[675, 4], [400, 4]]);

  const lost = { ...run, frames: run.frames.map((frame) => Math.abs(frame.timestamp - 4) > 0.01 ? frame
    : { ...frame, persons: frame.persons.filter((person) => person.trackId !== two.trackId) }) };
  assert.deepEqual(centres(buildDancerReference(lost, added)!), [[200, 0], [400, 4]]);
  // 视频放完以后手摆的队形没有画面：全用点名时的小图。
  assert.deepEqual(buildDancerReference(run, { ...added, videoTime: 99 }), buildDancerReference(run));
});

test("只在一个队形里对调之后，又整支舞对调另一对人：小图只跟整支舞的那次走", () => {
  const run = threeStanding();
  assert.equal(run.formations.length, 1, "fixture: 一个队形");
  const only = run.formations[0];
  const hold = run.segments[0];
  assert.ok(hold.startTime <= 0 && hold.endTime >= 5, "fixture: 从 0 秒站到 5 秒以后，点名在 0 秒");
  const current = { formations: run.formations, transitions: run.formationTransitions };
  const scoped = swapKeepingEdits(run, null, current, only.videoTime, 1, 2, { formationId: only.formationId })!;
  assert.deepEqual(buildDancerReference(scoped.analysis), buildDancerReference(run));
  const after = { formations: scoped.formations, transitions: scoped.transitions };
  // 从 0 秒起整支舞对调 2、3 号（盖住点名那一刻）：和没做过「只在这个队形里对调」时的小图一样。
  const whole = swapKeepingEdits(run, null, current, 0, 2, 3)!;
  const both = swapKeepingEdits(scoped.analysis, null, after, 0, 2, 3)!;
  assert.deepEqual(buildDancerReference(both.analysis)!.dancerBoxes, buildDancerReference(whole.analysis)!.dancerBoxes);
  // 从 3 秒起（站定到一半）整支舞对调：点名的 0 秒在它之前，小图和原来一样。
  const late = swapKeepingEdits(scoped.analysis, null, after, 3, 2, 3)!;
  assert.deepEqual(buildDancerReference(late.analysis)!.dancerBoxes, buildDancerReference(run)!.dancerBoxes);
});

test("renumbered review reasons survive save and reopen", () => {
  assert.deepEqual(normalizeReviewReasons([{ kind: "renumbered", dancerIds: [3, 1, 9], time: 65 }]),
    [{ kind: "renumbered", dancerIds: [1, 3, 9].filter((id) => id <= 15), time: 65 }]);
  assert.equal(describeReviewReason([{ kind: "occluded", dancerIds: [2] }, { kind: "renumbered", dancerIds: [1, 2, 3] }]),
    "编号重新认过，这个手动改的队形没有自动更新，请核对各人编号。", "renumbered wins over occluded");
});

// ── 复核页「此处补点名」（设计稿 R-2） ──
import { encodeDetection, decodeDetection } from "../src/services/detectionCacheCodec";
import { confirmedFormation, formationWithSwap, mergeRebuiltKeepingEdits, planMomentSave, renumberedNear, withMomentInserted } from "../src/cv/runCorrections";
import { briefAddNaming, describeAddNaming } from "../src/components/workflow/addNamingText";

test("the detection cache round-trips boxes, feet and colour descriptors", () => {
  const hist = new Float32Array([0.1, 0.2, 0.3]);
  const detection: VideoDetectionResult = { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml",
    detectionFps: 10, durationSeconds: 1, imageSize: { width: 100, height: 50 }, frames: [
      { timestamp: 0, detections: [
        { bbox: { x1: 1, y1: 2, x2: 3, y2: 4 }, score: 0.9, footPoint: { x: 2, y: 4 }, hist, valid: [true, false, true] },
        { bbox: { x1: 5, y1: 6, x2: 7, y2: 8 }, score: 0.5, footPoint: { x: 6, y: 8 }, hist: null, valid: null },
      ] },
    ] };
  const { json, hist: bin } = encodeDetection("v#1", detection);
  const back = decodeDetection("v#1", json, bin);
  assert.ok(back);
  assert.deepEqual(back.frames[0].detections[0].bbox, { x1: 1, y1: 2, x2: 3, y2: 4 });
  assert.deepEqual(Array.from(back.frames[0].detections[0].hist ?? []).map((v) => Math.round(v * 10) / 10), [0.1, 0.2, 0.3]);
  assert.deepEqual(back.frames[0].detections[0].valid, [true, false, true]);
  assert.equal(back.frames[0].detections[1].hist, null);
  assert.equal(back.frames[0].detections[1].valid, null);
  assert.equal(decodeDetection("other#2", json, bin), null, "a different video or revision is not reused");
});

test("re-recognising after an extra naming keeps unchanged confirmed formations and flags only edited ones whose numbers changed", () => {
  const run = twoHolds();
  const [first, second] = run.formations;
  const confirmedFirst = { ...first, needsReview: false, reviewReasons: undefined };
  const editedSecond = { ...second, isManuallyEdited: true };
  // 重建结果：前半段编号不变，后半段两人互换（等于补点名改了后面的编号）。
  const swapped = rebuildWithSwapForTest(run, 4);
  assert.deepEqual(renumberedNear(run, swapped, 2), []);
  assert.deepEqual(renumberedNear(run, swapped, 7), [1, 2]);
  const outcome = mergeRebuiltKeepingEdits(run, swapped, { formations: [confirmedFirst, editedSecond], transitions: run.formationTransitions }, 0);
  assert.equal(outcome.formations[0].needsReview, false, "the unchanged confirmed formation stays confirmed");
  // 主人 2026-12-25：确认过的队形不标「位置没把握」。重算出来的站位又带着圈时，照旧算确认的这个队形也不带。
  const ringedAgain = { ...swapped, formations: swapped.formations.map((formation, index) => index === 0
    ? { ...formation, dancers: formation.dancers.map((d) => ({ ...d, depthUncertain: true })),
        rawDancers: formation.dancers.map((d) => ({ ...d, depthUncertain: true })) }
    : formation) };
  const again = mergeRebuiltKeepingEdits(run, ringedAgain, { formations: [confirmedFirst, editedSecond], transitions: run.formationTransitions }, 0);
  assert.equal(again.formations[0].needsReview, false);
  assert.deepEqual([...again.formations[0].dancers, ...(again.formations[0].rawDancers ?? [])].filter((d) => d.depthUncertain), []);
  assert.equal(outcome.formations[1].formationId, editedSecond.formationId);
  assert.deepEqual(outcome.formations[1].reviewReasons?.[0], { kind: "renumbered", dancerIds: [1, 2], time: 0 });
  assert.equal(outcome.keptManual, 1);
});

test("what the user is told after tapping everyone here", () => {
  assert.equal(describeAddNaming(64, { kind: "done", time: 65.5, moved: true, keptManual: 2 }),
    "1:04 有人挡住，已挪到 1:05。已按补点重新认人，前后的编号和队形都更新了。2 个队形的编号有变，已标待确认。");
  assert.equal(describeAddNaming(64, { kind: "done", time: 64, moved: false, keptManual: 0 }), "已按补点重新认人，前后的编号和队形都更新了。");
  assert.match(describeAddNaming(64, { kind: "no-moment" }) ?? "", /前后 3 秒都有人挡住/);
  assert.match(describeAddNaming(64, { kind: "no-cache" }) ?? "", /重新识别视频/);
  assert.match(describeAddNaming(64, { kind: "video-over" }) ?? "", /视频已放完/);
  assert.equal(describeAddNaming(64, { kind: "cancelled" }), null);
});

import { rebuildWithSwap } from "../src/cv/runCorrections";
function rebuildWithSwapForTest(run: AutoFormationAnalysisRun, time: number): AutoFormationAnalysisRun {
  return { ...rebuildWithSwap(run, null, time, 1, 2), applicationStatus: "applied" };
}

// ── 第 1 轮审查修复 ──
import { withDancerLooks, withoutRemovedSpans, withoutFormation } from "../src/cv/runCorrections";
import { correctionsAsClicks } from "../src/cv/namingAfterSwaps";
import { detectionCacheKey } from "../src/services/detectionCacheCodec";

test("review 41-5: names and colours follow the dancer into rebuilt formations", () => {
  const run = twoHolds();
  const named = run.formations.map((formation) => ({ ...formation, dancers: formation.dancers.map((d) => d.id === 1 ? { ...d, name: "小林", color: "#ff0000" } : d) }));
  const rebuilt = withDancerLooks(rebuildWithSwapForTest(run, 4).formations, named);
  for (const formation of rebuilt) {
    const one = formation.dancers.find((d) => d.id === 1);
    assert.equal(one?.name, "小林");
    assert.equal(one?.color, "#ff0000");
  }
});

test("review 41-3: formations the user deleted stay deleted after re-recognising", () => {
  const run = twoHolds();
  const deleted = withoutFormation(run, run.formations[1].formationId);
  const spans = deleted.identity?.removedSpans ?? [];
  assert.equal(spans.length, 1);
  const again = withoutRemovedSpans(run, spans);
  assert.equal(again.formations.length, 1);
  assert.deepEqual(again.identity?.removedSpans, spans);
});

test("review 41-6: when ids collide the analysis is renamed too, so later fixes still find the formation", () => {
  const run = twoHolds();
  const [first, second] = run.formations;
  // 作品里第一个队形被手动挪到 4 秒之后、还占着第二个的 id：重建出来的第二个队形要换 id，分析里也要换。
  // 4 秒前保留下来的队形恰好用着重建后 4 秒后那个队形的 id（auto-form-2）。
  const current = { formations: [{ ...first, formationId: second.formationId }], transitions: [] };
  const outcome = mergeRebuiltKeepingEdits(run, rebuildWithSwapForTest(run, 4), current, 4);
  const ids = new Set(outcome.formations.map((f) => f.formationId));
  assert.equal(ids.size, outcome.formations.length, "no duplicate ids in the piece");
  const later = outcome.formations.find((f) => f.videoTime > 4);
  assert.ok(later && later.formationId !== second.formationId, "the rebuilt later formation got a new id");
  assert.ok(outcome.analysis.formations.some((f) => f.formationId === later.formationId), "and the analysis uses the same new id");
  assert.ok(outcome.analysis.segments.some((segment) => segment.linkedFormationId === later.formationId));
});

test("review 41-2: the detection cache is found by the video alone, not by the in-memory revision", () => {
  assert.equal(detectionCacheKey({ uri: "file:///a.mov" }), "file:///a.mov");
  // 作品里的视频按相对路径认：应用升级后完整路径变了，也还是同一段（2026-12-25）。
  const media = "choreostage-media/video-1.mov";
  assert.equal(detectionCacheKey({ uri: `file:///container-1/${media}`, mediaPath: media }),
    detectionCacheKey({ uri: `file:///container-2/${media}`, mediaPath: media }));
});

// ── 第 2 轮审查修复 ──
test("review 42-2: earlier swaps become two-person namings so re-recognising keeps them", () => {
  const run = rebuildWithSwapForTest(twoHolds(), 4);
  const clicks = correctionsAsClicks(run.frames, [{ time: 4, a: 1, b: 2 }], { width: WIDTH, height: HEIGHT }, 0.1);
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].pts, 4);
  const left = clicks[0].points.find((point) => point.dancer === 2);
  assert.ok(left && left.x < 0.5, "after the swap No. 2 is the person on the left");
  assert.deepEqual(correctionsAsClicks(run.frames, [{ time: 99, a: 1, b: 2 }], { width: WIDTH, height: HEIGHT }, 0.1), [], "no frame, no naming");
});

test("review 42-1: re-recognising is not applied when the piece changed meanwhile", () => {
  assert.match(describeAddNaming(64, { kind: "stale" }) ?? "", /这次补点没有生效/);
});

// 盲审第九轮 3.29：手机上队形图上面只有一行，整句放不下就变成「…」，全文又在下面写一遍。
test("every result of adding a naming has a one-line form; what it leaves out goes in the extra line, not twice", () => {
  const all: Parameters<typeof describeAddNaming>[1][] = [
    { kind: "done", time: 65.5, moved: true, keptManual: 2 }, { kind: "done", time: 64, moved: false, keptManual: 0 },
    { kind: "no-moment" }, { kind: "video-over" }, { kind: "stale" }, { kind: "limit" }, { kind: "no-cache" }, { kind: "unavailable" }, { kind: "busy" }, { kind: "cancelled" }];
  for (const outcome of all) {
    const full = describeAddNaming(64, outcome), { brief, extra } = briefAddNaming(64, outcome);
    assert.equal(brief === undefined, full === null, `${outcome.kind}: said short exactly when it is said at all`);
    // 393 宽的手机上那一行约 26 个字，旁边还要放得下「撤销」。
    if (brief) assert.ok(brief.length <= 20 && brief.length < full!.length, `${outcome.kind}: ${brief}`);
    if (extra) assert.ok(!extra.includes(brief!), `${outcome.kind}: ${extra}`);
  }
  assert.equal(briefAddNaming(64, all[0]).extra, "1:04 有人挡住，已挪到 1:05。2 个队形的编号有变，已标待确认。");
  assert.equal(briefAddNaming(64, all[1]).extra, "", "nothing more to know: no empty second sentence");
});

// ---- 重建多出或少了队形时，自动队形的编号（auto-form-N）整体错开：手动改过的卡片仍要对着自己那一段 ----

/** 三段站定：0–6、8–14、16–24 秒。spots：每段里每个人站在画面的哪（横向），不给就是两个人。 */
function threeHolds(spots = [[200, 500], [300, 850], [450, 650]]): AutoFormationAnalysisRun {
  const people = spots[0].map((_x, index) => index);
  const frames = [];
  for (let step = 0; step < 240; step += 1) {
    const t = step / 10;
    const at = t <= 6 ? 0 : t < 8 ? (t - 6) / 2 : t <= 14 ? 1 : t < 16 ? 1 + (t - 14) / 2 : 2;
    const from = Math.floor(at);
    const to = Math.min(2, from + 1);
    frames.push({ timestamp: t, detections: people.map((i) => {
      const x = spots[from][i] + (spots[to][i] - spots[from][i]) * (at - from);
      return { bbox: { x1: x - 40, y1: 100, x2: x + 40, y2: 400 }, score: 0.9, footPoint: { x, y: 400 }, hist: null, valid: null };
    }) });
  }
  const labels: IdentityLabel[] = frames.flatMap((_f, pos) => people.map((det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })));
  const run = buildAnchoredAnalysisRun({ sampleFps: 10,
    detection: { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10, durationSeconds: 24, imageSize: { width: WIDTH, height: HEIGHT }, frames },
    inputUri: "file:///a.mov", expectedPeople: people.length, labels, anchorTimes: [0], usableClicks: [people.length], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: spots[0].map((x) => ({ x: x / WIDTH, y: 0.8 })), calibration: null,
  });
  return { ...run, applicationStatus: "applied" };
}

test("复核后失去底稿的手摆卡，换回时只归还代表帧和原始测量都唯一对应的段",()=>{
  for (const cause of ["same","raw","missing","other","editor","automatic","duplicate","time"]) {
    const run=threeHolds();
    run.identity!.tracking="auto";
    run.identity!.numberingBasis={labels:0,clicks:0};
    const shown=structuredClone(run.formations),manual=shown[1];
    Object.assign(manual,{isManuallyEdited:true,positionEdited:true});
    manual.dancers[0].x+=.1;
    const current={formations:shown,transitions:run.formationTransitions};
    const fresh=rebuildWithSwap(run,null,7,1,2,{endTime:15,placed:false,current});
    const prior={...fresh,formations:fresh.formations.filter((_,i)=>i!==1),
      segments:fresh.segments.filter((_,i)=>i!==1),formationTransitions:[]};
    const back=rebuildWithSwap(prior,null,7,1,2,{endTime:cause==="other"?15.1:15,placed:cause==="editor",current});
    if (cause==="raw") manual.rawDancers![0].x+=5;
    if (cause==="missing") delete manual.rawDancers;
    if (cause==="duplicate") manual.rawDancers![0]={...manual.rawDancers![1]};
    if (cause==="automatic") delete manual.positionEdited;
    if (cause==="time") manual.videoTime+=.1;
    const saved=structuredClone({prior,back,shown});
    const result=mergeRebuiltKeepingEdits(prior,back,current,7,{swaps:1});
    const g=result.analysis.segments.find(s=>s.representativeTime===run.formations[1].videoTime)!;
    assert.equal(g.linkedFormationId===manual.formationId,cause==="same",cause);
    const id=result.analysis.formations.find(f=>f.videoTime===g.representativeTime)!.formationId;
    assert.equal(g.linkedFormationId,id);
    assert.deepEqual(result.formations.find(f=>f.formationId===manual.formationId)?.dancers,manual.dancers);
    assert.deepEqual({prior,back,shown},saved);
  }
});

test("完整入窗的同一站定核心只换号时保留原来的取样和结束，换过观测、手摆及截断不借旧时刻",()=>{
  for (const cause of ["same","stale","duplicate","changed","short","hand","unrelated","review","source","pose","overlap"]) {
    const run=threeHolds(),g=run.segments[1],f=run.formations[1];
    run.identity!.tracking="auto";
    const at=7,until=cause==="short"?g.endTime+.05:15;
    const displayed=structuredClone(run.formations);
    if (cause==="hand") displayed[1].isManuallyEdited=true;
    const inputs={formations:displayed,transitions:run.formationTransitions};
    const next=rebuildWithSwap(run,null,at,1,2,{endTime:until,placed:false});
    const h=next.segments[1],card=next.formations[1];
    assert.equal(g.representativeTime,h.representativeTime);
    const changed=g.endTime+.1;
    next.segments=next.segments.map(s=>s!==h?s:{...h,endTime:changed,
      positionFrameTimestamps:h.positionFrameTimestamps!.slice(1)});
    if (cause==="changed") {
      const i=next.frames.findIndex(x=>x.timestamp===g.representativeTime);
      const frame=next.frames[i];
      next.frames[i]={...frame,persons:frame.persons.map((p,j)=>j?p:{...p,confidence:.1})};
    }
    if (cause==="stale") f.rawDancers![0].x+=5;
    if (cause==="duplicate") f.rawDancers![0]={...f.rawDancers![1]};
    if (cause==="review") next.segments[1].needsReview=true;
    if (cause==="unrelated") next.formations[1]={...card,dancers:card.dancers.map(d=>({...d,x:d.x+1}))};
    if (cause==="source") next.segments[1].sourceFrameTimestamps=h.sourceFrameTimestamps.slice(1);
    if (cause==="pose") next.segments[1].holdSource="pose";
    if (cause==="overlap") run.identity!.removedSpans=[{start:f.videoTime-.1,end:f.videoTime+.1}];
    const saved=structuredClone({run,next,displayed});
    const merged=mergeRebuiltKeepingEdits(run,next,inputs,at,{swaps:0});
    const now=merged.analysis.segments.find(s=>s.representativeTime===g.representativeTime)!;
    assert.equal(now.endTime,cause==="same"?g.endTime:changed,cause);
    assert.deepEqual({run,next,displayed},saved);
    if (cause==="same") {
      assert.deepEqual(now.positionFrameTimestamps,g.positionFrameTimestamps);
      assert.deepEqual(now.dancers,h.dancers);
      const edge=merged.analysis.formationTransitions.find(t=>t.fromFormationId===now.linkedFormationId)!;
      assert.equal(edge.startTime,g.endTime);
      assert.equal(edge.duration,Math.round((edge.endTime-edge.startTime)*100)/100);
    }
  }
});

test("限段对调令重切漏掉前段卡时，保留已显示的原测量、编号和断开的过渡",()=>{
  const run=threeHolds();
  const [a,b,c]=run.formations;
  const saved=structuredClone(run),current={formations:run.formations,transitions:run.formationTransitions};
  const result=swapKeepingEdits(run,null,current,15,1,2,undefined,{endTime:23})!;
  const original=result.analysis;
  assert.equal(original.formations.length,3);
  const miss={...original,formations:[original.formations[0],original.formations[2]],
    segments:[original.segments[0],original.segments[2]],formationTransitions:[{
      ...original.formationTransitions[0],fromFormationId:a.formationId,toFormationId:c.formationId,
      endTime:original.segments[2].startTime}]};
  const join=(prior:AutoFormationAnalysisRun,next=miss)=>mergeRebuiltKeepingEdits(prior,next,
    {formations:prior.formations,transitions:prior.formationTransitions},15,{swaps:0});
  const merged=join(run);
  assert.deepEqual(run,saved);
  assert.deepEqual(merged.formations.slice(0,2),[a,b]);
  assert.deepEqual(merged.analysis.formations.slice(0,2),[a,b]);
  assert.deepEqual(merged.analysis.segments.slice(0,2),run.segments.slice(0,2));
  assert.equal(merged.analysis.formations.length,merged.formations.length);
  assert.equal(merged.analysis.frames,original.frames);
  const edges=(r:AutoFormationAnalysisRun)=>r.formationTransitions.map(t=>[t.fromFormationId,t.toFormationId]);
  assert.deepEqual(edges(merged.analysis),edges(run));
  const broken=join({...run,formationTransitions:[]});
  assert.deepEqual(edges(broken.analysis),[]);
  const changed=join(run,{...miss,frames:miss.frames.map(f=>f.timestamp===b.videoTime?{...f,persons:[]}:f)});
  assert.ok(!changed.analysis.formations.some(f=>f.formationId===b.formationId));
});

test("别处换号不为原来断开的过渡添加待确认提示",()=>{
  const run={...threeHolds(),formationTransitions:[]};
  const displayed={formations:run.formations,transitions:[]};
  const [a,b,c]=run.formations;
  const absent=(time:number,until:number,from:Formation,to:Formation)=>{
    const result=swapKeepingEdits(run,null,displayed,time,1,2,undefined,{endTime:until})!;
    const across=(t:AutoFormationAnalysisRun["formationTransitions"][number])=>
      t.fromFormationId===from.formationId && t.toFormationId===to.formationId;
    assert.equal(result.analysis.formationTransitions.some(across),false);
    assert.equal(result.transitions.some(across),false);
  };
  absent(15,23,a,b);
  absent(0,7,b,c);
  // 新增的分段仍须保留真实的新过渡，不能一概跳过。
  const split=swapKeepingEdits(run,null,displayed,3,1,2,undefined,{endTime:6.1})!;
  assert.equal(split.formations.length,4);
  assert.ok(split.transitions.some(t=>t.fromFormationId===split.formations[0].formationId &&
    t.toFormationId===split.formations[1].formationId));
});

test("限段换号的两边独立保留实测，手定起止和手摆仅作用于展示",()=>{
  const run=threeHolds();
  const [a,b,c]=run.formations,[sa,sb,sc]=run.segments;
  const saved=structuredClone(run);
  const at=a.videoTime+.2;
  const first={...a,startTime:at,endTime:sa.endTime,videoTime:at};
  const last={...c,isManuallyEdited:true,confirmed:true,needsReview:false,
    dancers:c.dancers.map(d=>({...d,x:d.x+.01}))};
  const displayed={formations:[first,b,last],transitions:run.formationTransitions};
  const rebuilt=rebuildWithSwap(run,null,7,1,2,{endTime:15});
  const shifted={...rebuilt,formations:rebuilt.formations.map((f,i)=>i===1 ? f : {...f,videoTime:f.videoTime+.1}),
    segments:rebuilt.segments.map((s,i)=>i===1 ? s : {...s,representativeTime:s.representativeTime+.1})};
  const result=mergeRebuiltKeepingEdits(run,shifted,displayed,7,{swaps:0});
  assert.deepEqual(run,saved);
  assert.deepEqual(result.formations[0],first);
  assert.deepEqual(result.formations[2],last);
  assert.equal(result.analysis.formations[0].videoTime,a.videoTime);
  assert.equal(result.analysis.formations[2].videoTime,c.videoTime);
  assert.deepEqual(result.analysis.formations[2].dancers,c.dancers);
  assert.deepEqual(result.analysis.segments.map(s=>s.representativeTime),
    [sa.representativeTime,rebuilt.segments[1].representativeTime,sc.representativeTime]);
  assert.equal(idAt(result.analysis,10,300),2);
  assert.equal(idAt(result.analysis,20,450),1);
  assert.ok(sb.startTime>=7 && sb.endTime<15);
});

test("限段换号不能让未动的改名卡与只接边的新片段并排重复，也不能跨断边接回",()=>{
  const base=threeHolds();
  const [a,b,c]=base.formations,[sa,sb,sc]=base.segments;
  const run={...base,formationTransitions:base.formationTransitions.slice(0,1)};
  const title={...c,name:"尾声",nameEdited:true as const};
  const shown={formations:[a,b,title],transitions:run.formationTransitions};
  const rebuilt=rebuildWithSwap(run,null,7,1,2,{endTime:15});
  const newTime=sc.endTime+.2;
  const fresh={...rebuilt,formations:[...rebuilt.formations.slice(0,2),{...c,videoTime:newTime}],
    segments:[...rebuilt.segments.slice(0,2),{...sc,startTime:sc.endTime,endTime:newTime+.2,representativeTime:newTime}]};
  const join=(r:AutoFormationAnalysisRun)=>mergeRebuiltKeepingEdits(run,r,shown,7,{swaps:0});
  const next=join(fresh);
  assert.equal(next.formations.length,3);
  assert.equal(next.formations[2].name,title.name);
  assert.equal(next.formations[2].videoTime,c.videoTime);
  assert.deepEqual(next.analysis.segments[2],sc);
  assert.equal(next.analysis.formationTransitions.some(t=>t.toFormationId===c.formationId),false);
  assert.ok(sa.endTime<7 && sb.endTime<15);
  // 重新识别的帧不能当作同批实测，即使 id、秒数完全没变。
  const changed=join({...fresh,frames:fresh.frames.map(f=>f.timestamp===c.videoTime?{...f,persons:[]}:f)});
  assert.equal(changed.analysis.formations[2].videoTime,newTime);
  const unscoped=mergeRebuiltKeepingEdits(run,fresh,shown,7);
  assert.equal(unscoped.analysis.formations[2].videoTime,newTime);
});

test("an earlier swap that adds a formation leaves every hand-edited card tied to the hold it was made from", () => {
  const run = threeHolds();
  assert.equal(run.formations.length, 3, "fixture: three held formations");
  const edited = run.formations.map((formation, index) => index === 0 ? formation
    : { ...formation, isManuallyEdited: true, dancers: formation.dancers.map((d) => ({ ...d, y: d.y + 1 })) });
  // 只换 3 秒到 6 秒：第一段站定被切成两段，后面的自动编号全部加一。
  const outcome = swapKeepingEdits(run, null, { formations: edited, transitions: run.formationTransitions }, 3, 1, 2, undefined, { endTime: 6.1 });
  assert.ok(outcome);
  assert.equal(outcome.analysis.formations.length, 4, "fixture: the swap splits the first hold");
  const ids = outcome.analysis.segments.map((segment) => segment.linkedFormationId);
  assert.equal(new Set(ids).size, ids.length, "no two holds share an id");
  assert.deepEqual([...outcome.analysis.formations.map((f) => f.formationId)].sort(), [...ids].sort());
  for (const card of edited.slice(1)) {
    const hold = outcome.analysis.segments.find((segment) => segment.linkedFormationId === card.formationId);
    assert.ok(hold && hold.startTime <= card.videoTime && hold.endTime >= card.videoTime, `${card.formationId} at ${card.videoTime}s points at its own hold`);
  }
  // 「只改这个队形」只换这张卡自己那一段的视频编号。
  const card = edited[2];
  const current = { formations: outcome.formations, transitions: outcome.transitions };
  const here = swapKeepingEdits(outcome.analysis, null, current, card.videoTime, 1, 2, { formationId: card.formationId });
  const hold = outcome.analysis.segments.find((segment) => segment.linkedFormationId === card.formationId)!;
  const changed = here!.analysis.frames.filter((frame, index) => JSON.stringify(frame) !== JSON.stringify(outcome.analysis.frames[index])).map((frame) => frame.timestamp);
  assert.ok(changed.length > 0 && changed.every((time) => time >= hold.startTime - 1e-6 && time <= hold.endTime + 1e-6));
  // 删掉这张卡后重新认人，它不会又回来。
  const deleted = withoutFormation(outcome.analysis, card.formationId);
  const again = withoutRemovedSpans(threeHolds(), deleted.identity!.removedSpans ?? []);
  assert.deepEqual(again.formations.map((f) => f.videoTime), run.formations.slice(0, 2).map((f) => f.videoTime));
});

test("a moment saved into the preview survives re-recognising after an extra naming", () => {
  const run = threeHolds();
  const plan = planMomentSave(run, run.formations, null, 7, 0.5);
  assert.ok("kind" in plan && plan.kind === "insert");
  if (!("kind" in plan) || plan.kind !== "insert") return;
  const preview = withMomentInserted(run, plan);
  const outcome = mergeRebuiltKeepingEdits(preview.run, threeHolds(),
    { formations: preview.run.formations, transitions: preview.run.formationTransitions }, 0, { countChangedConfirmed: true });
  assert.deepEqual(outcome.formations.map((f) => f.videoTime), preview.run.formations.map((f) => f.videoTime));
  assert.ok(outcome.formations.some((f) => f.formationId === preview.formationId));
});

// ── 盲审第八轮：改错编号以后，写着「已确认」的、小图上的、视频放完以后的，都得是改完的样子。 ──
import { swapRangeAt } from "../src/cv/runCorrections";
import { blockAtTime, buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";

test("对调换到的队形，原来写着「已确认」的退回待确认，说清换了几号；没换到的照旧已确认（1.2）", () => {
  const run = threeHolds();
  const confirmed = run.formations.map((formation) => ({ ...formation, needsReview: false, reviewReasons: undefined }));
  const outcome = swapKeepingEdits(run, null, { formations: confirmed, transitions: run.formationTransitions }, 7, 1, 2)!;
  assert.equal(outcome.formations.length, 3);
  assert.deepEqual(outcome.formations.map((formation) => formation.needsReview === true), [false, true, true]);
  for (const formation of outcome.formations.slice(1)) {
    assert.deepEqual(formation.reviewReasons?.[0], { kind: "renumbered", dancerIds: [1, 2], time: 7, updated: true, before: { swaps: 0 } });
    assert.equal(describeReviewReason(formation.reviewReasons), "1、2 号的编号改过，队形已经跟着换了，请核对一下。");
  }
  // 「手动改过的 N 个队形没动」只数真没动的。
  assert.equal(outcome.keptManual, 0);
  // 存盘再打开，说法不变。
  assert.deepEqual(normalizeReviewReasons(JSON.parse(JSON.stringify(outcome.formations[1].reviewReasons))), outcome.formations[1].reviewReasons);
  // 只换到第三个队形之前：第三个的编号没变，还是已确认。
  const partly = swapKeepingEdits(run, null, { formations: confirmed, transitions: run.formationTransitions }, 7, 1, 2,
    undefined, { endTime: run.segments[2].startTime - 0.5 })!;
  assert.deepEqual(partly.formations.map((formation) => formation.needsReview === true), [false, true, false]);
});

// 盲审第十轮 4.2：没人点过「正确」的队形也写「已确认」。confirmed 只在有人点过、又没有重新变成待确认时留着。
// 4.6：把 1、2 换错再换回来，第 2、3 个队形仍留在待确认里，要重新核对。
test("点过「正确」的记号：对调换了号就没了，换回来照原样恢复；没点过的恢复成没点过", () => {
  const run = threeHolds();
  const [first, second, third] = run.formations;
  const seen = [confirmedFormation(first), confirmedFormation(second), { ...third, needsReview: false, reviewReasons: undefined }];
  assert.equal(seen[1].confirmed, true);
  const current = { formations: seen, transitions: run.formationTransitions };
  const swapped = swapKeepingEdits(run, null, current, 7, 1, 2)!;
  assert.deepEqual(swapped.formations.map((formation) => formation.confirmed), [true, undefined, undefined]);
  assert.deepEqual(swapped.formations.map((formation) => formation.needsReview === true), [false, true, true]);
  // 存盘、重开以后再换回来，也一样。
  const reopened = swapped.formations.map((formation) => ({ ...formation, reviewReasons: normalizeReviewReasons(JSON.parse(JSON.stringify(formation.reviewReasons ?? null))) }));
  const back = swapKeepingEdits(swapped.analysis, null, { formations: reopened, transitions: swapped.transitions }, 7, 1, 2)!;
  assert.deepEqual(back.formations.map((formation) => formation.needsReview === true), [false, false, false]);
  assert.deepEqual(back.formations.map((formation) => formation.confirmed), [true, true, undefined]);
  assert.ok(back.formations.every((formation) => !formation.reviewReasons));
  assert.deepEqual(back.formations.map((formation) => formation.dancers.map(({ id, x }) => [id, x])), seen.map((formation) => formation.dancers.map(({ id, x }) => [id, x])));
});

test("又换了别的人：编号改过的话接着说，全部换回去才恢复；手动改过的队形也一样", () => {
  const run = threeHolds();
  const [first, second, third] = run.formations;
  const byHand = confirmedFormation({ ...third, isManuallyEdited: true, dancers: third.dancers.map((dancer) => ({ ...dancer, y: dancer.y + 1 })) });
  const start = { formations: [first, confirmedFormation(second), byHand], transitions: run.formationTransitions };
  const once = swapKeepingEdits(run, null, start, 7, 1, 2)!;
  const at = (outcome: typeof once) => ({ formations: outcome.formations, transitions: outcome.transitions });
  // 只有两个人，换一次再换一次就是换回去；中间插一次只换第二个队形的。
  const again = swapKeepingEdits(once.analysis, null, at(once), 7, 1, 2, undefined, { endTime: run.segments[2].startTime - 0.5 })!;
  assert.deepEqual(again.formations.map((formation) => formation.needsReview === true), [first.needsReview === true, false, true], "第二个换回去了，第三个还没有");
  assert.equal(again.formations[1].confirmed, true);
  const whole = swapKeepingEdits(again.analysis, null, at(again), run.segments[2].startTime - 0.5, 1, 2)!;
  assert.equal(whole.formations[2].needsReview, false);
  assert.equal(whole.formations[2].confirmed, true);
  assert.deepEqual(whole.formations[2].dancers, byHand.dancers);
  // 恢复成「已确认」的不再说「手动改过的 1 个队形没动，已标待确认」（盲审第十轮 5.1）；还没换回去的照数。
  assert.deepEqual([once.keptManual, again.keptManual, whole.keptManual], [1, 0, 0]);
});

test("补点名重新认过人以后，「改号以前」不再作数", () => {
  const run = threeHolds();
  const seen = run.formations.map(confirmedFormation);
  const swapped = swapKeepingEdits(run, null, { formations: seen.map((formation) => ({ ...formation, isManuallyEdited: true })), transitions: run.formationTransitions }, 7, 1, 2)!;
  assert.ok(swapped.formations[2].reviewReasons?.[0].before);
  const named = mergeRebuiltKeepingEdits(swapped.analysis, swapped.analysis, swapped, 0, { countChangedConfirmed: true });
  assert.equal(named.formations[2].reviewReasons?.[0].kind, "renumbered");
  assert.equal(named.formations[2].reviewReasons?.[0].before, undefined);
});

test("重算以后和原来一样的：点过「正确」的还算，没点过的不会变成点过", () => {
  const run = threeHolds();
  const current = { formations: [run.formations[0], confirmedFormation(run.formations[1]), { ...run.formations[2], needsReview: false, reviewReasons: undefined }], transitions: run.formationTransitions };
  const same = mergeRebuiltKeepingEdits(run, run, current, 0, { countChangedConfirmed: true });
  assert.deepEqual(same.formations.map((formation) => formation.confirmed), [undefined, true, undefined]);
  // 换了镜子线，手动的一律重新核对。
  const manual = { ...current, formations: current.formations.map((formation) => ({ ...formation, isManuallyEdited: true })) };
  const asked = mergeRebuiltKeepingEdits(run, run, manual, 0, { countChangedConfirmed: true, reviewAllManual: true });
  assert.deepEqual(asked.formations.map((formation) => [formation.needsReview, formation.confirmed]), [[true, undefined], [true, undefined], [true, undefined]]);
});

test("编辑页「从此起对调」一下改好几个队形，点过的「正确」不再算；只换这一个队形和拖动一样，还算", () => {
  const seen = confirmedFormation(threeHolds().formations[1]);
  assert.equal(formationWithSwap(seen, 1, 2, "from-here", true).confirmed, undefined);
  assert.notEqual(formationWithSwap(seen, 1, 2, "from-here", true).needsReview, true);
  assert.equal(formationWithSwap(seen, 1, 2, "this-only", false).confirmed, true);
});

test("核对用的小图取没被对调过的那次点名：后半段换到结尾，小图和前半段的视频还对得上（1.3）", () => {
  const base = threeHolds();
  const [first, second] = base.segments;
  const run = { ...base, identity: { ...base.identity!, anchorTimes: [first.startTime, second.startTime + 0.5] } };
  // 让后面那次点名更清楚（人更高），原来会挑它。
  const taller = { ...run, frames: run.frames.map((frame) => frame.timestamp < second.startTime ? frame
    : { ...frame, persons: frame.persons.map((person) => ({ ...person, bbox: { ...person.bbox, y1: person.bbox.y1 - 60 } })) }) };
  assert.ok(buildDancerReference(taller)!.dancerTimes.every((time) => time! >= second.startTime), "fixture: 后面那次更清楚");
  const swapped = swapKeepingEdits(taller, null, { formations: run.formations, transitions: run.formationTransitions }, 7, 1, 2)!;
  const after = buildDancerReference(swapped.analysis)!;
  assert.deepEqual(after.dancerTimes.slice(0, 2), [first.startTime, first.startTime], "换过号的两个人改用前面那次点名");
  assert.deepEqual(after.dancerBoxes[0], buildDancerReference({ ...taller, identity: { ...run.identity, anchorTimes: [first.startTime] } })!.dancerBoxes[0]);
  assert.ok(after.dancerBoxes[0]!.x1 < after.dancerBoxes[1]!.x1, "1 号还是左边那个人");
  // 换了又换回来：不算换过，还用最清楚的那次。
  const back = swapKeepingEdits(swapped.analysis, null, { formations: swapped.formations, transitions: swapped.transitions }, 7, 1, 2)!;
  assert.deepEqual(buildDancerReference(back.analysis), buildDancerReference(taller));
});

test("视频放完以后的队形：「从这里到结尾对调」真的换，不重算、不多出要确认的过渡（2.2）", () => {
  const run = threeHolds();
  const end = run.frames[run.frames.length - 1].timestamp;
  const third = run.formations[2];
  const tail = [2, 7].map((after, index) => ({ ...third, formationId: `tail-${index}`, name: `片尾 ${index}`, videoTime: end + after,
    startTime: end + after, endTime: end + after + 3, needsReview: false, reviewReasons: undefined, isManuallyEdited: true }));
  const current = { formations: [...run.formations, ...tail], transitions: run.formationTransitions };
  const cards = buildFormationTimeline(current.formations, run.segments, end);
  const spot = (formation: { dancers: Array<{ id: number; x: number }> }, id: number) => formation.dancers.find((dancer) => dancer.id === id)!.x;
  // 停在片尾第一个队形站到一半的地方：从它开始换起，一直到结尾。
  const range = swapRangeAt(run, end + 3.5, 1, 2, cards);
  assert.deepEqual(range, { start: end + 2, end: null });
  const outcome = swapKeepingEdits(run, null, current, range.start, 1, 2)!;
  for (const index of [3, 4]) {
    assert.equal(spot(outcome.formations[index], 1), spot(third, 2));
    assert.equal(spot(outcome.formations[index], 2), spot(third, 1));
    // 原来写着「已确认」的，和识别出来的一样退回待确认（盲审第八轮复查）。
    assert.equal(outcome.formations[index].needsReview, true);
    assert.equal(describeReviewReason(outcome.formations[index].reviewReasons), "1、2 号的编号改过，队形已经跟着换了，请核对一下。");
  }
  assert.deepEqual(outcome.formations.slice(0, 3), run.formations, "视频里的队形不动");
  assert.equal(outcome.analysis, run);
  assert.equal(outcome.transitions, run.formationTransitions);
  // 从第二个片尾队形换起：第一个不动。
  const later = swapKeepingEdits(run, null, current, swapRangeAt(run, end + 8, 1, 2, cards).start, 1, 2)!;
  assert.equal(later.formations[3], tail[0]);
  assert.equal(spot(later.formations[4], 1), spot(third, 2));
  // 停在最后一个识别出来的队形之后、后面又没有片尾队形：说的就是那个队形，整个换。
  const alone = buildFormationTimeline(run.formations, run.segments, end);
  assert.deepEqual(swapRangeAt(run, end + 0.5, 1, 2, alone), swapRangeAt(run, run.segments[2].endTime, 1, 2));
  // 片尾一个队形里都没有这两个人：如实说没换成。
  assert.equal(swapKeepingEdits(run, null, { ...current, formations: run.formations }, end + 1, 1, 2), null);
});

test("从视频里换到结尾，片尾的队形跟着换，不标「没有自动更新」；只换到半路的不动它", () => {
  const run = threeHolds();
  const end = run.frames[run.frames.length - 1].timestamp;
  const third = run.formations[2];
  const tail = { ...third, formationId: "tail", videoTime: end + 0.1, startTime: end + 0.1, endTime: end + 3, needsReview: false, reviewReasons: undefined, isManuallyEdited: true };
  const current = { formations: [...run.formations, tail], transitions: run.formationTransitions };
  const outcome = swapKeepingEdits(run, null, current, 7, 1, 2)!;
  const after = outcome.formations.find((formation) => formation.formationId === "tail")!;
  assert.deepEqual(after.dancers.map((dancer) => dancer.x), outcome.formations[2].dancers.map((dancer) => dancer.x), "和前一个队形还是同一种站法");
  assert.notDeepEqual(after.dancers.map((dancer) => dancer.x), tail.dancers.map((dancer) => dancer.x));
  assert.deepEqual(after.reviewReasons, [{ kind: "renumbered", dancerIds: [1, 2], time: 7, updated: true, before: { swaps: 0 } }]);
  assert.equal(after.needsReview, true);
  assert.equal(outcome.keptManual, 0);
  // 本来就待确认的：原来的原因留着，不再叠一条。
  const doubtful = { ...tail, needsReview: true, reviewReasons: [{ kind: "identity" as const, dancerIds: [1] }] };
  const still = swapKeepingEdits(run, null, { ...current, formations: [...run.formations, doubtful] }, 7, 1, 2)!;
  assert.deepEqual(still.formations.find((formation) => formation.formationId === "tail")!.reviewReasons, [{ kind: "identity", dancerIds: [2] }]);
  const partly = swapKeepingEdits(run, null, current, 7, 1, 2, undefined, { endTime: run.segments[2].startTime - 0.5 })!;
  assert.equal(partly.formations.find((formation) => formation.formationId === "tail"), tail);
  // 补点名重新认人（不是对调两个人，没法照着换）：片尾的队形标出来请人核对。
  const renamed = mergeRebuiltKeepingEdits(run, rebuildWithSwap(run, null, 7, 1, 2), current, 0, { countChangedConfirmed: true });
  assert.deepEqual(renamed.formations.find((formation) => formation.formationId === "tail")!.reviewReasons, [{ kind: "renumbered", dancerIds: [1, 2], time: 0 }]);
});

test("对调只换号：以前识别的作品里，站位没变的队形照原来的大小和形状画，不变成现在识别会画的样子（盲审第八轮复查）", () => {
  const run = threeHolds();
  const wide = (dancers: FormationDancer[]) => dancers.map((dancer) => ({ ...dancer, x: 50 + (dancer.x - 50) * 1.5 }));
  // 以前识别的：标准队形画成固定大小（这里宽一半），形状也可能认成别的；原始站位和现在一样。
  const old = run.formations.map((formation) => ({ ...formation, dancers: wide(formation.dancers), needsReview: false, reviewReasons: undefined }));
  old[2] = { ...old[2], shape: "free", templateId: "free", name: "队形 3 · 自由队形" };
  const saved = { ...run, formations: old, segments: run.segments.map((segment, index) => ({ ...segment, dancers: old[index].dancers })) };
  const spots = (formation: Formation) => Object.fromEntries(formation.dancers.map((dancer) => [dancer.id, [dancer.x, dancer.y]]));
  const exchanged = (formation: Formation) => ({ 1: spots(formation)[2], 2: spots(formation)[1] });
  const current = { formations: old, transitions: run.formationTransitions };

  const toEnd = swapKeepingEdits(saved, null, current, 7, 1, 2)!;
  assert.deepEqual(toEnd.formations.map(spots), [spots(old[0]), exchanged(old[1]), exchanged(old[2])]);
  assert.deepEqual(toEnd.formations.map((formation) => [formation.shape, formation.templateId, formation.name]),
    old.map((formation) => [formation.shape, formation.templateId, formation.name]));
  assert.deepEqual(toEnd.formations.map((formation) => formation.needsReview === true), [false, true, true]);
  assert.deepEqual(toEnd.analysis.segments.map((segment) => spots({ ...old[0], dancers: segment.dancers })), toEnd.formations.map(spots), "段上的站位和队形是同一份");
  assert.deepEqual(toEnd.formations.map((formation) => formation.dancers.map((dancer) => dancer.trackId)), old.map(() => ["dancer-1", "dancer-2"]));

  // 只换到第三个队形之前：第三个没人换过，还是原样、还是已确认。
  const partly = swapKeepingEdits(saved, null, current, 7, 1, 2, undefined, { endTime: run.segments[2].startTime - 0.5 })!;
  assert.deepEqual(partly.formations.map(spots), [spots(old[0]), exchanged(old[1]), spots(old[2])]);
  assert.deepEqual(partly.formations.map((formation) => formation.needsReview === true), [false, true, false]);

  // 原来就因为形状待确认的：原因留着。
  const doubtful = { ...old[2], needsReview: true, reviewReasons: [{ kind: "shape" as const, dancerIds: [1, 2] }] };
  const still = swapKeepingEdits(saved, null, { ...current, formations: [old[0], old[1], doubtful] }, 7, 1, 2)!;
  assert.equal(still.formations[2].needsReview, true);
  assert.deepEqual(still.formations[2].reviewReasons?.map((reason) => reason.kind), ["shape"]);

  // 原来的代表画面和重建时会挑的不是同一帧：还停在原来那一刻，照样认得出是同一个队形、说得出换了几号。
  const later = { ...old[1], videoTime: old[1].videoTime + 1.5 };
  const same = swapKeepingEdits(saved, null, { ...current, formations: [old[0], later, old[2]] }, 7, 1, 2)!;
  assert.deepEqual(same.formations.map((formation) => formation.videoTime), [old[0].videoTime, later.videoTime, old[2].videoTime]);
  assert.equal(same.analysis.segments[1].representativeTime, later.videoTime);
  assert.deepEqual(spots(same.formations[1]), exchanged(old[1]));
  assert.equal(describeReviewReason(same.formations[1].reviewReasons), "1、2 号的编号改过，队形已经跟着换了，请核对一下。");

  // 站位真的变了的（这里假装原来认到的位置差了一截）：照重算的画。
  const elsewhere = { ...old[1], rawDancers: old[1].rawDancers!.map((dancer) => ({ ...dancer, x: dancer.x + 5 })) };
  const moved = swapKeepingEdits(saved, null, { ...current, formations: [old[0], elsewhere, old[2]] }, 7, 1, 2)!;
  assert.notDeepEqual(spots(moved.formations[1]), exchanged(old[1]));
});

// ── 盲审第十轮 3.1 / 3.2：对调 → 各种改动 → 换回来。台上、视频上的号、标签三样要么一起回到对调以前，要么标待确认、
//    说清台上没有跟着换；两个人反着就绝不能写「已确认 / 不用确认」。下面每一行是一种改动，动的都是第三个队形。 ──
import { choreographyReducer, initialChoreographyState, type ChoreographyState } from "../src/state/ChoreographyContext";
import { standingSwaps } from "../src/cv/swapRecords";
import { planAddedFormation } from "../src/utils/addFormation";

type ChoreographyAction = Parameters<typeof choreographyReducer>[1];

test("对调后改名再换回来：站位和视频不一致时绝不能自动确认", () => {
  const run = threeHolds();
  const original = run.formations.map(confirmedFormation);
  const swapped = swapKeepingEdits(run, null, { formations: original, transitions: run.formationTransitions }, 7, 1, 2)!;
  const renamed = swapped.formations.map((f, i) => i === 2 ? { ...f, name: "尾声", isManuallyEdited: true } : f);
  const back = swapKeepingEdits(swapped.analysis, null, { formations: renamed, transitions: swapped.transitions }, 7, 1, 2)!;
  const third = back.formations[2];
  assert.equal(third.name, "尾声");
  assert.equal(idAt(back.analysis, 20, 450), 1);
  assert.deepEqual(third.dancers, renamed[2].dancers, "保留手工编辑的站位");
  assert.notDeepEqual(third.dancers.map(d => d.x), original[2].dancers.map(d => d.x));
  assert.equal(third.confirmed, undefined);
  assert.equal(third.needsReview, true);
  assert.match(describeReviewReason(third.reviewReasons) ?? "", /没有自动更新/);
});

let fourPeople: AutoFormationAnalysisRun | null = null;
/** 四个人，1 号一直在 2 号左边；后两个队形点过「正确」。 */
function swapPiece(): ChoreographyState {
  const run = fourPeople ??= threeHolds([[100, 200, 300, 400], [300, 480, 700, 900], [80, 180, 800, 900]]);
  const formations = run.formations.map((formation, index) => index === 0 ? { ...formation, needsReview: false, reviewReasons: undefined } : confirmedFormation(formation));
  return { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations },
    autoAnalysis: { ...run, formations }, formationTransitions: run.formationTransitions };
}
const doing = (action: ChoreographyAction) => (state: ChoreographyState) => choreographyReducer(state, action);
/** 检查页的对调；formationId：只改这个队形。 */
function swapOnReview(state: ChoreographyState, time: number, a: number, b: number, endTime?: number, formationId?: string): ChoreographyState {
  const outcome = swapKeepingEdits(state.autoAnalysis!, null, { formations: state.choreography.formations, transitions: state.formationTransitions },
    time, a, b, formationId ? { formationId } : undefined, { endTime });
  return outcome ? choreographyReducer(state, { type: "APPLY_IDENTITY_CORRECTION", payload: outcome }) : state;
}
const swapInEditor = (state: ChoreographyState, from: Formation, a: number, b: number, only = false) =>
  choreographyReducer(state, { type: "SWAP_DANCERS_FROM", payload: { time: from.videoTime, a, b, ...(only ? { formationId: from.formationId } : {}) } });
/** 存盘、关掉再打开；old：这一版以前存的，对调记录里没有 placed，待确认的原因里没有 before。 */
function reopened(state: ChoreographyState, old = false): ChoreographyState {
  const saved = JSON.parse(JSON.stringify(state)) as ChoreographyState;
  const identity = saved.autoAnalysis!.identity!;
  const formations = saved.choreography.formations.map((formation) => ({ ...formation, reviewReasons: normalizeReviewReasons(formation.reviewReasons ?? null)
    ?.map(({ before, ...reason }) => old || !before ? reason : { ...reason, before }) }));
  const corrections = normalizeStoredCorrections(old ? identity.corrections.map(({ placed: _placed, ...swap }) => swap) : identity.corrections);
  return { ...saved, formationEditHistoryPast: [], choreography: { ...saved.choreography, formations }, autoAnalysis: { ...saved.autoAnalysis!, identity: { ...identity, corrections } } };
}
const leftToRight = (spots: Array<{ id: number; x: number }>) => spots.filter(({ id }) => id <= 2).sort((p, q) => p.x - q.x).map(({ id }) => id).join("");
/** 三样放在一起看：台上从左到右、视频上从左到右、标签。片尾手工加的没有画面可对。 */
function seen(state: ChoreographyState, formation: Formation): { stage: string; video: string; asks: string | null } {
  const { frames } = state.autoAnalysis!;
  const labels = buildReviewVideoLabels({ frames, dancers: formation.dancers, currentTime: formation.videoTime, sampleFps: 10 });
  const stage = leftToRight(formation.dancers);
  return { stage, video: formation.videoTime > frames[frames.length - 1].timestamp ? stage : leftToRight(labels.map((label) => ({ id: label.dancerId, x: label.normalizedX }))),
    asks: formation.needsReview ? describeReviewReason(formation.reviewReasons) : null };
}
/** 每个队形的三样都说得通；返回第三个队形：「回」= 和对调以前一样，「问」= 标了待确认。 */
function told(state: ChoreographyState, what: string): string {
  for (const formation of state.choreography.formations) {
    const { stage, video, asks } = seen(state, formation);
    if (asks === null) assert.deepEqual([stage, video], ["12", "12"], `${what}：${formation.formationId} 反着却不用确认`);
    else if (stage !== video) assert.match(asks, /没有自动更新/, `${what}：${formation.formationId}`);
  }
  return seen(state, thirdOf(state)).asks === null ? "回" : "问";
}
const thirdOf = (state: ChoreographyState) => state.choreography.formations.find((formation) => formation.formationId === "auto-form-3")!;

test("自动匿名卡只认出一位换号者时，实名跟视频改号，问号和手摆留空不动",()=>{
  const s=swapPiece(),r=s.autoAnalysis!,third=thirdOf(s);
  const anonymous=(list:FormationDancer[])=>list.map(d=>d.id!==2 ? d :
    {id:-1,name:"?",unidentified:true,x:d.x,y:d.y,identityConfidence:0});
  const reviewReasons=[{kind:"identity" as const,dancerIds:[2],unidentifiedCount:1}];
  const card={...third,needsReview:true,confirmed:undefined,dancers:anonymous(third.dancers),
    rawDancers:anonymous(third.rawDancers??third.dancers),reviewReasons};
  const formations=[...r.formations.slice(0,2),card];
  const segments=r.segments.map((h,i)=>i===2 ? {...h,dancers:anonymous(h.dancers),reviewReasons} : h);
  const input={...s,autoAnalysis:{...r,formations,segments},choreography:{...s.choreography,formations}};
  const before=choreographyReducer(input,{type:"RENAME_DANCER",payload:{dancerId:2,name:"乙"}});
  const first=formations[0],changed=swapInEditor(before,first,1,2),check=(state:ChoreographyState,id:number)=>{
    const shown=thirdOf(state),base=state.autoAnalysis!.formations[2],span=state.autoAnalysis!.segments[2];
    for (const list of [shown.dancers,shown.rawDancers!,base.dancers,base.rawDancers!,span.dancers]) {
      assert.equal(list.find(d=>d.id===id)?.trackId,"dancer-"+id);
      assert.equal(list.some(d=>d.id===3-id),false);
      assert.equal(list.filter(d=>d.unidentified && d.id===-1).length,1);
    }
    for (const item of [shown,base,span]) assert.deepEqual(item.reviewReasons,[{...reviewReasons[0],dancerIds:[3-id]}]);
    assert.equal(shown.dancers.find(d=>d.id===id)?.x,card.dancers.find(d=>d.id===1)?.x);
    assert.deepEqual(shown.dancers.find(d=>d.id===-1),card.dancers.find(d=>d.id===-1));
  };
  check(before,1);
  check(changed,2);
  assert.equal(thirdOf(changed).dancers.find(d=>d.id===2)?.name,"乙");
  const saved=reopened(changed);
  check(swapInEditor(saved,first,2,1),1);
  check(swapOnReview(saved,saved.autoAnalysis!.identity!.corrections[0].time,1,2),1);
  // 中间的两人都在场。其纯改号标志不能在第四次被误判成真手摆。
  const twice=swapInEditor(saved,first,2,3);
  const thrice=swapInEditor(reopened(twice),first,3,2);
  check(thrice,2);
  check(swapInEditor(reopened(thrice),first,2,1),1);
  for (const edit of [{positionEdited:true as const},{isManuallyEdited:true},
    {rawDancers:third.rawDancers??third.dancers},{startTime:17,endTime:23},
    {dancers:card.dancers.map(d=>d.id===1 ? {...d,x:d.x+.01} : d)}]) {
    const protectedCard={...card,...edit};
    const prior={...before,choreography:{...before.choreography,formations:[...formations.slice(0,2),protectedCard]}};
    const edited=swapInEditor(prior,first,1,2);
    assert.deepEqual(thirdOf(edited).dancers.map(d=>d.id),protectedCard.dancers.map(d=>d.id));
    assert.deepEqual(edited.autoAnalysis!.formations[2].dancers.map(d=>d.id),card.dancers.map(d=>d.id));
  }
});

function refitThird(state: ChoreographyState, change: RefitChange) {
  const { patches } = refitWithVacancies(state.choreography.formations, thirdOf(state).formationId, "this", change);
  assert.equal(patches[0].option.key, change.kind === "remove" ? "keep-gap" : "fill-gap");
  return choreographyReducer(state, { type: "REFIT_FORMATIONS", payload: { patches } });
}

for (const ids of [[2], [1], [1, 2]]) {
  test(`编辑页从前一张卡换号：按原位补回 ${ids.join("、")} 号后视频编号各自对应，撤销重做仍一致`, () => {
    const before = swapPiece();
    const missing = refitThird(before, { kind: "remove", ids });
    const first = missing.choreography.formations[0];
    const swapped = swapInEditor(missing, first, 1, 2);
    const restore = (state: ChoreographyState) => ids.reduce((current, id) =>
      refitThird(current, { kind: "add", dancer: { id, name: String(id) } }), state);
    const original = thirdOf(before);
    const expected = shownAt(before.autoAnalysis!, original.dancers, original.videoTime);
    assert.equal(expected.length, 4);
    const check = (state: ChoreographyState) => {
      const card = thirdOf(state);
      assert.deepEqual(shownAt(state.autoAnalysis!, card.dancers, card.videoTime), expected);
      const placed = handPlacedFormations([card], state.autoAnalysis!.formations);
      const [raw] = formationsForView([card], true, placed);
      assert.deepEqual(shownAt(state.autoAnalysis!, raw.dancers, card.videoTime), expected, "原始站位的编号也要贴在同一个人身上");
      assert.equal(leftToRight(raw.dancers), leftToRight(card.dancers));
      for (const d of original.dancers) {
        const now = card.dancers.find(person => person.id === d.id)!;
        assert.deepEqual([now.x, now.y], [d.x, d.y]);
      }
    };
    const filled = restore(reopened(swapped));
    check(filled);
    check(doing({ type: "REDO_FORMATION_EDIT" })(doing({ type: "UNDO_FORMATION_EDIT" })(filled)));
    check(restore(swapInEditor(swapped, first, 1, 2)));
    check(restore(swapInEditor(missing, first, 1, 2, true)));
    check(restore(missing));
    const local = formationWithSwap(thirdOf(missing), 1, 2, "from-here", false);
    assert.equal(local.vacated, thirdOf(missing).vacated);
  });
}
const onThird = (change: (dancers: FormationDancer[]) => FormationDancer[]) => (state: ChoreographyState) =>
  choreographyReducer(state, { type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "auto-form-3", dancers: change(thirdOf(state).dancers) } });
const nudge = (id: number) => onThird((dancers) => dancers.map((dancer) => dancer.id === id ? { ...dancer, y: dancer.y + 6 } : dancer));

for (const withVideo of [true, false]) {
  test(`从前卡对调在场两人，保留其他空位与换号后的站位（${withVideo ? "有" : "无"}逐帧编号）`, () => {
    const original = swapPiece();
    const start = withVideo ? original : { ...original, autoAnalysis: null };
    const swap = (s: ChoreographyState) => swapInEditor(s, s.choreography.formations[0], 1, 2);
    const removed = refitThird(start, { kind: "remove", ids: [3, 4] });
    const swapped = swap(removed);
    const positions = (s: ChoreographyState) => thirdOf(s).dancers
      .map(({ id, x, y, trackId }) => ({ id, x, y, trackId })).sort((a, b) => a.id - b.id);
    const restore = (s: ChoreographyState) => [4, 3].reduce((current, id) =>
      refitThird(current, { kind: "add", dancer: { id, name: String(id) } }), s);
    const full = restore(withVideo ? reopened(swapped) : swapped);
    assert.deepEqual(positions(full), positions(swap(start)), "先换再去与先去再换，补回结果相同");
    assert.deepEqual(positions(restore(swap(swapped))), positions(start));
    assert.deepEqual(positions(restore(doing({ type: "UNDO_FORMATION_EDIT" })(swapped))), positions(start));
    if (withVideo) assert.equal(seen(full, thirdOf(full)).video, "21");
  });
}

test("换号不能恢复手摆后已经失效的空位，单卡交换位置也算手摆", () => {
  const state = refitThird(swapPiece(), { kind: "remove", ids: [3] });
  const first = state.choreography.formations[0];
  const moved = swapInEditor(state, thirdOf(state), 1, 2, true);
  for (const current of [moved, swapInEditor(moved, first, 1, 2), swapInEditor(nudge(2)(state), first, 1, 2)]) {
    const { patches } = refitWithVacancies(current.choreography.formations, thirdOf(current).formationId, "this",
      { kind: "add", dancer: { id: 3, name: "3" } });
    assert.notEqual(patches[0].option.key, "fill-gap");
  }
});
const rename = doing({ type: "RENAME_FORMATION", payload: { formationId: "auto-form-3", name: "副歌" } });
const confirm = doing({ type: "CONFIRM_FORMATION_REVIEW", payload: "auto-form-3" });
const everyFormation = (change: (dancers: FormationDancer[]) => FormationDancer[]) => (state: ChoreographyState) => choreographyReducer(state,
  { type: "REFIT_FORMATIONS", payload: { patches: state.choreography.formations.map(({ formationId, dancers }) => ({ formationId, dancers: change(dancers) })) } });
const putBack = onThird((dancers) => dancers.map((dancer) => dancer.id > 2 ? dancer : { ...dancers.find(({ id }) => id === 3 - dancer.id)!, id: dancer.id, name: dancer.name }));

/** 改动，和依次按三种换法换回来以后第三个队形怎样：检查页换一段、检查页换到结尾、编辑页「从此起对调编号」。 */
const BETWEEN: Array<[string, (state: ChoreographyState) => ChoreographyState, string]> = [
  ["什么都不改", (state) => state, "回回回"],
  ["改名", rename, "回回回"],
  ["改起止时间", doing({ type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-3", startTime: 17, endTime: 22 } }), "回回回"],
  ["拖别人", nudge(4), "问问回"],
  ["拖换过的人", nudge(1), "问问回"],
  ["自己把两个人摆回去", putBack, "问问问"],
  ["摆回去再点「正确」", (state) => confirm(putBack(state)), "问问问"],
  ["编辑页只在这里交换这两人", (state) => swapInEditor(state, thirdOf(state), 1, 2, true), "问问问"],
  ["编辑页只在这里交换别人", (state) => swapInEditor(state, thirdOf(state), 3, 4, true), "问问回"],
  ["编辑页从此起对调别人", (state) => swapInEditor(state, thirdOf(state), 3, 4), "问问回"],
  ["编辑页从此起对调这两人", (state) => swapInEditor(state, thirdOf(state), 1, 2), "问问回"],
  ["检查页只在这里对调别人", (state) => swapOnReview(state, thirdOf(state).videoTime, 3, 4, undefined, "auto-form-3"), "问问回"],
  ["检查页只在这里对调这两人", (state) => swapOnReview(state, thirdOf(state).videoTime, 1, 2, undefined, "auto-form-3"), "问问问"],
  ["检查页又对调别人", (state) => swapOnReview(state, 7, 3, 4), "回回回"],
  ["用此刻替换", (state) => {
    const plan = planMomentSave(state.autoAnalysis!, state.choreography.formations, null, 18.3, 0.5);
    assert.ok("kind" in plan && plan.kind === "replace");
    return choreographyReducer(state, { type: "REFIT_FORMATIONS", payload: { patches: [{ formationId: plan.target.formationId, dancers: plan.dancers }] } });
  }, "问问回"],
  ["整支舞换摆法", everyFormation((dancers) => dancers.map((dancer, index) => ({ ...dancer, y: 30 + 10 * index }))), "问问回"],
  ["整支舞加一个人", everyFormation((dancers) => [...dancers, { id: 5, name: "5", x: 50, y: 20 }]), "问问回"],
  ["点「正确」", confirm, "问问回"],
  ["点「正确」再改名", (state) => rename(confirm(state)), "问问回"],
  ["拖了人又撤销", (state) => doing({ type: "UNDO_FORMATION_EDIT" })(nudge(1)(state)), "回回回"],
  ["片尾照着加一个队形", (state) => {
    const plan = planAddedFormation({ formations: state.choreography.formations, videoUri: "file:///a.mov", videoTime: 24, videoDuration: 24,
      ranges: buildFormationTimeline(state.choreography.formations, state.autoAnalysis!.segments, 24), copyFrom: thirdOf(state), formationId: "added" });
    assert.ok(plan.kind === "add");
    return doing({ type: "INSERT_FORMATION", payload: plan.formation })(state);
  }, "回回回"],
  ["删掉前一个队形", doing({ type: "DELETE_FORMATION", payload: "auto-form-2" }), "回回回"],
];
const SWAPS: Array<[string, (state: ChoreographyState) => ChoreographyState]> = [
  ["检查页换一段", (state) => swapOnReview(state, swapRangeAt(state.autoAnalysis!, 10, 1, 2).start, 1, 2, 23.95)],
  ["检查页换到结尾", (state) => swapOnReview(state, swapRangeAt(state.autoAnalysis!, 10, 1, 2).start, 1, 2)],
  ["编辑页从此起对调", (state) => swapInEditor(state, state.choreography.formations[1], 1, 2)],
];
/** 从最近一次起，照检查页记录的原始时间范围逐笔换回。 */
function swapAllBack(state: ChoreographyState): ChoreographyState {
  let now = state;
  for (let latest = standingSwaps(now.autoAnalysis!.identity!.corrections).pop(), left = 5; latest && left > 0;
    latest = standingSwaps(now.autoAnalysis!.identity!.corrections).pop(), left -= 1) {
    now = swapOnReview(now, latest.time, latest.a, latest.b, latest.endTime);
  }
  assert.deepEqual(standingSwaps(now.autoAnalysis!.identity!.corrections), []);
  return now;
}

test("对调以后做过别的改动再换回来：台上、视频、标签一起回到以前，或者标待确认、说清台上没跟着换；关掉重开也一样（3.1、3.2）", () => {
  for (const [change, apply, expected] of BETWEEN) {
    SWAPS.forEach(([how, swap], index) => {
      const changed = apply(swap(swapPiece()));
      const what = `${how} → ${change} → 换回来`;
      assert.equal(told(swapAllBack(changed), what), expected[index], what);
      assert.equal(told(swapAllBack(reopened(changed)), `${what}（重开）`), expected[index], `${what}（重开）`);
    });
  }
});

test("对调以前就手动改过的队形，也是一样（3.1、3.2）", () => {
  for (const [change, apply] of BETWEEN) {
    for (const [how, swap] of SWAPS) told(swapAllBack(reopened(apply(swap(rename(swapPiece()))))), `先改过名，${how} → ${change} → 换回来`);
  }
  // 只改名的卡换回后，原有名字和确认都在。中间那次对调确实更新了站位。
  const renamed = SWAPS[1][1](rename(swapPiece()));
  assert.equal(thirdOf(renamed).name, "副歌");
  assert.equal(seen(renamed, thirdOf(renamed)).stage, "21");
  assert.equal(thirdOf(renamed).isManuallyEdited, false);
  const plain = swapAllBack(SWAPS[1][1](rename(swapPiece())));
  assert.equal(thirdOf(plain).name, "副歌");
  assert.equal(thirdOf(plain).confirmed, true);
  assert.deepEqual(thirdOf(plain).dancers, thirdOf(swapPiece()).dancers);
});

test("旧作品没有对调来源：按原时段恢复编号，手动摆过的站位不能猜着换（3.2）", () => {
  for (const [, swap] of SWAPS) {
    const oldMarker = swapPiece();
    const legacy = { ...oldMarker, choreography: { ...oldMarker.choreography, formations:
      oldMarker.choreography.formations.map(f => f === thirdOf(oldMarker) ? { ...f, name: "副歌", isManuallyEdited: true } : f) } };
    const placed = nudge(1)(rename(swapPiece()));
    assert.notDeepEqual(thirdOf(placed).dancers, thirdOf(swapPiece()).dancers);
    for (const source of [placed, legacy]) {
      const old = reopened(confirm(swap(source)), true);
      const back = swapAllBack(old);
      assert.deepEqual(thirdOf(back).dancers, thirdOf(old).dancers);
      assert.equal(thirdOf(back).name, "副歌");
      assert.equal(seen(back, thirdOf(back)).video, "12");
      assert.equal(thirdOf(back).needsReview, true);
      assert.equal(thirdOf(back).confirmed, undefined);
    }
  }
  for (const [change, apply] of BETWEEN) {
    for (const [how, swap] of SWAPS) told(swapAllBack(reopened(apply(swap(swapPiece())), true)), `以前存的，${how} → ${change} → 换回来`);
  }
});

const onlyThird = (s: ChoreographyState) => swapOnReview(s, thirdOf(s).videoTime, 1, 2, undefined, "auto-form-3");

test("两个相邻手定时段重算为同一段，都保留并待确认。再次确认后只有重切才重新询问", () => {
  const initial = swapPiece();
  const a = doing({ type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-2", startTime: 14.5, endTime: 15.3 } })(initial);
  const b = doing({ type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-3", startTime: 17, endTime: 22 } })(a);
  const before = b.autoAnalysis!;
  const [first, middle, last] = before.segments;
  const joined = { ...before, segments: [first, { ...middle, endTime: last.endTime }],
    formations: before.formations.slice(0, 2), formationTransitions: [] };
  const merge = (from: AutoFormationAnalysisRun, to: AutoFormationAnalysisRun, cards: Formation[]) =>
    mergeRebuiltKeepingEdits(from, to, { formations: cards, transitions: [] }, 0);
  const original = b.choreography.formations.map(confirmedFormation);
  const check = (formations: Formation[], pending: boolean) => {
    assert.deepEqual(formations.map(f => [f.formationId, f.startTime, f.endTime, f.videoTime]),
      original.map(f => [f.formationId, f.startTime, f.endTime, f.videoTime]));
    for (const card of formations.slice(1)) {
      assert.equal(card.needsReview, pending);
      assert.equal(!!card.confirmed, !pending);
    }
  };
  const firstPass = merge(before, joined, original);
  check(firstPass.formations, true);
  const accepted = firstPass.formations.map(confirmedFormation);
  const same = merge(firstPass.analysis, joined, accepted);
  check(same.formations, false);
  const restored = merge(same.analysis, before, same.formations);
  check(restored.formations, true);
});

test("在其他卡改过号不影响当前卡换回，不能在站位仍反着时自动确认", () => {
  for (const reload of [false, true]) {
    const changed = onThird(dancers => dancers.map(d => {
      if (d.id > 2) return d;
      const other = dancers.find(p => p.id === 3 - d.id)!;
      return { ...d, x: other.x, y: other.y };
    }))(onlyThird(swapPiece()));
    const both = swapOnReview(changed, changed.choreography.formations[1].videoTime, 3, 4, undefined, "auto-form-2");
    const input = reload ? reopened(both) : both;
    const back = onlyThird(input);
    const card = thirdOf(back);
    assert.equal(seen(back, card).stage, "21");
    assert.equal(seen(back, card).video, "12");
    assert.equal(card.confirmed, undefined);
    assert.equal(card.needsReview, true);
    assert.deepEqual(back.autoAnalysis!.identity!.scopedSwaps, both.autoAnalysis!.identity!.scopedSwaps!.slice(1));
    assert.deepEqual(back.choreography.formations[1], input.choreography.formations[1]);
  }
});

test("只改这个队形使用手动起止，两头都在新段内，原识别段不被改号", () => {
  const source = swapPiece();
  const moved = doing({ type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-3", startTime: 14.3, endTime: 15.7 } })(source);
  assert.equal(thirdOf(moved).videoTime, 15.7);
  const after = onlyThird(moved);
  assert.equal(seen(after, thirdOf(after)).video, "21");
  const labels = (s: ChoreographyState) => s.autoAnalysis!.frames.map(f => f.persons.map(p => p.targetDancerId));
  const before = labels(source);
  const current = labels(after);
  for (const [i, frame] of after.autoAnalysis!.frames.entries()) {
    const inside = frame.timestamp >= 14.3 && frame.timestamp <= 15.7;
    assert.deepEqual(current[i], inside ? before[i].map(id => id === 1 ? 2 : id === 2 ? 1 : id) : before[i], String(frame.timestamp));
  }
  const back = onlyThird(reopened(after));
  assert.deepEqual(labels(back), before);
  assert.deepEqual(back.autoAnalysis!.identity!.scopedSwaps ?? [], []);
});

test("存此刻按修改后真正站定的队形替换，不把已腾出的空档或下一张卡算给上一张", () => {
  const range = (n: number, startTime: number, endTime: number) => doing({
    type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-" + n, startTime, endTime },
  });
  const owner = (s: ChoreographyState, time: number) => {
    const plan = planMomentSave(s.autoAnalysis!, s.choreography.formations, null, time, 0.5);
    assert.ok("kind" in plan);
    return plan.kind === "replace" ? plan.target.formationId : "新建";
  };
  const moved = range(3, 14.3, 15.7)(swapPiece());
  assert.equal(owner(moved, 14.4), "auto-form-3");
  assert.equal(owner(moved, 17.5), "新建");
  const trimmed = range(2, 8, 9)(swapPiece());
  assert.equal(owner(trimmed, 10.5), "新建");
  const adjacent = range(2, 8, 16.5)(range(3, 16.5, 23)(swapPiece()));
  assert.equal(owner(adjacent, 15.4), "auto-form-2");
  assert.equal(owner(adjacent, 16.5), "auto-form-3");
});

test("两段在同一帧真正相接时，舞台、存此刻和单卡对调都把这帧留给前一段", () => {
  const base = swapPiece();
  const run = base.autoAnalysis!;
  // 前卡只多站半个采样周期，时间线没有另让一秒的走位。
  const edge = 16;
  const segments = run.segments.map((s, i) => i === 1 ? { ...s, endTime: edge - 0.05 }
    : i === 2 ? { ...s, startTime: edge } : s);
  const state = doing({ type: "SET_FORMATION_RANGE", payload: {
    formationId: "auto-form-2", startTime: segments[1].startTime, endTime: edge,
  } })({ ...base, autoAnalysis: { ...run, segments } });
  const cards = state.choreography.formations;
  const tl = buildFormationTimeline(cards, segments, 24);
  assert.equal(tl[1].end, edge);
  assert.equal(tl[2].start, edge);
  const scoped = (s: ChoreographyState, i: number) => swapOnReview(s, cards[i].videoTime, 1, 2, undefined, cards[i].formationId);
  const ids = (s: ChoreographyState) => s.autoAnalysis!.frames.slice(159, 162).map(f => f.persons[0].targetDancerId);
  assert.deepEqual(ids(state), [1, 1, 1]);
  assert.deepEqual(ids(swapInEditor(state, cards[2], 1, 2)), [1, 1, 2]);
  assert.equal(swapRangeAt(state.autoAnalysis!, edge + 0.1, 1, 2, tl).start, edge + 0.1);
  for (const i of [1, 2]) {
    const changed = scoped(state, i);
    assert.deepEqual(ids(changed), i === 1 ? [2, 2, 1] : [1, 1, 2]);
    assert.equal(canReverseScopedSwap(changed.autoAnalysis!, cards[i], changed.choreography.formations), true);
    assert.deepEqual(ids(scoped(reopened(changed), i)), ids(state));
  }
  for (const t of [edge, edge + 0.0001, edge + 0.001, edge + 0.1]) {
    const shown = stageAtTime(tl, t).block!.formationId;
    assert.equal(blockAtTime(tl, t)?.formationId, shown);
    const plan = planMomentSave(state.autoAnalysis!, cards, null, t, 0.5);
    assert.ok("kind" in plan && plan.kind === "replace");
    assert.equal(plan.target.formationId, shown);
  }
});

test("相邻两卡首尾接在同一秒时，只在前卡换号不覆盖让出的走位或后卡首帧", () => {
  const range = (number: number, startTime: number, endTime: number) => doing({
    type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-" + number, startTime, endTime },
  });
  for (const boundary of [16.5, 17, 18]) {
    const state = range(2, 8, boundary)(range(3, boundary, 23)(swapPiece()));
    const cards = state.choreography.formations;
    const slot = buildFormationTimeline(cards, state.autoAnalysis!.segments, 24)[1];
    assert.equal(slot.end, boundary - 1);
    const here = (s: ChoreographyState) => swapOnReview(s, cards[1].videoTime, 1, 2, undefined, cards[1].formationId);
    const after = here(state);
    const ids = (s: ChoreographyState) => s.autoAnalysis!.frames.map(f => f.persons.map(p => p.targetDancerId));
    const before = ids(state);
    const expected = before.map((row,i) => {
      const t = state.autoAnalysis!.frames[i].timestamp;
      return t >= slot.start && t <= slot.end ? row.map(id => id === 1 ? 2 : id === 2 ? 1 : id) : row;
    });
    assert.deepEqual(seen(after, thirdOf(after)), seen(state, thirdOf(state)));
    assert.deepEqual(ids(after), expected);
    assert.equal(canReverseScopedSwap(after.autoAnalysis!, cards[1], after.choreography.formations), true);
    const back = here(reopened(after));
    assert.deepEqual(ids(back), before);
    assert.deepEqual(back.autoAnalysis!.identity!.scopedSwaps ?? [], []);
  }
});

const retimeCard = (n: number, startTime: number, endTime: number) => doing({
  type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-" + n, startTime, endTime },
});

test("移时越过对调起点保留手摆位置，换回原记录后也不能把相反的编号算作已确认", () => {
  const state = retimeCard(3, 18, 23)(swapPiece());
  const changed = confirm(swapInEditor(state, thirdOf(state), 1, 2));
  assert.deepEqual(seen(changed, thirdOf(changed)), { stage: "21", video: "21", asks: null });
  const moved = retimeCard(3, 15.5, 17.5)(changed);
  assert.equal(thirdOf(moved).videoTime, 17.5);
  assert.deepEqual(thirdOf(moved).dancers, thirdOf(changed).dancers);
  assert.equal(moved.autoAnalysis!.frames, changed.autoAnalysis!.frames);
  for (const saved of [moved, reopened(moved), swapAllBack(reopened(moved))]) {
    const card = thirdOf(saved);
    const { stage, video, asks } = seen(saved, card);
    assert.deepEqual([stage, video], ["21", "12"]);
    assert.match(asks ?? "", /没有自动更新/);
    assert.notEqual(card.confirmed, true);
    assert.deepEqual(card.reviewReasons?.find(r => r.kind === "renumbered")?.dancerIds, [1, 2]);
  }
  const undo = doing({ type: "UNDO_FORMATION_EDIT" })(moved);
  assert.deepEqual(thirdOf(undo), thirdOf(changed));
  assert.deepEqual(thirdOf(doing({ type: "REDO_FORMATION_EDIT" })(undo)), thirdOf(moved));
});

test("移时越过单卡对调终点也要核对编号，同一区间内微调和两次抵消不打扰", () => {
  const state = retimeCard(3, 18, 20)(swapPiece());
  const changed = confirm(swapOnReview(state, 18, 1, 2, undefined, "auto-form-3"));
  assert.ok(changed.autoAnalysis!.identity!.scopedSwaps?.length);
  const near = retimeCard(3, 18.4, 22)(changed);
  assert.equal(thirdOf(near).videoTime, 18.4);
  assert.equal(thirdOf(near).confirmed, true);
  assert.equal(seen(near, thirdOf(near)).asks, null);
  const moved = retimeCard(3, 21, 23)(near);
  assert.equal(thirdOf(moved).videoTime, 21);
  assert.match(seen(moved, thirdOf(moved)).asks ?? "", /没有自动更新/);
  const twice = confirm(swapInEditor(swapInEditor(state, thirdOf(state), 1, 2), thirdOf(state), 1, 2));
  const earlier = retimeCard(3, 15.5, 17.5)(twice);
  assert.deepEqual(seen(earlier, thirdOf(earlier)), { stage: "12", video: "12", asks: null });
});

test("移时跨界看检查页实际显示的帧，覆盖百分秒输入和采样时钟微小偏差", () => {
  for (const offset of [0, 0.0001]) {
    const base = retimeCard(3, 18, 20)(swapPiece());
    const run = base.autoAnalysis!;
    const state = { ...base, autoAnalysis: { ...run, frames: run.frames.map(f => ({ ...f, timestamp: f.timestamp + offset })) } };
    const changed = confirm(swapOnReview(state, 18, 1, 2, undefined, "auto-form-3"));
    const same = retimeCard(3, 20.04, 23)(changed);
    assert.deepEqual(seen(same, thirdOf(same)), { stage: "21", video: "21", asks: null });
    const moved = retimeCard(3, offset ? 20.1 : 20.06, 23)(same);
    const saved = reopened(moved);
    const { stage, video, asks } = seen(saved, thirdOf(saved));
    assert.deepEqual([stage, video], ["21", "12"]);
    assert.match(asks ?? "", /没有自动更新/);
    assert.notEqual(thirdOf(saved).confirmed, true);
  }
});

test("手定对调起点早于首个采样，移到起点前不能静默保留相反编号", () => {
  const base = retimeCard(3, 18.04, 23)(swapPiece());
  const changed = swapInEditor(base, thirdOf(base), 1, 2);
  const earlier = retimeCard(3, 15.5, 17.5)(changed);
  assert.deepEqual(changed.autoAnalysis!.frames.slice(180, 182).map(f => f.persons[0].targetDancerId), [1, 2]);
  const { stage, video, asks } = seen(earlier, thirdOf(earlier));
  assert.deepEqual([stage, video], ["21", "12"]);
  assert.match(asks ?? "", /没有自动更新/);
  const later = retimeCard(3, 18.2, 23)(changed);
  assert.deepEqual(seen(later, thirdOf(later)), { stage: "21", video: "21", asks: null });
});

test("移出单卡对调的整个时段，不能借卡外的一帧沿用原确认", () => {
  const base = retimeCard(3, 18, 23)(swapPiece());
  const changed = confirm(swapOnReview(base, 18, 1, 2, undefined, "auto-form-3"));
  const earlier = retimeCard(3, 14.5, 17.99)(changed);
  const moved = thirdOf(earlier);
  assert.equal(moved.videoTime, 17.99);
  assert.ok(earlier.autoAnalysis!.frames.filter(f => f.timestamp >= 14.5 && f.timestamp < 18).every(f => f.persons[0].targetDancerId === 1));
  assert.match(seen(earlier, moved).asks ?? "", /没有自动更新/);
  assert.notEqual(moved.confirmed, true);
});

test("共用端点之后的第一帧属于后卡，后卡代表时刻早于采样也能换回同一张卡", () => {
  const base = swapPiece();
  const run = base.autoAnalysis!;
  const segments = run.segments.map((s, i) => i === 1 ? { ...s, endTime: 15.95 } : i === 2 ? { ...s, startTime: 16 } : s);
  const start = retimeCard(3, 15.95, 16.07)({ ...base, autoAnalysis: { ...run, segments } });
  const state = retimeCard(2, 8, 16)(retimeCard(3, 16, 23)(start));
  assert.equal(thirdOf(state).videoTime, 16.07);
  const changed = swapInEditor(state, thirdOf(state), 1, 2);
  assert.deepEqual(changed.autoAnalysis!.frames.slice(160, 162).map(f => f.persons[0].targetDancerId), [1, 2]);
  assert.deepEqual(seen(changed, thirdOf(changed)), { stage: "21", video: "21", asks: null });
  const back = swapAllBack(reopened(changed));
  assert.deepEqual(seen(back, thirdOf(back)), { stage: "12", video: "12", asks: null });
  assert.equal(leftToRight(changed.autoAnalysis!.formations[2].dancers), "21");
  assert.deepEqual(back.autoAnalysis!.frames, reopened(state).autoAnalysis!.frames);
  assert.deepEqual(back.choreography.formations[1], reopened(state).choreography.formations[1]);
});

test("站定结束附近的点名按舞台时刻归属，不能把一次有限对调变成换到结尾", () => {
  const state = retimeCard(2, 8.5, 12)(swapPiece());
  const base = state.autoAnalysis!;
  const cards = buildFormationTimeline(state.choreography.formations, base.segments, 24);
  for (const delta of [0, -0.0001, 0.0001, 0.0009, 0.002]) {
    const pts = 12 + delta;
    const clicks = [pts, 17].map(pts => ({ pts, points: [{ dancer: 1, x: 0.2, y: 0.6 }] }));
    const run = { ...base, identity: { ...base.identity!, clicks } };
    const range = swapRangeAt(run, 9, 1, 2, cards);
    assert.equal(range.start, 8.5);
    assert.equal(range.end?.time, delta < 0.001 ? 15.9 : pts);
    const changed = swapOnReview({ ...state, autoAnalysis: run }, range.start, 1, 2, range.end?.time);
    assert.equal(changed.autoAnalysis!.frames[90].persons[0].targetDancerId, 2);
    assert.deepEqual(changed.autoAnalysis!.frames.slice(159), run.frames.slice(159));
  }
});

test("手定起点恰好漏采时，编辑页换号、重开及换回仍包含起点所在的队形", () => {
  const state = retimeCard(3, 18, 23)(swapPiece());
  const run = state.autoAnalysis!;
  const moved = { ...state, autoAnalysis: { ...run, frames: run.frames.filter(f => f.timestamp !== 18) } };
  assert.equal(thirdOf(moved).videoTime, 18);
  const changed = swapInEditor(moved, thirdOf(moved), 1, 2);
  assert.equal(leftToRight(thirdOf(changed).dancers), "21");
  assert.equal(leftToRight(changed.autoAnalysis!.formations[2].dancers), "21");
  assert.equal(changed.autoAnalysis!.frames.find(f => f.persons[0].targetDancerId === 2)?.timestamp, 18.1);
  const back = swapAllBack(reopened(changed));
  assert.equal(leftToRight(thirdOf(back).dancers), "12");
  assert.equal(leftToRight(back.autoAnalysis!.formations[2].dancers), "12");
  assert.deepEqual(back.autoAnalysis!.frames, reopened(moved).autoAnalysis!.frames);
});

test("移出原站定段后在编辑页对调，重开再换回，不重新插入旧卡或缩短用户设定的时段", () => {
  const state = retimeCard(3, 14.3, 15.7)(swapPiece());
  const changed = swapInEditor(state, thirdOf(state), 1, 2);
  assert.equal(changed.autoAnalysis!.identity!.corrections[0].time, 14.3);
  const back = swapAllBack(reopened(changed));
  const timeline = (s: ChoreographyState) => buildFormationTimeline(s.choreography.formations, s.autoAnalysis!.segments, 24)
    .map(({ formationId, start, end, byHand }) => [formationId, start, end, !!byHand]);
  assert.deepEqual(timeline(back), timeline(state));
  assert.deepEqual(back.autoAnalysis!.frames, reopened(state).autoAnalysis!.frames);
  assert.equal(leftToRight(thirdOf(back).dancers), "12");
  assert.notDeepEqual(onlyThird(back).autoAnalysis!.frames, back.autoAnalysis!.frames);
});

for (const page of ["编辑", "检查"]) {
  const fromThird = (state: ChoreographyState) => {
    if (page === "编辑") return swapInEditor(state, thirdOf(state), 1, 2);
    const run = state.autoAnalysis!;
    const timeline = buildFormationTimeline(state.choreography.formations, run.segments, 24);
    const range = swapRangeAt(run, timeline[2].start + 0.5, 1, 2, timeline);
    return swapOnReview(state, range.start, 1, 2, range.end?.time);
  };
  test(page + "页从移到片尾的识别卡起对调，只换图，不改原视频或多造一张卡", () => {
    const moved = retimeCard(3, 25, 30)(swapPiece());
    assert.equal(thirdOf(moved).videoTime, 25);
    const changed = fromThird(moved);
    assert.equal(changed.autoAnalysis!.frames.filter((f, i) =>
      f.persons[0].targetDancerId !== moved.autoAnalysis!.frames[i].persons[0].targetDancerId).length, 0);
    assert.equal(changed.autoAnalysis!.frames, moved.autoAnalysis!.frames);
    assert.deepEqual(changed.autoAnalysis, moved.autoAnalysis);
    assert.equal(changed.choreography.formations.length, 3);
    assert.deepEqual(changed.choreography.formations.slice(0, 2), moved.choreography.formations.slice(0, 2));
    assert.equal(leftToRight(thirdOf(reopened(changed)).dancers), "21");
    assert.deepEqual(doing({ type: "UNDO_FORMATION_EDIT" })(changed).choreography.formations, moved.choreography.formations);
  });
  test(page + "页从重新定时的后卡对调，前卡不被改号，后卡首帧不漏换", () => {
    for (const edge of [16.5, 17, 18]) {
      const moved = retimeCard(2, 8, edge)(retimeCard(3, edge, 23)(swapPiece()));
      const timeline = buildFormationTimeline(moved.choreography.formations, moved.autoAnalysis!.segments, 24);
      assert.equal(timeline[1].end, edge - 1);
      const changed = fromThird(moved);
      const frames = changed.autoAnalysis!.frames;
      assert.equal(frames.find(f => f.persons[0].targetDancerId === 2)?.timestamp, edge);
      assert.deepEqual(changed.autoAnalysis!.identity!.corrections.map(c => c.time), [edge]);
      assert.deepEqual(changed.choreography.formations.slice(0, 2), moved.choreography.formations.slice(0, 2));
      assert.equal(changed.choreography.formations.length, 3);
      for (const [i, f] of frames.entries()) {
        const before = moved.autoAnalysis!.frames[i].persons.map(p => p.targetDancerId);
        assert.deepEqual(f.persons.map(p => p.targetDancerId), f.timestamp < edge ? before :
          before.map(id => id === 1 ? 2 : id === 2 ? 1 : id));
      }
      const saved = reopened(changed);
      const { stage, video, asks } = seen(saved, thirdOf(saved));
      assert.equal(video, "21");
      if (page === "编辑") {
        assert.equal(stage, video);
        assert.equal(leftToRight(saved.autoAnalysis!.formations[2].dancers), video);
        assert.equal(leftToRight(saved.autoAnalysis!.segments[2].dancers), video);
      } else if (stage !== video) assert.match(asks ?? "", /没有自动更新/);
      assert.deepEqual(doing({ type: "UNDO_FORMATION_EDIT" })(changed).autoAnalysis, moved.autoAnalysis);
    }
  });
}

test("改过时间的卡片不把部分重叠的旧记录当作整卡撤回，移至片尾不改视频", () => {
  const state = onlyThird(swapPiece());
  assert.equal(canReverseScopedSwap(state.autoAnalysis!, thirdOf(state), state.choreography.formations), true);
  const retime = (startTime: number, endTime: number) => doing({
    type: "SET_FORMATION_RANGE", payload: { formationId: "auto-form-3", startTime, endTime },
  })(state);
  const narrowed = retime(16, 19);
  assert.equal(canReverseScopedSwap(narrowed.autoAnalysis!, thirdOf(narrowed), narrowed.choreography.formations), false);
  const partial = onlyThird(narrowed);
  assert.equal(partial.autoAnalysis!.identity!.scopedSwaps?.length, 2);
  assert.equal(canReverseScopedSwap(partial.autoAnalysis!, thirdOf(partial), partial.choreography.formations), true);
  const tail = retime(24, 30);
  const changed = onlyThird(tail);
  assert.equal(changed.autoAnalysis!.frames, tail.autoAnalysis!.frames);
  assert.deepEqual(changed.autoAnalysis!.identity!.scopedSwaps, tail.autoAnalysis!.identity!.scopedSwaps);
});

test("只换回当前队形：保留另一笔整段对调及后来复制的片尾队形", () => {
  const here = (s: ChoreographyState) => swapOnReview(s, thirdOf(s).videoTime, 1, 2, undefined, "auto-form-3");
  const copy = BETWEEN.find(([name]) => name === "片尾照着加一个队形")![1];
  for (const prepare of [(s: ChoreographyState) => s, rename, nudge(1)]) {
    const first = here(prepare(swapPiece()));
    const both = swapInEditor(first, thirdOf(first), 1, 2);
    const remaining = here(both);
    assert.equal(standingSwaps(remaining.autoAnalysis!.identity!.corrections).length, 1);
    assert.deepEqual(seen(remaining, thirdOf(remaining)), { stage: "21", video: "21", asks: null });
    const done = swapAllBack(remaining);
    assert.deepEqual(seen(done, thirdOf(done)), { stage: "12", video: "12", asks: null });
    const copied = copy(first);
    const after = here(copied);
    assert.equal(seen(after, thirdOf(after)).stage, "12");
    assert.equal(leftToRight(after.choreography.formations[3].dancers), "21");
    assert.deepEqual(after.choreography.formations[3], copied.choreography.formations[3]);
  }
});

test("「只改这个队形」以后做过别的改动，再在这个队形里换回来，也是一样（3.1）", () => {
  const here = (state: ChoreographyState) => swapOnReview(state, thirdOf(state).videoTime, 1, 2, undefined, "auto-form-3");
  // 又用别的对调把这两个人换过的不算：那是另一次，还没有换回来。
  for (const [change, apply] of BETWEEN.filter(([name]) => !/这两人|片尾/.test(name))) told(swapAllBack(here(apply(here(swapPiece())))), `只改这个队形 → ${change} → 换回来`);
});

test("新增站定段后，原卡能按时刻找到，旧过渡不移到新段上", () => {
  const run = threeHolds();
  const s = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: run.formations },
    autoAnalysis: run, formationTransitions: run.formationTransitions };
  const before = s.choreography.formations;
  const prior = s.formationTransitions.map(t => ({ ...t, needsReview: false }));
  const selected = { ...s, selectedFormationId: before[1].formationId, formationTransitions: prior };
  const after = swapOnReview(selected, 3, 1, 2, 6.1);
  assert.equal(after.choreography.formations.length, 4);
  const [first, added, middle, end] = after.choreography.formations;
  assert.deepEqual([middle.videoTime, end.videoTime], before.slice(1).map(f => f.videoTime));
  assert.equal(middle.formationId, after.selectedFormationId);
  assert.equal(end.formationId, before[2].formationId);
  assert.notEqual(added.formationId, before[1].formationId);
  assert.deepEqual(after.formationTransitions.map(t => [t.fromFormationId, t.toFormationId]), [
    [first.formationId, added.formationId], [added.formationId, middle.formationId], [middle.formationId, end.formationId],
  ]);
  assert.deepEqual(after.formationTransitions[1], after.autoAnalysis!.formationTransitions[1]);
  assert.deepEqual(after.formationTransitions[2], prior[1]);
  const saved = reopened(after);
  const deleted = doing({ type: "DELETE_FORMATION", payload: before[1].formationId })(saved);
  assert.deepEqual(deleted.choreography.formations.map(f => f.videoTime), [first.videoTime, added.videoTime, end.videoTime]);
  const undo = doing({ type: "UNDO_FORMATION_EDIT" })(deleted);
  assert.deepEqual(undo.formationTransitions, saved.formationTransitions);
  assert.deepEqual(undo.choreography.formations, saved.choreography.formations);
});

test("新卡走向手定时间的下一卡，过渡不跨过新终点，改名、手摆和删除各留在原卡", () => {
  const run = threeHolds();
  const s: ChoreographyState = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: run.formations },
    autoAnalysis: run, formationTransitions: run.formationTransitions };
  const [first, middle, last] = run.formations;
  const formationId = middle.formationId;
  const named = doing({ type: "RENAME_FORMATION", payload: { formationId, name: "定点" } })(s);
  const moved = doing({ type: "UPDATE_FORMATION_DANCERS", payload: {
    formationId, dancers: middle.dancers.map((d,i) => i ? d : { ...d, x: 19 }) } })(named);
  const timed = doing({ type: "SET_FORMATION_RANGE", payload: { formationId, startTime: 6.1, endTime: 7.2 } })(moved);
  assert.equal(timed.choreography.formations[1].videoTime, 7.2);
  const after = swapOnReview(timed, 3, 1, 2, 6.1);
  const card = after.choreography.formations[2];
  assert.deepEqual([card.formationId, card.name, card.startTime, card.endTime, card.dancers[0].x], [formationId, "定点", 6.1, 7.2, 19]);
  const walk = after.formationTransitions.find(t => t.toFormationId === formationId)!;
  assert.notEqual(walk.fromFormationId, first.formationId);
  assert.ok(walk.endTime <= card.videoTime);
  assert.equal(walk.needsReview, true);
  const gone = doing({ type: "DELETE_FORMATION", payload: formationId })(reopened(after));
  assert.ok(gone.choreography.formations.some(f => f.formationId === last.formationId));
  assert.ok(!gone.autoAnalysis!.segments.some(t => t.linkedFormationId === formationId));
  assert.deepEqual(gone.autoAnalysis!.identity!.removedSpans?.slice(-1)[0], {
    start: run.segments[1].startTime, end: run.segments[1].endTime,
  });
});

test("同一中卡的站定边界改变时，不把旧时段的过渡确认带到新时段", () => {
  const before = threeHolds();
  const [first, last] = before.formationTransitions;
  const moved = { ...last, startTime: last.startTime - 0.5, duration: last.duration + 0.5, needsReview: true };
  const next = { ...before, segments: before.segments.map((s,i) => i === 1 ? { ...s, endTime: moved.startTime } : s),
    formationTransitions: [first, moved] };
  const current = { formations: before.formations, transitions: before.formationTransitions.map(t => ({ ...t, needsReview: false })) };
  const result = mergeRebuiltKeepingEdits(before, next, current, 0);
  assert.deepEqual(result.transitions[0], current.transitions[0]);
  assert.deepEqual(result.transitions[1], moved);
  // 后卡只改结束，没有改变前一段过渡。不能因此保留前卡以前的结束时间。
  const tail = before.segments[2];
  const input: ChoreographyState = { ...initialChoreographyState,
    choreography: { ...initialChoreographyState.choreography, formations: current.formations },
    autoAnalysis: before, formationTransitions: current.transitions };
  const trim = (startTime: number) => doing({ type: "SET_FORMATION_RANGE", payload: {
    formationId: tail.linkedFormationId, startTime, endTime: tail.endTime - 0.1 } })(input);
  const recalc = (s: ChoreographyState) => mergeRebuiltKeepingEdits(s.autoAnalysis!, next,
    { formations: s.choreography.formations, transitions: s.formationTransitions }, 0);
  const trimmed = trim(tail.startTime);
  assert.equal(trimmed.choreography.formations[2].endTime, tail.endTime - 0.1);
  assert.equal(trimmed.choreography.formations[2].videoTime, before.formations[2].videoTime);
  assert.deepEqual(recalc(trimmed).transitions[1], moved);
  // 真正挪动代表时刻时，保留按新时刻算的过渡。
  const shifted = trim(before.formations[2].videoTime + 0.5);
  assert.notEqual(shifted.choreography.formations[2].videoTime, before.formations[2].videoTime);
  assert.deepEqual(recalc(shifted).transitions[1], shifted.formationTransitions[1]);
});

function localSwap(state: ChoreographyState, a = 1, b = 2, index = 2) {
  const f = state.choreography.formations[index];
  return swapOnReview(state, f.videoTime, a, b, undefined, f.formationId);
}

test("只改这一张再换回，作品、预览与编辑页都恢复原来自动的站位", () => {
  const original = reopened(swapPiece());
  const first = reopened(localSwap(original));
  assert.equal(thirdOf(first).isManuallyEdited, true);
  const preview = { ...first, autoAnalysis: { ...first.autoAnalysis!, formations: first.choreography.formations } };
  for (const source of [first, preview]) {
    for (const back of [localSwap(source, 2, 1), swapInEditor(source, thirdOf(source), 1, 2, true)]) {
      assert.equal(thirdOf(back).isManuallyEdited, false);
      assert.equal(back.autoAnalysis!.formations[2].isManuallyEdited, false);
      assert.deepEqual(reopened(back).choreography.formations, original.choreography.formations);
      assert.equal(back.autoAnalysis!.identity!.scopedSwaps, undefined);
    }
  }
});

test("同卡叠加要逐次抵消，别张的独立对调不挡住本卡恢复", () => {
  const first = localSwap(swapPiece());
  const second = localSwap(first, 2, 3);
  const other = reopened(localSwap(second, 1, 2, 1));
  const once = localSwap(other, 3, 2);
  assert.equal(thirdOf(once).isManuallyEdited, true);
  const back = localSwap(reopened(once));
  assert.equal(thirdOf(back).isManuallyEdited, false);
  assert.equal(back.choreography.formations[1].isManuallyEdited, true);
  assert.equal(localSwap(back, 2, 1, 1).choreography.formations[1].isManuallyEdited, false);
});

test("旧稿、原手摆和期间挪过或重摆过的人，不能因双次改号解除手改", () => {
  const first = localSwap(swapPiece());
  const legacy = JSON.parse(JSON.stringify(first, (key, value) => key === "scopedAutoOrigin" ? undefined : value)) as ChoreographyState;
  const edit = (s: ChoreographyState) => swapInEditor(s, thirdOf(s), 3, 4, true);
  const restore = onThird(() => thirdOf(first).dancers);
  for (const changed of [legacy, localSwap(nudge(3)(swapPiece())), localSwap(onThird(d => [...d])(swapPiece())),
    nudge(3)(first), restore(nudge(3)(first)), everyFormation(d => [...d])(first), edit(edit(first))]) {
    const back = localSwap(reopened(changed));
    assert.equal(thirdOf(back).isManuallyEdited, true);
    assert.deepEqual(thirdOf(back).dancers.find(d => d.id === 3), thirdOf(reopened(changed)).dancers.find(d => d.id === 3));
  }
});

test("代表时刻或站定区间改变后，不凭原来那次单卡改号释放手改", () => {
  const first = reopened(localSwap(swapPiece()));
  for (const shift of [{ videoTime: thirdOf(first).videoTime + .1 }, { startTime: thirdOf(first).videoTime - .2, endTime: thirdOf(first).videoTime + .2 }]) {
    const changed = { ...first, choreography: { ...first.choreography,
      formations: first.choreography.formations.map(f => f === thirdOf(first) ? { ...f, ...shift } : f) } };
    assert.equal(thirdOf(localSwap(changed)).isManuallyEdited, true);
  }
});

test("存盘及导出的临时保护只归原卡，缺失或损坏时不自动撤回", () => {
  const first = localSwap(swapPiece());
  const editor = { isPlaying: false, currentTime: 0, playbackSpeed: 1 };
  const read = (json: string): ChoreographyState => {
    const parsed = importProjectJSON(json);
    assert.ok(parsed?.autoAnalysis);
    return { ...first, autoAnalysis: parsed.autoAnalysis, choreography: { ...first.choreography, formations: parsed.formations } };
  };
  for (const text of [serializeProjectRecord(first, editor).json, exportProjectJSON(first, editor)]) {
    assert.equal(thirdOf(localSwap(read(text))).isManuallyEdited, false);
    const old = JSON.parse(text);
    const f = old.formations[2];
    const m = f.scopedAutoOrigin;
    assert.ok(m);
    for (const broken of [null, true, { ...m, time: String(m.time) }, { ...m, time: { toString: null } },
      { ...m, formationId: "别张" }, { ...m, videoTime: m.videoTime + .1 }, { ...m, endTime: null }, { ...m, depth: 0 }]) {
      f.scopedAutoOrigin = broken;
      const loaded = read(JSON.stringify(old));
      assert.equal(thirdOf(loaded).scopedAutoOrigin, undefined);
      assert.equal(thirdOf(localSwap(loaded)).isManuallyEdited, true);
    }
  }
  const layered = localSwap(first, 2, 3);
  const lost = JSON.parse(exportProjectJSON(layered, editor));
  lost.autoAnalysis.identity.scopedSwaps[1].a = 0;
  assert.equal(thirdOf(localSwap(read(JSON.stringify(lost)))).isManuallyEdited, true);
});

test("采用带单卡改号的预览后，真实手摆又放回原位时底稿的标志不能替作品解锁", () => {
  const initial = swapPiece();
  const first = localSwap(initial);
  const preview = previewFromOutcome({ analysis: first.autoAnalysis!, formations: first.choreography.formations,
    transitions: first.formationTransitions, keptManual: 0 });
  const applied = choreographyReducer({ ...initial, analysisPreview: preview }, {
    type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: preview, expectedPreview: preview, replaceExisting: true,
  });
  const clean = localSwap(localSwap(localSwap(applied, 2, 3), 3, 2));
  assert.equal(clean.autoAnalysis!.formations[2].isManuallyEdited, false);
  assert.equal(thirdOf(clean).isManuallyEdited, false);
  const placed = onThird(() => thirdOf(applied).dancers)(nudge(3)(applied));
  const back = swapInEditor(reopened(placed), thirdOf(placed), 1, 2, true);
  assert.equal(thirdOf(back).isManuallyEdited, true);
  assert.equal(back.autoAnalysis!.formations[2].isManuallyEdited, true);
  assert.equal(back.autoAnalysis!.formations[2].scopedAutoOrigin, undefined);
});

test("复核时刻只合并这张卡上改过号的操作，撤销只恢复各自的确认", () => {
  const run = threeHolds();
  const initial = { analysis: run, formations: run.formations.map(confirmedFormation), transitions: run.formationTransitions };
  const earlier = (q: typeof initial) => swapKeepingEdits(q.analysis, null, q, 7, 1, 2, undefined, { endTime: 15 })!;
  const later = (q: typeof initial) => swapKeepingEdits(q.analysis, null, q, 15, 1, 2)!;
  const a = later(initial);
  const ab = earlier(a);
  const ba = later(earlier(initial));
  assert.deepEqual(renumberedNear(a.analysis, ab.analysis, ab.formations[2].videoTime), []);
  for (const [both, offsets] of [[ab, [1, 0]], [ba, [0, 1]]] as const) {
    const reasons = both.formations.slice(1).map(f => f.reviewReasons![0]);
    assert.deepEqual(reasons.map(r => r.time), [7, 15]);
    assert.deepEqual(reasons.map(r => r.before?.swaps), offsets);
    const opened = { ...both, formations: both.formations.map(f => ({
      ...f, reviewReasons: f.reviewReasons && normalizeReviewReasons(JSON.parse(JSON.stringify(f.reviewReasons))),
    })) };
    const one = earlier(opened);
    assert.deepEqual(one.formations.map(f => f.confirmed), [true, true, undefined]);
    assert.deepEqual(one.formations[2].reviewReasons, both.formations[2].reviewReasons);
    const none = later(one);
    assert.ok(none.formations.every(f => f.confirmed && !f.needsReview && !f.reviewReasons));
  }
});

test("复核时刻没有存下来的旧提示不借用别处的改号时间，仍保留本次重算的其他原因", () => {
  const run = threeHolds();
  const reasons = normalizeReviewReasons([{ kind: "renumbered", dancerIds: [1], updated: true }]);
  const cards = run.formations.map((f, i) => i === 2 ? { ...f, needsReview: true, reviewReasons: reasons } : f);
  const rebuilt = { ...run, formations: run.formations.map((f, i) => i === 2
    ? { ...f, needsReview: true, reviewReasons: normalizeReviewReasons([{ kind: "identity", dancerIds: [2] }]) } : f) };
  const after = mergeRebuiltKeepingEdits(run, rebuilt, { formations: cards, transitions: run.formationTransitions }, 7, { swaps: 0 });
  assert.deepEqual(after.formations[2].reviewReasons, [
    { kind: "renumbered", dancerIds: [1], updated: true }, { kind: "identity", dancerIds: [2] },
  ]);
});

test("复核时刻确有两次改号才合并，重叠对调的先后会影响站位", () => {
  const run = threeHolds([[200, 500, 800], [300, 850, 50], [450, 650, 900]]);
  const initial = { analysis: run, formations: run.formations.map(confirmedFormation), transitions: run.formationTransitions };
  const a = (q: typeof initial) => swapKeepingEdits(q.analysis, null, q, 15, 1, 2)!;
  const b = (q: typeof initial) => swapKeepingEdits(q.analysis, null, q, 7, 2, 3)!;
  const ab = b(a(initial)), ba = a(b(initial));
  for (const q of [ab, ba]) {
    assert.deepEqual(q.formations[2].reviewReasons?.[0], {
      kind: "renumbered", dancerIds: [1, 2, 3], time: 7, updated: true, before: { swaps: 0, confirmed: true },
    });
  }
  assert.notDeepEqual(ab.formations[2].dancers.map(d => d.x), ba.formations[2].dancers.map(d => d.x));
  assert.ok(a(b(ab)).formations.every(f => f.confirmed && !f.needsReview));
});

test("复核时刻和撤销依据不能从不在本卡的编号继承", () => {
  const run = threeHolds();
  const current = run.formations[2];
  const why = { kind: "renumbered" as const, dancerIds: [1, 2], time: 1, updated: true, before: { swaps: 0, confirmed: true } };
  const before = { ...current, needsReview: true, reviewReasons: [why] };
  const other = { ...before, dancers: before.dancers.map(d => ({ ...d, id: d.id + 2 })) };
  assert.deepEqual(withRenumberedReason(other, [3, 4], 7, true).reviewReasons,
    [{ kind: "renumbered", dancerIds: [3, 4], time: 7, updated: true }]);
  const hidden = { ...before, dancers: before.dancers.map(d => d.id === 2 ? { ...d, unidentified: true } : d) };
  assert.deepEqual(withRenumberedReason(hidden, [2, 3], 0, true).reviewReasons, [{ ...why, dancerIds: [1] }]);
  assert.deepEqual(withRenumberedReason(before, [1], 0, true).reviewReasons, [{ ...why, time: 0 }]);
});

test("复核依据已经越过存档里的改号记录时，另一次改号不能替人确认", () => {
  const run = threeHolds();
  const initial = { analysis: run, formations: run.formations.map(confirmedFormation), transitions: run.formationTransitions };
  const first = swapKeepingEdits(run, null, initial, 15, 1, 2)!;
  for (const swaps of [1, 99]) {
    const reasons = normalizeReviewReasons([{
      kind: "renumbered", dancerIds: [1, 2], time: 15, updated: true, before: { swaps, confirmed: true },
    }]);
    const opened = { ...first, formations: first.formations.map((f, i) => i === 2 ? { ...f, reviewReasons: reasons } : f) };
    const next = swapKeepingEdits(opened.analysis, null, opened, 7, 1, 2, undefined, { endTime: 15 })!;
    assert.equal(next.formations[2].needsReview, true);
    assert.equal(next.formations[2].confirmed, undefined);
    assert.deepEqual(next.formations[2].reviewReasons, [{ kind: "renumbered", dancerIds: [1, 2], time: 15, updated: true }]);
    const back = swapKeepingEdits(next.analysis, null, next, 15, 1, 2)!;
    assert.equal(back.formations[2].needsReview, true);
    assert.equal(back.formations[2].confirmed, undefined);
  }
});
