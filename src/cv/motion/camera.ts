import { stageAtTime, type DancerMove, type StageMoment, type TimelineBlock } from "../formationTimeline";
import type { NextStep, StageRoutes } from "../nextStep";
import type { Motion } from "./playback";
import { showsMove, travelOf, type TrajectoryMap, type TrajectoryPoint } from "../realTrajectories";

const EPS = 1e-6;
const paths=new WeakMap<TrajectoryPoint[],{ camera:Motion["camera"]; points:TrajectoryPoint[] }>();

function trimOverlap(later:DancerMove, moment:StageMoment):DancerMove|null {
  if (moment.phase!=="hold" || !later.path?.length) return later;
  const current=moment.moves.find(m=>m.id===later.id)?.path;
  if (!current?.length) return later;
  const start=current[0].t, end=current[current.length-1].t, route=later.path;
  if (route[0].t>=end-EPS || route[route.length-1].t<=start+EPS) return later;
  if (route[route.length-1].t<=end+EPS) return null;
  const firstAfter=route.findIndex(p=>p.t>=end-EPS);
  if (firstAfter<0) return null;
  let kept=route.slice(firstAfter);
  if (kept[0].t>end+EPS && firstAfter>0) {
    const a=route[firstAfter-1], b=kept[0], u=(end-a.t)/(b.t-a.t);
    kept=[{t:end,x:a.x+(b.x-a.x)*u,y:a.y+(b.y-a.y)*u,kind:u<.5 ? a.kind : b.kind},...kept];
  }
  if (kept.length<2 || !showsMove(kept[0],kept[kept.length-1],travelOf(kept))) return null;
  return {...later,from:{x:kept[0].x,y:kept[0].y},to:{x:kept[kept.length-1].x,y:kept[kept.length-1].y},path:kept};
}

function cameraPoint<T extends {x:number;y:number}>(p:T, camera:Motion["camera"],mix=1):T {
  const depth=camera.centreDepth+50-p.y;
  if (!(depth>0)) return p;
  const x=50+(p.x-50)*camera.focal*100/(depth*camera.width);
  const projected=Math.max(0,Math.min(100,x));
  return { ...p,x:mix===1 ? projected : p.x+(projected-p.x)*mix };
}

// 一览的小图和换位说明都取代表画面的站位，只读坐标。保留原卡的名册、匿名位和待核，
// 不让跟看时临时补上的号码改写谁上场、谁下场。播放、改号和跳转继续用原时间线。
export function videoCards(timeline:TimelineBlock[], trajectories?:TrajectoryMap):TimelineBlock[] {
  const motion=trajectories?.motion;
  if (!motion) return timeline;
  return timeline.map(block=>{
    if (block.byHand || block.estimated || block.ownRange || block.time<block.start || block.time>block.end) return block;
    const shown=stageAtTime(timeline,block.time,trajectories);
    if (shown.block?.formationId!==block.formationId || shown.phase!=="hold" || shown.cameraMix===0) return block;
    const positions=new Map(shown.dancers.map(d=>[d.id,d]));
    const dancers=block.dancers.map(d=>{
      const p=positions.get(d.id);
      const match=p && !!p.unidentified===!!d.unidentified;
      return cameraPoint(match ? {...d,x:p.x,y:p.y} : d,motion.camera,shown.cameraMix);
    });
    return {...block,dancers};
  });
}

/**
 * 只改变跟看页的绘图坐标。俯视图里同列的两人离镜头远近不一，画面上通常不在同一列。
 * 用原相机把横向位置投回视频，让观众看到的换边时刻和视频一致。纵深保留地面坐标。
 * 标准卡、手改、原始站位和校准数据都不回写。镜像只反转一次。
 */
export function videoStage(moment:StageMoment,nextStep:NextStep|null,routes:StageRoutes|null,motion?:Motion) {
  const trimmed=routes && moment.phase==="hold" && moment.moves.length
    ? {...routes,moves:routes.moves.flatMap(later=>{ const kept=trimOverlap(later,moment); return kept ? [kept] : []; })}
    : routes;
  if (!motion || moment.cameraMix===0) return {moment,nextStep,routes:trimmed};
  const {camera}=motion;
  const point=<T extends {x:number;y:number}>(p:T):T=>cameraPoint(p,camera,moment.cameraMix);
  const path=(raw:TrajectoryPoint[])=>{
    if (moment.cameraMix!==undefined) return raw.map(point);
    const seen=paths.get(raw);
    if (seen?.camera===camera) return seen.points;
    const points=raw.map(point);
    paths.set(raw,{camera,points});
    return points;
  };
  const project=(m:DancerMove):DancerMove=>({
    ...m,from:point(m.from),to:point(m.to),...(m.path ? {path:path(m.path)} : {}),
  });
  const step:NextStep|null=nextStep?.kind==="move" ? {...nextStep,move:project(nextStep.move)} :
    nextStep?.kind==="enter" ? {...nextStep,to:point(nextStep.to)} : nextStep;
  return {
    moment:{...moment,dancers:moment.dancers.map(point),moves:moment.moves.map(project)},
    nextStep:step,
    routes:trimmed && {...trimmed,moves:trimmed.moves.map(project),
      ...(trimmed.enters ? {enters:trimmed.enters.map(d=>({...d,to:point(d.to)}))} : {})},
  };
}
