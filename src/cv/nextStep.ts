/**
 * 「只看一个人」时，他接下来该做什么：几点走、走到哪，还是先不动（盲审第七轮 1.3；主人 2026-12-25 定：站定时预告下一步）。
 * 跟着视频练的人在走之前就要知道去哪，等换位开始再画已经晚了。时刻和路线都从 stageAtTime 用的同一套算法来，
 * 预告的和一会儿真的走的是同一条线、同一刻。「完整路线」打开时，所有人的下一段也从这里来（routesFrom）。
 */
import { MOVE_EPSILON, TIME_EPSILON, dancerLeaveTime, stageAtTime, transitionStartTime, type DancerMove, type StageMoment, type TimelineBlock } from "./formationTimeline";
import { nearestAt, showsMove, transitionKey, travelOf, type TrajectoryMap } from "./realTrajectories";
import { numberBeforeSwaps } from "./swapRecords";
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
  if (sample < current.start) {
    const {moves}=stageAtTime(timeline,sample,trajectories);
    const cut=trajectories?.labelCuts?.get(transitionKey(previous.formationId,current.formationId));
    return {moves:cut ? moves.map(m=>({...m,id:numberBeforeSwaps([cut],sample,m.id)})) : moves,instant:false};
  }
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
  return { at: dancerLeaveTime(timeline[index], timeline[index + 1], id, trajectories), guess: Boolean(move.estimatedDeparture), move };
}

// 编辑走位可能先到位，编号要等视频过切点才变。此时屏幕已显示
// 下一张的站位，但预告和下一段路线还要用切点之前的号码。
function arriving(timeline:TimelineBlock[],index:number,time:number,tracks?:TrajectoryMap) {
  const from=timeline[index-1],to=timeline[index];
  if (!from || !(time>from.end && time<to.start)) return;
  const cut=tracks?.labelCuts?.get(transitionKey(from.formationId,to.formationId));
  if (cut && time+1e-6<cut.time) return cut;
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
export function routesFrom(timeline: TimelineBlock[], formationId: string, trajectories?: TrajectoryMap, time?:number): StageRoutes | null {
  const index = timeline.findIndex((block) => block.formationId === formationId);
  if (index < 0 || index === timeline.length - 1) return null;
  const [here, next] = [timeline[index].dancers, timeline[index + 1].dancers];
  const { moves } = legMoves(timeline, index, trajectories);
  if (trajectories?.motion) for (const d of here) {
    const route=throughPose(timeline,index,d.id,trajectories);
    if (!route) continue;
    const i=moves.findIndex(m=>m.id===d.id);
    if (i<0) moves.push(route.move);
    else moves[i]=route.move;
  }
  const { entered, exited } = summarizeCastChange(here, next);
  const enters = next.filter((dancer) => !dancer.unidentified && entered.includes(dancer.id)).map(({ id, x, y }) => ({ id, to: { x, y } }));
  const still = moves.length + entered.length + exited.length === 0 &&
    ![...here, ...next].some((dancer) => dancer.unidentified || dancer.trackingState === "lost");
  const cut=time===undefined ? undefined : arriving(timeline,index,time,trajectories);
  const visible=<T extends {id:number}>(items:T[])=>cut ? items.map(item=>({...item,
    id:item.id===cut.a ? cut.b : item.id===cut.b ? cut.a : item.id})) : items;
  return { formationId,moves:visible(moves), ...(enters.length > 0 ? { enters:visible(enters) } : {}), ...(still ? { still } : {}) };
}

function preview(motion:NonNullable<TrajectoryMap["motion"]>,id:number,at:number,start:number,end:number) {
  const points=motion.leg(id,start,end);
  if (!points?.length) return;
  const route=points.map(p=>({t:p.t,x:motion.mirrored ? 100-p.x : p.x,y:p.y,
    kind:p.estimated ? "filled" as const : "seen" as const}));
  const guess=nearestAt(points,at).estimated;
  const move:DancerMove={id,from:route[0],to:route[route.length-1],path:route,
    ...(guess ? {estimatedDeparture:true as const} : {})};
  return {at,move,guess};
}

// 造型可能拍在本人起步之前，或正在走的第一步中间。预告到这步走完后的
// 第一个队形。逐段核实原时钟仍然连续，不越过手摆、删改、换号或失跟。
function throughPose(line:TimelineBlock[],index:number,id:number,tracks?:TrajectoryMap) {
  if (!tracks?.motion || !line[index+1]) return;
  const edge=(i:number)=>transitionKey(line[i].formationId,line[i+1].formationId);
  const interval=tracks.get(edge(index))?.get(id)?.poseInterval;
  const step=interval?.moves[0];
  if (!interval || !step || step.end<=line[index].start+1e-6) return;
  let first=index,last=index+1;
  while (first>0 && line[first].end>interval.start+1e-6) first--;
  while (last<line.length && line[last].start<step.end-1e-6) last++;
  if (last>=line.length || last<=first+1 || line[last].start>interval.end+1e-6 ||
      Math.abs(line[first].end-interval.start)>1e-6) return;
  for (let i=first;i<=last;i++) {
    const f=line[i];
    if (f.estimated || f.ownRange || (i>first && f.afterDeleted) ||
        !f.dancers.some(d=>d.id===id && !d.unidentified && d.trackingState!=="lost")) return;
    if (i===last) break;
    const key=edge(i),path=tracks.get(key)?.get(id),span=path?.poseInterval;
    if (!path?.continuous || !path.videoClock || !span || tracks.labelCuts?.has(key) ||
        span.start!==interval.start || span.end!==interval.end ||
        span.moves[0]?.start!==step.start || span.moves[0].end!==step.end) return;
  }
  const result=preview(tracks.motion,id,step.start,interval.start,line[last].start);
  if (!result || !showsMove(result.move.from,result.move.to,travelOf(result.move.path!))) return;
  if (step.start<interval.start+TIME_EPSILON) {
    result.guess=true;
    result.move.estimatedDeparture=true;
  }
  return result;
}

// 已经在走，或刚走完且余下路段没有量到下一步，不能凭一张造型改口说先不动。
function stepOnCard(line:TimelineBlock[],index:number,id:number,time:number,tracks?:TrajectoryMap) {
  const block=line[index],motion=tracks?.motion;
  if (!motion || block.ownRange || block.estimated) return;
  const full=throughPose(line,index,id,tracks);
  if (full) return full;
  const interval=tracks.holds?.get(block.formationId)?.get(id)?.poseInterval;
  if (!interval?.moves.length) return;
  const step=interval.moves.find(s=>s.end>block.start+1e-6);
  if (!step || step.start<=time) return null;
  if (step.start>block.end+1e-6) return;
  return preview(motion,id,step.start,step.start,step.end);
}

/** fromVideo：这支舞是从视频认出来的，按直线看时也要说（见 legStart）。 */
export function nextStepFor(timeline: TimelineBlock[], moment: StageMoment, time: number, displayed: number, trajectories?: TrajectoryMap, fromVideo = false): NextStep | null {
  const block = moment.block;
  if (!block || moment.phase === "before" || moment.phase === "after") return null;
  const here = timeline.findIndex((item) => item.formationId === block.formationId);
  if (here < 0) return null;
  const entry=arriving(timeline,here,time,trajectories);
  const id=entry ? (displayed===entry.a?entry.b:displayed===entry.b?entry.a:displayed) : displayed;
  const startOf = (index: number) => legStart(timeline, index, legMoves(timeline, index, trajectories).moves, trajectories, fromVideo);
  const inBlock = (index: number) => timeline[index].dancers.find((dancer) => dancer.id === id && !dancer.unidentified);
  // 预告、卡片和目标圈共用相同的上下场依据。
  const changes = (index: number) => summarizeCastChange(timeline[index].dancers, timeline[index + 1].dancers);
  const now = inBlock(here);
  if (here === timeline.length - 1 && !now) return null;
  if (!now) {
    const to = inBlock(here + 1);
    const start = startOf(here);
    return to && changes(here).entered.includes(id) && start.at > time ? { kind: "enter", ...start, to: { x: to.x, y: to.y } } : null;
  }
  for (let index = here; index < timeline.length; index += 1) {
    const onCard=stepOnCard(timeline,index,id,time,trajectories);
    if (onCard===null) return null;
    if (onCard) {
      if (onCard.at<=time) return null;
      return index===here ? {kind:"move",...onCard,move:{...onCard.move,id:displayed}} : {kind:"stay",until:onCard.at,guess:onCard.guess};
    }
    if (index === timeline.length - 1) {
      if (index === here) return {kind:"last"};
      break;
    }
    if (!inBlock(index + 1)) {
      if (!changes(index).exited.includes(id)) return null;
      const start = startOf(index);
      return start.at > time ? { kind: "exit", ...start } : null;
    }
    // 过渡还没结束时，画面可能已经换号。完整路线始终按出发号存，
    // 对现在选中的人，查出发时的同一条路再将提示挂回当前号。
    const cut=index===here ? trajectories?.labelCuts?.get(
      transitionKey(timeline[index].formationId,timeline[index+1].formationId)) : undefined;
    const origin=cut ? numberBeforeSwaps([cut],time,id) : id;
    const own = ownMove(timeline, index, origin, trajectories, fromVideo);
    if (!own) continue;
    if (index > here) return { kind: "stay", until: own.at, guess: own.guess };
    return own.at > time ? {kind:"move",...own,move:origin===displayed ? own.move : {...own.move,id:displayed}} : null;
  }
  return { kind: "stay", until: null };
}
