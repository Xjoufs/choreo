import type { FormationDancer } from "../types/formation";
import { spreadDancers } from "../cv/formationTimeline";
import { dancerMarkerLabel } from "../utils/dancerAppearance";

const axes = ["x", "y"] as const;
type Point = { x: number; y: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// 相邻两排保留一半间距，最多预留四分之一个半径。同行同列共用边界。
// 对扣除预留间距的坐标，左侧最大值和右侧最小值都单调，取两者的中点也单调。
function axisLayout(anchors: Point[], key: "x" | "y", radius: number, widths?: number[]) {
  const coords = anchors.map(a => a[key]);
  const order = coords.map((_, i) => i).sort((a, b) => coords[a] - coords[b]);
  const reserve: number[] = [];
  order.forEach((i, rank) => {
    const prev = order[rank - 1];
    reserve[i] = rank === 0 ? 0 : reserve[prev] + (widths ? widths[prev] + widths[i]
      : Math.min(radius / 4, (coords[i] - coords[prev]) / 2));
  });
  const high = 100 - radius - reserve[order[order.length - 1]];
  return (points: Point[]) => {
    const values = points.map((p, i) => p[key] - reserve[i]);
    points.forEach((p, i) => {
      let left = values[i], right = values[i];
      for (let j = 0; j < coords.length; j++) {
        if (coords[j] <= coords[i]) left = Math.max(left, values[j]);
        if (coords[j] >= coords[i]) right = Math.min(right, values[j]);
      }
      p[key] = Math.max(radius, Math.min(high, (left + right) / 2)) + reserve[i];
    });
  };
}

/** 只给一览小图排编号，不改舞者的站位、姓名或顺序。 */
export function miniSpacing(anchors: FormationDancer[], radius: number) {
  const diameter = 2 * radius;
  const base = spreadDancers(anchors, diameter);
  if (base === anchors) return { spots: base, radius };
  const minRadius = radius - .5;

  // 整队同排或同列就沿一条轴排。横排人多到圆必须相接时，给双字符编号多留宽度。
  for (const k of axes) {
    const same = k === "x" ? "y" : "x";
    const n = anchors.length;
    if (!anchors.every(a => a[same] === anchors[0][same]) || new Set(anchors.map(a => a[k])).size !== n) continue;
    const gap = Math.min(diameter, (100 - diameter) / (n - 1));
    const extra = Math.min(gap / 4, (diameter - gap) / 2);
    const widths = anchors.map(a => k === "x" && dancerMarkerLabel(a).inside.length > 1 ? extra : 0);
    const sorted = anchors.map((_, i) => i).sort((a, b) => anchors[a][k] - anchors[b][k]);
    const used = sorted.slice(1).reduce((sum, i, rank) => sum + widths[i] + widths[sorted[rank]], 0);
    const half = (gap - used / (n - 1)) / 2;
    const spots = anchors.map(d => ({ ...d }));
    axisLayout(anchors, k, radius, widths.map(w => w + half))(spots);
    return { spots, radius: Math.max(minRadius, gap / 2) };
  }

  const crosses = anchors.some((a, i) => anchors.some((b, j) => j < i && axes.some(k =>
    (a[k] - b[k]) * (base[i][k] - base[j][k]) < -1e-8)));
  if (!crosses) return { spots: base, radius };
  const layouts = axes.map(k => axisLayout(anchors, k, radius));

  // 同一轮的推力都从旧圆心计算，避免数组靠前的人先抢位置。
  // 先尽量把原位留在圆内。密集队形最多放宽到一个直径，字号始终不变。
  const target = diameter + .05;
  for (const reach of [minRadius, radius, 1.25 * radius, 1.5 * radius, diameter]) {
    const limit = anchors.map((a, i) => Math.min(diameter, Math.max(reach, distance(a, base[i]))));
    let points = anchors.map(({ x, y }) => ({ x, y }));
    for (let pass = 0; pass < 48; pass++) {
      const next = points.map(p => ({ ...p }));
      let touching = false;
      for (let i = 1; i < points.length; i++) for (let j = 0; j < i; j++) {
        const gap = distance(points[i], points[j]);
        if (gap < 1e-8 || gap >= target - .001) continue;
        touching = true;
        for (const k of axes) {
          const push = (points[i][k] - points[j][k]) * (target - gap) / (2 * gap);
          next[i][k] += push;
          next[j][k] -= push;
        }
      }
      if (!touching) break;
      next.forEach((p, i) => {
        const a = anchors[i], d = distance(a, p);
        if (d > limit[i]) for (const k of axes) p[k] = a[k] + (p[k] - a[k]) * limit[i] / d;
      });
      for (const place of layouts) place(next);
      points = next;
    }
    let gap = diameter;
    for (let i = 1; i < points.length; i++) for (let j = 0; j < i; j++) {
      gap = Math.min(gap, distance(points[i], points[j]));
    }
    if (gap >= 2 * minRadius) {
      return { spots: anchors.map((d, i) => ({ ...d, ...points[i] })), radius: gap / 2 };
    }
  }
  // 完全重合或容不下编号时不把原来能辨认的圆强行叠起来。
  return { spots: base, radius };
}
