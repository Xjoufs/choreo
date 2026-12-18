/**
 * 认人评测打分纯函数：
 * 1) 研究开发集 6 段（sparse-identity-truth-v1 / studio-05 dense->sparse 派生），与 sparse_metrics_v2.py 口径一致；
 * 2) App .dance 导出 + 脚点像素真值（DanceIdentityTruth），按脚点最近 1-to-1 匹配。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { round6 } from "../../../src/cv/identity/numeric";
import type { NativePoseFrameDetection } from "../../../src/types/nativePose";
import { round2 } from "../../../src/utils/collections";

export function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}
import type {
  DanceIdentityTruth,
  SparseTruth,
  SparseTruthCheckpoint,
  SparseTruthDancer,
} from "./types";

/**
 * 计分口径开关。separateOccluded = true（默认，2026-11-30 起）：被挡格单独计数、不进 cells；
 * false（replay 的 --legacy-scoring）：被挡格照旧计分（只另外数一下），和 2026-11-30 之前的报告可比。
 */
export const SCORING_OPTIONS = { separateOccluded: true };

export interface ScoredBox {
  bbox: [number, number, number, number];
  bboxNorm: [number, number, number, number];
  footX: number;
  footY: number;
  dancer: number | null;
  /** 这个编号的把握度（identityConfidence；没有编号或不知道时不填） */
  confidence?: number;
}

export interface ScoredFrame {
  pts: number;
  boxes: ScoredBox[];
  /** 这一帧真实检测到的框数（不含从前后 0.25 秒借来的框）；不填时按 boxes.length */
  detectionCount?: number;
}

export interface ScoreOutcome {
  cells: number;
  correct: number;
  errors: number;
  missing: number;
  missingWithBox: number;
  overlap: number;
  phantom: number;
  idSwitches: number;
  longestErrorS: number;
  /**
   * 被挡格（2026-11-30 计分口径）：真值人数多于这一帧检测框数的采样时刻，所有格单独计数，
   * 不算对、不算错、不算缺号，也不进 cells（有人被完全挡住时，借邻帧框 + 贪心配对会造出假错）。
   */
  occludedCells: number;
  /** 错认格里，所给编号把握度 < 1（会被标待确认的来源）的格数 */
  errorsLowConfidence: number;
}

function pointInBbox(point: [number, number] | null | undefined, bbox: [number, number, number, number]): boolean {
  if (!point) return false;
  return bbox[0] <= point[0] && point[0] <= bbox[2] && bbox[1] <= point[1] && point[1] <= bbox[3];
}

export function normalizeBbox(bbox: [number, number, number, number], width: number, height: number): [number, number, number, number] {
  return [
    round6(bbox[0] / width),
    round6(bbox[1] / height),
    round6(bbox[2] / width),
    round6(bbox[3] / height),
  ];
}

function gridPoints(setupPts: number, durationPts: number, interval = 5.0): number[] {
  const count = Math.floor((durationPts - setupPts) / interval) + 1;
  const pts: number[] = [];
  for (let i = 0; i < count; i += 1) pts.push(round6(setupPts + i * interval));
  if (pts.length > 0 && pts[pts.length - 1] < durationPts) pts.push(round6(durationPts));
  return pts;
}

interface DenseTruthFile {
  asset_id?: string;
  expected_k?: number;
  detection_hz?: number;
  image_size?: [number, number];
  width?: number;
  height?: number;
  setup?: { setup_pts?: number } | Array<unknown>;
  frames: Array<{
    source_frame_index: number;
    pts: number;
    truth: Array<{
      role?: string;
      dancer_id?: number | null;
      visibility?: string;
      bbox?: [number, number, number, number] | null;
    }>;
  }>;
}

/** 与 sparse_metrics.py `derive_sparse_from_dense` 一致：用于 studio-05 的 10 Hz 冻结真值。 */
export function deriveSparseFromDense(dense: DenseTruthFile, imageSizeOverride?: [number, number], interval = 5.0): SparseTruth {
  const hz = Number(dense.detection_hz || 10);
  const frames = [...dense.frames].sort((a, b) => a.source_frame_index - b.source_frame_index);
  if (frames.length === 0) throw new Error("Dense truth has no frames");
  const imageSize: [number, number] = imageSizeOverride ?? dense.image_size ?? [dense.width ?? 1920, dense.height ?? 1080];
  const duration = frames[frames.length - 1].pts;
  const setupPts = dense.setup && !Array.isArray(dense.setup) && typeof dense.setup.setup_pts === "number"
    ? dense.setup.setup_pts
    : frames[0].pts;
  let k = dense.expected_k ?? 0;
  if (!k) {
    for (const f of frames) {
      for (const r of f.truth) {
        if (r.dancer_id && r.dancer_id > k) k = r.dancer_id;
      }
    }
  }
  const checkpoints: SparseTruthCheckpoint[] = [];
  for (const pts of gridPoints(setupPts, duration, interval)) {
    let best = frames[0];
    let bestDiff = Math.abs(best.pts - pts);
    for (const row of frames) {
      const diff = Math.abs(row.pts - pts);
      if (diff < bestDiff || (diff === bestDiff && row.source_frame_index < best.source_frame_index)) {
        best = row;
        bestDiff = diff;
      }
    }
    const dancers: Record<string, SparseTruthDancer> = {};
    for (const row of best.truth) {
      if (row.role !== "target" || row.dancer_id == null) continue;
      const bbox = row.bbox ?? null;
      const visible = row.visibility === "visible" && bbox !== null;
      dancers[String(row.dancer_id)] = {
        state: visible ? "visible" : "occluded",
        point_xy_norm: visible
          ? [round6((bbox[0] + bbox[2]) / 2 / imageSize[0]), round6((bbox[1] + bbox[3]) / 2 / imageSize[1])]
          : null,
        point_xy_px: visible ? [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2] : null,
      };
    }
    checkpoints.push({ pts: round6(pts), source_frame_index: best.source_frame_index, dancers });
  }
  return {
    source_id: dense.asset_id ?? "studio-05",
    image_size: imageSize,
    K: k,
    detection_hz: hz,
    checkpoints,
    non_targets: [],
  };
}

/** 读取研究开发集 6 段的冻结真值（只读 tools/research/fixed-camera/ground-truth/）。 */
export function loadDevTruth(
  asset: string,
  imageSize: [number, number],
  repoRoot: string,
): { truth: SparseTruth; truthPath: string } {
  const dir = path.join(repoRoot, "tools", "research", "fixed-camera", "ground-truth");
  const sparsePath = path.join(dir, `${asset}.identity-truth.sparse.json`);
  if (fs.existsSync(sparsePath)) {
    const raw = JSON.parse(fs.readFileSync(sparsePath, "utf8").replace(/^\uFEFF/, "")) as SparseTruth;
    return { truth: raw, truthPath: sparsePath };
  }
  const densePath = path.join(dir, `${asset}.truth-10hz.frozen.json`);
  if (fs.existsSync(densePath)) {
    const dense = JSON.parse(fs.readFileSync(densePath, "utf8").replace(/^\uFEFF/, "")) as DenseTruthFile;
    return { truth: deriveSparseFromDense(dense, imageSize), truthPath: densePath };
  }
  throw new Error(`Ground truth not found for ${asset} in ${dir}`);
}

function nearestScoredFrame(frames: ScoredFrame[], pts: number, tolerance: number): ScoredFrame | null {
  let best: ScoredFrame | null = null;
  let bestDelta = Infinity;
  for (const frame of frames) {
    const delta = Math.abs(frame.pts - pts);
    if (delta <= tolerance + 1e-9 && delta < bestDelta) {
      best = frame;
      bestDelta = delta;
    }
  }
  return best;
}

interface DancerSeriesEntry {
  pts: number;
  outcome: "correct" | "error" | "missing" | "overlap" | "phantom";
  assignedId: number | null;
}

function summarizeSeries(seriesByDancer: Map<number, DancerSeriesEntry[]>): { idSwitches: number; longestErrorS: number } {
  let idSwitches = 0;
  let longestErrorS = 0;
  for (const [dancer, entries] of seriesByDancer) {
    let lastAssigned: number | null = null;
    let errStart: number | null = null;
    let errEnd: number | null = null;
    const flushErr = () => {
      if (errStart !== null && errEnd !== null) {
        longestErrorS = Math.max(longestErrorS, errEnd - errStart);
      }
      errStart = null;
      errEnd = null;
    };
    for (const item of entries) {
      if (item.outcome === "error") {
        if (errStart === null) errStart = item.pts;
        errEnd = item.pts;
      } else {
        flushErr();
      }
      if (item.assignedId !== null) {
        if (lastAssigned !== null && item.assignedId !== lastAssigned && item.assignedId !== dancer) {
          idSwitches += 1;
        }
        lastAssigned = item.assignedId;
      }
    }
    flushErr();
  }
  return { idSwitches, longestErrorS: round2(longestErrorS) };
}

/**
 * 研究稀疏真值打分（v2 口径：与 sparse_metrics_v2.py + t1_anchor_sim.py 一致），排除点名时刻。
 */
export function scoreSparseTruth(
  truth: SparseTruth,
  frames: ScoredFrame[],
  anchorTimes: number[],
): ScoreOutcome {
  const hz = truth.detection_hz || 10;
  const tol = 1.0 / (2.0 * hz);
  const nonTargets = new Map<number, Array<{ pts: number; point_xy_norm: [number, number] }>>();
  for (const nt of truth.non_targets ?? []) {
    const key = round6(nt.pts);
    const list = nonTargets.get(key);
    if (list) list.push(nt);
    else nonTargets.set(key, [nt]);
  }
  const sortedCps = [...truth.checkpoints].sort((a, b) => a.pts - b.pts);
  const isAnchor = (pts: number) => anchorTimes.some((t) => Math.abs(t - pts) <= tol + 1e-6);

  let cells = 0;
  let correct = 0;
  let errors = 0;
  let missing = 0;
  let missingWithBox = 0;
  let overlap = 0;
  let phantom = 0;
  let occludedCells = 0;
  let errorsLowConfidence = 0;
  const seriesByDancer = new Map<number, DancerSeriesEntry[]>();

  for (const cp of sortedCps) {
    if (isAnchor(cp.pts)) continue;
    const dancerEntries = Object.entries(cp.dancers).sort((a, b) => Number(a[0]) - Number(b[0]));
    if (dancerEntries.some(([, info]) => info.state === "uncertain")) continue;
    const frame = nearestScoredFrame(frames, cp.pts, tol);
    const boxes = frame?.boxes ?? [];
    const visible = dancerEntries.filter(([, info]) => info.state === "visible").length;
    if (frame && visible > (frame.detectionCount ?? boxes.length)) {
      occludedCells += dancerEntries.length;
      if (SCORING_OPTIONS.separateOccluded) continue;
    }

    for (const [dStr, entry] of dancerEntries) {
      const dancer = Number(dStr);
      cells += 1;
      let outcome: DancerSeriesEntry["outcome"] = "missing";
      let assignedId: number | null = null;
      if (entry.state === "visible") {
        const pt = entry.point_xy_norm;
        const same = boxes.filter((b) => b.dancer === dancer && pointInBbox(pt, b.bboxNorm));
        if (same.length > 0) {
          outcome = "correct";
          assignedId = dancer;
          correct += 1;
        } else {
          const wrongs = boxes.filter((b) => b.dancer !== null && b.dancer !== dancer && pointInBbox(pt, b.bboxNorm));
          if (wrongs.length > 0) {
            // Check non_target_substitution (same as sparse_metrics.py)
            const ntRows = nonTargets.get(round6(cp.pts)) ?? [];
            const isNonTargetSub = ntRows.some((nt) =>
              boxes.some((b) => b.dancer !== dancer && pointInBbox(nt.point_xy_norm, b.bboxNorm)),
            );
            // Check v2 occlusion_overlap:
            // 1) no box labelled with `dancer` in this frame
            // 2) every covering box e covers e's own visible truth point
            let isOverlap = false;
            if (!isNonTargetSub && !boxes.some((b) => b.dancer === dancer)) {
              isOverlap = wrongs.every((w) => {
                const owner = cp.dancers[String(w.dancer)];
                return owner && owner.state === "visible" && pointInBbox(owner.point_xy_norm, w.bboxNorm);
              });
            }
            if (isOverlap) {
              outcome = "overlap";
              overlap += 1;
            } else {
              outcome = "error";
              assignedId = wrongs[0].dancer;
              errors += 1;
              if ((wrongs[0].confidence ?? 1) < 1) errorsLowConfidence += 1;
            }
          } else {
            outcome = "missing";
            missing += 1;
            if (boxes.some((b) => b.dancer === null && pointInBbox(pt, b.bboxNorm))) {
              missingWithBox += 1;
            }
          }
        }
      } else {
        const hasPhantom = boxes.some((b) => b.dancer === dancer);
        if (hasPhantom) {
          outcome = "phantom";
          phantom += 1;
        } else {
          outcome = "correct";
          correct += 1;
        }
      }
      let series = seriesByDancer.get(dancer);
      if (!series) {
        series = [];
        seriesByDancer.set(dancer, series);
      }
      series.push({ pts: cp.pts, outcome, assignedId });
    }
  }

  const { idSwitches, longestErrorS } = summarizeSeries(seriesByDancer);
  return { cells, correct, errors, missing, missingWithBox, overlap, phantom, idSwitches, longestErrorS, occludedCells, errorsLowConfidence };
}

/**
 * App .dance 导出的脚点像素真值打分：
 * 每个采样时刻 t（排除距任意点名 ≤ anchorExcludeS 的点名帧），把检测框按脚点与真值脚点欧氏距离
 * 1-to-1 贪心最近匹配（距离上限 = maxMatchRatio × 中位框高，默认 0.75）。
 */
export function scoreDanceTruth(
  truth: DanceIdentityTruth,
  frames: ScoredFrame[],
  anchorTimes: number[],
  medianHeight: number,
  fps = 10,
): ScoreOutcome {
  const frameTol = Math.max(1.0 / (2.0 * fps), 0.15);
  const anchorTol = Math.max(1.0 / (2.0 * fps), 0.35);
  const maxDist = Math.max(medianHeight * 0.75, 40);
  const isAnchor = (t: number) => anchorTimes.some((a) => Math.abs(a - t) <= anchorTol + 1e-6);

  let cells = 0;
  let correct = 0;
  let errors = 0;
  let missing = 0;
  let missingWithBox = 0;
  let occludedCells = 0;
  let errorsLowConfidence = 0;
  const seriesByDancer = new Map<number, DancerSeriesEntry[]>();

  const samples = [...truth.samples].sort((a, b) => a.t - b.t);
  for (const sample of samples) {
    if (isAnchor(sample.t)) continue;
    const frame = nearestScoredFrame(frames, sample.t, frameTol);
    const boxes = frame?.boxes ?? [];
    if (frame && sample.dancers.length > (frame.detectionCount ?? boxes.length)) {
      occludedCells += sample.dancers.length;
      if (SCORING_OPTIONS.separateOccluded) continue;
    }

    // Greedy 1-to-1 nearest foot-point matching between truth dancers and detected boxes
    const pairs: Array<{ ti: number; bi: number; dist: number }> = [];
    for (let ti = 0; ti < sample.dancers.length; ti += 1) {
      const td = sample.dancers[ti];
      for (let bi = 0; bi < boxes.length; bi += 1) {
        const b = boxes[bi];
        const dist = Math.hypot(b.footX - td.x, b.footY - td.y);
        if (dist <= maxDist) pairs.push({ ti, bi, dist });
      }
    }
    pairs.sort((a, b) => a.dist - b.dist || a.ti - b.ti || a.bi - b.bi);
    const matchedBox = new Map<number, ScoredBox>();
    const usedBoxes = new Set<number>();
    for (const pair of pairs) {
      if (matchedBox.has(pair.ti) || usedBoxes.has(pair.bi)) continue;
      matchedBox.set(pair.ti, boxes[pair.bi]);
      usedBoxes.add(pair.bi);
    }

    for (let ti = 0; ti < sample.dancers.length; ti += 1) {
      const td = sample.dancers[ti];
      cells += 1;
      const box = matchedBox.get(ti);
      let outcome: DancerSeriesEntry["outcome"] = "missing";
      let assignedId: number | null = null;
      if (!box) {
        missing += 1;
      } else if (box.dancer === null) {
        missing += 1;
        missingWithBox += 1;
      } else if (box.dancer === td.id) {
        outcome = "correct";
        assignedId = td.id;
        correct += 1;
      } else {
        outcome = "error";
        assignedId = box.dancer;
        errors += 1;
        if ((box.confidence ?? 1) < 1) errorsLowConfidence += 1;
      }
      let series = seriesByDancer.get(td.id);
      if (!series) {
        series = [];
        seriesByDancer.set(td.id, series);
      }
      series.push({ pts: sample.t, outcome, assignedId });
    }
  }

  const { idSwitches, longestErrorS } = summarizeSeries(seriesByDancer);
  return {
    cells,
    correct,
    errors,
    missing,
    missingWithBox,
    overlap: 0,
    phantom: 0,
    idSwitches,
    longestErrorS,
    occludedCells,
    errorsLowConfidence,
  };
}

/** 计算锚点最大空窗（含首尾与仅内部）。 */
export function computeAnchorGaps(
  anchorTimes: number[],
  startPts: number,
  endPts: number,
): { maxAnchorGapS: number; maxInteriorAnchorGapS: number } {
  const sorted = [...anchorTimes].sort((a, b) => a - b);
  if (sorted.length === 0) {
    const span = round2(Math.max(0, endPts - startPts));
    return { maxAnchorGapS: span, maxInteriorAnchorGapS: span };
  }
  let maxInterior = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    maxInterior = Math.max(maxInterior, sorted[i] - sorted[i - 1]);
  }
  const head = Math.max(0, sorted[0] - startPts);
  const tail = Math.max(0, endPts - sorted[sorted.length - 1]);
  return {
    maxAnchorGapS: round2(Math.max(maxInterior, head, tail)),
    maxInteriorAnchorGapS: round2(maxInterior),
  };
}

/** 将 NativePoseFrameDetection[]（含 buildIdentityPoseFrames + fillUnlabelledByElimination 结果）转为打分帧。 */
export function poseFramesToScoredFrames(
  frames: NativePoseFrameDetection[],
  imageSize: { width: number; height: number },
): ScoredFrame[] {
  const boxIou = (a: [number, number, number, number], b: [number, number, number, number]): number => {
    const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
    const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    if (!(w > 0) || !(h > 0)) return 0;
    const inter = w * h;
    const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
    return union > 0 ? inter / union : 0;
  };
  return frames.map((frame) => {
    const boxes: ScoredBox[] = [];
    for (const p of frame.persons) {
      if (!p.bbox || p.targetDancerId === undefined) continue;
      const bbox: [number, number, number, number] = [p.bbox.x1, p.bbox.y1, p.bbox.x2, p.bbox.y2];
      boxes.push({
        bbox,
        bboxNorm: normalizeBbox(bbox, imageSize.width, imageSize.height),
        footX: p.footPoint.x,
        footY: Math.max(p.footPoint.y, p.bbox.y2),
        dancer: p.targetDancerId,
        confidence: p.identityConfidence,
      });
    }
    for (const cand of frame.detectionCandidates ?? []) {
      if (!cand.bbox) continue;
      const bbox: [number, number, number, number] = [cand.bbox.x1, cand.bbox.y1, cand.bbox.x2, cand.bbox.y2];
      const already = boxes.some((b) => boxIou(b.bbox, bbox) > 0.7);
      if (already) continue;
      boxes.push({
        bbox,
        bboxNorm: normalizeBbox(bbox, imageSize.width, imageSize.height),
        footX: cand.footPoint?.x ?? (cand.bbox.x1 + cand.bbox.x2) / 2,
        footY: Math.max(cand.footPoint?.y ?? cand.bbox.y2, cand.bbox.y2),
        dancer: null,
      });
    }
    const detectionCount = frame.detectionCandidates ? frame.detectionCandidates.length : frame.detectionCount;
    return { pts: frame.timestamp, boxes, ...(Number.isFinite(detectionCount) ? { detectionCount } : {}) };
  });
}

export function accuracyOf(correct: number, cells: number): number {
  return cells > 0 ? round4(correct / cells) : 0;
}
