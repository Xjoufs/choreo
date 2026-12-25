/**
 * 「只看一个人」时，他接下来该做什么：几点走、走到哪，还是先不动（盲审第七轮 1.3；主人 2026-12-25 定：站定时预告下一步）。
 * 跟着视频练的人在走之前就要知道去哪，等换位开始再画已经晚了。时刻和路线都从 stageAtTime 用的同一套算法来，
 * 预告的和一会儿真的走的是同一条线、同一刻。
 */
import { MOVE_EPSILON, TIME_EPSILON, dancerMoveWindow, stageAtTime, transitionStartTime, type DancerMove, type StageMoment, type TimelineBlock, type TimelineViewOptions } from "./formationTimeline";
import type { TrajectoryMap } from "./realTrajectories";

export type NextStep =
  /** 下一次换位他就走：at 是他自己起步的时刻。 */
  | { kind: "move"; at: number; move: DancerMove }
  /** 下一次换位他不动。until：之后哪一刻才走；null 是一直到最后都不动。 */
  | { kind: "stay"; until: number | null }
  | { kind: "exit"; at: number }
  | { kind: "enter"; at: number; to: { x: number; y: number } }
  /** 已经是最后一个队形。 */
  | { kind: "last" };

/**
 * 他自己起步的时刻。有真实路线的人按自己的走动区间走（太短的扩到 1 秒，和舞台上走的一样），不一定和大家同时；
 * 没有路线的人从换位开始就慢慢挪。
 */
function leaveTime(move: DancerMove, start: number, previous: TimelineBlock, current: TimelineBlock): number {
  if (!move.path || move.path.length === 0) return start;
  const own = { start: move.path[0].t, end: move.path[move.path.length - 1].t };
  return Math.max(start, dancerMoveWindow(own, { start: previous.end, end: current.start }).start);
}

/** 从第 index 个队形换到下一个时，他自己从哪一刻起步、走哪条线；这一次不用走时 null。 */
function ownMove(timeline: TimelineBlock[], index: number, id: number, trajectories?: TrajectoryMap, options?: TimelineViewOptions): { at: number; move: DancerMove } | null {
  const previous = timeline[index];
  const current = timeline[index + 1];
  const start = transitionStartTime(previous, current, trajectories, options);
  // 每个要走的人在换位里的任何一刻都带着整条路线，取刚开始的那一刻；让开 previous 的结束，那一刻还算站定。
  const sample = Math.max(start, previous.end + 2 * TIME_EPSILON);
  const move = stageAtTime(timeline, sample, trajectories, options).moves.find((item) => item.id === id);
  if (move) return { at: leaveTime(move, start, previous, current), move };
  // 两个队形首尾相接、中间没有换位的时间：舞台上是一下子换过去的，照样要说一声。
  const from = previous.dancers.find((dancer) => dancer.id === id);
  const to = current.dancers.find((dancer) => dancer.id === id);
  if (sample < current.start || !from || !to || Math.hypot(to.x - from.x, to.y - from.y) <= MOVE_EPSILON) return null;
  return { at: start, move: { id, from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } } };
}

export function nextStepFor(timeline: TimelineBlock[], moment: StageMoment, time: number, id: number, trajectories?: TrajectoryMap, options?: TimelineViewOptions): NextStep | null {
  const block = moment.block;
  if (!block || moment.phase === "before" || moment.phase === "after") return null;
  const here = timeline.findIndex((item) => item.formationId === block.formationId);
  if (here < 0) return null;
  const inBlock = (index: number) => timeline[index].dancers.find((dancer) => dancer.id === id && !dancer.unidentified);
  // 有没认出来的人时，他不在名单里不等于不在台上：不说「下场」「上场」。
  const unsure = (index: number) => timeline[index].dancers.some((dancer) => dancer.unidentified);
  const now = inBlock(here);
  if (here === timeline.length - 1) return now ? { kind: "last" } : null;
  if (!now) {
    const to = inBlock(here + 1);
    const at = transitionStartTime(timeline[here], timeline[here + 1], trajectories, options);
    return to && !unsure(here) && at > time ? { kind: "enter", at, to: { x: to.x, y: to.y } } : null;
  }
  for (let index = here; index < timeline.length - 1; index += 1) {
    if (!inBlock(index + 1)) {
      if (unsure(index + 1)) return null;
      const at = transitionStartTime(timeline[index], timeline[index + 1], trajectories, options);
      return at > time ? { kind: "exit", at } : null;
    }
    const own = ownMove(timeline, index, id, trajectories, options);
    if (!own) continue;
    if (index > here) return { kind: "stay", until: own.at };
    return own.at > time ? { kind: "move", at: own.at, move: own.move } : null;
  }
  return { kind: "stay", until: null };
}
