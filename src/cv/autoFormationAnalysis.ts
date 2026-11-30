import type { StageCalibration } from "../types";
import type {
  Formation,
  FormationDancer,
  FormationReviewReason,
} from "../types/formation";
import type {
  AutoFormationAnalysisRun,
  AutoFormationHoldSource,
  AutoFormationSegment,
  FormationTransition,
  IdentityRunMeta,
  NativePoseFrameDetection,
  NativePoseAnalysisDiagnostics,
  NativePosePerson,
  NativePosePoint,
} from "../types/nativePose";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { videoToStagePoint } from "../utils/stageCoords";
import { estimateGroundPlane, groundDepths, groundPosition, groundToStage, type GroundPlane } from "./groundPlane";
import { RELATIVE_ROW_GAP, ROW_ERROR_K, rowStructureOf, type RegularizeRowOptions } from "./formationShape";
import {
  CROUCH_RATIO,
  DEPTH_WEIGHT,
  HEIGHT_DEPTH_DISAGREE_LIMIT,
  crouchedDancers,
  estimateFootDepthError,
  frameMotionOf,
  hasOrderSwap,
  referenceHeights,
  relativeDepths,
  segmentDancerDepthErrors,
  smoothFootPoints,
  stableBoxHeightDepths,
  type FrameMotion,
  type ReferenceHeights,
} from "./holdSegmentation";
import { GUESSED_IDENTITY_CONFIDENCE, IDENTITY_DOUBT_SHARE, OVERLAP_FOOT_THRESHOLD, foregroundOverlapOf, occludedDancers, overlappedDancers } from "./identityFrames";
import {
  buildStableDancerFrames,
  MAX_EXPECTED_PEOPLE,
  type StableDancerDetection,
  type StableDancerInputFrame,
} from "./stableDancerSlots";
import { median, round2, round3 } from "../utils/collections";

/** 算站位时围绕代表时刻前后取干净帧的窗口半径（秒，设计稿第三节）。 */
const POSITION_WINDOW_SECONDS = 0.5;
/** 站位子窗口内至少这么多帧才直接用窗口，不足时按稳度分取至多 POSITION_FALLBACK_MAX_FRAMES 帧。 */
const POSITION_MIN_WINDOW_FRAMES = 3;
const POSITION_FALLBACK_MAX_FRAMES = 5;

/**
 * 代表帧候选的 ±0.5 秒框高变化率上限（人高 / 秒，派活单 D2）。
 * 标定（contemporary-piece.dance）：全部 23 个常规站定段内帧最小框高变化率为 0.010–0.137，
 * 而 f20（152.0–154.6s）起身途中帧为 0.245–0.638（站直后回落到 0.045–0.126）。
 */
export const REP_HEIGHT_CHANGE_RATE_LIMIT = 0.20;
/** 代表帧离段首尾的最小距离（秒，派活单 D2）：避免踩在刚到位或即将离开的边缘帧。 */
export const REP_EDGE_MARGIN_SECONDS = 0.3;

/**
 * 合并相邻几乎相同队形的五道锁门限（设计稿第四节 + R-04 / R-11 + 派活单 E）。
 * 标定（contemporary-piece.dance）：
 * - 站位残差门限：去掉两段间整体平移（各舞者位移中位数）后，真重复邻段（如 f14/f15）舞台残差均距 3.70 ≤ 6.5、
 *   单人最大 8.79 ≤ 10，画面去平移残差 layout = 0.133 ≤ 0.25、worst = 0.371 ≤ 0.50；
 *   真正换了队形的紧邻段去平移后残差均距仍 ≥ 6.16 且单人最大 ≥ 11.68（或触发 order / rows 锁）。
 * - 整体平移上限：只放过“全体往前或往旁边挪了一点”——f14/f15（[91.9–94.5s] → [95.4–97.5s]）全体前移约 19–25 px，
 *   舞台中位平移 10.80 单位（< 15）、画面加权中位平移 0.349 人高（< 0.50）；
 *   按样本透视比例，15 舞台单位前后平移约合 0.485 加权人高，且 0.50 人高约等于横向半个身位（而整排走开 0.75 人高的
 *   真实换位仍会被拦下）；超过上限按不同队形处理。
 */
export const MERGE_NEIGHBOUR_MAX_GAP_SECONDS = 3;
export const MERGE_NEIGHBOUR_STAGE_MEAN_LIMIT = 6.5;
export const MERGE_NEIGHBOUR_STAGE_MAX_LIMIT = 10;
export const MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT = 15;
export const MERGE_NEIGHBOUR_IMAGE_LAYOUT_LIMIT = 0.25;
export const MERGE_NEIGHBOUR_IMAGE_WORST_LIMIT = 0.5;
export const MERGE_NEIGHBOUR_IMAGE_SHIFT_LIMIT = 0.5;

export interface BuildAutoFormationAnalysisOptions {
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  sampleFps: number;
  maxFormations: number;
  minStableSeconds: number;
  calibration: StageCalibration | null;
  /**
   * 没有手动校准时，用这些帧里的舞者估计地面透视（见 groundPlane.ts）；缺省就是 frames。
   * 只拿一小段帧重算（存此刻）时要传整段识别的帧，位置才和整段的队形用同一把尺。
   */
  groundFrames?: NativePoseFrameDetection[];
  platform: string;
  model: string;
  engine: AutoFormationAnalysisRun["engine"];
  processingTimeSeconds?: number;
  nativeDiagnostics?: NativePoseAnalysisDiagnostics;
  /** 第一次点名时每个编号点在画面上的位置（归一化），原样写进结果。 */
  targetPoints: NativePosePoint[];
  /** 3 次点名的离线身份阶段的运行记录；给了就原样写进结果。 */
  identity?: IdentityRunMeta;
  /** 一个编号被采用所需的检测分数下限；缺省 0.5。 */
  targetMinimumConfidence?: number;
  /**
   * 一帧里最多允许几位舞者没有编号而仍然出队形：缺的人停在最后一次确定的位置并标成不确定。
   * 缺省 0（缺一个人这一帧就不用）。从没出现过的人没有位置可用，不算在内。
   */
  maxHeldDancers?: number;
  /** 把落在校准舞台之外的位置夹回舞台边缘并标成不确定。 */
  clampToStage?: boolean;
  /**
   * 每个抽样帧的动静（按时间戳查）：hold 是它所属的站定段编号，同一个编号的连续帧算一个队形；
   * null（或查不到）表示在换位，不进任何队形；calmness 越小越稳，队形的代表画面取段内最稳的一帧。
   */
  frameMotion: (timestamp: number) => { hold: number | null; calmness: number; loose?: boolean; stack?: boolean; standing?: boolean; heightChangeRate?: number } | undefined;
}

interface TrackedFrame {
  /** 这一帧里靠上一次位置顶上的舞者数。 */
  heldDancers: number;
  /** 这一帧里靠排除法补上编号的舞者数（身份置信度 ≤ GUESSED_IDENTITY_CONFIDENCE）：位置不算干净。 */
  guessedDancers: number;
  /**
   * 这一帧里编号把握不到 1 的舞者数（含挤成一团后推断的 0.8）：位置是真检测到的，算站位照用，
   * 但队形要标待确认（2026-11-30 修串号第 2 步）。
   */
  inferredDancers: number;
  /** 所属站定段；null = 正在换位（不进任何队形）。 */
  hold: number | null;
  /** 越小越稳。 */
  calmness: number;
  /** 靠「排法没变」并进这一段的帧：只延长时间，段里有站定帧时不参与算站位。 */
  loose?: boolean;
  /** 一路纵队的帧：看不见的人是被前面的人挡住了。 */
  stack?: boolean;
  /** 是否通过站定速度门限（缺省按 !loose && !stack）。 */
  standing: boolean;
  /** ±0.5 秒窗口内全员中位框高变化率（人高 / 秒，派活单 D2）。 */
  heightChangeRate: number;
  /** 这一帧被前景框挡住的舞者编号（R-07，交叠 > 0.6）。 */
  occludedIds: Set<number>;
  /** 这一帧被前景框中度交叠的舞者编号（派活单 D1.3，交叠 > 0.25）。 */
  overlappedIds: Set<number>;
  /** 这一帧每位舞者的前景交叠比（0..1），用于挑低交叠补位帧。 */
  overlaps: Map<number, number>;
  /** 这一帧每位舞者的姿态比（h / refH），用于优先挑站直帧补位。 */
  postureRatios: Map<number, number>;
  /** 这一帧处于弯腰 / 蹲伏姿态的舞者编号（R-07）。 */
  crouchedIds: Set<number>;
  timestamp: number;
  dancers: FormationDancer[];
  detectedPeople: number;
  meanConfidence: number;
  needsReview: boolean;
}

interface Candidate {
  point: NativePosePoint;
  confidence: number;
  source: "foot" | "bbox" | "keypoint";
  trackId: string;
  trackingState: NativePosePerson["trackingState"];
  identityConfidence: number;
  needsReview: boolean;
}

interface StableCandidate extends StableDancerDetection {
  source: Candidate["source"];
}

export function buildAutoFormationAnalysisRun(
  options: BuildAutoFormationAnalysisOptions,
): AutoFormationAnalysisRun {
  if (!Number.isInteger(options.expectedPeople) || options.expectedPeople < 1 || options.expectedPeople > MAX_EXPECTED_PEOPLE) {
    throw new Error(`Native auto-formation analysis supports an integer dancer count from 1 to ${MAX_EXPECTED_PEOPLE}.`);
  }
  const expectedPeople = options.expectedPeople;
  // 手动校准优先；没有校准就从舞者自己估计地面透视；估计不出来（样本太少）才退回按画面比例。
  const ground = options.calibration?.calibrated ? null : estimateGroundPlane(options.groundFrames ?? options.frames);
  const trackedFrames = buildTrackedFrames({
    frames: options.frames,
    expectedPeople,
    calibration: options.calibration,
    ground,
    targetMinimumConfidence: options.targetMinimumConfidence,
    maxHeldDancers: options.maxHeldDancers,
    clampToStage: options.clampToStage,
    frameMotion: options.frameMotion,
  });
  // 分段完全由站定段决定；不再按舞台坐标合并相邻段（那样会把「只是前后换了人」的两个队形并成一个）。
  const segments = buildStableSegments({
    trackedFrames,
    expectedPeople,
    sampleFps: options.sampleFps,
    minStableSeconds: options.minStableSeconds,
  }).slice(0, Math.max(1, options.maxFormations));
  const rejectedTimes = trackedFrames.flatMap((frame, index) => [
    ...(frame.needsReview ? [frame.timestamp] : []),
    ...(index > 0 && frame.timestamp - trackedFrames[index - 1].timestamp > 1.5 / options.sampleFps
      ? [trackedFrames[index - 1].timestamp + 1 / options.sampleFps] : []),
  ]);
  rejectedTimes.push(...(options.nativeDiagnostics?.frameExtractionFailures.map((failure) => failure.requestedTimestamp) ?? []));
  const missingSampleCount = trackedFrames.reduce((count, frame, index) => count + (index === 0 ? 0 :
    Math.max(0, Math.round((frame.timestamp - trackedFrames[index - 1].timestamp) * options.sampleFps) - 1)), 0);

  const formations = segments.map((segment, index): Formation => ({
    formationId: segment.linkedFormationId,
    name: `Formation ${index + 1}`,
    videoTime: segment.representativeTime,
    dancers: segment.dancers,
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: segment.needsReview,
    ...(segment.reviewReasons && segment.reviewReasons.length > 0
      ? { reviewReasons: segment.reviewReasons }
      : {}),
  }));

  return {
    engine: options.engine,
    platform: options.platform,
    model: options.model,
    sampleFps: options.sampleFps,
    expectedPeople,
    processedAt: new Date().toISOString(),
    applicationStatus: "preview",
    ...(options.identity ? { identity: options.identity } : {}),
    targetPoints: options.targetPoints.map((point) => ({ ...point })),
    targetCoverage: {
      totalFrameCount: Math.max(trackedFrames.length + missingSampleCount, options.nativeDiagnostics?.attemptedFrameCount ?? 0),
      usableFrameCount: trackedFrames.filter((frame) => !frame.needsReview).length,
      ...(options.maxHeldDancers ? {
        heldFrameCount: trackedFrames.filter((frame) => !frame.needsReview && frame.heldDancers > 0).length,
        completeFrameCount: trackedFrames.filter((frame) =>
          !frame.needsReview && frame.heldDancers === 0 && frame.guessedDancers === 0).length,
      } : {}),
      ...(rejectedTimes.length > 0 ? {
        firstRejectedTime: Math.min(...rejectedTimes),
      } : {}),
    },
    ...(options.processingTimeSeconds !== undefined
      ? { processingTimeSeconds: options.processingTimeSeconds }
      : {}),
    ...(options.nativeDiagnostics
      ? { nativeDiagnostics: options.nativeDiagnostics }
      : {}),
    frames: [...options.frames].sort((a, b) => a.timestamp - b.timestamp),
    segments,
    formations,
    formationTransitions: buildFormationTransitions(segments).filter((transition) =>
      trackedFrames.filter((frame) => frame.timestamp >= transition.startTime && frame.timestamp <= transition.endTime)
        .every((frame, index, frames) => !frame.needsReview &&
          (index === 0 || frame.timestamp - frames[index - 1].timestamp <= 1.5 / options.sampleFps))),
  };
}

export type NeighbourMergeLock = "stack" | "gap" | "stage" | "image" | "order" | "rows";

export interface MergeSimilarNeighboursOptions {
  /** 合并后再按此上限截断队形数量（R-11）。不传则不截断。 */
  maxFormations?: number;
  /** 可选复用已算好的 frameMotionOf 结果，避免重复计算。 */
  motion?: Map<number, FrameMotion>;
  /** 可选舞台校准信息；有手动校准时第 5 道锁不走地面透视估算。 */
  calibration?: StageCalibration | null;
}

interface NeighbourMergeContext {
  sortedFrames: NativePoseFrameDetection[];
  tall: ReferenceHeights;
  smoothed: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>;
  ground: GroundPlane | null;
  videoDepthError: number;
}

function nearestPoseFrame(
  sortedFrames: NativePoseFrameDetection[],
  timestamp: number,
): NativePoseFrameDetection | undefined {
  let best: NativePoseFrameDetection | undefined;
  let bestDiff = Infinity;
  for (const frame of sortedFrames) {
    const diff = Math.abs(frame.timestamp - timestamp);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = frame;
    }
  }
  return best && bestDiff <= 0.05 + 1e-6 ? best : undefined;
}

/**
 * 算分排深度（relativeDepths / groundDepths）用的帧筛选（C-07）：
 * 1. 在 positionFrameTimestamps（回退 sourceFrameTimestamps）内按舞者剔除被挡 / 蹲下 / lost 的样本；
 * 2. 若某舞者在窗口内全部样本被剔除，先尝试用同段 sourceFrameTimestamps 里离代表时刻最近的干净帧补位，
 *    全段仍无干净帧则回退保留该舞者在窗口内的原始检测样本。
 */
export function cleanDepthFramesForSegment(
  sortedFrames: NativePoseFrameDetection[],
  segment: Pick<AutoFormationSegment, "positionFrameTimestamps" | "sourceFrameTimestamps" | "representativeTime"> & {
    dancers?: ReadonlyArray<Pick<FormationDancer, "id">>;
  },
  tall: ReferenceHeights,
): { frames: NativePoseFrameDetection[]; timestamps: number[] } {
  const primaryTs = Array.isArray(segment.positionFrameTimestamps) && segment.positionFrameTimestamps.length > 0
    ? segment.positionFrameTimestamps
    : segment.sourceFrameTimestamps;
  const matches = (tsList: number[], timestamp: number) =>
    tsList.some((time) => Math.abs(time - timestamp) < 0.02);
  const windowFrames = sortedFrames.filter((frame) => matches(primaryTs, frame.timestamp));
  if (windowFrames.length === 0) return { frames: [], timestamps: primaryTs };

  const windowMeta = windowFrames.map((frame) => ({
    frame,
    occluded: occludedDancers(frame),
    crouched: crouchedDancers(frame, tall.get(frame)),
  }));

  // D-04：先把 segment.dancers 的全部编号加入 allIds，避免子窗口内完全缺框的舞者漏走同段补帧。
  const allIds = new Set<number>();
  for (const dancer of segment.dancers ?? []) {
    allIds.add(dancer.id);
  }
  const cleanIdsInWindow = new Set<number>();
  const nonLostIdsInWindow = new Set<number>();
  for (const { frame, occluded, crouched } of windowMeta) {
    for (const person of frame.persons) {
      const id = person.targetDancerId;
      if (id === undefined) continue;
      allIds.add(id);
      if (person.trackingState !== "lost") {
        nonLostIdsInWindow.add(id);
        if (!occluded.has(id) && !crouched.has(id)) cleanIdsInWindow.add(id);
      }
    }
  }

  const missingCleanIds = [...allIds].filter((id) => !cleanIdsInWindow.has(id));
  const fallbackPersonByFrame = new Map<NativePoseFrameDetection, Set<number>>();
  const repairedFromSegment = new Set<number>();
  if (missingCleanIds.length > 0 && Array.isArray(segment.sourceFrameTimestamps) && segment.sourceFrameTimestamps.length > 0) {
    const sourceFrames = sortedFrames.filter(
      (frame) => matches(segment.sourceFrameTimestamps, frame.timestamp) && !windowFrames.includes(frame),
    );
    if (sourceFrames.length > 0) {
      const sourceMeta = sourceFrames.map((frame) => ({
        frame,
        occluded: occludedDancers(frame),
        crouched: crouchedDancers(frame, tall.get(frame)),
      }));
      for (const id of missingCleanIds) {
        const cleanElsewhere = sourceMeta
          .filter(({ frame, occluded, crouched }) =>
            !occluded.has(id) && !crouched.has(id) &&
            frame.persons.some((person) => person.targetDancerId === id && person.trackingState !== "lost"))
          .sort((a, b) =>
            Math.abs(a.frame.timestamp - segment.representativeTime) -
            Math.abs(b.frame.timestamp - segment.representativeTime))
          .slice(0, POSITION_FALLBACK_MAX_FRAMES);
        if (cleanElsewhere.length > 0) {
          repairedFromSegment.add(id);
          for (const { frame } of cleanElsewhere) {
            const set = fallbackPersonByFrame.get(frame) ?? new Set<number>();
            set.add(id);
            fallbackPersonByFrame.set(frame, set);
          }
        }
      }
    }
  }

  const outFrames: NativePoseFrameDetection[] = [];
  const outTimestamps: number[] = [];
  for (const { frame, occluded, crouched } of windowMeta) {
    const persons = frame.persons.filter((person) => {
      const id = person.targetDancerId;
      if (id === undefined) return false;
      if (cleanIdsInWindow.has(id)) {
        return person.trackingState !== "lost" && !occluded.has(id) && !crouched.has(id);
      }
      if (repairedFromSegment.has(id)) return false;
      return nonLostIdsInWindow.has(id) ? person.trackingState !== "lost" : true;
    });
    if (persons.length > 0) {
      outFrames.push({ ...frame, persons });
      outTimestamps.push(frame.timestamp);
    }
  }
  for (const [frame, ids] of fallbackPersonByFrame) {
    const persons = frame.persons.filter(
      (person) => person.targetDancerId !== undefined && ids.has(person.targetDancerId) && person.trackingState !== "lost",
    );
    if (persons.length > 0) {
      outFrames.push({ ...frame, persons });
      outTimestamps.push(frame.timestamp);
    }
  }
  return { frames: outFrames, timestamps: outTimestamps };
}

export interface SegmentDepthAnalysis {
  relDepths: Map<number, number>;
  groundDepths: Map<number, number>;
  boxHeights: Map<number, number>;
  dancerErrors: Map<number, number>;
  overlappedIds: Set<number>;
  heightDisagreeIds: Set<number>;
  rowOptions: RegularizeRowOptions;
}

/**
 * 派活单 D1.1–D1.3 统一的段级前后深度分析（供 withRegularShapes 与 mergeSimilarNeighbours 第 5 道锁共用）：
 * 1. 先按 cleanDepthFramesForSegment 清洗强遮挡 / 蹲下 / 缺框；
 * 2. 对站位窗口内前景交叠 > OVERLAP_FOOT_THRESHOLD (0.25) 的舞者，优先用同段内部（距段首尾 ≥ 0.3s）
 *    低交叠站直帧做“相对清洁锚点对齐”的脚点修补，并记入 overlappedIds（分排降权）；
 * 3. 提取稳态 25% 分位框高（stableBoxHeightDepths），与脚点深度比对：不一致者标入 heightDisagreeIds（depthUncertain），
 *    框高仅作辅助不单独分排；
 * 4. 计算每位舞者的站定脚点测量误差 dancerErrors，构造 RegularizeRowOptions。
 */
export function analyzeSegmentDepths(
  sortedFrames: NativePoseFrameDetection[],
  segment: Pick<
    AutoFormationSegment,
    "startTime" | "endTime" | "representativeTime" | "positionFrameTimestamps" | "sourceFrameTimestamps" | "dancers"
  >,
  tall: ReferenceHeights,
  ground: GroundPlane | null,
  videoDepthError = 0,
): SegmentDepthAnalysis {
  const { frames: cleanFrames, timestamps: cleanTs } = cleanDepthFramesForSegment(sortedFrames, segment, tall);
  const relDepths = relativeDepths(cleanFrames, cleanTs);
  const gDepths = ground ? groundDepths(ground, cleanFrames, cleanTs) : new Map<number, number>();

  const primaryTs = Array.isArray(segment.positionFrameTimestamps) && segment.positionFrameTimestamps.length > 0
    ? segment.positionFrameTimestamps
    : segment.sourceFrameTimestamps;
  const posFrames = sortedFrames.filter((frame) =>
    primaryTs.some((time) => Math.abs(time - frame.timestamp) < 0.02),
  );
  const segFrames = sortedFrames.filter(
    (frame) => frame.timestamp >= segment.startTime - 0.02 && frame.timestamp <= segment.endTime + 0.02,
  );
  const medH = (() => {
    const hs = (cleanFrames.length > 0 ? cleanFrames : posFrames).flatMap((frame) =>
      frame.persons
        .filter((p) => p.trackingState !== "lost" && p.bbox)
        .map((p) => p.bbox.y2 - p.bbox.y1)
        .filter((h) => h > 0),
    );
    return hs.length > 0 ? median(hs) : 0;
  })();

  const overlappedIds = new Set<number>();
  if (medH > 0 && posFrames.length > 0) {
    // 先找出站位窗口内干净、低交叠的锚点舞者，用于把同段其他时刻补来的 y2 对齐到当前窗口（避免混入整组前后微移）。
    const cleanAnchorY2 = new Map<number, number>();
    const cleanAnchorGd = new Map<number, number>();
    for (const dancer of segment.dancers) {
      const id = dancer.id;
      const obs = posFrames.flatMap((frame) => {
        const person = frame.persons.find((p) => p.targetDancerId === id && p.trackingState !== "lost" && p.bbox);
        if (!person) return [];
        const h = person.bbox.y2 - person.bbox.y1;
        const refH = tall.get(frame)?.get(id) ?? h;
        const ov = foregroundOverlapOf(person, frame);
        return h > 0 && refH > 0 ? [{ frame, person, ov, ratio: h / refH }] : [];
      });
      const clean = obs.filter((o) => o.ov <= OVERLAP_FOOT_THRESHOLD && o.ratio >= CROUCH_RATIO);
      if (clean.length >= 2 || (clean.length > 0 && obs.length <= 2)) {
        cleanAnchorY2.set(id, median(clean.map((o) => o.person.bbox.y2)));
        if (ground) {
          cleanAnchorGd.set(
            id,
            median(
              clean.map((o) => {
                const y = Math.max(o.person.footPoint?.y ?? o.person.bbox.y2, o.person.bbox.y2);
                const x = o.person.footPoint?.x ?? (o.person.bbox.x1 + o.person.bbox.x2) / 2;
                return -groundPosition(ground, x, y, o.frame.imageSize.height).z;
              }),
            ),
          );
        }
      }
    }

    for (const dancer of segment.dancers) {
      const id = dancer.id;
      if (cleanAnchorY2.has(id)) continue;
      const posObs = posFrames.flatMap((frame) => {
        const person = frame.persons.find((p) => p.targetDancerId === id && p.trackingState !== "lost" && p.bbox);
        if (!person) return [];
        const h = person.bbox.y2 - person.bbox.y1;
        const refH = tall.get(frame)?.get(id) ?? h;
        const ov = foregroundOverlapOf(person, frame);
        return h > 0 && refH > 0 ? [{ frame, person, ov, ratio: h / refH }] : [];
      });
      if (!posObs.some((o) => o.ov > OVERLAP_FOOT_THRESHOLD)) continue;
      overlappedIds.add(id);

      const interiorClean = segFrames.flatMap((frame) => {
        if (
          frame.timestamp < segment.startTime + REP_EDGE_MARGIN_SECONDS - 1e-6 ||
          frame.timestamp > segment.endTime - REP_EDGE_MARGIN_SECONDS + 1e-6
        ) {
          return [];
        }
        const person = frame.persons.find((p) => p.targetDancerId === id && p.trackingState !== "lost" && p.bbox);
        if (!person) return [];
        const h = person.bbox.y2 - person.bbox.y1;
        const refH = tall.get(frame)?.get(id) ?? h;
        const ov = foregroundOverlapOf(person, frame);
        return h > 0 && refH > 0 && ov <= OVERLAP_FOOT_THRESHOLD && h / refH >= CROUCH_RATIO
          ? [{ frame, person, ov, ratio: h / refH }]
          : [];
      });

      if (interiorClean.length >= 3) {
        const upright = interiorClean.filter((o) => o.ratio >= 0.85);
        const pool = upright.length >= 3 ? upright : interiorClean;
        const picked = [...pool]
          .sort(
            (a, b) =>
              a.ov - b.ov ||
              Math.abs(a.frame.timestamp - segment.representativeTime) -
                Math.abs(b.frame.timestamp - segment.representativeTime),
          )
          .slice(0, POSITION_FALLBACK_MAX_FRAMES);
        const anchoredY2 = picked.map((o) => {
          const shifts: number[] = [];
          for (const [aid, anchorY] of cleanAnchorY2) {
            const ap = o.frame.persons.find((p) => p.targetDancerId === aid && p.trackingState !== "lost" && p.bbox);
            if (ap) shifts.push(anchorY - ap.bbox.y2);
          }
          return o.person.bbox.y2 + (shifts.length > 0 ? median(shifts) : 0);
        });
        relDepths.set(id, median(anchoredY2) / medH);
        if (ground) {
          const anchoredGd = picked.map((o) => {
            const y = Math.max(o.person.footPoint?.y ?? o.person.bbox.y2, o.person.bbox.y2);
            const x = o.person.footPoint?.x ?? (o.person.bbox.x1 + o.person.bbox.x2) / 2;
            const gVal = -groundPosition(ground, x, y, o.frame.imageSize.height).z;
            const shifts: number[] = [];
            for (const [aid, anchorG] of cleanAnchorGd) {
              const ap = o.frame.persons.find((p) => p.targetDancerId === aid && p.trackingState !== "lost" && p.bbox);
              if (!ap) continue;
              const ay = Math.max(ap.footPoint?.y ?? ap.bbox.y2, ap.bbox.y2);
              const ax = ap.footPoint?.x ?? (ap.bbox.x1 + ap.bbox.x2) / 2;
              shifts.push(anchorG - -groundPosition(ground, ax, ay, o.frame.imageSize.height).z);
            }
            return gVal + (shifts.length > 0 ? median(shifts) : 0);
          });
          gDepths.set(id, median(anchoredGd));
        }
      }
    }
  }

  const boxHeights = stableBoxHeightDepths(sortedFrames, primaryTs, tall);
  const heightDisagreeIds = new Set<number>();
  if (boxHeights.size >= 2 && relDepths.size >= 2) {
    const medRel = median([...relDepths.values()]);
    const medBoxH = median([...boxHeights.values()]);
    const slope = ground && ground.slope > 0 ? ground.slope : 1;
    if (medBoxH > 0) {
      for (const [id, hQ25] of boxHeights) {
        const rd = relDepths.get(id);
        if (rd === undefined) continue;
        const df = rd - medRel;
        const dh = (hQ25 - medBoxH) / (slope * medBoxH);
        // 脚点显示明显偏前或偏后（≥ 0.035 人高）但稳态框高方向相反，或两者换算深度差超过 HEIGHT_DEPTH_DISAGREE_LIMIT。
        if (
          Math.abs(df - dh) > HEIGHT_DEPTH_DISAGREE_LIMIT &&
          (df * dh <= 0 || Math.abs(df) >= 0.035)
        ) {
          heightDisagreeIds.add(id);
        }
      }
    }
  }

  const dancerErrors = segmentDancerDepthErrors(sortedFrames, segment, tall, videoDepthError);
  const rowOptions: RegularizeRowOptions = {
    depthError: (point) => dancerErrors.get(point.id),
    videoDepthError,
    boxHeight: (point) => boxHeights.get(point.id),
    isOverlapped: (point) => overlappedIds.has(point.id),
  };

  return {
    relDepths,
    groundDepths: gDepths,
    boxHeights,
    dancerErrors,
    overlappedIds,
    heightDisagreeIds,
    rowOptions,
  };
}

interface StageShiftMetrics {
  shift: number;
  residualMean: number;
  residualMax: number;
}

/** 派活单 E：先减去两段共同舞者舞台位移的中位数（整体平移），再算残差均值与单人最大残差。 */
function stageMetricsWithoutTranslation(
  a: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y">>,
  b: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y">>,
): StageShiftMetrics | null {
  const moves: Array<{ dx: number; dy: number }> = [];
  for (const da of a) {
    const db = b.find((item) => item.id === da.id);
    if (db) moves.push({ dx: db.x - da.x, dy: db.y - da.y });
  }
  if (moves.length === 0) return null;
  const shiftX = moves.length >= 2 ? median(moves.map((m) => m.dx)) : 0;
  const shiftY = moves.length >= 2 ? median(moves.map((m) => m.dy)) : 0;
  const residuals = moves.map((m) => Math.hypot(m.dx - shiftX, m.dy - shiftY));
  return {
    shift: Math.hypot(shiftX, shiftY),
    residualMean: residuals.reduce((sum, value) => sum + value, 0) / residuals.length,
    residualMax: Math.max(...residuals),
  };
}

interface ImageShiftMetrics {
  shift: number;
  residualLayout: number;
  residualWorst: number;
}

/** 派活单 E：在画面归一化脚点位移（按人高归一、前后乘 DEPTH_WEIGHT）上先减去全体中位平移，再算残差。 */
function imageMetricsWithoutTranslation(
  a: NativePoseFrameDetection,
  b: NativePoseFrameDetection,
  tall?: ReferenceHeights,
  smoothed?: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>,
): ImageShiftMetrics | null {
  const moves: Array<{ dx: number; dy: number }> = [];
  for (const person of a.persons) {
    if (person.targetDancerId === undefined) continue;
    const other = b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    if (!other) continue;
    const heightA = person.bbox.y2 - person.bbox.y1;
    const heightB = other.bbox.y2 - other.bbox.y1;
    const height =
      ((tall?.get(a)?.get(person.targetDancerId) ?? heightA) +
        (tall?.get(b)?.get(person.targetDancerId) ?? heightB)) / 2;
    if (!(height > 0)) continue;
    const footA = smoothed?.get(a)?.get(person.targetDancerId) ?? person.footPoint;
    const footB = smoothed?.get(b)?.get(person.targetDancerId) ?? other.footPoint;
    moves.push({ dx: (footB.x - footA.x) / height, dy: (footB.y - footA.y) / height });
  }
  if (moves.length === 0) return null;
  const shiftDx = moves.length >= 2 ? median(moves.map((m) => m.dx)) : 0;
  const shiftDy = moves.length >= 2 ? median(moves.map((m) => m.dy)) : 0;
  const residuals = moves.map((m) => Math.hypot(m.dx - shiftDx, DEPTH_WEIGHT * (m.dy - shiftDy)));
  return {
    shift: Math.hypot(shiftDx, DEPTH_WEIGHT * shiftDy),
    residualLayout: residuals.reduce((sum, value) => sum + value, 0) / residuals.length,
    residualWorst: Math.max(...residuals),
  };
}

/**
 * 检查相邻两段是否触碰合并五道锁（加纵队锁），返回所有拦下合并的锁名；空数组表示可以合并（R-04 / R-11 / 派活单 E）。
 */
export function neighbourMergeLocks(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
  frames: NativePoseFrameDetection[],
  context?: NeighbourMergeContext,
): NeighbourMergeLock[] {
  const ctx: NeighbourMergeContext = context ?? (() => {
    const sortedFrames = [...frames].sort((x, y) => x.timestamp - y.timestamp);
    const tall = referenceHeights(sortedFrames);
    return {
      sortedFrames,
      tall,
      smoothed: smoothFootPoints(sortedFrames),
      ground: estimateGroundPlane(sortedFrames),
      videoDepthError: estimateFootDepthError(sortedFrames, [a, b], tall),
    };
  })();

  const locks: NeighbourMergeLock[] = [];
  if (a.stacked || a.holdSource === "stack" || b.stacked || b.holdSource === "stack") {
    locks.push("stack");
  }
  if (b.startTime - a.endTime > MERGE_NEIGHBOUR_MAX_GAP_SECONDS + 1e-6) {
    locks.push("gap");
  }

  const stageMetrics = stageMetricsWithoutTranslation(a.dancers, b.dancers);
  if (
    !stageMetrics ||
    stageMetrics.shift > MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT + 1e-9 ||
    stageMetrics.residualMean > MERGE_NEIGHBOUR_STAGE_MEAN_LIMIT + 1e-9 ||
    stageMetrics.residualMax > MERGE_NEIGHBOUR_STAGE_MAX_LIMIT + 1e-9
  ) {
    locks.push("stage");
  }

  const repA = nearestPoseFrame(ctx.sortedFrames, a.representativeTime);
  const repB = nearestPoseFrame(ctx.sortedFrames, b.representativeTime);
  const imageMetrics = repA && repB
    ? imageMetricsWithoutTranslation(repA, repB, ctx.tall, ctx.smoothed)
    : null;
  if (
    !imageMetrics ||
    imageMetrics.shift > MERGE_NEIGHBOUR_IMAGE_SHIFT_LIMIT + 1e-9 ||
    imageMetrics.residualLayout > MERGE_NEIGHBOUR_IMAGE_LAYOUT_LIMIT + 1e-9 ||
    imageMetrics.residualWorst > MERGE_NEIGHBOUR_IMAGE_WORST_LIMIT + 1e-9
  ) {
    locks.push("image");
  }

  if (!repA || !repB || hasOrderSwap(repA, repB, ctx.tall)) {
    locks.push("order");
  }

  const anA = analyzeSegmentDepths(ctx.sortedFrames, a, ctx.tall, ctx.ground, ctx.videoDepthError);
  const anB = analyzeSegmentDepths(ctx.sortedFrames, b, ctx.tall, ctx.ground, ctx.videoDepthError);
  const rowsA = rowStructureOf(
    a.dancers,
    (dancer) => anA.relDepths.get(dancer.id),
    ctx.ground ? (dancer) => anA.groundDepths.get(dancer.id) : undefined,
    anA.rowOptions,
  );
  const rowsB = rowStructureOf(
    b.dancers,
    (dancer) => anB.relDepths.get(dancer.id),
    ctx.ground ? (dancer) => anB.groundDepths.get(dancer.id) : undefined,
    anB.rowOptions,
  );
  const rowsMatch =
    rowsA.length > 0 &&
    rowsA.length === rowsB.length &&
    rowsA.every((count, index) => count === rowsB[index]);
  if (!rowsMatch) {
    // 派活单 D3：只放宽因测量误差造成的多排结构微差（如 [2,1,2] ↔ [3,2]/[2,3]）；
    // 一排（length === 1）↔ 多排（length ≥ 2）绝不放宽，确保“一排 → 前 2 后 3 不合并”。
    let withinDepthError = false;
    if (rowsA.length >= 2 && rowsB.length >= 2 && anA.relDepths.size >= 2 && anB.relDepths.size >= 2) {
      const commonIds = a.dancers
        .map((d) => d.id)
        .filter((id) => anA.relDepths.has(id) && anB.relDepths.has(id));
      if (commonIds.length === a.dancers.length && commonIds.length === b.dancers.length) {
        const medA = median(commonIds.map((id) => anA.relDepths.get(id)!));
        const medB = median(commonIds.map((id) => anB.relDepths.get(id)!));
        withinDepthError = commonIds.every((id) => {
          const diff = Math.abs((anA.relDepths.get(id)! - medA) - (anB.relDepths.get(id)! - medB));
          const errA = anA.dancerErrors.get(id) ?? ctx.videoDepthError;
          const errB = anB.dancerErrors.get(id) ?? ctx.videoDepthError;
          const limit = Math.max(RELATIVE_ROW_GAP.min, ROW_ERROR_K * Math.hypot(errA, errB));
          return diff <= limit + 1e-9;
        });
      }
    }
    if (!withinDepthError) {
      locks.push("rows");
    }
  }

  return locks;
}

function reviewAnomalyCounts(reasons: FormationReviewReason[] | undefined): { total: number; whole: number } {
  const total = new Set<number>();
  const whole = new Set<number>();
  for (const reason of reasons ?? []) {
    for (const id of reason.dancerIds) total.add(id);
    if (Array.isArray(reason.wholeDancerIds)) {
      for (const id of reason.wholeDancerIds) whole.add(id);
    } else if (reason.whole) {
      for (const id of reason.dancerIds) whole.add(id);
    }
  }
  return { total: total.size, whole: whole.size };
}

/** C-04：合并选胜者：core 优先于 loose；同来源先选无 reviewReasons 且不待确认（或异常人数更少）的段，同级再比 calmness。 */
function prefersMergedCandidate(
  prev: { segment: AutoFormationSegment; ownNeedsReview: boolean; calmness: number },
  curr: { segment: AutoFormationSegment; ownNeedsReview: boolean; calmness: number },
): boolean {
  const prevSource = (prev.segment.holdSource ?? "core") === "core" ? 0 : 1;
  const currSource = (curr.segment.holdSource ?? "core") === "core" ? 0 : 1;
  if (currSource !== prevSource) return currSource < prevSource;
  const prevAnom = reviewAnomalyCounts(prev.segment.reviewReasons);
  const currAnom = reviewAnomalyCounts(curr.segment.reviewReasons);
  const prevTier = !prev.ownNeedsReview && prevAnom.total === 0 ? 0 : 1;
  const currTier = !curr.ownNeedsReview && currAnom.total === 0 ? 0 : 1;
  if (currTier !== prevTier) return currTier < prevTier;
  if (currAnom.total !== prevAnom.total) return currAnom.total < prevAnom.total;
  if (currAnom.whole !== prevAnom.whole) return currAnom.whole < prevAnom.whole;
  return curr.calmness < prev.calmness;
}

/**
 * 独立纯函数：合并相邻几乎相同的站定段（R-04 / R-11），在 maxFormations 截断与生成过渡之前执行。
 * buildAutoFormationAnalysisRun 本身保持不变；统一装配函数在它之后紧接调用本函数。
 */
export function mergeSimilarNeighbours(
  run: AutoFormationAnalysisRun,
  frames: NativePoseFrameDetection[] = run.frames,
  options: MergeSimilarNeighboursOptions = {},
): AutoFormationAnalysisRun {
  if (run.segments.length === 0) return run;

  const sortedFrames = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const tall = referenceHeights(sortedFrames);
  // C-06：与 neighbourMergeLocks、withRegularShapes 保持同一 groundDepth 启用条件（不因已校准关闭地面辅助分排）。
  const context: NeighbourMergeContext = {
    sortedFrames,
    tall,
    smoothed: smoothFootPoints(sortedFrames),
    ground: estimateGroundPlane(sortedFrames),
    videoDepthError: estimateFootDepthError(sortedFrames, run.segments, tall),
  };

  let motion = options.motion;
  const calmnessAt = (timestamp: number): number => {
    if (!motion) motion = frameMotionOf(sortedFrames, run.expectedPeople);
    const frame = nearestPoseFrame(sortedFrames, timestamp);
    return frame ? (motion.get(frame.timestamp)?.calmness ?? Infinity) : Infinity;
  };

  const validTransitionKeys = new Set(
    run.formationTransitions.map((transition) => `${transition.fromFormationId}->${transition.toFormationId}`),
  );

  interface MergedGroup {
    firstSegment: AutoFormationSegment;
    lastSegment: AutoFormationSegment;
    segment: AutoFormationSegment;
    firstOldFormationId: string;
    lastOldFormationId: string;
    representativeCalmness: number | undefined;
    winnerNeedsReview: boolean;
  }

  const mergedGroups: MergedGroup[] = [];
  let didMerge = false;

  for (const current of run.segments) {
    const previous = mergedGroups[mergedGroups.length - 1];
    // C-05 + D-05：连续合并 3 段以上时，除与当前胜者段比较外，还要同时与紧邻上一原始段 lastSegment
    // 过五道锁，且与组内首段 firstSegment 比较 stage / image / order / rows。
    const canMerge =
      previous !== undefined &&
      neighbourMergeLocks(previous.segment, current, sortedFrames, context).length === 0 &&
      (previous.lastSegment === previous.segment ||
        neighbourMergeLocks(previous.lastSegment, current, sortedFrames, context).length === 0) &&
      (previous.firstSegment === previous.segment ||
        neighbourMergeLocks(previous.firstSegment, current, sortedFrames, context).every((lock) => lock === "gap"));
    if (canMerge) {
      didMerge = true;
      const prevCalm = previous.representativeCalmness ?? calmnessAt(previous.segment.representativeTime);
      const currCalm = calmnessAt(current.representativeTime);
      const pickCurrent = prefersMergedCandidate(
        { segment: previous.segment, ownNeedsReview: previous.winnerNeedsReview, calmness: prevCalm },
        { segment: current, ownNeedsReview: current.needsReview, calmness: currCalm },
      );
      const winner = pickCurrent ? current : previous.segment;
      const winnerCalm = pickCurrent ? currCalm : prevCalm;
      const winnerNeedsReview = pickCurrent ? current.needsReview : previous.winnerNeedsReview;
      const needsReview = previous.segment.needsReview || current.needsReview;
      const sourceFrameTimestamps = Array.from(
        new Set([...previous.segment.sourceFrameTimestamps, ...current.sourceFrameTimestamps]),
      ).sort((x, y) => x - y);

      const combined: AutoFormationSegment = {
        ...winner,
        startTime: previous.segment.startTime,
        endTime: current.endTime,
        needsReview,
        lowConfidence: winner.lowConfidence || needsReview,
        detectedPeople: Math.max(previous.segment.detectedPeople, current.detectedPeople),
        sourceFrameTimestamps,
      };
      if (winner.reviewReasons && winner.reviewReasons.length > 0) {
        combined.reviewReasons = winner.reviewReasons;
      } else {
        delete combined.reviewReasons;
      }

      previous.segment = combined;
      previous.lastSegment = current;
      previous.lastOldFormationId = current.linkedFormationId;
      previous.representativeCalmness = winnerCalm;
      previous.winnerNeedsReview = winnerNeedsReview;
    } else {
      mergedGroups.push({
        firstSegment: current,
        lastSegment: current,
        segment: current,
        firstOldFormationId: current.linkedFormationId,
        lastOldFormationId: current.linkedFormationId,
        representativeCalmness: undefined,
        winnerNeedsReview: current.needsReview,
      });
    }
  }

  const limited = options.maxFormations !== undefined
    ? mergedGroups.slice(0, Math.max(1, options.maxFormations))
    : mergedGroups;

  if (!didMerge && limited.length === run.segments.length) return run;

  const segments: AutoFormationSegment[] = limited.map((group, index) => ({
    ...group.segment,
    segmentId: `auto-segment-${index + 1}`,
    linkedFormationId: `auto-form-${index + 1}`,
  }));

  const formations: Formation[] = segments.map((segment, index) => ({
    formationId: segment.linkedFormationId,
    name: `Formation ${index + 1}`,
    videoTime: segment.representativeTime,
    dancers: segment.dancers,
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: segment.needsReview,
    ...(segment.reviewReasons && segment.reviewReasons.length > 0
      ? { reviewReasons: segment.reviewReasons }
      : {}),
  }));

  const formationTransitions = buildFormationTransitions(segments).filter((_transition, index) =>
    validTransitionKeys.has(`${limited[index].lastOldFormationId}->${limited[index + 1].firstOldFormationId}`),
  );

  return {
    ...run,
    segments,
    formations,
    formationTransitions,
  };
}

function buildTrackedFrames(options: {
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  calibration: StageCalibration | null;
  ground: GroundPlane | null;
  targetMinimumConfidence?: number;
  maxHeldDancers?: number;
  clampToStage?: boolean;
  frameMotion: BuildAutoFormationAnalysisOptions["frameMotion"];
}): TrackedFrame[] {
  const sortedFrames = [...options.frames].sort((a, b) => a.timestamp - b.timestamp);
  const tall = referenceHeights(sortedFrames);
  const stableInputFrames: StableDancerInputFrame[] = sortedFrames.map((frame) => ({
    timestamp: frame.timestamp,
    detections: frame.persons
      .map((person) => nativePersonToStableDetection(person, frame, options.calibration, options.ground))
      .filter((item): item is StableCandidate => item !== null),
  }));
  const stableFrames = buildStableDancerFrames(
    stableInputFrames,
    options.expectedPeople,
    options.targetMinimumConfidence,
  );
  let previous: FormationDancer[] = [];
  const seen = new Set<number>();
  const maxHeld = Math.max(0, options.maxHeldDancers ?? 0);
  return stableFrames.map((stableFrame, frameIndex) => {
    const frame = sortedFrames[frameIndex];
    const motion = options.frameMotion(stableFrame.timestamp);
    let heldDancers = 0;
    let heldWithoutPosition = false;
    const dancers = stableFrame.slots.map((slot) => {
      if (slot.detection) {
        seen.add(slot.dancerId);
        const dancer = stableDetectionToDancer(slot.dancerId, slot.detection);
        return options.clampToStage ? clampDancerToStage(dancer) : dancer;
      }
      heldDancers += 1;
      if (!seen.has(slot.dancerId)) heldWithoutPosition = true;
      const prior = previous.find((dancer) => dancer.id === slot.dancerId);
      return prior
        ? {
            ...prior,
            trackingState: "lost" as const,
            identityConfidence: 0,
            depthUncertain: true,
          }
        : createPlaceholderDancer(slot.dancerId, options.expectedPeople);
    });
    previous = dancers;

    const assignedDetections = stableFrame.slots.flatMap(
      (slot) => slot.detection ? [slot.detection] : [],
    );

    const overlaps = new Map<number, number>();
    const postureRatios = new Map<number, number>();
    const frameRefHeights = tall.get(frame);
    for (const person of frame.persons) {
      const id = person.targetDancerId;
      if (id === undefined || person.trackingState === "lost" || !person.bbox) continue;
      overlaps.set(id, foregroundOverlapOf(person, frame));
      const h = person.bbox.y2 - person.bbox.y1;
      const refH = frameRefHeights?.get(id) ?? h;
      if (h > 0 && refH > 0) postureRatios.set(id, h / refH);
    }

    return {
      timestamp: stableFrame.timestamp,
      dancers,
      detectedPeople: assignedDetections.length,
      meanConfidence:
        assignedDetections.length > 0
          ? assignedDetections.reduce((sum, detection) => sum + detection.confidence, 0) /
            assignedDetections.length
          : 0,
      heldDancers,
      guessedDancers: maxHeld > 0
        ? stableFrame.slots.filter((slot) => slot.detection && slot.detection.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6).length : 0,
      inferredDancers: maxHeld > 0
        ? stableFrame.slots.filter((slot) => slot.detection && slot.detection.identityConfidence < 1).length : 0,
      hold: motion?.hold ?? null,
      calmness: motion?.calmness ?? Infinity,
      loose: motion?.loose,
      stack: motion?.stack,
      standing: motion?.standing ?? (!motion?.loose && !motion?.stack),
      heightChangeRate: motion?.heightChangeRate ?? 0,
      occludedIds: occludedDancers(frame),
      overlappedIds: overlappedDancers(frame),
      overlaps,
      postureRatios,
      crouchedIds: crouchedDancers(frame, frameRefHeights),
      // 一路纵队里看不见的人是被挡住了，这一帧照样用。
      needsReview: motion?.stack ? false : maxHeld > 0
        ? heldDancers > maxHeld || heldWithoutPosition
        : assignedDetections.length < options.expectedPeople,
    };
  });
}

function buildStableSegments(options: {
  trackedFrames: TrackedFrame[];
  expectedPeople: number;
  sampleFps: number;
  minStableSeconds: number;
}): AutoFormationSegment[] {
  const groups: TrackedFrame[][] = [];
  let currentGroup: TrackedFrame[] = [];
  const close = () => {
    if (currentGroup.length > 0) groups.push(currentGroup);
    currentGroup = [];
  };

  for (let i = 0; i < options.trackedFrames.length; i += 1) {
    const current = options.trackedFrames[i];
    // 换位中的帧不属于任何队形：结束当前这一段，这一帧本身跳过。
    if (current.hold === null) {
      close();
      continue;
    }
    // 看不清的帧（缺的人太多）不进队形，也不把同一个站定段切成两半。
    if (current.needsReview) continue;
    // 抽样帧本身缺了一截（不是看不清，而是没有这一帧）时照旧断开。
    const unbroken = currentGroup.length > 0 &&
      current.timestamp - options.trackedFrames[i - 1].timestamp <= 1.5 / options.sampleFps;
    if (!unbroken || current.hold !== currentGroup[0].hold) close();
    currentGroup.push(current);
  }
  close();

  return groups
    .filter((trackedFrames) =>
      // 一路纵队哪怕只有一帧也算一个队形：这种叠在一起的样子不会是碰巧走出来的。
      trackedFrames.every((frame) => frame.stack) ||
      trackedFrames[trackedFrames.length - 1].timestamp - trackedFrames[0].timestamp + 1e-9 >=
        Math.max(0, options.minStableSeconds))
    .map((trackedFrames, index) => groupToSegment(trackedFrames, index + 1, options.expectedPeople, options.sampleFps));
}

function groupToSegment(
  group: TrackedFrame[],
  index: number,
  expectedPeople: number,
  sampleFps: number,
): AutoFormationSegment {
  // 段里有每个人都认出来的帧时，站位只按这些帧算；靠旧位置顶上或排除法补号的帧不参与算位。
  // 靠「排法没变」并进来的帧只延长这一段的时间；段里有站定的帧时，站位、画面和待确认都只看站定的帧。
  const wholeGroup = group;
  const stacked = group.every((frame) => frame.stack);
  const steady = group.filter((frame) => !frame.loose);
  const holdSource: AutoFormationHoldSource = stacked ? "stack" : steady.length > 0 ? "core" : "loose";
  if (steady.length > 0) group = steady;
  const cleanFrames = group.filter((frame) => frame.heldDancers === 0 && frame.guessedDancers === 0);
  const basePool = cleanFrames.length > 0 ? cleanFrames : group;
  // 代表时刻优先从满足站定门槛的干净帧里选（纯 loose / stack 段退回 basePool），
  // 派活单 D2：要求 ±0.5 秒内框高变化率 ≤ REP_HEIGHT_CHANGE_RATE_LIMIT 且距段首尾 ≥ REP_EDGE_MARGIN_SECONDS；
  // 若整段 core 帧均在姿态变化中（如蹲姿起身）但段内存在干净稳态附着帧，则退到整段干净帧内筛选；再无则逐级回退。
  const standingPool = basePool.filter((frame) => frame.standing);
  const representativePool = standingPool.length > 0 ? standingPool : basePool;
  const segStart = wholeGroup[0].timestamp;
  const segEnd = wholeGroup[wholeGroup.length - 1].timestamp;
  const step = sampleFps > 0 ? 1 / sampleFps : 1;
  const edgeMargin = step >= 0.5 ? 0 : REP_EDGE_MARGIN_SECONDS;
  const inInterior = (pool: TrackedFrame[]) =>
    edgeMargin > 0
      ? pool.filter(
          (frame) =>
            frame.timestamp >= segStart + edgeMargin - 1e-6 &&
            frame.timestamp <= segEnd - edgeMargin + 1e-6,
        )
      : pool;
  const postureStable = (pool: TrackedFrame[]) =>
    pool.filter((frame) => frame.heightChangeRate <= REP_HEIGHT_CHANGE_RATE_LIMIT + 1e-9);
  const pickCalmest = (pool: TrackedFrame[]) =>
    pool.reduce((best, frame) => (frame.calmness < best.calmness ? frame : best));

  let repSourcePool = representativePool;
  let repCandidates = postureStable(inInterior(representativePool));
  if (repCandidates.length === 0 && !stacked && steady.length > 0 && wholeGroup.length > steady.length) {
    const wholeClean = wholeGroup.filter((frame) => frame.heldDancers === 0 && frame.guessedDancers === 0);
    const wholeBase = wholeClean.length > 0 ? wholeClean : wholeGroup;
    const wholeCandidates = postureStable(inInterior(wholeBase));
    if (wholeCandidates.length > 0) {
      repCandidates = wholeCandidates;
      repSourcePool = wholeBase;
    }
  }
  if (repCandidates.length === 0) repCandidates = postureStable(representativePool);
  if (repCandidates.length === 0) repCandidates = inInterior(representativePool);
  if (repCandidates.length === 0) repCandidates = representativePool;
  const representativeFrame = pickCalmest(repCandidates);

  // 站位子窗口：高采样率取代表时刻前后 ±0.5 秒内的干净帧，不足 3 帧则按稳度分取至多 5 帧；
  // 采样间隔 ≥ 0.5 秒（如 1 Hz 旧测试）时窗口退化为 ±1 帧，且纯 loose 原地跳动段保留整段以抵消反相周期。
  const posRadius = step >= 0.5 ? step * 1.05 : POSITION_WINDOW_SECONDS;
  const nearRep = repSourcePool.filter(
    (frame) => Math.abs(frame.timestamp - representativeFrame.timestamp) <= posRadius + 1e-6,
  );
  const positionFrames = holdSource === "loose" && step >= 0.5
    ? repSourcePool
    : nearRep.length >= POSITION_MIN_WINDOW_FRAMES
      ? nearRep
      : [...repSourcePool]
        .sort((a, b) => a.calmness - b.calmness || a.timestamp - b.timestamp)
        .slice(0, POSITION_FALLBACK_MAX_FRAMES)
        .sort((a, b) => a.timestamp - b.timestamp);
  const sourceFrames = repSourcePool === representativePool ? group : wholeGroup;

  const { dancers, reviewReasons } = medianDancersWithQuality({
    positionFrames,
    fallbackGroup: group,
    wholeGroup,
    representativeTime: representativeFrame.timestamp,
    expectedPeople,
    stacked,
  });

  const confidence =
    group.reduce((sum, frame) => sum + frame.meanConfidence, 0) / group.length;
  const detectedPeople = Math.max(...group.map((frame) => frame.detectedPeople));
  const needsReview =
    group.some((frame) => frame.needsReview || frame.heldDancers > 0 || frame.guessedDancers > 0) ||
    // 挤成一团后推断的编号（0.8）：和改错条「没把握」同一口径，超过一半的帧才标待确认（审查 2026-11-30 建议 1）。
    group.filter((frame) => frame.inferredDancers > 0).length > group.length * IDENTITY_DOUBT_SHARE ||
    stacked ||
    reviewReasons.length > 0;

  return {
    segmentId: `auto-segment-${index}`,
    startTime: round2(wholeGroup[0].timestamp),
    endTime: round2(wholeGroup[wholeGroup.length - 1].timestamp),
    representativeTime: round2(representativeFrame.timestamp),
    ...(stacked ? { stacked: true } : {}),
    holdSource,
    confidence: round3(confidence),
    lowConfidence:
      confidence < 0.55 ||
      group.some((frame) => frame.detectedPeople < expectedPeople) ||
      needsReview,
    needsReview,
    ...(reviewReasons.length > 0 ? { reviewReasons } : {}),
    expectedPeople,
    detectedPeople,
    sourceFrameTimestamps: sourceFrames.map((frame) => round2(frame.timestamp)),
    positionFrameTimestamps: positionFrames.map((frame) => round2(frame.timestamp)),
    dancers,
    linkedFormationId: `auto-form-${index}`,
  };
}

function medianDancersWithQuality(options: {
  positionFrames: TrackedFrame[];
  fallbackGroup: TrackedFrame[];
  wholeGroup: TrackedFrame[];
  representativeTime: number;
  expectedPeople: number;
  stacked: boolean;
}): { dancers: FormationDancer[]; reviewReasons: FormationReviewReason[] } {
  const { positionFrames, fallbackGroup, wholeGroup, representativeTime, expectedPeople, stacked } = options;
  const occludedIds: number[] = [];
  const wholeOccludedIds: number[] = [];
  const postureIds: number[] = [];
  const wholePostureIds: number[] = [];
  const dancers: FormationDancer[] = [];

  const entriesFor = (frames: TrackedFrame[], dancerId: number) =>
    frames.flatMap((frame) => {
      const dancer = frame.dancers.find((item) => item.id === dancerId);
      return dancer ? [{ frame, dancer }] : [];
    });

  // 派活单 D1.3：预先计算站位子窗口内无交叠锚点舞者的舞台 y，用于中度交叠（0.25–0.60）舞者的同段相对补位。
  const segStart = wholeGroup[0]?.timestamp ?? 0;
  const segEnd = wholeGroup[wholeGroup.length - 1]?.timestamp ?? 0;
  const cleanAnchorStageY = new Map<number, number>();
  if (!stacked) {
    for (let id = 1; id <= expectedPeople; id += 1) {
      const detected = entriesFor(positionFrames, id).filter((entry) => entry.dancer.trackingState !== "lost");
      const lowOv = detected.filter(
        (entry) => !entry.frame.overlappedIds.has(id) && !entry.frame.crouchedIds.has(id),
      );
      if (lowOv.length >= 2 || (lowOv.length > 0 && detected.length <= 2)) {
        cleanAnchorStageY.set(id, median(lowOv.map((entry) => entry.dancer.y)));
      }
    }
  }

  for (let dancerId = 1; dancerId <= expectedPeople; dancerId += 1) {
    const allInWindow = entriesFor(positionFrames, dancerId);
    if (allInWindow.length === 0) {
      dancers.push(createPlaceholderDancer(dancerId, expectedPeople));
      continue;
    }
    const detectedInWindow = allInWindow.filter((entry) => entry.dancer.trackingState !== "lost");
    const windowEntries = detectedInWindow.length > 0 ? detectedInWindow : allInWindow;

    let used = windowEntries;
    let forcedUncertain = false;
    let repairedStageY: number | undefined;

    if (!stacked) {
      // C-07：cleanInWindow 只从 detectedInWindow（非 "lost"）中筛选，空则走同段干净帧补位。
      const cleanInWindow = detectedInWindow.filter(
        (entry) => !entry.frame.occludedIds.has(dancerId) && !entry.frame.crouchedIds.has(dancerId),
      );
      if (cleanInWindow.length > 0) {
        used = cleanInWindow;
        // 派活单 D1.3：虽未达强遮挡（0.6），但站位窗口内中度交叠（> 0.25）导致框底偏短/偏偏时，
        // 用同段内部（距段首尾 ≥ 0.3s）低交叠帧相对锚点舞者修补舞台 y（左右 x 仍保持代表窗口）。
        const lowOvInWindow = cleanInWindow.filter((entry) => !entry.frame.overlappedIds.has(dancerId));
        if (lowOvInWindow.length < 2 && !(lowOvInWindow.length > 0 && cleanInWindow.length <= 2)) {
          const interiorLowOv = entriesFor(wholeGroup, dancerId).filter(
            (entry) =>
              entry.dancer.trackingState !== "lost" &&
              entry.frame.timestamp >= segStart + REP_EDGE_MARGIN_SECONDS - 1e-6 &&
              entry.frame.timestamp <= segEnd - REP_EDGE_MARGIN_SECONDS + 1e-6 &&
              !entry.frame.overlappedIds.has(dancerId) &&
              !entry.frame.crouchedIds.has(dancerId),
          );
          if (interiorLowOv.length >= 3) {
            const upright = interiorLowOv.filter((entry) => (entry.frame.postureRatios.get(dancerId) ?? 1) >= 0.85);
            const pool = upright.length >= 3 ? upright : interiorLowOv;
            const picked = [...pool]
              .sort(
                (a, b) =>
                  (a.frame.overlaps.get(dancerId) ?? 0) - (b.frame.overlaps.get(dancerId) ?? 0) ||
                  Math.abs(a.frame.timestamp - representativeTime) - Math.abs(b.frame.timestamp - representativeTime),
              )
              .slice(0, POSITION_FALLBACK_MAX_FRAMES);
            const anchoredYs = picked.map((entry) => {
              const shifts: number[] = [];
              for (const [aid, anchorY] of cleanAnchorStageY) {
                const ad = entry.frame.dancers.find((item) => item.id === aid && item.trackingState !== "lost");
                if (ad) shifts.push(anchorY - ad.y);
              }
              const shift = shifts.length > 0 ? median(shifts) : 0;
              return Math.min(100, Math.max(0, entry.dancer.y + shift));
            });
            repairedStageY = median(anchoredYs);
          }
        }
      } else {
        // 该舞者在站位窗口内每帧都丢失、被挡或处于非站立姿态：先尝试段内离代表时刻最近的干净帧补位；
        // 全段都无干净帧时兜底用窗口内原始检测中位数（绝不落到占位坐标，R-07），并按舞者标记 whole（C-12）。
        const hasOccluded = detectedInWindow.some((entry) => entry.frame.occludedIds.has(dancerId));
        const hasPosture = detectedInWindow.some((entry) => entry.frame.crouchedIds.has(dancerId));
        const segmentClean = (frames: TrackedFrame[]) =>
          entriesFor(frames, dancerId).filter(
            (entry) =>
              entry.dancer.trackingState !== "lost" &&
              !entry.frame.occludedIds.has(dancerId) &&
              !entry.frame.crouchedIds.has(dancerId),
          );
        const elsewhere = segmentClean(fallbackGroup);
        const pool = elsewhere.length > 0 ? elsewhere : segmentClean(wholeGroup);
        if (pool.length > 0) {
          used = [...pool]
            .sort((a, b) =>
              Math.abs(a.frame.timestamp - representativeTime) - Math.abs(b.frame.timestamp - representativeTime),
            )
            .slice(0, POSITION_FALLBACK_MAX_FRAMES);
        } else {
          used = windowEntries;
          forcedUncertain = true;
        }
        if (hasOccluded) {
          occludedIds.push(dancerId);
          if (forcedUncertain) wholeOccludedIds.push(dancerId);
        }
        if (hasPosture) {
          postureIds.push(dancerId);
          if (forcedUncertain) wholePostureIds.push(dancerId);
        }
      }
    }

    const samples = used.map((entry) => entry.dancer);
    const x = median(samples.map((sample) => sample.x));
    const y = repairedStageY !== undefined ? repairedStageY : median(samples.map((sample) => sample.y));
    dancers.push({
      id: dancerId,
      name: String(dancerId),
      x: round2(x),
      y: round2(y),
      depthLayer: getDepthLayerForStageY(y),
      depthUncertain: forcedUncertain || samples.some((sample) => sample.depthUncertain),
      trackId: [...samples].reverse().find((sample) => sample.trackId)?.trackId,
      trackingState: worstTrackingState(samples.map((sample) => sample.trackingState)),
      identityConfidence: round3(
        samples.reduce((sum, sample) => sum + (sample.identityConfidence ?? 0), 0) /
          samples.length,
      ),
    });
  }

  const reviewReasons: FormationReviewReason[] = [];
  if (occludedIds.length > 0) {
    reviewReasons.push({
      kind: "occluded",
      dancerIds: occludedIds,
      ...(wholeOccludedIds.length > 0 ? { whole: true, wholeDancerIds: wholeOccludedIds } : {}),
    });
  }
  if (postureIds.length > 0) {
    reviewReasons.push({
      kind: "posture",
      dancerIds: postureIds,
      ...(wholePostureIds.length > 0 ? { whole: true, wholeDancerIds: wholePostureIds } : {}),
    });
  }
  return { dancers, reviewReasons };
}

function buildFormationTransitions(
  segments: AutoFormationSegment[],
): FormationTransition[] {
  const transitions: FormationTransition[] = [];
  for (let i = 1; i < segments.length; i += 1) {
    const previous = segments[i - 1];
    const current = segments[i];
    const startTime = round2(previous.endTime);
    const endTime = round2(current.startTime);
    transitions.push({
      transitionId: `transition-${previous.linkedFormationId}-${current.linkedFormationId}`,
      fromFormationId: previous.linkedFormationId,
      toFormationId: current.linkedFormationId,
      startTime,
      endTime,
      duration: round2(Math.max(0, endTime - startTime)),
      confidence: round3((previous.confidence + current.confidence) / 2),
      needsReview: previous.needsReview || current.needsReview,
    });
  }
  return transitions;
}

function nativePersonToCandidate(person: NativePosePerson): Candidate | null {
  if (person.trackingState === "lost") return null;
  if (person.footPoint && isFinitePoint(person.footPoint)) {
    return {
      point: person.footPoint,
      confidence: person.confidence,
      source: "foot",
      trackId: person.trackId,
      trackingState: person.trackingState,
      identityConfidence: person.identityConfidence,
      needsReview: person.needsReview,
    };
  }

  if (person.bbox && isFiniteBBox(person.bbox)) {
    return {
      point: {
        x: (person.bbox.x1 + person.bbox.x2) / 2,
        y: person.bbox.y2,
      },
      confidence: person.confidence,
      source: "bbox",
      trackId: person.trackId,
      trackingState: person.trackingState,
      identityConfidence: person.identityConfidence,
      needsReview: person.needsReview,
    };
  }

  const visibleKeypoints = (person.keypoints ?? []).filter(isFinitePoint);
  if (visibleKeypoints.length > 0) {
    return {
      point: {
        x:
          visibleKeypoints.reduce((sum, keypoint) => sum + keypoint.x, 0) /
          visibleKeypoints.length,
        y:
          visibleKeypoints.reduce((sum, keypoint) => sum + keypoint.y, 0) /
          visibleKeypoints.length,
      },
      confidence: person.confidence,
      source: "keypoint",
      trackId: person.trackId,
      trackingState: person.trackingState,
      identityConfidence: person.identityConfidence,
      needsReview: person.needsReview,
    };
  }

  return null;
}

function nativePersonToStableDetection(
  person: NativePosePerson,
  frame: NativePoseFrameDetection,
  calibration: StageCalibration | null,
  ground: GroundPlane | null = null,
): StableCandidate | null {
  const candidate = nativePersonToCandidate(person);
  if (
    !candidate ||
    frame.imageSize.width <= 0 ||
    frame.imageSize.height <= 0 ||
    !isFiniteBBox(person.bbox)
  ) {
    return null;
  }
  const stagePoint = ground
    ? groundToStage(ground, candidate.point.x, candidate.point.y, frame.imageSize.height)
    : videoToStagePoint(
      candidate.point.x,
      candidate.point.y,
      frame.imageSize.width,
      frame.imageSize.height,
      calibration,
    );
  return {
    trackId: candidate.trackId,
    targetDancerId: person.targetDancerId,
    x: stagePoint.x,
    y: stagePoint.y,
    bbox: {
      x1: person.bbox.x1 / frame.imageSize.width,
      y1: person.bbox.y1 / frame.imageSize.height,
      x2: person.bbox.x2 / frame.imageSize.width,
      y2: person.bbox.y2 / frame.imageSize.height,
    },
    confidence: candidate.confidence,
    identityConfidence: candidate.identityConfidence,
    trackingState: candidate.trackingState,
    needsReview: candidate.needsReview,
    source: candidate.source,
  };
}

function stableDetectionToDancer(
  dancerId: number,
  detection: StableDancerDetection,
): FormationDancer {
  const source = (detection as StableCandidate).source;
  return {
    id: dancerId,
    name: String(dancerId),
    x: round2(detection.x),
    y: round2(detection.y),
    depthLayer: getDepthLayerForStageY(detection.y),
    depthUncertain:
      source !== "foot" ||
      detection.confidence < 0.5 ||
      detection.identityConfidence < 0.55 ||
      detection.needsReview,
    trackId: detection.trackId,
    trackingState: detection.trackingState,
    identityConfidence: detection.identityConfidence,
  };
}

function clampDancerToStage(dancer: FormationDancer): FormationDancer {
  const x = Math.min(100, Math.max(0, dancer.x));
  const y = Math.min(100, Math.max(0, dancer.y));
  if (x === dancer.x && y === dancer.y) return dancer;
  return { ...dancer, x, y, depthLayer: getDepthLayerForStageY(y), depthUncertain: true };
}

function createPlaceholderDancer(
  dancerId: number,
  expectedPeople: number,
): FormationDancer {
  return {
    id: dancerId,
    name: String(dancerId),
    x: round2((dancerId / (expectedPeople + 1)) * 100),
    y: 84,
    depthLayer: "front",
    depthUncertain: true,
    trackingState: "lost",
    identityConfidence: 0,
  };
}

function worstTrackingState(
  states: Array<FormationDancer["trackingState"]>,
): FormationDancer["trackingState"] {
  if (states.includes("lost")) return "lost";
  if (states.includes("reacquired")) return "reacquired";
  if (states.includes("new")) return "new";
  return "tracked";
}

function isFinitePoint(point: NativePosePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function isFiniteBBox(bbox: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}): boolean {
  return (
    Number.isFinite(bbox.x1) &&
    Number.isFinite(bbox.y1) &&
    Number.isFinite(bbox.x2) &&
    Number.isFinite(bbox.y2)
  );
}

