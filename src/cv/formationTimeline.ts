import type { Formation, FormationDancer } from "../types/formation";
import { GUESSED_IDENTITY_CONFIDENCE } from "./identityFrames";
import { numberAfterSwaps, swapDancerPlacement } from "./swapRecords";
import { orderedBadges } from "./motion/badges";
import { occupyWithBridge } from "./slotOccupancy";
import {
  MIN_OWN_MOVE_SECONDS, anchoredPath, hasUsableTrajectory, nearestAt, ownMoveWindow, pathSpan, samplePath,
  MOVE_EPSILON, showsMove, transitionActiveSpans, transitionKey, travelOf, withinRouteSpeed,
  type TrajectoryMap, type TrajectoryPath, type TrajectoryPoint,
} from "./realTrajectories";

export { MOVE_EPSILON };

// 没有个人时钟的估位只在本次走动内生效。最终按屏幕实际采用的全组时钟复核速度，
// 衔接过快或到位时根本没在移动就保留原路线。
function estimatedRoute(path: TrajectoryPath, spans: readonly Span[]) {
  const estimate = path.estimate!;
  const span = spans.find(s => s.start <= estimate.standAt && estimate.standAt <= s.end);
  if (!span) return;
  const points = estimate.points.map(({ t,x,y,kind,weight }) => {
    const u = easedSpanProgress(spans,t);
    const ox = path.start.x+(path.end.x-path.start.x)*u, oy = path.start.y+(path.end.y-path.start.y)*u;
    const w = t > span.start && t < span.end ? weight : 0;
    return { t,kind,x: ox+(x-ox)*w,y: oy+(y-oy)*w };
  });
  if (!withinRouteSpeed(points, estimate.maxSpeed)) return;
  return points;
}

/**
 * 画出来的路线（activePoints，只覆盖这个人自己走动的那几秒）接到时间线的实际站位上，按轨迹缓存：
 * 端点不变时播放中每次刷新都复用同一份，不再每 0.1 秒给每个人重算整条线（审查 2026-11-30 建议 2）。
 * 没有 activePoints、退直线、或端点差太多（anchoredPath 退回直线）时是 null：这个人按直线在走动区间里挪。
 */
const activeCache = new WeakMap<TrajectoryPath, { key: string; spans?: readonly Span[]; route: { points: TrajectoryPoint[]; travelled: number } | null }>();
function drawnActivePath(path: TrajectoryPath, from: { x: number; y: number }, to: { x: number; y: number }, spans?: readonly Span[]): { points: TrajectoryPoint[]; travelled: number } | null {
  if (path.estimate && !spans) return null;
  if (!path.estimate && (path.fallback || !path.activePoints || path.activePoints.length < 2)) return null;
  const key = `${from.x},${from.y},${to.x},${to.y}`;
  const hit = activeCache.get(path);
  if (hit && hit.key === key && (!path.estimate || spans === hit.spans)) return hit.route;
  const unchanged = path.start.x === from.x && path.start.y === from.y && path.end.x === to.x && path.end.y === to.y;
  const anchored = path.continuous || ((path.videoClock || path.estimate) && unchanged) ? path : anchoredPath(path, from, to);
  const points = anchored.estimate && spans ? estimatedRoute(anchored,spans) : anchored.activePoints;
  const route = points && points.length >= 2 ? { points, travelled: travelOf(points) } : null;
  activeCache.set(path, { key, spans, route });
  return route;
}

/**
 * 队形时间线：每个队形在哪一段时间里站定（hold）。两段之间先停在上一个队形（gap：这段没有识别到站定的队形），
 * 到下一段开始前的最后一小段才换位（move）。给同步播放、位移动画和全曲一览共用。
 * 有真实轨迹时（2026-12-14 主人拍板「走位线只画真正走动的那几秒、另给一个看整段的开关」）只在真正走动的时段里换位：
 * 之前停在上一个队形（pre，「未换位」），之后已经到位（arrived，「已到位」）。
 * 「看整段的开关」（「完整路线」）不在这里：它只多画线（nextStep.routesFrom）。以前它另有一个时钟，整段都算换位，
 * 同一刻开和关时人站在两个地方，虚线也变成实线（盲审第十轮 3.10）。
 */

/** 换位最多占用下一个队形站定前的这么多秒；更早的空档停在上一个队形，不做慢速平移。 */
export const MAX_MOVE_SECONDS = 3;
/** 推算出来的站定段（手工队形、时间被改到原站定段之外的队形）至少这么长，时间条上不会塌成一个点。 */
export const MIN_HOLD_SECONDS = 1;
/** 手工队形之间没有分段信息：相邻两个队形的间隔里拿这一部分走位（不超过 MAX_MOVE_SECONDS），其余时间站定。 */
export const MANUAL_MOVE_FRACTION = 0.5;
/** 人把两个队形改得首尾相接时，至少留这么多秒给大家走过去（见 buildFormationTimeline）。 */
const MIN_WALK_SECONDS = 1;

type Span = { start: number; end: number };

export interface TimelineBlock {
  formationId: string;
  /** 从 1 开始的序号。 */
  index: number;
  /** 存着的名字原样带出；显示时用 displayFormationName(name, index) 换成当前界面语言和现在的序号。 */
  name: string;
  /** 站定的起止时间（秒）。 */
  start: number;
  end: number;
  /** true：站定段不是识别出来的，是按相邻队形的时间推算的（手工队形，或时间被改到原站定段之外）。 */
  estimated: boolean;
  /** true：没有识别出来的站定段（手工队形）：起止和排在第几都由人定，改时间可以越过别的队形（见 formationRangeProblem）。 */
  byHand?: boolean;
  /** true：起止是人亲手定的（Formation.startTime / endTime）。它的结束就是大家开始走的时刻（见 moveStartTime）。 */
  ownRange?: boolean;
  /** 人把开始 / 结束改到了识别出来的站定段之外或之内（差得看得出来）：量出来的走位要跟着改（见 shownWindow）。 */
  startMoved?: boolean;
  endMoved?: boolean;
  /** 给后一个队形让出了时间（走位的 1 秒，或后一个就加在它站着的那一段里），结束提前了；这里是原来的结束（人填的，或识别出来的）。 */
  endBeforeWalk?: number;
  /** true：它和前一个队形之间有一个队形被人删掉了，从前一个直接走过来（见 moveStartTime、transitionPaths）。 */
  afterDeleted?: boolean;
  /** 点回队形时的画面时刻。让出卡尾时留在有效段内，原始代表帧仍在 Formation.videoTime。 */
  time: number;
  dancers: FormationDancer[];
  needsReview: boolean;
}

export interface HoldSpan { linkedFormationId: string; startTime: number; endTime: number }

/** 起止时间差不到这么多秒就算没改：页面上按 0.1 秒显示和填写，识别出来的时刻更细。 */
const SAME_TIME_SECONDS = 0.1;
/** 一个队形最短这么长（秒）：比这还短就不成一段了。 */
const MIN_RANGE_SECONDS = 0.1;
/**
 * 推算出来的结束时间落在十分之一秒上：识别出来的时刻和页面填进来的都是这么细，除以二会多出一位
 * （盲审第八轮复查：0:54.9 加的队形，时间框里结束写成 0:57.45）。只往早取，不会伸进下一个队形；会塌成一个点时照原样。
 */
function onTenth(end: number, start: number): number {
  const tenth = Math.floor(end * 10 + 1e-6) / 10;
  return tenth - start >= MIN_RANGE_SECONDS - 1e-9 ? tenth : end;
}

/** 后一个队形从 nextStart 开始，从 start 站起的这一个要在哪一刻结束，大家才走得过去。 */
export function endMakingWay(start: number, nextStart: number): number {
  return onTenth(nextStart - Math.min(MIN_WALK_SECONDS, (nextStart - start) / 2), start);
}

/**
 * 每个队形至少要留住到哪一刻，别的队形不能在那之前开始。结束只是推算的（手工队形）会跟着让，只要不早过它自己的开始；
 * 给走位让出的 1 秒不算没了；后一个已经占着它结尾的，按现在让到哪里算。
 */
export function keptUntil<T extends Pick<TimelineBlock, "start" | "end" | "estimated" | "endBeforeWalk">>(timeline: readonly T[]): (block: T) => number {
  return (block) => {
    if (block.estimated) return block.start + MIN_RANGE_SECONDS;
    const next = timeline[timeline.indexOf(block) + 1];
    const whole = block.endBeforeWalk ?? block.end;
    return next && whole > next.start + 1e-6 ? block.end : whole;
  };
}

/** 人亲手定的起止时间（两个都是数、而且结束晚于开始才算数）。 */
export function ownRangeOf(formation: Pick<Formation, "startTime" | "endTime">): { start: number; end: number } | null {
  const { startTime, endTime } = formation;
  return typeof startTime === "number" && typeof endTime === "number" && Number.isFinite(startTime) && Number.isFinite(endTime) &&
    startTime >= 0 && endTime - startTime >= MIN_RANGE_SECONDS - 1e-9 ? { start: startTime, end: endTime } : null;
}

type FormationRangeProblem =
  /** 不是数，或开始早于 0。 */
  | { kind: "invalid" }
  /** 结束不晚于开始（或短于 MIN_RANGE_SECONDS）。 */
  | { kind: "too-short" }
  /**
   * 伸进了前一个队形：最早只能从 limit 开始。带 previousStart 的，前一个队形的结束时间只是推算的、会让开，
   * 拦住的是它的开始：说「前一个队形站到那时」就和列表上写的结束时间对不上（盲审第七轮复查 16）。
   */
  | { kind: "before-previous"; limit: number; previousStart?: number }
  /** 伸进了后一个队形：最晚只能到 limit。 */
  | { kind: "after-next"; limit: number };

/**
 * 这个队形能不能改成从 start 到 end：别的队形的起止时间不动，所以不能和它们重叠（两个队形之间留出来的时间是换位）。
 * - 识别出来的队形只能在前后两个队形之间改：它在视频里就是第几个，走位也是照着前后两个量的。
 * - 手工队形（byHand）只要那一段空着就行，可以越过别的队形，先后跟着时间走
 *   （盲审第八轮 4.1、2.1：填了一段空着的时间，却被「前一个队形站到那时」拦下来，想把两段对调只能删了重摆）。
 * 两段可以首尾相接（「一个八拍一个队形」就是这么填的）：走过去的 1 秒由时间线从前一个的结尾让出来（endBeforeWalk），
 * 界限仍按让之前的算；后一个本来就占着它结尾的（「添加」放不下时借的时间），按现在让到哪里算。
 * 能改返回 null；不能改返回原因和界限（界面拿去写成一句话）。timeline 是改之前的 buildFormationTimeline 结果。
 * 视频多长不管：队形可以排到视频结束之后，视频放完以后只播队形（主人 2026-12-25，盲审第六轮 2.1）。
 */
export function formationRangeProblem(
  timeline: ReadonlyArray<Pick<TimelineBlock, "formationId" | "start" | "end" | "estimated" | "byHand" | "endBeforeWalk">>,
  formationId: string,
  start: number,
  end: number,
): FormationRangeProblem | null {
  const index = timeline.findIndex((block) => block.formationId === formationId);
  if (index < 0 || !Number.isFinite(start) || !Number.isFinite(end) || start < 0) return { kind: "invalid" };
  // 原样确认不算改：页面自己给出的起止不该被拦下来（盲审第六轮 2.7：时间框不改直接点「确定」也报错）。
  if (Math.abs(start - timeline[index].start) < 1e-6 && Math.abs(end - timeline[index].end) < 1e-6) return null;
  if (end - start < MIN_RANGE_SECONDS - 1e-9) return { kind: "too-short" };
  const kept = keptUntil(timeline);
  const beforePrevious = (block: typeof timeline[number]): FormationRangeProblem => block.estimated
    ? { kind: "before-previous", limit: kept(block), previousStart: block.start }
    : { kind: "before-previous", limit: kept(block) };
  if (!timeline[index].byHand) {
    const previous = timeline[index - 1];
    const next = timeline[index + 1];
    if (previous && start < kept(previous) - 1e-6) return beforePrevious(previous);
    if (next && end > next.start + 1e-6) return { kind: "after-next", limit: next.start };
    return null;
  }
  const hit = timeline.findIndex((block, i) => i !== index && start < kept(block) - 1e-6 && end > block.start + 1e-6);
  if (hit < 0) return null;
  const block = timeline[hit];
  // 按现在的先后说。挪到前面去、只是结尾伸进了某一个里面的，在新的位置上它就是「后一个」。
  const entersFromBefore = start < block.start - 1e-6 && end <= kept(block) + 1e-6;
  return hit < index && !entersFromBefore ? beforePrevious(block) : { kind: "after-next", limit: block.start };
}

/**
 * duration：视频长度（知道的时候给）。最后一个队形是在视频里面开始的，推算出来的结束时间就不超过视频末尾：视频拖到最后
 * 加的队形，原来写成 0:47.87–0:48.87，比 0:48 的视频还长（盲审第六轮 2.7）。排在视频结束之后的队形不受这个限制
 *（主人 2026-12-25：视频放完后还能接着加队形）。
 * 人把两个队形改得首尾相接（或只差零点几秒）、或把一个队形加在前一个站着的那一段里时，前一个提前结束，留 MIN_WALK_SECONDS
 * 给大家走过去；前一个太短就让出一半。以前照填的算，换位的时间是 0，所有人一下跳过去，路线和目标圈也没了（盲审第九轮 3.2）。
 * 存着的起止不改：后一个挪走或删掉，前一个自己就回到原来的结束（盲审第十轮 2.4）。让不让只看时间，不看站位：
 * 以前站位一样就不让，拖一下后一个队形里的人，前一个填好的结束就悄悄早了 1 秒（盲审第十轮 2.1）。
 * 识别出来的两段本来就挨得近的不动，那是视频里真的走得快。
 * removed：人删掉的队形原来占的时段（run.identity.removedSpans）；前后两个队形之间夹着这样一段的，后一个标 afterDeleted。
 */
export function buildFormationTimeline(
  formations: Formation[],
  holds: HoldSpan[] | undefined,
  duration?: number | null,
  removed?: readonly Span[],
): TimelineBlock[] {
  const spans = new Map((holds ?? []).map((hold) => [hold.linkedFormationId, hold]));
  const differs = (mine: number, measured: number) => Math.abs(mine - measured) > SAME_TIME_SECONDS;
  const blocks = formations
    .filter((formation) => Number.isFinite(formation.videoTime))
    .map((formation): TimelineBlock & { detached: boolean } => {
      // 人亲手定过起止时间的，以它为准；否则用识别出来的站定段。
      const own = ownRangeOf(formation);
      const recognised = spans.get(formation.formationId);
      const span = own ? { startTime: own.start, endTime: own.end } : recognised;
      const valid = span && Number.isFinite(span.startTime) && Number.isFinite(span.endTime) &&
        span.startTime <= formation.videoTime + 1e-6 && span.endTime >= formation.videoTime - 1e-6;
      return {
        formationId: formation.formationId,
        index: 0,
        name: formation.name,
        // 没有可用的站定段（手工队形，或手动改过时间、已经不在原来的站定段里）：先只认它自己的时刻，下面再推算。
        start: valid ? span.startTime : formation.videoTime,
        end: valid ? span.endTime : formation.videoTime,
        estimated: !valid,
        ...(recognised ? {} : { byHand: true }),
        ...(valid && own ? { ownRange: true } : {}),
        ...(valid && own && recognised && differs(own.start, recognised.startTime) ? { startMoved: true } : {}),
        ...(valid && own && recognised && differs(own.end, recognised.endTime) ? { endMoved: true } : {}),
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
    if (!next) {
      // 后面没有队形了：站最短的一段；在视频里面开始的不超过视频末尾（离末尾太近时也至少留出能成一段的长度）。
      const limit = duration != null && duration > 0 && block.start < duration - 1e-6
        ? Math.max(duration, block.start + MIN_RANGE_SECONDS) : Number.POSITIVE_INFINITY;
      block.end = onTenth(Math.min(block.start + MIN_HOLD_SECONDS, limit), block.start);
      return;
    }
    const gap = Math.max(0, next.start - block.start);
    const move = Math.min(MAX_MOVE_SECONDS, gap * MANUAL_MOVE_FRACTION);
    // 时刻被改到下一个队形的站定段里面时 gap 是 0：先给最短站定时长，下面「不重叠」那一步在两个代表时刻的中点分开，
    // 不让它塌成 0 秒（盲审第五轮 3.2：队形 2 改到 0:14，显示成「0:14–0:14」）。
    block.end = onTenth(block.start + (!block.detached ? gap - move : gap > 0 ? Math.min(MIN_HOLD_SECONDS, gap) : MIN_HOLD_SECONDS), block.start);
  });
  // 相邻两段不重叠：这个间隔是人定的，前一个让；否则在两个代表时刻的中点分开。
  for (let i = 1; i < blocks.length; i += 1) {
    const previous = blocks[i - 1];
    const current = blocks[i];
    // 这个间隔是人定的：有一个是手工队形，或者识别出来的那个，挨着的这一头亲手改过。
    const byHand = (block: TimelineBlock, moved: boolean | undefined) => block.byHand === true || (block.ownRange === true && moved === true);
    const leave = endMakingWay(previous.start, current.start);
    if (!previous.estimated && current.start > previous.start + 1e-6 && (byHand(previous, previous.endMoved) || byHand(current, current.startMoved))) {
      if (previous.end > leave + 1e-6) {
        previous.endBeforeWalk = previous.end;
        previous.end = leave;
        // 检查页和时间条都要跳回本卡。在换位中途落下会把整卡对调误切成半段。
        previous.time = Math.min(previous.time,leave);
        if (!previous.byHand) previous.endMoved = true;
      }
    } else if (previous.end > current.start) {
      const middle = (previous.time + current.time) / 2;
      previous.end = Math.min(previous.end, middle);
      current.start = Math.max(current.start, middle);
    }
    if (removed?.some((span) => Math.min(span.end, current.start) - Math.max(span.start, previous.end) > SAME_TIME_SECONDS)) {
      current.afterDeleted = true;
    }
  }
  return blocks.map(({ detached: _detached, ...block }, index) => ({ ...block, index: index + 1 }));
}

/**
 * 从 previous 换到 current 的走位从哪一刻开始（没有真实轨迹可用时）。
 * - previous 的结束是人亲手定的：就从那一刻开始，一直走到 current 开始。一个队形是从几秒到几秒的一段（主人 2026-12-25），
 *   人写的「到 0:08」就是大家开始走的时刻（盲审第六轮 2.4：原来人停到 0:17 才动，中间标成「空档…没有识别到站定的队形」）。
 * - 两个队形之间有一个队形被人删掉了：也从 previous 结束一直走到 current 开始。那一段不是「没有识别到」，
 *   是人不要那个队形，空出来的时间都用来走（盲审第七轮 2.11）。
 * - 否则（识别出来的站定段）：只占 current 站定前的最后 MAX_MOVE_SECONDS 秒，前面那一段是没识别到站定队形的空档。
 */
export function moveStartTime(previous: TimelineBlock, current: TimelineBlock): number {
  return previous.ownRange || current.afterDeleted ? previous.end : Math.max(previous.end, current.start - MAX_MOVE_SECONDS);
}

/**
 * 这段过渡的真实轨迹（有可用的才返回）。两个队形之间有一个队形被人删掉了就不用：量到的路线会先走到被删的位置站几秒，
 * 再走去下一个（盲审第七轮 2.1），删掉的就是这一次。
 */
function transitionPaths(trajectories: TrajectoryMap | undefined, previous: TimelineBlock, current: TimelineBlock): ReadonlyMap<number, TrajectoryPath> | null {
  if (current.afterDeleted) return null;
  const paths = trajectories?.get(transitionKey(previous.formationId, current.formationId));
  return paths && hasUsableTrajectory(paths) ? paths : null;
}

/**
 * 某人自己的走动区间不足这么多秒时，以中点为中心扩到这么长，不会 0.4 秒冲 25 格（= realTrajectories.MIN_OWN_MOVE_SECONDS）。
 * 审查第 2 轮 A4：全组走动时段（transitionActiveSpans）已经把扩出来的这一秒包进去，所以扩完一定落在一段走动时段里、
 * 不会扩进时间条上的「原地」（收尾 F3：原来 activeMoment 里另按 spansAround 夹一层，和这一条重复、撤掉也不变，已删）。
 */
export const MIN_DANCER_MOVE_SECONDS = MIN_OWN_MOVE_SECONDS;

/**
 * 一段过渡怎么播：
 * - linear：没有可用的真实轨迹，或没人有走动段——空档 + 最后 MAX_MOVE_SECONDS 秒直线换位（原来的做法）；
 * - active：全组走动区间里换位；spans 是其中真正有人在走的几段（时间条画换位线，段与段之间画「原地」）。
 *   clock 把画面上的时刻和量到的时刻对起来（人改过起止时两者不同，见 retime）；spans 是量到的时刻。
 */
type TransitionPlan =
  | { mode: "linear"; moveStart: number }
  | { mode: "active"; paths: ReadonlyMap<number, TrajectoryPath>; clock: Clock; spans: Span[] };

/** 量到的 measured 这一段在画面上占 shown 这一段；没改过时间的过渡两段相同。 */
interface Clock { measured: Span; shown: Span }

/** 把时刻 t 从 from 这一段按比例换到 to 这一段（两段相同时原样返回，段外按同样的比例往外推）。 */
function mapTime(t: number, from: Span, to: Span): number {
  if (from.start === to.start && from.end === to.end) return t;
  if (Math.abs(t - from.end) < 1e-9) return to.end;
  return to.start + (t - from.start) * (to.end - to.start) / (from.end - from.start);
}

/**
 * 人把上一个队形的结束或下一个队形的开始改了：量到的走位跟着改到新的时间里，路线不变。
 * - 结束改到哪一刻，大家就从那一刻开始走（主人 2026-12-25：一个队形是从几秒到几秒的一段）；开始改到哪一刻，大家就在那一刻到位；
 * - 没改的那一头留在量到的时刻：提前结束时多出来的时间都用在走位上；推迟结束时先保住原来的走位用时，放得下就往后顺延。
 * 盲审第七轮 2.2：三角形的结束从 0:40.4 改到 0:37，人还是站到 0:40 才走，标着「未换位」；改晚了又先跳到半路上再赶去下一个。
 */
function retime(previous: TimelineBlock, current: TimelineBlock, measured: Span): Clock {
  const length = measured.end - measured.start;
  let { start, end } = measured;
  if (current.startMoved) end = current.start;
  if (previous.endMoved) start = previous.end;
  else if (current.startMoved) start = Math.max(previous.end, Math.min(start, end - length));
  if (previous.endMoved && !current.startMoved) end = Math.min(current.start, Math.max(end, start + length));
  return { measured, shown: end > start && length > 0 ? { start, end } : measured };
}

/** 量到的轨迹覆盖哪一段（同一段过渡里每个人的轨迹起止相同）。 */
function measuredRange(paths: ReadonlyMap<number, TrajectoryPath>): Span | null {
  for (const path of paths.values()) if (path.points.length >= 2) return pathSpan(path);
  return null;
}

/** 同一段过渡的走动时段按轨迹表缓存：播放中每 0.1 秒算一次舞台，不重复合并。 */
const spansCache = new WeakMap<ReadonlyMap<number, TrajectoryPath>, { key: string; spans: Span[] }>();
function activeSpans(paths: ReadonlyMap<number, TrajectoryPath>, start: number, end: number): Span[] {
  const key = `${start},${end}`;
  const hit = spansCache.get(paths);
  if (hit && hit.key === key) return hit.spans;
  // 走动时段来自 realTrajectories.transitionActiveSpans（返工 2：多段走动，中间夹着原地停顿）。长度为 0 的段不算。
  const spans = transitionActiveSpans(paths, start, end).filter((span) => span.end > span.start);
  spansCache.set(paths, { key, spans });
  return spans;
}

function transitionPlan(previous: TimelineBlock, current: TimelineBlock, trajectories?: TrajectoryMap): TransitionPlan {
  const paths = transitionPaths(trajectories, previous, current);
  if (paths) {
    // 起止没改过时，量到的就是两个队形之间这一段。
    const measured = (previous.endMoved || current.startMoved ? measuredRange(paths) : null) ?? { start: previous.end, end: current.start };
    const spans = activeSpans(paths, measured.start, measured.end);
    // 视频时间直接对应逐帧坐标。走动段只决定时间条和起步提示，不能据此压缩采样时钟。
    if (!previous.endMoved && !current.startMoved && !current.afterDeleted &&
        (spans.length || [...paths.values()].every(p=>p.poseInterval)) && [...paths.values()].some(path=>path.videoClock)) {
      return { mode: "active", paths, clock: { measured, shown: measured }, spans };
    }
    // 全组走动区间 = 第一段开始到最后一段结束（同 transitionActiveWindow）。
    if (spans.length > 0) {
      return { mode: "active", paths, clock: retime(previous, current, { start: spans[0].start, end: spans[spans.length - 1].end }), spans };
    }
  }
  return { mode: "linear", moveStart: moveStartTime(previous, current) };
}

/**
 * 换位从哪一刻开始：有真实轨迹的过渡是全组走动区间的开始；
 * 没有轨迹（或全部退回直线、没人有走动段）时照旧只占最后 MAX_MOVE_SECONDS 秒。
 */
export function transitionStartTime(previous: TimelineBlock, current: TimelineBlock, trajectories?: TrajectoryMap): number {
  const plan = transitionPlan(previous, current, trajectories);
  return plan.mode === "active" ? plan.clock.shown.start : plan.moveStart;
}

// 换号只改变这一刻显示给人的号码。编辑走位、路线预告及计时在出发时
// 的编号下计算，避免让两个原本分开的舞者在切点前后互相穿过。
function arrival(previous:TimelineBlock,current:TimelineBlock,trajectories?:TrajectoryMap) {
  const displayed=holdPositions(current,current.start,trajectories);
  const cut=trajectories?.labelCuts?.get(transitionKey(previous.formationId,current.formationId));
  return cut ? swapDancerPlacement(displayed,cut.a,cut.b,true) : displayed;
}

/**
 * 这个人自己从哪一刻起步（画面上的时刻，人改过起止的已经换算好）。和 stageAtTime 走的一致：
 * 走动段里按自己的走动区间走（太短的扩到 1 秒）；没有路线可走的跟着直线那一套。
 */
export function dancerLeaveTime(previous: TimelineBlock, current: TimelineBlock, id: number, trajectories?: TrajectoryMap): number {
  const plan = transitionPlan(previous, current, trajectories);
  if (plan.mode === "linear") return plan.moveStart;
  const { measured, shown } = plan.clock;
  const origin = holdPositions(previous, previous.end, trajectories).find((dancer) => dancer.id === id);
  const target = arrival(previous,current,trajectories).find((dancer) => dancer.id === id);
  const path = origin && target ? plan.paths.get(id) : undefined;
  const departure = path?.estimatedLeaveAt ?? path?.leaveAt;
  if (path?.videoClock && departure !== undefined) return mapTime(departure, measured, shown);
  const points = path ? drawnActivePath(path, origin!, target!)?.points : undefined;
  if (!points) return shown.start;
  return mapTime(dancerMoveWindow({ start: points[0].t, end: points[points.length - 1].t }, measured).start, measured, shown);
}

export type TimelineSegmentKind = "before" | "hold" | "gap" | "still" | "move" | "after";

export interface TimelineSegment {
  /**
   * before：第一个队形之前；hold：站定；gap：没有识别到站定的队形，停在上一个；move：换位；
   * still：原地——过渡里没人在走的时段（还没换位、几次走动之间的停顿、已经到位）；after：最后一个队形之后。
   */
  kind: TimelineSegmentKind;
  start: number;
  end: number;
  /** hold 是站定的队形；gap / move 是出发的队形；still 在最后一次走动之前是出发的队形、之后（已到位）是要到的队形；after 是最后一个队形。 */
  block: TimelineBlock | null;
  /** gap / move / before、还没到位的 still 时要去的队形。卡内仍在走时 move 没有下一张。 */
  next: TimelineBlock | null;
}

/**
 * 把整段时长切成首尾相接的几种时段（长度为 0 的不列），时间条和统计共用。
 * 给了真实轨迹时：只有真正走动的几段是 move，其余是 still。
 */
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
      const plan = transitionPlan(previous, block, trajectories);
      if (plan.mode === "active") {
        let cursor = previous.end;
        plan.spans.forEach((span) => {
          const start = mapTime(span.start, plan.clock.measured, plan.clock.shown);
          const end = mapTime(span.end, plan.clock.measured, plan.clock.shown);
          push("still", cursor, start, previous, block);
          push("move", start, end, previous, block);
          cursor = end;
        });
        push("still", cursor, block.start, block, null);
      } else {
        push("gap", previous.end, plan.moveStart, previous, block);
        push("move", plan.moveStart, block.start, previous, block);
      }
    }
    const held = trajectories?.holds?.get(block.formationId);
    let cursor = block.start;
    if (held?.size && !block.estimated && !block.ownRange && [...held.values()].every(p=>p.poseInterval)) {
      for (const span of activeSpans(held,block.start,block.end)) {
        push("hold", cursor, span.start, block, null);
        push("move", span.start, span.end, block, null);
        cursor = span.end;
      }
    }
    push("hold", cursor, block.end, block, null);
  });
  const last = timeline[timeline.length - 1];
  push("after", last.end, Math.max(last.end, Number.isFinite(duration) ? duration : 0), last, null);
  return segments;
}

/**
 * 图例里和时间条有关的两项要不要列（审查第 2 轮 A6）：按时间条同一套时段（timelineSegments）看实际有没有。
 * 不用真实轨迹（直线走位、手工项目）时不列「原地」；「空档」也看时间条上实际有没有
 *（盲审第六轮 2.4：手工项目的时间条上没有空档，图例却列着「空档：没有识别到站定的队形」）。
 */
export function legendTrackKinds(
  timeline: TimelineBlock[],
  options: { realPaths: boolean; trajectories?: TrajectoryMap },
): { still: boolean; gap: boolean } {
  const kinds = new Set(timelineSegments(timeline, 0, options.realPaths ? options.trajectories : undefined)
    .map((segment) => segment.kind));
  return { still: options.realPaths && kinds.has("still"), gap: kinds.has("gap") };
}

/** 每种时段一共多少秒。 */
export function phaseTotals(timeline: TimelineBlock[], duration: number, trajectories?: TrajectoryMap): Record<TimelineSegmentKind, number> {
  const totals: Record<TimelineSegmentKind, number> = { hold: 0, move: 0, gap: 0, still: 0, before: 0, after: 0 };
  timelineSegments(timeline, duration, trajectories).forEach((segment) => { totals[segment.kind] += segment.end - segment.start; });
  return totals;
}

export interface DancerMove {
  id: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** 有真实轨迹时：这段过渡的整条路线（已接到 from / to），画线用；点的 kind 区分看到的 / 补的 / 可疑的。 */
  path?: TrajectoryPoint[];
  estimatedDeparture?: true;
}

export interface StageMoment {
  /** 仅跟看页使用。局部编辑范围里按原卡画，接点外渐变回视频的透视。 */
  cameraMix?: number;
  /** 只有首张卡开始前的真实视频观测才有此项。缺人不代表已经下场。 */
  opening?: "observed" | "estimate" | "unknown";
  /** 末卡保留，视频尾部连续没有检测到人。 */
  ending?: true;
  /** 同步看含问号的过渡。缺席仅表示这一帧没有可靠位置，不能当成下场。 */
  observed?: { missing: number; routeIds: number[] };
  /**
   * hold：站定在某个队形；move：正在从 block 换到 next；gap：停在 block，这段没有识别到站定的队形；
   * pre：有真实轨迹、还没开始走（停在 block，「未换位」）；arrived：已经走到 block、还没到它的站定段（「已到位」）；
   * before：还没到第一个队形（舞台上预先摆着它）；after：最后一个队形已经结束；empty：没有队形。
   */
  phase: "hold" | "move" | "gap" | "pre" | "arrived" | "before" | "after" | "empty";
  dancers: FormationDancer[];
  /** hold 时是当前队形；move / gap / pre 时是出发的队形；arrived 时是已经到了的（后一个）队形；after 时是最后一个队形；before 时没有。 */
  block: TimelineBlock | null;
  /** move / gap / pre 时要去的队形；before 时是第一个队形。 */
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

/** 播放器可能把 31.1 报成 31.0999999。舞台、选卡和纠错共用同一毫秒容差。 */
export function snapToTimelineBoundary(timeline: readonly Span[], time: number): number {
  for (const block of timeline) {
    if (Math.abs(block.start - time) < TIME_EPSILON) return block.start;
    if (Math.abs(block.end - time) < TIME_EPSILON) return block.end;
  }
  return time;
}

/**
 * 开场标签与舞台共用同一采样选择，但视频与舞台拆开播放时各用自己的时刻。
 */
export function openingAt(timeline: readonly TimelineBlock[], time: number, trajectories?: TrajectoryMap): StageMoment | null {
  const lead = trajectories?.opening;
  const first = timeline[0];
  if (!lead || !first || first.formationId !== lead.formationId || first.start !== lead.until ||
      !(time >= 0 && time < first.start) || snapToTimelineBoundary(timeline, time) >= first.start) return null;
  const sample = nearestAt(lead.samples, time);
  const dancers = Math.abs(sample.t - time) <= .55 * lead.step ? sample.dancers : [];
  return { phase: "before", block: null, next: first, moves: [], dancers, progress: 0,
    opening: !dancers.length ? "unknown" : sample.estimated ? "estimate" : "observed" };
}

/** 舞台和视频分别按自己的播放时刻取同一份实测。两端的站定时刻仍属于原卡。 */
export function transitionObservationAt(timeline: TimelineBlock[], time: number, trajectories?: TrajectoryMap) {
  if (!trajectories?.observed || !Number.isFinite(time)) return null;
  const t = snapToTimelineBoundary(timeline, time);
  for (let i = 1; i < timeline.length; i += 1) {
    const previous = timeline[i - 1], current = timeline[i];
    if (t <= previous.end || t >= current.start) continue;
    const edge = trajectories.observed.get(transitionKey(previous.formationId, current.formationId));
    if (!edge || current.afterDeleted || previous.ownRange || current.ownRange ||
        previous.end !== edge.start || current.start !== edge.end) return null;
    const nearest = nearestAt(edge.samples, t);
    const sample = Math.abs(nearest.t - t) <= .55 * edge.step ? nearest : null;
    const dancers = sample?.dancers ?? [];
    return { dancers, observed: { missing: edge.count - dancers.length, routeIds: sample?.routeIds ?? [] } };
  }
  return null;
}

/**
 * 时刻 t 舞台上每个人在哪。不给真实轨迹时与原来完全一样（空档 + 最后 3 秒直线换位）。
 * 给了真实轨迹（realTrajectories.buildTrajectories；镜像时先 mirrorTrajectories）时：
 * 只在全组走动区间里换位（activeMoment）；没人有走动段的过渡照旧。
 */
export function stageAtTime(timeline: TimelineBlock[], time: number, trajectories?: TrajectoryMap): StageMoment {
  const moment = stageAtTimeCore(timeline, time, trajectories);
  return trajectories?.bridges?.length ? withBridges(moment, time, trajectories.bridges) : moment;
}

/**
 * D10o R3 → D10x → D10y：点选升出的 shape 卡上缺号的人，在两侧实名卡之间按跨卡路线显示。
 * 占位裁决统一走 cv/slotOccupancy.occupyWithBridge：
 * - 匿名位合法记录 fromDancerId === bridge.dancer.id 时精确顶掉；
 * - 无来源或他人的匿名位绝不猜测顶替；
 * - 已有完整观察人数（fullCount）时不额外追加，实际有缺口时才补入。
 */
function withBridges(moment: StageMoment, time: number, bridges: NonNullable<TrajectoryMap["bridges"]>): StageMoment {
  let dancers = moment.dancers;
  const observedTotal = moment.observed ? moment.dancers.length + moment.observed.missing : undefined;
  for (const bridge of bridges) {
    if (!(time > bridge.from + 1e-6 && time < bridge.to - 1e-6)) continue;
    if (dancers.some(d => d.id === bridge.dancer.id && !d.unidentified)) continue;
    const at = samplePath(bridge.path, time);
    const kind = nearestAt(bridge.path.points, time).kind;
    const shown: FormationDancer = { ...bridge.dancer, x: at.x, y: at.y, ...(kind !== "seen" ? { depthUncertain: true } : {}) };
    const fullCount = observedTotal ?? bridge.fullCount;
    dancers = occupyWithBridge(dancers, shown, fullCount);
  }
  if (dancers === moment.dancers) return moment;
  const observed = moment.observed && {
    ...moment.observed,
    missing: Math.max(0, moment.observed.missing + moment.dancers.length - dancers.length),
  };
  return { ...moment, dancers, ...(observed ? { observed } : {}) };
}

function stageAtTimeCore(timeline: TimelineBlock[], time: number, trajectories?: TrajectoryMap): StageMoment {
  const previous = cardMoment(timeline, time, trajectories);
  const motion = trajectories?.motion;
  if (!motion) return previous;
  const t=snapToTimelineBoundary(timeline,time);
  const mix=motion.regions && Number.isFinite(t) ? motion.regions.projection(t) : 1;
  const shown=mix===1 ? previous : {...previous,cameraMix:mix};
  const dancers=motion.show(timeline,t,previous.dancers,motion.mirrored);
  if (dancers===previous.dancers) return shown;
  const observed=previous.observed && {...previous.observed,
    missing:Math.max(0,previous.observed.missing+previous.dancers.length-dancers.length)};
  return { ...shown,dancers,...(observed ? {observed} : {}) };
}

function cardMoment(timeline: TimelineBlock[], time: number, trajectories?: TrajectoryMap): StageMoment {
  const planned = plannedMoment(timeline, time, trajectories);
  const block = planned.block;
  if (planned.phase === "hold" && block && !block.ownRange && !block.estimated && block.needsReview) {
    const hints = trajectories?.heldHints?.get(block.formationId);
    if (hints) {
      const sample = nearestAt(hints.samples,time);
      if (sample.ids.length && Math.abs(sample.t-time) <= .55*hints.step) return {
        ...planned, dancers: planned.dancers.map(d => d.trackingState === "lost" && !d.unidentified && sample.ids.includes(d.id)
          ? { ...d, trackingState: "tracked", identityConfidence: GUESSED_IDENTITY_CONFIDENCE } : d),
      };
    }
  }
  const observed = transitionObservationAt(timeline, time, trajectories);
  // moves 也用于提前预告整段走位，不能用某一帧的暂时遮挡改写。页面只画当前有证据的路线。
  return observed ? { ...planned, ...observed } : planned;
}

/** 卡面和一览保留原位。进出路线用两端的站位，段内按实测时间播放。 */
function holdPositions(block: TimelineBlock, t: number, trajectories?: TrajectoryMap) {
  const paths = trajectories?.holds?.get(block.formationId);
  if (!paths || block.estimated || block.ownRange) return block.dancers;
  return block.dancers.map(d => {
    const path = paths.get(d.id);
    if (!path) return d;
    const point = samplePath(path, t);
    const sampleTime = Math.max(block.start, Math.min(t, block.end));
    const sample = nearestAt(path.points, sampleTime);
    const gap = Math.abs(sample.t - sampleTime);
    // 代表帧的位置警告留在该帧。穿过造型时的其余实测帧按各自的可见性显示。
    if (path.poseInterval && sampleTime!==block.time && gap<TIME_EPSILON) {
      return {...d,...point,depthUncertain:sample.kind!=="seen"};
    }
    return { ...d, ...point, ...(gap > .15 ? { depthUncertain: true } : {}) };
  });
}

export function emptyEndingAt(timeline: readonly TimelineBlock[], time: number, trajectories?: TrajectoryMap): boolean {
  const end = trajectories?.ending, last = timeline[timeline.length - 1];
  return !!end && !!last && !last.ownRange && !last.estimated && last.formationId === end.formationId &&
    time > last.end && time >= end.from && time <= end.until + TIME_EPSILON;
}

// 造型只切开显示时间，不切断个人走位。沿整步经过的卡和边逐段核对原时钟。
function heldMoves(line: TimelineBlock[], block: TimelineBlock, t: number, tracks?: TrajectoryMap): DancerMove[] {
  const held=tracks?.holds?.get(block.formationId), motion=tracks?.motion;
  if (!held || !motion) return [];
  const index=line.indexOf(block), moves:DancerMove[]=[];
  for (const [id,path] of held) {
    const interval=path.poseInterval, step=interval?.moves.find(s=>s.start<=t && t<=s.end);
    if (!interval || !step || step.start<interval.start || step.end>interval.end) continue;
    let first=index,last=index;
    while (first>0 && line[first].start>step.start) first--;
    while (last+1<line.length && line[last].end<step.end) last++;
    if (line[first].start>step.start || line[last].end<step.end) continue;
    const matches=(p?:TrajectoryPath, start?:number, end?:number)=>{
      const span=p?.poseInterval;
      return p?.continuous && p.videoClock && p.points[0]?.t===start && p.points[p.points.length-1]?.t===end &&
        span && span.start===interval.start && span.end===interval.end &&
        span.moves.some(s=>s.start===step.start && s.end===step.end);
    };
    let valid=true;
    for (let i=first;i<=last;i++) {
      const b=line[i];
      if (b.estimated || b.byHand || b.ownRange || (i>first && b.afterDeleted) ||
          !b.dancers.some(d=>d.id===id && !d.unidentified && d.trackingState!=="lost") ||
          (b.end>step.start && b.start<step.end && !matches(tracks.holds?.get(b.formationId)?.get(id),b.start,b.end))) {
        valid=false;
        break;
      }
      if (i===last) break;
      const next=line[i+1], key=transitionKey(b.formationId,next.formationId);
      if (tracks.labelCuts?.has(key) || !matches(tracks.get(key)?.get(id),b.end,next.start)) {
        valid=false;
        break;
      }
    }
    if (!valid) continue;
    const points=motion.leg(id,step.start,step.end);
    if (!points || points.length<2) continue;
    const route=points.map((p):TrajectoryPoint=>({t:p.t,x:motion.mirrored ? 100-p.x : p.x,y:p.y,kind:p.estimated?"filled":"seen"}));
    if (!showsMove(route[0],route[route.length-1],travelOf(route))) continue;
    moves.push({id,from:route[0],to:route[route.length-1],path:route,
      ...(points[0].estimated || step.start<interval.start+TIME_EPSILON ? {estimatedDeparture:true as const} : {})});
  }
  return moves;
}

function plannedMoment(timeline: TimelineBlock[], time: number, trajectories?: TrajectoryMap): StageMoment {
  if (timeline.length === 0) {
    return { phase: "empty", dancers: [], block: null, next: null, progress: 0, moves: [] };
  }
  const t = snapToTimelineBoundary(timeline, Number.isFinite(time) ? time : 0);
  const still = (phase: StageMoment["phase"], shown: TimelineBlock, block: TimelineBlock | null, next: TimelineBlock | null): StageMoment =>
    ({ phase, dancers: holdPositions(shown, t, trajectories), block, next, progress: 0,
      moves: phase==="hold" ? heldMoves(timeline,shown,t,trajectories) : [] });
  const first = timeline[0];
  const last = timeline[timeline.length - 1];
  if (t < first.start) return openingAt(timeline, t, trajectories) ?? still("before", first, null, first);
  if (t <= first.end) return still("hold", first, first, null);
  if (t > last.end) return emptyEndingAt(timeline, t, trajectories)
    ? { phase: "after", block: last, next: null, dancers: [], progress: 0, moves: [], ending: true }
    : still("after", last, last, null);
  for (let i = 1; i < timeline.length; i += 1) {
    const previous = timeline[i - 1];
    const current = timeline[i];
    if (t >= current.start) {
      if (t <= current.end) return still("hold", current, current, null);
      continue;
    }
    const plan = transitionPlan(previous, current, trajectories);
    const from = holdPositions(previous, previous.end, trajectories);
    const to = arrival(previous,current,trajectories);
    const cut=trajectories?.labelCuts?.get(transitionKey(previous.formationId,current.formationId));
    const display=(moment:StageMoment):StageMoment=>!cut || t+1e-6<cut.time ? moment : {
      ...moment,dancers:swapDancerPlacement(moment.dancers,cut.a,cut.b,true),
      moves:moment.moves.map(m=>({...m,id:numberAfterSwaps([cut],t,m.id)})),
    };
    if (plan.mode === "active") {
      // 造型拆分后可能有一整段无人移动，不能改走直线换位。
      if (!plan.spans.length) return display(still("pre", previous, previous, current));
      return display(activeMoment(previous, current, plan.paths, plan.clock.measured, plan.spans, mapTime(t, plan.clock.shown, plan.clock.measured), from, to));
    }
    const { moveStart } = plan;
    if (t < moveStart) return display(still("gap", previous, previous, current));
    const span = current.start - moveStart;
    const progress = span > 0 ? (t - moveStart) / span : 1;
    const eased = easeInOut(progress);
    const before = new Map(from.map((dancer) => [dancer.id, dancer]));
    // 整队都退回直线时，仍需区分自动估位和用户选择的直线。删卡不沿用原路径。
    const estimates = current.afterDeleted ? undefined : trajectories?.get(transitionKey(previous.formationId, current.formationId));
    const moves: DancerMove[] = [];
    const dancers = to.map((dancer) => {
      const origin = before.get(dancer.id);
      if (!origin || dancer.unidentified || origin.unidentified) return dancer;
      if (Math.hypot(dancer.x - origin.x, dancer.y - origin.y) > MOVE_EPSILON) {
        moves.push({ id: dancer.id, from: { x: origin.x, y: origin.y }, to: { x: dancer.x, y: dancer.y } });
      }
      return { ...dancer, x: origin.x + (dancer.x - origin.x) * eased, y: origin.y + (dancer.y - origin.y) * eased,
        ...(estimates?.get(dancer.id)?.estimatedPosition ? { depthUncertain: true } : {}) };
    });
    return display({ phase: "move", dancers, block: previous, next: current, progress, moves });
  }
  return still("after", last, last, null);
}

/**
 * 某人自己走的那几秒：他的 activePoints 的起止（= leaveAt / arriveAt）；
 * 不足 MIN_DANCER_MOVE_SECONDS 秒的以中点为中心扩到这么长，再夹进 range（range 更短时就是整个 range）。
 * range 传全组走动区间：扩出来的这一秒 transitionActiveSpans 已经包进走动时段（审查第 2 轮 A4），不会落进「原地」。
 */
export function dancerMoveWindow(own: Span, range: Span): Span {
  return ownMoveWindow(own, range);
}

/** 路线上时刻 t 的位置（相邻两点线性插值；超出范围取端点）。 */
function sampleRoute(points: TrajectoryPoint[], t: number): { x: number; y: number } {
  return samplePath({ points, start: points[0], end: points[points.length - 1] }, t);
}

/**
 * 两个队形之间的时刻 t（有真实轨迹、有人有走动段）：
 * - t 在全组走动区间 window 之前：pre，舞台停在上一个队形；之后：arrived，已经是下一个队形的站位；
 * - 时刻都是量到的时刻：人改过起止的过渡，调用的地方先用 clock 换算过来；
 * - window 里：每人按自己的走动区间（dancerMoveWindow：不足 1 秒的扩到 1 秒，扩出的这一秒在走动时段里）沿 activePoints 按时间走，
 *   之前停在起点、之后停在终点；
 *   没有 activePoints 的人（原地不动、退直线、端点差太多）起止不同就只在 spans（真正有人在走的几段）里直线挪过去，
 *   几段走动之间的停顿（时间条上的「原地」）不动（审查第 1 轮建议 1），每段各自缓入缓出（easedSpanProgress，第 2 轮 A5）；
 *   spans 已经够长，不会快过 NO_ROUTE_MAX_SPEED（收尾 F1，transitionActiveSpans）。
 *   画线：有 activePoints 的人画他自己的那段路线（从头到尾），其余要挪的人画直线。
 * 停顿时舞台上方仍写「换位中」：人还在两个队形之间。
 */
function activeMoment(previous: TimelineBlock, current: TimelineBlock, paths: ReadonlyMap<number, TrajectoryPath>,
  window: Span, spans: readonly Span[], t: number, from: FormationDancer[], to: FormationDancer[]): StageMoment {
  if (t < window.start) return { phase: "pre", dancers: from, block: previous, next: current, progress: 0, moves: [] };
  if (t > window.end) return { phase: "arrived", dancers: to, block: current, next: null, progress: 0, moves: [] };
  const span = window.end - window.start;
  const progress = span > 0 ? (t - window.start) / span : 1;
  const eased = easedSpanProgress(spans, t);
  const before = new Map(from.map((dancer) => [dancer.id, dancer]));
  const moves: DancerMove[] = [];
  const dancers = to.map((dancer) => {
    const origin = before.get(dancer.id);
    if (!origin || dancer.unidentified || origin.unidentified) return dancer;
    const path = paths.get(dancer.id);
    const route = path ? drawnActivePath(path, origin, dancer, spans) : null;
    if (route) {
      const points = route.points;
      const own = { start: points[0].t, end: points[points.length - 1].t };
      const mine = dancerMoveWindow(own, window);
      // 位置跟随实测时，原地晃动的累计路程不能变成走位线或起步提示。
      const still = path?.videoClock && path.leaveAt === undefined;
      const start=path?.continuous ? points[0] : origin;
      const end=path?.continuous ? points[points.length-1] : dancer;
      const cue=path?.cuePoints;
      const length=still ? 0 : cue ? travelOf(cue) : route.travelled;
      if (path?.observedDeparture || showsMove(cue?.[0]??start,cue?.[cue.length-1]??end,length)) {
        const guessed = path?.videoClock && (path.estimatedLeaveAt !== undefined || path.leaveAt === undefined ||
          nearestAt(cue??points, path.leaveAt).kind !== "seen" || path.leaveAt < points[0].t + TIME_EPSILON);
        moves.push({ id: dancer.id, from: { x: start.x, y: start.y }, to: { x: end.x, y: end.y }, path: points,
          ...(guessed || path?.estimatedPosition ? { estimatedDeparture: true as const } : {}) });
      }
      if (t <= mine.start) return { ...dancer, x: points[0].x, y: points[0].y };
      if (t >= mine.end) return { ...dancer, x: points[points.length - 1].x, y: points[points.length - 1].y };
      const u = (t - mine.start) / (mine.end - mine.start);
      // 扩过区间的人把自己的路线按时间均匀拉长到扩后的区间里；没扩的人 tau 就是 t。
      const at = own.end > own.start
        ? sampleRoute(points, own.start + u * (own.end - own.start))
        : { x: points[0].x + (points[points.length - 1].x - points[0].x) * u, y: points[0].y + (points[points.length - 1].y - points[0].y) * u };
      return { ...dancer, x: at.x, y: at.y, ...(path?.estimatedPosition ? { depthUncertain: true } : path?.videoClock ? {
        depthUncertain: nearestAt(points, t).kind !== "seen",
      } : {}) };
    }
    if (Math.hypot(dancer.x - origin.x, dancer.y - origin.y) > MOVE_EPSILON) {
      moves.push({ id: dancer.id, from: { x: origin.x, y: origin.y }, to: { x: dancer.x, y: dancer.y } });
    }
    return { ...dancer, x: origin.x + (dancer.x - origin.x) * eased, y: origin.y + (dancer.y - origin.y) * eased,
      ...(path?.estimatedPosition ? { depthUncertain: true } : {}) };
  });
  return { phase: "move", dancers, block: previous, next: current, progress, moves };
}

/**
 * 没有 activePoints 的人在时刻 t 的位置进度（0..1，已缓动；审查第 2 轮 A5）：
 * - 按段长累计的进度 c（停顿不计时）：第 k 段走完时 c = 前 k 段时长之和 ÷ 总时长；
 * - 每段的起止取 easeInOut(c)，所以停顿时停的位置和以前（easeInOut 套在累计进度上）完全一样；
 * - 段内各自 easeInOut，段首段尾速度都是 0，不再「最快的速度一下子停住、下一段一下子以最快的速度起步」；
 * - 段与段之间的停顿一律不动。不到 0.3 秒的停顿 transitionActiveSpans 已经并掉（收尾 F2：realTrajectories.MIN_PAUSE_SECONDS），
 *   缓动和时间条用同一套时段（原来在这里把短停顿和前后两段合成一段缓动，时间条却仍标「原地」，舞台上有人在挪）。
 * spans 总长为 0 时为 1。
 */
export function easedSpanProgress(spans: readonly Span[], t: number): number {
  const total = spans.reduce((sum, item) => sum + Math.max(0, item.end - item.start), 0);
  if (!(total > 0)) return 1;
  let done = 0;
  for (const item of spans) {
    const length = Math.max(0, item.end - item.start);
    const from = easeInOut(done / total);
    if (t <= item.start) return from;
    done += length;
    if (t < item.end) return from + (easeInOut(done / total) - from) * easeInOut((t - item.start) / length);
  }
  return 1;
}

/** 时间线的总时长（给进度条用）：视频时长，或最后一个队形结束的时刻。 */
export function timelineDuration(timeline: TimelineBlock[], videoDuration?: number): number {
  const last = timeline.length ? timeline[timeline.length - 1].end : 0;
  return Math.max(Number.isFinite(videoDuration) && videoDuration ? videoDuration : 0, last, 0);
}

/**
 * 上一个 / 下一个队形：换位、空档、未换位途中，"上一个"回到出发的队形，"下一个"去要到的队形；
 * 已到位（arrived）时 block 已经是要到的队形，和站定在它上面一样按编号前后找。
 */
export function neighbourBlock(timeline: TimelineBlock[], moment: StageMoment, direction: -1 | 1): TimelineBlock | null {
  if (timeline.length === 0) return null;
  if (moment.phase === "before") return timeline[0];
  if (!moment.block) return null;
  if (moment.phase === "after") return moment.block;
  if (moment.phase === "move" || moment.phase === "gap" || moment.phase === "pre") return direction === 1 ? moment.next : moment.block;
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

/**
 * 点在队形块里就留在原处；点在块外、离最近的块不超过 tolerance 秒，就落到那个队形的代表时刻。
 * 给了时间条的时段时，点在换位线（move 段）上也留在原处，方便停下来看一次两秒的换位；
 * 点在同一段过渡里两段走动之间的「原地」（前后都是 move 的 still 段）也留在原处（审查第 1 轮建议 1）。
 * 第一个队形之前、最后一个队形之后的空白里，点得离时间条那一头（开头 / 结尾）更近也留在原处：那是要回开头、去结尾
 *（盲审第六轮 3.4：第一个队形从 0:02 开始时，这段空白只有十几个点宽，点最左端也被吸到 0:04）。结尾在哪要给了时段才知道。
 */
export function snapTimeToBlock(timeline: TimelineBlock[], time: number, tolerance: number, segments?: readonly TimelineSegment[]): number {
  const inside = (segment: TimelineSegment) => time >= segment.start && time <= segment.end;
  if (segments?.some((segment, i) => inside(segment) && (segment.kind === "move" ||
      (segment.kind === "still" && segments[i - 1]?.kind === "move" && segments[i + 1]?.kind === "move")))) return time;
  const first = timeline[0];
  if (first && time < first.start && time < first.start - time) return time;
  const after = segments?.find((segment) => segment.kind === "after" && inside(segment));
  if (after && after.end - time < time - after.start) return time;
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

/**
 * 窄横排只有一个编号那么深时，向四周逐对推开会制造前后排，甚至让邻人换边。
 * 只沿横轴分配空间。每个圆要罩住自己的实测点、避开邻人的点，两侧都留出余量。
 * 空间不足以辨认、同列或多排时仍走原布局。所有长度先统一为屏幕点。
 */
function rowBadges(dancers: { x: number; y: number }[], px: number, radius: number) {
  // 至少容纳 10 点字和细边，交叉时也不能让全队圆点突然缩到原来的三分之二以下。
  const minRadius = Math.max(5.5, radius * 2 / 3);
  const margin = .01;
  if (dancers.length < 3 || radius < 6) return null;
  const ys = dancers.map(d => d.y);
  if ((Math.max(...ys) - Math.min(...ys)) * px > 2 * radius) return null;
  const row = dancers.map((d, i) => ({ x: d.x * px, y: d.y, i })).sort((a, b) => a.x - b.x);
  let touching = false;
  let r = radius;
  for (let i = 1; i < row.length; i++) {
    const dx = row[i].x - row[i - 1].x;
    if (dx < minRadius + margin) return null;
    if (Math.hypot(dx, (row[i].y - row[i - 1].y) * px) < 2 * radius) touching = true;
    r = Math.min(r, dx - margin);
    // 连续一段的两个端点各最多外移一个半径，剩余的间隔必须放得进原跨度。
    for (let j = 0; j < i - 1; j++) {
      r = Math.min(r, (row[i].x - row[j].x - 2 * margin) / (2 * (i - j - 1)));
    }
  }
  if (!touching) return null;
  const place = (r: number) => {
    if (row.some((p, i) => i > 0 && p.x - row[i - 1].x - margin < r)) return null;
    const left = row.map(({ x }, i) => Math.max(x - r + margin, i ? row[i - 1].x + r + margin : 0));
    const right = row.map(({ x }, i) => Math.min(x + r - margin, i + 1 < row.length ? row[i + 1].x - r - margin : 100 * px));
    let gap = 2 * r + 1;
    for (let i = 1; i < row.length; i++) {
      for (let j = 0; j < i; j++) gap = Math.min(gap, (right[i] - left[j]) / (i - j));
    }
    if (gap < 1.5 * r) return null;
    // 分别从两端求出可行区间，中点布局与输入顺序无关，镜像后仍对称。
    for (let i = 1; i < row.length; i++) left[i] = Math.max(left[i], left[i - 1] + gap);
    for (let i = row.length - 2; i >= 0; i--) right[i] = Math.min(right[i], right[i + 1] - gap);
    const places: { x: number; y: number; radius: number }[] = [];
    row.forEach(({ i, y }, j) => { places[i] = { x: (left[j] + right[j]) / (2 * px), y, radius: r }; });
    return places;
  };
  const preferred = Math.max(r, minRadius, 6);
  return place(preferred) ?? (preferred > minRadius ? place(minRadius) : null);
}

/** 大舞台编号的中心和半径，沿用输入顺序。px 是一个舞台坐标单位在屏幕上的点数。 */
export function stageBadges(dancers: { x: number; y: number }[], px: number, radius: number, spread: boolean) {
  if (!(px > 0) || dancers.length < 2) return null;
  const row = rowBadges(dancers, px, radius);
  if (row) return row;
  if (!spread) return null;
  const places = spreadDancers(dancers, (2 * radius + 1) / px);
  const badges = dancers.map((d, i) => {
    const { x, y } = places[i];
    // 极密集时宁可描边相接，实测锚点必须始终落在自己的圆内。
    const distance = Math.hypot(x - d.x, y - d.y) * px;
    const fraction = distance >= radius ? Math.max(0, radius - .01) / distance : 1;
    return { x: d.x + (x - d.x) * fraction, y: d.y + (y - d.y) * fraction, radius };
  });
  return orderedBadges(dancers,badges,px,radius);
}

/** 一览卡片的间距，以及小图下面那几行字占的高度（含内边距；换位说明按一句算，多一句加一行），算列数和画卡片共用。 */
export const OVERVIEW_CARD_GAP = 6;
export const OVERVIEW_CARD_EXTRA = 46;
const OVERVIEW_NOTE_LINE = 15;

/** 一览用几列：在 3–6 列里取能让全部卡片一屏放下的最少列数（卡片尽量大）；怎么都放不下就用 6 列，列表可滚动。 */
/** 一览小图卡片最窄多宽：再窄编号和小图就挤成一团（设计稿 M-08）。 */
export const OVERVIEW_CARD_MIN_WIDTH = 96;

export function overviewColumns(count: number, width: number, height: number, noteLines = 1): number {
  if (!(count > 0) || !(width > 0) || !(height > 0)) return 3;
  // 列数上限按宽度算：每张卡片不窄于 OVERVIEW_CARD_MIN_WIDTH（手机上通常 3 列），放不下一屏就上下滚动。
  const widest = Math.max(1, Math.min(6, Math.floor((width + OVERVIEW_CARD_GAP) / (OVERVIEW_CARD_MIN_WIDTH + OVERVIEW_CARD_GAP))));
  const fewest = Math.min(3, widest);
  const extra = OVERVIEW_CARD_EXTRA + (Math.max(1, noteLines) - 1) * OVERVIEW_NOTE_LINE;
  for (let columns = fewest; columns <= widest; columns += 1) {
    const cardWidth = (width - OVERVIEW_CARD_GAP * (columns - 1)) / columns;
    const rows = Math.ceil(count / columns);
    if (rows * (cardWidth + extra) + (rows - 1) * OVERVIEW_CARD_GAP <= height) return columns;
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
  const t = snapToTimelineBoundary(timeline, time);
  let current = timeline[0];
  for (const block of timeline) {
    // 已经过了开始时刻的算它；提前 0.25 秒算下一个，只在这一刻已经不在当前队形的站定段里时才用：
    // 否则队形的时刻正好是站定段最后一刻（下一个紧接着开始）时，选中它会立刻被下一个抢走。
    if (block === timeline[0] || block.start < t || (block.start <= t + 0.25 && t > current.end)) current = block;
    else break;
  }
  return current;
}
