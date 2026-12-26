/**
 * 「只看一个人」时，他接下来该做什么：几点走、走到哪，还是先不动（盲审第七轮 1.3；主人 2026-12-25 定：站定时预告下一步）。
 * 跟着视频练的人在走之前就要知道去哪，等换位开始再画已经晚了。时刻和路线都从 stageAtTime 用的同一套算法来，
 * 预告的和一会儿真的走的是同一条线、同一刻。「完整路线」打开时，所有人的下一段也从这里来（routesFrom）。
 */
import { MOVE_EPSILON, TIME_EPSILON, dancerLeaveTime, stageAtTime, transitionStartTime, type DancerMove, type StageMoment, type TimelineBlock } from "./formationTimeline";
import type { TrajectoryMap } from "./realTrajectories";
import { summarizeCastChange } from "./transitionSummary";

/** guess：没量到他自己哪一刻动身，给的是大家开始走的那一刻，说的时候要带「约」。 */
export type NextStep =
  /** 下一次换位他就走：at 是他自己起步的时刻。 */
  | { kind: "move"; at: number; guess?: boolean; move: DancerMove }
  /** 下一次换位他不动。until：之后哪一刻才走；null 是一直到最后都不动。 */
  | { kind: "stay"; until: number | null; guess?: boolean }
  | { kind: "exit"; at: number; guess?: boolean }
  | { kind: "enter"; at: number; guess?: boolean; to: { x: number; y: number } }
  /** 已经是最后一个队形。 */
  | { kind: "last" };

/** 从第 index 个队形换到下一个时，要走的人各走哪条线。instant：两个队形首尾相接、中间没有换位的时间。 */
function legMoves(timeline: TimelineBlock[], index: number, trajectories?: TrajectoryMap): { moves: DancerMove[]; instant: boolean } {
  const previous = timeline[index];
  const current = timeline[index + 1];
  // 每个要走的人在换位里的任何一刻都带着整条路线，取刚开始的那一刻；让开 previous 的结束，那一刻还算站定。
  const sample = Math.max(transitionStartTime(previous, current, trajectories), previous.end + 2 * TIME_EPSILON);
  if (sample < current.start) return { moves: stageAtTime(timeline, sample, trajectories).moves, instant: false };
  // 舞台上是一下子换过去的，照样要说一声谁去哪。
  const before = new Map(previous.dancers.filter((dancer) => !dancer.unidentified).map((dancer) => [dancer.id, dancer]));
  const moves = current.dancers.flatMap((to): DancerMove[] => {
    const from = to.unidentified ? undefined : before.get(to.id);
    if (!from || Math.hypot(to.x - from.x, to.y - from.y) <= MOVE_EPSILON) return [];
    return [{ id: to.id, from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } }];
  });
  return { moves, instant: true };
}

/**
 * 大家从哪一刻开始走。没量到自己走位的人也从这一刻动，对他只是猜的（guess）：真实录像里他们常常晚零点几秒才动。
 * 手工摆的作品谁的走位都没量到，大家本来就一起走；上一个队形的结束是人定的，也就是那一刻：都不算猜。
 * 从视频认出来的作品（fromVideo）里也有谁都没量到的（按直线看、中间删过一个队形），台上一起走只是画成这样：
 * 六个人全写「0:12.2 走」，会当成各人真的起步的时刻（第十轮复查 2.1），所以算猜。
 */
function legStart(timeline: TimelineBlock[], index: number, moves: DancerMove[], trajectories?: TrajectoryMap, fromVideo = false): { at: number; guess: boolean } {
  const previous = timeline[index];
  const drawnTogether = fromVideo && !(previous.byHand && previous.ownRange);
  return { at: transitionStartTime(previous, timeline[index + 1], trajectories), guess: !previous.endMoved && (drawnTogether || moves.some((move) => move.path)) };
}

/** 从第 index 个队形换到下一个时，他自己从哪一刻起步、走哪条线；这一次不用走时 null。 */
function ownMove(timeline: TimelineBlock[], index: number, id: number, trajectories?: TrajectoryMap, fromVideo = false): { at: number; guess: boolean; move: DancerMove } | null {
  const { moves, instant } = legMoves(timeline, index, trajectories);
  const move = moves.find((item) => item.id === id);
  if (!move) return null;
  if (instant || !move.path) return { ...legStart(timeline, index, moves, trajectories, fromVideo), move };
  return { at: dancerLeaveTime(timeline[index], timeline[index + 1], id, trajectories), guess: false, move };
}

/**
 * 「完整路线」：从这个队形走到下一个队形，要走的人各走哪条线；已经是最后一个队形时 null。
 * 和一会儿真的换位时画的是同一份，所以看准的还是实线、估的还是虚线，也不动台上的人：
 * 以前打开它换的是另一个时钟，同一刻人会挪位置，站定时却一条线都不多（盲审第十轮 3.10、3.11）。
 * enters：下一个队形才上场的人站到哪，没有就不带。不画他，看的人会漏掉这个人进来（第十轮复查 2.2）。
 * still：人和站位都不变。有人上场、下场，或有没认出来的人时，都说不了「没人动」。
 */
export interface StageRoutes {
  formationId: string;
  moves: DancerMove[];
  enters?: Array<{ id: number; to: { x: number; y: number } }>;
  still?: true;
}
export function routesFrom(timeline: TimelineBlock[], formationId: string, trajectories?: TrajectoryMap): StageRoutes | null {
  const index = timeline.findIndex((block) => block.formationId === formationId);
  if (index < 0 || index === timeline.length - 1) return null;
  const [here, next] = [timeline[index].dancers, timeline[index + 1].dancers];
  const { moves } = legMoves(timeline, index, trajectories);
  const { entered, exited } = summarizeCastChange(here, next);
  const enters = next.filter((dancer) => !dancer.unidentified && entered.includes(dancer.id)).map(({ id, x, y }) => ({ id, to: { x, y } }));
  const still = moves.length + entered.length + exited.length === 0 && ![...here, ...next].some((dancer) => dancer.unidentified);
  return { formationId, moves, ...(enters.length > 0 ? { enters } : {}), ...(still ? { still } : {}) };
}

/** fromVideo：这支舞是从视频认出来的，按直线看时也要说（见 legStart）。 */
export function nextStepFor(timeline: TimelineBlock[], moment: StageMoment, time: number, id: number, trajectories?: TrajectoryMap, fromVideo = false): NextStep | null {
  const block = moment.block;
  if (!block || moment.phase === "before" || moment.phase === "after") return null;
  const here = timeline.findIndex((item) => item.formationId === block.formationId);
  if (here < 0) return null;
  const startOf = (index: number) => legStart(timeline, index, legMoves(timeline, index, trajectories).moves, trajectories, fromVideo);
  const inBlock = (index: number) => timeline[index].dancers.find((dancer) => dancer.id === id && !dancer.unidentified);
  // 有没认出来的人时，他不在名单里不等于不在台上：不说「下场」「上场」。
  const unsure = (index: number) => timeline[index].dancers.some((dancer) => dancer.unidentified);
  const now = inBlock(here);
  if (here === timeline.length - 1) return now ? { kind: "last" } : null;
  if (!now) {
    const to = inBlock(here + 1);
    const start = startOf(here);
    return to && !unsure(here) && start.at > time ? { kind: "enter", ...start, to: { x: to.x, y: to.y } } : null;
  }
  for (let index = here; index < timeline.length - 1; index += 1) {
    if (!inBlock(index + 1)) {
      if (unsure(index + 1)) return null;
      const start = startOf(index);
      return start.at > time ? { kind: "exit", ...start } : null;
    }
    const own = ownMove(timeline, index, id, trajectories, fromVideo);
    if (!own) continue;
    if (index > here) return { kind: "stay", until: own.at, guess: own.guess };
    return own.at > time ? { kind: "move", ...own } : null;
  }
  return { kind: "stay", until: null };
}
