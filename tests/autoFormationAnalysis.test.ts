import {
  buildAutoFormationAnalysisRun,
  type BuildAutoFormationAnalysisOptions,
} from "../src/cv/autoFormationAnalysis";
import { GUESSED_IDENTITY_CONFIDENCE, IDENTITY_SLOT_THRESHOLD } from "../src/cv/identityFrames";
import { MAX_EXPECTED_PEOPLE, type NativePoseFrameDetection, type NativePosePerson } from "../src/types/nativePose";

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

// 身份置信度低于门槛的人这一帧不放；补号（0.6）照样放。
assert(GUESSED_IDENTITY_CONFIDENCE >= IDENTITY_SLOT_THRESHOLD, "a dancer numbered by elimination clears the identity gate");
const guessed = run([0, 1, 2].map((t) => frame(t, LINE, [1, GUESSED_IDENTITY_CONFIDENCE, 1])), { 0: 0, 1: 0, 2: 0 });
assertEqual(guessed.formations.length, 1, "a guessed dancer (0.6) still fills the slot");
const doubtful = run([0, 1, 2].map((t) => frame(t, LINE, [1, 0.5, 1])), { 0: 0, 1: 0, 2: 0 });
assertEqual(doubtful.formations.length, 0, "a dancer below the slot gate leaves the frames unusable");

// 一个编号恰好一个可靠的人才算；重复的、分数低的、差一点到门槛的、丢了的、标了需复核的都当这一帧没有他。
// 但丢了的（lost）或框坏掉的那一份不算重复，不影响另一份。
const HOLD = { 0: 0, 1: 0, 2: 0 };
/** 2 号换成 overrides 之后的几份，其余两人照常；返回 2 号可用的帧数（3 帧都一样，所以是 0 或 3）。 */
function usableWithSecond(overrides: Array<Partial<NativePosePerson>>, extra: Partial<BuildAutoFormationAnalysisOptions> = {}) {
  return run([0, 1, 2].map((t) => {
    const base = frame(t, LINE);
    const [first, second, third] = base.persons;
    return { ...base, persons: [third, ...overrides.map((item) => ({ ...second, ...item })), first] };
  }), HOLD, extra).targetCoverage?.usableFrameCount;
}
assertEqual(usableWithSecond([{}]), 3, "persons in any order each fill their own number");
assertEqual(usableWithSecond([{}, { trackId: "other" }]), 0, "a duplicated number is not guessed");
assertEqual(usableWithSecond([{ confidence: 0.4 }]), 0, "a weak detection leaves the number empty");
assertEqual(usableWithSecond([{ confidence: 0.4 }], { targetMinimumConfidence: 0.3 }), 3, "the score floor is configurable");
assertEqual(usableWithSecond([{ identityConfidence: IDENTITY_SLOT_THRESHOLD - 0.01 }]), 0, "just below the identity gate");
assertEqual(usableWithSecond([{ trackingState: "lost" }]), 0, "a lost dancer leaves the number empty");
assertEqual(usableWithSecond([{ needsReview: true }]), 0, "a dancer flagged for review leaves the number empty");
assertEqual(usableWithSecond([{}, { trackingState: "lost" }]), 3, "a lost duplicate does not empty the number");
assertEqual(usableWithSecond([{}, { bbox: { x1: NaN, y1: 0, x2: 1, y2: 1 } }]), 3, "a duplicate without a usable box does not empty the number");

// 落点：脚点可用就用脚点；没有就用框底中点并标成前后不确定，分数低于 0.5 的也标。
const secondOf = (overrides: Partial<NativePosePerson>) => run([0, 1, 2].map((t) => {
  const base = frame(t, LINE);
  return { ...base, persons: base.persons.map((person) => person.targetDancerId === 2 ? { ...person, ...overrides } : person) };
}), HOLD, { targetMinimumConfidence: 0.3 }).formations[0].dancers[1];
assertEqual(secondOf({}).depthUncertain, false, "a confident foot point is certain");
assertEqual(secondOf({ confidence: 0.4 }).depthUncertain, true, "a weak detection is uncertain");
const fromBox = secondOf({ footPoint: { x: NaN, y: NaN } });
assertEqual(fromBox.depthUncertain, true, "a position taken from the box bottom is uncertain");
assertEqual(`${fromBox.x},${fromBox.y}`, `${secondOf({}).x},${secondOf({}).y}`, "the box bottom centre stands in for the foot point");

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
assertEqual(MAX_EXPECTED_PEOPLE, 15, "people limit");
for (const people of [0, 1.5, MAX_EXPECTED_PEOPLE + 1]) {
  let threw = false;
  try { run([frame(0, LINE)], { 0: 0 }, { expectedPeople: people }); } catch { threw = true; }
  assert(threw, `expectedPeople ${people} is rejected`);
}

const crowd = Array.from({ length: MAX_EXPECTED_PEOPLE }, (_, index): [number, number] => [(index + 1) / 16, 0.8]);
const full = run([0, 1, 2].map((t) => frame(t, crowd)), HOLD, { expectedPeople: MAX_EXPECTED_PEOPLE });
assertEqual(full.formations[0].dancers[14].trackId, "dancer-15", "the highest number gets its own detection");

console.log("autoFormationAnalysis tests passed");
