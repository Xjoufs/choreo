import assert from "node:assert/strict";
import test from "node:test";

import {
  MERGE_NEIGHBOUR_IMAGE_SHIFT_LIMIT,
  MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT,
  mergeSimilarNeighbours,
  neighbourMergeLocks,
} from "../src/cv/autoFormationAnalysis";
import type { FormationDancer } from "../src/types/formation";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  NativePoseFrameDetection,
} from "../src/types/nativePose";

const WIDTH = 1920;
const HEIGHT = 1080;

function makePoseFrame(
  timestamp: number,
  people: Array<{ id: number; x: number; y: number; h?: number; w?: number }>,
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: WIDTH, height: HEIGHT },
    detectionCandidates: people.map((p) => {
      const h = p.h ?? 400;
      const w = p.w ?? 120;
      return {
        confidence: 0.9,
        keypoints: [],
        bbox: { x1: p.x - w / 2, y1: p.y - h, x2: p.x + w / 2, y2: p.y },
        footPoint: { x: p.x, y: p.y },
      };
    }),
    persons: people.map((p) => {
      const h = p.h ?? 400;
      const w = p.w ?? 120;
      return {
        targetDancerId: p.id,
        trackId: `dancer-${p.id}`,
        trackingState: "tracked" as const,
        identityConfidence: 1,
        confidence: 0.9,
        keypoints: [],
        bbox: { x1: p.x - w / 2, y1: p.y - h, x2: p.x + w / 2, y2: p.y },
        footPoint: { x: p.x, y: p.y },
        needsReview: false,
      };
    }),
    needsReview: false,
  };
}

function makeTwoSegmentRun(options: {
  startA?: number;
  endA?: number;
  repA?: number;
  startB?: number;
  endB?: number;
  repB?: number;
  stageA: Array<{ id: number; x: number; y: number }>;
  stageB: Array<{ id: number; x: number; y: number }>;
  imageA: Array<{ id: number; x: number; y: number; h?: number }>;
  imageB: Array<{ id: number; x: number; y: number; h?: number }>;
  calmA?: number;
  calmB?: number;
}): {
  run: AutoFormationAnalysisRun;
  frames: NativePoseFrameDetection[];
  motion: Map<number, { hold: number | null; calmness: number }>;
  segA: AutoFormationSegment;
  segB: AutoFormationSegment;
} {
  const startA = options.startA ?? 0.0;
  const endA = options.endA ?? 2.5;
  const repA = options.repA ?? 1.2;
  const startB = options.startB ?? 3.5;
  const endB = options.endB ?? 6.0;
  const repB = options.repB ?? 4.8;
  const calmA = options.calmA ?? 0.02;
  const calmB = options.calmB ?? 0.08;

  const frames: NativePoseFrameDetection[] = [];
  const motion = new Map<number, { hold: number | null; calmness: number }>();
  const tsA: number[] = [];
  const tsB: number[] = [];

  for (let t10 = Math.round(startA * 10); t10 <= Math.round(endA * 10); t10 += 1) {
    const t = t10 / 10;
    tsA.push(t);
    frames.push(makePoseFrame(t, options.imageA));
    motion.set(t, { hold: 0, calmness: calmA });
  }
  for (let t10 = Math.round(startB * 10); t10 <= Math.round(endB * 10); t10 += 1) {
    const t = t10 / 10;
    tsB.push(t);
    frames.push(makePoseFrame(t, options.imageB));
    motion.set(t, { hold: 1, calmness: calmB });
  }

  const toDancers = (pts: Array<{ id: number; x: number; y: number }>): FormationDancer[] =>
    pts.map((p) => ({ id: p.id, name: String(p.id), x: p.x, y: p.y, trackingState: "tracked" }));

  const segA: AutoFormationSegment = {
    segmentId: "auto-segment-1",
    linkedFormationId: "auto-form-1",
    startTime: startA,
    endTime: endA,
    representativeTime: repA,
    holdSource: "core",
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: options.stageA.length,
    detectedPeople: options.stageA.length,
    sourceFrameTimestamps: tsA,
    positionFrameTimestamps: tsA.filter((t) => Math.abs(t - repA) <= 0.5 + 1e-6),
    dancers: toDancers(options.stageA),
  };
  const segB: AutoFormationSegment = {
    segmentId: "auto-segment-2",
    linkedFormationId: "auto-form-2",
    startTime: startB,
    endTime: endB,
    representativeTime: repB,
    holdSource: "core",
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: options.stageB.length,
    detectedPeople: options.stageB.length,
    sourceFrameTimestamps: tsB,
    positionFrameTimestamps: tsB.filter((t) => Math.abs(t - repB) <= 0.5 + 1e-6),
    dancers: toDancers(options.stageB),
  };

  const segments = [segA, segB];
  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    sampleFps: 10,
    expectedPeople: options.stageA.length,
    processedAt: "2026-11-29T00:00:00.000Z",
    applicationStatus: "preview",
    frames,
    segments,
    formations: segments.map((s, idx) => ({
      formationId: s.linkedFormationId,
      name: `Formation ${idx + 1}`,
      videoTime: s.representativeTime,
      dancers: s.dancers,
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: false,
    })),
    formationTransitions: [],
  };
  return { run, frames, motion, segA, segB };
}

test("Order E: uniform forward shift (~10 stage units, unchanged shape) merges with union span and winner positions (never averaged)", () => {
  const baseStage = [
    { id: 1, x: 32, y: 46 },
    { id: 2, x: 45, y: 35 },
    { id: 3, x: 55, y: 46 },
    { id: 4, x: 64, y: 35 },
    { id: 5, x: 75, y: 46 },
  ];
  const shiftedStage = baseStage.map((d) => ({ ...d, y: d.y + 10 }));
  const baseImage = [
    { id: 1, x: 420, y: 860, h: 330 },
    { id: 2, x: 680, y: 825, h: 310 },
    { id: 3, x: 960, y: 860, h: 330 },
    { id: 4, x: 1240, y: 825, h: 310 },
    { id: 5, x: 1500, y: 860, h: 330 },
  ];
  // 全体向前约 24 px（约 0.073 人高，乘 DEPTH_WEIGHT=5 后 0.365 > 0.25，旧逻辑被 image 与 stage 双锁拦下）。
  const shiftedImage = baseImage.map((d) => ({ ...d, y: d.y + 24 }));

  const { run, frames, motion, segA, segB } = makeTwoSegmentRun({
    stageA: baseStage,
    stageB: shiftedStage,
    imageA: baseImage,
    imageB: shiftedImage,
    calmA: 0.02,
    calmB: 0.08,
  });

  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.deepEqual(locks, [], `uniform ~10-unit forward shift should pass all locks, got ${JSON.stringify(locks)}`);

  const merged = mergeSimilarNeighbours(run, frames, { motion });
  assert.equal(merged.segments.length, 1, "translated adjacent holds should merge into 1 segment");
  const seg = merged.segments[0];
  assert.equal(seg.startTime, 0.0, "startTime must be union start");
  assert.equal(seg.endTime, 6.0, "endTime must be union end");
  assert.equal(seg.representativeTime, 1.2, "winner representativeTime must be preserved");
  // 站位取胜者段（segA），绝不把两段位置平均成 y=51 / y=40。
  assert.deepEqual(
    seg.dancers.map((d) => [d.id, d.x, d.y]),
    baseStage.map((d) => [d.id, d.x, d.y]),
  );
});

test("Order E: uniform sideways shift (~10 stage units, unchanged shape) also merges", () => {
  const baseStage = [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, x, y: 50 }));
  const shiftedStage = baseStage.map((d) => ({ ...d, x: d.x + 10 }));
  const baseImage = [350, 650, 950, 1250, 1550].map((x, i) => ({ id: i + 1, x, y: 860, h: 400 }));
  // 整体向右 192 px（0.48 人高 > 0.25，旧逻辑被 stage 与 image 双锁拦下）。
  const shiftedImage = baseImage.map((d) => ({ ...d, x: d.x + 192 }));

  const { run, frames, motion, segA, segB } = makeTwoSegmentRun({
    stageA: baseStage,
    stageB: shiftedStage,
    imageA: baseImage,
    imageB: shiftedImage,
  });

  assert.deepEqual(neighbourMergeLocks(segA, segB, frames), []);
  const merged = mergeSimilarNeighbours(run, frames, { motion });
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].startTime, 0.0);
  assert.equal(merged.segments[0].endTime, 6.0);
});

test("Order E: uniform translation exceeding shift limit does NOT merge", () => {
  const over = MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT + 3;
  const baseStage = [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, x, y: 35 }));
  const farStage = baseStage.map((d) => ({ ...d, y: d.y + over }));
  const baseImage = [400, 700, 1000, 1300, 1600].map((x, i) => ({ id: i + 1, x, y: 840, h: 350 }));
  const farImage = baseImage.map((d) => ({ ...d, y: d.y + 42 }));

  const { run, frames, motion, segA, segB } = makeTwoSegmentRun({
    stageA: baseStage,
    stageB: farStage,
    imageA: baseImage,
    imageB: farImage,
  });

  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.ok(
    locks.includes("stage"),
    `translation ${over} > ${MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT} must trigger stage lock, got ${JSON.stringify(locks)}`,
  );
  const merged = mergeSimilarNeighbours(run, frames, { motion });
  assert.equal(merged.segments.length, 2, "over-limit translation must remain 2 separate formations");

  // 画面侧整体平移超上限（> MERGE_NEIGHBOUR_IMAGE_SHIFT_LIMIT = 0.5）即使舞台平移在限内，也必须由 image 锁拦下。
  const hugeImgStage = baseStage.map((d) => ({ ...d, y: d.y + 8 }));
  const hugeImg = baseImage.map((d) => ({ ...d, y: d.y + 42 })); // 42/350 * 5 = 0.60 > 0.50
  const overImg = makeTwoSegmentRun({
    stageA: baseStage,
    stageB: hugeImgStage,
    imageA: baseImage,
    imageB: hugeImg,
  });
  const imgLocks = neighbourMergeLocks(overImg.segA, overImg.segB, overImg.frames);
  assert.ok(
    imgLocks.includes("image"),
    `image shift > ${MERGE_NEIGHBOUR_IMAGE_SHIFT_LIMIT} must trigger image lock, got ${JSON.stringify(imgLocks)}`,
  );
});

test("Order E: same order but expanded spacing (large residual after subtracting translation) does NOT merge", () => {
  // 紧凑一排 → 拉开成宽一排（顺便整体右移 +6），左右顺序仍是 1..5，但去平移后残差 mean=9.6 > 6.5、max=16 > 10。
  const compactStage = [36, 43, 50, 57, 64].map((x, i) => ({ id: i + 1, x, y: 50 }));
  const wideStage = [26, 41, 56, 71, 86].map((x, i) => ({ id: i + 1, x, y: 50 }));
  const compactImage = [720, 860, 1000, 1140, 1280].map((x, i) => ({ id: i + 1, x, y: 860, h: 400 }));
  const wideImage = [520, 820, 1120, 1420, 1720].map((x, i) => ({ id: i + 1, x, y: 860, h: 400 }));

  const { run, frames, motion, segA, segB } = makeTwoSegmentRun({
    stageA: compactStage,
    stageB: wideStage,
    imageA: compactImage,
    imageB: wideImage,
  });

  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.ok(locks.includes("stage"), `expanded row residual must trigger stage lock, got ${JSON.stringify(locks)}`);
  assert.ok(locks.includes("image"), `expanded row residual must trigger image lock, got ${JSON.stringify(locks)}`);
  assert.equal(mergeSimilarNeighbours(run, frames, { motion }).segments.length, 2);

  // 单人离队（其余 4 人不动，1 人往前走 12 单位）：中位数平移为 0，单人残差 12 > 10，绝不能被平移吸收。
  const oneWalkedStage = compactStage.map((d) => (d.id === 3 ? { ...d, y: d.y + 12 } : d));
  const oneWalkedImage = compactImage.map((d) => (d.id === 3 ? { ...d, y: d.y + 28 } : d));
  const outlier = makeTwoSegmentRun({
    stageA: compactStage,
    stageB: oneWalkedStage,
    imageA: compactImage,
    imageB: oneWalkedImage,
  });
  const outlierLocks = neighbourMergeLocks(outlier.segA, outlier.segB, outlier.frames);
  assert.ok(outlierLocks.includes("stage"), `single dancer moving 12 units must be blocked by stage lock, got ${JSON.stringify(outlierLocks)}`);
  assert.equal(mergeSimilarNeighbours(outlier.run, outlier.frames, { motion: outlier.motion }).segments.length, 2);
});

test("Order E: gap (>3s), order swap, and 1-row <-> multi-row locks are not relaxed under uniform translation", () => {
  const baseStage = [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, x, y: 45 }));
  const shiftedStage = baseStage.map((d) => ({ ...d, y: d.y + 10 }));
  const baseImage = [400, 700, 1000, 1300, 1600].map((x, i) => ({ id: i + 1, x, y: 840, h: 350 }));
  const shiftedImage = baseImage.map((d) => ({ ...d, y: d.y + 24 }));

  // 1) gap = 3.5s > 3s
  const bigGap = makeTwoSegmentRun({
    startA: 0, endA: 2.0, repA: 1.0,
    startB: 5.5, endB: 7.5, repB: 6.5,
    stageA: baseStage, stageB: shiftedStage,
    imageA: baseImage, imageB: shiftedImage,
  });
  assert.ok(neighbourMergeLocks(bigGap.segA, bigGap.segB, bigGap.frames).includes("gap"));

  // 2) 左右互换（2 号与 3 号交换位置）+ 整体前移
  const swappedStage = shiftedStage.map((d) => (d.id === 2 ? { ...d, x: 50 } : d.id === 3 ? { ...d, x: 35 } : d));
  const swappedImage = shiftedImage.map((d) => (d.id === 2 ? { ...d, x: 1000 } : d.id === 3 ? { ...d, x: 700 } : d));
  const swapped = makeTwoSegmentRun({
    stageA: baseStage, stageB: swappedStage,
    imageA: baseImage, imageB: swappedImage,
  });
  assert.ok(neighbourMergeLocks(swapped.segA, swapped.segB, swapped.frames).includes("order"));

  // 3) 一排 → 前 2 后 3 + 整体前移
  const twoThreeStage = shiftedStage.map((d) => ({ ...d, y: d.id === 1 || d.id === 5 ? 60 : 50 }));
  const twoThreeImage = shiftedImage.map((d) => ({ ...d, y: d.id === 1 || d.id === 5 ? 876 : 852 }));
  const rowChange = makeTwoSegmentRun({
    stageA: baseStage, stageB: twoThreeStage,
    imageA: baseImage, imageB: twoThreeImage,
  });
  assert.ok(neighbourMergeLocks(rowChange.segA, rowChange.segB, rowChange.frames).includes("rows"));
});
