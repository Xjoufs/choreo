/**
 * T-047G — CV 识别质量审计
 *
 * 从 RecognitionResult 计算整体质量评分，用于：
 * - 门控：质量不达标时 UI 提示用户，不展示为可靠队形
 * - 审计：每条 warning 可追溯至具体帧/置信度
 *
 * 质量状态规则：
 * - no_data:        所有 dancer 所有帧 confidence === 0（完全未检测到）
 * - low_confidence: 平均置信度 < 0.3，或多数帧无检测（detectionRatio < 0.3）
 * - ok:             平均置信度 ≥ 0.3 且多数帧有检测
 * - failed:         result 本身无 dancer（非检测问题，属于 pipeline 错误）
 *
 * T-047I:
 * - QualityReport 新增 maxDetectionsPerFrame / avgDetectionsPerFrame / framesWithZeroDetections
 * - assessQuality 新增 expectedPeople 参数
 * - maxDetectionsPerFrame < expectedPeople → status="low_confidence" + "under_detected" warning
 */

import type { RecognitionResult } from "../types/recognition";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** 质量状态枚举 */
export type QualityStatus = "ok" | "low_confidence" | "no_data" | "failed";

/** 质量审计报告 */
export interface QualityReport {
  /** 质量状态 */
  status: QualityStatus;
  /** dancer 总帧数（dancers × frames 累计） */
  totalFrames: number;
  /** confidence > 0 的帧数 */
  framesWithDetections: number;
  /** 检测到舞者的帧的平均置信度（仅含 confidence > 0 的帧） */
  averageConfidence: number;
  /** 可读审计警告列表 */
  warnings: string[];
  /** T-047I: 单帧最大 raw detection 人数 */
  maxDetectionsPerFrame: number;
  /** T-047I: 平均每帧 raw detection 人数 */
  avgDetectionsPerFrame: number;
  /** T-047I: 零检测帧数 */
  framesWithZeroDetections: number;
  /** Expected people count used for under_detected checks, when provided. */
  expectedPeople?: number;
}

// ---------------------------------------------------------------------------
// Quality threshold constants
// ---------------------------------------------------------------------------

/** 平均置信度低于此值 → low_confidence */
const AVG_CONFIDENCE_THRESHOLD = 0.3;

/** 检测帧占比低于此值 → low_confidence（大部分帧无检测） */
const DETECTION_RATIO_THRESHOLD = 0.3;

// ---------------------------------------------------------------------------
// Optional parameters interface
// ---------------------------------------------------------------------------

/**
 * T-047I: assessQuality 的可选参数。
 */
export interface AssessQualityOptions {
  /** 单帧最大 raw detection 人数（来自 MediaPipe 原始输出，非 tracked） */
  maxDetectionsPerFrame?: number;
  /** 平均每帧 raw detection 人数 */
  avgDetectionsPerFrame?: number;
  /** 零检测帧数 */
  framesWithZeroDetections?: number;
  /** 预期至少识别到的舞者人数；maxDetectionsPerFrame < expectedPeople → under_detected */
  expectedPeople?: number;
}

// ---------------------------------------------------------------------------
// assessQuality
// ---------------------------------------------------------------------------

/**
 * 对完整的 RecognitionResult 执行质量审计。
 *
 * @param result 已装配的识别结果
 * @param options T-047I: 可选参数（raw detection 统计 / expectedPeople）
 * @returns QualityReport
 */
export function assessQuality(
  result: RecognitionResult,
  options?: AssessQualityOptions,
): QualityReport {
  // ── dancer 级统计 ─────────────────────────────────────────
  if (!result.dancers || result.dancers.length === 0) {
    return {
      status: "no_data",
      totalFrames: 0,
      framesWithDetections: 0,
      averageConfidence: 0,
      warnings: ["No dancers in result"],
      maxDetectionsPerFrame: options?.maxDetectionsPerFrame ?? 0,
      avgDetectionsPerFrame: options?.avgDetectionsPerFrame ?? 0,
      framesWithZeroDetections: options?.framesWithZeroDetections ?? 0,
      expectedPeople: options?.expectedPeople,
    };
  }

  // 遍历所有 dancer 的所有帧
  let totalDancerFrames = 0;
  let framesWithDetections = 0;
  let confidenceSum = 0;
  let confidenceCount = 0;

  for (const dancer of result.dancers) {
    for (const frame of dancer.frames) {
      totalDancerFrames++;
      if (frame.confidence > 0) {
        framesWithDetections++;
        confidenceSum += frame.confidence;
        confidenceCount++;
      }
    }
  }

  const averageConfidence =
    confidenceCount > 0 ? confidenceSum / confidenceCount : 0;

  const detectionRatio =
    totalDancerFrames > 0 ? framesWithDetections / totalDancerFrames : 0;

  // ── 原始检测统计（来自 options） ──────────────────────────
  const maxDetectionsPerFrame = options?.maxDetectionsPerFrame ?? 0;
  const avgDetectionsPerFrame = options?.avgDetectionsPerFrame ?? 0;
  const framesWithZeroDetections = options?.framesWithZeroDetections ?? 0;
  const expectedPeople = options?.expectedPeople;

  const warnings: string[] = [];

  // ── 判定状态 ─────────────────────────────────────────────
  let status: QualityStatus = "ok";

  if (totalDancerFrames === 0 || framesWithDetections === 0) {
    status = "no_data";
    warnings.push("No detections in any frame");
  } else if (averageConfidence < AVG_CONFIDENCE_THRESHOLD) {
    status = "low_confidence";
    warnings.push(
      `Average confidence ${averageConfidence.toFixed(3)} is below threshold ${AVG_CONFIDENCE_THRESHOLD}`,
    );
  } else if (detectionRatio < DETECTION_RATIO_THRESHOLD) {
    status = "low_confidence";
    warnings.push(
      `Detection ratio ${(detectionRatio * 100).toFixed(1)}% is below threshold ${(DETECTION_RATIO_THRESHOLD * 100).toFixed(0)}%`,
    );
  }

  // T-047I: maxDetectionsPerFrame < expectedPeople → under_detected
  if (
    expectedPeople !== undefined &&
    maxDetectionsPerFrame < expectedPeople &&
    status !== "no_data"
  ) {
    status = "low_confidence";
    warnings.push(
      `under_detected: max raw detections per frame (${maxDetectionsPerFrame}) < expected people (${expectedPeople})`,
    );
  }

  if (status === "ok" && warnings.length === 0) {
    warnings.push(
      `Quality OK: ${framesWithDetections}/${totalDancerFrames} frames detected, avg confidence ${averageConfidence.toFixed(3)}`,
    );
  }

  // 附加 raw 检测警告
  if (framesWithZeroDetections > 0) {
    warnings.push(
      `Raw zero-detection frames: ${framesWithZeroDetections} (${(framesWithZeroDetections / Math.max(totalDancerFrames, 1) * 100).toFixed(1)}%)`,
    );
  }

  return {
    status,
    totalFrames: totalDancerFrames,
    framesWithDetections,
    averageConfidence: Math.round(averageConfidence * 1000) / 1000,
    warnings,
    maxDetectionsPerFrame,
    avgDetectionsPerFrame: Math.round(avgDetectionsPerFrame * 100) / 100,
    framesWithZeroDetections,
    expectedPeople,
  };
}
