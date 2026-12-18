/**
 * 同步播放 / 复核页"怎么看"的纯函数（设计稿第四节）：原始站位视图、真实轨迹分段、点舞台选人。
 * 不依赖界面，单测直接测。
 */
import type { TrajectoryPoint } from "./realTrajectories";

/** 打开「原始站位」时每个队形显示什么：识别到的原始站位；你手动改过的队形仍显示你改的站位。 */
export function formationsForView<T extends { dancers: unknown[]; rawDancers?: unknown[]; isManuallyEdited?: boolean }>(formations: T[], raw: boolean): T[] {
  if (!raw) return formations;
  return formations.map((formation) => formation.isManuallyEdited || !formation.rawDancers
    ? formation : { ...formation, dancers: formation.rawDancers });
}

/** 把一条真实轨迹拆成连续的几段：看到的段画实线，补的 / 可疑的段画虚线（设计稿第四节）。 */
const runsCache = new WeakMap<TrajectoryPoint[], Array<{ seen: boolean; points: string }>>();
export function trajectoryRuns(points: TrajectoryPoint[]): Array<{ seen: boolean; points: string }> {
  // 同一条画出来的轨迹（formationTimeline 里已缓存）只拼一次 points 字符串。
  const cached = runsCache.get(points);
  if (cached) return cached;
  const runs = buildRuns(points);
  runsCache.set(points, runs);
  return runs;
}

function buildRuns(points: TrajectoryPoint[]): Array<{ seen: boolean; points: string }> {
  const runs: Array<{ seen: boolean; points: string }> = [];
  let current: { seen: boolean; list: TrajectoryPoint[] } | null = null;
  for (const point of points) {
    const seen = point.kind === "seen";
    if (!current || current.seen !== seen) {
      // 相邻两段共用交界点，线不断开。
      const start: TrajectoryPoint[] = current ? [current.list[current.list.length - 1]] : [];
      if (current && current.list.length > 1) runs.push({ seen: current.seen, points: current.list.map((p) => `${p.x},${p.y}`).join(" ") });
      current = { seen, list: [...start, point] };
    } else {
      current.list.push(point);
    }
  }
  if (current && current.list.length > 1) runs.push({ seen: current.seen, points: current.list.map((p) => `${p.x},${p.y}`).join(" ") });
  return runs;
}

/** 点舞台：离点到的位置最近、且在一个圆点直径（至少 44 点）以内的人；没有就是 null（点空白）。 */
export function dancerAtPoint(
  dancers: Array<{ id: number; x: number; y: number }>, x: number, y: number,
  /** 舞台边长（点）。 */ side: number,
  /** 圆点半径（舞台坐标）。 */ dotRadius: number,
): number | null {
  const reach = Math.max(dotRadius * 2, side > 0 ? (44 / side) * 100 / 2 + dotRadius : 0);
  let best: { id: number; distance: number } | null = null;
  for (const dancer of dancers) {
    const distance = Math.hypot(dancer.x - x, dancer.y - y);
    if (distance <= reach && (!best || distance < best.distance)) best = { id: dancer.id, distance };
  }
  return best ? best.id : null;
}

/**
 * 复核舞台上点到的是不是"?"位（没认出来的人，cards-snap 设计稿第六节）。
 * locX / locY 是在舞台方框里的点（点），side 是方框边长；inset 是舞台 0 / 100 离方框边的画布单位。
 * 只拿"?"位来比，点到有编号的人不算（复核舞台只读，只有"?"可点）。
 */
export function unidentifiedHitAt(
  dancers: Array<{ id: number; x: number; y: number; unidentified?: boolean }>,
  locX: number, locY: number, side: number, inset: number, dotRadius = 4,
): boolean {
  if (side <= 0) return false;
  const scale = (100 - 2 * inset) / 100;
  const x = ((locX / side) * 100 - inset) / scale;
  const y = ((locY / side) * 100 - inset) / scale;
  return dancerAtPoint(dancers.filter((dancer) => dancer.unidentified), x, y, side * scale, dotRadius) !== null;
}
