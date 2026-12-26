import {
  buildAutoFormationAnalysisRun,
  type BuildAutoFormationAnalysisOptions,
} from "../src/cv/autoFormationAnalysis";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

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

// 人数范围：1–15。
for (const people of [0, 16]) {
  let threw = false;
  try { run([frame(0, LINE)], { 0: 0 }, { expectedPeople: people }); } catch { threw = true; }
  assert(threw, `expectedPeople ${people} is rejected`);
}

console.log("autoFormationAnalysis tests passed");
