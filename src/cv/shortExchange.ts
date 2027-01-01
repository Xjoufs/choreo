/** 同一短换位中共用的时间和几何约束。只处理本次播放的采样，不参与认人、分段或存档。 */
import type { Formation } from "../types/formation";
import { median } from "../utils/collections";

type Point = { x: number; y: number };
type Sample = Point & { t: number };

/** 只在两端都有完整的同一组实名、能区分相邻列且确实发生换边时应用。 */
export function clearExchange(from: Formation, to: Formation, expected: number | undefined, separation: number) {
  const count = expected ?? from.dancers.length;
  const order = (card: Formation) => [...card.dancers].sort((a,b) => a.x-b.x);
  const left = order(from), right = order(to);
  for (const list of [left,right]) {
    if (list.length !== count || new Set(list.map(d => d.trackId)).size !== count) return false;
    if (!list.every((d,i) => d.id > 0 && !d.unidentified && d.trackId && d.trackingState === "tracked" &&
        d.identityConfidence === 1 && (!i || d.x-list[i-1].x > separation))) return false;
  }
  return left.some((d,i) => d.id !== right[i].id) &&
    left.every(d => right.some(p => p.id === d.id && p.trackId === d.trackId));
}

export const smoothstep = (k: number) => k * k * (3 - 2 * k);

/** 沿着本人的实测时间逐一试接。先找到可以消掉卡位偏差的最短时长，再由整队取最大值。 */
export function blendDuration(points: Sample[], boundary: number, target: Point, speed: number, max: number) {
  const dx = target.x - points[0].x, dy = target.y - points[0].y;
  const elapsed = (p: Sample) => Math.abs(p.t - boundary);
  for (let i = 1; i < points.length; i++) {
    const span = elapsed(points[i]);
    if (span >= max) break;
    if (!(span > 0)) continue;
    let x = target.x, y = target.y, t = 0;
    for (let j = 1; j <= i; j++) {
      const p = points[j], dt = elapsed(p);
      const weight = smoothstep(1 - dt/span);
      const nextX = p.x + dx*weight, nextY = p.y + dy*weight;
      if (Math.hypot(nextX-x,nextY-y) > speed*(dt-t)) break;
      if (j === i) return span;
      x = nextX;
      y = nextY;
      t = dt;
    }
  }
  return max;
}

/** 洞两侧取连续观测的中位斜率。按 Fritsch–Carlson 的单调条件限制两端导数，
 * 防止插值走过终点再倒退。某一轴没有位移或没有同向证据时，该侧该轴速度为零。 */
export function gapVelocities(samples: (Sample | undefined)[], left: number, right: number, span: number) {
  const a = samples[left]!, b = samples[right]!;
  const before = {x:0,y:0}, after = {x:0,y:0};
  for (const axis of ["x","y"] as const) {
    const slope = (b[axis]-a[axis])/(b.t-a.t);
    if (!slope) continue;
    const ratio = (i: number, dir: -1 | 1) => {
      const p = samples[i]!, speeds: number[] = [];
      for (let j = i+dir; samples[j]; j += dir) {
        const q = samples[j]!, dt = q.t-p.t;
        if (!dt || Math.abs(dt) > span + 1e-6) break;
        speeds.push((q[axis]-p[axis])/dt);
      }
      return speeds.length ? Math.max(0,median(speeds)/slope) : 0;
    };
    const u = ratio(left,-1), v = ratio(right,1);
    const scale = slope / Math.max(1,Math.hypot(u,v)/3);
    before[axis] = u*scale;
    after[axis] = v*scale;
  }
  return {before,after};
}

/** 一排人都被卡片拉偏时，原地者不能凭空多走一个来回。
 * 在同一帧上，每个原地者给出靠近首尾所需的偏移。同方向只取最大的修正，避免重复累加。
 * 偏移随距离连续减小，横纵两轴都是严格单调的，邻排不会因为单独拉回某人而倒序。 */
export function steadyExchange<T extends Sample & { kind: string }>(
  paths: { start: Point; end: Point; moves?: readonly unknown[]; points: T[]; activePoints?: T[] }[],
  radius: number, speed: number,
) {
  const distance = (a: Point, b: Point) => Math.hypot(a.x-b.x, a.y-b.y);
  const rows = new Map<number, Array<{ point: Point; offset: Point }>>();
  for (const path of paths) {
    if (path.moves?.length || distance(path.start,path.end) > radius) continue;
    const points = path.points;
    for (let i=1; i<points.length-1; i++) {
      const point = points[i];
      // 单帧缺口两侧必须都有实测。这里的位移约束不把补点升级为观测。
      if (point.kind !== "seen" && (points[i-1].kind !== "seen" || points[i+1].kind !== "seen")) continue;
      const offset = { x:0, y:0 };
      for (const end of [path.start,path.end]) {
        const dx = end.x-point.x-offset.x, dy = end.y-point.y-offset.y;
        const length = Math.hypot(dx,dy);
        if (length <= radius) continue;
        offset.x += dx*(1-radius/length);
        offset.y += dy*(1-radius/length);
      }
      if (!offset.x && !offset.y) continue;
      const row = rows.get(point.t) ?? [];
      row.push({ point, offset });
      rows.set(point.t,row);
    }
  }
  if (!rows.size) return;
  const move = (p: T): T => {
    const row = rows.get(p.t);
    if (!row) return p;
    const shift = (axis: "x" | "y") => {
      const offsets = row.map(a => a.offset[axis]);
      // 两个方向的最大斜率绝对值之和小于一，坐标越大，调整后的坐标仍越大。
      const width = radius + Math.max(0,...offsets) - Math.min(0,...offsets);
      const values = row.map(a => a.offset[axis]*Math.max(0,1-Math.abs(a.point[axis]-p[axis])/width));
      return Math.max(0,...values) + Math.min(0,...values);
    };
    return { ...p, x:p.x+shift("x"), y:p.y+shift("y") };
  };
  const next = paths.map(p => p.points.map(move));
  for (const points of next) for (const [i,p] of points.entries()) {
    if (p.x < 0 || p.x > 100 || p.y < 0 || p.y > 100) return;
    if (i && distance(points[i-1],p) > speed*(p.t-points[i-1].t)) return;
  }
  paths.forEach((p,i) => { p.points = p.activePoints = next[i]; });
}

/** 固定首尾，最小化各点的平方偏移。Dykstra 投影每次只调整一条超速边，
 * 同一条边保留上次修正量。上游已拒绝跳框，调用方会复验速度，不收敛就沿用旧路线。 */
export function limitJoinSpeed(points: Sample[], speed: number) {
  const last = points.length - 1;
  if (last < 2 || Math.hypot(points[last].x-points[0].x,points[last].y-points[0].y) >=
      speed*(points[last].t-points[0].t)) return;
  const residual = points.map(() => ({x:0,y:0}));
  for (let pass = 0; pass < 256; pass++) {
    let change = 0;
    for (let i = 1; i <= last; i++) {
      const a = points[i-1], b = points[i], r = residual[i];
      const freeA = i !== 1, freeB = i !== last;
      const ax = freeA ? a.x+r.x : a.x, ay = freeA ? a.y+r.y : a.y;
      const bx = freeB ? b.x-r.x : b.x, by = freeB ? b.y-r.y : b.y;
      const dx = ax-bx, dy = ay-by, d = Math.hypot(dx,dy);
      const limit = speed*(b.t-a.t)*(1-1e-8);
      if (!(limit > 0)) return;
      const ratio = d > limit ? (1-limit/d)/(Number(freeA)+Number(freeB)) : 0;
      r.x = ratio*dx;
      r.y = ratio*dy;
      if (freeA) {
        change = Math.max(change, Math.hypot(ax-r.x-a.x,ay-r.y-a.y));
        a.x = ax-r.x;
        a.y = ay-r.y;
      }
      if (freeB) {
        change = Math.max(change, Math.hypot(bx+r.x-b.x,by+r.y-b.y));
        b.x = bx+r.x;
        b.y = by+r.y;
      }
    }
    if (change < 1e-10) break;
  }
}
