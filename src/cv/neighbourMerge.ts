import type { FormationDancer, FormationReviewReason } from "../types/formation";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  NativePoseFrameDetection,
  NativePosePoint,
} from "../types/nativePose";
import { median } from "../utils/collections";
import { REP_HEIGHT_CHANGE_RATE_LIMIT, buildFormationTransitions, formationsOfSegments } from "./autoFormationAnalysis";
import { RELATIVE_ROW_GAP, ROW_ERROR_K, rowStructureOf } from "./formationShape";
import { estimateGroundPlane, type GroundPlane } from "./groundPlane";
import { type FrameMotion } from "./holdSegmentation";
import { mergeReviewReasons, mergedSegmentReasons, reviewAnomalyCounts } from "./reviewReasons";
import { DEPTH_WEIGHT, hasOrderSwap, referenceHeights, type ReferenceHeights, smoothFootPoints } from "./groupLayout";
import { analyzeSegmentDepths, type SegmentDepthAnalysis, estimateFootDepthError, REP_EDGE_MARGIN_SECONDS } from "./segmentDepth";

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
const MERGE_NEIGHBOUR_MAX_GAP_SECONDS = 3;
const MERGE_NEIGHBOUR_STAGE_MEAN_LIMIT = 6.5;
const MERGE_NEIGHBOUR_STAGE_MAX_LIMIT = 10;
export const MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT = 15;
const MERGE_NEIGHBOUR_IMAGE_LAYOUT_LIMIT = 0.25;
const MERGE_NEIGHBOUR_IMAGE_WORST_LIMIT = 0.5;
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

type NeighbourMergeLock = "stack" | "gap" | "stage" | "image" | "order" | "rows";

interface MergeSimilarNeighboursOptions {
  /** 合并后再按此上限截断队形数量（R-11）。不传则不截断。 */
  maxFormations?: number;
  /** 切段用的那份 frameMotionOf 结果；挑胜者时看代表帧稳不稳。 */
  motion: Map<number, FrameMotion>;
  /**
   * 可选：这一段单独认形状的结果（标准队形模板编号，认不出为 "free"）。给了就用于合并选胜者：
   * 能认出确定形状的段优先于认不出的（返工 1，看图：studio-08 22.2 秒合并后从「菱形」变成「自由」）。
   */
  shapeOf?: (segment: AutoFormationSegment) => string | undefined;
}

/** 整段视频只算一次、每对邻段共用的量。 */
interface NeighbourMergeContext {
  sortedFrames: NativePoseFrameDetection[];
  tall: ReferenceHeights;
  smoothed: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>;
  ground: GroundPlane | null;
  videoDepthError: number;
}

function mergeContextOf(frames: NativePoseFrameDetection[], segments: AutoFormationSegment[]): NeighbourMergeContext {
  const sortedFrames = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const tall = referenceHeights(sortedFrames);
  return {
    sortedFrames,
    tall,
    smoothed: smoothFootPoints(sortedFrames),
    // C-06：和 withRegularShapes 一样，有手动校准时也估计地面——这里只用来分前后排，不用来换算站位。
    ground: estimateGroundPlane(sortedFrames),
    videoDepthError: estimateFootDepthError(sortedFrames, segments, tall),
  };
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

interface StageShiftMetrics {
  shift: number;
  residualMean: number;
  residualMax: number;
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
    depthResiduals: new Map(moves.map((m) => [m.id, Math.abs(m.dy - shiftY)])),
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
  { tall, smoothed }: NeighbourMergeContext,
): ImageShiftMetrics | null {
  const moves: Array<{ dx: number; dy: number }> = [];
  for (const person of a.persons) {
    if (person.targetDancerId === undefined) continue;
    const other = b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    if (!other) continue;
    const heightA = person.bbox.y2 - person.bbox.y1;
    const heightB = other.bbox.y2 - other.bbox.y1;
    const height =
      ((tall.get(a)?.get(person.targetDancerId) ?? heightA) +
        (tall.get(b)?.get(person.targetDancerId) ?? heightB)) / 2;
    if (!(height > 0)) continue;
    const footA = smoothed.get(a)?.get(person.targetDancerId) ?? person.footPoint;
    const footB = smoothed.get(b)?.get(person.targetDancerId) ?? other.footPoint;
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
 * 只有测试直接调用，用来说清是哪道锁拦的；产品入口是 mergeSimilarNeighbours。
 */
export function neighbourMergeLocks(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
  frames: NativePoseFrameDetection[],
): NeighbourMergeLock[] {
  return neighbourMergeAnalysis(a, b, mergeContextOf(frames, [a, b])).locks;
}

interface NeighbourMergeAnalysis {
  locks: NeighbourMergeLock[];
  /** 两段各自的分排结构（每排人数，前到后）。 */
  rowsA: number[];
  rowsB: number[];
  /** A2 + A3：keepsRowDepths，上限取 min(ADJACENT_MERGE_MAX_DEPTH_DIFF, 测量误差)，即没人换前后排。 */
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

/**
 * 没人换前后排：两段都量得到每个人的相对深度（至少 2 人），各段先减去全员中位数，每人两段之差都不超过
 * limitOf(ROW_ERROR_K × 他两段测量误差的合成)。
 */
function keepsRowDepths(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
  depthsA: SegmentDepthAnalysis,
  depthsB: SegmentDepthAnalysis,
  videoDepthError: number,
  limitOf: (measurementError: number) => number,
): boolean {
  const ids = a.dancers
    .map((dancer) => dancer.id)
    .filter((id) => depthsA.relDepths.has(id) && depthsB.relDepths.has(id));
  if (ids.length < 2 || ids.length !== a.dancers.length || ids.length !== b.dancers.length) return false;
  const medA = median(ids.map((id) => depthsA.relDepths.get(id)!));
  const medB = median(ids.map((id) => depthsB.relDepths.get(id)!));
  return ids.every((id) => {
    const diff = Math.abs((depthsA.relDepths.get(id)! - medA) - (depthsB.relDepths.get(id)! - medB));
    const errA = depthsA.dancerErrors.get(id) ?? videoDepthError;
    const errB = depthsB.dancerErrors.get(id) ?? videoDepthError;
    return diff <= limitOf(ROW_ERROR_K * Math.hypot(errA, errB)) + 1e-9;
  });
}

function neighbourMergeAnalysis(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
  ctx: NeighbourMergeContext,
): NeighbourMergeAnalysis {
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
    ? imageMetricsWithoutTranslation(repA, repB, ctx)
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
  const withinStrictDepthNoise = keepsRowDepths(a, b, anA, anB, ctx.videoDepthError,
    (error) => Math.min(ADJACENT_MERGE_MAX_DEPTH_DIFF, error));

  const rowsMatch =
    rowsA.length > 0 &&
    rowsA.length === rowsB.length &&
    rowsA.every((count, index) => count === rowsB[index]);
  // 派活单 D3：只放宽因测量误差造成的多排结构微差（如 [2,1,2] ↔ [3,2]/[2,3]）；
  // 一排（length === 1）↔ 多排（length ≥ 2）绝不放宽，确保“一排 → 前 2 后 3 不合并”。
  if (!rowsMatch && !(rowsA.length >= 2 && rowsB.length >= 2 &&
      keepsRowDepths(a, b, anA, anB, ctx.videoDepthError, (error) => Math.max(RELATIVE_ROW_GAP.min, error)))) {
    locks.push("rows");
  }

  const window = windowDepthResidual(a, b, ctx);
  return {
    locks,
    rowsA,
    rowsB,
    withinStrictDepthNoise,
    stageShiftExceeded: !stageMetrics || stageMetrics.shift > MERGE_NEIGHBOUR_STAGE_SHIFT_LIMIT + 1e-9,
    windowDepthResidualMax: window.max,
    missingStageDepthResidualMax: window.missing.length === 0 ? 0 : stageMetrics
      ? Math.max(...window.missing.map((id) => stageMetrics.depthResiduals.get(id) ?? Infinity))
      : Infinity,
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
 * 合并相邻几乎相同的站定段（R-04 / R-11），在 maxFormations 截断与生成过渡之前执行。
 * 统一装配函数（identityAnalysis assembleFormationRunStages）在 buildAutoFormationAnalysisRun 之后紧接着调用。
 */
export function mergeSimilarNeighbours(
  run: AutoFormationAnalysisRun,
  frames: NativePoseFrameDetection[],
  options: MergeSimilarNeighboursOptions,
): AutoFormationAnalysisRun {
  if (run.segments.length === 0) return run;

  const context = mergeContextOf(frames, run.segments);
  const { sortedFrames } = context;

  const motionAt = (timestamp: number): FrameMotion | undefined => {
    const frame = nearestPoseFrame(sortedFrames, timestamp);
    return frame && options.motion.get(frame.timestamp);
  };
  const calmnessAt = (timestamp: number): number => motionAt(timestamp)?.calmness ?? Infinity;
  const heightChangeRateAt = (timestamp: number): number => motionAt(timestamp)?.heightChangeRate ?? 0;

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
    const analysis = neighbourMergeAnalysis(x, y, context);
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

  const formationTransitions = buildFormationTransitions(segments).filter((_transition, index) =>
    validTransitionKeys.has(`${limited[index].lastOldFormationId}->${limited[index + 1].firstOldFormationId}`),
  );

  return {
    ...run,
    segments,
    formations: formationsOfSegments(segments),
    formationTransitions,
  };
}
