/**
 * 离线重放入口：读取 .dance 文件，只重跑第 4、5 步（frameMotionOf → buildAutoFormationAnalysisRun → withRegularShapes），
 * 输出每段详情与全部指标；传 --baseline 时打印改前 / 改后对照表。
 *
 * 用法：
 *   npm.cmd run replay:dance -- <path/to/file.dance> [--out <report.json>] [--baseline <baseline.json>] [--truth <truth.json>]
 *   --truth：人眼站定时段真值（如 .workflow/itzy-review/itzy-holds-truth.json），额外输出 holdRecall / spuriousHolds / orderMatch / 重复对合并。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { buildAutoFormationAnalysisRun, mergeSimilarNeighbours } from "../../src/cv/autoFormationAnalysis";
import { frameMotionOf, maxHeldDancersFor } from "../../src/cv/holdSegmentation";
import { MAX_FORMATIONS, segmentShapeOf, withRegularShapes } from "../../src/cv/identityAnalysis";
import { IDENTITY_MIN_DETECTION_SCORE } from "../../src/cv/identityFrames";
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

function parseArgs(argv: string[]): { inputPath: string; outPath?: string; baselinePath?: string; truthPath?: string } {
  let inputPath = "";
  let outPath: string | undefined;
  let baselinePath: string | undefined;
  let truthPath: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && i + 1 < argv.length) {
      outPath = argv[++i];
    } else if (arg === "--baseline" && i + 1 < argv.length) {
      baselinePath = argv[++i];
    } else if (arg === "--truth" && i + 1 < argv.length) {
      truthPath = argv[++i];
    } else if (!arg.startsWith("--") && !inputPath) {
      inputPath = arg;
    }
  }
  if (!inputPath) {
    throw new Error("Usage: npm.cmd run replay:dance -- <.dance> [--out <json>] [--baseline <json>] [--truth <json>]");
  }
  return { inputPath, outPath, baselinePath, truthPath };
}

export interface ReplayedRun {
  frames: AutoFormationAnalysisRun["frames"];
  calibration: StageCalibration | null;
  motion: ReturnType<typeof frameMotionOf>;
  mergedRun: AutoFormationAnalysisRun;
  regularizedRun: AutoFormationAnalysisRun;
}

/** 重跑第 4、5 步（切队形、站位、合并、吸附标准队形），返回中间结果（对照图 / 报告用）。 */
export function replayRunOf(inputPath: string): ReplayedRun {
  const raw = JSON.parse(fs.readFileSync(inputPath, "utf8")) as DanceFileLike;
  const source = raw.autoAnalysis ?? raw.analysisPreview;
  if (!source || !Array.isArray(source.frames) || source.frames.length === 0) {
    throw new Error(`No autoAnalysis.frames found in ${inputPath}`);
  }
  const frames = [...source.frames].sort((a, b) => a.timestamp - b.timestamp);
  const expectedPeople = source.expectedPeople;
  const sampleFps = source.sampleFps || 10;
  const calibration = raw.calibration ?? null;

  const motion = frameMotionOf(frames, expectedPeople);
  const rawRun = buildAutoFormationAnalysisRun({
    frames,
    expectedPeople,
    sampleFps,
    maxFormations: Number.MAX_SAFE_INTEGER,
    minStableSeconds: 1.5,
    calibration,
    platform: source.platform ?? "ios",
    model: source.model ?? "pose-960-coreml",
    engine: source.engine ?? "coreml",
    ...(source.processingTimeSeconds !== undefined ? { processingTimeSeconds: source.processingTimeSeconds } : {}),
    ...(source.nativeDiagnostics ? { nativeDiagnostics: source.nativeDiagnostics } : {}),
    targetPoints: source.targetPoints ?? [],
    targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(expectedPeople),
    clampToStage: true,
    frameMotion: (timestamp) => motion.get(timestamp),
    ...(source.identity ? { identity: source.identity } : {}),
  });
  const mergedRun = mergeSimilarNeighbours(rawRun, frames, {
    maxFormations: MAX_FORMATIONS,
    motion,
    calibration,
    shapeOf: segmentShapeOf(rawRun, calibration),
  });
  const regularizedRun = withRegularShapes(mergedRun, undefined, calibration);
  return { frames, calibration, motion, mergedRun, regularizedRun };
}

export function replayDanceFile(inputPath: string, truth?: HoldTruth): ReplayReport {
  const { frames, motion, mergedRun, regularizedRun } = replayRunOf(inputPath);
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

  return {
    inputPath: path.basename(inputPath),
    expectedPeople,
    sampleFps,
    frameCount: frames.length,
    durationSeconds,
    segments,
    metrics,
    ...(truth ? { truthMetrics: computeTruthMetrics(frames, regularizedRun.segments, truth) } : {}),
  };
}

function main(): void {
  const { inputPath, outPath, baselinePath, truthPath } = parseArgs(process.argv.slice(2));
  const truth = truthPath ? (JSON.parse(fs.readFileSync(truthPath, "utf8")) as HoldTruth) : undefined;
  const report = replayDanceFile(inputPath, truth);
  const baseline = baselinePath
    ? (JSON.parse(fs.readFileSync(baselinePath, "utf8")) as ReplayReport)
    : undefined;

  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  console.log(`\n=== Replay: ${report.inputPath} (${report.expectedPeople} 人, ${report.durationSeconds}s @ ${report.sampleFps} fps) ===\n`);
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
