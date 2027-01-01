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
  NativePoseDetectionCandidate,
  NativePoseFrameDetection,
  NativePoseAnalysisDiagnostics,
  NativePosePerson,
  NativePosePoint,
} from "../types/nativePose";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { KEYPOINT_MIN_SCORE, estimatedHeightOf } from "./bodyPoints";
import { borrowedPosition, sameObservation } from "./identityContinuity";
import { NEIGHBOUR_SECONDS } from "./identity/preparedFrames";
import { calibratedStageProjection, videoToStagePoint } from "../utils/stageCoords";
import { estimateGroundPlane, groundDepths, groundPosition, groundToStage, type GroundPlane } from "./groundPlane";
import { RELATIVE_ROW_GAP, ROW_ERROR_K, rowStructureOf, type RegularizeRowOptions } from "./formationShape";
import {
  CROUCH_RATIO,
  crouchedStandingHeight,
  DEPTH_WEIGHT,
  FRESH_HELD_SECONDS,
  HEIGHT_DEPTH_DISAGREE_LIMIT,
  crouchedDancers,
  depthNormHeightOf,
  estimateFootDepthError,
  frameMotionOf,
  hasOrderSwap,
  maxFreshHeldDancersFor,
  referenceHeights,
  relativeDepths,
  segmentDancerDepthErrors,
  smoothFootPoints,
  stableBoxHeightDepths,
  type FrameMotion,
  type ReferenceHeights,
} from "./holdSegmentation";
import {
  ELIMINATION_TRACK_MIN_SCORE, GUESSED_IDENTITY_CONFIDENCE, IDENTITY_DOUBT_SHARE, INFERRED_IDENTITY_CONFIDENCE, OCCLUDED_OVERLAP,
  OVERLAP_FOOT_THRESHOLD, boxIou, foregroundOverlapOf, occludedDancers, overlappedDancers, supportsFallbackPosition,
} from "./identityFrames";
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

/**
 * 排法不变就合并（2026-12-01，ITZY 问题 2，主人拍板「站位一样、中间左右顺序一直没变，隔得久也合并」）：
 * 两段代表时刻 ±0.5 秒的左右顺序相同、两段之间每 0.5 秒取的 1 秒中位左右顺序都和它一样时，放宽 gap 锁、stage 锁里「去平移后残差大」的部分（整体平移仍限 15）和多排之间差 1 排的 rows 锁。
 * order / stack / image 锁和一排 ↔ 多排的 rows 锁不放宽（test2-b 的 V ↔ 跪姿前 3 后 2、前 3 后 2 ↔ 一排靠 image / rows 锁拦住）。
 * - ARRANGEMENT_ORDER_WINDOW_SECONDS：算左右顺序时每人脚点 x 取中位数的窗口（秒），与副方案诊断口径一致；
 * - ARRANGEMENT_ORDER_STEP_SECONDS：两段之间检查左右顺序的步长（秒）；
 * - ARRANGEMENT_MIN_SAMPLES：窗口里每人至少这么多个样本才算进顺序（每秒 1 帧时凑不够，不放宽，低采样率维持原样）。
 * 数据（itzy.dance）：19.9/24.3 秒两段只差 rows 锁（1 号前后差约 6 像素就从 2-1-2 翻成前 2 后 3）；168.9/177.7 秒两段被
 * gap（6.6 秒）与 stage 锁拦住，中间 169.5–176 秒 1 秒中位顺序一直是 13254。
 */
const ARRANGEMENT_ORDER_WINDOW_SECONDS = 1;
const ARRANGEMENT_ORDER_STEP_SECONDS = 0.5;
const ARRANGEMENT_MIN_SAMPLES = 3;
/**
 * 第 2 轮收尾 F6：排法不变就合并（sameArrangementThrough）时，中间有几个窗口里一个人认不出来（没编号、排除法也没补上），
 * 那几个窗口的左右顺序串少了他。只要缺的始终是同一个人、其余人的顺序和两头一样、连着不超过这么多个窗口（步长 0.5 秒，
 * 约 1.5 秒的认人空档），就当排法没变。只是不因短的认人空档拆段，不补号（排除法的防误补门槛不动）。
 * 例：未命名编舞(1)（Ditto）72.4–84.8 前 3 后 2：1 号 76.0–77.2 秒站在 5 号身后、只露出一半，框分数 0.67–0.85（门槛 0.8）、
 * 76.5–76.7 秒连框都没有，排除法不补；原来中间两个窗口少了 1 号，拆成 72.4–75.3、79.9–84.8 两张一样的前 3 后 2。
 */
const ARRANGEMENT_IDENTITY_GAP_MAX_WINDOWS = 3;
/** 放宽 rows 锁时两段排数最多差几排（2-1-2 ↔ 2-3 可以，一排 ↔ 多排永远不行）。 */
const ARRANGEMENT_MAX_ROW_COUNT_DIFF = 1;
/**
 * A2 + A3（派活单 A）：相邻同站位段直接合并。两段间隔 ≤ ADJACENT_MERGE_MAX_GAP_SECONDS、中间左右顺序一路不变（sameArrangementThrough）、
 * 没人换前后排（每人两段的相对深度差，各段先减去全员中位数，≤ min(ADJACENT_MERGE_MAX_DEPTH_DIFF, ROW_ERROR_K × 两段测量误差的合成)）时，
 * rows 锁（含一排 ↔ 多排）和 stage 锁里「去平移后残差大」的部分都不拦（整组平移超过 MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT 仍拦）。
 */
const ADJACENT_MERGE_MAX_GAP_SECONDS = 0.3;
/**
 * 每人相对深度差的硬上限。派活单写的是 0.035（静态分排底限 RELATIVE_ROW_GAP.min），实测 0.035 并不上主人要并的两处，所以放到 0.045：
 * - 要并（未命名编舞(5)）：卡 9 → 10（92.3–93.8 → 93.9–99.0）最大 0.0395（5 号），卡 15 → 16 前半（146.6–151.5 → 151.6–153.8）最大 0.0365（5 号）；
 * - 不该并、靠这条上限拦住的（噪声上限都更大）：studio-10 50.4–52.5 倒 V → 52.6–55.3 前 1 中 2 后 2 为 0.0551（5 号，噪声上限 0.131）、
 *   23.3–27.0 → 27.1–29.3 为 0.0694（3 号）；本文件单测「5 号后撤 0.056 人高」。
 * 余量小（0.0395 / 0.0551），以后有新视频先看这一项。
 */
const ADJACENT_MERGE_MAX_DEPTH_DIFF = 0.045;
/**
 * 返工 1（审查 M1）：放宽只放宽左右方向。两段去整体平移后，每人画面前后残差（按人高、乘 DEPTH_WEIGHT）仍要 ≤ 0.3
 * （单人前后约 0.06 人高），否则就是有人进出了一排（合成例「3 号从后排走到两排中间」0.375、「中间的人再往前 0.08 人高变箭头」0.40）。
 * 返工 2（审查第 2 轮建议 3）改用两段代表时刻 ±0.5 秒的中位脚点（windowDepthResidual），看不到的人用舞台 y 残差兜底。
 * 实测要合并的：itzy 19.9/24.3 为 0.15、itzy 167.0/174.6 为 0.24、test2-b 174.21/176.83 为 0.19、
 * 未命名编舞(1) 73.82/80.33 为 0.26（Fable 按数据确认同一站法；0.25 时被拆开，84.13 秒丢了「前 3 后 2」）；
 * 不该合并的：上面两个合成例，studio-10 175.7/178.5（收拢进结尾造型）0.35。
 * 没用舞台格做主判据：舞台 y 在远处放大很多，要合并的 test2-b 25/26 舞台前后残差就有 10.3 格，比要拦的合成例（11 格）只小一点。
 */
const ARRANGEMENT_MAX_IMAGE_DEPTH_RESIDUAL = 0.3;
/**
 * 注意（审查第 3 轮 B2）：0.3 是按现有样本凑出来的，两边余量都小（要合并的最大 0.26，不该合并的最小 0.35）；
 * 机位高、镜头远时半排在画面里可能只有约 0.06 人高。以后有新视频，先把这一项拿出来看。
 *
 * 代表时刻 ±0.5 秒里看不到的人，用舞台 y 残差兜底的上限（格）。返工 3（审查第 3 轮 B3）从单人上限 10 收到分排深度口径 6.5：
 * M1 合成例里 3 号走进中间排的舞台前后残差是 11 格，比 10 只大一点；test2-b 25/26 被挡的 1 号兜底值只有 1.9 格。
 */
const ARRANGEMENT_MAX_MISSING_STAGE_DEPTH = 6.5;

export interface BuildAutoFormationAnalysisOptions {
  frames: NativePoseFrameDetection[];
  /** 复核时与本次站定帧逐项相同的原代表时刻。 */
  coreAnchors?: ReadonlyMap<string,number>;
  /** 仅取位时复用本批帧的参考身高。 */
  heights?: ReferenceHeights;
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
  frameMotion: (timestamp: number) => { hold: number | null; calmness: number; loose?: boolean; stack?: boolean; sway?: boolean; standing?: boolean; heightChangeRate?: number } | undefined;
  /**
   * 派活单 B2：逐帧舞台坐标的左右取哪个点。"body"（缺省）：两髋中点，髋不可信用两踝中点，都不可信用脚点（stagePositionX）；
   * "foot"：脚点（支撑脚，派活单 A 及以前的口径）。切段不看这个；合并相邻段（站位锁、挑代表段认形状）用 "foot" 那一份，
   * 队形站位用 "body" 那一份（identityAnalysis assembleFormationRunFromFrames）。
   */
  stageLateral?: StageLateral;
}

export type StageLateral = "body" | "foot";

interface TrackedFrame {
  /** 只供同段补位核对实框，不持久化。 */
  source: NativePoseFrameDetection;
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

/** 切段、过渡和覆盖统计按同一采样间隔判断。边界的浮点容差与 frameMotionOf 一致。 */
function missedSamplesBetween(before: TrackedFrame, after: TrackedFrame, sampleFps: number): number {
  const elapsed = after.timestamp - before.timestamp;
  return elapsed <= 1.5 / sampleFps + 1e-6 ? 0 : Math.round(elapsed * sampleFps) - 1;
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
    heights: options.heights,
    sampleFps: options.sampleFps,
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
    coreAnchors:options.coreAnchors,
    recoverPair: (segment, missing) => heldPlaces(segment, missing, options.frames, ground, options.calibration, options.sampleFps),
    lateral: options.stageLateral ?? "body",
    trackedFrames,
    expectedPeople,
    sampleFps: options.sampleFps,
    minStableSeconds: options.minStableSeconds,
  }).slice(0, Math.max(1, options.maxFormations));
  // 只改最终站位。切段、合并用的脚点版、逐帧编号和复核标记均保留。
  if (options.stageLateral !== "foot") {
    for (const segment of segments) {
      const missing = segment.dancers.filter(d => d.trackingState === "lost");
      if (segment.stacked || !missing.length || missing.length > 2) continue;
      if (missing.some(d => d.observedWhileLost)) continue;
      const places = heldPlaces(segment, missing, options.frames, ground, options.calibration);
      if (places) segment.dancers = segment.dancers.map(d => {
        const point = places.get(d.id);
        return point ? { ...d, ...point, depthLayer: getDepthLayerForStageY(point.y), depthUncertain: true, observedWhileLost: true } : d;
      });
    }
  }
  const rejectedTimes = trackedFrames.flatMap((frame, index) => [
    ...(frame.needsReview ? [frame.timestamp] : []),
    ...(index > 0 && missedSamplesBetween(trackedFrames[index - 1], frame, options.sampleFps) > 0
      ? [trackedFrames[index - 1].timestamp + 1 / options.sampleFps] : []),
  ]);
  rejectedTimes.push(...(options.nativeDiagnostics?.frameExtractionFailures.map((failure) => failure.requestedTimestamp) ?? []));
  const missingSampleCount = trackedFrames.reduce((count, frame, index) => count + (index === 0 ? 0 :
    missedSamplesBetween(trackedFrames[index - 1], frame, options.sampleFps)), 0);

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
          (index === 0 || missedSamplesBetween(frames[index - 1], frame, options.sampleFps) === 0))),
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
  /**
   * 可选：这一段单独认形状的结果（标准队形模板编号，认不出为 "free"）。给了就用于合并选胜者：
   * 能认出确定形状的段优先于认不出的（返工 1，看图：studio-08 22.2 秒合并后从「菱形」变成「自由」）。
   */
  shapeOf?: (segment: AutoFormationSegment) => string | undefined;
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
        if (cleanElsewhere.length > 0 && (nonLostIdsInWindow.has(id) ||
            cleanElsewhere.some(({ frame }) => supportsFallbackPosition(frame, id)))) {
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

interface StageShiftMetrics {
  shift: number;
  residualMean: number;
  residualMax: number;
  /** 去平移后单人前后（y）残差的最大值（舞台格）。 */
  depthResidualMax: number;
  /** 每人去平移后的前后（y）残差（舞台格）。 */
  depthResiduals: Map<number, number>;
}

/** 派活单 E：先减去两段共同舞者舞台位移的中位数（整体平移），再算残差均值与单人最大残差。 */
function stageMetricsWithoutTranslation(
  a: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y">>,
  b: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y">>,
): StageShiftMetrics | null {
  const moves: Array<{ id: number; dx: number; dy: number }> = [];
  for (const da of a) {
    const db = b.find((item) => item.id === da.id);
    if (db) moves.push({ id: da.id, dx: db.x - da.x, dy: db.y - da.y });
  }
  if (moves.length === 0) return null;
  const shiftX = moves.length >= 2 ? median(moves.map((m) => m.dx)) : 0;
  const shiftY = moves.length >= 2 ? median(moves.map((m) => m.dy)) : 0;
  const residuals = moves.map((m) => Math.hypot(m.dx - shiftX, m.dy - shiftY));
  return {
    shift: Math.hypot(shiftX, shiftY),
    residualMean: residuals.reduce((sum, value) => sum + value, 0) / residuals.length,
    residualMax: Math.max(...residuals),
    depthResidualMax: Math.max(...moves.map((m) => Math.abs(m.dy - shiftY))),
    depthResiduals: new Map(moves.map((m) => [m.id, Math.abs(m.dy - shiftY)])),
  };
}

interface ImageShiftMetrics {
  shift: number;
  residualLayout: number;
  residualWorst: number;
  /** 去平移后单人前后残差的最大值（按人高，乘 DEPTH_WEIGHT）。 */
  depthResidualWorst: number;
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
    depthResidualWorst: Math.max(...moves.map((m) => DEPTH_WEIGHT * Math.abs(m.dy - shiftDy))),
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
  return neighbourMergeAnalysis(a, b, frames, context).locks;
}

interface NeighbourMergeAnalysis {
  locks: NeighbourMergeLock[];
  /** 两段各自的分排结构（每排人数，前到后）。 */
  rowsA: number[];
  rowsB: number[];
  /** A2 + A3：每人两段相对深度差是否都 ≤ min(ADJACENT_MERGE_MAX_DEPTH_DIFF, ROW_ERROR_K × 两段测量误差的合成)，即没人换前后排。 */
  withinStrictDepthNoise: boolean;
  /** stage 锁是否因整体平移超过 MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT 而触发（整组挪到舞台别处，不放宽）。 */
  stageShiftExceeded: boolean;
  /**
   * 两段代表时刻 ±0.5 秒中位脚点去平移后，看得到的人里单人画面前后残差的最大值（按人高 × DEPTH_WEIGHT）。
   * 返工 2（审查第 2 轮建议 3）：原来只比两个单帧，离门限只差约 4 像素，单帧一抖就并不上；也会漏掉代表帧里被挡住的人。
   */
  windowDepthResidualMax: number;
  /** 上面没看到的人（两段代表时刻 ±0.5 秒里至少一段没有他）里，舞台上去平移后前后残差的最大值（格）；没人缺时为 0。 */
  missingStageDepthResidualMax: number;
}

function neighbourMergeAnalysis(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
  frames: NativePoseFrameDetection[],
  context?: NeighbourMergeContext,
): NeighbourMergeAnalysis {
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
  let withinStrictDepthNoise = false;
  if (anA.relDepths.size >= 2 && anB.relDepths.size >= 2) {
    const commonIds = a.dancers
      .map((d) => d.id)
      .filter((id) => anA.relDepths.has(id) && anB.relDepths.has(id));
    if (commonIds.length >= 2 && commonIds.length === a.dancers.length && commonIds.length === b.dancers.length) {
      const medA = median(commonIds.map((id) => anA.relDepths.get(id)!));
      const medB = median(commonIds.map((id) => anB.relDepths.get(id)!));
      withinStrictDepthNoise = commonIds.every((id) => {
        const diff = Math.abs((anA.relDepths.get(id)! - medA) - (anB.relDepths.get(id)! - medB));
        const errA = anA.dancerErrors.get(id) ?? ctx.videoDepthError;
        const errB = anB.dancerErrors.get(id) ?? ctx.videoDepthError;
        const limit = Math.min(ADJACENT_MERGE_MAX_DEPTH_DIFF, ROW_ERROR_K * Math.hypot(errA, errB));
        return diff <= limit + 1e-9;
      });
    }
  }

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

  return {
    locks,
    rowsA,
    rowsB,
    withinStrictDepthNoise,
    stageShiftExceeded: !stageMetrics || stageMetrics.shift > MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT + 1e-9,
    ...(() => {
      const window = windowDepthResidual(a, b, ctx);
      const missingStage = window.missing.length === 0 ? 0 : stageMetrics
        ? Math.max(...window.missing.map((id) => stageMetrics.depthResiduals.get(id) ?? Infinity))
        : Infinity;
      return { windowDepthResidualMax: window.max, missingStageDepthResidualMax: missingStage };
    })(),
  };
}

/** 代表时刻前后多少秒的脚点取中位数，用于「排法不变就合并」的前后残差。 */
const ARRANGEMENT_DEPTH_WINDOW_SECONDS = 0.5;

/** 见 NeighbourMergeAnalysis.windowDepthResidualMax。 */
function windowDepthResidual(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
  ctx: NeighbourMergeContext,
): { max: number; missing: number[] } {
  const placeAt = (t: number) => {
    const acc = new Map<number, { x: number[]; y: number[]; h: number[] }>();
    for (const frame of ctx.sortedFrames) {
      if (frame.timestamp < t - ARRANGEMENT_DEPTH_WINDOW_SECONDS - 1e-6) continue;
      if (frame.timestamp > t + ARRANGEMENT_DEPTH_WINDOW_SECONDS + 1e-6) break;
      for (const person of frame.persons) {
        const id = person.targetDancerId;
        if (id === undefined || person.trackingState === "lost") continue;
        const h = ctx.tall.get(frame)?.get(id) ?? person.bbox.y2 - person.bbox.y1;
        if (!(h > 0)) continue;
        const item = acc.get(id) ?? { x: [], y: [], h: [] };
        item.x.push(person.footPoint.x);
        item.y.push(person.footPoint.y);
        item.h.push(h);
        acc.set(id, item);
      }
    }
    return new Map([...acc].map(([id, item]) => [id, { x: median(item.x), y: median(item.y), h: median(item.h) }]));
  };
  const all = a.dancers.map((dancer) => dancer.id);
  const pa = placeAt(a.representativeTime);
  const pb = placeAt(b.representativeTime);
  const ids = all.filter((id) => pa.has(id) && pb.has(id));
  const missing = all.filter((id) => !ids.includes(id));
  if (ids.length < 2) return { max: Infinity, missing };
  const moves = ids.map((id) => {
    const p = pa.get(id)!;
    const q = pb.get(id)!;
    return (q.y - p.y) / ((p.h + q.h) / 2);
  });
  const shift = median(moves);
  return { max: Math.max(...moves.map((dy) => DEPTH_WEIGHT * Math.abs(dy - shift))), missing };
}

/**
 * 时间窗 [t0, t1] 里的左右顺序串（按每人脚点 x 中位数从左到右排的编号，用「,」隔开）；样本不足的人不算。
 * sortedFrames 须按时间排序（二分找起点）。
 */
function leftToRightOrderIn(sortedFrames: NativePoseFrameDetection[], t0: number, t1: number): { key: string; count: number; width: number } {
  let lo = 0;
  let hi = sortedFrames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedFrames[mid].timestamp < t0 - 1e-6) lo = mid + 1;
    else hi = mid;
  }
  const xs = new Map<number, number[]>();
  for (let k = lo; k < sortedFrames.length && sortedFrames[k].timestamp <= t1 + 1e-6; k += 1) {
    for (const person of sortedFrames[k].persons) {
      if (person.targetDancerId === undefined) continue;
      const list = xs.get(person.targetDancerId) ?? [];
      list.push(person.footPoint.x);
      xs.set(person.targetDancerId, list);
    }
  }
  const placed = [...xs]
    .filter(([, list]) => list.length >= ARRANGEMENT_MIN_SAMPLES)
    .map(([id, list]) => ({ id, x: median(list) }))
    .sort((p, q) => p.x - q.x || p.id - q.id);
  return {
    key: placed.map((p) => p.id).join(","),
    count: placed.length,
    width: placed.length >= 2 ? placed[placed.length - 1].x - placed[0].x : NaN,
  };
}

/**
 * 返工 1（看图「段太长、中间样子变了」）：两段代表时刻的全组宽度（1 秒中位脚点左右跨度，像素）相差超过这个倍数，就算疏密变了，
 * 不按「排法不变」合并。返工 2 从 1.3 放到 1.4：未命名编舞(1) 73.82 / 80.33 秒左右顺序、前后排都一样（Fable 按数据确认），
 * 宽度 776 / 594 像素正好 1.31 倍，1.3 把它拆开后 84.13 秒那段丢了「前 3 后 2」的名字。段内切开仍用 holdSegmentation.ts 的 1.3。
 */
const ARRANGEMENT_MAX_WIDTH_RATIO = 1.4;

/**
 * 排法不变就合并的判据（见 ARRANGEMENT_* 常量）：a、b 代表时刻 ±0.5 秒的左右顺序相同且看得到的人够多，
 * 从 a 结尾到 b 开头每 0.5 秒取的 1 秒中位左右顺序都和它一样（中间没换过排法），且两段代表时刻的全组宽度相差不超过 ARRANGEMENT_MAX_WIDTH_RATIO 倍。
 * 收尾 F6：中间的窗口里只少了同一个人（认不出来）、其余人顺序不变、连着不超过 ARRANGEMENT_IDENTITY_GAP_MAX_WINDOWS 个窗口的，也算一样。
 */
export function sameArrangementThrough(
  a: Pick<AutoFormationSegment, "representativeTime" | "endTime">,
  b: Pick<AutoFormationSegment, "representativeTime" | "startTime">,
  sortedFrames: NativePoseFrameDetection[],
  expectedPeople: number,
): boolean {
  const half = ARRANGEMENT_ORDER_WINDOW_SECONDS / 2;
  const at = (t: number) => leftToRightOrderIn(sortedFrames, t - half, t + half);
  const base = at(a.representativeTime);
  if (base.count < Math.max(3, expectedPeople - 1)) return false;
  const other = at(b.representativeTime);
  if (other.key !== base.key) return false;
  // 疏密只比两段的代表时刻：中途临时收拢又散开（itzy 168.9→173→177.7 秒宽度 684→482→555 像素，Fable 确认是同一队形）不算变了。
  if (Number.isFinite(other.width) && Number.isFinite(base.width) && other.width > 0 && base.width > 0 &&
      (other.width / base.width > ARRANGEMENT_MAX_WIDTH_RATIO || base.width / other.width > ARRANGEMENT_MAX_WIDTH_RATIO)) {
    return false;
  }
  const baseIds = base.key.split(",");
  let gapId: string | null = null;
  let gapWindows = 0;
  for (let t = a.endTime; t <= b.startTime + 1e-6; t += ARRANGEMENT_ORDER_STEP_SECONDS) {
    const key = at(t).key;
    if (key === base.key) {
      gapId = null;
      gapWindows = 0;
      continue;
    }
    // 收尾 F6：只少了一个人、其余人顺序和两头一样，算认人空档；空档里缺的始终是同一个人，连着不超过上限。
    const ids = key === "" ? [] : key.split(",");
    const lacking = baseIds.filter((id) => !ids.includes(id));
    const othersSame = lacking.length === 1 && ids.length === baseIds.length - 1 &&
      ids.length >= Math.max(3, expectedPeople - 1) && baseIds.filter((id) => id !== lacking[0]).join(",") === key;
    if (!othersSame || (gapId !== null && gapId !== lacking[0])) return false;
    gapId = lacking[0];
    gapWindows += 1;
    if (gapWindows > ARRANGEMENT_IDENTITY_GAP_MAX_WINDOWS) return false;
  }
  return at(b.startTime).key === base.key;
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

function reviewAnomalyCounts(reasons: FormationReviewReason[] | undefined): { total: number; whole: number } {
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

/**
 * A4 + C-04：合并选胜者：
 * 1. 代表帧稳不稳（±0.5 秒框高变化率 ≤ REP_HEIGHT_CHANGE_RATE_LIMIT = 0.20）；
 * 2. 认不认得出标准形状（模板不是 free）；
 * 3. core 优先于 loose；
 * 4. 同级时，代表时刻离合并后段首尾不到 REP_EDGE_MARGIN_SECONDS 的让位（高采样率下），
 *    再先选无 reviewReasons 且不待确认（或异常人数更少）的段，最后比 calmness。
 */
function prefersMergedCandidate(
  prev: { segment: AutoFormationSegment; ownNeedsReview: boolean; calmness: number; heightChangeRate: number; shape?: string },
  curr: { segment: AutoFormationSegment; ownNeedsReview: boolean; calmness: number; heightChangeRate: number; shape?: string },
  merged?: { startTime: number; endTime: number },
): boolean {
  const prevUnstable = prev.heightChangeRate > REP_HEIGHT_CHANGE_RATE_LIMIT + 1e-9 ? 1 : 0;
  const currUnstable = curr.heightChangeRate > REP_HEIGHT_CHANGE_RATE_LIMIT + 1e-9 ? 1 : 0;
  if (currUnstable !== prevUnstable) return currUnstable < prevUnstable;
  if (prev.shape !== undefined && curr.shape !== undefined) {
    const prevFree = prev.shape === "free" ? 1 : 0;
    const currFree = curr.shape === "free" ? 1 : 0;
    if (currFree !== prevFree) return currFree < prevFree;
  }
  const prevSource = (prev.segment.holdSource ?? "core") === "core" ? 0 : 1;
  const currSource = (curr.segment.holdSource ?? "core") === "core" ? 0 : 1;
  if (currSource !== prevSource) return currSource < prevSource;
  if (merged) {
    const onEdge = (segment: AutoFormationSegment) =>
      segment.representativeTime - merged.startTime < REP_EDGE_MARGIN_SECONDS - 1e-6 ||
      merged.endTime - segment.representativeTime < REP_EDGE_MARGIN_SECONDS - 1e-6 ? 1 : 0;
    const prevEdge = onEdge(prev.segment);
    const currEdge = onEdge(curr.segment);
    if (currEdge !== prevEdge) return currEdge < prevEdge;
  }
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
  const heightChangeRateAt = (timestamp: number): number => {
    if (!motion) motion = frameMotionOf(sortedFrames, run.expectedPeople);
    const frame = nearestPoseFrame(sortedFrames, timestamp);
    return frame ? (motion.get(frame.timestamp)?.heightChangeRate ?? 0) : 0;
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
    representativeHeightChangeRate: number | undefined;
    winnerNeedsReview: boolean;
    /** 胜者自己的 reviewReasons（挑下一个胜者用）；segment.reviewReasons 是按 mergedSegmentReasons 合并后的（显示用，收尾 F4）。 */
    winnerReviewReasons: FormationReviewReason[] | undefined;
    /** 组内各段自己的 reviewReasons 的并集（mergeReviewReasons，没区分胜败；mergedSegmentReasons 的输入）。 */
    memberReviewReasons: FormationReviewReason[];
  }

  const mergedGroups: MergedGroup[] = [];
  let didMerge = false;
  // 合并后的段沿用胜者的 linkedFormationId，所以按编号缓存「这一段单独认形状」的结果就是胜者那一段本身的形状。
  const shapeCache = new Map<string, string | undefined>();

  // 排法不变就合并（ARRANGEMENT_* 常量）：没有锁直接可并；只有 gap / stage / 多排间差 1 排的 rows 锁时，左右顺序一路没变也可并。
  const RELAXABLE: ReadonlySet<NeighbourMergeLock> = new Set<NeighbourMergeLock>(["gap", "stage", "rows"]);
  const ADJACENT_RELAXABLE: ReadonlySet<NeighbourMergeLock> = new Set<NeighbourMergeLock>(["rows", "stage"]);
  const mayMerge = (x: AutoFormationSegment, y: AutoFormationSegment, gapOnlyIsEnough = false): boolean => {
    const analysis = neighbourMergeAnalysis(x, y, sortedFrames, context);
    if (analysis.locks.length === 0) return true;
    // 和组内首段比较时只有 gap 锁也可以（C-05 原规则）。
    if (gapOnlyIsEnough && analysis.locks.every((lock) => lock === "gap")) return true;
    // A2 + A3（ADJACENT_MERGE_* 常量）：相邻（≤ 0.3 秒）、中间左右顺序一路不变、没人换前后排时，
    // 不受 rows 锁（含一排 ↔ 多排）和 stage 锁阻挡，直接合并；整组平移超过上限仍不并。和组内首段比较时不看间隔。
    const adjacentGap = y.startTime - x.endTime <= ADJACENT_MERGE_MAX_GAP_SECONDS + 1e-6;
    if (
      (adjacentGap || gapOnlyIsEnough) &&
      analysis.withinStrictDepthNoise &&
      analysis.locks.every((lock) => ADJACENT_RELAXABLE.has(lock) || (gapOnlyIsEnough && lock === "gap")) &&
      (!analysis.locks.includes("stage") || !analysis.stageShiftExceeded) &&
      sameArrangementThrough(x, y, sortedFrames, run.expectedPeople)
    ) {
      return true;
    }
    if (!analysis.locks.every((lock) => RELAXABLE.has(lock))) return false;
    // stage 锁只放宽「去平移后残差大」（如 itzy 168.9/177.7：1 号右移约 120 像素，单人残差 11.4 > 10，整体平移 13.6 < 15）；
    // 整组挪到舞台别处（整体平移 > 15）仍算不同站位（formationAccuracyOrderD D-05 用例）。
    if (analysis.locks.includes("stage") && analysis.stageShiftExceeded) return false;
    // 前后残差：看得到的人用两段代表时刻 ±0.5 秒的画面中位脚点；看不到的人（被挡）用舞台 y 残差（≤ 单人上限 10 格）兜底。
    if (analysis.windowDepthResidualMax > ARRANGEMENT_MAX_IMAGE_DEPTH_RESIDUAL + 1e-9 ||
        analysis.missingStageDepthResidualMax > ARRANGEMENT_MAX_MISSING_STAGE_DEPTH + 1e-9) return false;
    // 一排 ↔ 多排、差 2 排以上不放宽；但每人前后差都在噪声内（没人换前后排）时照 A2 + A3 放过。为的是连着并：
    // 未命名编舞(5) 146.6–151.5 并上 151.6–153.8 后胜者仍是前一段（被误差压成一排），和 154.3–156.6 隔 0.5 秒，不放过就并不上。
    // 8 个手机文件里只有这一处用到这条（去掉它只多拆出 154.3–156.6 这一段）。
    if (analysis.locks.includes("rows") &&
        !analysis.withinStrictDepthNoise &&
        (analysis.rowsA.length < 2 || analysis.rowsB.length < 2 ||
          Math.abs(analysis.rowsA.length - analysis.rowsB.length) > ARRANGEMENT_MAX_ROW_COUNT_DIFF)) {
      return false;
    }
    return sameArrangementThrough(x, y, sortedFrames, run.expectedPeople);
  };

  for (const current of run.segments) {
    const previous = mergedGroups[mergedGroups.length - 1];
    // C-05 + D-05：连续合并 3 段以上时，除与当前胜者段比较外，还要同时与紧邻上一原始段 lastSegment
    // 过五道锁，且与组内首段 firstSegment 比较 stage / image / order / rows。
    const canMerge =
      previous !== undefined &&
      mayMerge(previous.segment, current) &&
      (previous.lastSegment === previous.segment || mayMerge(previous.lastSegment, current)) &&
      // 和组内首段之间：只有 gap 锁可以（C-05），也同样适用「排法不变就合并」（否则一串来回摆的段并到第三段时总被首段的
      // stage / rows 锁拦住）；锁只算一遍（审查建议 5）。
      (previous.firstSegment === previous.segment || mayMerge(previous.firstSegment, current, true));
    if (canMerge) {
      didMerge = true;
      const prevCalm = previous.representativeCalmness ?? calmnessAt(previous.segment.representativeTime);
      const currCalm = calmnessAt(current.representativeTime);
      const prevHeightRate = previous.representativeHeightChangeRate ?? heightChangeRateAt(previous.segment.representativeTime);
      const currHeightRate = heightChangeRateAt(current.representativeTime);
      const shapeOf = (segment: AutoFormationSegment) => {
        if (!options.shapeOf) return undefined;
        if (!shapeCache.has(segment.linkedFormationId)) shapeCache.set(segment.linkedFormationId, options.shapeOf(segment));
        return shapeCache.get(segment.linkedFormationId);
      };
      const pickCurrent = prefersMergedCandidate(
        {
          segment: { ...previous.segment, reviewReasons: previous.winnerReviewReasons },
          ownNeedsReview: previous.winnerNeedsReview,
          calmness: prevCalm,
          heightChangeRate: prevHeightRate,
          shape: shapeOf(previous.segment),
        },
        {
          segment: current,
          ownNeedsReview: current.needsReview,
          calmness: currCalm,
          heightChangeRate: currHeightRate,
          shape: shapeOf(current),
        },
        run.sampleFps > 2 ? { startTime: previous.segment.startTime, endTime: current.endTime } : undefined,
      );
      const winner = pickCurrent ? current : previous.segment;
      const winnerCalm = pickCurrent ? currCalm : prevCalm;
      const winnerHeightRate = pickCurrent ? currHeightRate : prevHeightRate;
      const winnerNeedsReview = pickCurrent ? current.needsReview : previous.winnerNeedsReview;
      const winnerReviewReasons = pickCurrent ? current.reviewReasons : previous.winnerReviewReasons;
      const needsReview = previous.segment.needsReview || current.needsReview;
      // 胜者是站定核心（core）段时，并进来的宽松段（loose，含排法站定段）只延长起止，不把它的帧算进来源帧：
      // 和 groupToSegment「段里有站定帧时，站位、画面只看站定帧」同一口径，也让 estimateFootDepthError 不被来回摆的帧放大（2026-12-01）。
      const winnerIsCore = (winner.holdSource ?? "core") === "core";
      const keepsSources = (segment: AutoFormationSegment) => !winnerIsCore || (segment.holdSource ?? "core") === "core";
      const sourceFrameTimestamps = Array.from(
        new Set([
          ...(keepsSources(previous.segment) ? previous.segment.sourceFrameTimestamps : []),
          ...(keepsSources(current) ? current.sourceFrameTimestamps : []),
        ]),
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
      // 审查第 2 轮 S8：待确认两段取或，原因也跟着合并（原来只留胜者的，会出现「需确认却没有原因」）。
      // 收尾 F4：败者的被挡 / 蹲下不再原样并进来——配准只按胜者自己的降权，显示改成不指具体时刻的 nearby（mergedSegmentReasons）。
      const memberReviewReasons = mergeReviewReasons(previous.memberReviewReasons, current.reviewReasons);
      const reasons = mergedSegmentReasons(winnerReviewReasons, memberReviewReasons);
      if (reasons.length > 0) {
        combined.reviewReasons = reasons;
      } else {
        delete combined.reviewReasons;
      }

      previous.segment = combined;
      previous.lastSegment = current;
      previous.lastOldFormationId = current.linkedFormationId;
      previous.representativeCalmness = winnerCalm;
      previous.representativeHeightChangeRate = winnerHeightRate;
      previous.winnerNeedsReview = winnerNeedsReview;
      previous.winnerReviewReasons = winnerReviewReasons;
      previous.memberReviewReasons = memberReviewReasons;
    } else {
      mergedGroups.push({
        firstSegment: current,
        lastSegment: current,
        segment: current,
        firstOldFormationId: current.linkedFormationId,
        lastOldFormationId: current.linkedFormationId,
        representativeCalmness: undefined,
        representativeHeightChangeRate: undefined,
        winnerNeedsReview: current.needsReview,
        winnerReviewReasons: current.reviewReasons,
        memberReviewReasons: mergeReviewReasons(current.reviewReasons, undefined),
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
  heights?: ReferenceHeights;
  sampleFps: number;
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
  const tall = options.heights ?? referenceHeights(sortedFrames);
  // 点名层会借用邻帧的框。原始检测明确为零时，不能用借来的编号刷新最近露面时间或撑长站定。
  // 旧数据可能没存原始计数，不能只凭候选框为空判定。
  const noObservations = (frame: NativePoseFrameDetection) =>
    frame.rawDetectionCount === 0 && !frame.detectionCount && !frame.detectionCandidates?.length;
  const stableInputFrames: StableDancerInputFrame[] = sortedFrames.map((frame) => ({
    timestamp: frame.timestamp,
    detections: noObservations(frame) ? [] : frame.persons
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
    // 先按原编号完成匹配，只有身体取位阶段使用本帧坐标。切段、跟踪记录与置信度仍用原值。
    const local = options.stageLateral === "body" && motion?.hold != null
      ? borrowedPosition(sortedFrames, frameIndex, options.expectedPeople, options.sampleFps) : undefined;
    let heldDancers = 0;
    let heldWithoutPosition = false;
    const heldIds: number[] = [];
    const dancers = stableFrame.slots.map((slot) => {
      if (slot.detection) {
        seen.add(slot.dancerId);
        lastSeenAt.set(slot.dancerId, stableFrame.timestamp);
        const dancer = stableDetectionToDancer(slot.dancerId, slot.detection);
        if (local && local.person.targetDancerId === slot.dancerId) {
          const current = nativePersonToStableDetection(local.current, frame, options.calibration, options.ground, options.stageLateral);
          if (current) {
            dancer.x = round2(current.x);
            dancer.y = round2(current.y);
            dancer.depthLayer = getDepthLayerForStageY(dancer.y);
          }
        }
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

    const tooManyMissing = maxHeld > 0
      ? heldWithoutPosition || (heldDancers > maxHeld && !(heldDancers <= maxFreshHeld && heldIds.every((id) =>
        stableFrame.timestamp - (lastSeenAt.get(id) ?? -Infinity) <= FRESH_HELD_SECONDS + 1e-6)))
      : assignedDetections.length < options.expectedPeople;
    return {
      timestamp: stableFrame.timestamp,
      source: frame,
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
      // 一路纵队允许有人被挡住，但也得有实际观测。
      needsReview: noObservations(frame) || (!motion?.stack && tooManyMissing),
    };
  });
}

/** 只估计这张卡上过时的占位。失踪者仍是 lost，既不给框补号，也不当作下一段的依据。 */
function heldPlaces(
  segment: AutoFormationSegment, missing: FormationDancer[], frames: NativePoseFrameDetection[],
  ground: GroundPlane | null, calibration: StageCalibration | null, recoveryFps?: number,
): Map<number, NativePosePoint> | undefined {
  const distance = (a: NativePosePoint, b: NativePosePoint) => Math.hypot(a.x - b.x, a.y - b.y);
  const measure = (box: NativePoseDetectionCandidate, frame: NativePoseFrameDetection) => {
    if (!(box.confidence >= ELIMINATION_TRACK_MIN_SCORE) || !isFiniteBBox(box.bbox)) return;
    if (recoveryFps !== undefined && !["left_hip","right_hip"].every(name => {
      const hip = box.keypoints?.find(p => p.name === name);
      return hip && hip.score >= ELIMINATION_TRACK_MIN_SCORE && isFinitePoint(hip) &&
        hip.x >= box.bbox.x1 && hip.x <= box.bbox.x2 && hip.y >= box.bbox.y1 && hip.y <= box.bbox.y2;
    })) return;
    const ankles = ["left_ankle", "right_ankle"].map(name => box.keypoints?.find(p => p.name === name));
    const [left, right] = ankles;
    if (!left || !right || left.x === right.x || !ankles.every(p => p && p.score >= .9 && isFinitePoint(p) &&
        p.x >= box.bbox.x1 && p.x <= box.bbox.x2 && p.y >= box.bbox.y1 && p.y <= box.bbox.y2)) return;
    const x = stagePositionX(box);
    const y = Math.max(left.y, right.y);
    const { width, height } = frame.imageSize;
    if (!(width > 0 && height > 0) || x === undefined || x < box.bbox.x1 || x > box.bbox.x2) return;
    const point = ground ? groundToStage(ground, x, y, height) : videoToStagePoint(x, y, width, height, calibration);
    if (isFinitePoint(point)) return { x, y, point };
  };
  const samples: NativePosePoint[][] = [];
  const times = new Set<number>();
  const ratios: number[] = [];
  const window = new Set(segment.positionFrameTimestamps);
  // 代表窗跨长遮挡取到了另一端的站位时，只用两侧实测检查方位，不把那一端的编号当作本帧观测。
  const paired = recoveryFps !== undefined
    ? frames.flatMap(frame => {
      const dt = frame.timestamp - segment.representativeTime;
      if (frame.timestamp < segment.startTime - FRESH_HELD_SECONDS || frame.timestamp > segment.endTime + FRESH_HELD_SECONDS) return [];
      const boxes = frame.detectionCandidates;
      if (!boxes?.length || frame.rawDetectionCount !== boxes.length || frame.detectionCount !== boxes.length) return [];
      const points = missing.map(d => {
        const matches = frame.persons.filter(p => p.targetDancerId === d.id || p.trackId === "dancer-" + d.id);
        const p = matches[0];
        if (matches.length !== 1 || p.targetDancerId !== d.id || p.trackId !== "dancer-" + d.id ||
            (p.identityConfidence !== 1 && p.identityConfidence !== INFERRED_IDENTITY_CONFIDENCE) ||
            p.needsReview || p.trackingState !== "tracked") return;
        const real = boxes.filter(b => sameObservation(p, b));
        if (real.length !== 1 || frame.persons.some(q => q !== p && sameObservation(q,real[0]))) return;
        const point = measure(real[0], frame)?.point;
        return point && { ...point, box: real[0], strong: p.identityConfidence === 1 };
      });
      const [a, b] = points;
      return a && b ? [{dt, a, b, strong: a.strong && b.strong}] : [];
    }).sort((a,b) => Math.abs(a.dt) - Math.abs(b.dt)) : [];
  const anchors = paired.filter(p => p.strong);
  const near = anchors[0];
  const far = near && anchors.find(p => p.dt * near.dt < 0);
  const acrossGap = recoveryFps !== undefined;
  if (acrossGap) {
    const local = frames.filter(f => f.timestamp >= segment.startTime - FRESH_HELD_SECONDS &&
      f.timestamp <= segment.endTime + FRESH_HELD_SECONDS);
    const indices = local.flatMap(f => f.frameIndex == null ? [] : [f.frameIndex]);
    if (new Set(local.map(f => round2(f.timestamp))).size !== local.length || new Set(indices).size !== indices.length) return;
  }
  if (acrossGap && (!near || !far || (near.a.x - near.b.x) * (far.a.x - far.b.x) <= 0 ||
      Math.abs(near.dt) <= FRESH_HELD_SECONDS ||
      !segment.sourceFrameTimestamps.includes(round2(near.dt + segment.representativeTime)))) return;
  if (acrossGap) {
    // 最近的实名不能只闪现一次。检查这一侧连续片段的全部实测，出现反序即放弃。
    let count = 0;
    let interrupted = false;
    let previous = near.dt;
    const seen: NativePoseDetectionCandidate[] = [];
    for (const p of paired) {
      if (near.dt * p.dt <= 0 || Math.abs(p.dt) < Math.abs(near.dt)) continue;
      if (Math.abs(p.dt - previous) > 1.5 / recoveryFps + 1e-6) break;
      previous = p.dt;
      // 推断编号不能凑足连续实名，也不能遮住紧随其后的同轨反证。
      if (!p.strong) { interrupted = true; continue; }
      if ((p.a.x - p.b.x) * (near.a.x - near.b.x) <= 0) return;
      if (seen.some(b => sameObservation(b,p.a.box) || sameObservation(b,p.b.box))) return;
      seen.push(p.a.box, p.b.box);
      if (!interrupted) count++;
    }
    if (count < POSITION_MIN_WINDOW_FRAMES) return;
  }
  let fronts: number[] | undefined;
  const observations: NativePoseDetectionCandidate[] = [];
  let neighbours: string | undefined;
  for (const frame of frames) {
    if (acrossGap ? Math.abs(frame.timestamp - segment.representativeTime) > POSITION_WINDOW_SECONDS + .005
      : missing.length === 2 ? !window.has(round2(frame.timestamp))
      : frame.timestamp < segment.startTime - .005 || frame.timestamp > segment.endTime + .005) continue;
    const boxes = frame.detectionCandidates;
    const peers = frame.persons;
    // 已编号的人必须各自有独立的当帧实框。邻帧借框或弱编号不能作证。
    if (!boxes || peers.length !== segment.expectedPeople - missing.length || new Set(peers.map(p => p.targetDancerId)).size !== peers.length ||
        peers.some(p => !Number.isInteger(p.targetDancerId) || !p.targetDancerId || p.targetDancerId < 1 || p.targetDancerId > segment.expectedPeople ||
          missing.some(d => d.id === p.targetDancerId) || p.trackingState !== "tracked" ||
          p.identityConfidence !== 1 || p.needsReview || !p.bbox || !boxes.some(b => b.bbox && boxIou(b.bbox, p.bbox) === 1))) return;
    if (boxes.length < segment.expectedPeople) continue;
    if (boxes.length !== segment.expectedPeople || frame.rawDetectionCount !== boxes.length) return;
    const free = boxes.filter(b => b.bbox && !peers.some(p => boxIou(b.bbox, p.bbox) === 1));
    // 和排除法同样排除重复框：不能把已识别者的第二个近似框拿来填空。
    if (free.length !== missing.length || free.some(b => boxes.some(other =>
      b !== other && other.bbox && boxIou(b.bbox, other.bbox) > .5))) return;
    if (missing.length === 2) {
      if (acrossGap) {
        // 两处各有独立前景遮挡者，且每次都在同一人身后；短暂弱框、串位和一人两框不作证。
        if (frame.detectionCount !== boxes.length || !peers.every(p => p.trackId === "dancer-" + p.targetDancerId &&
            p.confidence >= ELIMINATION_TRACK_MIN_SCORE && boxes.some(b => sameObservation(p,b)))) return;
        const ordered = [...free].sort((a,b) => (near.a.x - near.b.x) * ((stagePositionX(b) ?? 0) - (stagePositionX(a) ?? 0)));
        const [a,b] = ordered.map(box => measure(box,frame)?.point);
        if (!a || !b) continue;
        if (ordered.some(box => observations.some(previous => sameObservation(box, previous)))) return;
        observations.push(...ordered);
        const ids = ordered.map(box => {
          const front = peers.filter(p => foregroundOverlapOf(box, frame, [p.bbox]) > OCCLUDED_OVERLAP);
          return front.length === 1 ? front[0].targetDancerId : undefined;
        });
        const [first, second] = ids;
        if (!first || !second || first === second || fronts && (first !== fronts[0] || second !== fronts[1])) return;
        fronts = [first, second];
        samples.push([a,b]);
        times.add(frame.timestamp);
        continue;
      }
      // 两个框都和旧位双向唯一对应，距离均不到另一种配法的一半。
      const [a, b] = free.map(box => measure(box, frame)?.point);
      if (!a || !b) continue;
      const pair = distance(missing[0], a) < distance(missing[0], b) ? [a, b] : [b, a];
      if (pair.some((p, j) => distance(p, missing[j]) * 2 >= Math.min(distance(p, missing[1 - j]), distance(pair[1 - j], missing[j])))) return;
      samples.push(pair);
      times.add(frame.timestamp);
      continue;
    }
    // 只缺一人时，要求每次都在同一前景舞者后面、同一对左右邻居之间。
    const box = free[0];
    const place = measure(box, frame);
    if (!place) continue;
    const { x, y, point } = place;
    const rear: NativePosePerson = { ...box, trackId: "", trackingState: "tracked", identityConfidence: 0, needsReview: true };
    const front = peers.filter(p => foregroundOverlapOf(rear, frame, [p.bbox]) > OCCLUDED_OVERLAP);
    if (front.length !== 1 || !front[0].footPoint || front[0].footPoint.y - y < .1 * (front[0].bbox.y2 - front[0].bbox.y1)) return;
    const sides = peers.filter(p => p !== front[0]).map(p => ({
      id: p.targetDancerId, x: stagePositionX(p) ?? (p.bbox.x1 + p.bbox.x2) / 2,
    })).sort((a, b) => a.x - b.x);
    const after = sides.findIndex(p => p.x > x);
    if (after < 1) return;
    const a = sides[after - 1], b = sides[after];
    const key = [a.id, front[0].targetDancerId, b.id].join(",");
    if (neighbours && neighbours !== key) return;
    neighbours = key;
    const ratio = (x - a.x) / (b.x - a.x);
    if (!(ratio > .1 && ratio < .9)) return;
    ratios.push(ratio);
    samples.push([point]);
    times.add(frame.timestamp);
  }
  // 代表时刻两侧都有实测，且相对位置稳定，不能只凭同一拍的闪现。
  if (acrossGap) {
    const sequence = [...times].sort((a,b) => a-b);
    if (sequence.length < POSITION_MIN_WINDOW_FRAMES || !sequence.some(t => round2(t) === segment.representativeTime) ||
        sequence.some((t,i) => i > 0 && t - sequence[i-1] > 1.5 / recoveryFps + 1e-6)) return;
  } else if (times.size < 3 || (ratios.length && Math.max(...ratios) - Math.min(...ratios) > .15) ||
      Math.max(...times) - Math.min(...times) < POSITION_WINDOW_SECONDS ||
      Math.min(...times) >= segment.representativeTime - .005 ||
      Math.max(...times) <= segment.representativeTime + .005) return;
  const places = missing.map((_, i) => ({
    x: round2(median(samples.map(s => s[i].x))), y: round2(median(samples.map(s => s[i].y))),
  }));
  if (missing.length === 2 && samples.some(pair => pair.some((p, i) =>
    distance(p, places[i]) > .15 * distance(places[0], places[1])))) return;
  if (acrossGap) {
    const anchors = [near.a, near.b];
    if (samples.some(pair => pair.some((p,i) => distance(p, anchors[i]) * 2 >= distance(pair[0], pair[1]) ||
        distance(p, anchors[i]) >= Math.min(distance(p,anchors[1-i]),distance(pair[1-i],anchors[i]))))) return;
    return new Map(missing.map((d,i) => [d.id, places[i]]));
  }
  // 两人同时缺席，仅给段前、段后都有直接实名实框且同样指向这个位置的人修正。
  const supported = (id: number, index: number, before: boolean) => {
    const nearby = frames.filter(f => {
      const dt = before ? segment.startTime - f.timestamp : f.timestamp - segment.endTime;
      return dt > .005 && dt <= POSITION_WINDOW_SECONDS + .005;
    }).sort((a, b) => before ? b.timestamp - a.timestamp : a.timestamp - b.timestamp);
    for (const f of nearby) {
      const p = f.persons.find(d => d.targetDancerId === id && d.identityConfidence === 1 && d.trackingState === "tracked" && !d.needsReview);
      const actual = p?.bbox && f.detectionCandidates?.find(b => b.bbox && boxIou(b.bbox, p.bbox) === 1);
      const point = actual && measure(actual, f)?.point;
      // 实测位置允许人在进出队形时移动，但不能超出两人间距的一半（两人的支持区域不相交）。
      if (point) return distance(point, places[index]) * 2 < distance(places[0], places[1]);
    }
    return false;
  };
  const result = new Map<number, NativePosePoint>();
  missing.forEach(({ id }, i) => {
    if (missing.length === 1 || (supported(id, i, true) && supported(id, i, false))) result.set(id, places[i]);
  });
  return result;
}

interface HoldRecovery {
  coreAnchors?: ReadonlyMap<string,number>;
  recoverPair: (segment: AutoFormationSegment, missing: FormationDancer[]) => Map<number, NativePosePoint> | undefined;
  lateral: StageLateral;
}

function buildStableSegments(options: HoldRecovery & {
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
    // 先检查时间戳。漏采后的第一帧即使看不清，也不能跨过漏采区间累计站定时长。
    if (i > 0 && missedSamplesBetween(options.trackedFrames[i - 1], current, options.sampleFps) > 0) close();
    // 连续采样中仅仅看不清的帧不进队形，也不把同一个站定段切成两半。
    if (current.needsReview) continue;
    if (currentGroup.length > 0 && current.hold !== currentGroup[0].hold) close();
    currentGroup.push(current);
  }
  close();

  return groups
    .filter((trackedFrames) =>
      // 一路纵队哪怕只有一帧也算一个队形：这种叠在一起的样子不会是碰巧走出来的。
      trackedFrames.every((frame) => frame.stack) ||
      trackedFrames[trackedFrames.length - 1].timestamp - trackedFrames[0].timestamp + 1e-9 >=
        Math.max(0, options.minStableSeconds))
    .map((trackedFrames, index) => groupToSegment(trackedFrames, index + 1, options.expectedPeople, options.sampleFps, options));
}

function groupToSegment(
  group: TrackedFrame[],
  index: number,
  expectedPeople: number,
  sampleFps: number,
  recovery?: HoldRecovery,
): AutoFormationSegment {
  // 段里有每个人都认出来的帧时，站位只按这些帧算；靠旧位置顶上或排除法补号的帧不参与算位。
  // 靠「排法没变」并进来的帧只延长这一段的时间；段里有站定的帧时，站位、画面和待确认都只看站定的帧。
  const wholeGroup = group;
  const stacked = group.every((frame) => frame.stack);
  const steady = group.filter((frame) => !frame.loose);
  const holdSource: AutoFormationHoldSource = stacked ? "stack" : steady.length > 0 ? "core" : "loose";
  if (steady.length > 0) group = steady;
  const cleanFrames = group.filter((frame) => frame.heldDancers === 0 && frame.guessedDancers === 0);
  // 一直在原地摆动时，短暂借齐的编号可能全挤在出入队的瞬间。
  // 只有原框能证明每张“全员”帧都借了人、且另有整组清晰实框时，才取消编号齐全的优先权。
  const borrowedOnly = recovery && holdSource === "loose" && group.every(f => f.sway) && cleanFrames.length > 0 &&
    cleanFrames.every(({source}) => {
      const boxes = source.detectionCandidates;
      if (!boxes?.length || boxes.length !== source.rawDetectionCount || boxes.length !== source.detectionCount) return false;
      const borrowed = source.persons.filter(p => !boxes.some(b => sameObservation(p, b)));
      const strong = (p: NativePosePerson) => p.targetDancerId && p.trackId === "dancer-" + p.targetDancerId &&
        !p.needsReview && p.trackingState === "tracked" && p.identityConfidence === 1;
      return borrowed.length > 0 && borrowed.every(p => strong(p) && group.some(({source: other}) =>
        Math.abs(other.timestamp - source.timestamp) <= NEIGHBOUR_SECONDS + 1e-6 &&
        other.persons.some(q => strong(q) && q.targetDancerId === p.targetDancerId && sameObservation(q,p)) &&
        other.detectionCandidates?.some(b => sameObservation(p,b))));
    });
  const measured = borrowedOnly ? group.filter(({source, heldDancers, inferredDancers}) =>
    heldDancers === 2 && !inferredDancers && source.rawDetectionCount === expectedPeople &&
    source.detectionCandidates?.length === expectedPeople &&
    source.detectionCandidates.every(b => b.confidence >= ELIMINATION_TRACK_MIN_SCORE) &&
    source.persons.every(p => source.detectionCandidates!.some(b => sameObservation(p, b)))) : [];
  const basePool = measured.length ? group : cleanFrames.length > 0 ? cleanFrames : group;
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
    for (const pool of measured.length ? [measured, group] : basePool === group ? [group] : [basePool, group]) {
      const interior = pool.filter((frame) =>
        frame.timestamp >= segStart + margin - 1e-6 && frame.timestamp <= segEnd - margin + 1e-6);
      const tiers = [postureStable(upright(interior)), upright(interior), postureStable(interior), interior];
      const chosen = tiers.find((candidates) => candidates.length > 0);
      if (chosen) {
        repCandidates = chosen;
        repSourcePool = pool === measured ? group : pool;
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
  const anchor=holdSource==="core" && repSourcePool===representativePool
    ? recovery?.coreAnchors?.get(steady.map(f=>round2(f.timestamp)).join(",")) : undefined;
  const representativeFrame=(anchor!==undefined ? repCandidates.find(f=>round2(f.timestamp)===anchor) : undefined)
    ?? pickCalmest(repCandidates);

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
    borrowedOnly: measured.includes(representativeFrame),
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

  const segment: AutoFormationSegment = {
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
  if (!recovery || !measured.length) return segment;
  // 重选代表帧和两处站位必须一起成立。证据不齐时，沿用原来的整段，不能只换时间或只改一侧。
  const lost = dancers.filter(d => d.trackingState === "lost");
  const places = measured.includes(representativeFrame) && lost.length === 2
    ? recovery.recoverPair(segment, lost) : undefined;
  if (!places) return groupToSegment(wholeGroup, index, expectedPeople, sampleFps);
  if (recovery.lateral === "body") {
    segment.dancers = dancers.map(d => {
      const point = places.get(d.id);
      return point ? {...d, ...point, depthLayer:getDepthLayerForStageY(point.y), observedWhileLost:true} : d;
    });
  }
  return segment;
}

function medianDancersWithQuality(options: {
  borrowedOnly: boolean;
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
          // 核对补位组有没有实测支持。逐帧裁掉部分样本会改变原有中位数和分排。
          // 只有借来的旧框时仍保留原来的估位，不能据此把失跟者改回已跟上。
          const distant = options.borrowedOnly && used.every(e =>
            Math.abs(e.frame.timestamp - representativeTime) > FRESH_HELD_SECONDS + 1e-6);
          if (!detectedInWindow.length && (distant || !used.some(e => supportsFallbackPosition(e.frame.source, dancerId)))) {
            used = used.map(e => ({ ...e, dancer: { ...e.dancer, trackingState: "lost", identityConfidence: 0 } }));
            forcedUncertain = true;
          }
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

