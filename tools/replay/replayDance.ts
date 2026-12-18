/**
 * 离线重放入口：读取 .dance 文件，重跑第 3.5–5 步（排除法补号 → frameMotionOf → buildAutoFormationAnalysisRun → 合并 → withRegularShapes），
 * 输出每段详情与全部指标；传 --baseline 时打印改前 / 改后对照表。
 *
 * 用法：
 *   npm.cmd run replay:dance -- <path/to/file.dance> [--out <report.json>] [--baseline <baseline.json>] [--truth <truth.json>]
 *     [--old-fills auto|strip|keep]
 *   --truth：人眼站定时段真值（如 .workflow/itzy-review/itzy-holds-truth.json），额外输出 holdRecall / spuriousHolds / orderMatch / 重复对合并。
 *   --old-fills：.dance 里旧版 App 的排除法补号怎么处理（见 refillEliminationForReplay），缺省 auto。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { frameMotionOf } from "../../src/cv/holdSegmentation";
import { MAX_FORMATIONS, assembleFormationRunStages } from "../../src/cv/identityAnalysis";
import { GUESSED_IDENTITY_CONFIDENCE, fillUnlabelledByElimination } from "../../src/cv/identityFrames";
import type { StageCalibration } from "../../src/types";
import type { AutoFormationAnalysisRun } from "../../src/types/nativePose";
import { round2 } from "../../src/utils/collections";
import {
  buildReplaySegments,
  computeReplayMetrics,
  computeTruthMetrics,
  formatReplayComparisonTable,
  type HoldSource,
  type HoldTruth,
  type ReplayReport,
} from "./metrics";

interface DanceFileLike {
  calibration?: StageCalibration | null;
  autoAnalysis?: AutoFormationAnalysisRun | null;
  analysisPreview?: AutoFormationAnalysisRun | null;
}

function parseArgs(argv: string[]): {
  inputPath: string; outPath?: string; baselinePath?: string; truthPath?: string; oldFills: OldFillMode;
} {
  let inputPath = "";
  let outPath: string | undefined;
  let baselinePath: string | undefined;
  let truthPath: string | undefined;
  let oldFills: OldFillMode = "auto";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && i + 1 < argv.length) {
      outPath = argv[++i];
    } else if (arg === "--baseline" && i + 1 < argv.length) {
      baselinePath = argv[++i];
    } else if (arg === "--truth" && i + 1 < argv.length) {
      truthPath = argv[++i];
    } else if (arg === "--old-fills" && i + 1 < argv.length) {
      const mode = argv[++i];
      if (mode !== "auto" && mode !== "strip" && mode !== "keep") throw new Error(`--old-fills 只能是 auto / strip / keep：${mode}`);
      oldFills = mode;
    } else if (!arg.startsWith("--") && !inputPath) {
      inputPath = arg;
    }
  }
  if (!inputPath) {
    throw new Error("Usage: npm.cmd run replay:dance -- <.dance> [--out <json>] [--baseline <json>] [--truth <json>] [--old-fills auto|strip|keep]");
  }
  return { inputPath, outPath, baselinePath, truthPath, oldFills };
}

export interface ReplayedRun {
  frames: AutoFormationAnalysisRun["frames"];
  calibration: StageCalibration | null;
  motion: ReturnType<typeof frameMotionOf>;
  mergedRun: AutoFormationAnalysisRun;
  regularizedRun: AutoFormationAnalysisRun;
  /** 旧补号的处理（见 OldFillMode）。 */
  oldFills: OldFillSummary;
}

/**
 * .dance 里旧版 App 的排除法补号怎么处理（审查第 2 轮 S4）：
 * - strip：先去掉旧补号，再按现在的规则补——近似现在的 App 重新识别的结果（认人那一步的编号还是文件里的）；
 * - keep：旧补号原样留着（第 2 轮以前的做法），只给还缺号的帧补；
 * - auto（缺省）：文件里有「一帧补 ≥ 2 人」的帧就 keep，否则 strip。
 *   一帧补 2 人是 11 月更早一版 App（Contemporary Piece(1) 19 帧、未命名编舞 460 帧），那一版认人的编号也和现在不同：
 *   去掉以后 52–100 秒一串队形整段没了（其中有用户亲口说过的 94 秒 2-1-2），那是旧数据的差别，现在的 App 重新识别不会这样。
 *   12 月和 11 月 30 日的文件（单人补号版）旧补号出自 1 秒版排除法，里面有现在的规则补不出来的单帧补号，要去掉才测得到现在的规则。
 */
export type OldFillMode = "auto" | "strip" | "keep";

/**
 * 旧补号怎么认：身份置信度正好是 GUESSED_IDENTITY_CONFIDENCE（0.6）的人。2026-11-18 起只有排除法补号用这个值
 * （识别阶段给的是 1，挤成一团后推断的是 INFERRED_IDENTITY_CONFIDENCE = 0.8），8 个手机文件里只有这三种值。
 * 11-18 以前的文件（choreostage-1794412222701）没有 0.6 的人：那一版补没补号认不出来，strip 和 keep 一样。
 */
export function isOldEliminationFill(person: AutoFormationAnalysisRun["frames"][number]["persons"][number]): boolean {
  return Math.abs((person.identityConfidence ?? 1) - GUESSED_IDENTITY_CONFIDENCE) < 1e-6;
}

export interface OldFillSummary {
  /** 实际用的做法（auto 已经落到 strip / keep）。 */
  mode: "strip" | "keep";
  /** 文件里旧补号的人次、所在帧数、一帧补 ≥ 2 人的帧数。 */
  persons: number;
  frames: number;
  multiFrames: number;
}

export function oldFillSummaryOf(frames: AutoFormationAnalysisRun["frames"], mode: OldFillMode): OldFillSummary {
  let persons = 0;
  let withFill = 0;
  let multiFrames = 0;
  for (const frame of frames) {
    const count = frame.persons.filter(isOldEliminationFill).length;
    persons += count;
    if (count > 0) withFill += 1;
    if (count >= 2) multiFrames += 1;
  }
  const resolved = mode === "auto" ? (multiFrames > 0 ? "keep" : "strip") : mode;
  return { mode: resolved, persons, frames: withFill, multiFrames };
}

/** 去掉旧补号的人；这一帧缺人时 needsReview 按人数重算（和 fillUnlabelledByElimination 补上以后同一口径）。 */
export function stripOldEliminationFills(
  frames: AutoFormationAnalysisRun["frames"],
  expectedPeople: number,
): AutoFormationAnalysisRun["frames"] {
  return frames.map((frame) => {
    if (!frame.persons.some(isOldEliminationFill)) return frame;
    const persons = frame.persons.filter((person) => !isOldEliminationFill(person));
    return { ...frame, persons, needsReview: persons.length < expectedPeople };
  });
}

/**
 * 派活单 C1：.dance 里存的逐帧编号是当时那一版 App 补过号的（12 月的文件是 1 秒版排除法，11 月的更早版本还会一帧补 2 个人）。
 * 回放时在存着的帧上再跑一遍现在的 fillUnlabelledByElimination（帧里存着候选框 detectionCandidates），采样率用文件里存的 sampleFps。
 * 旧补号按 oldFills 处理（见 OldFillMode，缺省 auto）：留着的旧补号身份置信度 GUESSED_IDENTITY_CONFIDENCE，不当已知位置，
 * 只给还缺号的帧整段补。没存候选框的旧文件补不出来。
 */
export function refillEliminationForReplay(
  frames: AutoFormationAnalysisRun["frames"],
  expectedPeople: number,
  options: { sampleFps?: number; oldFills?: OldFillMode } = {},
): AutoFormationAnalysisRun["frames"] {
  const { mode } = oldFillSummaryOf(frames, options.oldFills ?? "auto");
  const base = mode === "strip" ? stripOldEliminationFills(frames, expectedPeople) : frames;
  return fillUnlabelledByElimination(base, expectedPeople, options.sampleFps);
}

export interface ReplayOptions {
  /** .dance 里旧版 App 的补号怎么处理，缺省 auto（见 OldFillMode）。 */
  oldFills?: OldFillMode;
}

/** 重跑第 3.5–5 步（排除法补号、切队形、站位、合并、吸附标准队形），返回中间结果（对照图 / 报告用）。 */
export function replayRunOf(inputPath: string, options: ReplayOptions = {}): ReplayedRun {
  const raw = JSON.parse(fs.readFileSync(inputPath, "utf8")) as DanceFileLike;
  const source = raw.autoAnalysis ?? raw.analysisPreview;
  if (!source || !Array.isArray(source.frames) || source.frames.length === 0) {
    throw new Error(`No autoAnalysis.frames found in ${inputPath}`);
  }
  const expectedPeople = source.expectedPeople;
  const sampleFps = source.sampleFps || 10;
  const sortedFrames = [...source.frames].sort((a, b) => a.timestamp - b.timestamp);
  const oldFills = oldFillSummaryOf(sortedFrames, options.oldFills ?? "auto");
  const frames = refillEliminationForReplay(sortedFrames, expectedPeople, { sampleFps, oldFills: oldFills.mode });
  const calibration = raw.calibration ?? null;

  // 和 App 同一个装配函数（identityAnalysis assembleFormationRunStages）：切段、合并按脚点，队形站位按髋中点（派活单 B2）。
  const { motion, mergedRun, run: regularizedRun } = assembleFormationRunStages({
    frames,
    expectedPeople,
    sampleFps,
    maxFormations: MAX_FORMATIONS,
    minStableSeconds: 1.5,
    calibration,
    platform: source.platform ?? "ios",
    model: source.model ?? "pose-960-coreml",
    engine: source.engine ?? "coreml",
    ...(source.processingTimeSeconds !== undefined ? { processingTimeSeconds: source.processingTimeSeconds } : {}),
    ...(source.nativeDiagnostics ? { nativeDiagnostics: source.nativeDiagnostics } : {}),
    targetPoints: source.targetPoints ?? [],
    ...(source.identity ? { identity: source.identity } : {}),
  });
  return { frames, calibration, motion, mergedRun, regularizedRun, oldFills };
}

export function replayDanceFile(inputPath: string, truth?: HoldTruth, options: ReplayOptions = {}): ReplayReport {
  return replayDanceFileWithFills(inputPath, truth, options).report;
}

/** 同 replayDanceFile，另外返回旧补号的处理（命令行打印用）。 */
export function replayDanceFileWithFills(
  inputPath: string, truth?: HoldTruth, options: ReplayOptions = {},
): { report: ReplayReport; oldFills: OldFillSummary } {
  const { frames, motion, mergedRun, regularizedRun, oldFills } = replayRunOf(inputPath, options);
  const expectedPeople = regularizedRun.expectedPeople;
  const sampleFps = regularizedRun.sampleFps;

  const holdSources = new Map<string, HoldSource>();
  for (const seg of regularizedRun.segments) {
    if (seg.holdSource) {
      holdSources.set(seg.linkedFormationId, seg.holdSource);
      continue;
    }
    if (seg.stacked) {
      holdSources.set(seg.linkedFormationId, "stack");
      continue;
    }
    const segFrames = frames.filter((frame) =>
      seg.sourceFrameTimestamps.some((ts) => Math.abs(ts - frame.timestamp) < 0.02));
    const hasCore = segFrames.some((frame) => {
      const m = motion.get(frame.timestamp);
      return m && !m.loose && !m.stack;
    });
    holdSources.set(seg.linkedFormationId, hasCore ? "core" : "loose");
  }

  const segments = buildReplaySegments(regularizedRun, holdSources);
  const metrics = computeReplayMetrics({ frames, rawRun: mergedRun, regularizedRun, holdSources });
  const durationSeconds = frames.length >= 2
    ? round2(frames[frames.length - 1].timestamp - frames[0].timestamp)
    : 0;

  const report: ReplayReport = {
    inputPath: path.basename(inputPath),
    expectedPeople,
    sampleFps,
    frameCount: frames.length,
    durationSeconds,
    segments,
    metrics,
    ...(truth ? { truthMetrics: computeTruthMetrics(frames, regularizedRun.segments, truth) } : {}),
  };
  return { report, oldFills };
}

function main(): void {
  const { inputPath, outPath, baselinePath, truthPath, oldFills: oldFillMode } = parseArgs(process.argv.slice(2));
  const truth = truthPath ? (JSON.parse(fs.readFileSync(truthPath, "utf8")) as HoldTruth) : undefined;
  const { report, oldFills } = replayDanceFileWithFills(inputPath, truth, { oldFills: oldFillMode });
  const baseline = baselinePath
    ? (JSON.parse(fs.readFileSync(baselinePath, "utf8")) as ReplayReport)
    : undefined;

  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  console.log(`\n=== Replay: ${report.inputPath} (${report.expectedPeople} 人, ${report.durationSeconds}s @ ${report.sampleFps} fps) ===\n`);
  console.log(`旧补号（--old-fills ${oldFillMode}）：${oldFills.mode === "strip" ? "去掉后按现在的规则重补" : "原样留着"}；` +
    `文件里 ${oldFills.persons} 人次、${oldFills.frames} 帧，一帧补 ≥ 2 人的 ${oldFills.multiFrames} 帧\n`);
  console.log(formatReplayComparisonTable(report, baseline));
  console.log(`\nSegments (${report.segments.length}):`);
  for (const seg of report.segments) {
    const reasons = seg.reviewReasons?.map((r) => `${r.kind}:${r.dancerIds.join(",")}`).join(" ") ?? "";
    console.log(
      `  ${seg.segmentId.padEnd(16)} [${seg.startTime.toFixed(1)}-${seg.endTime.toFixed(1)}s] rep=${seg.representativeTime.toFixed(1)}s ` +
      `src=${seg.holdSource.padEnd(5)} shape=${(seg.shape ?? "-").padEnd(10)} tpl=${(seg.templateId ?? "-").padEnd(16)} ` +
      `review=${seg.needsReview ? "Y" : "N"}${reasons ? ` (${reasons})` : ""}  ${seg.name ?? ""}`,
    );
  }
}

if (require.main === module) {
  main();
}
