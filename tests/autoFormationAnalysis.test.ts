import {
  buildAutoFormationAnalysisRun,
  cleanDepthFramesForSegment,
  type BuildAutoFormationAnalysisOptions,
} from "../src/cv/autoFormationAnalysis";
import type { NativePoseFrameDetection } from "../src/types/nativePose";
import { referenceHeights } from "../src/cv/holdSegmentation";
import { withAdjacentHoldTimes } from "../src/cv/identityAnalysis";

// 队形生成器只服务离线身份路径：每个检测已带编号（targetDancerId），分段由站定段（frameMotion.hold）决定。

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

/** 一帧：points[i] 是 i+1 号的脚点（0..1）；null = 这一帧没有这个人；confidence 是身份置信度。 */
function frame(
  timestamp: number,
  points: Array<[number, number] | null>,
  identityConfidence: number[] = [],
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1000, height: 1000 },
    persons: points.flatMap((point, index) => point ? [{
      targetDancerId: index + 1,
      trackId: `dancer-${index + 1}`,
      trackingState: "tracked" as const,
      identityConfidence: identityConfidence[index] ?? 1,
      confidence: 0.9,
      footPoint: { x: point[0] * 1000, y: point[1] * 1000 },
      bbox: { x1: point[0] * 1000 - 20, y1: point[1] * 1000 - 120, x2: point[0] * 1000 + 20, y2: point[1] * 1000 },
      keypoints: [],
      needsReview: false,
    }] : []),
    needsReview: false,
  };
}

const LINE: Array<[number, number]> = [[0.2, 0.8], [0.5, 0.8], [0.8, 0.8]];
const ARC: Array<[number, number]> = [[0.3, 0.5], [0.5, 0.4], [0.7, 0.5]];

function run(
  frames: NativePoseFrameDetection[],
  holds: Record<number, number | null>,
  extra: Partial<BuildAutoFormationAnalysisOptions> = {},
) {
  return buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: 3,
    sampleFps: 1,
    maxFormations: 16,
    minStableSeconds: 1.5,
    calibration: null,
    platform: "ios",
    model: "test-pose",
    engine: "coreml",
    targetPoints: [{ x: 0.2, y: 0.8 }, { x: 0.5, y: 0.8 }, { x: 0.8, y: 0.8 }],
    frameMotion: (timestamp) => timestamp in holds ? { hold: holds[timestamp], calmness: timestamp } : undefined,
    ...extra,
  });
}

// 两个站定段之间隔着换位帧：两个队形、一段过渡，过渡从前一段最后一帧到后一段第一帧。
const twoHolds = run(
  [0, 1, 2].map((t) => frame(t, LINE)).concat([frame(3, LINE)], [4, 5, 6].map((t) => frame(t, ARC))),
  { 0: 0, 1: 0, 2: 0, 3: null, 4: 1, 5: 1, 6: 1 },
);
assertEqual(twoHolds.formations.length, 2, "two holds give two formations");
assertEqual(twoHolds.formationTransitions.length, 1, "one transition between them");
assertEqual(twoHolds.formationTransitions[0].startTime, 2, "transition starts at the last frame of the first hold");
assertEqual(twoHolds.formationTransitions[0].endTime, 4, "transition ends at the first frame of the second hold");
assertEqual(twoHolds.formations[0].videoTime, 0, "representative frame is the calmest (smallest calmness)");
assertEqual(twoHolds.formations[1].dancers[1].y < twoHolds.formations[0].dancers[1].y, true, "second formation uses its own positions");
assertEqual(twoHolds.targetPoints?.length, 3, "first-naming points are kept on the run");

// 同一个站定段被分成两段时（hold 不同）不按舞台坐标合并：只是前后换了人的两个队形要分开。
const sameShape = run([0, 1, 2, 3].map((t) => frame(t, LINE)), { 0: 0, 1: 0, 2: 1, 3: 1 }, { minStableSeconds: 1 });
assertEqual(sameShape.formations.length, 2, "different holds never merge even with identical layouts");

// 太短的站定段不算队形；一路纵队哪怕只有一帧也算。
const short = run([frame(0, LINE), frame(1, ARC), frame(2, ARC), frame(3, ARC)], { 0: 0, 1: 1, 2: 1, 3: 1 });
assertEqual(short.formations.length, 1, "a one-frame hold is dropped");
const stacked = run(
  [frame(0, LINE), frame(1, LINE), frame(2, LINE), frame(3, [[0.5, 0.6], null, null])],
  { 0: 0, 1: 0, 2: 0, 3: 1 },
  {
    frameMotion: (timestamp) => timestamp === 3 ? { hold: 1, calmness: 0, stack: true } : { hold: 0, calmness: timestamp },
  },
);
assertEqual(stacked.formations.length, 2, "a single stack frame still counts as a formation");
assertEqual(stacked.formations[1].needsReview, true, "a stack formation always asks for review");

// 黑场没有任何检测，点名层仍可从邻帧借到一个纵队领头人或整排编号。借来的框不能撑长站定。
const blankWithLabels = (t: number, points: Array<[number, number] | null>) => ({
  ...frame(t, points), rawDetectionCount: 0, detectionCount: 0, detectionCandidates: [],
});
const column: Array<[number, number] | null> = [[0.5, 0.6], null, null];
const credits = run([
  blankWithLabels(0, column), frame(1, column), frame(2, column),
  frame(3, LINE), blankWithLabels(4, LINE), frame(5, LINE), blankWithLabels(6, LINE),
], {}, {
  frameMotion: (timestamp) => ({
    hold: timestamp < 3 ? 0 : 1, stack: timestamp < 3, calmness: timestamp === 4 ? 0 : 1,
  }),
});
assertEqual(credits.segments.length, 2, "a brief empty frame inside a hold does not split it");
assertEqual(credits.segments[0].startTime, 1, "a borrowed leader cannot start a stack over the title");
assertEqual(credits.segments[1].endTime, 5, "a borrowed line cannot extend a hold into the credits");
assertEqual(credits.segments[1].sourceFrameTimestamps.join(), "3,5", "empty frames supply no position evidence");
assertEqual(credits.segments[1].representativeTime, 3, "an empty frame cannot be the calmest representative");
assertEqual(credits.targetCoverage?.usableFrameCount, 4, "borrowed-only frames are not counted as observed");
const tooBrief = run([frame(0, LINE), frame(1, LINE), blankWithLabels(2, LINE)], { 0: 0, 1: 0, 2: 0 });
assertEqual(tooBrief.segments.length, 0, "borrowed boxes cannot make a short hold meet the minimum duration");
const neverSeen = run([
  blankWithLabels(0, LINE), ...[1, 2, 3].map(t => frame(t, [LINE[0], null, LINE[2]])),
], { 0: null, 1: 0, 2: 0, 3: 0 }, { maxHeldDancers: 1 });
assertEqual(neverSeen.segments.length, 0, "an empty frame cannot establish a last seen position for later holds");

// 窗口里 2 全程缺席。站定开头若只有上一拍借来的同一个框，不能重复算作本段实测。
function fallbackPosition(source: "borrow" | "real" | "legacy" | "near" | "supported" | "occupied" | "weak" | "exact" | "ambiguous" | "mixed") {
  const frames = Array.from({ length: 32 }, (_, i) => {
    const f = frame(i / 10, i <= 2 ? LINE : [LINE[0], null, LINE[2]], i ? [.6] : []);
    if (source !== "legacy") {
      f.detectionCandidates = f.persons.filter(p => source === "real" || i === 0 ||
        (source === "mixed" && i === 2) || p.targetDancerId !== 2);
      if (i > 0 && i <= 2 && ["supported", "occupied", "exact", "weak", "ambiguous"].includes(source)) {
        const candidate = frame(i / 10, [[source === "exact" ? .5 : .505, .8]]).persons[0];
        if (source === "exact") candidate.confidence = .97;
        if (source === "weak") candidate.confidence = .4;
        if (source === "occupied" || source === "exact") {
          f.persons[0] = { ...candidate, identityConfidence: .6 };
          f.detectionCandidates[0] = f.persons[0];
        } else f.detectionCandidates.push(candidate);
        if (source === "ambiguous") f.detectionCandidates.push(frame(i / 10, [[.495, .8]]).persons[0]);
      }
      f.detectionCount = f.rawDetectionCount = f.detectionCandidates.length;
    }
    return f;
  });
  const result = run(frames, {}, {
    sampleFps: 10, maxHeldDancers: 1,
    frameMotion: t => t === 0 ? undefined : { hold: 1, calmness: Math.abs(t - (source === "near" ? .4 : 2)) },
  });
  assertEqual(result.formations.length, 1, "the evidence check cannot delete the hold");
  if (source !== "near") {
    const depth = cleanDepthFramesForSegment(frames, result.segments[0], referenceHeights(frames));
    const hasDepth = depth.frames.some(f => f.persons.some(p => p.targetDancerId === 2));
    assertEqual(hasDepth, ["real", "legacy", "supported", "mixed"].includes(source), source + " needs the same evidence for depth");
    if (source === "mixed") assertEqual(depth.frames.filter(f => f.persons.some(p => p.targetDancerId === 2)).length,
      2, "a group with real measurements keeps its original depth sampling");
  }
  return result.formations[0].dancers.find(d => d.id === 2)!;
}
const borrowedFallback = fallbackPosition("borrow");
assertEqual(borrowedFallback.trackingState, "lost", "a borrowed fallback cannot revive a missing dancer");
assertEqual(borrowedFallback.identityConfidence, 0, "the old location carries no current identity evidence");
for (const mode of ["occupied", "weak", "exact", "ambiguous"] as const) {
  assertEqual(fallbackPosition(mode).trackingState, "lost", mode + " cannot support a borrowed fallback");
}
for (const mode of ["real", "legacy", "near", "supported", "mixed"] as const) {
  assertEqual(fallbackPosition(mode).trackingState, "tracked", mode + " retains its original observation policy");
}

// 缺人太多的帧不进队形，也不把同一个站定段切成两半；抽样帧缺了一截则断开。
const missing = run(
  [frame(0, LINE), frame(1, [LINE[0], null, LINE[2]]), frame(2, LINE), frame(3, LINE)],
  { 0: 0, 1: 0, 2: 0, 3: 0 },
);
assertEqual(missing.formations.length, 1, "an unusable frame inside a hold does not split it");
assertEqual(missing.formations[0].needsReview, false, "the formation is built from complete frames only");
assertEqual(missing.targetCoverage?.usableFrameCount, 3, "coverage counts the three usable frames");
const gap = run([frame(0, LINE), frame(1, LINE), frame(4, LINE), frame(5, LINE)], { 0: 0, 1: 0, 4: 0, 5: 0 }, { minStableSeconds: 1 });
assertEqual(gap.formations.length, 2, "a missing stretch of samples breaks the hold");

// 非整数采样率的边界：2.2 - 2 比 1.5 / 7.5 稍大只是浮点误差。
const uneven = (next: number) => {
  const times = [1.6, 1.73, 1.86, 2, next, 2.33, 2.47, 2.6];
  return run(times.map(t => frame(t, LINE)), Object.fromEntries(times.map(t => [t, 0])),
    { sampleFps: 7.5, minStableSeconds: 0.8 });
};
const atLimit = uneven(2.2);
assertEqual(atLimit.formations.length, 1, "sampling at the exact gap limit must keep the hold");
assertEqual(atLimit.targetCoverage?.firstRejectedTime, undefined, "the boundary does not reject a sample");
assertEqual(atLimit.targetCoverage?.totalFrameCount, 8, "the boundary does not invent an extra sample");
assertEqual(uneven(2.21).formations.length, 0, "a true sampling gap still breaks the hold");

// 漏采后第一帧也可能正好被遮挡。不能把它跳过以后再看相邻时间戳，否则漏采的整段被算成站定。
const afterGap = (firstAfterGap: number, minStableSeconds: number) => {
  const times = [0, 1, firstAfterGap, firstAfterGap + 1, firstAfterGap + 2];
  return run(times.map((t, i) => frame(t, i === 2 ? [LINE[0], null, null] : LINE)),
    Object.fromEntries(times.map(t => [t, 0])), { minStableSeconds });
};
assertEqual(afterGap(13, 1.5).formations.length, 0, "a skipped frame must not join two short holds across a recording gap");
const split = afterGap(13, 1);
assertEqual(split.segments.length, 2, "both long enough stretches survive separately");
assertEqual(split.segments[0].endTime, 1, "the first hold ends before the gap");
assertEqual(split.segments[1].startTime, 14, "the second hold starts with its first usable frame");
assertEqual(split.formationTransitions.length, 0, "no transition across missing samples");
assertEqual(afterGap(2, 1.5).formations.length, 1, "ordinary occlusion still keeps a continuous hold together");

// 身份置信度低于槽位门槛的人这一帧不放；补号（0.6）照样放。
const guessed = run([0, 1, 2].map((t) => frame(t, LINE, [1, 0.6, 1])), { 0: 0, 1: 0, 2: 0 });
assertEqual(guessed.formations.length, 1, "a guessed dancer (0.6) still fills the slot");
const doubtful = run([0, 1, 2].map((t) => frame(t, LINE, [1, 0.5, 1])), { 0: 0, 1: 0, 2: 0 });
assertEqual(doubtful.formations.length, 0, "a dancer below the slot gate leaves the frames unusable");

// 允许缺几个人时，缺的人停在上一次的位置并标成不确定。
const held = run(
  [frame(0, LINE), frame(1, LINE), frame(2, [LINE[0], null, LINE[2]])],
  { 0: 0, 1: 0, 2: 0 },
  { maxHeldDancers: 1 },
);
assertEqual(held.formations.length, 1, "held dancer keeps the hold usable");
assertEqual(held.targetCoverage?.heldFrameCount, 1, "one frame relied on a held dancer");
assert(held.formations[0].dancers.every((dancer) => Number.isFinite(dancer.x)), "held dancer still has a position");

// 4 号停在 2 号身后。前后各有一小段能看到双脚，其余时候被挡住，旧位却在最右边。
function behindFront(change?: (f: NativePoseFrameDetection) => void, stageLateral: "body" | "foot" = "body") {
  const frames = [frame(0, [[.24, .6], [.48, .78], [.72, .6], [.86, .48]])];
  for (let i = 0; i <= 20; i++) {
    const f = frame(1 + i / 10, [[.24, .6], [.48, .78], [.72, .6], null]);
    f.persons[1].bbox = { x1: 330, x2: 630, y1: 250, y2: 780 };
    f.detectionCandidates = f.persons.map(({ bbox, footPoint, confidence, keypoints }) => ({ bbox, footPoint, confidence, keypoints }));
    if ((i >= 5 && i <= 9) || (i >= 12 && i <= 16)) {
      f.detectionCandidates.push({
        bbox: { x1: 380, x2: 500, y1: 300, y2: 630 },
        confidence: .88, footPoint: { x: 440, y: 610 },
        keypoints: ["left_ankle", "right_ankle"].map((name, k) => ({ name, x: 410 + 60 * k, y: 610, score: .98 })),
      });
    }
    f.detectionCount = f.rawDetectionCount = f.detectionCandidates.length;
    change?.(f);
    frames.push(f);
  }
  const before = JSON.stringify(frames);
  const result = run(frames, {}, {
    expectedPeople: 4, sampleFps: 10, maxHeldDancers: 1, stageLateral,
    frameMotion: t => ({ hold: t >= 1 ? 0 : null, calmness: Math.abs(t - 2) }),
  });
  assertEqual(JSON.stringify(frames), before, "position evidence must not write identities to frames");
  assertEqual(result.formations.length, 1, "unchanged single hold");
  return result;
}

const oldPlace = behindFront(undefined, "foot");
const hidden = behindFront();
const hiddenPlace = hidden.formations[0].dancers[3];
assert(hiddenPlace.x > hidden.formations[0].dancers[0].x && hiddenPlace.x < hidden.formations[0].dancers[1].x,
  "a repeatedly visible rear position replaces the unrelated old position");
assert(hiddenPlace.y < hidden.formations[0].dancers[1].y, "position remains behind the foreground dancer");
assertEqual(hiddenPlace.trackingState, "lost", "no identity claim");
assertEqual(hiddenPlace.identityConfidence, 0, "still unconfirmed");
assertEqual(hiddenPlace.observedWhileLost, true, "there is local position evidence");
assert(!oldPlace.formations[0].dancers.some(d => d.observedWhileLost), "foot-based grouping never marks guessed locations");
assert(hiddenPlace.depthUncertain === true && hidden.formations[0].needsReview === true, "keep the review mark");
assert(hidden.formations[0].reviewReasons?.some(r => r.kind === "identity" && r.dancerIds.includes(4)) === true, "keep missing ID");
assertEqual(hidden.segments[0].detectedPeople, 3, "do not inflate coverage");
assertEqual(hidden.segments[0].representativeTime, 2, "do not move the card");
assertEqual(JSON.stringify(hidden.formations[0].dancers.slice(0, 3)), JSON.stringify(oldPlace.formations[0].dancers.slice(0, 3)), "peers stay put");
assert(oldPlace.formations[0].dancers[3].x > oldPlace.formations[0].dancers[2].x, "foot-based merge keeps old position");

function keepsOldPosition(label: string, change: (f: NativePoseFrameDetection) => void) {
  const candidate = behindFront(f => { if (f.detectionCandidates?.length === 4) change(f); });
  const actual = candidate.formations[0].dancers[3];
  assertEqual(actual.observedWhileLost, undefined, label);
  assertEqual(actual.x, oldPlace.formations[0].dancers[3].x, label);
  assertEqual(actual.y, oldPlace.formations[0].dancers[3].y, label);
}
keepsOldPosition("no evidence on both sides", f => {
  if (f.timestamp > 2) f.detectionCandidates![3].confidence = .4;
});
keepsOldPosition("an ankle is unreliable", f => { f.detectionCandidates![3].keypoints[0].score = .1; });
keepsOldPosition("another unclaimed box", f => {
  f.detectionCandidates!.push(f.detectionCandidates![3]);
  f.rawDetectionCount = 5;
});
keepsOldPosition("a neighbouring frame supplied a peer", f => {
  f.persons[0].bbox = { ...f.persons[0].bbox, x1: 223 };
});
keepsOldPosition("peer IDs are tentative", f => { f.persons[2].identityConfidence = .8; });
keepsOldPosition("left and right neighbours changed", f => {
  if (f.timestamp > 2) {
    f.persons[0].targetDancerId = 3;
    f.persons[2].targetDancerId = 1;
  }
});
keepsOldPosition("duplicate of a visible peer", f => {
  f.detectionCandidates![3].bbox = f.persons[0].bbox;
});
keepsOldPosition("candidate and foreground at the same depth", f => {
  f.persons[1].footPoint.y = 615;
});
keepsOldPosition("a single burst near the representative time", f => {
  if (f.timestamp < 1.8 || f.timestamp > 2.2) f.detectionCandidates![3].confidence = .3;
});

// 两人缺号：站位有稳定的一前一后，只有 3 号在段前和段后都有同侧的可靠实测。
function twoMissing(change?: (f: NativePoseFrameDetection) => void, nextX = .62) {
  const frames: NativePoseFrameDetection[] = [];
  for (let i = -1; i <= 21; i++) {
    const f = frame(1 + i / 10, [[.15, .58], i < 0 ? [.48, .74] : null,
      i < 0 ? [.65, .43] : i > 20 ? [nextX, .43] : null, [.83, .57]]);
    for (const p of f.persons) {
      p.keypoints = ["left_ankle", "right_ankle"].map((name, k) => ({
        name, x: p.footPoint.x - 10 + 20 * k, y: p.footPoint.y, score: .99,
      }));
    }
    f.detectionCandidates = f.persons.map(({ bbox, footPoint, confidence, keypoints }) => ({ bbox, footPoint, confidence, keypoints }));
    if (i >= 0 && i <= 20) {
      for (const [x, y] of [[500, 730], [560, 420]]) {
        f.detectionCandidates.push({
          bbox: { x1: x - 45, x2: x + 45, y1: y - 200, y2: y + 10 },
          confidence: .95, footPoint: { x, y },
          keypoints: ["left_ankle", "right_ankle"].map((name, k) => ({ name, x: x - 20 + 40 * k, y, score: .99 })),
        });
      }
      if (i % 2) f.detectionCandidates.reverse();
    }
    f.detectionCount = f.rawDetectionCount = f.detectionCandidates.length;
    change?.(f);
    frames.push(f);
  }
  return run(frames, {}, {
    expectedPeople: 4, sampleFps: 10, maxHeldDancers: 2,
    frameMotion: t => ({ hold: t >= 1 && t <= 3 ? 0 : null, calmness: Math.abs(t - 2) }),
  });
}
// 两个位置在稳定期有框无号，直到换位才认回。段末仅有的“全员”帧仍借了别人的邻帧观测。
function borrowedTail(change?: (f: NativePoseFrameDetection) => void, mirror = false) {
  const frames: NativePoseFrameDetection[] = [];
  for (let i = -1; i <= 60; i++) {
    const tail = i >= 51;
    const xs = [.2, tail ? .38 : .24, .48, tail ? .61 : .76, .8];
    // 连续帧有轻微摆动。复制同一帧的检测不能凑够连续实测。
    if (i >= 0) for (const j of [1,3]) xs[j] += .002 * Math.sin(i);
    const f = frame(i < 0 ? -2.8 : i / 10, xs.map((x, j) => [mirror ? 1 - x : x, j % 2 ? .56 : .69]));
    for (const p of f.persons) {
      if ([1,5].includes(p.targetDancerId!)) {
        p.bbox.x1 -= 50;
        p.bbox.x2 += 50;
        p.bbox.y1 -= 180;
      }
      p.keypoints = ["left_ankle", "right_ankle", "left_hip", "right_hip"].map((name, k) => ({
        name, x: p.footPoint.x - 10 + 20 * (k % 2), y: p.footPoint.y - (k < 2 ? 0 : 65), score: .99,
      }));
    }
    f.detectionCandidates = f.persons.map(({bbox,confidence,footPoint,keypoints}) => ({bbox,confidence,footPoint,keypoints}));
    if (i >= 0 && !tail) f.persons = f.persons.filter(p => p.targetDancerId! % 2);
    if (tail) f.detectionCandidates.splice(2, 1);
    if (i > 52) f.persons = f.persons.filter(p => p.targetDancerId !== 3);
    f.detectionCount = f.rawDetectionCount = f.detectionCandidates.length;
    if (i % 2) f.detectionCandidates.reverse();
    change?.(f);
    frames.push(f);
  }
  return run(frames, {}, {
    expectedPeople: 5, sampleFps: 10, maxHeldDancers: 2,
    frameMotion: t => ({ hold: t < 0 ? null : 0, loose: true, sway: true, calmness: Math.abs(t - 1.4) }),
  });
}
for (const mirror of [false, true]) {
  const trial = borrowedTail(undefined, mirror);
  assertEqual(trial.formations[0].videoTime, 1.4, "borrowed labels alone cannot move a sway representative to the exit");
  const [left, right] = [trial.formations[0].dancers[1], trial.formations[0].dancers[3]];
  assert(mirror ? left.x > right.x : left.x < right.x, "restore the observed order even when the camera is mirrored");
  for (const d of [left, right]) {
    assert(d.observedWhileLost === true && d.trackingState === "lost" && d.depthUncertain === true, "an observed position is not an identified track");
    assertEqual(d.identityConfidence, 0, "the other end of the hold cannot donate its identity confidence");
  }
  assertEqual(trial.frames.find(f => f.timestamp === 1.4)!.persons.length, 3, "never name the anonymous detections");
}
assertEqual(borrowedTail(f => { delete f.detectionCandidates; }).formations[0].videoTime, 5.1, "legacy frames give no evidence of borrowing");
const reversedAnchor = borrowedTail(f => {
  if (f.timestamp < 0) {
    [f.persons[1].targetDancerId, f.persons[3].targetDancerId] = [4, 2];
    [f.persons[1].trackId, f.persons[3].trackId] = ["dancer-4", "dancer-2"];
  }
});
assert(!reversedAnchor.formations[0].dancers.some(d => d.observedWhileLost), "reject conflicting order across the gap");
assertEqual(reversedAnchor.formations[0].videoTime, 5.1, "reject the entire change when ordering is ambiguous");
const repeated = new Map<number, NonNullable<NativePoseFrameDetection["detectionCandidates"]>[number]>();
let copied: NativePoseFrameDetection | undefined;
for (const change of [
  (f: NativePoseFrameDetection) => {
    // 一帧弱标挡不住后面的连续实名反证。
    if (f.timestamp === 5.4) f.persons[1].identityConfidence = .8;
    if (f.timestamp >= 5.5) {
      const a = f.persons.find(p => p.targetDancerId === 2)!;
      const b = f.persons.find(p => p.targetDancerId === 4)!;
      [a.targetDancerId,b.targetDancerId] = [4,2];
      [a.trackId,b.trackId] = ["dancer-4","dancer-2"];
    }
  },
  (f: NativePoseFrameDetection) => {
    if (f.timestamp === 5.3) copied = structuredClone(f);
    if (f.timestamp === 5.4) Object.assign(f, copied, {timestamp:f.timestamp});
  },
  (f: NativePoseFrameDetection) => { if (f.timestamp === 5.1) f.persons[2].trackId = "dancer-1"; },
  (f: NativePoseFrameDetection) => { if (f.timestamp < 0) f.rawDetectionCount = 0; },
  (f: NativePoseFrameDetection) => { if (f.timestamp === 1.3 || f.timestamp === 1.4) f.frameIndex = 9; },
  (f: NativePoseFrameDetection) => {
    if (f.timestamp < .1 || f.timestamp >= 5) return;
    f.detectionCandidates = f.detectionCandidates!.map(b => {
      if (b.footPoint.y !== 560) return b;
      const k = Math.round(b.footPoint.x / 100);
      if (!repeated.has(k)) repeated.set(k, b);
      return structuredClone(repeated.get(k)!);
    });
  },
  (f: NativePoseFrameDetection) => { if (f.timestamp === 1.4) f.rawDetectionCount!++; },
  (f: NativePoseFrameDetection) => { if (f.timestamp < 0) f.persons[1].identityConfidence = .6; },
  (f: NativePoseFrameDetection) => {
    if (f.timestamp > 0 && f.timestamp < 5.1 && f.timestamp !== 1.4)
      f.detectionCandidates!.forEach(b => { b.confidence = .4; });
  },
]) {
  assertEqual(borrowedTail(change).formations[0].videoTime, 5.1, "no partial replacement without independent evidence");
}
// 断档后两个人持续收近、换到另一边。必须有独立的后续观测，不能根据接近就猜会换边。
function swayExit(mode: "cross" | "return" | "absent" | "borrow" | "feet" | "mirror") {
  const frames = Array.from({length: 51}, (_,i) => {
    const t = i / 10;
    const shift = Math.min(1, Math.max(0, (t - 2.8) / 1.2));
    const delta = (mode === "mirror" ? -1 : 1) * (mode === "return" && t > 3.5 ? .045 : .045 - shift * .09);
    const f = frame(t, [[.35-delta,.68],[.35+delta,.78],[.74,.58]]);
    for (const p of f.persons) p.keypoints = ["left_hip","right_hip"].map((name,k) =>
      ({name, x:p.footPoint.x - 8 + k * 16, y:p.footPoint.y - 60, score:.95}));
    f.detectionCandidates = f.persons.map(({bbox,confidence,footPoint,keypoints}) => ({bbox,confidence,footPoint,keypoints}));
    f.detectionCount = f.rawDetectionCount = 3;
    if (mode === "borrow" && t > 3.9) f.detectionCandidates[0] = {...f.detectionCandidates[0], confidence:.99};
    if (mode === "feet" && t > 3.9) f.detectionCandidates[0] = {...f.detectionCandidates[0], footPoint:{x:260,y:680}};
    return f;
  });
  const analysis = run(frames, {}, {sampleFps:10, frameMotion:t => ({
    hold:t <= 4.3 ? 0 : null, calmness:Math.abs(t-1), sway:true, loose:true,
  })});
  const s = analysis.segments[0];
  s.sourceFrameTimestamps = s.sourceFrameTimestamps.filter(t => t <= 1.5 || t >= 3);
  if (mode === "absent") analysis.frames = analysis.frames.filter(f => f.timestamp <= 4.3);
  return withAdjacentHoldTimes(analysis, new Map()).segments[0].endTime;
}
for (const mode of ["cross","mirror"] as const) assertEqual(swayExit(mode), 2.8, "free the closing half-window before a sustained crossing");
for (const mode of ["absent","borrow","return","feet"] as const) assertEqual(swayExit(mode), 4.3, "no exit from uncertain evidence");
const twoOld = twoMissing(f => { f.detectionCandidates = []; });
const paired = twoMissing();
assert(paired.formations[0].dancers[2].x < twoOld.formations[0].dancers[2].x - 2, "update only the rear place with matching real observations");
assertEqual(paired.formations[0].dancers[1].x, twoOld.formations[0].dancers[1].x, "no later observation for the other lost dancer");
assert(paired.formations[0].dancers[2].depthUncertain === true && paired.formations[0].dancers[2].trackingState === "lost", "the measured place is still uncertain");
assertEqual(paired.formations[0].dancers[2].identityConfidence, 0, "do not infer an ID");
assertEqual(paired.segments[0].detectedPeople, 2, "two people remain untracked");
assertEqual(paired.segments[0].dancers.filter(d => d.observedWhileLost).map(d => d.id).join(), "3", "only the supported slot is marked");
function keepsPair(label: string, change: (f: NativePoseFrameDetection) => void) {
  const result = twoMissing(change);
  // 改框也会改变整片的透视估算。对照应使用同一组编号框，只去掉候选框。
  const baseline = twoMissing(f => { change(f); f.detectionCandidates = []; });
  for (const index of [1, 2]) {
    assertEqual(result.formations[0].dancers[index].observedWhileLost, undefined, label);
    assertEqual(result.formations[0].dancers[index].x, baseline.formations[0].dancers[index].x, label);
    assertEqual(result.formations[0].dancers[index].y, baseline.formations[0].dancers[index].y, label);
  }
}
keepsPair("a borrowed box cannot support the boundary", f => {
  if (f.timestamp > 3) f.detectionCandidates = [];
});
keepsPair("no inferred predecessor", f => {
  if (f.timestamp < 1) f.persons[2].identityConfidence = .8;
});
keepsPair("opposite observed place after the segment", f => {
  if (f.timestamp > 3) {
    const p = f.persons.find(p => p.targetDancerId === 3)!;
    p.bbox.y1 += 300;
    p.bbox.y2 += 300;
    for (const kp of p.keypoints) kp.y += 300;
  }
});
keepsPair("one weak candidate cannot locate either dancer", f => {
  if (f.timestamp >= 1 && f.timestamp <= 3) f.detectionCandidates!.find(b => b.footPoint.x === 500)!.confidence = .5;
});
keepsPair("a candidate almost duplicates a labelled box", f => {
  if (f.timestamp >= 1 && f.timestamp <= 3) {
    const b = f.detectionCandidates!.find(b => b.footPoint.x === 560)!;
    f.persons[0].bbox = { ...b.bbox, x1: b.bbox.x1 - 1 };
    f.detectionCandidates!.find(d => d.footPoint.x === 150)!.bbox = f.persons[0].bbox;
  }
});

// 人数范围：1–15。
for (const people of [0, 16]) {
  let threw = false;
  try { run([frame(0, LINE)], { 0: 0 }, { expectedPeople: people }); } catch { threw = true; }
  assert(threw, `expectedPeople ${people} is rejected`);
}

console.log("autoFormationAnalysis tests passed");
