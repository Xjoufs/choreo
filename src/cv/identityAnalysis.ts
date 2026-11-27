/**
 * 身份结果 → 队形分析结果（预览）的总入口 buildAnchoredAnalysisRun。
 * 各步在旁边的文件里：identityFrames.ts（拼帧、补号）→ holdSegmentation.ts（切队形）→
 * autoFormationAnalysis.ts（换算舞台坐标、出队形）→ 本文件的 withRegularShapes（归整形状）。
 * 预览出来以后的改错在 runCorrections.ts，预检分档在 precheckVerdict.ts。
 */
import { buildAutoFormationAnalysisRun } from "./autoFormationAnalysis";
import { regularizeFormation } from "./formationShape";
import { estimateGroundPlane, groundDepths } from "./groundPlane";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import type { IdentityLabel, IdentityPrecheck } from "./identity";
import type { VideoDetectionResult } from "../native/videoDetection";
import type { StageCalibration } from "../types";
import type { Formation } from "../types/formation";
import type { AutoFormationAnalysisRun, IdentityRunMeta, NativePoseFrameDetection, NativePosePoint } from "../types/nativePose";
import { type IdentityPrecheckTier } from "./precheckVerdict";
import { IDENTITY_MIN_DETECTION_SCORE, buildIdentityPoseFrames, countLabelsBySource, fillUnlabelledByElimination } from "./identityFrames";
import { columnFeet, frameMotionOf, maxHeldDancersFor, relativeDepths } from "./holdSegmentation";

/** 识别设计的名称；颜色描述子替代了研究里的 OSNet，见 docs/video-identity-import.md。 */
export const IDENTITY_METHOD = "anchored-offline-colour-v1" as const;

/** 队形数量上限。按时间顺序截断，取小了会丢掉后半段（真机 209 秒的视频正好撞到旧的 16）。 */
export const MAX_FORMATIONS = 80;

/**
 * 队形分析的抽样率：每 0.1 秒一帧，与原生检测（10 Hz）相同，所以不增加手机上的检测量。
 * 以前每秒 1 帧，加上「至少站定 1.5 秒」，一个队形实际要站满 2–3 秒才认得出，短的队形都被当成了过渡。
 */
export const ANALYSIS_SAMPLE_FPS = 10;

/**
 * 把每个队形吸附到规则形状上并写上形状名（一排就是一排，三角形就是三角形）；
 * 哪种都不像的保持原样，记作自由队形。只动位置，不动编号。
 */
export function withRegularShapes(
  run: AutoFormationAnalysisRun,
  /** 估计地面透视用的帧；缺省就是 run.frames（只拿一小段帧重算时传整段识别的帧）。 */
  groundFrames?: NativePoseFrameDetection[],
): AutoFormationAnalysisRun {
  const snapped = new Map<string, Formation["dancers"]>();
  const columnReview = new Map<string, boolean>();
  const segmentOf = new Map(run.segments.map((segment) => [segment.linkedFormationId, segment]));
  const ground = estimateGroundPlane(groundFrames ?? run.frames);
  const formations = run.formations.map((formation, index) => {
    const segment = segmentOf.get(formation.formationId);
    const depth = segment ? relativeDepths(run.frames, segment.sourceFrameTimestamps) : new Map<number, number>();
    const far = segment && ground ? groundDepths(ground, run.frames, segment.sourceFrameTimestamps) : new Map<number, number>();
    if (segment?.stacked) {
      // 一路纵队：所有人排在同一条前后线上，按离镜头远近排。看得见的人用纵队里的脚点；被挡住的人用纵队散开后
      // （或排成纵队前）几秒内第一次露面、而且就站在这条线附近时的脚点倒推（用户在纵队前后点过名，编号是可靠的）。
      // 推不出来的人排在最后，整个队形标待确认。
      const seen = formation.dancers.filter((dancer) => dancer.trackingState !== "lost");
      const line = seen.length > 0 ? seen.reduce((sum, dancer) => sum + dancer.x, 0) / seen.length : 50;
      const feet = columnFeet(run.frames, segment.startTime, segment.endTime, formation.dancers.map((dancer) => dancer.id));
      const known = formation.dancers.filter((dancer) => feet.has(dancer.id));
      const unknown = formation.dancers.filter((dancer) => !feet.has(dancer.id)).sort((a, b) => a.id - b.id);
      const order = [
        ...[...known].sort((a, b) => feet.get(b.id)! - feet.get(a.id)! || a.id - b.id),
        ...unknown,
      ];
      const step = Math.min(12, 60 / Math.max(1, order.length - 1));
      const front = 50 + (step * (order.length - 1)) / 2;
      const dancers = formation.dancers.map((dancer) => {
        const y = front - step * order.findIndex((item) => item.id === dancer.id);
        return { ...dancer, x: line, y, depthLayer: getDepthLayerForStageY(y) };
      });
      snapped.set(formation.formationId, dancers);
      columnReview.set(formation.formationId, unknown.length > 0);
      return {
        ...formation, dancers, shape: "column" as const, shapeRows: order.map(() => 1),
        needsReview: unknown.length > 0, name: `队形 ${index + 1} · 一列`,
      };
    }
    const { shape, rows, label, points } = regularizeFormation(
      formation.dancers, (dancer) => dancer.trackingState === "lost", (dancer) => depth.get(dancer.id),
      (dancer) => far.get(dancer.id));
    const dancers = points.map((dancer) => ({ ...dancer, depthLayer: getDepthLayerForStageY(dancer.y) }));
    snapped.set(formation.formationId, dancers);
    return { ...formation, dancers, shape, shapeRows: rows, name: `队形 ${index + 1} · ${label}` };
  });
  return {
    ...run,
    formations,
    segments: run.segments.map((segment) => {
      const dancers = snapped.get(segment.linkedFormationId);
      const review = columnReview.get(segment.linkedFormationId);
      return dancers ? { ...segment, dancers, ...(review !== undefined ? { needsReview: review } : {}) } : segment;
    }),
  };
}

export interface AnchoredRunInput {
  detection: VideoDetectionResult;
  inputUri: string;
  expectedPeople: number;
  labels: IdentityLabel[];
  anchorTimes: number[];
  usableClicks: number[];
  consistencyCuts: number;
  precheck: IdentityPrecheck;
  tier: IdentityPrecheckTier;
  /** 这次推断有没有用服装颜色；不传视为用了（旧行为）。 */
  colourCues?: boolean;
  /** 主模型的跟踪方式；不传就不记。 */
  tracking?: "auto" | "tracker" | "conservative";
  /** 每位舞者第一次被点到的位置（归一化），按编号排列。 */
  targetPoints: NativePosePoint[];
  calibration: StageCalibration | null;
  sampleFps?: number;
  maxFormations?: number;
  minStableSeconds?: number;
}

/** 身份结果 → 队形分析结果（预览）。 */
export function buildAnchoredAnalysisRun(input: AnchoredRunInput): AutoFormationAnalysisRun {
  const sampleFps = input.sampleFps ?? ANALYSIS_SAMPLE_FPS;
  const frames = fillUnlabelledByElimination(
    buildIdentityPoseFrames(input.detection, input.labels, input.expectedPeople, sampleFps), input.expectedPeople);
  const motion = frameMotionOf(frames, input.expectedPeople);
  const identity: IdentityRunMeta = {
    method: IDENTITY_METHOD,
    detectionSource: input.detection.source,
    detectionFps: input.detection.detectionFps,
    colourCues: input.colourCues !== false,
    ...(input.tracking ? { tracking: input.tracking } : {}),
    anchorTimes: [...input.anchorTimes],
    usableClicks: [...input.usableClicks],
    precheck: {
      S: input.precheck.S, C: input.precheck.C, U: input.precheck.U, X: input.precheck.X,
      comparablePairs: input.precheck.comparablePairs, tier: input.tier,
    },
    labelsBySource: countLabelsBySource(input.labels),
    consistencyCuts: input.consistencyCuts,
    corrections: [],
  };
  return withRegularShapes(buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: input.expectedPeople,
    sampleFps,
    maxFormations: input.maxFormations ?? MAX_FORMATIONS,
    minStableSeconds: input.minStableSeconds ?? 1.5,
    calibration: input.calibration,
    platform: input.detection.platform,
    model: input.detection.model,
    engine: input.detection.engine,
    ...(input.detection.processingTimeSeconds !== undefined
      ? { processingTimeSeconds: input.detection.processingTimeSeconds } : {}),
    nativeDiagnostics: {
      source: input.detection.source,
      inputUri: input.inputUri,
      durationSeconds: input.detection.durationSeconds,
      attemptedFrameCount: Math.max(Math.ceil(input.detection.durationSeconds * sampleFps), frames.length),
      decodedFrameCount: frames.length,
      frameExtractionFailureCount: 0,
      imageSize: { ...input.detection.imageSize },
      frameExtractionFailures: [],
    },
    targetPoints: input.targetPoints,
    targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(input.expectedPeople),
    clampToStage: true,
    frameMotion: (timestamp) => motion.get(timestamp),
    identity,
    }));
}
