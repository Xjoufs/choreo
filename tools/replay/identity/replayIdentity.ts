/**
 * 认人离线评测工具（replay:identity）。
 *
 * 支持两类输入：
 *   1. 研究开发集 6 段（--dev 或传 .tmp-tests/identity-port/fixtures/<asset>.json）：
 *      带颜色描述子 + 冻结稀疏真值（tools/research/fixed-camera/ground-truth/）。
 *   2. App 导出的 .dance 文件（<.dance> [--truth <identity-truth.json>]）：
 *      只有人框和脚点，没有颜色描述子，跑主模型（位置和动作）+ 排除法。
 *
 * 用法：
 *   npx.cmd tsc -p tsconfig.replay.json
 *   node .tmp-tests/replay/tools/replay/identity/replayIdentity.js --dev [--mode app|frozen-colour|main-only] [--clicks recorded|auto] [--out <json>] [--baseline <json>]
 *   node .tmp-tests/replay/tools/replay/identity/replayIdentity.js <file.dance> [--truth <json>] [--clicks recorded|auto] [--out <json>] [--baseline <json>]
 */
import * as fs from "node:fs";
import * as path from "node:path";

import {
  MAX_ANCHORS,
  initialAnchorCount,
  labelCoverage,
  pickNextAnchorChoice,
} from "../../../src/cv/anchorChoice";
import {
  HIST_BINS,
  HIST_REGIONS,
  anchorBoxesAt,
  anchorCandidateTimes,
  prepareIdentityVideo,
  runIdentity,
  type AnchorClicks,
  type IdentityLabel,
  type IdentityRawFrame,
  type IdentityVideo,
} from "../../../src/cv/identity";
import {
  GUESSED_IDENTITY_CONFIDENCE,
  buildIdentityPoseFrames,
  fillUnlabelledByElimination,
} from "../../../src/cv/identityFrames";
import type { VideoDetectionResult } from "../../../src/native/videoDetection";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../../../src/types/nativePose";
import { round2 } from "../../../src/utils/collections";
import {
  SCORING_OPTIONS,
  accuracyOf,
  computeAnchorGaps,
  loadDevTruth,
  normalizeBbox,
  poseFramesToScoredFrames,
  round4,
  scoreDanceTruth,
  scoreSparseTruth,
  type ScoredBox,
  type ScoredFrame,
} from "./scoring";
import type {
  AnchorPickRecord,
  ClickMode,
  DanceIdentityTruth,
  IdentityAssetReport,
  IdentityEvalMetrics,
  IdentityReplayReport,
  RunMode,
  SparseTruth,
} from "./types";

const DEV_ASSETS = ["case1", "case3", "studio-05", "studio-06", "studio-08", "studio-10"];
const HIST_WIDTH = HIST_REGIONS + HIST_REGIONS * HIST_BINS;
const DEFAULT_MAX_AUTO_ANCHORS = MAX_ANCHORS;
const EXTRA_ANCHOR_COVERAGE_TARGET = 0.85;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyJson = any;

interface CliArgs {
  dev: boolean;
  assets?: string[];
  inputPath?: string;
  truthPath?: string;
  clicksMode: ClickMode;
  mode?: RunMode;
  outPath?: string;
  baselinePath?: string;
  maxAnchors: number;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    dev: false,
    clicksMode: "recorded",
    maxAnchors: DEFAULT_MAX_AUTO_ANCHORS,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dev") args.dev = true;
    else if (a === "--assets" && i + 1 < argv.length) args.assets = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--truth" && i + 1 < argv.length) args.truthPath = argv[++i];
    else if (a === "--clicks" && i + 1 < argv.length) {
      const v = argv[++i];
      if (v !== "recorded" && v !== "auto") throw new Error(`Invalid --clicks: ${v} (expected recorded|auto)`);
      args.clicksMode = v;
    } else if (a === "--mode" && i + 1 < argv.length) {
      const v = argv[++i];
      if (v !== "app" && v !== "frozen-colour" && v !== "main-only") {
        throw new Error(`Invalid --mode: ${v} (expected app|frozen-colour|main-only)`);
      }
      args.mode = v;
    } else if (a === "--out" && i + 1 < argv.length) args.outPath = argv[++i];
    else if (a === "--baseline" && i + 1 < argv.length) args.baselinePath = argv[++i];
    else if (a === "--legacy-scoring") SCORING_OPTIONS.separateOccluded = false;
    else if (a === "--max-anchors" && i + 1 < argv.length) args.maxAnchors = Math.max(1, Number(argv[++i]) || DEFAULT_MAX_AUTO_ANCHORS);
    else if (!a.startsWith("--") && !args.inputPath) args.inputPath = a;
  }
  if (!args.dev && !args.inputPath) {
    throw new Error(
      "Usage: replayIdentity --dev [--assets a,b] [--mode app|frozen-colour|main-only] [--clicks recorded|auto] [--legacy-scoring] [--out <json>] [--baseline <json>]\n" +
      "   or: replayIdentity <file.dance|fixture.json> [--truth <json>] [--clicks recorded|auto] [--out <json>] [--baseline <json>]",
    );
  }
  return args;
}

function findRepoRoot(): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 6; depth += 1) {
    if (fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "src"))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}

export function loadDevFixture(asset: string, repoRoot: string): {
  fixture: AnyJson;
  frames: IdentityRawFrame[];
  detection: VideoDetectionResult;
  imageSize: { width: number; height: number };
} {
  const dir = path.join(repoRoot, ".tmp-tests", "identity-port", "fixtures");
  const jsonPath = path.join(dir, `${asset}.json`);
  const histPath = path.join(dir, `${asset}.hist.bin`);
  if (!fs.existsSync(jsonPath) || !fs.existsSync(histPath)) {
    throw new Error(`Dev fixture missing: ${jsonPath} / ${histPath}`);
  }
  const fixture = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const bytes = fs.readFileSync(histPath);
  const all = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const imageSize = { width: Number(fixture.image_size[0]), height: Number(fixture.image_size[1]) };
  const frames: IdentityRawFrame[] = fixture.frames.map((f: AnyJson) => ({
    frameIndex: f.frame_index,
    pts: f.pts,
    detections: f.dets.map((d: AnyJson) => {
      if (d.h < 0) return { bbox: d.bbox, score: d.score, hist: null, valid: null };
      const row = all.subarray(d.h * HIST_WIDTH, (d.h + 1) * HIST_WIDTH);
      const hist = row.slice(HIST_REGIONS);
      return { bbox: d.bbox, score: d.score, hist, valid: [row[0] > 0, row[1] > 0, row[2] > 0] as [boolean, boolean, boolean] };
    }),
  }));
  const durationSeconds = frames.length >= 2 ? frames[frames.length - 1].pts - frames[0].pts : 0;
  const detection: VideoDetectionResult = {
    source: "native",
    engine: "coreml",
    platform: "ios",
    model: "fixture-960",
    detectionFps: fixture.hz || 10,
    durationSeconds,
    imageSize,
    frames: frames.map((f) => ({
      timestamp: f.pts,
      detections: f.detections.map((d) => ({
        bbox: { x1: d.bbox[0], y1: d.bbox[1], x2: d.bbox[2], y2: d.bbox[3] },
        score: d.score,
        footPoint: { x: (d.bbox[0] + d.bbox[2]) / 2, y: d.bbox[3] },
        hist: d.hist,
        valid: d.valid,
      })),
    })),
  };
  return { fixture, frames, detection, imageSize };
}

/** 选一个只落在该目标框里（不落入同帧其它框）的归一化点，用于模拟用户点击。 */
function exclusiveNormPointInBox(
  target: [number, number, number, number],
  allBoxes: Array<[number, number, number, number]>,
  imageSize: { width: number; height: number },
): { x: number; y: number } {
  const normAll = allBoxes.map((b) => normalizeBbox(b, imageSize.width, imageSize.height));
  const normT = normalizeBbox(target, imageSize.width, imageSize.height);
  const tries: Array<[number, number]> = [
    [0.5, 0.45], [0.5, 0.3], [0.5, 0.6], [0.3, 0.45], [0.7, 0.45],
    [0.5, 0.18], [0.5, 0.78], [0.2, 0.35], [0.8, 0.35], [0.2, 0.65], [0.8, 0.65],
  ];
  for (const [fx, fy] of tries) {
    const x = normT[0] + fx * (normT[2] - normT[0]);
    const y = normT[1] + fy * (normT[3] - normT[1]);
    let hits = 0;
    for (const b of normAll) {
      if (b[0] <= x && x <= b[2] && b[1] <= y && y <= b[3]) hits += 1;
    }
    if (hits === 1) return { x, y };
  }
  return { x: (normT[0] + normT[2]) / 2, y: (normT[1] + normT[3]) / 2 };
}

function invokePickNextAnchor(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[] | null,
  conflictEvents?: Array<{ time: number; dancers?: number[] }>,
): { time: number; reason: string } | null {
  const res = pickNextAnchorChoice(video, expectedPeople, chosen, rejected, labels, conflictEvents ? { conflictEvents } : undefined);
  if (!res) return null;
  return { time: res.time, reason: formatAnchorReason(res.reason) };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formatAnchorReason(reason: any): string {
  if (!reason || typeof reason !== "object") return "unknown";
  if (reason.kind === "first") return "first";
  if (reason.kind === "after-crossing") {
    const d = Array.isArray(reason.dancers) && reason.dancers.length ? `(${reason.dancers.join(",")})` : "";
    return `after-crossing[${Number(reason.from).toFixed(1)}-${Number(reason.to).toFixed(1)}s]${d}`;
  }
  if (reason.kind === "after-crowding") {
    const d = Array.isArray(reason.dancers) && reason.dancers.length ? `(${reason.dancers.join(",")})` : "";
    return `after-crowding${reason.conflict ? "!" : ""}[${Number(reason.from).toFixed(1)}-${Number(reason.to).toFixed(1)}s]${d}`;
  }
  if (reason.kind === "after-missing") {
    return `after-missing[${Number(reason.from).toFixed(1)}-${Number(reason.to).toFixed(1)}s]`;
  }
  if (reason.kind === "gap") {
    return `gap[${Number(reason.from).toFixed(1)}-${Number(reason.to).toFixed(1)}s]`;
  }
  return String(reason.kind ?? "unknown");
}

function defaultInitialAnchorCount(durationS: number): number {
  return Math.max(3, Math.min(5, Math.ceil(durationS / 45)));
}

/** 用真值或已记录人框在指定时刻构造一次点击。 */
function clicksFromSparseTruthAt(
  video: IdentityVideo,
  truth: SparseTruth,
  time: number,
): AnchorClicks | null {
  const at = anchorBoxesAt(video, time);
  if (!at || at.boxes.length === 0) return null;
  // Find nearest sparse truth checkpoint within 2.5s (for dev 5s grid, candidates are on the 5s grid!)
  let bestCp = truth.checkpoints[0];
  let bestDiff = Infinity;
  for (const cp of truth.checkpoints) {
    const diff = Math.abs(cp.pts - at.pts);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestCp = cp;
    }
  }
  if (!bestCp || bestDiff > (isGridTime(video, time) ? 0.5 : 0.15)) return null;
  const points: AnchorClicks["points"] = [];
  for (const [dStr, entry] of Object.entries(bestCp.dancers).sort((a, b) => Number(a[0]) - Number(b[0]))) {
    if (entry.state === "visible" && entry.point_xy_norm) {
      points.push({ dancer: Number(dStr), x: entry.point_xy_norm[0], y: entry.point_xy_norm[1] });
    }
  }
  return points.length > 0 ? { pts: at.pts, points } : null;
}

/**
 * maxDiff：真值采样离点名时刻最多差几秒。录下的点名都在 5 秒网格上，0.6 秒足够；
 * auto 模式挑出的「挤成一团后分开约 0.5 秒」的时刻不在网格上，人在走动，差 0.5 秒的真值位置会点错人，
 * 所以 auto 模式只认 ±0.15 秒内有真值的时刻（没有就算这一刻点不了，挑点器换下一个），像用户看着那一帧点。
 */
function clicksFromDanceTruthAt(
  video: IdentityVideo,
  truth: DanceIdentityTruth,
  time: number,
  maxDiff = 0.6,
): AnchorClicks | null {
  const at = anchorBoxesAt(video, time);
  if (!at || at.boxes.length === 0) return null;
  let bestSample = truth.samples[0];
  let bestDiff = Infinity;
  for (const s of truth.samples) {
    const diff = Math.abs(s.t - at.pts);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSample = s;
    }
  }
  if (!bestSample || bestDiff > maxDiff) return null;
  const allBoxes = at.boxes.map((b) => b.bbox);
  const pairs: Array<{ ti: number; bi: number; dist: number }> = [];
  for (let ti = 0; ti < bestSample.dancers.length; ti += 1) {
    const td = bestSample.dancers[ti];
    for (let bi = 0; bi < allBoxes.length; bi += 1) {
      const b = allBoxes[bi];
      const dist = Math.hypot((b[0] + b[2]) / 2 - td.x, b[3] - td.y);
      if (dist <= Math.max(video.medianHeight * 0.75, 40)) pairs.push({ ti, bi, dist });
    }
  }
  pairs.sort((a, b) => a.dist - b.dist);
  const usedT = new Set<number>();
  const usedB = new Set<number>();
  const points: AnchorClicks["points"] = [];
  for (const p of pairs) {
    if (usedT.has(p.ti) || usedB.has(p.bi)) continue;
    usedT.add(p.ti);
    usedB.add(p.bi);
    const pt = exclusiveNormPointInBox(allBoxes[p.bi], allBoxes, video.imageSize);
    points.push({ dancer: bestSample.dancers[p.ti].id, x: pt.x, y: pt.y });
  }
  points.sort((a, b) => a.dancer - b.dancer);
  return points.length > 0 ? { pts: at.pts, points } : null;
}

/** 5 秒网格上的时刻（anchorCandidateTimes 的口径，录下的点名和改前的挑点都在网格上）。 */
function isGridTime(video: IdentityVideo, time: number): boolean {
  return anchorCandidateTimes(video).some((t) => Math.abs(t - time) < 0.06);
}

/** 当 .dance 暂无真值时，用于 auto 模拟点击演示挑时刻流程（取该时刻的已记录编号或从左到右编号）。 */
function clicksFromDanceFrameAt(
  video: IdentityVideo,
  danceFrames: NativePoseFrameDetection[],
  expectedPeople: number,
  time: number,
): AnchorClicks | null {
  const at = anchorBoxesAt(video, time);
  if (!at || at.boxes.length === 0) return null;
  let nearest = danceFrames[0];
  let bestDiff = Infinity;
  for (const f of danceFrames) {
    const diff = Math.abs(f.timestamp - at.pts);
    if (diff < bestDiff) {
      bestDiff = diff;
      nearest = f;
    }
  }
  const allBoxes = at.boxes.map((b) => b.bbox);
  const points: AnchorClicks["points"] = [];
  if (nearest && bestDiff <= 0.15 && nearest.persons.length > 0) {
    for (const p of nearest.persons) {
      if (p.targetDancerId === undefined || p.targetDancerId < 1 || p.targetDancerId > expectedPeople) continue;
      const box: [number, number, number, number] = [p.bbox.x1, p.bbox.y1, p.bbox.x2, p.bbox.y2];
      const pt = exclusiveNormPointInBox(box, allBoxes, video.imageSize);
      points.push({ dancer: p.targetDancerId, x: pt.x, y: pt.y });
    }
  }
  if (points.length === 0 && allBoxes.length === expectedPeople) {
    const order = [...allBoxes].sort((a, b) => (a[0] + a[2]) - (b[0] + b[2]) || a[3] - b[3]);
    order.forEach((b, idx) => {
      const pt = exclusiveNormPointInBox(b, allBoxes, video.imageSize);
      points.push({ dancer: idx + 1, x: pt.x, y: pt.y });
    });
  }
  points.sort((a, b) => a.dancer - b.dancer);
  return points.length > 0 ? { pts: at.pts, points } : null;
}

function labelsToScoredFrames(video: IdentityVideo, labels: IdentityLabel[]): ScoredFrame[] {
  const byFrame = new Map<number, Map<number, number>>();
  for (const l of labels) {
    let m = byFrame.get(l.pos);
    if (!m) byFrame.set(l.pos, (m = new Map()));
    m.set(l.det, l.dancer);
  }
  const out: ScoredFrame[] = [];
  for (let pos = 0; pos < video.frameCount; pos += 1) {
    const frameMap = byFrame.get(pos);
    const boxes: ScoredBox[] = [];
    for (let g = video.frameStart[pos]; g < video.frameStart[pos + 1]; g += 1) {
      const det = video.detRawIndex[g];
      const bbox: [number, number, number, number] = [
        video.bbox[g * 4],
        video.bbox[g * 4 + 1],
        video.bbox[g * 4 + 2],
        video.bbox[g * 4 + 3],
      ];
      boxes.push({
        bbox,
        bboxNorm: normalizeBbox(bbox, video.imageSize.width, video.imageSize.height),
        footX: (bbox[0] + bbox[2]) / 2,
        footY: bbox[3],
        dancer: frameMap?.get(det) ?? null,
      });
    }
    out.push({ pts: video.pts[pos], boxes });
  }
  return out;
}

function runAutoAnchors(
  mainVideo: IdentityVideo,
  colourVideo: IdentityVideo | undefined,
  mode: RunMode,
  expectedPeople: number,
  durationSeconds: number,
  maxAnchors: number,
  clickAt: (time: number) => AnchorClicks | null,
): { clicks: AnchorClicks[]; picks: AnchorPickRecord[] } {
  const targetVideo = mode === "frozen-colour" && colourVideo ? colourVideo : mainVideo;
  const fallbackVideo = mode === "app" ? colourVideo : undefined;
  let plannedCount = Math.min(maxAnchors, initialAnchorCount(durationSeconds));
  const chosen: number[] = [];
  const rejected: number[] = [];
  const clicks: AnchorClicks[] = [];
  const picks: AnchorPickRecord[] = [];
  let interimLabels: IdentityLabel[] | null = null;
  let interimConflicts: Array<{ time: number; dancers?: number[] }> | undefined;

  for (;;) {
    while (chosen.length < plannedCount) {
      const picked = invokePickNextAnchor(targetVideo, expectedPeople, chosen, rejected, interimLabels, interimConflicts);
      if (!picked) break;
      const click = clickAt(picked.time);
      if (!click) {
        rejected.push(picked.time);
        continue;
      }
      chosen.push(picked.time);
      clicks.push(click);
      const interim = runIdentity(targetVideo, expectedPeople, clicks, fallbackVideo ? { colourFallback: fallbackVideo } : undefined);
      interimLabels = interim.labels;
      interimConflicts = interim.conflictEvents;
      picks.push({
        time: round2(picked.time),
        reason: picked.reason,
        usableClicks: interim.usableClicks[interim.usableClicks.length - 1] ?? click.points.length,
      });
    }
    if (chosen.length >= maxAnchors || !interimLabels) break;
    const cov = labelCoverage(interimLabels, targetVideo.frameCount, expectedPeople);
    if (cov >= EXTRA_ANCHOR_COVERAGE_TARGET) break;
    const nextPlanned = Math.min(maxAnchors, plannedCount + 2);
    if (nextPlanned <= plannedCount) break;
    // Check if any candidate remains before extending
    if (!invokePickNextAnchor(targetVideo, expectedPeople, chosen, rejected, interimLabels, interimConflicts)) break;
    plannedCount = nextPlanned;
  }

  return { clicks, picks };
}

function evaluateDevAsset(
  asset: string,
  repoRoot: string,
  mode: RunMode,
  clicksMode: ClickMode,
  maxAnchors: number,
): IdentityAssetReport {
  const { fixture, frames, detection, imageSize } = loadDevFixture(asset, repoRoot);
  const K: number = fixture.K;
  const hz: number = fixture.hz || 10;
  const { truth } = loadDevTruth(asset, [imageSize.width, imageSize.height], repoRoot);

  const mainVideo = prepareIdentityVideo(frames, imageSize, { hz, colourCues: false, tracking: "auto" });
  const colourVideo = prepareIdentityVideo(frames, imageSize, { hz });
  const targetVideo = mode === "frozen-colour" ? colourVideo : mainVideo;
  const fallbackVideo = mode === "app" ? colourVideo : undefined;
  const durationSeconds = frames.length >= 2 ? frames[frames.length - 1].pts - frames[0].pts : 0;

  let clicks: AnchorClicks[];
  let picks: AnchorPickRecord[];
  if (clicksMode === "recorded") {
    clicks = fixture.clicks as AnchorClicks[];
    picks = clicks.map((c) => ({ time: round2(c.pts), reason: "recorded", usableClicks: c.points.length }));
  } else {
    const auto = runAutoAnchors(
      mainVideo,
      colourVideo,
      mode,
      K,
      durationSeconds,
      maxAnchors,
      (time) => clicksFromSparseTruthAt(targetVideo, truth, time),
    );
    clicks = auto.clicks;
    picks = auto.picks;
  }

  const result = runIdentity(targetVideo, K, clicks, fallbackVideo ? { colourFallback: fallbackVideo } : undefined);
  if (clicksMode === "recorded") {
    picks = result.anchorFrameTimes.map((t, i) => ({
      time: round2(t),
      reason: "recorded",
      usableClicks: result.usableClicks[i] ?? 0,
    }));
  }

  // Run App's step-3.5 (buildIdentityPoseFrames + fillUnlabelledByElimination) for app & main-only modes
  let scoredFrames: ScoredFrame[];
  let guessedFrames = 0;
  let totalFrames = targetVideo.frameCount;
  if (mode === "frozen-colour") {
    scoredFrames = labelsToScoredFrames(targetVideo, result.labels);
  } else {
    const poseFrames = fillUnlabelledByElimination(
      buildIdentityPoseFrames(detection, result.labels, K, hz),
      K,
      hz,
    );
    totalFrames = poseFrames.length;
    guessedFrames = poseFrames.filter((f) =>
      f.persons.some((p) => p.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6),
    ).length;
    scoredFrames = poseFramesToScoredFrames(poseFrames, imageSize);
  }

  const scored = scoreSparseTruth(truth, scoredFrames, result.anchorFrameTimes);
  const startPts = frames.length ? frames[0].pts : 0;
  const endPts = frames.length ? frames[frames.length - 1].pts : 0;
  const { maxAnchorGapS, maxInteriorAnchorGapS } = computeAnchorGaps(result.anchorFrameTimes, startPts, endPts);

  const metrics: IdentityEvalMetrics = {
    hasTruth: true,
    cells: scored.cells,
    correct: scored.correct,
    accuracy: accuracyOf(scored.correct, scored.cells),
    errors: scored.errors,
    missing: scored.missing,
    missingWithBox: scored.missingWithBox,
    overlap: scored.overlap,
    phantom: scored.phantom,
    idSwitches: scored.idSwitches,
    longestErrorS: scored.longestErrorS,
    occludedCells: scored.occludedCells,
    errorsLowConfidence: scored.errorsLowConfidence,
    anchorCount: result.anchorFrameTimes.length,
    anchorTimes: result.anchorFrameTimes.map((t) => round2(t)),
    maxAnchorGapS,
    maxInteriorAnchorGapS,
    guessedFrames,
    totalFrames,
    guessedFrameRatio: totalFrames > 0 ? round4(guessedFrames / totalFrames) : 0,
    rawLabelCoverage: round4(labelCoverage(result.labels, targetVideo.frameCount, K)),
  };

  return {
    asset,
    sourceKind: "dev-fixture",
    mode,
    clicksMode,
    expectedPeople: K,
    durationSeconds: round2(durationSeconds),
    frameCount: targetVideo.frameCount,
    anchors: picks,
    stats: result.stats,
    metrics,
  };
}

interface DanceFileShape {
  autoAnalysis?: AutoFormationAnalysisRun | null;
  analysisPreview?: AutoFormationAnalysisRun | null;
}

function evaluateDanceFile(
  inputPath: string,
  truthPath: string | undefined,
  clicksMode: ClickMode,
  maxAnchors: number,
): IdentityAssetReport {
  const raw = JSON.parse(fs.readFileSync(inputPath, "utf8")) as DanceFileShape;
  const source = raw.autoAnalysis ?? raw.analysisPreview;
  if (!source || !Array.isArray(source.frames) || source.frames.length === 0) {
    throw new Error(`No analysis frames found in ${inputPath}`);
  }
  const sortedFrames = [...source.frames].sort((a, b) => a.timestamp - b.timestamp);
  const K = source.expectedPeople;
  const hz = source.sampleFps || source.identity?.detectionFps || 10;
  const imageSize = sortedFrames[0].imageSize ?? source.nativeDiagnostics?.imageSize ?? { width: 1280, height: 720 };
  const durationSeconds = sortedFrames.length >= 2
    ? sortedFrames[sortedFrames.length - 1].timestamp - sortedFrames[0].timestamp
    : 0;

  // Reconstruct IdentityRawFrame[] and VideoDetectionResult from detectionCandidates (or persons fallback)
  const rawFrames: IdentityRawFrame[] = [];
  const detFrames: VideoDetectionResult["frames"] = [];
  for (let idx = 0; idx < sortedFrames.length; idx += 1) {
    const f = sortedFrames[idx];
    const cands = (f.detectionCandidates && f.detectionCandidates.length > 0)
      ? f.detectionCandidates
      : f.persons.map((p) => ({
        confidence: p.confidence,
        keypoints: [],
        bbox: p.bbox,
        footPoint: p.footPoint,
      }));
    const validCands = cands.filter((c) => c.bbox && c.bbox.x2 > c.bbox.x1 && c.bbox.y2 > c.bbox.y1);
    rawFrames.push({
      frameIndex: f.frameIndex ?? idx,
      pts: f.timestamp,
      detections: validCands.map((c) => ({
        bbox: [c.bbox!.x1, c.bbox!.y1, c.bbox!.x2, c.bbox!.y2] as [number, number, number, number],
        score: c.confidence,
        hist: null,
        valid: null,
        ...(c.keypoints && c.keypoints.length > 0 ? { keypoints: c.keypoints } : {}),
      })),
    });
    detFrames.push({
      timestamp: f.timestamp,
      detections: validCands.map((c) => ({
        bbox: { ...c.bbox! },
        score: c.confidence,
        footPoint: c.footPoint ? { ...c.footPoint } : { x: (c.bbox!.x1 + c.bbox!.x2) / 2, y: c.bbox!.y2 },
        hist: null,
        valid: null,
        ...(c.keypoints && c.keypoints.length > 0 ? { keypoints: c.keypoints } : {}),
      })),
    });
  }
  const detection: VideoDetectionResult = {
    source: source.identity?.detectionSource ?? "native",
    engine: source.engine ?? "coreml",
    platform: source.platform ?? "ios",
    model: source.model ?? "pose-960-coreml",
    detectionFps: hz,
    durationSeconds,
    imageSize,
    frames: detFrames,
  };

  const mainVideo = prepareIdentityVideo(rawFrames, imageSize, { hz, colourCues: false, tracking: "auto" });
  const truth: DanceIdentityTruth | null = truthPath && fs.existsSync(truthPath)
    ? (JSON.parse(fs.readFileSync(truthPath, "utf8")) as DanceIdentityTruth)
    : null;

  let clicks: AnchorClicks[] = [];
  let picks: AnchorPickRecord[] = [];
  if (clicksMode === "recorded") {
    const anchorTimes = source.identity?.anchorTimes ?? [];
    for (const t of anchorTimes) {
      const click = truth
        ? clicksFromDanceTruthAt(mainVideo, truth, t) ?? clicksFromDanceFrameAt(mainVideo, sortedFrames, K, t)
        : clicksFromDanceFrameAt(mainVideo, sortedFrames, K, t);
      if (click) {
        clicks.push(click);
        picks.push({ time: round2(t), reason: "recorded", usableClicks: click.points.length });
      }
    }
  } else {
    const auto = runAutoAnchors(
      mainVideo,
      undefined,
      "main-only",
      K,
      durationSeconds,
      maxAnchors,
      (time) => (truth
        ? (isGridTime(mainVideo, time)
          ? clicksFromDanceTruthAt(mainVideo, truth, time) ?? clicksFromDanceFrameAt(mainVideo, sortedFrames, K, time)
          : clicksFromDanceTruthAt(mainVideo, truth, time, 0.15))
        : clicksFromDanceFrameAt(mainVideo, sortedFrames, K, time)),
    );
    clicks = auto.clicks;
    picks = auto.picks;
  }

  const result = runIdentity(mainVideo, K, clicks);
  if (clicksMode === "recorded") {
    picks = result.anchorFrameTimes.map((t, i) => ({
      time: round2(t),
      reason: "recorded",
      usableClicks: result.usableClicks[i] ?? 0,
    }));
  }

  const poseFrames = fillUnlabelledByElimination(
    buildIdentityPoseFrames(detection, result.labels, K, hz),
    K,
    hz,
  );
  const guessedFrames = poseFrames.filter((f) =>
    f.persons.some((p) => p.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6),
  ).length;
  const scoredFrames = poseFramesToScoredFrames(poseFrames, imageSize);
  const startPts = sortedFrames[0].timestamp;
  const endPts = sortedFrames[sortedFrames.length - 1].timestamp;
  const { maxAnchorGapS, maxInteriorAnchorGapS } = computeAnchorGaps(result.anchorFrameTimes, startPts, endPts);

  const scored = truth
    ? scoreDanceTruth(truth, scoredFrames, result.anchorFrameTimes, mainVideo.medianHeight, hz)
    : { cells: 0, correct: 0, errors: 0, missing: 0, missingWithBox: 0, overlap: 0, phantom: 0, idSwitches: 0, longestErrorS: 0, occludedCells: 0, errorsLowConfidence: 0 };

  const metrics: IdentityEvalMetrics = {
    hasTruth: truth !== null,
    cells: scored.cells,
    correct: scored.correct,
    accuracy: accuracyOf(scored.correct, scored.cells),
    errors: scored.errors,
    missing: scored.missing,
    missingWithBox: scored.missingWithBox,
    overlap: scored.overlap,
    phantom: scored.phantom,
    idSwitches: scored.idSwitches,
    longestErrorS: scored.longestErrorS,
    occludedCells: scored.occludedCells,
    errorsLowConfidence: scored.errorsLowConfidence,
    anchorCount: result.anchorFrameTimes.length,
    anchorTimes: result.anchorFrameTimes.map((t) => round2(t)),
    maxAnchorGapS,
    maxInteriorAnchorGapS,
    guessedFrames,
    totalFrames: poseFrames.length,
    guessedFrameRatio: poseFrames.length > 0 ? round4(guessedFrames / poseFrames.length) : 0,
    rawLabelCoverage: round4(labelCoverage(result.labels, mainVideo.frameCount, K)),
  };

  return {
    asset: path.basename(inputPath),
    sourceKind: "dance",
    mode: "main-only",
    clicksMode,
    expectedPeople: K,
    durationSeconds: round2(durationSeconds),
    frameCount: mainVideo.frameCount,
    anchors: picks,
    stats: result.stats,
    metrics,
  };
}

function summarizeReport(assets: IdentityAssetReport[], mode: RunMode, clicksMode: ClickMode): IdentityReplayReport {
  let totalCells = 0;
  let totalCorrect = 0;
  let totalErrors = 0;
  let totalMissing = 0;
  let totalOverlap = 0;
  let totalOccluded = 0;
  let totalErrorsLowConfidence = 0;
  let totalIdSwitches = 0;
  let maxLongestErrorS = 0;
  let sumGuessed = 0;
  for (const a of assets) {
    const m = a.metrics;
    totalCells += m.cells;
    totalCorrect += m.correct;
    totalErrors += m.errors;
    totalMissing += m.missing;
    totalOverlap += m.overlap;
    totalOccluded += m.occludedCells ?? 0;
    totalErrorsLowConfidence += m.errorsLowConfidence ?? 0;
    totalIdSwitches += m.idSwitches;
    maxLongestErrorS = Math.max(maxLongestErrorS, m.longestErrorS);
    sumGuessed += m.guessedFrameRatio;
  }
  return {
    schema: "choreostage-identity-replay-v1",
    generatedAt: new Date().toISOString(),
    mode,
    clicksMode,
    assets,
    summary: {
      totalCells,
      totalCorrect,
      totalErrors,
      totalMissing,
      totalOverlap,
      totalOccluded,
      totalErrorsLowConfidence,
      overallAccuracy: accuracyOf(totalCorrect, totalCells),
      totalIdSwitches,
      maxLongestErrorS: round2(maxLongestErrorS),
      meanGuessedFrameRatio: assets.length > 0 ? round4(sumGuessed / assets.length) : 0,
    },
  };
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function fmtDelta(cur: number, base: number, isPct = false): string {
  const diff = cur - base;
  if (Math.abs(diff) < 1e-9) return "";
  const sign = diff > 0 ? "+" : "";
  return isPct ? ` (${sign}${(diff * 100).toFixed(1)}pp)` : ` (${sign}${Number.isInteger(diff) ? diff : diff.toFixed(1)})`;
}

export function formatIdentityReportTable(report: IdentityReplayReport, baseline?: IdentityReplayReport): string {
  const baseByAsset = new Map((baseline?.assets ?? []).map((a) => [a.asset, a]));
  const lines: string[] = [
    `| 视频 | 正确率 | 正确/格 | 错认 | 缺号 | 被挡格 | 重叠 | 对调 | 最长错(s) | 点名数 | 最大无锚窗(s) | 猜号帧% | 原始覆盖% | 错认中待确认 |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
  ];
  for (const a of report.assets) {
    const m = a.metrics;
    const b = baseByAsset.get(a.asset)?.metrics;
    const accCell = m.hasTruth ? `${pct(m.accuracy)}${b?.hasTruth ? fmtDelta(m.accuracy, b.accuracy, true) : ""}` : "无真值";
    const corCell = m.hasTruth ? `${m.correct}/${m.cells}` : "-";
    const errCell = m.hasTruth ? `${m.errors}${b?.hasTruth ? fmtDelta(m.errors, b.errors) : ""}` : "-";
    const misCell = m.hasTruth ? `${m.missing}${b?.hasTruth ? fmtDelta(m.missing, b.missing) : ""}` : "-";
    const ovlCell = m.hasTruth ? `${m.overlap}` : "-";
    const occCell = m.hasTruth ? `${m.occludedCells ?? 0}` : "-";
    const lowCell = m.hasTruth ? `${m.errorsLowConfidence ?? 0}/${m.errors}` : "-";
    const swCell = m.hasTruth ? `${m.idSwitches}${b?.hasTruth ? fmtDelta(m.idSwitches, b.idSwitches) : ""}` : "-";
    const lngCell = m.hasTruth ? `${m.longestErrorS.toFixed(1)}` : "-";
    const gapCell = `${m.maxAnchorGapS.toFixed(1)} (内${m.maxInteriorAnchorGapS.toFixed(1)})`;
    const gssCell = `${pct(m.guessedFrameRatio)}${b ? fmtDelta(m.guessedFrameRatio, b.guessedFrameRatio, true) : ""}`;
    lines.push(
      `| ${a.asset} | ${accCell} | ${corCell} | ${errCell} | ${misCell} | ${occCell} | ${ovlCell} | ${swCell} | ${lngCell} | ${m.anchorCount} | ${gapCell} | ${gssCell} | ${pct(m.rawLabelCoverage)} | ${lowCell} |`,
    );
  }
  if (report.assets.length > 1) {
    const s = report.summary;
    const bs = baseline?.summary;
    lines.push(
      `| **合计** | **${pct(s.overallAccuracy)}${bs ? fmtDelta(s.overallAccuracy, bs.overallAccuracy, true) : ""}** | **${s.totalCorrect}/${s.totalCells}** | **${s.totalErrors}${bs ? fmtDelta(s.totalErrors, bs.totalErrors) : ""}** | **${s.totalMissing}${bs ? fmtDelta(s.totalMissing, bs.totalMissing) : ""}** | **${s.totalOccluded ?? 0}** | **${s.totalOverlap}** | **${s.totalIdSwitches}** | **${s.maxLongestErrorS.toFixed(1)}** | - | - | **${pct(s.meanGuessedFrameRatio)}** | - | **${s.totalErrorsLowConfidence ?? 0}/${s.totalErrors}** |`,
    );
  }
  return lines.join("\n");
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = findRepoRoot();
  const assets: IdentityAssetReport[] = [];
  let effectiveMode: RunMode = args.mode ?? (args.dev ? "app" : "main-only");

  if (args.dev) {
    const list = args.assets ?? DEV_ASSETS;
    for (const asset of list) {
      assets.push(evaluateDevAsset(asset, repoRoot, effectiveMode, args.clicksMode, args.maxAnchors));
    }
  } else if (args.inputPath) {
    if (args.inputPath.endsWith(".json")) {
      const asset = path.basename(args.inputPath, ".json");
      effectiveMode = args.mode ?? "app";
      assets.push(evaluateDevAsset(asset, repoRoot, effectiveMode, args.clicksMode, args.maxAnchors));
    } else {
      effectiveMode = "main-only";
      assets.push(evaluateDanceFile(args.inputPath, args.truthPath, args.clicksMode, args.maxAnchors));
    }
  }

  const report = summarizeReport(assets, effectiveMode, args.clicksMode);
  const baseline = args.baselinePath
    ? (JSON.parse(fs.readFileSync(args.baselinePath, "utf8")) as IdentityReplayReport)
    : undefined;

  if (args.outPath) {
    fs.mkdirSync(path.dirname(path.resolve(args.outPath)), { recursive: true });
    fs.writeFileSync(args.outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  console.log(`\n=== replay:identity (mode=${report.mode}, clicks=${report.clicksMode}) ===\n`);
  console.log(formatIdentityReportTable(report, baseline));
  console.log("\n点名明细：");
  for (const a of report.assets) {
    const detail = a.anchors.map((p) => `${p.time.toFixed(1)}s[${p.reason ?? "-"},u=${p.usableClicks}]`).join(", ");
    console.log(`  ${a.asset}: (${a.anchors.length} 次) ${detail}`);
  }
}

if (require.main === module) {
  main();
}
