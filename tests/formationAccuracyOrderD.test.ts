import assert from "node:assert/strict";
import test from "node:test";

import { regularizeFormation, rowStructureOf } from "../src/cv/formationShape";
import type { IdentityLabel } from "../src/cv/identity";
import { referenceHeights } from "../src/cv/groupLayout";
import { frameMotionOf } from "../src/cv/holdSegmentation";
import { cleanDepthFramesForSegment, relativeDepths, stableBoxHeightDepths } from "../src/cv/segmentDepth";
import { buildAnchoredAnalysisRun, withRegularShapes } from "../src/cv/identityAnalysis";
import { mergeSimilarNeighbours, neighbourMergeLocks } from "../src/cv/neighbourMerge";
import type { VideoDetectionResult } from "../src/types/videoDetection";
import { normalizeReviewReasons } from "../src/services/storedAnalysisNormalization";
import type { FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, NativePoseFrameDetection } from "../src/types/nativePose";

const WIDTH = 1920;
const HEIGHT = 1080;
const XS = [400, 700, 1000, 1300, 1600];

function makeDetection(
  seconds: number,
  fps: number,
  layout: (t: number) => Array<{ x: number; y: number; h?: number; w?: number }>,
): VideoDetectionResult {
  const frames: VideoDetectionResult["frames"] = [];
  const total = Math.round(seconds * fps);
  for (let i = 0; i <= total; i += 1) {
    const t = Math.round((i / fps) * 1000) / 1000;
    frames.push({
      timestamp: t,
      detections: layout(t).map(({ x, y, h = 400, w = 120 }) => ({
        bbox: { x1: x - w / 2, y1: y - h, x2: x + w / 2, y2: y },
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
  sampleFps = 10,
  labels: IdentityLabel[] = labelsAll(detection),
): AutoFormationAnalysisRun {
  return buildAnchoredAnalysisRun({
    detection,
    inputUri: "file:///order-d.mov",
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
    calibration: null,
    sampleFps,
  });
}

function makePoseFrame(
  timestamp: number,
  people: Array<{ id: number; x: number; y: number; h?: number; w?: number; trackingState?: "tracked" | "lost" }>,
  imageSize = { width: WIDTH, height: HEIGHT },
): NativePoseFrameDetection {
  const present = people.filter((p) => p.trackingState !== "lost");
  return {
    timestamp,
    imageSize,
    detectionCandidates: present.map((p) => {
      const h = p.h ?? 400;
      const w = p.w ?? 120;
      return {
        confidence: 0.9,
        keypoints: [],
        bbox: { x1: p.x - w / 2, y1: p.y - h, x2: p.x + w / 2, y2: p.y },
        footPoint: { x: p.x, y: p.y },
      };
    }),
    persons: present.map((p) => {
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

// ── D4 / Review D-03: 宽窗改用前后两半窗中位脚点差，抗 0.75 Hz ±0.125 人高原地律动 & 单帧空检不爆 Infinity ──

test("D4 (D-03): 0.75 Hz ±0.125-height in-place rhythm and single empty-detection frames keep standalone loose formation", () => {
  // 0.75 Hz、振幅 ±0.125 人高（±50 px @ 400 px）且框底 ±0.025 人高（±10 px），与 identityAnalysis.test.ts:622 幅度一致。
  const rhythm = makeDetection(6, 10, (t) => {
    const phase = Math.sin(2 * Math.PI * 0.75 * t);
    return XS.map((x, i) => ({ x: x + 50 * phase, y: 860 + (i % 2 ? 10 : -10) * phase }));
  });
  const run = runAnchored(rhythm, 5, 10);
  assert.equal(run.formations.length, 1, `0.75 Hz ±0.125-height rhythm should yield 1 formation, got ${run.formations.length}`);
  assert.ok(
    run.segments[0].startTime <= 0.5 && run.segments[0].endTime >= 5.5,
    `expected full coverage, got ${run.segments[0].startTime}-${run.segments[0].endTime}`,
  );

  // 片头 0s 空检 + 中途 3.0s 单帧空检（persons = []）不能让前后 1 秒内 wideNetSpeeds 变 Infinity 打断宽松段。
  const framesWithGaps: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 60; i += 1) {
    const t = Math.round(i * 10) / 100;
    if (i === 0 || i === 30) {
      framesWithGaps.push(makePoseFrame(t, []));
      continue;
    }
    const phase = Math.sin(2 * Math.PI * 0.75 * t);
    framesWithGaps.push(
      makePoseFrame(
        t,
        XS.map((x, idx) => ({ id: idx + 1, x: x + 50 * phase, y: 860 + (idx % 2 ? 10 : -10) * phase })),
      ),
    );
  }
  const motion = frameMotionOf(framesWithGaps, 5);
  const heldCount = [...motion.entries()].filter(([, m]) => m.hold !== null).length;
  assert.ok(heldCount >= 50, `single empty-detection frames should not shatter loose segment, held=${heldCount}/61`);
  assert.equal(
    motion.get(0.5)?.hold,
    motion.get(2.5)?.hold,
    "frames near leading/mid empty detection must stay in same hold",
  );
  assert.equal(
    motion.get(2.5)?.hold,
    motion.get(3.5)?.hold,
    "single mid empty frame must not split standalone loose hold",
  );
});

// ── D4 / Review D-04: cleanDepthFramesForSegment 的 allIds 先放入 segment.dancers 的全部编号再补帧 ──

test("D4 (D-04): cleanDepthFramesForSegment repairs dancer completely absent from positionFrameTimestamps using sourceFrameTimestamps", () => {
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 30; i += 1) {
    const t = Math.round(i * 10) / 100;
    // 0.0–1.5s：全员 1–5 均在（2 号在后排 y=820）；2.0–3.0s（站位子窗口）：2 号完全缺框不在 frame.persons 里。
    const people = XS.flatMap((x, idx) => {
      const id = idx + 1;
      if (id === 2 && t >= 1.95) return [];
      return [{ id, x, y: id === 2 ? 820 : 860 }];
    });
    frames.push(makePoseFrame(t, people));
  }
  const tall = referenceHeights(frames);
  const dancers: FormationDancer[] = [1, 2, 3, 4, 5].map((id) => ({ id, name: String(id), x: id * 15, y: 50 }));
  const seg = {
    representativeTime: 2.5,
    positionFrameTimestamps: [2.0, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 3.0],
    sourceFrameTimestamps: frames.map((f) => f.timestamp),
    dancers,
  };
  const cleaned = cleanDepthFramesForSegment(frames, seg, tall);
  const rel = relativeDepths(cleaned.frames, cleaned.timestamps);
  assert.ok(rel.has(2), "dancer #2 absent from positionFrameTimestamps must be repaired from sourceFrameTimestamps");
  assert.ok(rel.get(2)! < rel.get(1)! - 0.05, `dancer #2 depth (${rel.get(2)}) should reflect back row (< #1 ${rel.get(1)})`);
});

// ── D4 / Review D-05: MergedGroup 记录 lastSegment，合并时也要和紧邻上一原始段过五道锁 ──

test("D4 (D-05): mergeSimilarNeighbours checks immediate previous raw segment (lastSegment) so non-monotonic jump is not swallowed", () => {
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 80; i += 1) {
    const t = Math.round(i * 10) / 100;
    // 段 A (0-2s): 偏移 0；段 B (3-5s): 左偏 -36 px + 轻微抖动（calm 较大）；段 C (6-8s): 右偏 +36 px（calm 最小）。
    // 舞台坐标上 A=25, B=16(-9), C=34(+9)：A-B 整体平移 9 ≤ 15（合，胜者 A），
    // C 距胜者 A 平移 9 ≤ 15 过关，但距紧邻原段 B 平移 18 > 15，必须靠 lastSegment 拦下。
    const dx = t <= 2.0 ? 0 : t <= 5.0 ? -36 + ((i % 2) ? 6 : -6) : 36;
    frames.push(makePoseFrame(t, XS.map((x, idx) => ({ id: idx + 1, x: x + dx, y: 860 }))));
  }
  const makeDancers = (shift: number): FormationDancer[] =>
    [25, 40, 55, 70, 85].map((x, idx) => ({ id: idx + 1, name: String(idx + 1), x: x + shift, y: 50 }));
  const seg = (n: number, start: number, end: number, rep: number, shift: number): AutoFormationSegment => ({
    segmentId: `auto-segment-${n}`,
    linkedFormationId: `auto-form-${n}`,
    startTime: start,
    endTime: end,
    representativeTime: rep,
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: 5,
    detectedPeople: 5,
    holdSource: "core",
    sourceFrameTimestamps: [start, rep, end],
    positionFrameTimestamps: [rep],
    dancers: makeDancers(shift),
  });
  const segments = [seg(1, 0, 2, 1, 0), seg(2, 3, 5, 4, -9), seg(3, 6, 8, 7, 9)];
  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    sampleFps: 10,
    expectedPeople: 5,
    processedAt: "2026-11-29T00:00:00.000Z",
    applicationStatus: "preview",
    frames,
    segments,
    formations: segments.map((s, i) => ({
      formationId: s.linkedFormationId,
      name: `Formation ${i + 1}`,
      videoTime: s.representativeTime,
      dancers: s.dancers,
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: false,
    })),
    formationTransitions: [],
  };
  const merged = mergeSimilarNeighbours(run, frames, { motion: frameMotionOf(frames, run.expectedPeople) });
  assert.equal(merged.segments.length, 2, `A+B should merge, but C (shift 18 > 15 from B) must stay separate; got ${merged.segments.length}`);
  assert.equal(merged.segments[0].endTime, 5);
  assert.equal(merged.segments[1].startTime, 6);
});

// ── D4 / Review D-02 存储部分: storedAnalysisNormalization 只要 wholeDancerIds.length > 0 就写入 wholeDancerIds ──

test("D4 (D-02 storage): normalizeReviewReasons always populates wholeDancerIds whenever non-empty", () => {
  const single = normalizeReviewReasons([{ kind: "occluded", dancerIds: [2], whole: true }]);
  assert.deepEqual(single, [{ kind: "occluded", dancerIds: [2], whole: true, wholeDancerIds: [2] }]);

  const mergedAllWhole = normalizeReviewReasons([
    { kind: "occluded", dancerIds: [3], whole: true },
    { kind: "occluded", dancerIds: [1], whole: true },
  ]);
  assert.deepEqual(mergedAllWhole, [
    { kind: "occluded", dancerIds: [1, 3], whole: true, wholeDancerIds: [1, 3] },
  ]);
});

// ── D2: 代表帧避开姿态变化（±0.5 秒内框高变化率小、距段首尾 ≥ 0.3 秒、稳度分加入框高变化率） ──

test("D2: representative frame avoids mid-standup posture transition and stays >= 0.3s from segment edges", () => {
  // 0.0–3.0s 脚位不动；0.0–0.8s 蹲着（h=220），0.9–1.5s 正在起身（h 从 220 涨到 400），
  // 1.5s 刚过 0.85 参考身高但 ±0.5s 内框高仍在剧变；1.6–3.0s 站直（h=400），仅加极小脚抖模拟真实场景。
  const standup = makeDetection(3.0, 10, (t) => {
    let h = 400;
    if (t <= 0.8 + 1e-6) h = 220;
    else if (t < 1.5 - 1e-6) h = 220 + ((t - 0.8) / 0.7) * 180;
    // 在 1.4–1.6s 给 0 抖动、在 1.8–2.6s 给微小 ±2 px 抖动，旧逻辑会在刚过 0.85 的 1.4–1.5s 起身途中落点。
    const jitter = t >= 1.7 ? ((Math.round(t * 10) % 2) ? 2 : -2) : 0;
    return XS.map((x) => ({ x: x + jitter, y: 860, h }));
  });
  const run = runAnchored(standup, 5, 10);
  assert.equal(run.segments.length, 1);
  const seg = run.segments[0];
  assert.ok(
    seg.representativeTime >= 1.8 && seg.representativeTime <= seg.endTime - 0.3 + 1e-6,
    `representativeTime (${seg.representativeTime}s) must land after full standup (>= 1.8s) and >= 0.3s before end (${seg.endTime}s)`,
  );

  // 段首尾 0.3s 边界保护：0.0–2.0s 一排站定，只有最后 0.2s（1.8–2.0s）完全静止、中间 0.3–1.7s 有轻微 ±2 px 抖动。
  const edgeCalm = makeDetection(2.0, 10, (t) => {
    const jitter = t < 1.8 ? ((Math.round(t * 10) % 2) ? 2 : -2) : 0;
    return XS.map((x) => ({ x: x + jitter, y: 860, h: 400 }));
  });
  const edgeRun = runAnchored(edgeCalm, 5, 10);
  assert.equal(edgeRun.segments.length, 1);
  const edgeSeg = edgeRun.segments[0];
  assert.ok(
    edgeSeg.representativeTime >= edgeSeg.startTime + 0.3 - 1e-6 &&
      edgeSeg.representativeTime <= edgeSeg.endTime - 0.3 + 1e-6,
    `representativeTime (${edgeSeg.representativeTime}s) must stay >= 0.3s from [${edgeSeg.startTime}, ${edgeSeg.endTime}]`,
  );

  // frameMotionOf 稳度分包含 ±0.5s 框高变化率并输出 heightChangeRate。
  const motion = frameMotionOf(
    standup.frames.map((f) =>
      makePoseFrame(
        f.timestamp,
        f.detections.map((d, idx) => ({
          id: idx + 1,
          x: d.footPoint.x,
          y: d.footPoint.y,
          h: d.bbox.y2 - d.bbox.y1,
        })),
      ),
    ),
    5,
  );
  const rising = motion.get(1.4);
  const upright = motion.get(2.2);
  assert.ok(rising?.heightChangeRate !== undefined && upright?.heightChangeRate !== undefined, "FrameMotion exposes heightChangeRate");
  assert.ok(
    rising!.heightChangeRate! > 0.25 && upright!.heightChangeRate! < 0.05,
    `rising heightChangeRate=${rising?.heightChangeRate} should >> upright=${upright?.heightChangeRate}`,
  );
  assert.ok(rising!.calmness > upright!.calmness, `rising calmness (${rising?.calmness}) must exceed upright (${upright?.calmness})`);
});

// ── D1: 前后排判断太敏感（框高辅助深度 + 测量误差分排门槛 + 框重叠修补 + 间距不挤压/不反序） ──

test("D1.1: stableBoxHeightDepths filters arms/hair/crouch/wide/overlap spikes and uses q25; inconsistent height marks depthUncertain without splitting rows", () => {
  // 构造 10 帧站位窗口（0.0–0.9s）：
  // 1 号正常稳态（h=240..244，偶有一帧举手 h=300、一帧张开手臂 w=200）；
  // 2 号正常稳态（h=200..204）；
  // 3 号全程剧烈跳动（每帧变化 >10%，无稳帧 → 不输出框高信号）。
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i < 10; i += 1) {
    const t = Math.round(i * 10) / 100;
    const h1 = i === 4 ? 300 : 240 + (i % 3) * 2;
    const w1 = i === 6 ? 200 : 100; // i=6 张开手臂 w/h = 0.83 > 0.65
    const h2 = 200 + (i % 3) * 2;
    const h3 = i % 2 === 0 ? 200 : 260; // 相邻变化 23% > 5%
    frames.push(
      makePoseFrame(t, [
        { id: 1, x: 400, y: 600, h: h1, w: w1 },
        { id: 2, x: 800, y: 600, h: h2, w: 90 },
        { id: 3, x: 1200, y: 600, h: h3, w: 95 },
      ]),
    );
  }
  const tall = referenceHeights(frames);
  const ts = frames.map((f) => f.timestamp);
  const hDepth = stableBoxHeightDepths(frames, ts, tall);
  assert.ok(hDepth.has(1), "dancer #1 should have stable box height despite single raised-arm and wide-arm frames");
  assert.ok(hDepth.get(1)! <= 242.5 && hDepth.get(1)! >= 240, `dancer #1 q25 should ignore 300px spike, got ${hDepth.get(1)}`);
  assert.ok(hDepth.has(2) && hDepth.get(2)! <= 202.5, `dancer #2 q25 expected ~200-202, got ${hDepth.get(2)}`);
  assert.ok(!hDepth.has(3), "dancer #3 with >5% per-frame height instability must not emit box-height depth");

  // 框高不能单独把人推到另一排：5 人脚点完全同一排（relD 相同），即使 2 号稳态框高明显矮，仍是一排。
  const sameFootPts = [20, 35, 50, 65, 80].map((x, idx) => ({ id: idx + 1, x, y: 50, name: String(idx + 1) }));
  const sameFootRel = new Map([[1, 2.0], [2, 2.0], [3, 2.0], [4, 2.0], [5, 2.0]]);
  const diffHeights = new Map([[1, 260], [2, 190], [3, 260], [4, 260], [5, 260]]);
  const outSameFoot = regularizeFormation(
    sameFootPts,
    undefined,
    (p) => sameFootRel.get(p.id),
    undefined,
    { boxHeight: (p) => diffHeights.get(p.id) },
  );
  assert.equal(outSameFoot.shape, "row", "box height alone must never split a single row");
  assert.deepEqual(outSameFoot.rows, [5]);

  // 脚点显示 4 号明显靠后（脚高 25 px），但 4 号稳态框高反而比前排高（不一致）：以脚点为主、标 4 号 depthUncertain = true。
  const conflictFrames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 25; i += 1) {
    const t = Math.round(i * 10) / 100;
    conflictFrames.push(
      makePoseFrame(t, [
        { id: 1, x: 300, y: 600, h: 240, w: 100 },
        { id: 2, x: 500, y: 600, h: 240, w: 100 },
        { id: 3, x: 700, y: 600, h: 240, w: 100 },
        { id: 4, x: 900, y: 572, h: 270, w: 100 }, // 脚点更靠后（y=572 < 600）但框高更高（270 > 240）
        { id: 5, x: 1100, y: 600, h: 240, w: 100 },
      ]),
    );
  }
  const dancers = [20, 35, 50, 65, 80].map((x, i) => ({
    id: i + 1, name: String(i + 1), x, y: i === 3 ? 35 : 55, depthUncertain: false,
  }));
  const mockRun: AutoFormationAnalysisRun = {
    engine: "coreml", platform: "ios", model: "pose-960-coreml", sampleFps: 10, expectedPeople: 5,
    processedAt: "2026-11-29T00:00:00.000Z", applicationStatus: "preview",
    frames: conflictFrames,
    segments: [{
      segmentId: "auto-segment-1", linkedFormationId: "auto-form-1",
      startTime: 0, endTime: 2.5, representativeTime: 1.2, confidence: 0.9, lowConfidence: false,
      needsReview: false, expectedPeople: 5, detectedPeople: 5, holdSource: "core",
      sourceFrameTimestamps: conflictFrames.map((f) => f.timestamp),
      positionFrameTimestamps: conflictFrames.slice(7, 18).map((f) => f.timestamp),
      dancers,
    }],
    formations: [{
      formationId: "auto-form-1", name: "Formation 1", videoTime: 1.2, dancers,
      isAIGenerated: true, isManuallyEdited: false, needsReview: false,
    }],
    formationTransitions: [],
  };
  const reg = withRegularShapes(mockRun, undefined, null);
  const d4 = reg.formations[0].dancers.find((d) => d.id === 4)!;
  assert.equal(d4.depthUncertain, true, "dancer whose stable box height contradicts foot-point depth must be marked depthUncertain");
});

test("D1.2: row-splitting threshold scales with measured standing foot-point error", () => {
  const pts = [20, 35, 50, 65, 80].map((x, idx) => ({ id: idx + 1, x, y: idx === 3 ? 44 : 50, name: String(idx + 1) }));
  // 4 号脚点略偏后 0.045 人高（高于静态门槛 0.035）：
  const rel = new Map([[1, 2.045], [2, 2.045], [3, 2.045], [4, 2.000], [5, 2.045]]);
  // 误差很小（0.004）时正常分成两排 [4, 1]；
  // 2026-11-30 改（原来查 regularizeFormation(...).rows）：regularizeFormation 现在吸附到标准模板（4 号在 x = 65 不居中，
  // 摆不成标准前 4 后 1），分排门槛本身改查分排器 rowStructureOf，测的是同一件事。
  const lowErr = { rows: rowStructureOf(pts, (p) => rel.get(p.id), undefined, { depthError: () => 0.004 }) };
  assert.deepEqual(lowErr.rows, [4, 1]);
  // 误差较大（0.020，例如弓步 / 框底抖动）时门槛升至 max(0.035, k × error) > 0.045，不再误拆成两排。
  const highErr = regularizeFormation(pts, undefined, (p) => rel.get(p.id), undefined, {
    depthError: (p) => (p.id === 4 ? 0.02 : 0.005),
  });
  assert.equal(highErr.shape, "row");
  assert.deepEqual(highErr.rows, [5]);
});

test("D1.3: overlapped box (0.25 < ov < 0.60) in position window repairs depth from low-overlap interior frames of same segment", () => {
  // 0.0–3.6s 一排 5 人（实际都在 y=860）；
  // 在 0.4–1.8s（包含代表时刻 ~1.1s），4 号与 3 号发生 ~40% 前景交叠且 4 号框底被截高 28 px（y=832，看起来像 4-1）；
  // 在 2.0–3.1s（同段内部）交叠消失、4 号框底回到 858；5 号在 2.0–3.6s 微抖 ±2 px 让代表时刻落在 ~1.1s。
  const detection = makeDetection(3.6, 10, (t) => {
    const overlapped = t >= 0.4 && t <= 1.8;
    const jitter = t >= 2.0 ? ((Math.round(t * 10) % 2) ? 2 : -2) : 0;
    return [
      { x: 400, y: 860, h: 250, w: 110 },
      { x: 540, y: 860, h: 250, w: 110 },
      // 3 号在 overlapped 期间向右宽出与 4 号交叠约 40%（且 y2=865 略低），截短 4 号框底到 832。
      { x: 660, y: overlapped ? 865 : 860, h: 250, w: overlapped ? 190 : 110 },
      { x: 745, y: overlapped ? 832 : 858, h: overlapped ? 222 : 250, w: 110 },
      { x: 900 + jitter, y: 860, h: 250, w: 110 },
    ];
  });
  const run = runAnchored(detection, 5, 10);
  assert.equal(run.formations.length, 1);
  assert.equal(
    run.formations[0].shape,
    "row",
    `repaired overlap should keep 1 row instead of 4-1, got ${run.formations[0].shape} ${JSON.stringify(run.formations[0].shapeRows)}`,
  );
  assert.deepEqual(run.formations[0].shapeRows, [5]);
});

test("D1.4: regularizeFormation never inverts horizontal order or squishes neighbours via CENTRE_SNAP (f06 raw coords)", () => {
  // f06 旧 4-1 时的原始舞台坐标：从左到右 1(34.1), 2(44.8), 3(52.7), 4(61.7), 5(72.2)；
  // 旧逻辑把前排右移 +5.4、后排 4 号左移 -5.4，导致 4 号(56.3)跑到了 3 号(58.1)左边！
  const pts = [
    { id: 1, x: 34.1, y: 32.0, name: "1" },
    { id: 2, x: 44.8, y: 26.4, name: "2" },
    { id: 3, x: 52.7, y: 31.6, name: "3" },
    { id: 4, x: 61.7, y: 13.0, name: "4" },
    { id: 5, x: 72.2, y: 35.8, name: "5" },
  ];
  const out = regularizeFormation(pts);
  const byId = new Map(out.points.map((p) => [p.id, p]));
  assert.ok(byId.get(1)!.x < byId.get(2)!.x, "1 stays left of 2");
  assert.ok(byId.get(2)!.x < byId.get(3)!.x, "2 stays left of 3");
  assert.ok(byId.get(3)!.x < byId.get(4)!.x, `3 (${byId.get(3)!.x}) must stay left of 4 (${byId.get(4)!.x})`);
  assert.ok(byId.get(4)!.x < byId.get(5)!.x, "4 stays left of 5");
  assert.ok(byId.get(3)!.x - byId.get(2)!.x >= 7, `2 and 3 must not be squished: gap=${byId.get(3)!.x - byId.get(2)!.x}`);
});

// ── D3: 因测量误差造成的相邻多排段排结构微差允许合并，但一排 ↔ 前 2 后 3 仍绝不合并 ──

test("D3: neighbourMergeLocks allows multi-row split variance within measurement error while still blocking 1-row <-> 2-3", () => {
  // 段 A (0–2s) 与段 B (2.2–4.2s) 是同一多排站位（前 1/5 y=880、中 3 y=848/847、后 2/4 y=805，间隔 0.112 与 0.151）；
  // 段 A 里 3 号框底抖动 ±8 px（err ≈ 0.042），使段 A 归成 [3, 2]，
  // 段 B 稳态（err=0）正常分成 [2, 1, 2]。两者前后深度差仅 1 px（在误差内），应允许合并。
  const frames: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 42; i += 1) {
    const t = Math.round(i * 10) / 100;
    const isA = t <= 2.0;
    const y3 = isA ? 848 + ((i % 2) ? 8 : -8) : 847;
    frames.push(
      makePoseFrame(t, [
        { id: 1, x: 400, y: 880, h: 300, w: 110 },
        { id: 2, x: 650, y: 805, h: 270, w: 100 },
        { id: 3, x: 1650, y: y3, h: 285, w: 105 },
        { id: 4, x: 1250, y: 805, h: 270, w: 100 },
        { id: 5, x: 1000, y: 880, h: 300, w: 110 },
      ]),
    );
  }
  const dancersA: FormationDancer[] = [
    { id: 1, name: "1", x: 20, y: 62 },
    { id: 2, name: "2", x: 35, y: 34 },
    { id: 3, name: "3", x: 88, y: 50 },
    { id: 4, name: "4", x: 65, y: 34 },
    { id: 5, name: "5", x: 52, y: 62 },
  ];
  const dancersB = dancersA.map((d) => ({ ...d, y: d.id === 3 ? 50 : d.y }));
  const segA: AutoFormationSegment = {
    segmentId: "auto-segment-1", linkedFormationId: "auto-form-1",
    startTime: 0, endTime: 2.0, representativeTime: 1.0, confidence: 0.9, lowConfidence: false,
    needsReview: false, expectedPeople: 5, detectedPeople: 5, holdSource: "core",
    sourceFrameTimestamps: frames.filter((f) => f.timestamp <= 2.0).map((f) => f.timestamp),
    positionFrameTimestamps: frames.filter((f) => f.timestamp >= 0.5 && f.timestamp <= 1.5).map((f) => f.timestamp),
    dancers: dancersA,
  };
  const segB: AutoFormationSegment = {
    segmentId: "auto-segment-2", linkedFormationId: "auto-form-2",
    startTime: 2.2, endTime: 4.2, representativeTime: 3.2, confidence: 0.9, lowConfidence: false,
    needsReview: false, expectedPeople: 5, detectedPeople: 5, holdSource: "core",
    sourceFrameTimestamps: frames.filter((f) => f.timestamp >= 2.2).map((f) => f.timestamp),
    positionFrameTimestamps: frames.filter((f) => f.timestamp >= 2.7 && f.timestamp <= 3.7).map((f) => f.timestamp),
    dancers: dancersB,
  };
  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.deepEqual(locks, [], `error-induced [3,2] vs [2,1,2] on same pose must merge, got locks=${JSON.stringify(locks)}`);

  // 对照：一排 [5] → 前 2 后 3 [2, 3] 绝不放宽，仍必须被 rows 锁拦下。
  const rowVsTwoThree: NativePoseFrameDetection[] = [];
  for (let i = 0; i <= 42; i += 1) {
    const t = Math.round(i * 10) / 100;
    const isRow = t <= 2.0;
    rowVsTwoThree.push(
      makePoseFrame(t, [
        { id: 1, x: 400, y: isRow ? 860 : 872, h: 300, w: 110 },
        { id: 2, x: 650, y: isRow ? 860 : 848, h: 290, w: 105 },
        { id: 3, x: 960, y: isRow ? 860 : 872, h: 300, w: 110 },
        { id: 4, x: 1250, y: isRow ? 860 : 848, h: 290, w: 105 },
        { id: 5, x: 1500, y: isRow ? 860 : 848, h: 290, w: 105 },
      ]),
    );
  }
  const locksOneVsTwo = neighbourMergeLocks(
    { ...segA, dancers: [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, name: String(i + 1), x, y: 50 })) },
    { ...segB, dancers: [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, name: String(i + 1), x, y: i === 0 || i === 2 ? 55 : 45 })) },
    rowVsTwoThree,
  );
  assert.ok(locksOneVsTwo.includes("rows"), `1-row <-> 2-3 must still be blocked by rows lock, got ${JSON.stringify(locksOneVsTwo)}`);
});
