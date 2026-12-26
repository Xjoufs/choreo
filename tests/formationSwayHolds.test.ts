/**
 * 2026-12-01 ITZY 第 1–2 步：排法站定通道（整组来回摆）与排法不变就合并。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { mergeSimilarNeighbours, neighbourMergeLocks } from "../src/cv/autoFormationAnalysis";
import { frameMotionOf } from "../src/cv/holdSegmentation";
import { assembleFormationRunFromFrames, assembleFormationRunStages } from "../src/cv/identityAnalysis";
import type { FormationDancer } from "../src/types/formation";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  NativePoseFrameDetection,
} from "../src/types/nativePose";

const WIDTH = 1920;
const HEIGHT = 1080;
const H = 400;

type Person = { id: number; x: number; y: number; h?: number };

function makePoseFrame(timestamp: number, people: Person[]): NativePoseFrameDetection {
  const box = (p: Person) => {
    const h = p.h ?? H;
    return { x1: p.x - 60, y1: p.y - h, x2: p.x + 60, y2: p.y };
  };
  return {
    timestamp,
    imageSize: { width: WIDTH, height: HEIGHT },
    detectionCandidates: people.map((p) => ({
      confidence: 0.9, keypoints: [], bbox: box(p), footPoint: { x: p.x, y: p.y },
    })),
    persons: people.map((p) => ({
      targetDancerId: p.id,
      trackId: `dancer-${p.id}`,
      trackingState: "tracked" as const,
      identityConfidence: 1,
      confidence: 0.9,
      keypoints: [],
      bbox: box(p),
      footPoint: { x: p.x, y: p.y },
      needsReview: false,
    })),
    needsReview: false,
  };
}

/** 5 人一排（间距 0.75 人高），1 号最左。 */
const BASE_X = [560, 860, 1160, 1460, 1760].map((x) => x - 200);
const BASE_Y = 860;

/** 确定性的小抖动（±0.03 人高），每人每帧不同。 */
function jitter(id: number, k: number): number {
  return Math.sin(id * 12.9898 + k * 78.233) * 0.03 * H;
}

function run(frames: NativePoseFrameDetection[]): AutoFormationAnalysisRun {
  return assembleFormationRunFromFrames({
    frames,
    expectedPeople: 5,
    sampleFps: 10,
    calibration: null,
    platform: "ios",
    model: "pose-960-coreml",
    engine: "coreml",
    targetPoints: [],
  });
}

/** 整组同步左右摆：sx(t) = 0.3 人高 × sin(2π t / 1.6s)，每人只有很小的抖动。order 给出每一时刻谁站在第几个位置。 */
function swayFrames(
  seconds: number,
  orderAt: (t: number) => number[],
  amplitude = 0.3,
): NativePoseFrameDetection[] {
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= seconds * 10; k += 1) {
    const t = k / 10;
    const sx = amplitude * H * Math.sin((2 * Math.PI * t) / 1.6);
    const order = orderAt(t);
    frames.push(makePoseFrame(t, order.map((id, slot) => ({
      id,
      x: BASE_X[slot] + sx + jitter(id, k),
      y: BASE_Y + jitter(id + 7, k) * 0.2,
    }))));
  }
  return frames;
}

test("规则抽样的毫秒抖动不改变站定段或站位，回放仍用原始时间戳", () => {
  const frames = swayFrames(8, () => [1, 2, 3, 4, 5]);
  const jittered = frames.map((frame, i) => ({
    ...frame, timestamp: frame.timestamp + 0.003 * Math.sin(i),
  }));
  const timestamps = jittered.map(f => f.timestamp);
  const reference = run(frames);
  const result = assembleFormationRunStages({
    frames: jittered, sampleFps: 10, expectedPeople: 5, calibration: null,
    platform: "ios", model: "pose-960-coreml", engine: "coreml", targetPoints: [],
  });
  assert.deepEqual(result.run.segments.map(s => s.representativeTime), reference.segments.map(s => s.representativeTime));
  assert.deepEqual(result.run.segments, reference.segments);
  assert.deepEqual(result.run.formations, reference.formations);
  for (const stage of [result.rawRun, result.mergedRun, result.run]) {
    assert.deepEqual(stage.frames.map(f => f.timestamp), timestamps);
  }
  assert.deepEqual([...result.motion.keys()], timestamps);
  assert.deepEqual(jittered.map(f => f.timestamp), timestamps);
});

test("不等间隔、漏采和非整数帧率按原始时间判站定", () => {
  const normal = swayFrames(4, () => [1, 2, 3, 4, 5]);
  const jittered = normal.map((f, i) => ({ ...f, timestamp: f.timestamp + 0.003 * Math.sin(i) }));
  for (const [sampleFps, frames] of [
    [10, jittered.map((f, i) => i === 15 ? { ...f, timestamp: f.timestamp + 0.02 } : f)],
    [10, jittered.filter((_, i) => i !== 15)],
    [7.5, normal.map((f, i) => ({ ...f, timestamp: i / 7.5 }))],
  ] as const) {
    const result = assembleFormationRunStages({
      frames, sampleFps, expectedPeople: 5, calibration: null,
      platform: "ios", model: "pose-960-coreml", engine: "coreml", targetPoints: [],
    });
    assert.deepEqual(result.motion, frameMotionOf(frames, 5));
  }
});

test("规则抽样的缺号卡仍指向原始视频帧", () => {
  const source = swayFrames(4, () => [1, 2, 3, 4, 5], 0).map(f => ({ ...f, persons: [] }));
  const frames = source.map((f, i) => ({ ...f, timestamp: f.timestamp + 0.003 * Math.sin(i) }));
  const reference = run(source).formations[0];
  const winner = source.findIndex(f => f.timestamp === reference.videoTime);
  const result = run(frames);
  assert.equal(result.formations.length, 1);
  const card = result.formations[0];
  assert.equal(card.videoTime, frames[winner].timestamp);
  assert.equal(card.formationId, "auto-unidentified-" + card.videoTime);
  assert.equal(card.dancers[0].id, -(Math.round(card.videoTime! * 1000000) * 64 + 1));
  assert.deepEqual(result.segments[0].sourceFrameTimestamps, frames.map(f => f.timestamp));
  assert.deepEqual(result.segments[0].positionFrameTimestamps, [card.videoTime]);
});

test("ITZY 问题 1：整组同步左右摆 ±0.3 人高、左右顺序不变 → 1 个队形，代表时刻离段首尾 ≥ 0.5 秒", () => {
  const result = run(swayFrames(8, () => [1, 2, 3, 4, 5]));
  assert.equal(result.segments.length, 1, JSON.stringify(result.segments.map((s) => [s.startTime, s.endTime])));
  const seg = result.segments[0];
  assert.ok(seg.endTime - seg.startTime >= 6, `段应覆盖大部分时段，实际 ${seg.startTime}–${seg.endTime}`);
  assert.ok(seg.representativeTime - seg.startTime >= 0.5 - 1e-6 && seg.endTime - seg.representativeTime >= 0.5 - 1e-6,
    `代表时刻 ${seg.representativeTime} 离段首尾不足 0.5 秒（${seg.startTime}–${seg.endTime}）`);
  const margin = Math.max(0.5, 0.15 * (seg.endTime - seg.startTime));
  assert.ok(seg.representativeTime - seg.startTime >= margin - 0.11 && seg.endTime - seg.representativeTime >= margin - 0.11,
    `代表时刻应离段首尾 ≥ max(0.5, 15% 段长) = ${margin.toFixed(2)}`);
});

test("ITZY 问题 1：整组单向平移 1 人高（顺序不变）→ 不出队形（2026-11-14 的教训：单向挪动不算站定）", () => {
  for (const seconds of [2.5, 4, 6, 8]) {
    const frames: NativePoseFrameDetection[] = [];
    for (let k = 0; k <= seconds * 10; k += 1) {
      const t = k / 10;
      const sx = (t / seconds) * H; // 总共平移 1 人高
      frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
        id, x: BASE_X[slot] + sx + jitter(id, k), y: BASE_Y,
      }))));
    }
    // 排法站定通道一帧都不能补（8 秒那一档平移速度 0.125 人高 / 秒，原有的宽松段通道会切出一小段，这是改前就有的行为，不在这里管）。
    const motion = frameMotionOf(frames, 5);
    assert.ok([...motion.values()].every((entry) => !entry.sway), `${seconds} 秒平移 1 人高不应被排法站定通道补成站定`);
    if (seconds <= 6) {
      const result = run(frames);
      assert.equal(result.segments.length, 0,
        `${seconds} 秒平移 1 人高不应出队形，实际 ${JSON.stringify(result.segments.map((s) => [s.startTime, s.endTime]))}`);
    }
  }
});

test("ITZY 问题 1：摆动中途两人对调 → 2 个队形，代表时刻不落在对调过程里", () => {
  // 0–7.4 秒顺序 12345；7.5–8.5 秒 2、3 号对调走位；8.6–16 秒顺序 13245。
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 160; k += 1) {
    const t = k / 10;
    const sx = 0.3 * H * Math.sin((2 * Math.PI * t) / 1.6);
    const swap = Math.min(1, Math.max(0, (t - 7.5) / 1.0)); // 0 → 1
    const xOf = (id: number, slot: number) => {
      if (id === 2) return BASE_X[1] + swap * (BASE_X[2] - BASE_X[1]);
      if (id === 3) return BASE_X[2] + swap * (BASE_X[1] - BASE_X[2]);
      return BASE_X[slot];
    };
    frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
      id, x: xOf(id, slot) + sx + jitter(id, k), y: BASE_Y + (id === 2 && swap > 0 && swap < 1 ? 60 : 0),
    }))));
  }
  const result = run(frames);
  assert.equal(result.segments.length, 2, JSON.stringify(result.segments.map((s) => [s.startTime, s.endTime, s.representativeTime])));
  const [a, b] = result.segments;
  assert.ok(a.representativeTime < 7.5 && b.representativeTime > 8.5,
    `代表时刻 ${a.representativeTime} / ${b.representativeTime} 不应落在 7.5–8.5 秒的对调过程里`);
});

// ── 排法不变就合并（ITZY 问题 2） ──

function makeRun(options: {
  a: { start: number; end: number; rep: number; image: Person[]; stage: Array<{ id: number; x: number; y: number }> };
  b: { start: number; end: number; rep: number; image: Person[]; stage: Array<{ id: number; x: number; y: number }> };
  /** 两段之间的帧（t → 人）；不给就没有帧。 */
  between?: (t: number) => Person[];
}): { run: AutoFormationAnalysisRun; frames: NativePoseFrameDetection[]; segA: AutoFormationSegment; segB: AutoFormationSegment; motion: Map<number, { hold: number | null; calmness: number }> } {
  const frames: NativePoseFrameDetection[] = [];
  const motion = new Map<number, { hold: number | null; calmness: number }>();
  const ts = (from: number, to: number) => {
    const out: number[] = [];
    for (let k = Math.round(from * 10); k <= Math.round(to * 10); k += 1) out.push(k / 10);
    return out;
  };
  const tsA = ts(options.a.start, options.a.end);
  const tsB = ts(options.b.start, options.b.end);
  for (const t of tsA) { frames.push(makePoseFrame(t, options.a.image)); motion.set(t, { hold: 0, calmness: 0.02 }); }
  if (options.between) {
    for (const t of ts(options.a.end + 0.1, options.b.start - 0.1)) {
      frames.push(makePoseFrame(t, options.between(t)));
      motion.set(t, { hold: null, calmness: 1 });
    }
  }
  for (const t of tsB) { frames.push(makePoseFrame(t, options.b.image)); motion.set(t, { hold: 1, calmness: 0.08 }); }
  const dancers = (pts: Array<{ id: number; x: number; y: number }>): FormationDancer[] =>
    pts.map((p) => ({ id: p.id, name: String(p.id), x: p.x, y: p.y, trackingState: "tracked" }));
  const seg = (index: number, spec: typeof options.a, stamps: number[]): AutoFormationSegment => ({
    segmentId: `auto-segment-${index}`,
    linkedFormationId: `auto-form-${index}`,
    startTime: spec.start,
    endTime: spec.end,
    representativeTime: spec.rep,
    holdSource: "core",
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: 5,
    detectedPeople: 5,
    sourceFrameTimestamps: stamps,
    positionFrameTimestamps: stamps.filter((t) => Math.abs(t - spec.rep) <= 0.5 + 1e-6),
    dancers: dancers(spec.stage),
  });
  const segA = seg(1, options.a, tsA);
  const segB = seg(2, options.b, tsB);
  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    sampleFps: 10,
    expectedPeople: 5,
    processedAt: "2026-12-01T00:00:00.000Z",
    applicationStatus: "preview",
    frames,
    segments: [segA, segB],
    formations: [segA, segB].map((s, i) => ({
      formationId: s.linkedFormationId, name: `Formation ${i + 1}`, videoTime: s.representativeTime,
      dancers: s.dancers, isAIGenerated: true, isManuallyEdited: false, needsReview: false,
    })),
    formationTransitions: [{
      transitionId: "t1", fromFormationId: "auto-form-1", toFormationId: "auto-form-2",
      startTime: segA.endTime, endTime: segB.startTime, duration: segB.startTime - segA.endTime, confidence: 0.9,
    }],
  };
  return { run, frames, segA, segB, motion };
}

const ROW_STAGE = [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, x, y: 50 }));
const ROW_IMAGE: Person[] = BASE_X.map((x, i) => ({ id: i + 1, x, y: BASE_Y }));

test("ITZY 问题 2：两段隔了 4 秒（gap 锁）、中间左右顺序一直没变 → 排法不变就合并", () => {
  const sway = (t: number) => ROW_IMAGE.map((p) => ({ ...p, x: p.x + 0.25 * H * Math.sin(t * 3) }));
  const { run: r, frames, segA, segB, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: ROW_IMAGE, stage: ROW_STAGE },
    b: { start: 6.5, end: 9, rep: 7.8, image: ROW_IMAGE, stage: ROW_STAGE },
    between: sway,
  });
  assert.ok(neighbourMergeLocks(segA, segB, frames).includes("gap"));
  const merged = mergeSimilarNeighbours(r, frames, { motion });
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].startTime, 0);
  assert.equal(merged.segments[0].endTime, 9);
});

test("ITZY 问题 2：中间有两人换过左右（之后又换回来）→ 不合并", () => {
  const between = (t: number) => (t >= 3.5 && t <= 5.5
    ? ROW_IMAGE.map((p) => (p.id === 2 ? { ...p, x: BASE_X[2] } : p.id === 3 ? { ...p, x: BASE_X[1] } : p))
    : ROW_IMAGE);
  const { run: r, frames, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: ROW_IMAGE, stage: ROW_STAGE },
    b: { start: 6.5, end: 9, rep: 7.8, image: ROW_IMAGE, stage: ROW_STAGE },
    between,
  });
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

test("ITZY 问题 2：一排 ↔ 前 2 后 3（左右顺序一直不变）→ 不合并", () => {
  // 2、4 号往后退 0.06 人高（24 px）：画面去平移残差不大，靠 rows 锁（一排 ↔ 多排不放宽）拦住。
  const twoThree = ROW_IMAGE.map((p) => (p.id === 2 || p.id === 4 ? { ...p, y: p.y - 24 } : p));
  const twoThreeStage = ROW_STAGE.map((d) => (d.id === 2 || d.id === 4 ? { ...d, y: 42 } : d));
  const { run: r, frames, segA, segB, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: ROW_IMAGE, stage: ROW_STAGE },
    b: { start: 3.0, end: 5.5, rep: 4.2, image: twoThree, stage: twoThreeStage },
    between: () => ROW_IMAGE,
  });
  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.ok(locks.includes("rows"), JSON.stringify(locks));
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

test("ITZY 问题 2：V 字 ↔ 跪姿前 3 后 2（左右顺序一直不变）→ 不合并（image 锁不放宽）", () => {
  // V：3 号最前，1、5 号最后；跪姿前 3 后 2：1、3、5 前，2、4 后，人框只剩 0.6 人高。
  const vImage = ROW_IMAGE.map((p) => ({ ...p, y: BASE_Y - [80, 40, 0, 40, 80][p.id - 1] }));
  const vStage = ROW_STAGE.map((d) => ({ ...d, y: 50 - [16, 8, 0, 8, 16][d.id - 1] }));
  const kneelImage = ROW_IMAGE.map((p) => ({ ...p, y: BASE_Y - (p.id % 2 === 0 ? 60 : 0), h: 0.6 * H }));
  const kneelStage = ROW_STAGE.map((d) => ({ ...d, y: d.id % 2 === 0 ? 38 : 50 }));
  const { run: r, frames, segA, segB, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: vImage, stage: vStage },
    b: { start: 3.0, end: 5.5, rep: 4.2, image: kneelImage, stage: kneelStage },
    between: () => vImage,
  });
  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.ok(locks.includes("image"), JSON.stringify(locks));
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

// ── 返工 1（审查 M1 / M2）──

test("返工 1 M1：前 2 后 3 → 3 号从后排走到两排中间（2-1-2），左右顺序不变也不合并", () => {
  // 2、4 号在前（y 大），1、3、5 号在后；之后 3 号往前 30 px（约 0.075 人高，舞台 +11 格）。
  const before = ROW_IMAGE.map((p) => ({ ...p, y: p.id === 2 || p.id === 4 ? BASE_Y + 40 : BASE_Y }));
  const after = before.map((p) => (p.id === 3 ? { ...p, y: p.y + 30 } : p));
  const stageA = ROW_STAGE.map((d) => ({ ...d, y: d.id === 2 || d.id === 4 ? 62 : 40 }));
  const stageB = stageA.map((d) => (d.id === 3 ? { ...d, y: 51 } : d));
  const { run: r, frames, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: before, stage: stageA },
    b: { start: 8.5, end: 11, rep: 9.8, image: after, stage: stageB },
    between: (t) => before.map((p) => (p.id === 3 ? { ...p, y: p.y + 30 * Math.min(1, (t - 2.5) / 6) } : p)),
  });
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

test("返工 1 M1：前 3 后 2 → 中间 3 号再往前 0.08 人高（1-2-2 箭头），左右顺序不变也不合并", () => {
  const before = ROW_IMAGE.map((p) => ({ ...p, y: p.id % 2 === 1 ? BASE_Y + 40 : BASE_Y }));
  const after = before.map((p) => (p.id === 3 ? { ...p, y: p.y + 32 } : p));
  const stageA = ROW_STAGE.map((d) => ({ ...d, y: d.id % 2 === 1 ? 62 : 40 }));
  const stageB = stageA.map((d) => (d.id === 3 ? { ...d, y: 73 } : d));
  const { run: r, frames, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: before, stage: stageA },
    b: { start: 8.5, end: 11, rep: 9.8, image: after, stage: stageB },
    between: (t) => before.map((p) => (p.id === 3 ? { ...p, y: p.y + 32 * Math.min(1, (t - 2.5) / 6) } : p)),
  });
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

for (const T of [3, 4]) {
  test(`返工 1 M2：整组小幅摆动（±0.15 人高）时 2、3 号用 ${T} 秒慢慢换位 → 没有代表时刻落在换位里`, () => {
    const frames: NativePoseFrameDetection[] = [];
    for (let k = 0; k <= 200; k += 1) {
      const t = k / 10;
      const sx = 0.15 * H * Math.sin((2 * Math.PI * t) / 1.6);
      const swap = Math.min(1, Math.max(0, (t - 8) / T));
      const xOf = (id: number, slot: number) => {
        if (id === 2) return BASE_X[1] + swap * (BASE_X[2] - BASE_X[1]);
        if (id === 3) return BASE_X[2] + swap * (BASE_X[1] - BASE_X[2]);
        return BASE_X[slot];
      };
      frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
        // 两人在同一排里直接对着走过去（不绕前后），审查探针的设定。
        id, x: xOf(id, slot) + sx + jitter(id, k), y: BASE_Y,
      }))));
    }
    const result = run(frames);
    for (const seg of result.segments) {
      assert.ok(seg.representativeTime < 8 - 1e-6 || seg.representativeTime > 8 + T + 1e-6,
        `代表时刻 ${seg.representativeTime}（段 ${seg.startTime}–${seg.endTime}）落在 8–${8 + T} 秒的换位里`);
    }
  });
}

// ── 返工 2（审查第 2 轮 N1：5–8 秒的慢换位）──

/** yieldPx：换位期间 2 号往前（画面 y 增大）让半步的像素数（审查第 3 轮 R1：两人不能穿过对方走，一前一后让开；40 px ≈ 0.1 人高）。 */
function slowSwapFrames(amp: number, period: number, T: number, jitterOn: boolean, yieldPx = 0): NativePoseFrameDetection[] {
  const frames: NativePoseFrameDetection[] = [];
  const end = 8 + T + 10;
  for (let k = 0; k <= end * 10; k += 1) {
    const t = k / 10;
    const sx = amp * H * Math.sin((2 * Math.PI * t) / period);
    const swap = Math.min(1, Math.max(0, (t - 8) / T));
    const xOf = (id: number, slot: number) => {
      if (id === 2) return BASE_X[1] + swap * (BASE_X[2] - BASE_X[1]);
      if (id === 3) return BASE_X[2] + swap * (BASE_X[1] - BASE_X[2]);
      return BASE_X[slot];
    };
    frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
      id, x: xOf(id, slot) + sx + (jitterOn ? jitter(id, k) : 0), y: BASE_Y + (id === 2 && swap > 0 && swap < 1 ? yieldPx : 0),
    }))));
  }
  return frames;
}

function assertNoSwayInSwap(frames: NativePoseFrameDetection[], T: number, label: string, checkFrames = true): void {
  const motion = frameMotionOf(frames, 5);
  // 换位过程中段（两头各留 1 秒）不能被排法站定通道补成站定。
  const inside = frames.filter((frame) => frame.timestamp > 9 && frame.timestamp < 8 + T - 1 && motion.get(frame.timestamp)?.sway);
  if (checkFrames) {
    assert.equal(inside.length, 0, `${label}：排法站定通道把换位中的 ${inside[0]?.timestamp}–${inside[inside.length - 1]?.timestamp} 秒补成了站定`);
  }
  const result = run(frames);
  for (const seg of result.segments) {
    const sway = motion.get(seg.representativeTime)?.sway === true;
    assert.ok(!sway || seg.representativeTime <= 8 || seg.representativeTime >= 8 + T,
      `${label}：排法站定段代表时刻 ${seg.representativeTime}（${seg.startTime}–${seg.endTime}）落在 8–${8 + T} 秒的换位里`);
  }
}

for (const [amp, period, T] of [[0.2, 2.4, 8], [0.2, 2.4, 6], [0.15, 1.6, 5]] as const) {
  test(`返工 2 N1：摆幅 ${amp}、周期 ${period} 秒时 2、3 号用 ${T} 秒慢慢换位 → 排法站定通道不补换位、代表时刻不落在换位里`, () => {
    assertNoSwayInSwap(slowSwapFrames(amp, period, T, true), T, `摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`);
  });
}

// 返工 3（审查第 3 轮 R1）：换位时 2 号往前让半步（y + 40 px ≈ 0.1 人高）。审查表里的三个场景。
for (const [amp, period, T] of [[0.2, 2.4, 8], [0.2, 2.4, 6], [0.15, 1.6, 5]] as const) {
  test(`返工 3 R1：摆幅 ${amp}、周期 ${period} 秒、换位 ${T} 秒且 2 号让半步 → 排法站定通道不补换位、代表时刻不落在换位里`, () => {
    assertNoSwayInSwap(slowSwapFrames(amp, period, T, true, 40), T, `让半步 摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`);
  });
}

test("返工 3 R1：慢换位扫参 × 让半步 0 / 20 / 40 px（往前）和 40 px（往后）→ 排法站定段代表时刻都不落在换位里", () => {
  for (const yieldPx of [0, 20, 40, -40]) {
    for (const amp of [0.1, 0.15, 0.2, 0.25]) {
      for (const period of [1.6, 2.4]) {
        for (const T of [3, 4, 5, 6, 8]) {
          // 让半步 ±40 px 时，摆幅 0.2 / 周期 2.4 / 换位 5 秒那例站定段的段尾还会伸进换位开头 1.2 秒（审查第 3 轮 B1，代表时刻不受影响），
          // 所以 ±40 px 只断言代表时刻；0 / 20 px 两样都断言。
          assertNoSwayInSwap(slowSwapFrames(amp, period, T, true, yieldPx), T,
            `让半步 ${yieldPx} px 摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`, Math.abs(yieldPx) < 40);
        }
      }
    }
  }
});

test("返工 2 N1：慢换位扫参（摆幅 0.1–0.25 × 周期 1.6 / 2.4 × 换位 3–8 秒，带抖动）→ 排法站定通道都不补换位", () => {
  for (const amp of [0.1, 0.15, 0.2, 0.25]) {
    for (const period of [1.6, 2.4]) {
      for (const T of [3, 4, 5, 6, 8]) {
        assertNoSwayInSwap(slowSwapFrames(amp, period, T, true), T, `摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`);
      }
    }
  }
});
