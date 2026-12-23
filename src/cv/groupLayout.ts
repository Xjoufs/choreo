/**
 * 两个时刻的画面站位怎么比：按人高归一的站位差、谁和谁换了左右 / 前后、是不是蹲着，以及「同一个队形」的门槛。
 * 切队形、段内深度、相邻队形合并都用这一套口径；只看人框和脚点，不看舞台坐标。
 */
import type { NativePoseFrameDetection, NativePosePerson, NativePosePoint } from "../types/nativePose";
import { median } from "../utils/collections";
import { estimatedHeightOf } from "./bodyPoints";

/** 站位差里前后方向的权重：前后挪一点在画面里只有几个像素，但对队形的意义和左右挪一大步一样。 */
export const DEPTH_WEIGHT = 5;

/**
 * 两帧算同一个队形的站位差上限（按人高归一，前后加权，所有人取平均）。
 * 三段真机视频上：同一个队形内的帧互相之间 ≤ 0.18，换了队形的 ≥ 0.30。
 */
export const SAME_FORMATION_DISTANCE = 0.22;

/**
 * 单独一个人两帧之间的站位差上限（同样按人高归一、前后乘 5）。
 * 只看平均值时，一个人走到新位置、其余人不动，会被摊薄成很小的站位差而算成同一个队形；所以每个人也要各自在这个范围内。
 */
export const ONE_DANCER_DISTANCE = 0.6;

/** 至少要有这么多个编号相同的人，才比较两帧的排法。 */
export const LOOSE_MIN_PEOPLE = 3;

/** 两个人左右相差超过这么多（按人高）才算「谁在谁左边」是确定的；前后同理。 */
export const ORDER_MARGIN = 0.15;

const DEPTH_MARGIN = 0.06;

/** 比较站位时每个人的脚点先取前后这么多秒内的中位数，压掉检测抖动和起跳（每秒 10 帧时是前后各 2 帧，每秒 1 帧时不起作用）。 */
const POSITION_SMOOTH_SECONDS = 0.2;

/** 每帧里每位舞者的脚点在前后 POSITION_SMOOTH_SECONDS 秒内的中位数。 */
export function smoothFootPoints(sorted: NativePoseFrameDetection[]): Map<NativePoseFrameDetection, Map<number, NativePosePoint>> {
  const out = new Map<NativePoseFrameDetection, Map<number, NativePosePoint>>();
  let from = 0;
  let to = 0;
  sorted.forEach((frame, index) => {
    while (sorted[from].timestamp < frame.timestamp - POSITION_SMOOTH_SECONDS - 1e-6) from += 1;
    if (to < index) to = index;
    while (to + 1 < sorted.length && sorted[to + 1].timestamp <= frame.timestamp + POSITION_SMOOTH_SECONDS + 1e-6) to += 1;
    const points = new Map<number, NativePosePoint>();
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let j = from; j <= to; j += 1) {
        const other = sorted[j].persons.find((item) => item.targetDancerId === person.targetDancerId);
        if (!other) continue;
        xs.push(other.footPoint.x);
        ys.push(other.footPoint.y);
      }
      points.set(person.targetDancerId, { x: median(xs), y: median(ys) });
    }
    out.set(frame, points);
  });
  return out;
}

/**
 * 按人高归一时用的「人高」：这位舞者前后 HEIGHT_WINDOW_SECONDS 秒内人框高的 HEIGHT_PERCENTILE 分位。
 * 不用这一帧自己的框高：蹲下、躺地、大跨步时框高会缩到一半甚至更少，按它归一会把脚下没动的人算成走了一大步，
 * 把同一个队形切开（studio-10 第 23–30 秒有人蹲下、第 86–90 秒全体躺地，都被当成了过渡）。
 */
const HEIGHT_WINDOW_SECONDS = 5;

const HEIGHT_PERCENTILE = 0.9;

export type ReferenceHeights = Map<NativePoseFrameDetection, Map<number, number>>;

export function referenceHeights(sorted: NativePoseFrameDetection[]): ReferenceHeights {
  const series = new Map<number, Array<{ t: number; h: number }>>();
  for (const frame of sorted) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const h = estimatedHeightOf(person);
      if (!(h > 0)) continue;
      const list = series.get(person.targetDancerId) ?? [];
      list.push({ t: frame.timestamp, h });
      series.set(person.targetDancerId, list);
    }
  }
  const lookup = new Map<number, Map<number, number>>();
  for (const [dancer, list] of series) {
    const byTime = new Map<number, number>();
    let from = 0;
    let to = 0;
    list.forEach((sample, index) => {
      while (list[from].t < sample.t - HEIGHT_WINDOW_SECONDS - 1e-6) from += 1;
      if (to < index) to = index;
      while (to + 1 < list.length && list[to + 1].t <= sample.t + HEIGHT_WINDOW_SECONDS + 1e-6) to += 1;
      const heights = list.slice(from, to + 1).map((item) => item.h).sort((a, b) => a - b);
      byTime.set(sample.t, heights[Math.min(heights.length - 1, Math.floor(HEIGHT_PERCENTILE * heights.length))]);
    });
    lookup.set(dancer, byTime);
  }
  const out: ReferenceHeights = new Map();
  for (const frame of sorted) {
    const heights = new Map<number, number>();
    for (const person of frame.persons) {
      const h = person.targetDancerId === undefined ? undefined : lookup.get(person.targetDancerId)?.get(frame.timestamp);
      if (h !== undefined) heights.set(person.targetDancerId!, h);
    }
    out.set(frame, heights);
  }
  return out;
}

/** 比较两帧里同一个人时用的人高：两帧人高（没有参考身高时用框高）的平均。 */
export function pairHeight(
  tall: ReferenceHeights | undefined,
  a: NativePoseFrameDetection, personA: NativePosePerson,
  b: NativePoseFrameDetection, personB: NativePosePerson,
): number {
  const id = personA.targetDancerId!;
  const heightA = tall?.get(a)?.get(id) ?? personA.bbox.y2 - personA.bbox.y1;
  const heightB = tall?.get(b)?.get(id) ?? personB.bbox.y2 - personB.bbox.y1;
  return (heightA + heightB) / 2;
}

/**
 * 姿态蹲伏比门限（单人框高 ÷ 参考身高 < 0.75 视为弯腰 / 蹲下 / 下地）。
 * 标定（contemporary-piece.dance）：4 个已知正确站定段全员中位最小 0.77（中位 0.88–0.97），
 * 而已知全员弯腰下地的第 27 段（141.0–144.0s）中位为 0.44–0.71。
 */
export const CROUCH_RATIO = 0.75;

/** 找出这一帧里姿态不是站立（框高 ÷ 参考身高 < CROUCH_RATIO）的舞者编号（R-07）。 */
export function crouchedDancers(
  frame: NativePoseFrameDetection,
  refHeights: Map<number, number> | undefined,
): Set<number> {
  const crouched = new Set<number>();
  if (!refHeights) return crouched;
  for (const person of frame.persons) {
    if (person.targetDancerId === undefined || person.trackingState === "lost" || !person.bbox) continue;
    const h = estimatedHeightOf(person);
    const refH = refHeights.get(person.targetDancerId);
    if (refH && refH > 0 && h > 0 && h / refH < CROUCH_RATIO) {
      crouched.add(person.targetDancerId);
    }
  }
  return crouched;
}

/**
 * 基础修复派活单 B-2：大组（在场 ≥ LARGE_GROUP_MIN_PEOPLE 人）里个别人的局部小动作不再一票否决「同一个队形」：
 * 每 6 人里最多 1 人可以超过单人上限（ONE_DANCER_DISTANCE 等），但不能超过 LARGE_GROUP_OUTLIER_DISTANCE（7 人起 0.75 个人高，6 人仍为 1）。
 * 走远了（> 1 人高）的照样切开。5 人以下和原来一样取最大值。
 * 用在：core 段聚类与相邻 core 段并段（frameDistanceBetween.robustWorst）、独立宽松段首尾 1/3 校验、排法站定通道去平移后的单人残差。
 * 实测只有排法站定通道这一处在全部视频上起作用（mascara 90–96、shootingstar 75.8–78.2 / 178.7–180.8 秒补回，都在人工列的漏卡时段里）；
 * core 段卡在站定速度门限上，放宽单人上限不改变任何一段。宽松段（sameArrangement）试过同样放宽，studio-06 反而少一张卡，没用。
 */
export const LARGE_GROUP_MIN_PEOPLE = 6;
const LARGE_GROUP_OUTLIER_DISTANCE = 0.75;

/** 见 LARGE_GROUP_MIN_PEOPLE：去掉允许的少数局部动作后的单人最大值（被去掉的人超过 LARGE_GROUP_OUTLIER_DISTANCE 时返回它）。 */
export function robustWorstOf(values: number[]): number {
  if (values.length === 0) return -Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  const top = sorted[sorted.length - 1];
  const allowed = sorted.length >= LARGE_GROUP_MIN_PEOPLE ? Math.floor(sorted.length / LARGE_GROUP_MIN_PEOPLE) : 0;
  if (allowed === 0 || top > (values.length > LARGE_GROUP_MIN_PEOPLE ? LARGE_GROUP_OUTLIER_DISTANCE : 1) + 1e-9) return top;
  return sorted[sorted.length - 1 - allowed];
}

interface FrameLayoutDistance {
  displacement: number;
  shape: number;
  layout: number;
  worst: number;
  /** 大组去掉个别局部小动作后的单人最大值（见 robustWorstOf）；5 人以下等于 worst。 */
  robustWorst: number;
}

/**
 * 比较两帧里共同舞者的画面站位差（按人高归一、前后乘 DEPTH_WEIGHT）。
 * 供 frameMotionOf 与相邻队形合并（R-04）共用。
 */
export function frameDistanceBetween(
  a: NativePoseFrameDetection,
  b: NativePoseFrameDetection,
  tall?: ReferenceHeights,
  smoothed?: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>,
): FrameLayoutDistance | null {
  const displacement: number[] = [];
  const moves: Array<{ dx: number; dy: number }> = [];
  const shape: number[] = [];
  for (const person of a.persons) {
    const other = b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    if (!other || person.targetDancerId === undefined) continue;
    const heightA = person.bbox.y2 - person.bbox.y1;
    const heightB = other.bbox.y2 - other.bbox.y1;
    const height = pairHeight(tall, a, person, b, other);
    if (!(height > 0)) continue;
    const dx = person.footPoint.x - other.footPoint.x;
    const dy = person.footPoint.y - other.footPoint.y;
    displacement.push(Math.hypot(dx, dy) / height);
    const footA = smoothed?.get(a)?.get(person.targetDancerId) ?? person.footPoint;
    const footB = smoothed?.get(b)?.get(person.targetDancerId) ?? other.footPoint;
    moves.push({ dx: (footA.x - footB.x) / height, dy: (footA.y - footB.y) / height });
    shape.push((Math.abs((person.bbox.x2 - person.bbox.x1) - (other.bbox.x2 - other.bbox.x1)) + Math.abs(heightA - heightB)) / height);
  }
  const dists = moves.map((move) => Math.hypot(move.dx, DEPTH_WEIGHT * move.dy));
  return displacement.length ? {
    displacement: Math.max(...displacement), shape: median(shape),
    layout: dists.reduce((sum, value) => sum + value, 0) / dists.length,
    worst: Math.max(...dists),
    robustWorst: robustWorstOf(dists),
  } : null;
}

/**
 * 两帧之间是否有任意两人明确互换了左右（超过 ORDER_MARGIN）或前后（超过 DEPTH_MARGIN）顺序。
 * 供 sameArrangement 与相邻队形合并（R-04）共用。
 */
export function hasOrderSwap(
  a: NativePoseFrameDetection,
  b: NativePoseFrameDetection,
  tall?: ReferenceHeights,
): boolean {
  const pairs = a.persons.flatMap((person) => {
    const other = person.targetDancerId === undefined ? undefined
      : b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    return other ? [{ a: person, b: other }] : [];
  });
  if (pairs.length < 2) return false;
  const heightOf = (frame: NativePoseFrameDetection, person: NativePosePerson) =>
    tall?.get(frame)?.get(person.targetDancerId!) ?? person.bbox.y2 - person.bbox.y1;
  const heightA = median(pairs.map((pair) => heightOf(a, pair.a)));
  const heightB = median(pairs.map((pair) => heightOf(b, pair.b)));
  if (!(heightA > 0) || !(heightB > 0)) return false;
  for (let i = 0; i < pairs.length; i += 1) {
    for (let j = i + 1; j < pairs.length; j += 1) {
      const sideA = (pairs[i].a.footPoint.x - pairs[j].a.footPoint.x) / heightA;
      const sideB = (pairs[i].b.footPoint.x - pairs[j].b.footPoint.x) / heightB;
      if (Math.abs(sideA) > ORDER_MARGIN && Math.abs(sideB) > ORDER_MARGIN && sideA * sideB < 0) return true;
      const depthA = (pairs[i].a.bbox.y2 - pairs[j].a.bbox.y2) / heightA;
      const depthB = (pairs[i].b.bbox.y2 - pairs[j].b.bbox.y2) / heightB;
      if (Math.abs(depthA) > DEPTH_MARGIN && Math.abs(depthB) > DEPTH_MARGIN && depthA * depthB < 0) return true;
    }
  }
  return false;
}
