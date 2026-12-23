/**
 * 用 App 自己的 TypeScript 识别管线重放电脑端检测输出（run_model.py --video 的 JSON），
 * 输出身份、站定段、队形、覆盖率、跳变、矛盾事件与真值指标。
 *
 * 调用链与 App 完全一致（src/hooks/useAutoFormationAnalysis.ts）：
 *   normalizeVideoDetectionResponse → toIdentityFrames → prepareIdentityVideo
 *   → identityPrecheck / deriveIdentityPrecheckTier → runIdentity（默认开颜色）
 *   → buildAnchoredAnalysisRun → withMergeEvents
 *
 * 点名来源：
 *   1. --clicks-from <ref.dance | fixture.json | sparse-truth.json>
 *      - ITZY 用 itzy.dance 里的 6 次真实点名；
 *      - 有身份真值的视频可用研究 fixture（.tmp-tests/identity-port/fixtures/<id>.json）或直接用稀疏真值检查点；
 *   2. 若未传 --clicks-from 但传了 --sparse-truth：优先复用对应 fixture 的点名，否则直接从真值检查点取点名；
 *   3. 两者都不传时进入“仅检测层”模式（mode = "detection-only"），只输出检测层指标。
 *
 * 构建与运行：
 *   node tools/pose-eval/build.mjs
 *   node tools/pose-eval/.build/tools/pose-eval/app_replay.js --detection <det.json> --out <out.json>
 *        [--video-id <id>] [--clicks-from <path>] [--calibration-from <path>]
 *        [--expected K] [--colour on|off] [--holds-truth <json>] [--sparse-truth <asset|path>]
 *        [--save-dance] [--osnet-dir <dir> --appearance osnet|fused|colour] [--osnet-stride N]
 *        [--sample-plan all|A|B|C] [--plan-offset <0..1>]
 *        [--fp-unified 0|1] [--fp-stitch-appearance 0|1] [--fp-veto 0|1] [--fp-veto-beta <x>] [--fp-assign-margin off|<x>]
 *
 * 派活单 D：--osnet-dir 给了且 --appearance 是 osnet / fused 时，读 <dir>/<video-id>.osnet.json/.bin（osnet_features.py 的输出）
 * 把特征挂到检测上，颜色那一路（colourFallback 和预检）改用特征余弦 / 融合。不给时与以前完全一样。
 *
 * 派活单 E：
 * - --sample-plan A|B|C：先建主模型 video → planAppearanceSamples 定出要哪些截图 → 旁路文件里只挂这些框的特征
 *   （其余的字段都不存在，管线读不到）。默认 all = 派活单 D 的做法（每帧每框都挂）。--plan-offset 把取样格起点错开
 *   （只评测用，量结果对取样位置有多敏感）。输出 summary.osnet.planned / attached，不等就报错退出。
 * - --fp-*：特征路径（src/cv/identity/featurePath.ts）的开关和门槛，不给 = 用默认值。--fp-unified 0 = 派活单 D 的行为。
 */
import { replayReviewRun } from "./replayReviewSource";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  ANCHOR_CHOICE_MIN_GAP_S,
  initialAnchorCount,
  labelCoverage,
} from "../../src/cv/anchorChoice";
import {
  identityPrecheck,
  planAppearanceSamples,
  prepareIdentityVideo,
  runIdentity,
  type AnchorClicks,
  type AppearanceSamplePlan,
  type FeaturePathParams,
} from "../../src/cv/identity";
import { SAMPLE_PLAN_BUDGETS } from "../../src/cv/identity/samplePlan";
import { cleanClicks, filterMirrorDetections } from "../../src/cv/mirrorExclusion";
import { ANALYSIS_SAMPLE_FPS, buildAnchoredAnalysisRun } from "../../src/cv/identityAnalysis";
import {
  GUESSED_IDENTITY_CONFIDENCE,
  buildIdentityPoseFrames,
  fillUnlabelledByElimination,
  staticEdgeGhosts,
  toIdentityFrames,
} from "../../src/cv/identityFrames";
import { frameMotionOf, maxHeldDancersFor } from "../../src/cv/holdSegmentation";
import { deriveIdentityPrecheckTier } from "../../src/cv/precheckVerdict";
import { withMergeEvents } from "../../src/cv/runCorrections";
import { normalizeVideoDetectionResponse } from "../../src/native/videoDetection";
import type { StageCalibration } from "../../src/types";
import type { AutoFormationAnalysisRun, NativePosePoint } from "../../src/types/nativePose";
import type { VideoDetectionResult } from "../../src/types/videoDetection";
import { computeTruthMetrics, representativesInTransition, type HoldTruth } from "../replay/metrics";
import {
  accuracyOf,
  deriveSparseFromDense,
  loadDevTruth,
  poseFramesToScoredFrames,
  scoreSparseTruth,
  type ScoreOutcome,
} from "../replay/identity/scoring";
import type { SparseTruth } from "../replay/identity/types";
import { attachEmbeddings, loadOsnetSidecar } from "./osnetSidecar";
import { perturbSamplePlan } from "./planPerturbation";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyJson = any;

interface CheckpointScoreRow {
  pts: number;
  cells: number;
  correct: number;
  errors: number;
  missing: number;
  overlap: number;
  phantom: number;
  occludedCells: number;
}

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function readJson(filePath: string): AnyJson {
  return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function findRepoRoot(): string {
  let dir = __dirname;
  while (!(fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "src")))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error("无法定位仓库根目录");
    dir = up;
  }
  return dir;
}

/** 从稀疏真值检查点构造中立点名（当没有 fixture 时使用，固定间距不依赖模型检测）。 */
function clicksFromSparseTruthCheckpoints(truth: SparseTruth, durationSeconds: number): AnchorClicks[] {
  const sorted = [...truth.checkpoints].sort((a, b) => a.pts - b.pts);
  const candidates: Array<{ pts: number; visible: number; points: AnchorClicks["points"] }> = [];
  for (const cp of sorted) {
    const entries = Object.entries(cp.dancers).sort((a, b) => Number(a[0]) - Number(b[0]));
    if (entries.some(([, info]) => info.state === "uncertain")) continue;
    const points: AnchorClicks["points"] = [];
    for (const [dStr, info] of entries) {
      if (info.state === "visible" && info.point_xy_norm) {
        points.push({ dancer: Number(dStr), x: info.point_xy_norm[0], y: info.point_xy_norm[1] });
      }
    }
    if (points.length > 0) {
      candidates.push({ pts: cp.pts, visible: points.length, points });
    }
  }
  if (candidates.length === 0) return [];
  const full = candidates.filter((c) => c.visible >= truth.K);
  const pool = full.length > 0 ? full : candidates;
  const targetCount = durationSeconds < 20
    ? 1
    : Math.min(initialAnchorCount(durationSeconds), pool.length);

  if (targetCount >= pool.length) {
    return pool.map((c) => ({ pts: c.pts, points: c.points }));
  }
  const chosen: typeof pool = [];
  const firstPts = pool[0].pts;
  const lastPts = pool[pool.length - 1].pts;
  const span = Math.max(0, lastPts - firstPts);
  for (let i = 0; i < targetCount; i += 1) {
    const ideal = targetCount === 1 ? firstPts + span * 0.5 : firstPts + (span * i) / (targetCount - 1);
    let best: (typeof pool)[number] | null = null;
    let bestDist = Infinity;
    for (const cand of pool) {
      if (chosen.some((c) => Math.abs(c.pts - cand.pts) < Math.min(ANCHOR_CHOICE_MIN_GAP_S, span / Math.max(1, targetCount)))) {
        continue;
      }
      const dist = Math.abs(cand.pts - ideal);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
    if (best) chosen.push(best);
  }
  chosen.sort((a, b) => a.pts - b.pts);
  return chosen.map((c) => ({ pts: c.pts, points: c.points }));
}

function loadSparseTruthFlexible(
  spec: string,
  imageSize: [number, number],
  repoRoot: string,
): { truth: SparseTruth; truthPath: string; assetId: string } {
  const direct = path.resolve(spec);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    const raw = readJson(direct);
    if (Array.isArray(raw.checkpoints)) {
      const truth = raw as SparseTruth;
      return { truth, truthPath: direct, assetId: truth.source_id || path.basename(direct) };
    }
    if (Array.isArray(raw.frames)) {
      const truth = deriveSparseFromDense(raw, imageSize);
      return { truth, truthPath: direct, assetId: truth.source_id || path.basename(direct) };
    }
    throw new Error(`无法识别的身份真值文件格式：${direct}`);
  }
  const loaded = loadDevTruth(spec, imageSize, repoRoot);
  return { truth: loaded.truth, truthPath: loaded.truthPath, assetId: spec };
}

function computeDetectionLayerMetrics(detection: VideoDetectionResult, expectedPeople?: number) {
  const ghost = staticEdgeGhosts(detection);
  let totalBoxes = 0;
  let filteredBoxes = 0;
  let edgeGhostBoxes = 0;
  let ankleTotal = 0;
  let ankleGe03 = 0;
  let under = 0;
  let over = 0;

  for (const frame of detection.frames) {
    const count = frame.detections.length;
    totalBoxes += count;
    if (expectedPeople && expectedPeople >= 1) {
      if (count < expectedPeople) under += 1;
      if (count > expectedPeople) over += 1;
    }
    for (const det of frame.detections) {
      if (ghost(det.bbox)) {
        edgeGhostBoxes += 1;
      } else {
        filteredBoxes += 1;
      }
      for (const kp of det.keypoints ?? []) {
        if (kp.name === "left_ankle" || kp.name === "right_ankle") {
          ankleTotal += 1;
          if (kp.score >= 0.3) ankleGe03 += 1;
        }
      }
    }
  }
  const nFrames = Math.max(1, detection.frames.length);
  return {
    detectionFrames: detection.frames.length,
    durationSeconds: round4(detection.durationSeconds),
    totalBoxes,
    filteredBoxes,
    edgeGhostBoxes,
    ankleScoreGe03Ratio: ankleTotal > 0 ? round4(ankleGe03 / ankleTotal) : null,
    ...(expectedPeople && expectedPeople >= 1
      ? {
          expectedPeople,
          framesUnderK: under,
          framesOverK: over,
          underRatio: round4(under / nFrames),
          overRatio: round4(over / nFrames),
        }
      : {}),
  };
}

/**
 * 派活单 B 诊断：没出卡的时间按原因分摊（秒）。重新跑一遍 frameMotionOf（和管线同一份帧、同一 K），逐帧归类：
 * - empty：这一帧一个编号都没有；
 * - missing：缺的人超过 maxHeldDancersFor(K)（认人留空 / 出画，进不了队形）；
 * - moving：站定门限 / 切段判成过渡（hold = null）；
 * - short：在站定段里但这段（或被缺人切开后）不够 1.5 秒、或后面合并 / 截断丢掉。
 */
function coverageLossOf(frames: AutoFormationAnalysisRun["frames"], segs: AutoFormationAnalysisRun["segments"], K: number) {
  const motion = frameMotionOf(frames, K);
  const maxHeld = maxHeldDancersFor(K);
  const sorted = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const loss = { empty: 0, missing: 0, moving: 0, short: 0 };
  const gaps: Array<{ start: number; end: number; reason: string }> = [];
  // 缺人帧按「缺几个人」分摊秒数；fresh：缺的人都在 3 秒内露过面（还能用不旧的位置顶上）。
  const missingByCount: Record<string, number> = {};
  let missingFresh = 0;
  let missingInHold = 0;
  const lastSeen = new Map<number, number>();
  for (let i = 0; i < sorted.length; i += 1) {
    const frame = sorted[i];
    const dt = i + 1 < sorted.length ? sorted[i + 1].timestamp - frame.timestamp : 0;
    for (const p of frame.persons) if (p.targetDancerId !== undefined) lastSeen.set(p.targetDancerId, frame.timestamp);
    if (segs.some((s) => frame.timestamp >= s.startTime - 1e-6 && frame.timestamp <= s.endTime + 1e-6)) continue;
    const labelled = frame.persons.filter((p) => p.targetDancerId !== undefined).length;
    const m = motion.get(frame.timestamp);
    const reason = labelled === 0 ? "empty" : K - labelled > maxHeld && !m?.stack ? "missing" : !m || m.hold === null ? "moving" : "short";
    loss[reason as keyof typeof loss] += dt;
    if (reason === "missing") {
      const n = K - labelled;
      missingByCount[n] = (missingByCount[n] ?? 0) + dt;
      const present = new Set(frame.persons.map((p) => p.targetDancerId));
      let fresh = true;
      for (let id = 1; id <= K; id += 1) {
        if (present.has(id)) continue;
        const seen = lastSeen.get(id);
        if (seen === undefined || frame.timestamp - seen > 3) fresh = false;
      }
      if (fresh) missingFresh += dt;
      if (m && m.hold !== null) missingInHold += dt;
    }
    const last = gaps[gaps.length - 1];
    if (last && last.reason === reason && frame.timestamp - last.end <= 0.15) last.end = frame.timestamp;
    else gaps.push({ start: frame.timestamp, end: frame.timestamp, reason });
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    empty: r2(loss.empty), missing: r2(loss.missing), missingFresh: r2(missingFresh), missingInHold: r2(missingInHold),
    missingByCount: Object.fromEntries(Object.entries(missingByCount).map(([k, v]) => [k, r2(v)])), moving: r2(loss.moving), short: r2(loss.short),
    longGaps: gaps.filter((g) => g.end - g.start >= 2).map((g) => `${g.reason}:${r2(g.start)}-${r2(g.end)}`),
  };
}

/**
 * 特征路径里验过的原子段（从 debug 里的 FrozenResult.veto 取；没有时为空）：否决 / 存疑 / 没问题（ok）的逐段列出
 * （feature_veto_margins.mjs 用它看余量分布、定否决门槛），两侧证实和没法验的只在 vetoSkipped 里记个数。
 */
function vetoList(debug: unknown): Array<{ start: number; end: number; label: number; other: number; m: number; samples: number; verdict: string; after?: number | null }> {
  const veto = (debug as { veto?: { checks: Array<{ start: number; end: number; label: number; other: number; m: number; samples: number; verdict: string; after?: number | null }> } } | undefined)?.veto;
  if (!veto) return [];
  return veto.checks
    .filter((c) => c.verdict === "veto" || c.verdict === "doubt" || c.verdict === "ok")
    .map((c) => ({ start: round4(c.start), end: round4(c.end), label: c.label, other: c.other, m: round4(c.m), samples: c.samples, verdict: c.verdict, ...(c.after !== undefined ? { after: c.after } : {}) }));
}

function vetoSkipped(debug: unknown): { confirmed: number; untested: number } {
  const veto = (debug as { veto?: { checks: Array<{ verdict: string }> } } | undefined)?.veto;
  const count = (v: string) => (veto ? veto.checks.filter((c) => c.verdict === v).length : 0);
  return { confirmed: count("confirmed"), untested: count("untested") };
}

function main(): void {
  const detectionPath = arg("--detection");
  const outPath = arg("--out");
  if (!detectionPath || !outPath) {
    throw new Error("用法：app_replay --detection <det.json> --out <out.json> [--clicks-from <path>] [--sparse-truth <asset|path>] [--holds-truth <json>] [--colour on|off]");
  }
  const videoId = arg("--video-id") ?? path.basename(detectionPath, path.extname(detectionPath));
  const colourCues = (arg("--colour") ?? "on") !== "off";
  const clicksFrom = arg("--clicks-from");
  const sparseSpec = arg("--sparse-truth");
  const holdsPath = arg("--holds-truth");
  const expectedArg = arg("--expected");
  const saveDance = hasFlag("--save-dance");
  const osnetDir = arg("--osnet-dir");
  const appearanceArg = (arg("--appearance") ?? (osnetDir ? "osnet" : "colour")) as "colour" | "osnet" | "fused";
  if (!["colour", "osnet", "fused"].includes(appearanceArg)) throw new Error(`--appearance 只能是 colour / osnet / fused：${appearanceArg}`);

  const t0 = Date.now();
  const repoRoot = findRepoRoot();
  const rawDetection = readJson(detectionPath);
  let mirrorExclusion: import("../../src/types").MirrorExclusion | null = null;
  let detection = normalizeVideoDetectionResponse(rawDetection, "coreml");
  const planArg = arg("--sample-plan") ?? "all";
  if (!["all", "A", "B", "C"].includes(planArg)) throw new Error(`--sample-plan 只能是 all / A / B / C：${planArg}`);
  const planOffset = Number(arg("--plan-offset") ?? "0");
  if (!(planOffset >= 0 && planOffset <= 1)) throw new Error(`--plan-offset 要在 0..1 之间：${arg("--plan-offset")}`);
  // 特征路径的开关（不给 = 默认值）
  const featurePath: Partial<FeaturePathParams> = {};
  const flag01 = (name: string): boolean | undefined => {
    const v = arg(name);
    if (v === undefined) return undefined;
    if (v !== "0" && v !== "1") throw new Error(`${name} 只能是 0 / 1：${v}`);
    return v === "1";
  };
  if (flag01("--fp-unified") !== undefined) featurePath.unified = flag01("--fp-unified");
  if (flag01("--fp-stitch-appearance") !== undefined) featurePath.stitchAppearance = flag01("--fp-stitch-appearance");
  if (flag01("--fp-veto") !== undefined) featurePath.veto = flag01("--fp-veto");
  if (arg("--fp-veto-beta") !== undefined) featurePath.vetoBeta = Number(arg("--fp-veto-beta"));
  if (arg("--fp-assign-margin") !== undefined) featurePath.assignMargin = arg("--fp-assign-margin") === "off" ? null : Number(arg("--fp-assign-margin"));
  let osnetInfo: {
    attached: number; withFeature: number; model: string; ms: number; stride?: number;
    plan?: string; planOffset?: number; planned?: number; planStats?: AppearanceSamplePlan["stats"];
  } | null = null;
  const osnetStride = Math.max(1, Number(arg("--osnet-stride") ?? "1"));
  const sidecar = osnetDir && appearanceArg !== "colour" ? loadOsnetSidecar(osnetDir, videoId) : null;

  if (sidecar && planArg === "all") {
    const ts = Date.now();
    const r = attachEmbeddings(detection, rawDetection.frames, sidecar, osnetStride);
    osnetInfo = { ...r, model: sidecar.model, ms: Date.now() - ts, ...(osnetStride > 1 ? { stride: osnetStride } : {}) };
  }
  const imageSizeTuple: [number, number] = [detection.imageSize.width, detection.imageSize.height];

  let loadedTruth: { truth: SparseTruth; truthPath: string; assetId: string } | null = null;
  if (sparseSpec) {
    loadedTruth = loadSparseTruthFlexible(sparseSpec, imageSizeTuple, repoRoot);
  }

  let clicks: AnchorClicks[] = [];
  let clicksSource = "none";
  let K = expectedArg ? Number(expectedArg) : NaN;
  let calibration: StageCalibration | null = null;
  let targetPoints: NativePosePoint[] = [];

  if (clicksFrom) {
    const ref = readJson(clicksFrom);
    const refRun = replayReviewRun<AutoFormationAnalysisRun>(ref);
    mirrorExclusion = (refRun ? refRun.identity?.mirrorExclusion : ref.mirrorExclusion) ?? null;

    if (refRun?.identity?.clicks && Array.isArray(refRun.identity.clicks)) {
      clicks = refRun.identity.clicks as AnchorClicks[];
      clicksSource = "dance";
      if (!Number.isFinite(K)) K = Number(refRun.expectedPeople);
      calibration = (ref.calibration ?? null) as StageCalibration | null;
      targetPoints = (refRun.targetPoints ?? []) as NativePosePoint[];
    } else if (Array.isArray(ref.clicks)) {
      clicks = ref.clicks as AnchorClicks[];
      clicksSource = "fixture";
      if (!Number.isFinite(K)) K = Number(ref.K);
    } else if (Array.isArray(ref.checkpoints)) {
      const truth = ref as SparseTruth;
      clicks = clicksFromSparseTruthCheckpoints(truth, detection.durationSeconds);
      clicksSource = "sparse-truth";
      if (!Number.isFinite(K)) K = Number(truth.K);
    } else {
      throw new Error(`--clicks-from 文件里找不到 clicks / checkpoints：${clicksFrom}`);
    }
  } else if (loadedTruth) {
    const fixturePath = path.join(repoRoot, ".tmp-tests", "identity-port", "fixtures", `${loadedTruth.assetId}.json`);
    if (fs.existsSync(fixturePath)) {
      const fix = readJson(fixturePath);
      if (Array.isArray(fix.clicks) && fix.clicks.length > 0) {
        clicks = fix.clicks as AnchorClicks[];
        clicksSource = "fixture-auto";
        if (!Number.isFinite(K)) K = Number(fix.K);
      }
    }
    if (clicks.length === 0) {
      clicks = clicksFromSparseTruthCheckpoints(loadedTruth.truth, detection.durationSeconds);
      clicksSource = "sparse-truth-auto";
      if (!Number.isFinite(K)) K = Number(loadedTruth.truth.K);
    }
  }

  const unfilteredDetection = detection;
  detection = filterMirrorDetections(detection, mirrorExclusion);

  if (arg("--calibration-from")) {
    const calRef = readJson(arg("--calibration-from")!);
    calibration = (calRef?.calibration ?? null) as StageCalibration | null;
  }

  const detLayer = computeDetectionLayerMetrics(detection, Number.isFinite(K) ? K : undefined);

  // 无点名时：只出检测层指标
  if (clicks.length === 0) {
    const pipelineMs = Date.now() - t0;
    const out = {
      videoId,
      mode: "detection-only",
      colourCues,
      clicksSource,
      summary: {
        model: detection.model,
        ...detLayer,
        pipelineMs,
      },
      segments: [],
      formations: [],
      holds: null,
      identity: null,
      identityCheckpoints: null,
    };
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(out, null, 1)}\n`, "utf8");
    console.log(JSON.stringify(out.summary));
    return;
  }

  if (!Number.isFinite(K) || K < 1) {
    throw new Error(`无法确定舞者人数 K，请通过 --expected 指定`);
  }

  // 与 App 完全一致的识别管线
  let identityFrames = toIdentityFrames(detection);
  const video = prepareIdentityVideo(identityFrames, detection.imageSize, {
    hz: detection.detectionFps,
    colourCues: false,
    tracking: "auto",
  });
  clicks = cleanClicks(clicks,unfilteredDetection,mirrorExclusion,video);
  if (sidecar && planArg !== "all") {
    // 派活单 E：按取样计划挂特征。计划只看主模型 video 和点名（不碰特征）；计划外的框不挂。
    const ts = Date.now();
    const perVetoAtom = arg("--plan-per-veto-atom");
    const plan = planAppearanceSamples(video, K, clicks, perturbSamplePlan({
      ...SAMPLE_PLAN_BUDGETS[planArg as "A" | "B" | "C"],
      ...(planOffset ? { offset: planOffset } : {}),
      ...(perVetoAtom === undefined ? {} : { perVetoAtom: Number(perVetoAtom) }),
    }, video.score, arg("--plan-perturb")));
    const wanted = new Set(plan.boxes.map((b) => b.pos * 65536 + b.det));
    const r = attachEmbeddings(detection, rawDetection.frames, sidecar, {
      stride: osnetStride,
      only: (_t, detIndex, frameIndex) => wanted.has(frameIndex * 65536 + detIndex),
    });
    osnetInfo = {
      ...r, model: sidecar.model, ms: Date.now() - ts, ...(osnetStride > 1 ? { stride: osnetStride } : {}),
      plan: planArg, ...(planOffset ? { planOffset } : {}), planned: plan.boxes.length, planStats: plan.stats,
    };
    if (osnetStride === 1 && r.attached !== plan.boxes.length) {
      throw new Error(`取样计划要 ${plan.boxes.length} 张，旁路文件里只挂上 ${r.attached} 张（计划内的框必须都有特征）`);
    }
    identityFrames = toIdentityFrames(detection);
  }
  const colourVideo = colourCues
    ? prepareIdentityVideo(identityFrames, detection.imageSize, {
      hz: detection.detectionFps,
      ...(osnetInfo ? { appearance: appearanceArg } : {}),
    })
    : undefined;
  const precheck = identityPrecheck(colourVideo ?? video, K, clicks);
  const verdict = deriveIdentityPrecheckTier(K, precheck, { colourCues });
  const hasFeaturePathArgs = Object.keys(featurePath).length > 0;
  const result = runIdentity(video, K, clicks, colourVideo
    ? { colourFallback: colourVideo, ...(osnetInfo ? { debug: true } : {}), ...(hasFeaturePathArgs ? { featurePath } : {}) }
    : undefined);
  const anchorTimes = result.anchorFrameTimes.length === clicks.length
    ? result.anchorFrameTimes
    : clicks.map((c) => c.pts);
  if (process.argv.includes("--identity-only") && loadedTruth) {
    const fps = ANALYSIS_SAMPLE_FPS;
    const frames = fillUnlabelledByElimination(buildIdentityPoseFrames(detection, result.labels, K, fps, result.excludedDetections), K, fps);
    const scoredFrames = poseFramesToScoredFrames(frames, detection.imageSize);
    const outcome = scoreSparseTruth(loadedTruth.truth, scoredFrames, result.anchorFrameTimes);
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify({
      videoId, ...outcome, featureShots: osnetInfo?.attached ?? null, vetoCuts: result.stats.vetoCuts ?? null,
      identityScoring: { truth: loadedTruth.truth, anchorFrameTimes: result.anchorFrameTimes, scoredFrames },
    }), "utf8");
    return;
  }
  const analysis: AutoFormationAnalysisRun = withMergeEvents(
    buildAnchoredAnalysisRun({
      mirrorExclusion,
      unidentifiedHolds: arg("--unidentified-holds") === undefined ? undefined : arg("--unidentified-holds") !== "0",
      detection,
      inputUri: detectionPath,
      expectedPeople: K,
      labels: result.labels, excludedDetections: result.excludedDetections,
      anchorTimes,
      usableClicks: result.usableClicks,
      consistencyCuts: result.cuts,
      precheck,
      tier: verdict.tier,
      colourCues,
      tracking: "auto",
      targetPoints,
      calibration,
      clicks,
    }),
    result.mergeEvents,
  );
  const pipelineMs = Date.now() - t0;

  const frames = analysis.frames;
  const guessedFrames = frames.filter((f) =>
    f.persons.some((p) => p.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6),
  ).length;

  // 跳变：同一编号 0.3 秒内地面点跳 >= 0.5 框高
  let jumps = 0;
  const lastOf = new Map<number, { t: number; x: number; y: number; h: number }>();
  for (const frame of frames) {
    for (const person of frame.persons) {
      const id = person.targetDancerId;
      if (id === undefined || !person.footPoint || !person.bbox) continue;
      const h = Math.max(1, person.bbox.y2 - person.bbox.y1);
      const prev = lastOf.get(id);
      if (prev && frame.timestamp > prev.t && frame.timestamp - prev.t <= 0.3 + 1e-6) {
        const dist = Math.hypot(person.footPoint.x - prev.x, person.footPoint.y - prev.y) / Math.max(h, prev.h);
        if (dist >= 0.5) jumps += 1;
      }
      lastOf.set(id, { t: frame.timestamp, x: person.footPoint.x, y: person.footPoint.y, h });
    }
  }
  const minutes = Math.max(1e-6, detection.durationSeconds / 60);

  const sortedSegs = [...analysis.segments].sort((a, b) => a.startTime - b.startTime);
  let duplicateNeighbours = 0;
  let longTransitions10s = 0;
  let maxTransitionS = 0;
  for (let i = 1; i < sortedSegs.length; i += 1) {
    const gap = Math.max(0, sortedSegs[i].startTime - sortedSegs[i - 1].endTime);
    if (gap >= 10 - 1e-6) longTransitions10s += 1;
    if (gap > maxTransitionS) maxTransitionS = gap;
    const a = sortedSegs[i - 1].dancers;
    const b = sortedSegs[i].dancers;
    const dists: number[] = [];
    for (const da of a) {
      const db = b.find((item) => item.id === da.id);
      if (db) dists.push(Math.hypot(da.x - db.x, da.y - db.y));
    }
    if (dists.length > 0) {
      const meanDist = dists.reduce((sum, v) => sum + v, 0) / dists.length;
      const maxDist = Math.max(...dists);
      if (meanDist < 6.5 && maxDist < 10) duplicateNeighbours += 1;
    }
  }
  const coverageLoss = coverageLossOf(frames, sortedSegs, K);
  const repInTransitionTimes = representativesInTransition(frames, sortedSegs);
  const stackFormations = sortedSegs.filter((s) => s.stacked || s.holdSource === "stack").length;
  const leadGapS = sortedSegs.length > 0 ? Math.round(sortedSegs[0].startTime * 100) / 100 : Math.round(detection.durationSeconds * 100) / 100;
  const tailGapS = sortedSegs.length > 0
    ? Math.round(Math.max(0, detection.durationSeconds - sortedSegs[sortedSegs.length - 1].endTime) * 100) / 100
    : Math.round(detection.durationSeconds * 100) / 100;

  const summary = {
    model: detection.model,
    colourCues,
    ...(osnetInfo ? {
      appearance: colourVideo?.appearanceMode ?? "colour",
      osnet: osnetInfo,
      appearanceCalibration: colourVideo ? {
        pos: round4(colourVideo.calibration.pos), neg: round4(colourVideo.calibration.neg), source: colourVideo.calibration.source,
        ...(colourVideo.calibration.colourPart ? { colour: { pos: round4(colourVideo.calibration.colourPart.pos), neg: round4(colourVideo.calibration.colourPart.neg), source: colourVideo.calibration.colourPart.source } } : {}),
      } : null,
    } : {}),
    // 派活单 E：走了特征路径（或想走没走成）时记下它的统计；旧路径的输出里没有这一项
    ...(result.stats.featurePath || result.stats.featurePathFallback ? {
      featurePath: {
        ...(hasFeaturePathArgs ? { overrides: featurePath } : {}),
        used: result.stats.featurePath ?? 0,
        fallback: result.stats.featurePathFallback ?? 0,
        vetoTested: result.stats.vetoTested ?? null,
        vetoCuts: result.stats.vetoCuts ?? null,
        vetoDoubts: result.stats.vetoDoubts ?? null,
        vetoReverted: result.stats.vetoReverted ?? null,
        vetoUnresolved: result.stats.vetoUnresolved ?? null,
        labelledDoubt: result.stats.labelledDoubt ?? null,
        assignMarginDropped: result.stats.assignMarginDropped ?? null,
        labelledDetections: result.stats.labelledDetections,
        labelledHard: result.stats.labelledHard,
        labelledAppearance: result.stats.labelledAppearance,
        labelledRule1: result.stats.labelledRule1,
        labelledRule2: result.stats.labelledRule2,
        labelledRule3: result.stats.labelledRule3,
        cuts: result.stats.cuts,
        passes: result.stats.passes,
        appearanceLinks: result.stats.appearanceLinks,
        motionLinks: result.stats.motionLinks,
        ilpFallback: result.stats.ilpFallback,
        ilpLargestComponent: result.stats.ilpLargestComponent,
        calibration: { pos: round4(result.stats.calibrationPos), neg: round4(result.stats.calibrationNeg), fallback: result.stats.calibrationFallback },
        ...(result.stats.featurePath && colourVideo ? {
          precheckUsesSeparateCalibration:
            colourVideo.calibration.pos !== result.stats.calibrationPos ||
            colourVideo.calibration.neg !== result.stats.calibrationNeg ||
            (colourVideo.calibration.source === "fallback") !== Boolean(result.stats.calibrationFallback),
        } : {}),
        veto: vetoList(result.debug),
        vetoSkipped: vetoSkipped(result.debug),
      },
    } : {}),
    clicksSource,
    ...detLayer,
    expectedPeople: K,
    precheck: { S: precheck.S, C: precheck.C, U: precheck.U, X: precheck.X, tier: verdict.tier },
    anchorsUsed: result.anchorFrameTimes.length,
    usableClicks: result.usableClicks,
    labelCoverage: round4(labelCoverage(result.labels, video.frameCount, K)),
    mergeEvents: (result.mergeEvents ?? []).length,
    conflictEvents: (result.conflictEvents ?? []).length,
    guessedFrameRatio: round4(guessedFrames / Math.max(1, frames.length)),
    needsReviewFrameRatio: round4(frames.filter((f) => f.needsReview).length / Math.max(1, frames.length)),
    formations: analysis.formations.length,
    formationsNeedingReview: analysis.formations.filter((f) => f.needsReview).length,
    stackFormations,
    transitions: analysis.formationTransitions.length,
    longTransitions10s,
    maxTransitionS: Math.round(maxTransitionS * 100) / 100,
    leadGapS,
    tailGapS,
    duplicateNeighbours,
    repInTransitionCount: repInTransitionTimes.length,
    repInTransitionTimes,
    identityJumps: jumps,
    identityJumpsPerMin: round4(jumps / minutes),
    coverageLoss,
    pipelineMs,
  };

  const segments = analysis.segments.map((s) => ({
    id: s.linkedFormationId,
    start: s.startTime,
    end: s.endTime,
    rep: s.representativeTime,
    holdSource: s.holdSource ?? null,
    needsReview: s.needsReview,
  }));

  const formations = analysis.formations.map((f) => ({
    id: f.formationId,
    name: f.name,
    shape: f.shape ?? null,
    templateId: f.templateId ?? null,
    needsReview: f.needsReview,
    dancers: f.dancers.map((d) => ({ id: d.id, x: d.x, y: d.y, ...(d.unidentified ? { unidentified: true, identityConfidence: 0 } : {}) })),
    rawDancers: (f.rawDancers ?? f.dancers).map((d) => ({ id: d.id, x: d.x, y: d.y, ...(d.unidentified ? { unidentified: true, identityConfidence: 0 } : {}) })),
  }));

  let holds: AnyJson = null;
  if (holdsPath) {
    holds = computeTruthMetrics(frames, analysis.segments, readJson(holdsPath) as HoldTruth);
  }

  let identity: (ScoreOutcome & { accuracy: number }) | null = null;
  let identityCheckpoints: CheckpointScoreRow[] | null = null;
  // 新旧配对计分要用的原始材料：同一份真值、点名时刻和本模型的计分帧。
  // paired_identity.ts 读新旧两份输出，只在两个模型都“非被挡”的检查点上重新调用 scoreSparseTruth。
  let identityScoring: { truth: SparseTruth; anchorFrameTimes: number[]; scoredFrames: unknown[] } | null = null;
  if (loadedTruth) {
    const scoredFrames = poseFramesToScoredFrames(frames, detection.imageSize);
    identityScoring = { truth: loadedTruth.truth, anchorFrameTimes: result.anchorFrameTimes, scoredFrames };
    const outcome = scoreSparseTruth(loadedTruth.truth, scoredFrames, result.anchorFrameTimes);
    identity = { ...outcome, accuracy: accuracyOf(outcome.correct, outcome.cells) };

    // 按检查点逐帧调用同一 scoreSparseTruth，供 metrics.py 做同格子按帧聚类配对 bootstrap
    const sortedCps = [...loadedTruth.truth.checkpoints].sort((a, b) => a.pts - b.pts);
    const hz = loadedTruth.truth.detection_hz || 10;
    const tol = 1.0 / (2.0 * hz);
    const isAnchor = (pts: number) => result.anchorFrameTimes.some((t) => Math.abs(t - pts) <= tol + 1e-6);
    identityCheckpoints = [];
    for (const cp of sortedCps) {
      if (isAnchor(cp.pts)) continue;
      if (Object.values(cp.dancers).some((info) => info.state === "uncertain")) continue;
      const single = scoreSparseTruth({ ...loadedTruth.truth, checkpoints: [cp] }, scoredFrames, result.anchorFrameTimes);
      identityCheckpoints.push({
        pts: cp.pts,
        cells: single.cells,
        correct: single.correct,
        errors: single.errors,
        missing: single.missing,
        overlap: single.overlap,
        phantom: single.phantom,
        occludedCells: single.occludedCells,
      });
    }
  }

  const out = {
    videoId,
    mode: "full",
    colourCues,
    clicksSource,
    summary,
    segments,
    formations,
    holds,
    identity,
    identityCheckpoints,
    identityScoring,
  };
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(out, null, 1)}\n`, "utf8");
  if (saveDance) {
    fs.writeFileSync(`${outPath}.dance`, JSON.stringify({ calibration, autoAnalysis: analysis }), "utf8");
  }

  console.log(JSON.stringify(summary));
  if (holds) {
    console.log(JSON.stringify({
      holdRecall: holds.holdRecall?.ratio,
      spurious: holds.spuriousHolds?.count,
      orderMatch: holds.orderMatch?.ratio,
    }));
  }
  if (identity) {
    console.log(JSON.stringify(identity));
  }
}

main();
