import type { Formation, FormationDancer } from "../types/formation";
import { formatTime, formatTimeRange } from "../utils/formatTime";
import { tx } from "../i18n/tx";
import { displayFormationName } from "../i18n/displayNames";
import {
  MAX_ENDPOINT_SHIFT, anchoredPath, hasUsableTrajectory, pathSpan, samplePath, transitionKey,
  type TrajectoryMap, type TrajectoryPath, type TrajectoryPoint,
} from "./realTrajectories";

/**
 * 画出来的轨迹（端点分摊到时间线的实际站位）按轨迹缓存：端点不变时播放中每次刷新都复用同一份，
 * 不再每 0.1 秒给每个人重算整条线（审查 2026-11-30 建议 2）。
 */
const drawnCache = new WeakMap<TrajectoryPath, { key: string; points: TrajectoryPoint[]; travelled: number }>();
function drawnPath(path: TrajectoryPath, from: { x: number; y: number }, to: { x: number; y: number }): { points: TrajectoryPoint[]; travelled: number } {
  const key = `${from.x},${from.y},${to.x},${to.y}`;
  const hit = drawnCache.get(path);
  if (hit && hit.key === key) return hit;
  const points = anchoredPath(path, from, to).points;
  const travelled = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0);
  const entry = { key, points, travelled };
  drawnCache.set(path, entry);
  return entry;
}

/**
 * 队形时间线：每个队形在哪一段时间里站定（hold）。两段之间先停在上一个队形（gap：这段没有识别到站定的队形），
 * 到下一段开始前的最后一小段才换位（move）。给同步播放、位移动画和全曲一览共用。
 */

/** 换位最多占用下一个队形站定前的这么多秒；更早的空档停在上一个队形，不做慢速平移。 */
export const MAX_MOVE_SECONDS = 3;
/** 推算出来的站定段（手工队形、时间被改到原站定段之外的队形）至少这么长，时间条上不会塌成一个点。 */
export const MIN_HOLD_SECONDS = 1;
/** 手工队形之间没有分段信息：相邻两个队形的间隔里拿这一部分走位（不超过 MAX_MOVE_SECONDS），其余时间站定。 */
export const MANUAL_MOVE_FRACTION = 0.5;
/** 位移小于这个距离（舞台 0–100 坐标，大约一个圆点的半径）的人不画位移路径。 */
export const MOVE_EPSILON = 4;

export interface TimelineBlock {
  formationId: string;
  /** 从 1 开始的序号。 */
  index: number;
  name: string;
  /** 站定的起止时间（秒）。 */
  start: number;
  end: number;
  /** true：站定段不是识别出来的，是按相邻队形的时间推算的（手工队形，或时间被改到原站定段之外）。 */
  estimated: boolean;
  /** 这个队形的代表画面时刻。 */
  time: number;
  dancers: FormationDancer[];
  needsReview: boolean;
}

export interface HoldSpan { linkedFormationId: string; startTime: number; endTime: number }

export function buildFormationTimeline(
  formations: Formation[],
  holds: HoldSpan[] | undefined,
): TimelineBlock[] {
  const spans = new Map((holds ?? []).map((hold) => [hold.linkedFormationId, hold]));
  const blocks = formations
    .filter((formation) => Number.isFinite(formation.videoTime))
    .map((formation) => {
      const span = spans.get(formation.formationId);
      const valid = span && Number.isFinite(span.startTime) && Number.isFinite(span.endTime) &&
        span.startTime <= formation.videoTime + 1e-6 && span.endTime >= formation.videoTime - 1e-6;
      return {
        formationId: formation.formationId,
        index: 0,
        // 时间线只用来显示：名字在这里换成当前界面语言（存着的名字不动）。
        name: displayFormationName(formation.name),
        // 没有可用的站定段（手工队形，或手动改过时间、已经不在原来的站定段里）：先只认它自己的时刻，下面再推算。
        start: valid ? span.startTime : formation.videoTime,
        end: valid ? span.endTime : formation.videoTime,
        estimated: !valid,
        // 有分段记录但时间被改到段外的队形，只保留最短站定时长，不替识别结果多报站定时间。
        detached: !valid && span !== undefined,
        time: formation.videoTime,
        dancers: formation.dancers,
        needsReview: formation.needsReview === true,
      };
    })
    .sort((a, b) => a.time - b.time);
  // 推算站定段：从自己的时刻开始，站到下一个队形开始前留出走位时间为止；不会伸进下一个队形。
  blocks.forEach((block, i) => {
    if (!block.estimated) return;
    const next = blocks[i + 1];
    if (!next) { block.end = block.start + MIN_HOLD_SECONDS; return; }
    const gap = Math.max(0, next.start - block.start);
    const move = Math.min(MAX_MOVE_SECONDS, gap * MANUAL_MOVE_FRACTION);
    block.end = block.detached ? block.start + Math.min(MIN_HOLD_SECONDS, gap) : block.start + gap - move;
  });
  // 相邻两段不重叠：有重叠时在两个代表时刻的中点分开。
  for (let i = 1; i < blocks.length; i += 1) {
    const previous = blocks[i - 1];
    const current = blocks[i];
    if (previous.end > current.start) {
      const middle = (previous.time + current.time) / 2;
      previous.end = Math.min(previous.end, middle);
      current.start = Math.max(current.start, middle);
    }
  }
  return blocks.map(({ detached: _detached, ...block }, index) => ({ ...block, index: index + 1 }));
}

/** 从 previous 换到 current 的走位从哪一刻开始：只占 current 站定前的最后 MAX_MOVE_SECONDS 秒。 */
export function moveStartTime(previous: TimelineBlock, current: TimelineBlock): number {
  return Math.max(previous.end, current.start - MAX_MOVE_SECONDS);
}

/** 这段过渡的真实轨迹（有可用的才返回）。 */
function transitionPaths(trajectories: TrajectoryMap | undefined, previous: TimelineBlock, current: TimelineBlock): ReadonlyMap<number, TrajectoryPath> | null {
  const paths = trajectories?.get(transitionKey(previous.formationId, current.formationId));
  return paths && hasUsableTrajectory(paths) ? paths : null;
}

/** 有真实轨迹时两个队形之间整段都是换位（没有空档）；没有轨迹（或全部退回直线）时照旧只占最后 MAX_MOVE_SECONDS 秒。 */
export function transitionStartTime(previous: TimelineBlock, current: TimelineBlock, trajectories?: TrajectoryMap): number {
  return transitionPaths(trajectories, previous, current) ? previous.end : moveStartTime(previous, current);
}

/**
 * 按真实轨迹，时刻 t 这个人在哪：轨迹再分摊到时间线上的起点 / 终点（标准队形、原始站位、手动改过的都对得上）。
 * 轨迹退回直线、或端点差太多时返回 null（按直线走）。
 */
export function positionOnPath(path: TrajectoryPath, from: { x: number; y: number }, to: { x: number; y: number }, t: number): { x: number; y: number } | null {
  if (path.fallback || path.points.length < 2) return null;
  const d0 = { x: from.x - path.start.x, y: from.y - path.start.y };
  const d1 = { x: to.x - path.end.x, y: to.y - path.end.y };
  if (Math.hypot(d0.x, d0.y) > MAX_ENDPOINT_SHIFT || Math.hypot(d1.x, d1.y) > MAX_ENDPOINT_SHIFT) return null;
  const { start, end } = pathSpan(path);
  const u = end > start ? Math.max(0, Math.min(1, (t - start) / (end - start))) : 1;
  const p = samplePath(path, t);
  return {
    x: Math.min(100, Math.max(0, p.x + (1 - u) * d0.x + u * d1.x)),
    y: Math.min(100, Math.max(0, p.y + (1 - u) * d0.y + u * d1.y)),
  };
}

export type TimelineSegmentKind = "before" | "hold" | "gap" | "move" | "after";

export interface TimelineSegment {
  /** before：第一个队形之前；hold：站定；gap：没有识别到站定的队形，停在上一个；move：换位；after：最后一个队形之后。 */
  kind: TimelineSegmentKind;
  start: number;
  end: number;
  /** hold 是站定的队形；gap / move 是出发的队形；after 是最后一个队形。 */
  block: TimelineBlock | null;
  /** gap / move / before 时要去的队形。 */
  next: TimelineBlock | null;
}

/** 把整段时长切成首尾相接的几种时段（长度为 0 的不列），时间条和统计共用。给了真实轨迹时，有轨迹的过渡整段都是 move。 */
export function timelineSegments(timeline: TimelineBlock[], duration: number, trajectories?: TrajectoryMap): TimelineSegment[] {
  if (timeline.length === 0) return [];
  const segments: TimelineSegment[] = [];
  const push = (kind: TimelineSegmentKind, start: number, end: number, block: TimelineBlock | null, next: TimelineBlock | null) => {
    if (end > start) segments.push({ kind, start, end, block, next });
  };
  push("before", 0, timeline[0].start, null, timeline[0]);
  timeline.forEach((block, i) => {
    if (i > 0) {
      const previous = timeline[i - 1];
      const moveStart = transitionStartTime(previous, block, trajectories);
      push("gap", previous.end, moveStart, previous, block);
      push("move", moveStart, block.start, previous, block);
    }
    push("hold", block.start, block.end, block, null);
  });
  const last = timeline[timeline.length - 1];
  push("after", last.end, Math.max(last.end, Number.isFinite(duration) ? duration : 0), last, null);
  return segments;
}

/** 每种时段一共多少秒。 */
export function phaseTotals(timeline: TimelineBlock[], duration: number, trajectories?: TrajectoryMap): Record<TimelineSegmentKind, number> {
  const totals: Record<TimelineSegmentKind, number> = { hold: 0, move: 0, gap: 0, before: 0, after: 0 };
  timelineSegments(timeline, duration, trajectories).forEach((segment) => { totals[segment.kind] += segment.end - segment.start; });
  return totals;
}

export interface DancerMove {
  id: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** 有真实轨迹时：这段过渡的整条路线（已接到 from / to），画线用；点的 kind 区分看到的 / 补的 / 可疑的。 */
  path?: TrajectoryPoint[];
}

export interface StageMoment {
  /**
   * hold：站定在某个队形；move：正在从 block 换到 next；gap：停在 block，这段没有识别到站定的队形；
   * before：还没到第一个队形（舞台上预先摆着它）；after：最后一个队形已经结束；empty：没有队形。
   */
  phase: "hold" | "move" | "gap" | "before" | "after" | "empty";
  dancers: FormationDancer[];
  /** hold 时是当前队形；move / gap 时是出发的队形；after 时是最后一个队形；before 时没有。 */
  block: TimelineBlock | null;
  /** move / gap 时要去的队形；before 时是第一个队形。 */
  next: TimelineBlock | null;
  /** move 的进度 0..1（按时间线性；位置另按缓动计算）。 */
  progress: number;
  /** move 时每个人的起点和终点（只列真的要挪的人），用来画位移路径。 */
  moves: DancerMove[];
}

/** 缓入缓出：起步和到位都慢一点，像人走位而不是匀速平移。 */
export function easeInOut(t: number): number {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
}

/** 时刻比较的容差（秒）。 */
export const TIME_EPSILON = 1e-3;

/**
 * 时刻 t 舞台上每个人在哪。给了真实轨迹（realTrajectories.buildTrajectories；镜像时先 mirrorTrajectories）时，
 * 有轨迹的过渡整段都是换位、人按轨迹走；某人退回直线时他按原来的「最后 3 秒直线换位」走。不给时与原来完全一样。
 */
export function stageAtTime(timeline: TimelineBlock[], time: number, trajectories?: TrajectoryMap): StageMoment {
  if (timeline.length === 0) {
    return { phase: "empty", dancers: [], block: null, next: null, progress: 0, moves: [] };
  }
  // 视频播放器报的时刻有浮点误差（31.0999999 对 31.1）：差不到 1 毫秒的算同一刻，
  // 否则停在一个队形自己的时刻上会被说成"正在换位，下面仍是上一个队形"（主人 2026-12-01 截图）。
  const raw = Number.isFinite(time) ? time : 0;
  const snapped = timeline.find((block) => Math.abs(block.start - raw) < TIME_EPSILON || Math.abs(block.end - raw) < TIME_EPSILON);
  const t = snapped ? (Math.abs(snapped.start - raw) < TIME_EPSILON ? snapped.start : snapped.end) : raw;
  const still = (phase: StageMoment["phase"], shown: TimelineBlock, block: TimelineBlock | null, next: TimelineBlock | null): StageMoment =>
    ({ phase, dancers: shown.dancers, block, next, progress: 0, moves: [] });
  const first = timeline[0];
  const last = timeline[timeline.length - 1];
  if (t < first.start) return still("before", first, null, first);
  if (t <= first.end) return still("hold", first, first, null);
  if (t > last.end) return still("after", last, last, null);
  for (let i = 1; i < timeline.length; i += 1) {
    const previous = timeline[i - 1];
    const current = timeline[i];
    if (t >= current.start) {
      if (t <= current.end) return still("hold", current, current, null);
      continue;
    }
    const paths = transitionPaths(trajectories, previous, current);
    const linearStart = moveStartTime(previous, current);
    const moveStart = paths ? previous.end : linearStart;
    if (t < moveStart) return still("gap", previous, previous, current);
    const span = current.start - moveStart;
    const progress = span > 0 ? (t - moveStart) / span : 1;
    const linearSpan = current.start - linearStart;
    const linearProgress = t < linearStart ? 0 : linearSpan > 0 ? (t - linearStart) / linearSpan : 1;
    const eased = easeInOut(linearProgress);
    const before = new Map(previous.dancers.map((dancer) => [dancer.id, dancer]));
    const moves: DancerMove[] = [];
    const dancers = current.dancers.map((dancer) => {
      const origin = before.get(dancer.id);
      if (!origin) return dancer;
      const path = paths?.get(dancer.id);
      const onPath = path ? positionOnPath(path, origin, dancer, t) : null;
      if (onPath && path) {
        const { points: drawn, travelled } = drawnPath(path, origin, dancer);
        if (Math.hypot(dancer.x - origin.x, dancer.y - origin.y) > MOVE_EPSILON || travelled > 1.5 * MOVE_EPSILON) {
          moves.push({ id: dancer.id, from: { x: origin.x, y: origin.y }, to: { x: dancer.x, y: dancer.y }, path: drawn });
        }
        return { ...dancer, x: onPath.x, y: onPath.y };
      }
      if (Math.hypot(dancer.x - origin.x, dancer.y - origin.y) > MOVE_EPSILON) {
        moves.push({ id: dancer.id, from: { x: origin.x, y: origin.y }, to: { x: dancer.x, y: dancer.y } });
      }
      return { ...dancer, x: origin.x + (dancer.x - origin.x) * eased, y: origin.y + (dancer.y - origin.y) * eased };
    });
    return { phase: "move", dancers, block: previous, next: current, progress, moves };
  }
  return still("after", last, last, null);
}

/** 时间线的总时长（给进度条用）：视频时长，或最后一个队形结束的时刻。 */
export function timelineDuration(timeline: TimelineBlock[], videoDuration?: number): number {
  const last = timeline.length ? timeline[timeline.length - 1].end : 0;
  return Math.max(Number.isFinite(videoDuration) && videoDuration ? videoDuration : 0, last, 0);
}

/** 舞台上方那一行字：站定时是队形名和起止时间；换位、空档、开场前、结束后各有各的说法。 */
export function describeMoment(moment: StageMoment): string {
  if (moment.phase === "before" && moment.next) return tx("还没到第一个队形（{0} 开始）", formatTime(moment.next.start));
  if (moment.phase === "empty" || !moment.block) return tx("还没有队形");
  if (moment.phase === "move" && moment.next) {
    return tx("换位中：队形 {0} → 队形 {1}", moment.block.index, moment.next.index);
  }
  if (moment.phase === "gap") return tx("空档：队形 {0} 之后，这段没有识别到站定的队形", moment.block.index);
  if (moment.phase === "after") return tx("最后一个队形之后（队形 {0} 到 {1} 结束）", moment.block.index, formatTime(moment.block.end));
  const block = moment.block;
  return block.end > block.start ? `${block.name}　${formatTimeRange(block.start, block.end)}` : block.name;
}

/**
 * 复核页队形图上方的一句提醒：视频此刻不在任何一个站定的队形上时，说明下面画的是哪个队形、为什么和画面对不上。
 * 站定在队形里（或没有队形）时返回 null。
 */
export function describePlayheadAway(moment: StageMoment, canSnapshot = false): string | null {
  if (moment.phase === "hold" || moment.phase === "empty") return null;
  if (moment.phase === "before") return moment.next ? tx("视频还没到第一个队形（{0} 开始），下面先显示它", formatTime(moment.next.start)) : null;
  if (!moment.block) return null;
  if (moment.phase === "move" && moment.next) return tx("视频此刻正在换位（队形 {0} → 队形 {1}），下面仍是队形 {2}", moment.block.index, moment.next.index, moment.block.index);
  // 能「存此刻」时提示一句（审查 C-13：短到小屏一行放得下；不能存的项目不提不存在的按钮）。
  if (moment.phase === "gap") return canSnapshot ? tx("此刻没有站定的队形，可点「存此刻」记下") : tx("视频此刻没有站定的队形，下面仍是队形 {0}", moment.block.index);
  return tx("视频已经在最后一个队形之后，下面仍是队形 {0}", moment.block.index);
}

/** 上一个 / 下一个队形：换位或空档途中，"上一个"回到出发的队形，"下一个"去要到的队形。 */
export function neighbourBlock(timeline: TimelineBlock[], moment: StageMoment, direction: -1 | 1): TimelineBlock | null {
  if (timeline.length === 0) return null;
  if (moment.phase === "before") return timeline[0];
  if (!moment.block) return null;
  if (moment.phase === "after") return moment.block;
  if (moment.phase === "move" || moment.phase === "gap") return direction === 1 ? moment.next : moment.block;
  const index = moment.block.index - 1 + direction;
  return timeline[Math.max(0, Math.min(timeline.length - 1, index))];
}

/** 把时间条上的点击位置换成时间；宽度或时长无效返回 null。 */
export function trackTimeAt(locationX: number, width: number, duration: number): number | null {
  if (!(width > 0) || !(duration > 0) || !Number.isFinite(locationX)) return null;
  return Math.max(0, Math.min(1, locationX / width)) * duration;
}

/**
 * 触点在时间条里的横坐标。网页上的事件没有 locationX，只有 clientX：减去时间条左边缘
 * （和 VideoPanel 里的兜底写法一样）。两样都拿不到返回 NaN，trackTimeAt 会当作无效。
 */
export function trackPointerX(nativeEvent: { locationX?: number; clientX?: number }, trackLeft: number | undefined): number {
  if (typeof nativeEvent.clientX === "number" && typeof trackLeft === "number") return nativeEvent.clientX - trackLeft;
  return typeof nativeEvent.locationX === "number" ? nativeEvent.locationX : Number.NaN;
}

/** 点在队形块里就留在原处；点在块外、离最近的块不超过 tolerance 秒，就落到那个队形的代表时刻。 */
export function snapTimeToBlock(timeline: TimelineBlock[], time: number, tolerance: number): number {
  let best: TimelineBlock | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const block of timeline) {
    const distance = time < block.start ? block.start - time : time > block.end ? time - block.end : 0;
    if (distance < bestDistance) { best = block; bestDistance = distance; }
  }
  if (!best || bestDistance === 0 || bestDistance > tolerance) return time;
  return best.time;
}

/**
 * 时间条上方的编号分几行摆：块太窄放不下编号，就把编号放到块的正上方，挤的时候错开到下一行。
 * 返回每个编号所在的行（0 起）；所有行都放不下的是 -1（不显示）。centers 要按从左到右排好。
 */
export function assignLabelLanes(centers: number[], labelWidth: number, laneCount: number): number[] {
  const lastInLane: number[] = Array.from({ length: Math.max(0, laneCount) }, () => Number.NEGATIVE_INFINITY);
  return centers.map((center) => {
    const lane = lastInLane.findIndex((last) => center - last >= labelWidth);
    if (lane >= 0) lastInLane[lane] = center;
    return lane;
  });
}

/**
 * 小图上把叠在一起的人稍微推开，让每个编号都看得见（只影响小图的画法，不改队形数据）。
 * 没有人相碰时原样返回。
 */
export function spreadDancers<T extends { x: number; y: number }>(dancers: T[], minDistance: number): T[] {
  const points = dancers.map((dancer) => ({ x: dancer.x, y: dancer.y }));
  let moved = false;
  const pushed = new Set<number>();
  for (let pass = 0; pass < 12; pass += 1) {
    let touching = false;
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        let dx = points[j].x - points[i].x;
        let dy = points[j].y - points[i].y;
        let distance = Math.hypot(dx, dy);
        if (distance >= minDistance - 0.01) continue;
        if (distance < 0.01) {
          // 完全重合：按序号给一个固定方向，结果可重复。
          const angle = (i * 7 + j * 3) * 0.9;
          dx = Math.cos(angle); dy = Math.sin(angle); distance = 1;
        }
        const push = (minDistance - distance) / 2;
        points[i].x -= (dx / distance) * push; points[i].y -= (dy / distance) * push;
        points[j].x += (dx / distance) * push; points[j].y += (dy / distance) * push;
        pushed.add(i); pushed.add(j);
        touching = true;
      }
    }
    if (!touching) break;
    moved = true;
    // 被推开的人不推出舞台；没被碰到的人一步不动。
    const margin = minDistance / 2;
    pushed.forEach((index) => {
      const point = points[index];
      point.x = Math.max(Math.min(margin, dancers[index].x), Math.min(Math.max(100 - margin, dancers[index].x), point.x));
      point.y = Math.max(Math.min(margin, dancers[index].y), Math.min(Math.max(100 - margin, dancers[index].y), point.y));
    });
  }
  return moved ? dancers.map((dancer, index) => ({ ...dancer, x: points[index].x, y: points[index].y })) : dancers;
}

/** 一览卡片的间距，以及小图下面那行字占的高度（含内边距），算列数和画卡片共用。 */
export const OVERVIEW_CARD_GAP = 6;
export const OVERVIEW_CARD_EXTRA = 30;

/** 一览用几列：在 3–6 列里取能让全部卡片一屏放下的最少列数（卡片尽量大）；怎么都放不下就用 6 列，列表可滚动。 */
/** 一览小图卡片最窄多宽：再窄编号和小图就挤成一团（设计稿 M-08）。 */
export const OVERVIEW_CARD_MIN_WIDTH = 96;

export function overviewColumns(count: number, width: number, height: number): number {
  if (!(count > 0) || !(width > 0) || !(height > 0)) return 3;
  // 列数上限按宽度算：每张卡片不窄于 OVERVIEW_CARD_MIN_WIDTH（手机上通常 3 列），放不下一屏就上下滚动。
  const widest = Math.max(1, Math.min(6, Math.floor((width + OVERVIEW_CARD_GAP) / (OVERVIEW_CARD_MIN_WIDTH + OVERVIEW_CARD_GAP))));
  const fewest = Math.min(3, widest);
  for (let columns = fewest; columns <= widest; columns += 1) {
    const cardWidth = (width - OVERVIEW_CARD_GAP * (columns - 1)) / columns;
    const rows = Math.ceil(count / columns);
    if (rows * (cardWidth + OVERVIEW_CARD_EXTRA) + (rows - 1) * OVERVIEW_CARD_GAP <= height) return columns;
  }
  return widest;
}

/** 时间一下子变了这么多秒（或者往回走）就算跳转，不算连续播放。 */
const CONTINUOUS_STEP_SECONDS = 0.75;
const SEEK_TWEEN_MS = 240;

/**
 * 舞台上的人从上一个时间点的位置补间到新位置要用多久：连续播放时等于两次更新之间实际过去的时间
 * （夹在 60–400 毫秒），所以看起来是连续移动；跳转时用一小段固定时间滑过去。
 */
export function isTimeJump(fromTime: number, toTime: number): boolean {
  const delta = toTime - fromTime;
  return !(delta >= 0) || delta > CONTINUOUS_STEP_SECONDS;
}

export function stageTweenMs(fromTime: number, toTime: number, elapsedMs: number): number {
  if (isTimeJump(fromTime, toTime)) return SEEK_TWEEN_MS;
  return Math.max(60, Math.min(400, Number.isFinite(elapsedMs) ? elapsedMs : SEEK_TWEEN_MS));
}

const SEEK_SETTLE_SECONDS = 0.5;
const SEEK_SETTLE_MS = 1500;
const SEEK_SETTLE_MAX_SPEED = 2;

/**
 * 联动时舞台显示的时间。刚跳转完的 SEEK_SETTLE_MS 毫秒里，视频可能还在回报跳转前的旧时间：
 * 回报的时间不在"目标附近、或从目标往后正常播放能到的范围"里，舞台就先显示跳转的目标，不会弹回去。
 */
export function linkedDisplayTime(reported: number, pending: { target: number; at: number } | null, now: number): number {
  if (!pending) return reported;
  const elapsed = now - pending.at;
  if (!(elapsed <= SEEK_SETTLE_MS)) return reported;
  const ahead = reported - pending.target;
  const reachable = SEEK_SETTLE_SECONDS + (Math.max(0, elapsed) / 1000) * SEEK_SETTLE_MAX_SPEED;
  return ahead >= -SEEK_SETTLE_SECONDS && ahead <= reachable ? reported : pending.target;
}

/**
 * 时刻 t 该看哪个队形：已经开始的队形里最晚的那个（它之后的换位、空档也还算它）；还没到第一个队形时是第一个。
 * 复核页用它让队形图跟着视频走。
 */
export function blockAtTime(timeline: TimelineBlock[], time: number): TimelineBlock | null {
  if (timeline.length === 0 || !Number.isFinite(time)) return null;
  let current = timeline[0];
  for (const block of timeline) {
    // 已经过了开始时刻的算它；提前 0.25 秒算下一个，只在这一刻已经不在当前队形的站定段里时才用：
    // 否则队形的时刻正好是站定段最后一刻（下一个紧接着开始）时，选中它会立刻被下一个抢走。
    if (block === timeline[0] || block.start < time || (block.start <= time + 0.25 && time > current.end)) current = block;
    else break;
  }
  return current;
}
