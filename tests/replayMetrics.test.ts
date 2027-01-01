import assert from "node:assert/strict";
import test from "node:test";

import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../src/types/nativePose";
import {
  computeFrameWindowSpeedsPx,
  computeReplayMetrics,
  formatReplayComparisonTable,
  type HoldSource,
  type ReplayReport,
} from "../tools/replay/metrics";

function makeFrame(
  timestamp: number,
  people: Array<{ id: number; x: number; y: number; height?: number }>,
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1280, height: 720 },
    detectionCandidates: people.map((p) => {
      const h = p.height ?? 300;
      return {
        confidence: 0.9,
        keypoints: [],
        bbox: { x1: p.x - 40, y1: p.y - h, x2: p.x + 40, y2: p.y },
        footPoint: { x: p.x, y: p.y },
      };
    }),
    persons: people.map((p) => {
      const h = p.height ?? 300;
      return {
        targetDancerId: p.id,
        trackId: `dancer-${p.id}`,
        trackingState: "tracked" as const,
        identityConfidence: 1,
        confidence: 0.9,
        keypoints: [],
        bbox: { x1: p.x - 40, y1: p.y - h, x2: p.x + 40, y2: p.y },
        footPoint: { x: p.x, y: p.y },
        needsReview: false,
      };
    }),
    needsReview: false,
  };
}

function makeRun(
  frames: NativePoseFrameDetection[],
  segments: AutoFormationAnalysisRun["segments"],
  shapes: Array<AutoFormationAnalysisRun["formations"][number]["shape"]>,
): AutoFormationAnalysisRun {
  return {
    engine: "coreml",
    platform: "ios",
    model: "test",
    sampleFps: 10,
    expectedPeople: 2,
    processedAt: "2026-11-29T00:00:00.000Z",
    applicationStatus: "preview",
    frames,
    segments,
    formations: segments.map((seg, idx) => ({
      formationId: seg.linkedFormationId,
      name: `队形 ${idx + 1}`,
      videoTime: seg.representativeTime,
      dancers: seg.dancers,
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: seg.needsReview,
      shape: shapes[idx],
    })),
    formationTransitions: [],
  };
}

test("replay metrics compute tightGaps, fastRepresentativeRatio, positionDrift, duplicateNeighbours, fakeStacks, regularizeShift and postureHealth", () => {
  // 0.0-1.9s: standing still; 2.0-3.9s: moving fast (20px/frame) and crouched (h=180 vs ref 300 => 0.6);
  // 4.0-4.9s: single-box stack.
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i < 50; i += 1) {
    const t = Math.round(i * 10) / 100;
    if (i < 20) {
      frames.push(makeFrame(t, [
        { id: 1, x: 300, y: 600, height: 300 },
        { id: 2, x: 700, y: 600, height: 300 },
      ]));
    } else if (i < 40) {
      const shift = (i - 20) * 20;
      frames.push(makeFrame(t, [
        { id: 1, x: 300 + shift, y: 600, height: 180 },
        { id: 2, x: 700 + shift, y: 600, height: 180 },
      ]));
    } else {
      frames.push(makeFrame(t, [{ id: 1, x: 600, y: 600, height: 300 }]));
    }
  }

  const seg1 = {
    segmentId: "auto-segment-1",
    linkedFormationId: "auto-form-1",
    startTime: 0,
    endTime: 1.9,
    representativeTime: 1.0,
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: 2,
    detectedPeople: 2,
    sourceFrameTimestamps: frames.slice(0, 20).map((f) => f.timestamp),
    dancers: [
      { id: 1, name: "1", x: 30, y: 50 },
      { id: 2, name: "2", x: 70, y: 50 },
    ],
  };
  const seg2 = {
    segmentId: "auto-segment-2",
    linkedFormationId: "auto-form-2",
    startTime: 2.0, // gap = 0.1s <= 0.25s => tightGap
    endTime: 3.9,
    representativeTime: 2.0, // start of fast segment => mean footPoint across 2.0-3.9s drifts far from 2.0s
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: 2,
    detectedPeople: 2,
    sourceFrameTimestamps: frames.slice(20, 40).map((f) => f.timestamp),
    dancers: [
      { id: 1, name: "1", x: 32, y: 50 }, // within mean < 6.5 & max < 10 of seg1 => duplicate neighbour
      { id: 2, name: "2", x: 72, y: 50 },
    ],
  };
  const seg3 = {
    segmentId: "auto-segment-3",
    linkedFormationId: "auto-form-3",
    startTime: 4.5, // gap = 0.6s > 0.25s
    endTime: 4.9,
    representativeTime: 4.7,
    confidence: 0.9,
    lowConfidence: true,
    needsReview: true,
    stacked: true,
    expectedPeople: 2,
    detectedPeople: 1,
    sourceFrameTimestamps: frames.slice(45, 50).map((f) => f.timestamp),
    dancers: [
      { id: 1, name: "1", x: 50, y: 56 },
      { id: 2, name: "2", x: 50, y: 44 },
    ],
  };

  const rawRun = makeRun(frames, [seg1, seg2, seg3], [undefined, undefined, undefined]);
  const regRun = makeRun(
    frames,
    [
      seg1,
      { ...seg2, dancers: [{ id: 1, name: "1", x: 32, y: 55 }, { id: 2, name: "2", x: 72, y: 55 }] },
      seg3,
    ],
    ["free", "row", "column"],
  );
  const holdSources = new Map<string, HoldSource>([
    ["auto-form-1", "core"],
    ["auto-form-2", "loose"],
    ["auto-form-3", "stack"],
  ]);

  const speeds = computeFrameWindowSpeedsPx(frames);
  assert.ok((speeds.get(1.0) ?? 99) < 1, "still segment has near-zero window speed");
  assert.ok((speeds.get(3.0) ?? 0) > 15, "fast segment has high window speed");

  const metrics = computeReplayMetrics({ frames, rawRun, regularizedRun: regRun, holdSources });
  assert.equal(metrics.formationCount, 3);
  assert.deepEqual(metrics.holdSourceCounts, { core: 1, loose: 1, stack: 1 });
  const stops = new Map(holdSources);
  stops.set(seg1.linkedFormationId, "motion");
  const revised = computeReplayMetrics({ frames, rawRun, regularizedRun: regRun, holdSources: stops });
  assert.deepEqual(revised.holdSourceCounts, { core: 0, loose: 1, stack: 1, motion: 1 });
  stops.set(seg1.linkedFormationId, "pose");
  const snapshot = computeReplayMetrics({ frames, rawRun, regularizedRun: regRun, holdSources: stops });
  assert.deepEqual(snapshot.holdSourceCounts, { core: 0, loose: 1, stack: 1, pose: 1 });
  assert.equal(metrics.tightGaps, 1);
  assert.equal(metrics.totalGaps, 2);
  assert.equal(metrics.duplicateNeighbours, 1);
  assert.equal(metrics.fakeStacks, 1);
  assert.equal(metrics.regularizeShift.maxDancerShift, 5);
  assert.equal(metrics.regularizeShift.freeCount, 1);
  assert.equal(metrics.representativePostureHealth.totalCount, 2);
  assert.equal(metrics.representativePostureHealth.healthyCount, 1, "seg1 upright (1.0), seg2 crouched (0.6)");
  assert.equal(metrics.representativePostureHealth.ratio, 0.5);
  assert.ok(metrics.positionDrift.maxSegmentMeanPx > 100, "seg2 mean foot drifts >100px from t=2.0");

  const report: ReplayReport = {
    inputPath: "sample.dance",
    expectedPeople: 2,
    sampleFps: 10,
    frameCount: frames.length,
    durationSeconds: 4.9,
    segments: [],
    metrics,
  };
  const table = formatReplayComparisonTable(report, report);
  assert.match(table, /tightGaps/);
  assert.match(table, /representativePostureHealth/);
});


test("fakeStacks counts only single-box stacks with no two dancers showing up along the midline within 2 s (new definition)", () => {
  // 5 人。2.0–2.9s 只见 1 号在中线 x=640，3.0s 起 2–5 号贴着中线（±50 px）走出来：真纵队，不算。
  // 6.0–6.9s 又只见 1 号，7.0s 起 2–5 号出现在两侧远处（离中线超过 0.6 × 人高）：假纵队，算 1 个。
  const wide = [100, 300, 980, 1180];
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i < 90; i += 1) {
    const t = Math.round(i * 10) / 100;
    const lone = (t >= 2 && t < 3) || (t >= 6 && t < 7);
    if (lone) {
      frames.push(makeFrame(t, [{ id: 1, x: 640, y: 600 }]));
    } else if (t >= 3 && t < 5) {
      frames.push(makeFrame(t, [1, 2, 3, 4, 5].map((id, k) => ({ id, x: 640 + (k - 2) * 25, y: 600 - k * 5 }))));
    } else {
      frames.push(makeFrame(t, [{ id: 1, x: 640, y: 600 }, ...wide.map((x, k) => ({ id: k + 2, x, y: 600 }))]));
    }
  }
  const stackSegment = (index: number, start: number, end: number) => ({
    segmentId: `auto-segment-${index}`,
    linkedFormationId: `auto-form-${index}`,
    startTime: start,
    endTime: end,
    representativeTime: start + 0.5,
    confidence: 0.9,
    lowConfidence: true,
    needsReview: true,
    stacked: true,
    holdSource: "stack" as const,
    expectedPeople: 5,
    detectedPeople: 1,
    sourceFrameTimestamps: frames.filter((f) => f.timestamp >= start && f.timestamp <= end).map((f) => f.timestamp),
    dancers: [1, 2, 3, 4, 5].map((id) => ({ id, name: String(id), x: 50, y: 30 + id * 10 })),
  });
  const run = { ...makeRun(frames, [stackSegment(1, 2, 2.9), stackSegment(2, 6, 6.9)], ["column", "column"]), expectedPeople: 5 };
  const holdSources = new Map<string, HoldSource>([["auto-form-1", "stack"], ["auto-form-2", "stack"]]);
  const metrics = computeReplayMetrics({ frames, rawRun: run, regularizedRun: run, holdSources });
  assert.equal(metrics.fakeStacks, 1);
});
