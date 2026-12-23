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
import { KEYPOINT_MIN_SCORE, estimatedHeightOf } from "./bodyPoints";
import { calibratedStageProjection, videoToStagePoint } from "../utils/stageCoords";
import { estimateGroundPlane, groundDepths, groundPosition, groundToStage, type GroundPlane } from "./groundPlane";
import type { RegularizeRowOptions } from "./formationShape";
import {
  CROUCH_RATIO,
  crouchedStandingHeight,
  FRESH_HELD_SECONDS,
  HEIGHT_DEPTH_DISAGREE_LIMIT,
  crouchedDancers,
  depthNormHeightOf,
  maxFreshHeldDancersFor,
  referenceHeights,
  relativeDepths,
  segmentDancerDepthErrors,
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
 * 排法站定段（整组来回摆，见 holdSegmentation.ts addSwayHolds）的代表帧离边规则（设计稿 20-design.md，2026-12-01）：
 * 离段首尾 ≥ max(SWAY_REP_EDGE_MIN_SECONDS, 段长 × SWAY_REP_EDGE_SHARE)，在这个范围里挑站直（全员中位姿态比 ≥ SWAY_REP_UPRIGHT_RATIO）、稳的帧。
 * 这种段里大家一直在动，只按稳度挑会被拉到段尾那一下停顿（itzy 130.5–144.6 秒挑到 144.2，下一次换位 145 秒开始）。
 */
export const SWAY_REP_EDGE_MIN_SECONDS = 0.5;
export const SWAY_REP_EDGE_SHARE = 0.15;
const SWAY_REP_UPRIGHT_RATIO = 0.85;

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
  frameMotion: (timestamp: number) => FrameMotion | undefined;
  /**
   * 派活单 B2：逐帧舞台坐标的左右取哪个点。"body"（缺省）：两髋中点，髋不可信用两踝中点，都不可信用脚点（stagePositionX）；
   * "foot"：脚点（支撑脚，派活单 A 及以前的口径）。切段不看这个；合并相邻段（站位锁、挑代表段认形状）用 "foot" 那一份，
   * 队形站位用 "body" 那一份（identityAnalysis assembleFormationRunFromFrames）。
   */
  stageLateral?: StageLateral;
}

export type StageLateral = "body" | "foot";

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
  /** heldDancers / guessedDancers / inferredDancers 各是哪几个人（审查第 2 轮 S7、S8：待确认要写得出原因）。 */
  heldIds: number[];
  guessedIds: number[];
  inferredIds: number[];
  /** 所属站定段；null = 正在换位（不进任何队形）。 */
  hold: number | null;
  /** 越小越稳。 */
  calmness: number;
  /** 靠「排法没变」并进这一段的帧：只延长时间，段里有站定帧时不参与算站位。 */
  loose?: boolean;
  /** 一路纵队的帧：看不见的人是被前面的人挡住了。 */
  stack?: boolean;
  /** 排法站定通道补上的帧（整组来回摆、排法不变；同时也是 loose）。 */
  sway?: boolean;
  /** 是否通过站定速度门限（缺省按 !loose && !stack）。 */
  standing: boolean;
  /** ±0.5 秒窗口内全员中位框高变化率（人高 / 秒，派活单 D2）。 */
  heightChangeRate: number;
  /**
   * 全员中位「腿直不直」：髋到踝长度 × 2.1 ÷ 参考身高（bodyPoints.ts estimatedHeightOf；没有关键点的人退回框高）。
   * 宽弓步、半蹲时明显变小，举手不会让它变大（框高会）。排法站定段挑代表帧时判「站直」用（派活单 A 返工 1）。
   */
  standRatio: number;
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
    stageLateral: options.stageLateral ?? "body",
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
    formations: formationsOfSegments(segments),
    formationTransitions: buildFormationTransitions(segments).filter((transition) =>
      trackedFrames.filter((frame) => frame.timestamp >= transition.startTime && frame.timestamp <= transition.endTime)
        .every((frame, index, frames) => !frame.needsReview &&
          (index === 0 || frame.timestamp - frames[index - 1].timestamp <= 1.5 / options.sampleFps))),
  };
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
  // 派活单 C 第 1 条：全员蹲地时分母用站立身高（crouchedStandingHeight），段内补位的 medH 同一把尺。
  const relDepths = relativeDepths(cleanFrames, cleanTs, tall);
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
  // B1：和 relativeDepths 同一个「人高」口径（髋到踝 × 2.1，没有关键点时框高），补位算出来的深度才和其余人同一把尺。
  const medH = (() => {
    const standing = crouchedStandingHeight(cleanFrames, cleanTs, tall);
    if (standing !== undefined) return standing;
    const hs = (cleanFrames.length > 0 ? cleanFrames : posFrames).flatMap((frame) =>
      frame.persons
        .filter((p) => p.trackingState !== "lost" && p.bbox)
        .map((p) => depthNormHeightOf(p))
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
  // 只在同时具备稳态框高与脚点深度的公共舞者子集上取中位数，避免把「仅前排两人有稳态框高」与「全员 5 人脚点中位数」错配比较；
  // 且只在稳态框高与脚点深度方向确实矛盾（df * dh <= 0）时标为框高矛盾，防止手臂/头发或地面坡度误差误伤同向站位。
  const commonHeightIds = [...boxHeights.keys()].filter((id) => relDepths.has(id));
  if (commonHeightIds.length >= 2) {
    const medRel = median(commonHeightIds.map((id) => relDepths.get(id)!));
    const medBoxH = median(commonHeightIds.map((id) => boxHeights.get(id)!));
    const slope = ground && ground.slope > 0 ? ground.slope : 1;
    if (medBoxH > 0) {
      for (const id of commonHeightIds) {
        const rd = relDepths.get(id)!;
        const hQ25 = boxHeights.get(id)!;
        const df = rd - medRel;
        const dh = (hQ25 - medBoxH) / (slope * medBoxH);
        if (Math.abs(df - dh) > HEIGHT_DEPTH_DISAGREE_LIMIT && df * dh <= 0) {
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

/** 不夹边舞台坐标最多还原到舞台外半个舞台；再远的投影被透视放大，不可信，还会把整组的尺度撑大。 */
export const UNCLAMPED_STAGE_RANGE: readonly [number, number] = [-50, 150];

/**
 * 计算段内每位舞者的不夹边舞台坐标（合成方案第 3 步）：仅供模板配准与分排几何判断使用，
 * 让站在标定区外（例如 y < 0 或 x 超出 0–100）的人保持真实投影位置、不被夹成贴边一条线；
 * 存储与显示的原始站位仍由 buildAutoFormationAnalysisRun 夹在 0–100，不改界面。
 *
 * 只还原贴边的那根轴，而且必须和原始站位同一个来源：有手动标定用标定投影，没有才用地面估计
 * （传 calibration = null）。还原值限制在 UNCLAMPED_STAGE_RANGE 内；脚点落在标定地面消失线上
 * 或另一侧的帧不用（审查 45 必须改 2）；还原出来的值如果没有落在贴的那条边外侧，保留原值。
 */
export function unclampedStagePositionsForSegment(
  sortedFrames: NativePoseFrameDetection[],
  segment: Pick<
    AutoFormationSegment,
    "representativeTime" | "positionFrameTimestamps" | "sourceFrameTimestamps" | "dancers"
  >,
  calibration: StageCalibration | null,
  ground: GroundPlane | null,
  rawDancers: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y">>,
  tall: ReferenceHeights,
  /** B2：左右取哪个点，要和 rawDancers 的来源一致（缺省 "body"）。 */
  lateral: StageLateral = "body",
): Array<{ x: number; y: number }> {
  const atEdge = (value: number) => value <= 0.01 || value >= 99.99;
  const clampedIds = new Set(rawDancers.filter((dancer) => atEdge(dancer.x) || atEdge(dancer.y)).map((dancer) => dancer.id));
  if (clampedIds.size === 0) return rawDancers.map((dancer) => ({ x: dancer.x, y: dancer.y }));
  const { frames: cleanFrames } = cleanDepthFramesForSegment(sortedFrames, segment, tall);
  const xsById = new Map<number, number[]>();
  const ysById = new Map<number, number[]>();
  const useCalibration = Boolean(calibration?.calibrated);
  for (const frame of cleanFrames) {
    if (!(frame.imageSize.width > 0) || !(frame.imageSize.height > 0)) continue;
    for (const person of frame.persons) {
      const id = person.targetDancerId;
      if (id === undefined || !clampedIds.has(id) || person.trackingState === "lost" || !person.bbox) continue;
      // B2：左右和逐帧舞台坐标同一个口径（髋中点 / 两踝中点，都不可信才用脚点）。
      const fx = (person.footPoint && lateral === "body" ? stagePositionX(person) : undefined) ??
        person.footPoint?.x ?? (person.bbox.x1 + person.bbox.x2) / 2;
      const fy = person.footPoint?.y ?? person.bbox.y2;
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) continue;
      let sx: number;
      let sy: number;
      if (useCalibration) {
        const pt = calibratedStageProjection(fx, fy, calibration);
        if (!pt) continue;
        sx = pt.x;
        sy = pt.y;
      } else if (ground) {
        const at = groundPosition(ground, fx, fy, frame.imageSize.height);
        sx = 50 + at.x * ground.unitsPerBody;
        sy = 50 - (at.z - ground.middleDepth) * ground.unitsPerBody;
      } else {
        sx = (fx / frame.imageSize.width) * 100;
        sy = (fy / frame.imageSize.height) * 100;
      }
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
      const xs = xsById.get(id) ?? [];
      const ys = ysById.get(id) ?? [];
      xs.push(sx);
      ys.push(sy);
      xsById.set(id, xs);
      ysById.set(id, ys);
    }
  }
  const [lo, hi] = UNCLAMPED_STAGE_RANGE;
  // 贴 0 边的只能还原到 ≤ 0，贴 100 边的只能还原到 ≥ 100；对不上说明两套坐标不是一个来源，保留原值。
  const restore = (clamped: number, values: number[] | undefined): number => {
    if (!atEdge(clamped) || !values || values.length === 0) return clamped;
    const value = Math.max(lo, Math.min(hi, median(values)));
    if (clamped <= 0.01) return value <= clamped ? value : clamped;
    return value >= clamped ? value : clamped;
  };
  return rawDancers.map((dancer) => ({
    x: restore(dancer.x, xsById.get(dancer.id)),
    y: restore(dancer.y, ysById.get(dancer.id)),
  }));
}

/**
 * 审查第 2 轮 S8：把两段的待确认原因按 kind 合并——同一种原因的 dancerIds 取并集；whole / wholeDancerIds 一起合并
 * （任一边整段兜底就算，wholeDancerIds 取并集）；renumbered 的 time 取早的。顺序按 a 里出现的先后、a 没有的种类接在后面，
 * shape 始终排最后（describeReviewReason 只显示一条，shape 优先级最低）。都没有原因时返回空数组。
 */
export function mergeReviewReasons(
  a: FormationReviewReason[] | undefined,
  b: FormationReviewReason[] | undefined,
): FormationReviewReason[] {
  const byKind = new Map<FormationReviewReason["kind"], FormationReviewReason>();
  const wholeIdsOf = (reason: FormationReviewReason) =>
    Array.isArray(reason.wholeDancerIds) ? reason.wholeDancerIds : reason.whole ? reason.dancerIds : [];
  for (const reason of [...(a ?? []), ...(b ?? [])]) {
    const seen = byKind.get(reason.kind);
    if (!seen) {
      byKind.set(reason.kind, { ...reason, dancerIds: [...new Set(reason.dancerIds)].sort((x, y) => x - y) });
      continue;
    }
    const merged: FormationReviewReason = {
      ...seen,
      dancerIds: [...new Set([...seen.dancerIds, ...reason.dancerIds])].sort((x, y) => x - y),
    };
    const whole = [...new Set([...wholeIdsOf(seen), ...wholeIdsOf(reason)])].sort((x, y) => x - y);
    if (seen.whole === true || reason.whole === true || whole.length > 0) {
      merged.whole = true;
      if (whole.length > 0) merged.wholeDancerIds = whole;
    }
    if (seen.time !== undefined || reason.time !== undefined) {
      merged.time = Math.min(seen.time ?? Infinity, reason.time ?? Infinity);
    }
    byKind.set(reason.kind, merged);
  }
  const list = [...byKind.values()];
  return [...list.filter((reason) => reason.kind !== "shape"), ...list.filter((reason) => reason.kind === "shape")];
}

/**
 * 第 2 轮收尾 F4：相邻几段合并后段上的原因。
 * - 胜者（代表时刻、站位取自它）自己的原因原样留着；配准降权只看 occluded / posture，所以降权只用胜者自己的原因（withRegularShapes）。
 * - 组里各段的 identity / shape / renumbered 照 mergeReviewReasons 合并（认人没把握说的是整段，不指某一刻）。
 * - 败者的 occluded / posture：这个人在胜者里也被挡 / 蹲下的，不另记（胜者自己的原因已经说了显示的这一刻）；
 *   胜者那一刻他没问题的，改记一条 nearby——复核页说「在前后几秒里被挡住或蹲下过，这里显示的是看得清的那一刻」，
 *   不说「当时在蹲下」，免得配着他站着那一刻的站位。nearby 不降权、不算异常人数。
 * members 是组里各段（含胜者）自己原因的并集（mergeReviewReasons）。都没有原因时返回空数组；nearby 排在 shape 前面。
 */
export function mergedSegmentReasons(
  winner: FormationReviewReason[] | undefined,
  members: FormationReviewReason[] | undefined,
): FormationReviewReason[] {
  const atMoment = (reason: FormationReviewReason) => reason.kind === "occluded" || reason.kind === "posture";
  const own = (winner ?? []).filter((reason) => reason.kind !== "nearby");
  const flagged = new Set(own.filter(atMoment).flatMap((reason) => reason.dancerIds));
  const nearbyIds = [...new Set((members ?? [])
    .filter((reason) => atMoment(reason) || reason.kind === "nearby")
    .flatMap((reason) => reason.dancerIds))]
    .filter((id) => !flagged.has(id))
    .sort((a, b) => a - b);
  const merged = mergeReviewReasons(own, (members ?? []).filter((reason) => !atMoment(reason) && reason.kind !== "nearby"));
  if (nearbyIds.length === 0) return merged;
  const nearby: FormationReviewReason = { kind: "nearby", dancerIds: nearbyIds };
  const shapeAt = merged.findIndex((reason) => reason.kind === "shape");
  return shapeAt >= 0 ? [...merged.slice(0, shapeAt), nearby, ...merged.slice(shapeAt)] : [...merged, nearby];
}

export function reviewAnomalyCounts(reasons: FormationReviewReason[] | undefined): { total: number; whole: number } {
  const total = new Set<number>();
  const whole = new Set<number>();
  for (const reason of reasons ?? []) {
    // identity（认人没把握）只是把原来就有的待确认写出原因，不算站位异常，不改合并挑胜者（审查第 2 轮 S8）。
    // nearby（收尾 F4）说的是并进来的别的段，不是这一段自己的站位。
    if (reason.kind === "identity" || reason.kind === "nearby") continue;
    for (const id of reason.dancerIds) total.add(id);
    if (Array.isArray(reason.wholeDancerIds)) {
      for (const id of reason.wholeDancerIds) whole.add(id);
    } else if (reason.whole) {
      for (const id of reason.dancerIds) whole.add(id);
    }
  }
  return { total: total.size, whole: whole.size };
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
  stageLateral: StageLateral;
}): TrackedFrame[] {
  const sortedFrames = [...options.frames].sort((a, b) => a.timestamp - b.timestamp);
  const tall = referenceHeights(sortedFrames);
  const stableInputFrames: StableDancerInputFrame[] = sortedFrames.map((frame) => ({
    timestamp: frame.timestamp,
    detections: frame.persons
      .map((person) => nativePersonToStableDetection(person, frame, options.calibration, options.ground, options.stageLateral))
      .filter((item): item is StableCandidate => item !== null),
  }));
  const stableFrames = buildStableDancerFrames(
    stableInputFrames,
    options.expectedPeople,
    options.targetMinimumConfidence,
  );
  let previous: FormationDancer[] = [];
  const seen = new Set<number>();
  const lastSeenAt = new Map<number, number>();
  const maxHeld = Math.max(0, options.maxHeldDancers ?? 0);
  // 基础修复派活单 B-5：大组缺的人都是刚被挡（FRESH_HELD_SECONDS 内露过面）时多容 1 人；没开缺人容忍（maxHeld = 0）时不放宽。
  const maxFreshHeld = maxHeld > 0 ? Math.max(maxHeld, maxFreshHeldDancersFor(options.expectedPeople)) : 0;
  return stableFrames.map((stableFrame, frameIndex) => {
    const frame = sortedFrames[frameIndex];
    const motion = options.frameMotion(stableFrame.timestamp);
    let heldDancers = 0;
    let heldWithoutPosition = false;
    const heldIds: number[] = [];
    const dancers = stableFrame.slots.map((slot) => {
      if (slot.detection) {
        seen.add(slot.dancerId);
        lastSeenAt.set(slot.dancerId, stableFrame.timestamp);
        const dancer = stableDetectionToDancer(slot.dancerId, slot.detection);
        return options.clampToStage ? clampDancerToStage(dancer) : dancer;
      }
      heldDancers += 1;
      heldIds.push(slot.dancerId);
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
    const guessedIds = maxHeld > 0
      ? stableFrame.slots.filter((slot) => slot.detection && slot.detection.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6)
        .map((slot) => slot.dancerId) : [];
    const inferredIds = maxHeld > 0
      ? stableFrame.slots.filter((slot) => slot.detection && slot.detection.identityConfidence < 1).map((slot) => slot.dancerId) : [];

    const overlaps = new Map<number, number>();
    const postureRatios = new Map<number, number>();
    const standRatios: number[] = [];
    const frameRefHeights = tall.get(frame);
    for (const person of frame.persons) {
      const id = person.targetDancerId;
      if (id === undefined || person.trackingState === "lost" || !person.bbox) continue;
      overlaps.set(id, foregroundOverlapOf(person, frame));
      const h = person.bbox.y2 - person.bbox.y1;
      const refH = frameRefHeights?.get(id) ?? h;
      if (h > 0 && refH > 0) postureRatios.set(id, h / refH);
      const legH = estimatedHeightOf(person);
      if (legH > 0 && refH > 0) standRatios.push(legH / refH);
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
      guessedDancers: guessedIds.length,
      inferredDancers: inferredIds.length,
      heldIds,
      guessedIds,
      inferredIds,
      hold: motion?.hold ?? null,
      calmness: motion?.calmness ?? Infinity,
      loose: motion?.loose,
      stack: motion?.stack,
      sway: motion?.sway,
      standing: motion?.standing ?? (!motion?.loose && !motion?.stack),
      heightChangeRate: motion?.heightChangeRate ?? 0,
      occludedIds: occludedDancers(frame),
      overlappedIds: overlappedDancers(frame),
      overlaps,
      postureRatios,
      standRatio: standRatios.length > 0 ? median(standRatios) : NaN,
      crouchedIds: crouchedDancers(frame, frameRefHeights),
      // 一路纵队里看不见的人是被挡住了，这一帧照样用。
      needsReview: motion?.stack ? false : maxHeld > 0
        ? heldWithoutPosition || (heldDancers > maxHeld && !(heldDancers <= maxFreshHeld && heldIds.every((id) =>
          stableFrame.timestamp - (lastSeenAt.get(id) ?? -Infinity) <= FRESH_HELD_SECONDS + 1e-6)))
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
  // 排法站定段：代表帧离段首尾 ≥ max(0.5 秒, 段长 × 15%)，先挑站直的，再挑稳的（SWAY_REP_* 常量）。
  // 这种段里只有偶尔几帧过得了站定速度门限（多半是段尾那一下停顿），所以在整段干净帧里挑，不先限定 standing。
  if (!stacked && steady.length === 0 && group.every((frame) => frame.sway)) {
    const margin = Math.max(SWAY_REP_EDGE_MIN_SECONDS, SWAY_REP_EDGE_SHARE * (segEnd - segStart));
    // 返工 1：「站直」改看腿（standRatio），不看框高。未命名编舞(5) 181.8 秒五人宽弓步，框高比 0.95 算站直、腿只有 0.79，
    // 代表帧选在这里，4 号的脚点被拉到和前排一样深，认不出 2-1-2；183.0 秒腿 1.00（举手，框高比 1.20）。
    const upright = (pool: TrackedFrame[]) => pool.filter((frame) => Number.isFinite(frame.standRatio)
      ? frame.standRatio >= SWAY_REP_UPRIGHT_RATIO
      : frame.postureRatios.size > 0 && median([...frame.postureRatios.values()]) >= SWAY_REP_UPRIGHT_RATIO);
    // 先在干净帧（没人靠旧位置顶上）里挑；干净帧全挤在段边上时（studio-07 66.4–70.0 秒只有最后 0.3 秒全员有编号），
    // 宁可用段中间有人顶位的帧，也不让代表时刻落到段边。
    for (const pool of basePool === group ? [group] : [basePool, group]) {
      const interior = pool.filter((frame) =>
        frame.timestamp >= segStart + margin - 1e-6 && frame.timestamp <= segEnd - margin + 1e-6);
      const tiers = [postureStable(upright(interior)), upright(interior), postureStable(interior), interior];
      const chosen = tiers.find((candidates) => candidates.length > 0);
      if (chosen) {
        repCandidates = chosen;
        repSourcePool = pool;
        break;
      }
    }
  }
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
  // 挤成一团后推断的编号（0.8）：和改错条「没把握」同一口径，超过一半的帧才标待确认（审查 2026-11-30 建议 1）。
  const inferredDoubt = group.filter((frame) => frame.inferredDancers > 0).length > group.length * IDENTITY_DOUBT_SHARE;
  const needsReview =
    group.some((frame) => frame.needsReview || frame.heldDancers > 0 || frame.guessedDancers > 0) ||
    inferredDoubt ||
    stacked ||
    reviewReasons.length > 0;
  // 审查第 2 轮 S7、S8：上面这几种待确认原来不写原因，复核页没有原因行。认人没把握的人记成 identity 原因：
  // 靠旧位置顶上（held，一路纵队里看不见的人除外——那是被前面的人挡住，一列归整时另记 occluded）、排除法补号（guessed）、
  // 挤成一团后推断的编号超过一半的帧（inferred）。identity 只用来显示和合并原因：不降配准权重、不参与合并挑胜者。
  const identityIds = new Set<number>();
  for (const frame of group) {
    if (!stacked) for (const id of frame.heldIds) identityIds.add(id);
    for (const id of frame.guessedIds) identityIds.add(id);
    if (inferredDoubt) for (const id of frame.inferredIds) identityIds.add(id);
  }
  const segmentReasons: FormationReviewReason[] = identityIds.size > 0
    ? [...reviewReasons, { kind: "identity", dancerIds: [...identityIds].sort((a, b) => a - b) }]
    : reviewReasons;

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
    ...(segmentReasons.length > 0 ? { reviewReasons: segmentReasons } : {}),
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

/** 每段对应一个队形：编号、代表时刻、站位和待确认原因都取自段。 */
export function formationsOfSegments(segments: AutoFormationSegment[]): Formation[] {
  return segments.map((segment, index) => ({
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
}

export function buildFormationTransitions(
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

/**
 * 派活单 B2：算队形站位时每个人的左右位置（画面像素 x）。脚点是支撑脚那只踝（画面里更靠下的那只），宽步律动时
 * 偏离身体中线 ±25–70 像素，而且有人偏左有人偏右（未命名编舞(5) 卡 9：1 号 +32、2 号 −39，两人算成站在同一列）。
 * - 两髋都可信（≥ KEYPOINT_MIN_SCORE）：两髋中点；
 * - 否则两踝都可信：两踝中点；
 * - 都不可信：返回 undefined，调用方用原来的脚点。
 * 只用在算队形站位（nativePersonToCandidate → 逐帧舞台坐标、unclampedStagePositionsForSegment）；
 * 切段用的 footPoint 不动（调查实测：全局换会把认可的卡 8 变成自由队形、卡 13 消失）。前后（y）仍用脚点。
 */
export function stagePositionX(person: Pick<NativePosePerson, "keypoints">): number | undefined {
  const pick = (name: string) => {
    let best: { x: number; score: number } | null = null;
    for (const kp of person.keypoints ?? []) {
      if (kp.name !== name || !Number.isFinite(kp.x) || !Number.isFinite(kp.y) || !Number.isFinite(kp.score) ||
          kp.score < KEYPOINT_MIN_SCORE) continue;
      if (!best || kp.score > best.score) best = kp;
    }
    return best;
  };
  const leftHip = pick("left_hip");
  const rightHip = pick("right_hip");
  if (leftHip && rightHip) return (leftHip.x + rightHip.x) / 2;
  const leftAnkle = pick("left_ankle");
  const rightAnkle = pick("right_ankle");
  if (leftAnkle && rightAnkle) return (leftAnkle.x + rightAnkle.x) / 2;
  return undefined;
}

function nativePersonToCandidate(person: NativePosePerson, lateral: StageLateral = "body"): Candidate | null {
  if (person.trackingState === "lost") return null;
  if (person.footPoint && isFinitePoint(person.footPoint)) {
    const lateralX = lateral === "body" ? stagePositionX(person) : undefined;
    return {
      // B2：左右用髋中点（或两踝中点），前后仍用脚点。
      point: lateralX !== undefined ? { x: lateralX, y: person.footPoint.y } : person.footPoint,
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
  lateral: StageLateral = "body",
): StableCandidate | null {
  const candidate = nativePersonToCandidate(person, lateral);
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

