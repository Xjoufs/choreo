/**
 * 同步播放 / 复核页"怎么看"的纯函数（设计稿第四节）：原始站位视图、真实轨迹分段、点舞台选人。
 * 不依赖界面，单测直接测。
 */
import type { Formation, FormationDancer } from "../types/formation";
import type { HoldSpan, StageMoment } from "./formationTimeline";
import type { TrajectoryPoint } from "./realTrajectories";

/**
 * 打开「原始站位」时每个队形显示什么：队形里现在这些人，站在识别到的位置，手动改过的队形也一样
 *（盲审第七轮 2.12 / 3.8：标着「原始站位」，手改过的队形画的却是改过的位置，拿来和视频对照会以为视频里本来就这么站）。
 * 识别时不在这个队形里的人（后来加的）没有识别到的位置，留在现在的位置；去掉了的人不回来。和编辑页「恢复原始站位」同一条。
 */
export function formationsForView<D extends { id: number }, T extends { dancers: D[]; rawDancers?: D[]; isManuallyEdited?: boolean }>(formations: T[], raw: boolean): T[] {
  if (!raw) return formations;
  return formations.map((formation) => {
    if (!formation.rawDancers) return formation;
    if (!formation.isManuallyEdited) return { ...formation, dancers: formation.rawDancers };
    const detected = new Map(formation.rawDancers.map((dancer) => [dancer.id, dancer]));
    return { ...formation, dancers: formation.dancers.map((dancer) => detected.get(dancer.id) ?? dancer) };
  });
}

/** 站位差不到这么多就算没挪过（舞台坐标）。 */
const SAME_SPOT = 0.5;

/**
 * 站位是人定的队形：自己加进来的，或识别出来以后有人被挪过、换过位置、加进来、去掉的。
 * 不能只看 isManuallyEdited：改名字、改起止时间、「从此起对调编号」也会把它变成 true，人站的地方却还是视频里那样。
 * 所以拿识别结果里的同一个队形来比，按 trackId（视频里的那个人）认：对调编号以后视频上的牌子跟着换，不算挪过；
 * 「交换位置（仅此队形）」牌子不换，算。recognised 是这份作品的识别结果里存着的队形。
 */
export function handPlacedFormations(formations: readonly Formation[], recognised: readonly Formation[]): Set<string> {
  const person = (dancer: FormationDancer) => dancer.trackId ?? `#${dancer.id}`;
  const detected = new Map(recognised.map((formation) => [formation.formationId, formation.dancers]));
  return new Set(formations.filter((formation) => {
    if (!formation.isManuallyEdited) return false;
    const before = new Map((detected.get(formation.formationId) ?? []).map((dancer) => [person(dancer), dancer]));
    return before.size !== formation.dancers.length || formation.dancers.some((dancer) => {
      const was = before.get(person(dancer));
      return !was || Math.hypot(was.x - dancer.x, was.y - dancer.y) > SAME_SPOT;
    });
  }).map((formation) => formation.formationId));
}

/**
 * 这一刻舞台上画的是不是人改过的：站定的队形、正在走进或走出的队形，站位是人定的（placed，见上），
 * 或者起止时间被人改过、中间删掉过一个队形，舞台这时走的和视频里不在同一处。
 */
export function editedAt(moment: StageMoment, time: number, placed: ReadonlySet<string>, holds: readonly HoldSpan[] | undefined): boolean {
  const { phase, block, next } = moment;
  // 还没到第一个队形时舞台只是先摆着它，不算在走进。
  if (!block) return false;
  if (placed.has(block.formationId)) return true;
  if (phase === "hold") {
    const hold = block.startMoved || block.endMoved ? holds?.find((span) => span.linkedFormationId === block.formationId) : undefined;
    return hold !== undefined && (time < hold.startTime || time > hold.endTime);
  }
  if (phase === "arrived") return block.startMoved === true;
  return block.endMoved === true || next?.startMoved === true || next?.afterDeleted === true ||
    (phase === "move" && next !== null && placed.has(next.formationId));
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

/** 点到的地方（点）是舞台坐标的哪里。side 是舞台方框的边长；inset 是舞台 0 / 100 离方框边的画布单位，画的时候留了多少这里就扣多少。 */
export function stagePointAt(locX: number, locY: number, side: number, inset: number): { x: number; y: number } {
  const at = (loc: number) => ((loc / side) * 100 - inset) / ((100 - 2 * inset) / 100);
  return { x: at(locX), y: at(locY) };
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
  const { x, y } = stagePointAt(locX, locY, side, inset);
  return dancerAtPoint(dancers.filter((dancer) => dancer.unidentified), x, y, side * (100 - 2 * inset) / 100, dotRadius) !== null;
}
