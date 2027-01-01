import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAutoFormationAnalysisRun,
  mergeSimilarNeighbours,
  neighbourMergeLocks,
} from "../src/cv/autoFormationAnalysis";
import { regularizeFormation } from "../src/cv/formationShape";
import type { IdentityLabel } from "../src/cv/identity";
import { frameMotionOf } from "../src/cv/holdSegmentation";
import { buildAnchoredAnalysisRun, withRegularShapes } from "../src/cv/identityAnalysis";
import { swapInFormation, swapReviewReasons } from "../src/cv/runCorrections";
import type { VideoDetectionResult } from "../src/types/videoDetection";
import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import type { StageCalibration } from "../src/types";
import type { FormationDancer, FormationReviewReason } from "../src/types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, NativePoseFrameDetection } from "../src/types/nativePose";
import { computeReplayMetrics, type HoldSource } from "../tools/replay/metrics";

const WIDTH = 1920;
const HEIGHT = 1080;
const XS = [400, 700, 1000, 1300, 1600];

function makeDetection(
  seconds: number,
  fps: number,
  layout: (t: number) => Array<{ x: number; y: number; h?: number }>,
): VideoDetectionResult {
  const frames: VideoDetectionResult["frames"] = [];
  const total = Math.round(seconds * fps);
  for (let i = 0; i <= total; i += 1) {
    const t = Math.round((i / fps) * 1000) / 1000;
    frames.push({
      timestamp: t,
      detections: layout(t).map(({ x, y, h = 400 }) => ({
        bbox: { x1: x - 60, y1: y - h, x2: x + 60, y2: y },
        score: 0.9,
        footPoint: { x, y },
        hist: null,
        valid: null,
      })),
    });
  }
  return {
    source: "native",
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    detectionFps: fps,
    durationSeconds: seconds,
    imageSize: { width: WIDTH, height: HEIGHT },
    frames,
  };
}

function labelsAll(detection: VideoDetectionResult): IdentityLabel[] {
  return detection.frames.flatMap((frame, pos) =>
    frame.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
  );
}

function runAnchored(
  detection: VideoDetectionResult,
  expectedPeople: number,
  sampleFps: number,
  labels: IdentityLabel[] = labelsAll(detection),
  calibration: StageCalibration | null = null,
): AutoFormationAnalysisRun {
  return buildAnchoredAnalysisRun({
    detection,
    inputUri: "file:///review-c.mov",
    expectedPeople,
    labels,
    anchorTimes: [0],
    usableClicks: [expectedPeople],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: Array.from({ length: expectedPeople }, (_v, i) => ({
      x: (i + 1) / (expectedPeople + 1),
      y: 0.5,
    })),
    calibration,
    sampleFps,
  });
}

function makePoseFrame(
  timestamp: number,
  people: Array<{ id: number; x: number; y: number; h?: number; trackingState?: "tracked" | "lost" }>,
  extraCandidates: Array<{ x1: number; y1: number; x2: number; y2: number }> = [],
  imageSize = { width: WIDTH, height: HEIGHT },
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize,
    detectionCandidates: [
      ...people
        .filter((p) => p.trackingState !== "lost")
        .map((p) => {
          const h = p.h ?? 400;
          return {
            confidence: 0.9,
            keypoints: [],
            bbox: { x1: p.x - 60, y1: p.y - h, x2: p.x + 60, y2: p.y },
            footPoint: { x: p.x, y: p.y },
          };
        }),
      ...extraCandidates.map((bbox) => ({
        confidence: 0.9,
        keypoints: [],
        bbox,
        footPoint: { x: (bbox.x1 + bbox.x2) / 2, y: bbox.y2 },
      })),
    ],
    persons: people
      .filter((p) => p.trackingState !== "lost")
      .map((p) => {
        const h = p.h ?? 400;
        return {
          targetDancerId: p.id,
          trackId: `dancer-${p.id}`,
          trackingState: "tracked" as const,
          identityConfidence: 1,
          confidence: 0.9,
          keypoints: [],
          bbox: { x1: p.x - 60, y1: p.y - h, x2: p.x + 60, y2: p.y },
          footPoint: { x: p.x, y: p.y },
          needsReview: false,
        };
      }),
    needsReview: false,
  };
}

// ── C-01: 非整数 Hz 原地律动（0.75 Hz、1.5 Hz @ 10 fps）不被 1 秒弦长打断或误杀 ──

test("C-01: 0.75 Hz and 1.5 Hz in-place bouncing at 10 fps keep one formation instead of being shattered by 1s chord aliasing", () => {
  for (const freq of [0.75, 1.5]) {
    // 振幅 0.12 人高（48 px @ 400 px 人高）：t-0.5 与 t+0.5 反相，1 秒弦长净速可达 0.24 > 0.15。
    const detection = makeDetection(6, 10, (t) => {
      const phase = Math.sin(2 * Math.PI * freq * t);
      return XS.map((x, i) => ({ x: x + 48 * phase, y: 860 + (i % 2 ? 6 : -6) * phase }));
    });
    const run = runAnchored(detection, 5, 10);
    assert.equal(run.formations.length, 1, `freq=${freq} Hz should produce 1 formation, got ${run.formations.length}`);
    assert.ok(
      run.segments[0].startTime <= 0.5 && run.segments[0].endTime >= 5.5,
      `freq=${freq} Hz span=${run.segments[0].startTime}-${run.segments[0].endTime}`,
    );
  }
  // 持续匀速横移（0.20 人高/秒）仍然不能被宽松段误放行。
  const slowDrift = makeDetection(6, 10, (t) => XS.map((x) => ({ x: x - 100 + t * 80, y: 860 })));
  assert.equal(runAnchored(slowDrift, 5, 10).formations.length, 0);
});

// ── C-02: 1 帧/秒分支半窗净速上限为 SAME_FORMATION_DISTANCE / step ──

test("C-02: 1 fps 3-frame hold with 0.18-height frame jitter between walks is preserved", () => {
  // 1 fps：0s 走入位，1–3s 定格 2 秒但相邻帧框底抖动 72 px（0.18 人高，介于 0.15 与 0.22 之间），4–6s 走开。
  const detection = makeDetection(6, 1, (t) => {
    const step = Math.round(t);
    const dx = step === 0 ? -240 : step === 1 ? -36 : step === 2 ? 36 : step === 3 ? -36 : (step - 3) * 200;
    return XS.map((x) => ({ x: x + dx, y: 860 }));
  });
  const run = runAnchored(detection, 5, 1);
  assert.equal(run.formations.length, 1, `1 fps 2s hold with 0.18 jitter should stay, got ${run.formations.length}`);
  assert.deepEqual([run.segments[0].startTime, run.segments[0].endTime], [1, 3]);
});

// ── C-03: 单框纵队只排除出现最多的 1 位领头舞者（holdSegmentation + metrics.ts） ──

test("C-03: 4-dancer single-box stack with brief ID flicker across 3 IDs still counts midline emergence in holdSegmentation and metrics", () => {
  // 4 人舞：2.0–3.0s 只有 1 个框在中线 x=1000，主编号为 1 号（9 帧），但第 2.4s 闪成 2 号、第 2.7s 闪成 3 号。
  // 前后 2 秒内 2、3、4 号都沿中线（x=1000±50）出现。
  const detection = makeDetection(6, 10, (t) => {
    if (t >= 2.0 && t <= 3.0) return [{ x: 1000, y: 860 }];
    const spread = t < 2.0 ? Math.max(0, (2.0 - t) / 1.5) : Math.max(0, (t - 3.0) / 1.5);
    return [-1.5, -0.5, 0.5, 1.5].map((k, i) => ({
      x: 1000 + k * 250 * Math.min(1, spread),
      y: 860 - i * 4,
    }));
  });
  const labels: IdentityLabel[] = detection.frames.flatMap((frame, pos) => {
    if (frame.timestamp >= 2.0 && frame.timestamp <= 3.0) {
      const dancer = Math.abs(frame.timestamp - 2.4) < 0.02
        ? 2
        : Math.abs(frame.timestamp - 2.7) < 0.02
          ? 3
          : 1;
      return [{ pos, det: 0, dancer, source: "appearance" as const }];
    }
    return frame.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const }));
  });
  const run = runAnchored(detection, 4, 10, labels);
  const stackSeg = run.segments.find((s) => s.stacked);
  assert.ok(stackSeg, "single-box stack with mode ID 1 and 3 emerging dancers must be kept");

  // 直接用纯单框 NativePoseFrameDetection（无 NEIGHBOUR_SECONDS 补帧）验证 holdSegmentation 本身也只排除众数 ID 1。
  const directFrames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 60; i += 1) {
    const t = i / 10;
    if (t >= 2.0 && t <= 3.0) {
      const id = Math.abs(t - 2.4) < 0.02 ? 2 : Math.abs(t - 2.7) < 0.02 ? 3 : 1;
      directFrames.push(makePoseFrame(t, [{ id, x: 1000, y: 860 }]));
    } else {
      const spread = t < 2.0 ? Math.max(0, (2.0 - t) / 1.5) : Math.max(0, (t - 3.0) / 1.5);
      directFrames.push(
        makePoseFrame(
          t,
          [-1.5, -0.5, 0.5, 1.5].map((k, idx) => ({
            id: idx + 1,
            x: 1000 + k * 250 * Math.min(1, spread),
            y: 860 - idx * 4,
          })),
        ),
      );
    }
  }
  const directMotion = frameMotionOf(directFrames, 4);
  const stackTimes = [...directMotion.entries()].filter(([, m]) => m.stack).map(([ts]) => ts);
  assert.ok(stackTimes.length >= 6, `direct single-box stack frames should be marked stack, got ${stackTimes.length}`);

  const holdSources = new Map<string, HoldSource>(
    run.segments.map((s) => [s.linkedFormationId, s.holdSource ?? (s.stacked ? "stack" : "core")]),
  );
  const metrics = computeReplayMetrics({
    frames: directFrames,
    rawRun: run,
    regularizedRun: run,
    holdSources,
  });
  assert.equal(metrics.fakeStacks, 0, "metrics.ts must match holdSegmentation and not flag mode-ID single-box stack as fake");
});

// ── C-04: 合并相邻段选 winner 时，同来源先避开有 reviewReasons / needsReview 的段 ──

test("C-04: mergeSimilarNeighbours prefers clean segment over slightly calmer segment with reviewReasons", () => {
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 70; i += 1) {
    const t = Math.round(i * 10) / 100;
    // 0–2.5s 段 1（干净，微小抖动），3.5–6.0s 段 2（更静但带 reviewReasons）。
    const jitter = t <= 2.5 ? ((i % 2) ? 2 : -2) : 0;
    frames.push(makePoseFrame(t, XS.map((x, idx) => ({ id: idx + 1, x: x + jitter, y: 860 }))));
  }
  const baseDancers: FormationDancer[] = [20, 35, 50, 65, 80].map((x, idx) => ({
    id: idx + 1,
    name: String(idx + 1),
    x,
    y: 50,
    trackingState: "tracked",
  }));
  const noisyDancers = baseDancers.map((d) => (d.id === 2 ? { ...d, x: 38, depthUncertain: true } : d));
  const seg1: AutoFormationSegment = {
    segmentId: "auto-segment-1",
    linkedFormationId: "auto-form-1",
    startTime: 0,
    endTime: 2.5,
    representativeTime: 1.2,
    holdSource: "core",
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: 5,
    detectedPeople: 5,
    sourceFrameTimestamps: frames.filter((f) => f.timestamp <= 2.5).map((f) => f.timestamp),
    positionFrameTimestamps: frames.filter((f) => f.timestamp >= 0.7 && f.timestamp <= 1.7).map((f) => f.timestamp),
    dancers: baseDancers,
  };
  const seg2: AutoFormationSegment = {
    segmentId: "auto-segment-2",
    linkedFormationId: "auto-form-2",
    startTime: 3.5,
    endTime: 6.0,
    representativeTime: 4.8,
    holdSource: "core",
    confidence: 0.9,
    lowConfidence: true,
    needsReview: true,
    reviewReasons: [{ kind: "occluded", dancerIds: [2] }],
    expectedPeople: 5,
    detectedPeople: 5,
    sourceFrameTimestamps: frames.filter((f) => f.timestamp >= 3.5 && f.timestamp <= 6.0).map((f) => f.timestamp),
    positionFrameTimestamps: frames.filter((f) => f.timestamp >= 4.3 && f.timestamp <= 5.3).map((f) => f.timestamp),
    dancers: noisyDancers,
  };
  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "test",
    sampleFps: 10,
    expectedPeople: 5,
    processedAt: "2026-11-29T00:00:00.000Z",
    applicationStatus: "preview",
    frames,
    segments: [seg1, seg2],
    formations: [seg1, seg2].map((s, idx) => ({
      formationId: s.linkedFormationId,
      name: `Formation ${idx + 1}`,
      videoTime: s.representativeTime,
      dancers: s.dancers,
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: s.needsReview,
      ...(s.reviewReasons ? { reviewReasons: s.reviewReasons } : {}),
    })),
    formationTransitions: [],
  };
  const motion = new Map(
    frames.map((f) => [f.timestamp, { hold: f.timestamp <= 2.5 ? 0 : 1, calmness: f.timestamp <= 2.5 ? 0.08 : 0.01 }]),
  );
  const merged = mergeSimilarNeighbours(run, frames, { motion });
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].representativeTime, 1.2, "clean segment must win over calmer anomalous segment");
  assert.equal(merged.segments[0].dancers[1].x, 35, "clean dancer position must be kept");
  // 审查第 2 轮 S8：待确认两段取或，原因也跟着合并（原来只留胜者的，合并后「需确认却没有原因」）。
  // 收尾 F4：败者的被挡（2 号）显示的这一刻（胜者）没有，记成 nearby（不指具体时刻、不降配准权重），不再原样记 occluded。
  assert.deepEqual(merged.segments[0].reviewReasons, [{ kind: "nearby", dancerIds: [2] }], "the loser's reason comes along with its needsReview");
  assert.deepEqual(merged.formations[0].reviewReasons, [{ kind: "nearby", dancerIds: [2] }]);
  assert.equal(merged.segments[0].needsReview, true, "merged needsReview remains OR of both segments");
});

// ── C-05: 连续合并 3 段以上时，stage / image / order / rows 也与组内首段比较 ──

test("C-05: chained small shifts across 4 segments are not collapsed into one formation", () => {
  // 4 段各隔 1.0s，每段全员右移 4.5 舞台单位（画面右移 70 px = 0.175 人高 <= 0.25），且后段 calmness 更小。
  // 相邻两两均过 5 道锁，但第 3 段相对首段位移 9.0 > 6.5，不得链式吞并。
  const spans = [
    { start: 0.0, end: 1.5, rep: 0.8, stageDx: 0, pxDx: 0, calm: 0.08 },
    { start: 2.5, end: 4.0, rep: 3.2, stageDx: 4.5, pxDx: 70, calm: 0.06 },
    { start: 5.0, end: 6.5, rep: 5.8, stageDx: 9.0, pxDx: 140, calm: 0.04 },
    { start: 7.5, end: 9.0, rep: 8.2, stageDx: 13.5, pxDx: 210, calm: 0.02 },
  ];
  const frames: NativePoseFrameDetection[] = [];
  const motion = new Map<number, { hold: number | null; calmness: number }>();
  const segments: AutoFormationSegment[] = [];
  spans.forEach((span, idx) => {
    const segTs: number[] = [];
    for (let t10 = Math.round(span.start * 10); t10 <= Math.round(span.end * 10); t10 += 1) {
      const t = t10 / 10;
      segTs.push(t);
      frames.push(makePoseFrame(t, XS.map((x, i) => ({ id: i + 1, x: x + span.pxDx, y: 860 }))));
      motion.set(t, { hold: idx, calmness: span.calm });
    }
    segments.push({
      segmentId: `auto-segment-${idx + 1}`,
      linkedFormationId: `auto-form-${idx + 1}`,
      startTime: span.start,
      endTime: span.end,
      representativeTime: span.rep,
      holdSource: "core",
      confidence: 0.9,
      lowConfidence: false,
      needsReview: false,
      expectedPeople: 5,
      detectedPeople: 5,
      sourceFrameTimestamps: segTs,
      positionFrameTimestamps: segTs,
      dancers: [20, 35, 50, 65, 80].map((x, i) => ({
        id: i + 1,
        name: String(i + 1),
        x: x + span.stageDx,
        y: 50,
        trackingState: "tracked",
      })),
    });
  });
  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "test",
    sampleFps: 10,
    expectedPeople: 5,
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
  const merged = mergeSimilarNeighbours(run, frames, { motion });
  assert.ok(
    merged.segments.length >= 2,
    `chained 13.5-unit drift across 4 segments must not collapse into 1 segment (got ${merged.segments.length})`,
  );
});

// ── C-06: 已校准低远机位上 mergeSimilarNeighbours 与 withRegularShapes 启用同一 groundDepth 条件 ──

test("C-06: calibrated low-and-far camera keeps row-structure lock consistent with withRegularShapes", () => {
  const W = 1280;
  const H = 720;
  const focal = 0.8 * W;
  const camH = 0.8;
  const personH = 1.65;
  const box = (xM: number, zM: number) => {
    const footX = W / 2 + (focal * xM) / zM;
    const footY = H / 2 + (focal * camH) / zM;
    const h = (focal * personH) / zM;
    return {
      bbox: { x1: footX - h * 0.18, y1: footY - h, x2: footX + h * 0.18, y2: footY },
      score: 0.9,
      footPoint: { x: footX, y: footY },
      hist: null,
      valid: null,
    };
  };
  // 0–3s 远处一排（z=12m），3–4.5s 快步摆动，4.5–8s 前 3 后 2（z=12 / 12.64m，画面高差 < 0.035 人高，须靠 groundDepth 分两排）。
  // 同时给出 0–0.8s 镜头前后的若干深度变化无必要——groundPlane 在无深度变化时走 assumed 水平地平线仍可分出两排。
  const frames: VideoDetectionResult["frames"] = [];
  for (let i = 0; i <= 80; i += 1) {
    const t = i / 10;
    const k = t > 3 && t < 4.5 ? Math.sin((Math.PI * (t - 3)) / 1.5) : 0;
    const coords: Array<[number, number]> = t < 3.75
      ? [[-1.6, 12], [-0.8, 12], [0, 12], [0.8, 12], [1.6, 12]]
      : [[-1.6, 12], [-0.8, 12.64], [0, 12], [0.8, 12.64], [1.6, 12]];
    frames.push({
      timestamp: t,
      detections: coords.map(([x, z], idx) => box(x + (idx % 2 ? -0.9 : 0.9) * k, z)),
    });
  }
  const detection: VideoDetectionResult = {
    source: "native",
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    detectionFps: 10,
    durationSeconds: 8,
    imageSize: { width: W, height: H },
    frames,
  };
  const calibration: StageCalibration = {
    calibrated: true,
    corners: [{ x: 0, y: 360 }, { x: W, y: 360 }, { x: W, y: 600 }, { x: 0, y: 600 }],
    sourceSize: { width: W, height: H },
    targetRect: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
  };
  const run = runAnchored(detection, 5, 10, labelsAll(detection), calibration);
  assert.equal(run.segments.length, 2, `calibrated low-far row -> 3-2 must not merge (got ${run.segments.length})`);
  assert.deepEqual(run.formations.map((f) => f.shapeRows), [[5], [3, 2]]);
  const locks = neighbourMergeLocks(run.segments[0], run.segments[1], run.frames);
  assert.ok(locks.includes("rows"), `expected rows lock, got ${locks.join(",")}`);
});

// ── C-07: 站位窗口 lost 帧走同段补位；分排深度剔除被挡/蹲下样本 ──

test("C-07a: dancer who is lost throughout positionFrames repairs from clean frames elsewhere in the same segment", () => {
  // 0.0s 全员在场（2 号在 x=1600，作为历史位置）；
  // 0.1–2.0s 段前半：2 号缺失（lost，沿用旧位置 x=1600），其余人极稳使 representativeTime 落在此处；
  // 2.1–4.0s 段后半：2 号清楚出现在 x=650，但 3 号缺失（整段没有全员同框帧，basePool = group）。
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 40; i += 1) {
    const t = i / 10;
    if (i === 0) {
      frames.push(makePoseFrame(t, [
        { id: 1, x: 400, y: 860 },
        { id: 2, x: 1600, y: 860 },
        { id: 3, x: 1000, y: 860 },
        { id: 4, x: 1300, y: 860 },
        { id: 5, x: 1750, y: 860 },
      ]));
    } else if (t <= 2.0) {
      frames.push(makePoseFrame(t, [
        { id: 1, x: 400, y: 860 },
        { id: 3, x: 1000, y: 860 },
        { id: 4, x: 1300, y: 860 },
        { id: 5, x: 1750, y: 860 },
      ]));
    } else {
      frames.push(makePoseFrame(t, [
        { id: 1, x: 400, y: 860 },
        { id: 2, x: 650, y: 860 },
        { id: 4, x: 1300, y: 860 },
        { id: 5, x: 1750, y: 860 },
      ]));
    }
  }
  const run = buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: 5,
    sampleFps: 10,
    maxFormations: 10,
    minStableSeconds: 1.5,
    calibration: null,
    platform: "ios",
    model: "test",
    engine: "coreml",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    maxHeldDancers: 1,
    clampToStage: true,
    frameMotion: (timestamp) => ({
      hold: timestamp >= 0.1 ? 0 : null,
      calmness: Math.abs(timestamp - 1.0) < 0.05 ? 0.01 : 0.2,
      standing: true,
    }),
  });
  assert.equal(run.segments.length, 1);
  const d1 = run.segments[0].dancers.find((d) => d.id === 1)!;
  const d2 = run.segments[0].dancers.find((d) => d.id === 2)!;
  const d3 = run.segments[0].dancers.find((d) => d.id === 3)!;
  assert.equal(d2.trackingState, "tracked", "dancer 2 should be repaired from clean frames later in the segment");
  assert.ok(d2.x > d1.x && d2.x < d3.x, `dancer 2 should be between d1 (${d1.x}) and d3 (${d3.x}), got ${d2.x}`);
});

test("C-07b: relativeDepths / groundDepths exclude occluded frames in positionFrames so clean minority frames decide rows", () => {
  // 5 人前 1 后 4：1 号真实站在前排（y=920），2–5 号在后排（y=860）。
  // 在代表时刻窗口的 11 帧里，有 7 帧 1 号被前景框挡住且框底偏到后排 y=860，其余 4 帧 1 号干净且 y=920。
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 30; i += 1) {
    const t = i / 10;
    // 代表时刻在 t=1.5s，窗口 [1.0, 2.0] 共 11 帧；让 1.2–1.8s（7 帧）1 号被挡且 y2=860，其余帧干净 y2=920。
    const occluded = t >= 1.2 - 1e-6 && t <= 1.8 + 1e-6;
    const oneY = occluded ? 860 : 920;
    const people = [
      { id: 1, x: 1000, y: oneY },
      { id: 2, x: 400, y: 860 },
      { id: 3, x: 750, y: 860 },
      { id: 4, x: 1250, y: 860 },
      { id: 5, x: 1600, y: 860 },
    ];
    const extra = occluded
      ? [{ x1: 935, y1: 470, x2: 1065, y2: 880 }]
      : [];
    frames.push(makePoseFrame(t, people, extra));
  }
  const raw = buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: 5,
    sampleFps: 10,
    maxFormations: 10,
    minStableSeconds: 1.5,
    calibration: null,
    platform: "ios",
    model: "test",
    engine: "coreml",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    maxHeldDancers: 1,
    clampToStage: true,
    frameMotion: (timestamp) => ({
      hold: 0,
      calmness: Math.abs(timestamp - 1.5) < 0.05 ? 0.01 : 0.2,
      standing: true,
    }),
  });
  const reg = withRegularShapes(raw, undefined, null);
  assert.equal(reg.formations.length, 1);
  assert.deepEqual(reg.formations[0].shapeRows, [1, 4], `occluded frames must not flatten front-1 back-4 into a single row; got ${JSON.stringify(reg.formations[0].shapeRows)}`);
});

// ── C-08: 前 1 人蹲跪 + 后 4 人一排不被强拉进同一排；同段补好的舞者不标 uncertain ──

test("C-08a: regularizeFormation does not pull a non-lost uncertain dancer more than REGULARIZE_SHIFT_LIMIT into another row", () => {
  const points: FormationDancer[] = [
    { id: 1, name: "1", x: 50, y: 70, trackingState: "tracked" },
    { id: 2, name: "2", x: 20, y: 35, trackingState: "tracked" },
    { id: 3, name: "3", x: 40, y: 35, trackingState: "tracked" },
    { id: 4, name: "4", x: 60, y: 35, trackingState: "tracked" },
    { id: 5, name: "5", x: 80, y: 35, trackingState: "tracked" },
  ];
  const out = regularizeFormation(points, (p) => p.id === 1);
  // 2026-11-30 改（原：不确定的人会被拉 35 格 → 退回自由队形，1 号 y 保持 70）：新规格不确定的人只降权、占一个槽位，
  // 吸附成前 1 后 4，1 号仍在前排（不被拉进后排）。
  assert.deepEqual(out.rows, [1, 4]);
  const one = out.points.find((p) => p.id === 1)!;
  assert.ok(out.points.every((p) => p.id === 1 || p.y < one.y), "front crouched dancer must stay in front");
});

test("C-08b: front 1 crouched solo + back 4 standing row keeps the front dancer in front (end-to-end)", () => {
  // 0–2s 全员直立建立参考身高 400；2–3s 走位；3–6s 1 号在前排（y=960）静止蹲跪（h=220），2–5 号在后排（y=760）站成一排。
  const detection = makeDetection(6, 10, (t) => {
    if (t < 2.0) {
      return XS.map((x) => ({ x, y: 860, h: 400 }));
    }
    const k = Math.min(1, (t - 2.0) / 1.0);
    const targets = [
      { x: 1000, y: 960, h: 220 },
      { x: 400, y: 760, h: 400 },
      { x: 800, y: 760, h: 400 },
      { x: 1200, y: 760, h: 400 },
      { x: 1600, y: 760, h: 400 },
    ];
    return targets.map((dst, i) => ({
      x: XS[i] + (dst.x - XS[i]) * k,
      y: 860 + (dst.y - 860) * k,
      h: t >= 3.0 ? dst.h : 400,
    }));
  });
  const run = runAnchored(detection, 5, 10);
  const soloForm = run.formations.find((f) => f.videoTime >= 3.0);
  assert.ok(soloForm, "must detect the front-1 crouch + back-4 hold");
  const d1 = soloForm!.dancers.find((d) => d.id === 1)!;
  const backY = soloForm!.dancers.filter((d) => d.id !== 1).reduce((s, d) => s + d.y, 0) / 4;
  assert.notEqual(soloForm!.shape, "row", "front-1 crouched + back-4 standing must never be flattened into one row");
  assert.ok(d1.y - backY > 10, `front crouched dancer (y=${d1.y}) must remain well in front of back row (y=${backY})`);
});

test("C-08c: dancer repaired from clean frames elsewhere in segment is not marked uncertain and keeps their own row", () => {
  // 0–5s 站定：1 号在前排（y=940），2–5 号在后排（y=800）。
  // 0–3.2s 1 号被前景框挡住，3.3–5.0s 1 号干净露面；代表时刻落在 1.5s 附近，因此 1 号走同段干净帧补位（非整段兜底）。
  const detection = makeDetection(5, 10, (t) => {
    const jitter = t >= 3.3 ? ((Math.round(t * 10) % 2) ? 14 : -14) : 0;
    return [
      { x: 1000, y: 940 },
      { x: 400, y: 800 },
      { x: 800, y: 800 },
      { x: 1200, y: 800 },
      { x: 1600 + jitter, y: 800 },
    ];
  });
  detection.frames.forEach((f) => {
    if (f.timestamp <= 3.2 + 1e-6) {
      const one = f.detections[0];
      f.detections.push({
        bbox: { x1: one.bbox.x1 - 5, y1: one.bbox.y1 + 10, x2: one.bbox.x2 + 5, y2: one.bbox.y2 + 20 },
        score: 0.9,
        footPoint: { x: one.footPoint.x, y: one.bbox.y2 + 20 },
        hist: null,
        valid: null,
      });
    }
  });
  const labels: IdentityLabel[] = detection.frames.flatMap((_f, pos) =>
    [0, 1, 2, 3, 4].map((det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
  );
  const run = runAnchored(detection, 5, 10, labels);
  assert.equal(run.formations.length, 1);
  assert.deepEqual(run.formations[0].shapeRows, [1, 4], "repaired front dancer should participate in shape fitting as front 1 back 4");
  const occ = run.formations[0].reviewReasons?.find((r) => r.kind === "occluded");
  assert.ok(occ && occ.dancerIds.includes(1));
  assert.equal(occ?.whole, undefined, "repaired dancer should not be flagged as whole-segment fallback");
});

// ── C-09: swapInFormation 同步互换 reviewReasons[].dancerIds（及 wholeDancerIds） ──

test("C-09: swapInFormation and swapReviewReasons swap dancerIds and wholeDancerIds cleanly", () => {
  const detection = makeDetection(4, 10, () => XS.map((x) => ({ x, y: 860 })));
  const run = runAnchored(detection, 5, 10);
  const id = run.formations[0].formationId;
  const reasons: FormationReviewReason[] = [
    { kind: "occluded", dancerIds: [2, 4], whole: true, wholeDancerIds: [2] },
    { kind: "posture", dancerIds: [1] },
  ];
  const tagged: AutoFormationAnalysisRun = {
    ...run,
    formations: run.formations.map((f) => ({ ...f, needsReview: true, reviewReasons: reasons })),
    segments: run.segments.map((s) => ({ ...s, needsReview: true, reviewReasons: reasons })),
  };
  const swapped = swapInFormation(tagged, id, 1, 2);
  assert.deepEqual(swapped.formations[0].reviewReasons, [
    { kind: "occluded", dancerIds: [1, 4], whole: true, wholeDancerIds: [1] },
    { kind: "posture", dancerIds: [2] },
  ]);
  assert.deepEqual(swapped.segments[0].reviewReasons, swapped.formations[0].reviewReasons);
  assert.equal(swapReviewReasons(reasons, 3, 5), reasons, "swapping unrelated ids keeps reference unchanged");
  assert.equal(swapReviewReasons(reasons, 2, 2), reasons, "same-id swap is a no-op");
});

// ── C-10: 读盘清洗已确认项、按 kind 去重合并、清洗 positionFrameTimestamps 与 holdSource ──

test("C-10: importProjectJSON drops reviewReasons when confirmed, deduplicates by kind, and sanitizes positionFrameTimestamps and holdSource", () => {
  const raw = JSON.stringify({
    version: "0.1.0",
    project: { title: "Sanitize C-10", bpm: 120, timeSignature: "4/4", dancerCount: 5 },
    formations: [
      {
        formationId: "f-confirmed",
        name: "队形 1",
        videoTime: 1,
        dancers: [{ id: 1, name: "1", x: 50, y: 50 }],
        isAIGenerated: true,
        isManuallyEdited: false,
        needsReview: false,
        reviewReasons: [{ kind: "occluded", dancerIds: [1] }],
      },
      {
        formationId: "f-dup",
        name: "队形 2",
        videoTime: 3,
        dancers: [{ id: 1, name: "1", x: 50, y: 50 }],
        isAIGenerated: true,
        isManuallyEdited: false,
        needsReview: true,
        reviewReasons: [
          { kind: "occluded", dancerIds: [3, 1] },
          { kind: "occluded", dancerIds: [2, 1] },
          { kind: "posture", dancerIds: [4] },
          { kind: "posture", dancerIds: [2] },
        ],
      },
    ],
    autoAnalysis: {
      engine: "coreml",
      platform: "ios",
      model: "pose-960-coreml",
      sampleFps: 10,
      expectedPeople: 5,
      processedAt: "2026-11-29T00:00:00.000Z",
      applicationStatus: "applied",
      frames: [],
      segments: [
        {
          segmentId: "auto-segment-1",
          linkedFormationId: "f-confirmed",
          startTime: 0,
          endTime: 2,
          representativeTime: 1,
          confidence: 0.9,
          lowConfidence: false,
          needsReview: false,
          reviewReasons: [{ kind: "posture", dancerIds: [2] }],
          positionFrameTimestamps: "corrupted-string",
          holdSource: "invalid-source",
          expectedPeople: 5,
          detectedPeople: 5,
          sourceFrameTimestamps: [0, 1, 2],
          dancers: [{ id: 1, name: "1", x: 50, y: 50 }],
        },
        {
          segmentId: "auto-segment-2",
          linkedFormationId: "f-dup",
          startTime: 2.5,
          endTime: 4,
          representativeTime: 3,
          confidence: 0.9,
          lowConfidence: false,
          needsReview: true,
          reviewReasons: [
            { kind: "occluded", dancerIds: [3] },
            { kind: "occluded", dancerIds: [1] },
          ],
          positionFrameTimestamps: [2.8, null, "bad", 3.0, Number.POSITIVE_INFINITY],
          holdSource: "loose",
          expectedPeople: 5,
          detectedPeople: 5,
          sourceFrameTimestamps: [2.5, 3, 4],
          dancers: [{ id: 1, name: "1", x: 50, y: 50 }],
        },
      ],
      formations: [],
      formationTransitions: [],
    },
  });
  const parsed = importProjectJSON(raw);
  assert.ok(parsed);
  assert.equal(parsed.formations[0].reviewReasons, undefined, "confirmed formation must strip reviewReasons");
  assert.deepEqual(parsed.formations[1].reviewReasons, [
    { kind: "occluded", dancerIds: [1, 2, 3] },
    { kind: "posture", dancerIds: [2, 4] },
  ]);
  const seg1 = parsed.autoAnalysis!.segments[0];
  const seg2 = parsed.autoAnalysis!.segments[1];
  assert.equal(seg1.reviewReasons, undefined, "confirmed segment must strip reviewReasons");
  assert.equal(seg1.positionFrameTimestamps, undefined, "non-array positionFrameTimestamps must be stripped");
  assert.equal(seg1.holdSource, undefined, "invalid holdSource must be stripped");
  assert.deepEqual(seg2.reviewReasons, [{ kind: "occluded", dancerIds: [1, 3] }]);
  assert.deepEqual(seg2.positionFrameTimestamps, [2.8, 3.0]);
  assert.equal(seg2.holdSource, "loose");
  const snapshot = JSON.parse(raw);
  const [wrong, valid] = snapshot.autoAnalysis.segments;
  wrong.holdSource = valid.holdSource = "pose";
  wrong.startTime = wrong.endTime = wrong.representativeTime;
  valid.startTime = 2.8;
  valid.endTime = 3.1;
  valid.sourceFrameTimestamps = [2.7,2.8,2.9,3,3.1,3.2];
  valid.positionFrameTimestamps = [3];
  valid.reviewReasons = [{ kind: "posture", dancerIds: [2, 3] }];
  const saved = importProjectJSON(JSON.stringify(snapshot));
  assert.ok(saved?.autoAnalysis);
  assert.equal(saved.autoAnalysis.segments[0].holdSource, undefined);
  assert.equal(saved.autoAnalysis.segments[1].holdSource, "pose");
  assert.deepEqual(saved.autoAnalysis.segments[1].reviewReasons, valid.reviewReasons);
});

// ── C-12: FormationReviewReason.whole / wholeDancerIds 区分整段兜底与相邻补位，存读盘保留 ──

test("C-12: reviewReasons marks whole and wholeDancerIds per dancer and persists across save/reopen", () => {
  // 0–5s 一排：2 号整段（0–5s）被挡（整段兜底）；3 号仅在 0–3.2s 被挡、3.3–5.0s 干净（同段补位）。
  // 5 号在 3.3–5.0s 微抖使代表时刻落在 1.5s 左右。
  const detection = makeDetection(5, 10, (t) => {
    const jitter = t >= 3.3 ? ((Math.round(t * 10) % 2) ? 14 : -14) : 0;
    return XS.map((x, i) => ({ x: i === 4 ? x + jitter : x, y: 860 }));
  });
  detection.frames.forEach((f) => {
    const two = f.detections[1];
    f.detections.push({
      bbox: { x1: two.bbox.x1 - 5, y1: two.bbox.y1 + 10, x2: two.bbox.x2 + 5, y2: two.bbox.y2 + 20 },
      score: 0.9,
      footPoint: { x: two.footPoint.x, y: two.bbox.y2 + 20 },
      hist: null,
      valid: null,
    });
    if (f.timestamp <= 3.2 + 1e-6) {
      const three = f.detections[2];
      f.detections.push({
        bbox: { x1: three.bbox.x1 - 5, y1: three.bbox.y1 + 10, x2: three.bbox.x2 + 5, y2: three.bbox.y2 + 20 },
        score: 0.9,
        footPoint: { x: three.footPoint.x, y: three.bbox.y2 + 20 },
        hist: null,
        valid: null,
      });
    }
  });
  const labels: IdentityLabel[] = detection.frames.flatMap((_f, pos) =>
    [0, 1, 2, 3, 4].map((det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
  );
  const run = runAnchored(detection, 5, 10, labels);
  assert.equal(run.formations.length, 1);
  const occ = run.formations[0].reviewReasons?.find((r) => r.kind === "occluded");
  assert.deepEqual(occ, {
    kind: "occluded",
    dancerIds: [2, 3],
    whole: true,
    wholeDancerIds: [2],
  });

  // 存盘 / 读盘保留 whole 与 wholeDancerIds。
  const state = {
    choreography: {
      title: "C-12", bpm: 120, timeSignature: "4/4", dancers: [], beatMarkers: [], waveform: [],
      formations: run.formations,
    },
    confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, videoInfo: null, calibration: null,
    autoAnalysis: { ...run, applicationStatus: "applied" as const },
    analysisPreview: run,
    reviewSource: "preview",
    formationTransitions: [],
  } as never;
  const editor = {
    beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1,
  } as never;
  const reopened = importProjectJSON(exportProjectJSON(state, editor));
  assert.ok(reopened);
  assert.deepEqual(reopened.formations[0].reviewReasons, [
    { kind: "occluded", dancerIds: [2, 3], whole: true, wholeDancerIds: [2] },
  ]);
  assert.deepEqual(reopened.autoAnalysis?.segments[0].reviewReasons, reopened.formations[0].reviewReasons);
});
