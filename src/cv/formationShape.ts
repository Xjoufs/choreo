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
import { describeRowCounts, matchTemplate, snapToTemplate, templateInfo } from "./formationTemplates";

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
  /** 形状的中文名：一排 / 前 2 后 3 / 2-1-2 / 三角形 / …… */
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
 */
const MIDDLE_FORWARD = 0.02;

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

/** 见 MIDDLE_FORWARD：把「一排三人里明显靠前 / 靠后的中间那位」拆成单独一排（原地修改 groups，保持由近到远）。 */
function splitForwardMiddle<T extends ShapePoint>(
  groups: number[][],
  points: T[],
  xs: number[],
  depths: number[],
  options?: RegularizeRowOptions,
): void {
  const errOf = (index: number) => Math.max(options?.videoDepthError ?? 0, options?.depthError?.(points[index]) ?? 0);
  for (let row = 0; row < groups.length; row += 1) {
    const group = groups[row];
    if (group.length !== 3) continue;
    const [left, middle, right] = [...group].sort((a, b) => xs[a] - xs[b]);
    const ahead = Math.min(depths[middle] - depths[left], depths[middle] - depths[right]);
    const behind = Math.min(depths[left] - depths[middle], depths[right] - depths[middle]);
    const middleErr = Math.max(
      Math.hypot(errOf(middle), errOf(left)),
      Math.hypot(errOf(middle), errOf(right)),
    );
    const limit = Math.max(MIDDLE_FORWARD, 2.5 * middleErr);
    if (ahead >= limit) groups.splice(row, 1, [middle], [left, right]);
    else if (behind >= limit) groups.splice(row, 1, [left, right], [middle]);
    else continue;
    row += 1;
  }
}

/**
 * 按实际距离分排的门限（人高为单位）：前后差至少 0.3 个人高（约半步）才另起一排，并且至少是最大间隔的 0.55 倍。
 * 只在画面门限（RELATIVE_ROW_GAP）把所有人归成一排时才用：机位低而远时，前后差半步在画面里不到人高的 3.5%。
 * 0.3 没有用真实视频标定过（2026-11-22 定，依据是合成画面和一张真机截图的估算）。
 */
export const GROUND_ROW_GAP = { min: 0.3, ratio: 0.55 };

function splitRelativeDepthRows<T extends ShapePoint>(
  points: T[],
  depths: number[],
  options?: RegularizeRowOptions,
): { groups: number[][]; suppressedByError: boolean } {
  if (!options || (!options.depthError && !options.videoDepthError && !options.boxHeight && !options.isOverlapped)) {
    return { groups: splitIntoRows(depths, RELATIVE_ROW_GAP), suppressedByError: false };
  }
  const order = depths.map((_, index) => index).sort((a, b) => depths[b] - depths[a]);
  const gaps = order.slice(1).map((index, rank) => depths[order[rank]] - depths[index]);
  const baseThreshold = Math.max(RELATIVE_ROW_GAP.min, RELATIVE_ROW_GAP.ratio * Math.max(0, ...gaps));
  const videoFloor = options.videoDepthError ?? 0;
  const groups: number[][] = [[order[0]]];
  let suppressedByError = false;
  for (let rank = 1; rank < order.length; rank += 1) {
    const aIdx = order[rank - 1];
    const bIdx = order[rank];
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
    const threshold = Math.max(baseThreshold, mult * pairErr);
    if (gaps[rank - 1] >= threshold) {
      groups.push([]);
    } else if (gaps[rank - 1] >= baseThreshold) {
      suppressedByError = true;
    }
    groups[groups.length - 1].push(bIdx);
  }
  return { groups, suppressedByError };
}

function splitRowGroups<T extends ShapePoint>(
  points: T[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): number[][] {
  const n = points.length;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const depths = relativeDepth ? points.map(relativeDepth) : [];
  const byRelativeDepth = depths.length === n && depths.every((depth) => typeof depth === "number" && Number.isFinite(depth));
  let groups: number[][];
  let suppressedByError = false;
  if (byRelativeDepth) {
    const res = splitRelativeDepthRows(points, depths as number[], options);
    groups = res.groups;
    suppressedByError = res.suppressedByError;
    splitForwardMiddle(groups, points, xs, depths as number[], options);
  } else {
    groups = splitIntoRows(ys);
  }
  if (byRelativeDepth && groups.length === 1 && groundDepth) {
    const ground = points.map(groundDepth);
    if (ground.every((depth) => typeof depth === "number" && Number.isFinite(depth))) {
      const gVals = ground as number[];
      const split = splitIntoRows(gVals, GROUND_ROW_GAP);
      // 误差门限刚把真实像素差压成一排时（非低远机位），只有实际地面纵深也显著大于 0.3 人高且没有重度重叠时才允许 groundDepth 重拆。
      const hasOverlapped = Boolean(options?.isOverlapped && points.some((p) => options.isOverlapped!(p)));
      if (split.length > 1 && !(suppressedByError && hasOverlapped)) {
        groups.splice(0, groups.length, ...split);
      }
    }
  }
  return groups;
}

/** 计算一组站位的分排人数结构（从近到远），供归整与相邻合并第 5 道锁（R-11）共用。 */
function rowGroupsOf<T extends ShapePoint>(
  points: T[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): number[][] {
  if (points.length === 0) return [];
  const groups = splitRowGroups(points, relativeDepth, groundDepth, options);
  if (groups.length === 1 && options && (options.depthError || options.isOverlapped)) {
    const ys = points.map((point) => point.y);
    const meanY = mean(ys);
    const residuals = ys.map((y) => y - meanY);
    if (rmsOf(residuals) > ROW_RESIDUAL_RMS_LIMIT || Math.max(...residuals.map(Math.abs)) > ROW_RESIDUAL_MAX_LIMIT) {
      const relaxed = splitRowGroups(points, relativeDepth, groundDepth, {
        videoDepthError: options.videoDepthError,
        boxHeight: options.boxHeight,
      });
      if (relaxed.length > 1) return relaxed;
    }
  }
  return groups;
}

/** 计算一组站位的分排人数结构（从近到远），供归整与相邻合并第 5 道锁（R-11）共用。 */
export function rowStructureOf<T extends ShapePoint>(
  points: T[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): number[] {
  return rowGroupsOf(points, relativeDepth, groundDepth, options).map((group) => group.length);
}

/**
 * 分排器给模板的先验：只用位置可靠的人分排（旧位置会凭空多出一排），位置不可靠的人放进前后最近的一排。
 * 可靠的人不足 2 个时不给先验。
 */
function primaryRowsOf<T extends ShapePoint>(
  points: T[],
  weights: number[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): number[] | null {
  const sure = points.filter((_, i) => weights[i] >= 0.5);
  if (sure.length === points.length) return rowStructureOf(points, relativeDepth, groundDepth, options);
  if (sure.length < 2) return null;
  const groups = rowGroupsOf(sure, relativeDepth, groundDepth, options);
  const centres = groups.map((group) => mean(group.map((index) => sure[index].y)));
  const counts = groups.map((group) => group.length);
  points.forEach((point, i) => {
    if (weights[i] >= 0.5) return;
    let best = 0;
    centres.forEach((centre, row) => { if (Math.abs(centre - point.y) < Math.abs(centres[best] - point.y)) best = row; });
    counts[best] += 1;
  });
  return counts;
}

function free<T extends ShapePoint>(points: T[], templateId = "free"): RegularizedFormation<T> {
  return { shape: "free", rows: [], label: "自由队形", points, templateId, confident: false };
}

/** 位置不可靠（丢失 / 整段兜底）的人的配准权重：只占一个槽位，几乎不影响判形状。 */
export const UNCERTAIN_WEIGHT = 0.25;

export interface RegularizeOptions extends RegularizeRowOptions {
  /** 每个人的配准权重（0..1，覆盖 uncertain 的缺省 0.25 / 1）：被挡、蹲下降权。 */
  weight?: (point: ShapePoint) => number | undefined;
  /** 有手动舞台校准（前后比例可信）。 */
  calibrated?: boolean;
}

/** 门槛附近另一种分法：按 0.75 / 1.35 倍门槛再分一次（前后位置用按人高归一的深度，没有就用舞台 y）。 */
function rowVariantsOf<T extends ShapePoint>(points: T[], relativeDepth?: (point: T) => number | undefined): number[][] {
  const depths = relativeDepth ? points.map(relativeDepth) : [];
  const byDepth = depths.length === points.length && depths.every((d) => typeof d === "number" && Number.isFinite(d));
  const values = byDepth ? (depths as number[]) : points.map((point) => point.y);
  const base = byDepth ? RELATIVE_ROW_GAP : { min: ROW_GAP_MIN, ratio: ROW_GAP_RATIO };
  return [0.75, 1.35].map((k) => splitIntoRows(values, { min: base.min * k, ratio: base.ratio * k }).map((row) => row.length));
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

function matchingPoints<T extends ShapePoint>(points: T[], weights: number[], relativeDepth?: (point: T) => number | undefined): Array<{ x: number; y: number }> {
  if (!relativeDepth) return points;
  const depths = points.map((point) => {
    const value = relativeDepth(point);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  });
  const known = points.map((_, i) => i).filter((i) => depths[i] !== undefined && weights[i] >= 0.5);
  if (known.length < 2 || known.length < points.filter((_, i) => weights[i] >= 0.5).length) return points;
  const ys = known.map((i) => points[i].y);
  const ds = known.map((i) => depths[i] as number);
  const my = mean(ys);
  const md = mean(ds);
  let vyy = 0; let vyd = 0;
  ys.forEach((y, k) => { vyy += (y - my) ** 2; vyd += (y - my) * (ds[k] - md); });
  const slope = vyy > 1e-9 ? vyd / vyy : 0;
  return points.map((point, i) => {
    const depth = depths[i] !== undefined && (weights[i] >= 0.5 || known.length >= 2) ? depths[i]! : md + slope * (point.y - my);
    return { x: point.x, y: my + (depth - md) * DEPTH_TO_STAGE };
  });
}

/**
 * 吸附到标准队形模板。uncertain 给了时：位置不可靠的人（靠上一次位置顶上的）权重低，只占一个槽位。
 * relativeDepth / groundDepth / options 给分排器用（排结构作为模板的先验）。
 */
export function regularizeFormation<T extends ShapePoint>(
  points: T[],
  uncertain?: (point: T) => boolean,
  /** 每个人按人高归一的前后位置（越大越近）；每个人都给了时用它分排，否则用舞台坐标。 */
  relativeDepth?: (point: T) => number | undefined,
  /** 每个人离镜头的实际远近（人高为单位，越大越近，见 groundPlane.ts）；画面门限分不出排时用它再分一次。 */
  groundDepth?: (point: T) => number | undefined,
  /** 可选误差 / 稳态框高 / 重叠降权 / 权重配置。 */
  options?: RegularizeOptions,
): RegularizedFormation<T> {
  if (points.length < 2 || points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
    return free(points);
  }
  const weights = points.map((point) => {
    const given = options?.weight?.(point);
    if (typeof given === "number" && Number.isFinite(given)) return given;
    return uncertain?.(point) ? UNCERTAIN_WEIGHT : 1;
  });
  const primary = primaryRowsOf(points, weights, relativeDepth, groundDepth, options);
  const variants = rowVariantsOf(points, relativeDepth).filter((rows) => rows.join("-") !== primary?.join("-"));
  const matched = matchingPoints(points, weights, relativeDepth);
  const byDepth = matched !== points;
  const match = matchTemplate(matched, {
    weights,
    calibrated: options?.calibrated === true,
    rowPriors: primary ? [primary] : [],
    rowVariants: variants,
    ...(byDepth ? { sameRowDepthLimit: SAME_ROW_DEPTH_LIMIT } : {}),
  });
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
  row: "一排", column: "一列", diagonal: "斜线", triangle: "三角形", v: "V 字形", "inverted-v": "倒 V 字形",
  grid: "方阵", diamond: "菱形", arc: "弧形", circle: "圆形", free: "自由队形",
};
const NAME_SHAPE_SEPARATOR = " · ";

/** 队形名里 " · " 后面自动写上的形状名（按模板编号，旧项目没有编号时按 shape / shapeRows）。 */
export function shapeLabelOf(formation: Pick<Formation, "shape" | "shapeRows" | "templateId">): string | undefined {
  const fromTemplate = formation.templateId ? templateInfo(formation.templateId)?.label : undefined;
  if (fromTemplate) return fromTemplate;
  if (formation.shape === "rows") return describeRows(formation.shapeRows ?? []);
  return formation.shape ? SHAPE_LABELS[formation.shape] : undefined;
}

/**
 * 站位变了以后，让识别出来的队形的形状信息跟上：重算 shape / shapeRows，
 * 名字还是「队形 3 · 2-1-2」这种自动格式时只换 " · " 后面的部分。
 * 没有形状信息的（手动建的）队形、后缀已被用户改掉的名字都不动。
 */
export function withShapeOfDancers(formation: Formation, dancers: FormationDancer[]): Formation {
  const next = { ...formation, dancers, isManuallyEdited: true };
  if (formation.shape === undefined) return next;
  // 手动改过的站位只认形状、改名字，不吸附（位置是用户摆的）。
  const fitted = regularizeFormation(dancers);
  const previousLabel = shapeLabelOf(formation);
  const candidates = new Set([previousLabel, formation.shape === "rows" ? describeRows(formation.shapeRows ?? []) : undefined]);
  const separator = formation.name.lastIndexOf(NAME_SHAPE_SEPARATOR);
  const automaticName = separator >= 0 &&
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
