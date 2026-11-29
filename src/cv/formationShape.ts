/**
 * 队形归整：把识别出来的站位归到规则形状上——一排就是一排，2-1-2 就是 2-1-2。
 *
 * 做法：先按前后位置把人分成几排（相邻两人的前后间隔够大就另起一排），再按排数和每排人数定形状：
 *   - 1 排 → 一排；
 *   - 每排都只有 1 人，或者分出了三排以上 → 看是不是一列、斜线、V 字，都不是就是自由队形；
 *   - 3 人分成 1-2 / 2-1 → 三角形；
 *   - 其余 → "前 2 后 3""2-1-2" 这样的多排队形。
 * 归到形状后：同一排的人前后拉平；一排里左右间距本来就大致均匀的拉成等间距。只动位置，不动谁是几号。
 * 坐标是舞台坐标 0..100，y 越大越靠前（离镜头越近）。
 *
 * 分排门限：间隔 ≥ max(6.5, 0.6 × 最大间隔) 才算两排。这两个数是对着 2026-11-11 真机第二段视频里
 * 用户亲口给的 5 个队形（45 秒前 2 后 3、49 秒前 3 后 2、94 / 138 / 149 秒 2-1-2）定的，样本只有这 5 个；
 * 其中 45 秒只比门限高 0.5，换一段视频不一定成立。
 */

import type { Formation, FormationDancer } from "../types/formation";

export type FormationShape = "row" | "column" | "diagonal" | "triangle" | "v" | "inverted-v" | "rows" | "free";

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
/** 超过这么多排就不按排命名（"1-1-1-2" 没有意义），改看是不是一列、斜线、V 字。 */
const MAX_ROWS = 3;
/** 一排的中心离整个队形的中线不超过这么远，就把这一排对称地摆到中线上。 */
const CENTRE_SNAP = 10;
/**
 * 一排三个人里，站在中间（按左右）的那位比两边的人都靠前（或都靠后）至少这么多（按人高归一），
 * 就把他单独算一排：2-1-2 里中间那个人常常只比后排靠前一点点。
 * 来自 2026-11-12 真机视频的队形 4（0.026 / 0.036）；第二段视频 45 秒靠前的是边上的人，不受影响。
 */
const MIDDLE_FORWARD = 0.02;
/** 一列 / 斜线 / V 字：每个人离形状的偏差（均方根 / 单人最大）。 */
const RMS_LIMIT = 7;
const MAX_LIMIT = 12;
/**
 * 分排归整的同排前后残差上限（舞台坐标 0..100，R-12）：超限直接退回自由队形。
 * 标定：5 个真机真值（USER_TRUTH）中最大为 45 秒的 RMS 2.61 / 单人最大 3.67；
 * 49 秒确定 4 人为 1.28 / 1.99；groundPlane 低远机位（7.5m / 12m）均 < 1.5。
 */
export const ROW_RESIDUAL_RMS_LIMIT = 5.5;
export const ROW_RESIDUAL_MAX_LIMIT = 8.5;
/**
 * 分排归整后任一舞者的最大总位移上限（舞台坐标 0..100，R-12）。
 * 超限时先取消居中吸附与等距重查，仍超限则退回自由队形；5 个 USER_TRUTH 最大为 4.80（49 秒为 8.71）。
 */
export const REGULARIZE_SHIFT_LIMIT = 10;

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const range = (values: number[]) => Math.max(...values) - Math.min(...values);
const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number) => Math.min(100, Math.max(0, value));
const rmsOf = (residuals: number[]) => Math.sqrt(mean(residuals.map((value) => value * value)));

function fits(residuals: number[]): boolean {
  return rmsOf(residuals) <= RMS_LIMIT && Math.max(...residuals.map(Math.abs)) <= MAX_LIMIT;
}

/** 按顺序把一组数拉成等间距（首尾不动）；本来就差得远（偏差超过半个间距）时保持原样。 */
function evenly(values: number[]): number[] {
  if (values.length < 3) return values;
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const first = order[0].value;
  const step = (order[order.length - 1].value - first) / (order.length - 1);
  if (step <= 0) return values;
  if (order.some((item, rank) => Math.abs(item.value - (first + rank * step)) > step / 2)) return values;
  const out = [...values];
  order.forEach((item, rank) => { out[item.index] = first + rank * step; });
  return out;
}

function leastSquares(u: number[], v: number[]): { a: number; b: number } {
  const mu = mean(u);
  const mv = mean(v);
  const den = u.reduce((sum, value) => sum + (value - mu) * (value - mu), 0);
  const b = den > 1e-9 ? u.reduce((sum, value, index) => sum + (value - mu) * (v[index] - mv), 0) / den : 0;
  return { a: mv - b * mu, b };
}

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
  if (rows.length === 1) return "一排";
  if (rows.length === 2) return `前 ${rows[0]} 后 ${rows[1]}`;
  return rows.join("-");
}

function free<T extends ShapePoint>(points: T[]): RegularizedFormation<T> {
  return { shape: "free", rows: [], label: "自由队形", points };
}

/** 位置不可靠的人与别人至少隔开这么多（舞台坐标，百分之一舞台）。 */
const UNCERTAIN_SEPARATION = 7;

function withPositions<T extends ShapePoint>(points: T[], xs: number[], ys: number[]): T[] {
  return points.map((point, index) => ({ ...point, x: round2(clamp(xs[index])), y: round2(clamp(ys[index])) }));
}

/**
 * uncertain 给了时：位置不可靠的人（靠上一次位置顶上的）不参与定形状——用其余的人定，
 * 再把他们放到最近的一排上（左右位置不动）。其余的人不足 3 个时不归整。
 */
export function regularizeFormation<T extends ShapePoint>(
  points: T[],
  uncertain?: (point: T) => boolean,
  /** 每个人按人高归一的前后位置（越大越近）；每个人都给了时用它分排，否则用舞台坐标。 */
  relativeDepth?: (point: T) => number | undefined,
  /** 每个人离镜头的实际远近（人高为单位，越大越近，见 groundPlane.ts）；画面门限分不出排时用它再分一次。 */
  groundDepth?: (point: T) => number | undefined,
  /** 可选误差 / 稳态框高 / 重叠降权配置（派活单 D1）。 */
  options?: RegularizeRowOptions,
): RegularizedFormation<T> {
  if (points.length < 2 || points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
    return free(points);
  }
  const sure = uncertain ? points.filter((point) => !uncertain(point)) : points;
  if (sure.length === points.length) return fitShape(points, relativeDepth, groundDepth, options);
  if (sure.length < 3) return free(points);
  const fitted = fitShape(sure, relativeDepth, groundDepth, options);
  if (fitted.shape === "free") return free(points);
  const byId = new Map(fitted.points.map((point) => [point.id, point]));
  const place = projector(fitted.shape, fitted.points);
  const placed = points.map((point) => byId.get(point.id) ?? { ...point, ...place(point.x, point.y) });
  // 位置不可靠的人如果正好压在别人身上，往旁边挪开一个身位，免得图上少一个点。
  for (const point of placed) {
    if (byId.has(point.id)) continue;
    const blocked = (x: number) => placed.some((other) => other !== point &&
      Math.abs(other.x - x) < UNCERTAIN_SEPARATION && Math.abs(other.y - point.y) < UNCERTAIN_SEPARATION);
    if (!blocked(point.x)) continue;
    for (let step = 1; step <= 12; step += 1) {
      const options = [point.x + step * UNCERTAIN_SEPARATION, point.x - step * UNCERTAIN_SEPARATION]
        .filter((x) => x >= 5 && x <= 95 && !blocked(x));
      if (options.length > 0) {
        point.x = round2(options[0]);
        break;
      }
    }
  }
  // C-08：被标进 uncertain 的非 lost 舞者（如蹲跪独舞 / 被挡），若投影位移超过 REGULARIZE_SHIFT_LIMIT 则不强拉入排，退回自由队形。
  const rawById = new Map(points.map((point) => [point.id, point]));
  for (const point of placed) {
    if (byId.has(point.id)) continue;
    const raw = rawById.get(point.id)!;
    if (raw.trackingState !== undefined && raw.trackingState !== "lost") {
      if (Math.hypot(point.x - raw.x, point.y - raw.y) > REGULARIZE_SHIFT_LIMIT) {
        return free(points);
      }
    }
  }
  if (fitted.shape !== "row" && fitted.shape !== "rows" && fitted.shape !== "triangle") {
    return { ...fitted, points: placed };
  }
  // 多排队形：把不确定的人也算进各排人数。
  const depths = Array.from(new Set(fitted.points.map((point) => point.y))).sort((a, b) => b - a);
  const rows = depths.map((depth) => placed.filter((point) => point.y === depth).length);
  const shape: FormationShape = rows.length === 1 ? "row" : "rows";
  return { shape, rows, label: describeRows(rows), points: placed };
}

/** 把一个点放到已经定好的形状上。 */
function projector(shape: FormationShape, snapped: ShapePoint[]): (x: number, y: number) => { x: number; y: number } {
  const xs = snapped.map((point) => point.x);
  const ys = snapped.map((point) => point.y);
  if (shape === "column") return (_x, y) => ({ x: xs[0], y });
  if (shape === "diagonal") {
    if (range(xs) >= range(ys)) {
      const line = leastSquares(xs, ys);
      return (x) => ({ x, y: round2(clamp(line.a + line.b * x)) });
    }
    const line = leastSquares(ys, xs);
    return (_x, y) => ({ x: round2(clamp(line.a + line.b * y)), y });
  }
  if (shape === "v" || shape === "inverted-v") {
    const centre = (Math.max(...xs) + Math.min(...xs)) / 2;
    const wing = leastSquares(xs.map((x) => Math.abs(x - centre)), ys);
    return (x) => ({ x, y: round2(clamp(wing.a + wing.b * Math.abs(x - centre))) });
  }
  const depths = Array.from(new Set(ys));
  return (x, y) => ({ x, y: depths.reduce((best, depth) => Math.abs(depth - y) < Math.abs(best - y) ? depth : best) });
}

/**
 * 一头是 1 个人、其余每排 2 个人，而且离尖端越远两个人张得越开、尖端在每一对中间 → V 字。
 * 尖端在远处、开口朝镜头是 V 字形；尖端在近处是倒 V 字形。
 */
function wedgeOf(groups: number[][], xs: number[]): "v" | "inverted-v" | null {
  if (groups.length < 3) return null;
  const apexNear = groups[0].length === 1;
  const apexFar = groups[groups.length - 1].length === 1;
  if (apexNear === apexFar) return null;
  const ordered = apexNear ? groups : [...groups].reverse();
  if (ordered.slice(1).some((group) => group.length !== 2)) return null;
  const apex = xs[ordered[0][0]];
  let width = 0;
  for (const group of ordered.slice(1)) {
    const left = Math.min(xs[group[0]], xs[group[1]]);
    const right = Math.max(xs[group[0]], xs[group[1]]);
    if (!(left < apex && apex < right) || right - left <= width) return null;
    width = right - left;
  }
  return apexNear ? "inverted-v" : "v";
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
export function rowStructureOf<T extends ShapePoint>(
  points: T[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): number[] {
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
      if (relaxed.length > 1) return relaxed.map((group) => group.length);
    }
  }
  return groups.map((group) => group.length);
}

function fitShape<T extends ShapePoint>(
  points: T[],
  relativeDepth?: (point: T) => number | undefined,
  groundDepth?: (point: T) => number | undefined,
  options?: RegularizeRowOptions,
): RegularizedFormation<T> {
  const n = points.length;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  let groups = splitRowGroups(points, relativeDepth, groundDepth, options);
  // 误差降权把单名中间抖动舞者压成 1 排时，若 1 排残差明显超限（证明实际是多排），仅保留全片基准误差与框高复核一次。
  if (groups.length === 1 && options && (options.depthError || options.isOverlapped)) {
    const meanY = mean(ys);
    const oneRowRes = ys.map((y) => y - meanY);
    if (rmsOf(oneRowRes) > ROW_RESIDUAL_RMS_LIMIT || Math.max(...oneRowRes.map(Math.abs)) > ROW_RESIDUAL_MAX_LIMIT) {
      const relaxed = splitRowGroups(points, relativeDepth, groundDepth, {
        videoDepthError: options.videoDepthError,
        boxHeight: options.boxHeight,
      });
      if (relaxed.length > 1) groups = relaxed;
    }
  }
  const sizes = groups.map((group) => group.length);

  if (n === 2 && groups.length === 2) {
    // 两个人前后错开：左右几乎重合才算一列。
    return range(xs) <= RMS_LIMIT
      ? { shape: "column", rows: sizes, label: "一列", points: withPositions(points, xs.map(() => mean(xs)), ys) }
      : free(points);
  }
  if (groups.length < n && groups.length <= MAX_ROWS) {
    // R-12 降级第 1 步：先查同排前后残差（相对各排原始均值），超限直接退回自由队形。
    const rawRowDepths = groups.map((group) => mean(group.map((index) => ys[index])));
    const depthResiduals = groups.flatMap((group, row) => group.map((index) => ys[index] - rawRowDepths[row]));
    if (
      rmsOf(depthResiduals) > ROW_RESIDUAL_RMS_LIMIT ||
      Math.max(...depthResiduals.map(Math.abs)) > ROW_RESIDUAL_MAX_LIMIT
    ) {
      return free(points);
    }
    const maxShiftOf = (candidate: T[]) =>
      Math.max(...candidate.map((point, index) => Math.hypot(point.x - xs[index], point.y - ys[index])));

    // 至少有一排不止一个人、且不超过三排：同排拉平，排内左右大致均匀的拉成等间距。
    const outX = [...xs];
    const outY = [...ys];
    // 前后：每排取平均；三排时拉成等距。
    const rowDepths = evenly(rawRowDepths);
    // 左右：每排先按顺序排开（大致均匀的拉成等间距）；整个队形的中线取各排中心的平均。
    // 靠近中线的排对称地摆在中线两侧，明显偏在一边的排留在原处。
    const rows = groups.map((group) => {
      const members = [...group].sort((a, b) => xs[a] - xs[b]);
      const spaced = evenly(members.map((index) => xs[index]));
      return { members, spaced, centre: mean(spaced) };
    });
    const centreLine = mean(rows.map((row) => row.centre));
    rows.forEach(({ members, spaced, centre }, row) => {
      // 一排只有一个人时更可能就是站中间的那位，放宽一些。
      const limit = members.length === 1 ? CENTRE_SNAP * 1.5 : CENTRE_SNAP;
      const shift = Math.abs(centre - centreLine) <= limit ? centreLine - centre : 0;
      members.forEach((index, rank) => {
        outX[index] = spaced[rank] + shift;
        outY[index] = rowDepths[row];
      });
    });
    // 派活单 D1.4：居中吸附 / 排内拉匀不能翻转跨排左右顺序，也不能把原本隔开（≥7 格）的舞者挤到 <5 格。
    const preservesOrderAndSpacing = (candidateX: number[]) => {
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          const rawDx = xs[i] - xs[j];
          if (Math.abs(rawDx) < 3) continue;
          const newDx = candidateX[i] - candidateX[j];
          if (rawDx * newDx <= 0) return false;
          if (Math.abs(rawDx) >= 7 && Math.abs(newDx) < 5) return false;
        }
      }
      return true;
    };
    if (!preservesOrderAndSpacing(outX)) {
      const noCentreX = [...xs];
      rows.forEach(({ members, spaced }) => {
        members.forEach((index, rank) => { noCentreX[index] = spaced[rank]; });
      });
      const fallbackX = preservesOrderAndSpacing(noCentreX) ? noCentreX : xs;
      for (let i = 0; i < n; i += 1) outX[i] = fallbackX[i];
    }
    let snapped = withPositions(points, outX, outY);
    // R-12 降级第 2 步：残差合格但任一人总位移 > REGULARIZE_SHIFT_LIMIT 时，取消居中吸附与等距，仅拉平同排前后再查。
    if (maxShiftOf(snapped) > REGULARIZE_SHIFT_LIMIT) {
      const plainY = [...ys];
      groups.forEach((group, row) => {
        group.forEach((index) => { plainY[index] = rawRowDepths[row]; });
      });
      snapped = withPositions(points, xs, plainY);
      if (maxShiftOf(snapped) > REGULARIZE_SHIFT_LIMIT) return free(points);
    }
    if (groups.length === 1) return { shape: "row", rows: sizes, label: "一排", points: snapped };
    if (n === 3) return { shape: "triangle", rows: sizes, label: "三角形", points: snapped };
    const wedge = wedgeOf(groups, xs);
    if (wedge) return { shape: wedge, rows: sizes, label: wedge === "v" ? "V 字形" : "倒 V 字形", points: snapped };
    return { shape: "rows", rows: sizes, label: describeRows(sizes), points: snapped };
  }

  // 每个人都在不同的前后位置上：一列、斜线或 V 字。
  if (fits(xs.map((x) => x - mean(xs)))) {
    return { shape: "column", rows: sizes, label: "一列", points: withPositions(points, xs.map(() => mean(xs)), evenly(ys)) };
  }
  const candidates: Array<{ rms: number; result: RegularizedFormation<T> }> = [];
  const centre = (Math.max(...xs) + Math.min(...xs)) / 2;
  const offsets = xs.map((x) => Math.abs(x - centre));
  const wing = leastSquares(offsets, ys);
  const wingResiduals = ys.map((y, index) => y - (wing.a + wing.b * offsets[index]));
  if (Math.abs(wing.b) * Math.max(...offsets) >= ROW_GAP_MIN && fits(wingResiduals)) {
    const shape: FormationShape = wing.b > 0 ? "v" : "inverted-v";
    candidates.push({ rms: rmsOf(wingResiduals), result: {
      shape, rows: sizes, label: shape === "v" ? "V 字形" : "倒 V 字形",
      points: withPositions(points, xs, offsets.map((offset) => wing.a + wing.b * offset)),
    } });
  }
  if (range(xs) >= range(ys)) {
    const line = leastSquares(xs, ys);
    const residuals = ys.map((y, index) => y - (line.a + line.b * xs[index]));
    if (fits(residuals)) {
      const outX = evenly(xs);
      candidates.push({ rms: rmsOf(residuals), result: {
        shape: "diagonal", rows: sizes, label: "斜线", points: withPositions(points, outX, outX.map((x) => line.a + line.b * x)) } });
    }
  } else {
    const line = leastSquares(ys, xs);
    const residuals = xs.map((x, index) => x - (line.a + line.b * ys[index]));
    if (fits(residuals)) {
      const outY = evenly(ys);
      candidates.push({ rms: rmsOf(residuals), result: {
        shape: "diagonal", rows: sizes, label: "斜线", points: withPositions(points, outY.map((y) => line.a + line.b * y), outY) } });
    }
  }
  if (candidates.length === 0) return free(points);
  return candidates.reduce((best, item) => item.rms < best.rms ? item : best).result;
}

const SHAPE_LABELS: Partial<Record<NonNullable<Formation["shape"]>, string>> = {
  row: "一排", column: "一列", diagonal: "斜线", triangle: "三角形", v: "V 字形", "inverted-v": "倒 V 字形", free: "自由队形",
};
const NAME_SHAPE_SEPARATOR = " · ";

/**
 * 站位变了以后，让识别出来的队形的形状信息跟上：重算 shape / shapeRows，
 * 名字还是「队形 3 · 2-1-2」这种自动格式时只换 " · " 后面的部分。
 * 没有形状信息的（手动建的）队形、后缀已被用户改掉的名字都不动。
 */
export function withShapeOfDancers(formation: Formation, dancers: FormationDancer[]): Formation {
  const next = { ...formation, dancers, isManuallyEdited: true };
  if (formation.shape === undefined) return next;
  const fitted = regularizeFormation(dancers);
  const previousLabel = formation.shape === "rows"
    ? describeRows(formation.shapeRows ?? []) : SHAPE_LABELS[formation.shape];
  const separator = formation.name.lastIndexOf(NAME_SHAPE_SEPARATOR);
  const automaticName = separator >= 0 &&
    formation.name.slice(separator + NAME_SHAPE_SEPARATOR.length) === previousLabel;
  return {
    ...next,
    shape: fitted.shape,
    shapeRows: fitted.rows,
    name: automaticName
      ? formation.name.slice(0, separator + NAME_SHAPE_SEPARATOR.length) + fitted.label
      : formation.name,
  };
}
