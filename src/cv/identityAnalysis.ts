/**
 * 身份结果 → 队形分析结果（预览）的总入口 buildAnchoredAnalysisRun。
 * 各步在旁边的文件里：identityFrames.ts（拼帧、补号）→ holdSegmentation.ts（切队形）→
 * autoFormationAnalysis.ts（换算舞台坐标、出队形）→ 本文件的 withRegularShapes（归整形状）。
 * 预览出来以后的改错在 runCorrections.ts，预检分档在 precheckVerdict.ts。
 */
import {
  analyzeSegmentDepths,
  buildAutoFormationAnalysisRun,
  mergeSimilarNeighbours,
  unclampedStagePositionsForSegment,
} from "./autoFormationAnalysis";
import { UNCERTAIN_WEIGHT, regularizeFormation } from "./formationShape";
import { generateTemplate } from "./formationTemplates";
import { estimateGroundPlane } from "./groundPlane";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import type { IdentityLabel, IdentityPrecheck } from "./identity";
import type { VideoDetectionResult } from "../native/videoDetection";
import type { StageCalibration } from "../types";
import type { Formation, FormationReviewReason } from "../types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, IdentityRunMeta, NativePoseAnalysisDiagnostics, NativePoseFrameDetection, NativePosePoint } from "../types/nativePose";
import { type IdentityPrecheckTier } from "./precheckVerdict";
import { IDENTITY_MIN_DETECTION_SCORE, buildIdentityPoseFrames, countLabelsBySource, fillUnlabelledByElimination } from "./identityFrames";
import { columnFeet, estimateFootDepthError, frameMotionOf, maxHeldDancersFor, referenceHeights } from "./holdSegmentation";

/** 识别设计的名称；颜色描述子替代了研究里的 OSNet，见 docs/video-identity-import.md。 */
export const IDENTITY_METHOD = "anchored-offline-colour-v1" as const;

/** 队形数量上限。按时间顺序截断，取小了会丢掉后半段（真机 209 秒的视频正好撞到旧的 16）。 */
export const MAX_FORMATIONS = 80;

/**
 * 队形分析的抽样率：每 0.1 秒一帧，与原生检测（10 Hz）相同，所以不增加手机上的检测量。
 * 以前每秒 1 帧，加上「至少站定 1.5 秒」，一个队形实际要站满 2–3 秒才认得出，短的队形都被当成了过渡。
 */
export const ANALYSIS_SAMPLE_FPS = 10;

/** 被挡 / 蹲下（同段有干净帧补好的）、中度前景交叠、框高与脚点前后矛盾的人，配准时的权重。 */
export const SHAKY_WEIGHT = 0.6;

/**
 * 把每个队形吸附到标准队形模板上（formationTemplates.ts，居中到舞台正中）并写上形状名；只动位置，不动编号。
 * 先把原始站位存进 rawDancers，再写吸附后的 dancers。最好的模板也不像的：dancers 保持原样，记作自由队形，
 * 标「形状待确认」（reviewReasons 里 kind = "shape"，排在其它原因后面）。
 * 位置不可靠的人（丢失、整段兜底）只降权（0.25），被挡 / 蹲下的降权（0.6），不再因为有把握的人少就整段不归整。
 */
export function withRegularShapes(
  run: AutoFormationAnalysisRun,
  /** 估计地面透视用的帧；缺省就是 run.frames（只拿一小段帧重算时传整段识别的帧）。 */
  groundFrames: NativePoseFrameDetection[] | undefined,
  /**
   * 舞台校准，必须和生成 run 时用的是同一份（没有就传 null）：有手动标定时，模板配准使用不夹边的单应舞台坐标，
   * 不把标定区外的人压成贴边一条线。必填：漏传会让贴边的人改用地面估计坐标、和其余人的标定坐标混在一起（审查 45 必须改 3）。
   */
  calibration: StageCalibration | null,
): AutoFormationAnalysisRun {
  const snapped = new Map<string, Formation["dancers"]>();
  const columnReview = new Map<string, boolean>();
  const shapeReview = new Map<string, FormationReviewReason[]>();
  const segmentOf = new Map(run.segments.map((segment) => [segment.linkedFormationId, segment]));
  const sortedFrames = [...run.frames].sort((a, b) => a.timestamp - b.timestamp);
  const tall = referenceHeights(sortedFrames);
  const ground = estimateGroundPlane(groundFrames ?? sortedFrames);
  const videoDepthError = estimateFootDepthError(sortedFrames, run.segments, tall);
  const formations = run.formations.map((formation, index) => {
    const segment = segmentOf.get(formation.formationId);
    const analyzed = segment
      ? analyzeSegmentDepths(sortedFrames, segment, tall, ground, videoDepthError)
      : null;
    const depth = analyzed ? analyzed.relDepths : new Map<number, number>();
    const far = analyzed ? analyzed.groundDepths : new Map<number, number>();
    const heightDisagreeIds = analyzed ? analyzed.heightDisagreeIds : new Set<number>();
    // 原始识别站位（已经归整过的结果再跑一次时用它，不在吸附后的站位上再吸附）。
    const raw = (formation.rawDancers ?? formation.dancers).map((dancer) => ({ ...dancer }));
    if (segment?.stacked) {
      // 一路纵队：所有人排成标准一列（居中），按离镜头远近排。看得见的人用纵队里的脚点；被挡住的人用纵队散开后
      // （或排成纵队前）几秒内第一次露面、而且就站在这条线附近时的脚点倒推（用户在纵队前后点过名，编号是可靠的）。
      // 推不出来的人排在最后，整个队形标待确认。
      const feet = columnFeet(run.frames, segment.startTime, segment.endTime, formation.dancers.map((dancer) => dancer.id));
      const known = formation.dancers.filter((dancer) => feet.has(dancer.id));
      const unknown = formation.dancers.filter((dancer) => !feet.has(dancer.id)).sort((a, b) => a.id - b.id);
      const order = [
        ...[...known].sort((a, b) => feet.get(b.id)! - feet.get(a.id)! || a.id - b.id),
        ...unknown,
      ];
      // 标准一列（居中 x = 50），从前到后按 order 占槽位。
      const slots = generateTemplate(`column-${order.length}`, order.length) ?? [];
      const dancers = formation.dancers.map((dancer) => {
        const slot = slots[order.findIndex((item) => item.id === dancer.id)] ?? { x: 50, y: 50 };
        return { ...dancer, x: slot.x, y: slot.y, depthLayer: getDepthLayerForStageY(slot.y) };
      });
      snapped.set(formation.formationId, dancers);
      columnReview.set(formation.formationId, unknown.length > 0);
      return {
        ...formation, rawDancers: raw, dancers, shape: "column" as const, shapeRows: order.map(() => 1),
        templateId: `column-${order.length}`,
        needsReview: unknown.length > 0, name: `队形 ${index + 1} · 一列`,
      };
    }
    // 位置不可靠：没检测到（lost）或全段无干净帧兜底（whole / wholeDancerIds）→ 0.25；
    // 被挡 / 蹲下但同段干净帧补好了、中度前景交叠（> 0.25）、框高与脚点前后矛盾 → 0.6。
    const flaggedIds = new Set<number>();
    const shakyIds = new Set<number>([...heightDisagreeIds, ...(analyzed?.overlappedIds ?? [])]);
    for (const reason of segment?.reviewReasons ?? []) {
      if (reason.kind !== "occluded" && reason.kind !== "posture") continue;
      for (const id of reason.dancerIds) shakyIds.add(id);
      if (Array.isArray(reason.wholeDancerIds)) {
        for (const id of reason.wholeDancerIds) flaggedIds.add(id);
      } else if (reason.whole) {
        for (const id of reason.dancerIds) flaggedIds.add(id);
      }
    }
    const isUncertain = (dancer: Formation["dancers"][number]) =>
      dancer.trackingState === "lost" || flaggedIds.has(dancer.id);
    const matchPoints = segment
      ? unclampedStagePositionsForSegment(sortedFrames, segment, calibration, ground, raw, tall)
      : undefined;
    const { shape, rows, label, points, templateId, confident } = regularizeFormation(
      raw, isUncertain, (dancer) => depth.get(dancer.id),
      (dancer) => far.get(dancer.id), {
        ...(analyzed?.rowOptions ?? {}),
        ...(matchPoints ? { matchPoints } : {}),
        ...(calibration?.calibrated ? { calibratedStageFallback: true } : {}),
        weight: (dancer) => isUncertain(dancer as Formation["dancers"][number]) ? UNCERTAIN_WEIGHT
          : shakyIds.has(dancer.id) ? SHAKY_WEIGHT : 1,
      });
    const dancers = points.map((dancer) => ({
      ...dancer,
      depthLayer: getDepthLayerForStageY(dancer.y),
      ...(heightDisagreeIds.has(dancer.id) ? { depthUncertain: true } : {}),
    }));
    snapped.set(formation.formationId, dancers);
    if (!confident && raw.length >= 2) {
      const shapeReason: FormationReviewReason = { kind: "shape", dancerIds: raw.map((dancer) => dancer.id).sort((a, b) => a - b) };
      const reasons = [...(formation.reviewReasons ?? []).filter((reason) => reason.kind !== "shape"), shapeReason];
      shapeReview.set(formation.formationId, reasons);
      return {
        ...formation, rawDancers: raw, dancers, shape, shapeRows: rows, templateId,
        needsReview: true, reviewReasons: reasons, name: `队形 ${index + 1} · ${label}`,
      };
    }
    return { ...formation, rawDancers: raw, dancers, shape, shapeRows: rows, templateId, name: `队形 ${index + 1} · ${label}` };
  });
  return {
    ...run,
    formations,
    segments: run.segments.map((segment) => {
      const dancers = snapped.get(segment.linkedFormationId);
      const review = columnReview.get(segment.linkedFormationId);
      const shapeReasons = shapeReview.get(segment.linkedFormationId);
      return dancers ? {
        ...segment, dancers,
        ...(review !== undefined ? { needsReview: review } : {}),
        ...(shapeReasons ? { needsReview: true, reviewReasons: shapeReasons } : {}),
      } : segment;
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
  /** 每次点名的点（存进结果，复核时补点名用）。 */
  clicks?: Array<{ pts: number; points: Array<{ dancer: number; x: number; y: number }> }>;
  calibration: StageCalibration | null;
  sampleFps?: number;
  maxFormations?: number;
  minStableSeconds?: number;
}

export interface AssembleFormationRunOptions {
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  sampleFps: number;
  maxFormations?: number;
  minStableSeconds?: number;
  calibration: StageCalibration | null;
  platform: string;
  model: string;
  engine: AutoFormationAnalysisRun["engine"];
  processingTimeSeconds?: number;
  nativeDiagnostics?: NativePoseAnalysisDiagnostics;
  targetPoints: NativePosePoint[];
  identity?: IdentityRunMeta;
}

/**
 * 返工 1：合并选胜者用的「这一段单独认形状」——在原始（合并前）结果上只对这一段跑 withRegularShapes，返回模板编号（认不出为 "free"）。
 * 合并后的队形站位、名字、代表时刻都取胜者段本身；这里只决定谁当胜者。
 */
export function segmentShapeOf(
  rawRun: AutoFormationAnalysisRun,
  calibration?: StageCalibration | null,
): (segment: AutoFormationSegment) => string | undefined {
  // withRegularShapes 对每个队形是各自独立 map 的（全局量只有排序后的帧、参考身高、地面估计和全片测量误差，与队形无关），
  // 所以对整份原始结果算一次、按编号查表，和逐段单独算结果相同（审查第 2 轮 S1：逐段算每次都重做全局计算）。第一次要用时才算。
  let table: Map<string, string | undefined> | undefined;
  return (segment) => {
    if (!table) {
      table = new Map(withRegularShapes(rawRun, undefined, calibration ?? null).formations.map((formation) =>
        [formation.formationId, formation.templateId ?? formation.shape ?? undefined]));
    }
    return table.get(segment.linkedFormationId);
  };
}

/**
 * 第 4–5 步统一装配函数（R-06）：buildAnchoredAnalysisRun 与 rebuildWithSwap 共用，
 * 保证首次识别与对调编号重建采用完全一致的切分、站位与归整口径。
 */
export function assembleFormationRunFromFrames(
  options: AssembleFormationRunOptions,
): AutoFormationAnalysisRun {
  const motion = frameMotionOf(options.frames, options.expectedPeople);
  const maxFormations = options.maxFormations ?? MAX_FORMATIONS;
  const rawRun = buildAutoFormationAnalysisRun({
    frames: options.frames,
    expectedPeople: options.expectedPeople,
    sampleFps: options.sampleFps,
    // 合并相邻几乎相同队形在 maxFormations 截断与生成过渡之前进行（R-04 / R-11）。
    maxFormations: Number.MAX_SAFE_INTEGER,
    minStableSeconds: options.minStableSeconds ?? 1.5,
    calibration: options.calibration,
    platform: options.platform,
    model: options.model,
    engine: options.engine,
    ...(options.processingTimeSeconds !== undefined
      ? { processingTimeSeconds: options.processingTimeSeconds } : {}),
    ...(options.nativeDiagnostics ? { nativeDiagnostics: options.nativeDiagnostics } : {}),
    targetPoints: options.targetPoints,
    targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(options.expectedPeople),
    clampToStage: true,
    frameMotion: (timestamp) => motion.get(timestamp),
    ...(options.identity ? { identity: options.identity } : {}),
  });
  const mergedRun = mergeSimilarNeighbours(rawRun, options.frames, {
    maxFormations,
    motion,
    calibration: options.calibration,
    shapeOf: segmentShapeOf(rawRun, options.calibration),
  });
  return withRegularShapes(mergedRun, undefined, options.calibration ?? null);
}

/** 身份结果 → 队形分析结果（预览）。 */
export function buildAnchoredAnalysisRun(input: AnchoredRunInput): AutoFormationAnalysisRun {
  const sampleFps = input.sampleFps ?? ANALYSIS_SAMPLE_FPS;
  const frames = fillUnlabelledByElimination(
    buildIdentityPoseFrames(input.detection, input.labels, input.expectedPeople, sampleFps), input.expectedPeople);
  const identity: IdentityRunMeta = {
    method: IDENTITY_METHOD,
    detectionSource: input.detection.source,
    detectionFps: input.detection.detectionFps,
    colourCues: input.colourCues !== false,
    ...(input.tracking ? { tracking: input.tracking } : {}),
    anchorTimes: [...input.anchorTimes],
    usableClicks: [...input.usableClicks],
    ...(input.clicks ? { clicks: input.clicks.map((click) => ({ pts: click.pts, points: click.points.map((point) => ({ ...point })) })) } : {}),
    precheck: {
      S: input.precheck.S, C: input.precheck.C, U: input.precheck.U, X: input.precheck.X,
      comparablePairs: input.precheck.comparablePairs, tier: input.tier,
    },
    labelsBySource: countLabelsBySource(input.labels),
    consistencyCuts: input.consistencyCuts,
    corrections: [],
  };
  return assembleFormationRunFromFrames({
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
    identity,
  });
}
