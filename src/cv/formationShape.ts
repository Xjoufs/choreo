/**
 * 队形归整：把识别出来的站位吸附到标准队形模板上（formationTemplates.ts），一排就是一排，前 3 后 2 就是对称、等距、
 * 后排正好在前排空隙的前 3 后 2，并居中到舞台正中（主人 2026-11-30 拍板）。
 *
 * 做法：
 *   1. 分排器（本文件的 splitRowGroups / rowStructureOf：按人高归一的前后位置、站定误差、遮挡、地面纵深）先给出排结构；
 *      门槛附近另一种分法（分开 / 合并）也给出来；
 *   2. 模板引擎对所有候选模板做一一配对、算偏差 + 复杂度，排结构与分排器一致的加分；位置不可靠的人（丢失、整段兜底）
 *      权重低（只占一个槽位，不再因为有把握的人少就整段放弃）；左右 / 前后顺序不能翻转；
 *   3. 像 → 位置换成模板槽位；最好的模板仍不像 → 自由队形，位置不动，confident = false（上层标「形状待确认」）。
 * 只动位置，不动谁是几号。坐标是舞台坐标 0..100，y 越大越靠前（离镜头越近）。
 *
 * 分排门限：间隔 ≥ max(6.5, 0.6 × 最大间隔) 才算两排。这两个数是对着 2026-11-11 真机第二段视频里
 * 用户亲口给的 5 个队形（45 秒前 2 后 3、49 秒前 3 后 2、94 / 138 / 149 秒 2-1-2）定的，样本只有这 5 个。
 */

import type { Formation, FormationDancer, FormationShape } from "../types/formation";
import { ADDED_FORMATION_NAME } from "../utils/addFormation";
import {
  describeRowCounts, LEGACY_TWO_ONE_TWO_LABEL, matchTemplate, snapToTemplate, templateInfo, TWO_ONE_TWO_LABEL,
} from "./formationTemplates";

export type { FormationShape } from "../types/formation";

export interface ShapePoint {
  id: number;
  x: number;
  y: number;
  trackingState?: FormationDancer["trackingState"];
}

export interface RegularizedFormation<T extends ShapePoint> {
  shape: FormationShape;
  /** 每排人数，从离镜头近的一排数起；如 [2, 1, 2]。 */
  rows: number[];
  /** 形状的中文名：一排 / 前 2 后 3 / 2-1-2（前后错开）/ 三角形 / …… */
  label: string;
  points: T[];
  /** 命中的模板编号（判不出时 "free"）。 */
  templateId: string;
  /** false：最好的模板也不像（或人数 / 坐标无效），points 是原样，上层标「形状待确认」。 */
  confident: boolean;
}

export interface RegularizeRowOptions {
  /** 每位舞者的站定脚点前后测量误差（按人高归一，派活单 D1.2）。 */
  depthError?: (point: ShapePoint) => number | undefined;
  /** 视频级站定脚点前后测量误差基准（用于单排残差超限时的回退复核）。 */
  videoDepthError?: number;
  /** 每位舞者的稳态低分位框高（像素，仅作辅助信号，不单独分排，派活单 D1.1）。 */
  boxHeight?: (point: ShapePoint) => number | undefined;
  /** 在站位窗口内与前景框交叠 > 0.25 的舞者（前后判断降权，派活单 D1.3）。 */
  isOverlapped?: (point: ShapePoint) => boolean;
}

/**
 * 派活单 D1.2：按站定脚点测量误差缩放分排门槛的倍数 k（threshold = max(现有门槛, k × σ_pair)）。
 * 标定（contemporary-piece.dance）：安静站定舞者 σ ≈ 0.0045–0.0064，3.5 × √2 × σ ≈ 0.022–0.032 < 0.035
 * 保持静态门槛，不压扁真多排（f09/f10/f14/f21/groundPlane 均保留）；弓步/重叠抖动大的 f06（σ=0.016–0.051）
 * 与 f18（σ=0.017–0.031）门槛升至 0.06–0.15，不再被误拆成多排。
 */
export const ROW_ERROR_K = 3.5;
/** 站位窗口内被前景框交叠（> 0.25）的舞者在分排判断中的降权系数（派活单 D1.3）。 */
export const OVERLAP_THRESHOLD_MULT = 1.25;
/** 稳态框高与脚点前后顺序不一致时，提高分排门槛的倍率（派活单 D1.1，框高仅作辅助）。 */
export const HEIGHT_DISAGREE_MULT = 1.5;

/** 相邻两人的前后间隔至少这么大才可能另起一排。 */
const ROW_GAP_MIN = 6.5;
/** 并且至少是这个队形里最大间隔的这么多倍（小间隔在大间隔面前不算分排）。 */
const ROW_GAP_RATIO = 0.6;
/**
 * 分排后的同排前后残差上限（舞台坐标 0..100，R-12）：rowStructureOf 判断「一排」是不是被误差门槛压扁时用。
 * 标定：5 个真机真值（USER_TRUTH）中最大为 45 秒的 RMS 2.61 / 单人最大 3.67。
 */
export const ROW_RESIDUAL_RMS_LIMIT = 5.5;
export const ROW_RESIDUAL_MAX_LIMIT = 8.5;

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const rmsOf = (residuals: number[]) => Math.sqrt(mean(residuals.map((value) => value * value)));

/**
 * 一排三个人里，站在中间（按左右）的那位比两边的人都靠前（或都靠后）至少这么多（按人高归一），
 * 就把他单独算一排：2-1-2 里中间那个人常常只比后排靠前一点点。
 * 来自 2026-11-12 真机视频的队形 4（0.026 / 0.036）；第二段视频 45 秒靠前的是边上的人，不受影响。
 * 合成方案第 3 步（2026-12-02）：随本段相邻主排间距按 MIDDLE_FORWARD_ROW_GAP_RATIO 缩放，
 * 并通过 ±ROW_HYSTERESIS 迟滞让「拆 / 不拆」共同交给模板配准决定，避免大排距下轻微前后脚被误拆。
 * 返工后（2026-12-02）2-1-2 要中间明显突出：2026-11-12 队形 4 那种只略靠前（约排距的 24%）的按前 2 后 3 认，见 tests/formationShape.test.ts。
 */
export const MIDDLE_FORWARD = 0.02;
/**
 * 中间一人单独成排的最小偏移与相邻主排总间距之比（参考间距按该排左右外侧两人均值到相邻排均值算，
 * 避免中间人自身偏移压小参考间距）：≥ 0.45 才算明显突出（2-1-2），略靠前（25%–33%）仍保持两排。
 */
export const MIDDLE_FORWARD_ROW_GAP_RATIO = 0.45;
/** 分排迟滞带：间隔落在门槛 ±40% 以内时标为「排位模糊」，两种分法共同交给模板配准决定。 */
export const ROW_HYSTERESIS = 0.4;
/** 主分排已能确有把握吸附时，迟滞备选只有在 RMS 至少再降这么多时才允许替换原结果（避免把原本对的两排换坏）。 */
export const HYSTERESIS_SWITCH_RMS_MARGIN = 0.04;
/** 一次最多展开的模糊间隔数（按离门槛最近排序），避免多处模糊时组合爆炸抬高散点误吸。 */
const MAX_HYSTERESIS_GAPS = 2;

/**
 * 按人高归一的前后位置（人框底边的像素纵坐标 ÷ 人框高度的中位数）分排时用的门限。
 * 这个量不依赖舞台校准。间隔 ≥ max(0.035, 0.55 × 最大间隔) 才另起一排——在三段真机视频的 10 个已知队形上
 * 都分对（第二段 45 / 49 / 138 / 149 / 166 / 183 秒，Ditto 18 / 27 / 42 / 53 秒），其中最紧的两处只差 0.003。
 */
export const RELATIVE_ROW_GAP = { min: 0.035, ratio: 0.55 };

/** 按前后位置分排；返回每排的下标，从近（值大）到远。 */
export function splitIntoRows(ys: number[], gap: { min: number; ratio: number } = { min: ROW_GAP_MIN, ratio: ROW_GAP_RATIO }): number[][] {
  const order = ys.map((_, index) => index).sort((a, b) => ys[b] - ys[a]);
  const gaps = order.slice(1).map((index, rank) => ys[order[rank]] - ys[index]);
  const threshold = Math.max(gap.min, gap.ratio * Math.max(0, ...gaps));
  const rows: number[][] = [[order[0]]];
  for (let rank = 1; rank < order.length; rank += 1) {
    if (gaps[rank - 1] >= threshold) rows.push([]);
    rows[rows.length - 1].push(order[rank]);
  }
  return rows;
}

export function describeRows(rows: number[]): string {
  return describeRowCounts(rows);
}

/**
 * 按实际距离分排的门限（人高为单位）：前后差至少 0.3 个人高（约半步）才另起一排，并且至少是最大间隔的 0.55 倍。
 * 只在画面门限（RELATIVE_ROW_GAP）把所有人归成一排时才用：机位低而远时，前后差半步在画面里不到人高的 3.5%。
 * 0.3 没有用真实视频标定过（2026-11-22 定，依据是合成画面和一张真机截图的估算）。
 */
export const GROUND_ROW_GAP = { min: 0.3, ratio: 0.55 };

export interface RowCandidate {
  groups: number[][];
  counts: number[];
  isPrimary: boolean;
}

export interface RowSplitResult {
  candidates: RowCandidate[];
  /** 存在落入 ±ROW_HYSTERESIS 迟滞带或被误差门限压制的分排边界。 */
  ambiguous: boolean;
  /** 排位模糊的舞者编号（落在模糊间隔两侧，或处于中间突出迟滞带内的中间舞者）。 */
  ambiguousIds: Set<number>;
}

/**
 * 含迟滞带的分排器：
 * 1. 先按主门槛（RELATIVE_ROW_GAP + 测量误差 / 交叠 / 框高不一致，或无相对深度时按舞台 y 的 ROW_GAP）分出主排结构；
 * 2. 落在门槛 ±ROW_HYSTERESIS 以内、或虽超过基础门槛但被误差门限压制的边界标为「排位模糊」，展开分 / 合两种候选；
 * 3. 三人排里中间突出（splitForwardMiddle）门槛按 max(MIDDLE_FORWARD, MIDDLE_FORWARD_ROW_GAP_RATIO × 主排间距, errMult × middleErr)
 *    计算，落在 ±ROW_HYSTERESIS 以内同样同时输出拆 / 不拆两种候选；
 * 4. 主结构压成一排时沿用 groundDepth 与单排舞台 y 残差回退复核。
 */
function splitRowCandidatesCore<T extends ShapePoint>(
  points: T[],
  xs: number[],
  ys: number[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): RowSplitResult {
  const n = points.length;
  if (n === 0) return { candidates: [], ambiguous: false, ambiguousIds: new Set() };
  const relVals = relativeDepth ? points.map(relativeDepth) : [];
  const byRelativeDepth = relVals.length === n && relVals.every((depth) => typeof depth === "number" && Number.isFinite(depth));
  const depths = byRelativeDepth ? (relVals as number[]) : ys;
  const gapSpec = byRelativeDepth ? RELATIVE_ROW_GAP : { min: ROW_GAP_MIN, ratio: ROW_GAP_RATIO };

  const order = depths.map((_, index) => index).sort((a, b) => depths[b] - depths[a]);
  const gaps = order.slice(1).map((index, rank) => depths[order[rank]] - depths[index]);
  const baseThreshold = Math.max(gapSpec.min, gapSpec.ratio * Math.max(0, ...gaps));
  const videoFloor = options?.videoDepthError ?? 0;
  const hasRowOpts = Boolean(
    byRelativeDepth && options && (options.depthError || options.videoDepthError || options.boxHeight || options.isOverlapped),
  );

  const thresholds = gaps.map((_, rank) => {
    const isolatesEdge = rank === 0 || rank === gaps.length - 1;
    const floor = byRelativeDepth && isolatesEdge ? Math.max(baseThreshold, 1.25 * gapSpec.min) : baseThreshold;
    if (!hasRowOpts || !options) return floor;
    const aIdx = order[rank];
    const bIdx = order[rank + 1];
    const ea = Math.max(videoFloor, options.depthError?.(points[aIdx]) ?? 0);
    const eb = Math.max(videoFloor, options.depthError?.(points[bIdx]) ?? 0);
    const pairErr = Math.hypot(ea, eb);
    let mult = ROW_ERROR_K;
    if (options.isOverlapped?.(points[aIdx]) || options.isOverlapped?.(points[bIdx])) {
      mult *= OVERLAP_THRESHOLD_MULT;
    }
    const ha = options.boxHeight?.(points[aIdx]);
    const hb = options.boxHeight?.(points[bIdx]);
    if (ha !== undefined && hb !== undefined && Number.isFinite(ha) && Number.isFinite(hb) && ha <= hb) {
      mult *= HEIGHT_DISAGREE_MULT;
    }
    return Math.max(floor, mult * pairErr);
  });

  const primaryCuts = gaps.map((gap, rank) => gap >= thresholds[rank]);
  const suppressedByError = gaps.some((gap, rank) => gap < thresholds[rank] && gap >= baseThreshold);
  const ambiguousIds = new Set<number>();
  const ambigGaps = gaps
    .map((gap, rank) => {
      const dist = Math.abs(gap - thresholds[rank]) / Math.max(1e-9, thresholds[rank]);
      const suppressed = gap < thresholds[rank] && gap >= baseThreshold;
      return { rank, dist, ambig: dist <= ROW_HYSTERESIS + 1e-9 || suppressed };
    })
    .filter((item) => item.ambig)
    .sort((a, b) => a.dist - b.dist)
    .slice(0, MAX_HYSTERESIS_GAPS)
    .map((item) => {
      ambiguousIds.add(points[order[item.rank]].id);
      ambiguousIds.add(points[order[item.rank + 1]].id);
      return item.rank;
    });

  const buildGroups = (cuts: boolean[]): number[][] => {
    const groups: number[][] = [[order[0]]];
    for (let rank = 1; rank < order.length; rank += 1) {
      if (cuts[rank - 1]) groups.push([]);
      groups[groups.length - 1].push(order[rank]);
    }
    return groups;
  };

  const cutCombos: boolean[][] = [primaryCuts];
  for (const rank of ambigGaps) {
    const extra = cutCombos.map((combo) => {
      const next = [...combo];
      next[rank] = !next[rank];
      return next;
    });
    cutCombos.push(...extra);
  }

  const errOf = (index: number) => Math.max(options?.videoDepthError ?? 0, options?.depthError?.(points[index]) ?? 0);
  const seenKeys = new Set<string>();
  const candidates: RowCandidate[] = [];
  let primaryAmbiguous = ambigGaps.length > 0;

  cutCombos.forEach((cuts, comboIdx) => {
    const baseGroups = buildGroups(cuts);
    const rowMean = baseGroups.map((group) => mean(group.map((index) => depths[index])));
    let expanded: Array<{ groups: number[][]; primary: boolean }> = [{ groups: [], primary: comboIdx === 0 }];

    for (let row = 0; row < baseGroups.length; row += 1) {
      const group = baseGroups[row];
      let splitPieces: number[][] | null = null;
      let splitIsPrimary = false;
      let isAmbigMid = false;

      if (byRelativeDepth && group.length === 3) {
        const [left, middle, right] = [...group].sort((a, b) => xs[a] - xs[b]);
        const ahead = Math.min(depths[middle] - depths[left], depths[middle] - depths[right]);
        const behind = Math.min(depths[left] - depths[middle], depths[right] - depths[middle]);
        const middleErr = Math.max(
          Math.hypot(errOf(middle), errOf(left)),
          Math.hypot(errOf(middle), errOf(right)),
        );
        let errMult = 2.5;
        if (
          options?.isOverlapped &&
          (options.isOverlapped(points[middle]) || options.isOverlapped(points[left]) || options.isOverlapped(points[right]))
        ) {
          errMult *= OVERLAP_THRESHOLD_MULT;
        }
        // 用本排左右外侧两人均值到相邻排均值的距离作主排间距，免得中间人自身的偏移把参考间距压小。
        const outerMean = (depths[left] + depths[right]) / 2;
        const adjGaps: number[] = [];
        if (row > 0) adjGaps.push(Math.abs(rowMean[row - 1] - outerMean));
        if (row + 1 < baseGroups.length) adjGaps.push(Math.abs(outerMean - rowMean[row + 1]));
        const mainRowGap = adjGaps.length > 0 ? Math.min(...adjGaps) : 0;
        const limit = Math.max(MIDDLE_FORWARD, MIDDLE_FORWARD_ROW_GAP_RATIO * mainRowGap, errMult * middleErr);
        const offset = Math.max(ahead, behind);
        const pieces = ahead >= behind ? [[middle], [left, right]] : [[left, right], [middle]];
        if (offset >= limit) {
          splitPieces = pieces;
          splitIsPrimary = true;
          if (offset <= limit * (1 + ROW_HYSTERESIS) + 1e-9) {
            isAmbigMid = true;
            if (comboIdx === 0) ambiguousIds.add(points[middle].id);
          }
        } else if (offset > 0 && offset >= limit * (1 - ROW_HYSTERESIS) - 1e-9) {
          splitPieces = pieces;
          splitIsPrimary = false;
          isAmbigMid = true;
          if (comboIdx === 0) ambiguousIds.add(points[middle].id);
        }
      }

      if (comboIdx === 0 && isAmbigMid) primaryAmbiguous = true;
      const next: Array<{ groups: number[][]; primary: boolean }> = [];
      for (const state of expanded) {
        if (splitPieces && splitIsPrimary) {
          next.push({ groups: [...state.groups, ...splitPieces], primary: state.primary });
          if (isAmbigMid) next.push({ groups: [...state.groups, group], primary: false });
        } else if (splitPieces && !splitIsPrimary) {
          next.push({ groups: [...state.groups, group], primary: state.primary });
          next.push({ groups: [...state.groups, ...splitPieces], primary: false });
        } else {
          next.push({ groups: [...state.groups, group], primary: state.primary });
        }
      }
      expanded = next;
    }

    for (const state of expanded) {
      const counts = state.groups.map((group) => group.length);
      const key = counts.join("-");
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        candidates.push({ groups: state.groups, counts, isPrimary: state.primary });
      }
    }
  });

  const primary = candidates[0];
  if (byRelativeDepth && primary && primary.groups.length === 1 && groundDepth) {
    const ground = points.map(groundDepth);
    if (ground.every((depth) => typeof depth === "number" && Number.isFinite(depth))) {
      const gVals = ground as number[];
      const split = splitIntoRows(gVals, GROUND_ROW_GAP);
      // 误差门限刚把真实像素差压成一排时（非低远机位），只有实际地面纵深也显著大于 0.3 人高且没有重度重叠时才允许 groundDepth 重拆。
      const hasOverlapped = Boolean(options?.isOverlapped && points.some((p) => options.isOverlapped!(p)));
      if (split.length > 1 && !(suppressedByError && hasOverlapped)) {
        const counts = split.map((group) => group.length);
        const key = counts.join("-");
        primary.isPrimary = false;
        const existing = candidates.find((candidate) => candidate.counts.join("-") === key);
        if (existing) {
          existing.isPrimary = true;
        } else {
          seenKeys.add(key);
          candidates.unshift({ groups: split, counts, isPrimary: true });
        }
      }
    }
  }

  return { candidates, ambiguous: primaryAmbiguous, ambiguousIds };
}

/** 计算含迟滞带的分排候选结构（含主结构、备选结构与排位模糊舞者集合）。 */
export function rowCandidatesOf<T extends ShapePoint>(
  points: T[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
  coords?: ReadonlyArray<{ x: number; y: number }>,
): RowSplitResult {
  if (points.length === 0) return { candidates: [], ambiguous: false, ambiguousIds: new Set() };
  const xs = coords ? coords.map((point) => point.x) : points.map((point) => point.x);
  const ys = coords ? coords.map((point) => point.y) : points.map((point) => point.y);
  let result = splitRowCandidatesCore(points, xs, ys, relativeDepth, groundDepth, options);
  const primary = result.candidates.find((candidate) => candidate.isPrimary);
  if (primary && primary.groups.length === 1 && options && (options.depthError || options.isOverlapped)) {
    const meanY = mean(ys);
    const residuals = ys.map((y) => y - meanY);
    if (rmsOf(residuals) > ROW_RESIDUAL_RMS_LIMIT || Math.max(...residuals.map(Math.abs)) > ROW_RESIDUAL_MAX_LIMIT) {
      const relaxed = splitRowCandidatesCore(points, xs, ys, relativeDepth, groundDepth, {
        videoDepthError: options.videoDepthError,
        boxHeight: options.boxHeight,
      });
      const relaxedPrimary = relaxed.candidates.find((candidate) => candidate.isPrimary);
      if (relaxedPrimary && relaxedPrimary.groups.length > 1) result = relaxed;
    }
  }
  return result;
}

/** 计算一组站位的主分排人数结构（从近到远），供归整与相邻合并第 5 道锁（R-11）共用。 */
export function rowStructureOf<T extends ShapePoint>(
  points: T[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): number[] {
  const { candidates } = rowCandidatesOf(points, relativeDepth, groundDepth, options);
  const primary = candidates.find((candidate) => candidate.isPrimary) ?? candidates[0];
  return primary ? primary.counts : [];
}

interface MappedRowPriors {
  primary: number[] | null;
  variants: number[][];
  all: number[][];
  ambiguous: boolean;
  /**
   * B1：分排器分出来的排（每排是 points 的下标，只含位置可靠的人，从前排数起）：主结构是多排时取主结构，
   * 否则取第一个多排的备选；都是一排时为空。用来量本段实测排距。
   */
  measuredRows: number[][];
}

/**
 * 分排器给模板的先验与迟滞候选：只用位置可靠的人分排（旧位置会凭空多出一排），位置不可靠的人放进前后最近的一排。
 * 可靠的人不足 2 个时不给先验。
 */
function mappedRowCandidatesOf<T extends ShapePoint>(
  points: T[],
  coords: ReadonlyArray<{ x: number; y: number }>,
  weights: number[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): MappedRowPriors {
  const sureIdx = points.map((_, i) => i).filter((i) => weights[i] >= 0.5);
  if (sureIdx.length < 2) return { primary: null, variants: [], all: [], ambiguous: false, measuredRows: [] };
  const surePoints = sureIdx.map((i) => points[i]);
  const sureCoords = sureIdx.map((i) => coords[i]);
  const { candidates, ambiguous } = rowCandidatesOf(surePoints, relativeDepth, groundDepth, options, sureCoords);
  if (candidates.length === 0) return { primary: null, variants: [], all: [], ambiguous: false, measuredRows: [] };
  const primaryCandidate = candidates.find((candidate) => candidate.isPrimary) ?? candidates[0];
  const multiRow = primaryCandidate.groups.length >= 2 ? primaryCandidate
    : candidates.find((candidate) => candidate.groups.length >= 2);
  const measuredRows = multiRow ? multiRow.groups.map((group) => group.map((index) => sureIdx[index])) : [];

  const seen = new Set<string>();
  const mapped: Array<{ counts: number[]; isPrimary: boolean }> = [];
  for (const candidate of candidates) {
    let counts = candidate.counts;
    if (sureIdx.length < points.length) {
      const centres = candidate.groups.map((group) => mean(group.map((index) => sureCoords[index].y)));
      counts = [...candidate.counts];
      points.forEach((_, i) => {
        if (weights[i] >= 0.5) return;
        let best = 0;
        centres.forEach((centre, row) => {
          if (Math.abs(centre - coords[i].y) < Math.abs(centres[best] - coords[i].y)) best = row;
        });
        counts[best] += 1;
      });
    }
    const key = counts.join("-");
    if (!seen.has(key)) {
      seen.add(key);
      mapped.push({ counts, isPrimary: candidate.isPrimary });
    } else if (candidate.isPrimary) {
      const existing = mapped.find((item) => item.counts.join("-") === key);
      if (existing) existing.isPrimary = true;
    }
  }

  const primary = (mapped.find((item) => item.isPrimary) ?? mapped[0])?.counts ?? null;
  const primaryKey = primary?.join("-");
  const variants = mapped.filter((item) => item.counts.join("-") !== primaryKey).map((item) => item.counts);
  return {
    primary,
    variants,
    all: mapped.map((item) => item.counts),
    ambiguous,
    measuredRows,
  };
}

/**
 * B1：本段实测排距（配准坐标的前后格）：分排器分出的各排前后位置均值，首排到末排的距离 ÷（排数 − 1）。分不出多排时为 0。
 */
export function measuredRowGap(rows: number[][], ys: ReadonlyArray<number>): number {
  if (rows.length < 2) return 0;
  const means = rows.map((group) => mean(group.map((index) => ys[index])));
  return Math.abs(means[0] - means[means.length - 1]) / (rows.length - 1);
}

/** B1：同排前后差硬拒的门槛 = max(SAME_ROW_DEPTH_LIMIT, SAME_ROW_DEPTH_GAP_SHARE × 本段实测排距)。 */
export const SAME_ROW_DEPTH_GAP_SHARE = 0.6;
export function sameRowDepthLimitFor(rowGap: number): number {
  return Math.max(SAME_ROW_DEPTH_LIMIT, SAME_ROW_DEPTH_GAP_SHARE * (Number.isFinite(rowGap) ? rowGap : 0));
}

/**
 * 派活单 C 第 3 条：V 字、倒 V、斜线、弧线的最小纵深。有把握的人（权重 ≥ 0.5，至少 3 个）满足下面两条就算「前后几乎没有纵深」，
 * 这几种形状不要（matchTemplate flatDepth）：
 * 1. 舞台坐标（地面估计 / 手动标定，左右前后同一个来源）前后跨度 ÷ 左右跨度 < FLAT_DEPTH_RATIO。0.25 是模板自己允许的最扁：
 *    V 字两翼 45°（前后 ÷ 左右 = 0.5）、弧线张角 160°（≈ 0.42），乘没有校准时的纵横比下限 0.55，分别约 0.28 / 0.23；
 * 2. 实际纵深也小：有地面远近（groundDepth，人高为单位）时跨度 < FLAT_GROUND_DEPTH（0.6 人高，约 1 米）；没有时按人高归一的
 *    像素深度跨度 < FLAT_REL_DEPTH（分排门槛 0.035 的 2 倍）。两个都没有时只看第 1 条。
 * 第 2 条是给「人多、左右铺得很开」的真弧线 / 浅 V 留的口子：左右很宽时比值小，但前后实际差得多，就不算扁。
 * 全部视频上量过（work-c）：被判错的平排（aespa 111.7 秒斜线、tippytoes 175.4 秒 V 字、studio-07 28.9 秒斜线）比值 0.07–0.14，
 * 判对的 V / 斜线 / 弧线（illit、ITZY、studio-03/06/09/10、shootingstar）比值 ≥ 0.31。
 */
export const FLAT_DEPTH_RATIO = 0.25;
export const FLAT_GROUND_DEPTH = 0.6;
export const FLAT_REL_DEPTH = 2 * RELATIVE_ROW_GAP.min;

export function flatDepthOf<T extends ShapePoint>(
  points: T[],
  coords: ReadonlyArray<{ x: number; y: number }>,
  weights: number[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
): boolean {
  const sure = points.map((_, i) => i).filter((i) => weights[i] >= 0.5);
  if (sure.length < 3) return false;
  const spanOf = (values: number[]) => Math.max(...values) - Math.min(...values);
  const xSpan = spanOf(sure.map((i) => coords[i].x));
  const ySpan = spanOf(sure.map((i) => coords[i].y));
  if (!(xSpan > 1e-6) || ySpan / xSpan >= FLAT_DEPTH_RATIO) return false;
  const valuesOf = (depth?: (point: T) => number | undefined) => {
    if (!depth) return null;
    const values = sure.map((i) => depth(points[i]));
    return values.every((value) => typeof value === "number" && Number.isFinite(value)) ? (values as number[]) : null;
  };
  const ground = valuesOf(groundDepth);
  if (ground) return spanOf(ground) < FLAT_GROUND_DEPTH;
  const rel = valuesOf(relativeDepth);
  if (rel) return spanOf(rel) < FLAT_REL_DEPTH;
  return true;
}

function free<T extends ShapePoint>(points: T[], templateId = "free"): RegularizedFormation<T> {
  return { shape: "free", rows: [], label: "自由队形", points, templateId, confident: false };
}

/** 位置不可靠（丢失 / 整段兜底）的人的配准权重：只占一个槽位，几乎不影响判形状。 */
export const UNCERTAIN_WEIGHT = 0.25;

export interface RegularizeOptions extends RegularizeRowOptions {
  rejectColumn?: boolean;
  /** 每个人的配准权重（0..1，覆盖 uncertain 的缺省 0.25 / 1）：被挡、蹲下、交叠、框高矛盾降权。 */
  weight?: (point: ShapePoint) => number | undefined;
  /** 有手动舞台校准（前后比例可信）。 */
  calibrated?: boolean;
  /**
   * 模板配准用的不夹边舞台坐标（与 points 一一对应）：站在标定区外的人不被压成贴边一条线；
   * 存储与显示的站位仍保留原 points（夹在 0–100）。
   */
  matchPoints?: ReadonlyArray<{ x: number; y: number }>;
  /** true 时模板配准直接使用 matchPoints / points 的舞台前后坐标 y，不再按固定 DEPTH_TO_STAGE 替换 y。 */
  useStageDepth?: boolean;
  /**
   * 有手动舞台标定时的两阶段配准：
   * 1) 有人站在标定区前后沿外（原 points.y 被夹在 0 或 100）时，优先用不夹边标定舞台坐标配准；
   * 2) 否则先走按相对深度换算的配准（保留同排深度硬拒与 D1.3 交叠修补，不把原本对的两排换坏）；
   * 3) 若深度配准落到自由队形，再回退用不夹边标定舞台坐标配准（救回被 DEPTH_TO_STAGE 拉偏或趴地失真的段）。
   */
  calibratedStageFallback?: boolean;
  /**
   * 派活单 B4：不参与模板配对的人（靠旧位置顶上超过 1 秒）。先用其余人配出最好的模板，再把他放进离他旧位置最近的空槽位。
   * 至少要剩 2 个人，否则不排除。
   */
  excludeFromMatch?: (point: ShapePoint) => boolean;
  /**
   * 严格判「像不像」（派活单 A 的口径）：rms 不倾斜、不扣同排死区，同排前后差硬拒固定 SAME_ROW_DEPTH_LIMIT，不排除缺人。
   * 只给合并时挑代表段用（identityAnalysis segmentShapeOf）。
   */
  strictJudgment?: boolean;
}

/**
 * 判形状时前后位置用的「深度换算舞台格」：按人高归一的前后差 0.035（分排门槛）≈ 舞台上 6.5 格（舞台分排门槛）。
 * 每个人都有按人高归一的深度时，判形状用它（换算成舞台格）代替舞台 y：不受地面估计把前后压扁 / 拉长的影响；
 * 位置不可靠、没有深度的人按其余人的舞台 y → 深度关系推一个。
 */
export const DEPTH_TO_STAGE = ROW_GAP_MIN / RELATIVE_ROW_GAP.min;
/**
 * 按深度判形状时，两个有把握的人前后差 ≥ 12 格（按人高约 0.065，分排门槛的 1.85 倍）就不能吸进同一排：
 * 防止「前后两排换了人」的站位被摆成另一种排法、把明显靠后的人拉到前排。
 */
export const SAME_ROW_DEPTH_LIMIT = 12;

function matchingPoints<T extends ShapePoint>(
  points: T[],
  coords: ReadonlyArray<{ x: number; y: number }>,
  weights: number[],
  relativeDepth?: (point: T) => number | undefined,
  useStageDepth = false,
): { points: ReadonlyArray<{ x: number; y: number }>; byDepth: boolean } {
  if (useStageDepth || !relativeDepth) return { points: coords, byDepth: false };
  const depths = points.map((point) => {
    const value = relativeDepth(point);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  });
  const known = points.map((_, i) => i).filter((i) => depths[i] !== undefined && weights[i] >= 0.5);
  if (known.length < 2 || known.length < points.filter((_, i) => weights[i] >= 0.5).length) {
    return { points: coords, byDepth: false };
  }
  const ys = known.map((i) => coords[i].y);
  const ds = known.map((i) => depths[i] as number);
  const my = mean(ys);
  const md = mean(ds);
  let vyy = 0; let vyd = 0;
  ys.forEach((y, k) => { vyy += (y - my) ** 2; vyd += (y - my) * (ds[k] - md); });
  const slope = vyy > 1e-9 ? vyd / vyy : 0;
  return {
    points: coords.map((coord, i) => {
      const depth = depths[i] !== undefined && (weights[i] >= 0.5 || known.length >= 2) ? depths[i]! : md + slope * (coord.y - my);
      return { x: coord.x, y: my + (depth - md) * DEPTH_TO_STAGE };
    }),
    byDepth: true,
  };
}

/**
 * 有没有被「压成贴边一条线」：至少 2 个位置可靠（权重 ≥ 0.5）的人原始站位夹在同一条前 / 后边上，
 * 且不夹边坐标确实把他们还原到了舞台外。只有这时才优先用不夹边舞台坐标配准（它不查同排前后差）。
 * 只有 1 个人碰边、或碰边的是没检测到靠旧位置顶上的人，前后排信息没丢，照常按前后深度配准
 * （审查 45 必须改 1：否则单人碰边就关掉同排前后差硬拒，前 3 后 2 被一排吞掉）。
 */
export function squashedAgainstStageEdge(
  points: ReadonlyArray<{ x: number; y: number }>,
  coords: ReadonlyArray<{ x: number; y: number }>,
  weights: ReadonlyArray<number>,
): boolean {
  let back = 0;
  let front = 0;
  points.forEach((point, i) => {
    if (!(weights[i] >= 0.5)) return;
    const restored = coords[i]?.y;
    if (typeof restored !== "number") return;
    if (point.y <= 0.01 && restored < 0) back += 1;
    else if (point.y >= 99.99 && restored > 100) front += 1;
  });
  return back >= 2 || front >= 2;
}

/**
 * 吸附到标准队形模板。uncertain 给了时：位置不可靠的人（靠上一次位置顶上的）权重低，只占一个槽位。
 * relativeDepth / groundDepth / options 给分排器用：
 * - 先按主分排配准；若主分排已确有把握吸附，迟滞候选只在属于迟滞排结构且 RMS 至少低 HYSTERESIS_SWITCH_RMS_MARGIN 时才替换；
 * - 若主分排判为自由队形，再放开迟滞候选救回；仍自由且有手动标定时，回退用不夹边标定舞台坐标配准。
 */
export function regularizeFormation<T extends ShapePoint>(
  points: T[],
  uncertain?: (point: T) => boolean,
  /** 每个人按人高归一的前后位置（越大越近）；每个人都给了时用它分排，否则用舞台坐标。 */
  relativeDepth?: (point: T) => number | undefined,
  /** 每个人离镜头的实际远近（人高为单位，越大越近，见 groundPlane.ts）；画面门限分不出排时用它再分一次。 */
  groundDepth?: (point: T) => number | undefined,
  /** 可选误差 / 稳态框高 / 重叠降权 / 权重 / 不夹边配准坐标配置。 */
  options?: RegularizeOptions,
): RegularizedFormation<T> {
  if (points.length < 2 || points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
    return free(points);
  }
  const coords = options?.matchPoints && options.matchPoints.length === points.length &&
    options.matchPoints.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    ? options.matchPoints
    : points;
  const weights = points.map((point) => {
    const given = options?.weight?.(point);
    if (typeof given === "number" && Number.isFinite(given)) return given;
    return uncertain?.(point) ? UNCERTAIN_WEIGHT : 1;
  });
  const rowCands = mappedRowCandidatesOf(points, coords, weights, relativeDepth, groundDepth, options);
  const candKeys = new Set(rowCands.all.map((rows) => rows.join("-")));
  const inRowCandidates = (templateId: string) => {
    const info = templateInfo(templateId, points.length);
    return Boolean(info && candKeys.has(info.rows.join("-")));
  };

  const strict = options?.strictJudgment === true;
  const excluded = options?.excludeFromMatch && !strict
    ? points.map((point, i) => (options.excludeFromMatch!(point) ? i : -1)).filter((i) => i >= 0) : [];
  // 派活单 C 第 3 条：前后几乎没有纵深时 V 字 / 斜线 / 弧线不要（按舞台坐标和实际远近判，和配准用哪种前后坐标无关）。
  const flatDepth = flatDepthOf(points, coords, weights, relativeDepth, groundDepth);
  const matchWithHysteresis = (pts: ReadonlyArray<{ x: number; y: number }>, byDepth: boolean, rescue = false) => {
    const rowLimit = sameRowDepthLimitFor(measuredRowGap(rowCands.measuredRows, pts.map((point) => point.y)));
    const baseOpts = {
      rejectColumn: options?.rejectColumn,
      weights,
      primarySingleRow: rowCands.primary?.length === 1 && flatDepth,
      candidateDepthRescue: rescue,
      measuredGapRescue: rescue && rowLimit === SAME_ROW_DEPTH_LIMIT,
      calibrated: options?.calibrated === true,
      ...(flatDepth ? { flatDepth: true } : {}),
      // 派活单 C（过吸）：前后来自深度时，分排器没确认的排至少要隔开分排器的最小排距（深度换算格 ROW_GAP_MIN）。
      ...(byDepth ? { minRowGap: ROW_GAP_MIN } : {}),
      // B1：同排前后差硬拒的门槛按本段实测排距放大（不小于原来的 12 格）。
      ...(byDepth ? {
        sameRowDepthLimit: strict ? SAME_ROW_DEPTH_LIMIT
          : rowLimit,
      } : {}),
      ...(excluded.length > 0 ? { excluded } : {}),
      // B1：前后来自按人高归一的深度时，排结构被分排器确认的模板判像不像放宽（每排倾斜 + 同排扣半个排距）。
      ...(byDepth && !strict ? { lenientDepthJudgment: true } : {}),
    };
    const primaryMatch = matchTemplate(pts, {
      ...baseOpts,
      rowPriors: rowCands.primary ? [rowCands.primary] : [],
      rowVariants: rowCands.variants,
    });
    if (!rowCands.ambiguous || rowCands.variants.length === 0) return primaryMatch;
    // 主分排已有把握且 RMS 小于替换余量：迟滞候选的 RMS 不可能再低出一个余量，不用配第二遍（审查 45 建议 1）。
    if (primaryMatch.confident && primaryMatch.rms < HYSTERESIS_SWITCH_RMS_MARGIN) return primaryMatch;

    const allMulti = rowCands.all.every((rows) => rows.length >= 2);
    const hysteresisMatch = matchTemplate(pts, {
      ...baseOpts,
      rowPriors: allMulti ? rowCands.all : [],
      rowVariants: allMulti ? [] : rowCands.all,
      // 派活单 C 第 7 条：迟滞候选里有一排时全部候选都进了备选，备选里的多排也算排结构已确认。
      confirmVariants: true,
    });
    if (!primaryMatch.confident) {
      return hysteresisMatch.confident && inRowCandidates(hysteresisMatch.templateId)
        ? hysteresisMatch
        : primaryMatch;
    }
    if (
      hysteresisMatch.confident &&
      hysteresisMatch.templateId !== primaryMatch.templateId &&
      inRowCandidates(hysteresisMatch.templateId) &&
      hysteresisMatch.rms <= primaryMatch.rms - HYSTERESIS_SWITCH_RMS_MARGIN
    ) {
      return hysteresisMatch;
    }
    return primaryMatch;
  };

  let match;
  if (options?.useStageDepth === true) {
    match = matchWithHysteresis(coords, false);
  } else {
    const { points: depthPts, byDepth } = matchingPoints(points, coords, weights, relativeDepth, false);
    if (options?.calibratedStageFallback === true && squashedAgainstStageEdge(points, coords, weights)) {
      const stageMatch = matchWithHysteresis(coords, false);
      match = stageMatch.confident ? stageMatch : matchWithHysteresis(depthPts, byDepth);
    } else {
      match = matchWithHysteresis(depthPts, byDepth);
      if (!match.confident && options?.calibratedStageFallback === true) {
        const stageMatch = matchWithHysteresis(coords, false);
        if (stageMatch.confident) match = stageMatch;
      }
    }
  }
  if (!match.confident && !strict && !options?.useStageDepth) {
    const depth = matchingPoints(points, coords, weights, relativeDepth, false);
    if (depth.byDepth) {
      const rescued = matchWithHysteresis(depth.points, true, true);
      const sure = points.filter((_, i) => weights[i] >= 0.5);
      const noise = mean(sure.map((p) => Math.max(options?.videoDepthError ?? 0, options?.depthError?.(p) ?? 0)));
      const width = Math.max(...coords.map((p) => p.x)) - Math.min(...coords.map((p) => p.x));
      // 首尾两个测量位置各留一次脚点测深误差；换算成队形宽度占比，仍须先通过原有 RMS 和单人最大误差门限。
      const noiseBudget = 2 * noise * DEPTH_TO_STAGE / Math.max(1, width);
      if (rescued.confident && (rescued.templateId.startsWith("row-") || rescued.judgedRms <= 0.02 + noiseBudget)) match = rescued;
    }
  }
  if (!match.confident) return free(points);
  const info = templateInfo(match.templateId, points.length);
  if (!info) return free(points);
  return {
    shape: info.shape,
    rows: info.rows,
    label: info.label,
    points: snapToTemplate(points, match),
    templateId: match.templateId,
    confident: true,
  };
}

const SHAPE_LABELS: Partial<Record<FormationShape, string>> = {
  row: "一排", column: "一列", diagonal: "斜线", triangle: "三角形", v: "倒 V 字形", "inverted-v": "V 字形",
  grid: "方阵", diamond: "菱形", arc: "弧形", circle: "圆形", free: "自由队形",
};
const NAME_SHAPE_SEPARATOR = " · ";

/** 插入、移走或重建队形后只调整自动名里的序号。手写标题和关联 ID 不变。 */
export function renumberAutoNames(formations: Formation[]): Formation[] {
  return formations.map((formation, index) => {
    if (formation.nameEdited) return formation;
    const name = formation.name.replace(/^队形 \d+(?= · )/, `队形 ${index + 1}`);
    return name === formation.name ? formation : { ...formation, name };
  });
}

/** 队形名里 " · " 后面自动写上的形状名（按模板编号，旧项目没有编号时按 shape / shapeRows）。 */
export function shapeLabelOf(formation: Pick<Formation, "shape" | "shapeRows" | "templateId">): string | undefined {
  const fromTemplate = formation.templateId ? templateInfo(formation.templateId)?.label : undefined;
  if (fromTemplate) return fromTemplate;
  if (formation.shape === "rows") return describeRows(formation.shapeRows ?? []);
  return formation.shape ? SHAPE_LABELS[formation.shape] : undefined;
}

/**
 * 站位变了以后，让识别出来的队形的形状信息跟上：重算 shape / shapeRows，
 * 名字还是「队形 3 · 前 3 后 2」这种自动格式时只换 " · " 后面的部分。
 * 没有形状信息的（手动建的）队形、后缀已被用户改掉的名字都不动。
 * 审查第 2 轮 C1：2-1-2 改叫「2-1-2（前后错开）」以后，旧项目里存着的「队形 3 · 2-1-2」仍算自动名，跟着换。
 */
export function withShapeOfDancers(formation: Formation, dancers: FormationDancer[]): Formation {
  const next = { ...formation, dancers, isManuallyEdited: true };
  const unshaped = formation.shape === undefined;
  const added = unshaped && !formation.nameEdited ? ADDED_FORMATION_NAME.exec(formation.name) : null;
  if (unshaped && (!added || added[2])) return next;
  // 手动改过的站位只认形状、改名字，不吸附（位置是用户摆的）。
  const fitted = regularizeFormation(dancers);
  if (unshaped) return fitted.confident ? { ...next, shape: fitted.shape, shapeRows: fitted.rows, templateId: fitted.templateId,
    name: formation.name + NAME_SHAPE_SEPARATOR + fitted.label } : next;
  const previousLabel = shapeLabelOf(formation);
  const candidates = new Set([previousLabel, formation.shape === "rows" ? describeRows(formation.shapeRows ?? []) : undefined]);
  if (candidates.has(TWO_ONE_TWO_LABEL)) candidates.add(LEGACY_TWO_ONE_TWO_LABEL);
  const separator = formation.name.lastIndexOf(NAME_SHAPE_SEPARATOR);
  const automaticName = !formation.nameEdited && separator >= 0 &&
    candidates.has(formation.name.slice(separator + NAME_SHAPE_SEPARATOR.length));
  // 改完能认出标准队形了，「形状待确认」这条原因就不再成立（审查建议 6）。
  const reviewReasons = fitted.confident && formation.reviewReasons?.some((reason) => reason.kind === "shape")
    ? formation.reviewReasons.filter((reason) => reason.kind !== "shape") : formation.reviewReasons;
  return {
    ...next,
    ...(reviewReasons !== formation.reviewReasons ? { reviewReasons } : {}),
    shape: fitted.shape,
    shapeRows: fitted.rows,
    templateId: fitted.templateId,
    name: automaticName
      ? formation.name.slice(0, separator + NAME_SHAPE_SEPARATOR.length) + fitted.label
      : formation.name,
  };
}
