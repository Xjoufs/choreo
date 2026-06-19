/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-031 — 坐标映射与 RecognitionResult 组装
 *
 * 将 MultiPersonTracker 的输出 TrackedPerson[]（像素坐标）转换为
 * RecognitionResult（0-100 舞台空间 + SVG 路径 + 置信度评级 + 元数据）。
 */

import type { TrackedPerson } from "./types";
import type { RecognitionResult, DancerRecognition, DancerFrame } from "../types/recognition";
import type { StageCalibration } from "../types/choreography";
import { calibratedScreenToStage, defaultScreenToStage } from "../utils/calibration";

/* ─── 组装配置 ────────────────────────────────────────── */

export interface ResultAssemblerConfig {
  /** 视频源标识 */
  videoSource: string;
  /** 视频时长（秒） */
  duration: number;
  /** 视频原始帧率 */
  videoFps: number;
  /** 总帧数 */
  totalFrames: number;
  /** 源视频尺寸 */
  sourceWidth: number;
  sourceHeight: number;
  /** 实际检测帧率 */
  detectionRate: number;
  /** 舞台校准数据（可选，无校准时自动降级为线性缩放） */
  calibration?: StageCalibration | null;
}

/* ─── ResultAssembler ────────────────────────────────── */

export class ResultAssembler {
  /**
   * 将追踪结果组装为 RecognitionResult。
   *
   * @param persons - 来自 MultiPersonTracker 的追踪结果（像素坐标）
   * @param config  - 组装配置
   * @returns 符合 RecognitionResult 接口的完整数据
   */
  static assemble(
    persons: TrackedPerson[],
    config: ResultAssemblerConfig,
  ): RecognitionResult {
    // ── 边界：空 persons ────────────────────────────────
    if (persons.length === 0) {
      return {
        videoSource: config.videoSource,
        duration: config.duration,
        fps: config.videoFps,
        totalFrames: config.totalFrames,
        dancers: [],
        undetectedRate: 1.0,
        metadata: {
          sourceWidth: config.sourceWidth,
          sourceHeight: config.sourceHeight,
          detectionRate: config.detectionRate,
          modelVersion: "mediapipe-pose-0.10.35",
          processedAt: new Date().toISOString(),
        },
      };
    }

    const dancerRecognitions: DancerRecognition[] = [];
    let totalUndetected = 0;
    let totalExpected = 0;

    for (const person of persons) {
      // ── 边界：跳过空帧 dancer ──────────────────────────
      if (person.frames.length === 0) continue;

      // 1. 坐标映射
      const frames: DancerFrame[] = person.frames.map((tf) => {
        const stagePos = ResultAssembler.mapToStage(
          tf.hipCenter.x,
          tf.hipCenter.y,
          config,
        );
        return {
          dancerId: person.dancerId,
          frameIndex: tf.frameIndex,
          timestamp: tf.timestamp,
          position: { x: stagePos.x, y: stagePos.y },
          confidence: tf.confidence,
        };
      });

      // 2. 平均置信度
      const confidences = frames.map((f) => f.confidence);
      const averageConfidence =
        confidences.length > 0
          ? Math.round(
              (confidences.reduce((a, b) => a + b, 0) / confidences.length) *
                100,
            ) / 100
          : 0;

      // 3. SVG 路径生成
      const aiPath = ResultAssembler.framesToSvgPath(frames);

      // 4. 质量标记判定
      const qualityMark = ResultAssembler.determineQualityMark(frames);

      // 5. 舞者标签
      const label = `Dancer ${person.dancerId}`;

      dancerRecognitions.push({
        dancerId: person.dancerId,
        label,
        frames,
        aiPath,
        averageConfidence,
        qualityMark,
      });

      // 6. 统计 undetectedRate（按每人出场帧范围计算）
      const activeRange = person.lastSeenFrame - person.firstSeenFrame + 1;
      const detectedCount = person.frames.filter(
        (f) => f.confidence > 0,
      ).length;
      totalUndetected += activeRange - detectedCount;
      totalExpected += activeRange;
    }

    const undetectedRate =
      totalExpected > 0
        ? Math.round((totalUndetected / totalExpected) * 10000) / 10000
        : 1.0;

    return {
      videoSource: config.videoSource,
      duration: config.duration,
      fps: config.videoFps,
      totalFrames: config.totalFrames,
      dancers: dancerRecognitions,
      undetectedRate,
      metadata: {
        sourceWidth: config.sourceWidth,
        sourceHeight: config.sourceHeight,
        detectionRate: config.detectionRate,
        modelVersion: "mediapipe-pose-0.10.35",
        processedAt: new Date().toISOString(),
      },
    };
  }

  /* ════════════════════════════════════════════════════════
   * 坐标映射
   * ════════════════════════════════════════════════════════ */

  /**
   * 将像素坐标映射到 0-100 舞台空间。
   * 有校准数据时使用透视变换，否则使用线性缩放。
   */
  private static mapToStage(
    x: number,
    y: number,
    config: ResultAssemblerConfig,
  ): { x: number; y: number } {
    if (config.calibration && config.calibration.calibrated) {
      return calibratedScreenToStage(x, y, config.calibration);
    }
    // 无校准时降级为线性缩放
    return defaultScreenToStage(x, y, config.sourceWidth, config.sourceHeight);
  }

  /* ════════════════════════════════════════════════════════
   * SVG 路径生成
   * ════════════════════════════════════════════════════════ */

  /**
   * 将帧序列转换为平滑的 SVG 路径字符串。
   * 对帧位置做降采样（目标 ≤ 20 个锚点），生成平滑贝塞尔曲线。
   */
  private static framesToSvgPath(frames: DancerFrame[]): string {
    if (frames.length === 0) return "";
    if (frames.length === 1)
      return `M${frames[0].position.x} ${frames[0].position.y}`;

    // 降采样：目标 ≤ 20 个锚点
    const targetPoints = Math.min(20, frames.length);
    const step = Math.max(1, Math.floor(frames.length / targetPoints));
    const sampled: { x: number; y: number }[] = [];
    for (let i = 0; i < frames.length; i += step) {
      sampled.push(frames[i].position);
    }
    // 确保末尾点被包含（若因 step 正好整除则 last 已在数组末尾）
    const last = frames[frames.length - 1].position;
    const lastSampled = sampled[sampled.length - 1];
    if (lastSampled.x !== last.x || lastSampled.y !== last.y) {
      sampled.push(last);
    }

    if (sampled.length === 1)
      return `M${sampled[0].x} ${sampled[0].y}`;

    // 生成平滑贝塞尔路径：M + 连续 C
    let d = `M${sampled[0].x} ${sampled[0].y}`;
    for (let i = 1; i < sampled.length; i++) {
      const prev = sampled[i - 1];
      const curr = sampled[i];
      const cx1 = prev.x + (curr.x - prev.x) * 0.25;
      const cy1 = prev.y + (curr.y - prev.y) * 0.25;
      const cx2 = prev.x + (curr.x - prev.x) * 0.75;
      const cy2 = prev.y + (curr.y - prev.y) * 0.75;
      d += ` C${cx1} ${cy1} ${cx2} ${cy2} ${curr.x} ${curr.y}`;
    }
    return d;
  }

  /* ════════════════════════════════════════════════════════
   * 质量标记判定
   * ════════════════════════════════════════════════════════ */

  private static determineQualityMark(
    frames: DancerFrame[],
  ): DancerRecognition["qualityMark"] {
    if (frames.length === 0) return "unrecognized";

    let allGe09 = true;
    let allGe07 = true;
    let countGe05 = 0;

    for (const f of frames) {
      if (f.confidence < 0.9) allGe09 = false;
      if (f.confidence < 0.7) allGe07 = false;
      if (f.confidence >= 0.5) countGe05++;
    }

    if (allGe09) return "excellent";
    if (allGe07) return "good";
    if (countGe05 >= frames.length * 0.75) return "fair";
    if (countGe05 > 0) return "poor";
    return "unrecognized";
  }
}
