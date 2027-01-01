import type { Formation } from "../../types/formation";
import type { AutoFormationAnalysisRun as Run, NativePosePoint as Point } from "../../types/nativePose";
import { buildFormationTransitions } from "../autoFormationAnalysis";
import { INFERRED_IDENTITY_CONFIDENCE } from "../identityFrames";
import { CALM_WINDOW_SECONDS, SAME_FORMATION_DISTANCE } from "../holdSegmentation";
import type { GroundPlane } from "../groundPlane";
import { buildTrajectories, MIN_OWN_MOVE_SECONDS, MIN_PAUSE_SECONDS, MOVE_MIN_NET_BODY, routeGroundPointOf,
  transitionKey, type TrajectoryPath } from "../realTrajectories";
import { observed, type Pose } from "./stance";
import { measureRest, restCard, type Stop } from "./rest";
import { splitWideHolds } from "./width";
import { mayPose, withPoseMoments } from "./poses";

type Span = { start: number; end: number };
type Edge = { to: Formation; paths: Map<number,TrajectoryPath>; raw?: Map<number,TrajectoryPath>;
  start: number; end: number; witness?:{time:number;imageHeight:number} };
const EPS = 1e-6;
const distance = (a: Point,b: Point) => Math.hypot(a.x-b.x,a.y-b.y);

function pauses(edge: Edge) {
  const paths=[...edge.paths.values(),...(edge.raw?.values()??[])];
  const actions=paths.flatMap(p=>p.moves??[]).sort((a,b)=>a.start-b.start);
  const gaps: Span[]=[];
  let last=-Infinity;
  for (const {start,end} of actions) {
    if (Number.isFinite(last) && start-last>=MIN_PAUSE_SECONDS-EPS) gaps.push({start:last,end:start});
    last=Math.max(last,end);
  }
  return gaps;
}

function different(points: Point[], paths: TrajectoryPath[], units: number) {
  return (["start","end"] as const).every(side=>{
    const steps=points.map((p,i)=>distance(p,paths[i][side])/units);
    return Math.max(...steps)>=MOVE_MIN_NET_BODY && steps.reduce((a,b)=>a+b,0)>=steps.length*SAME_FORMATION_DISTANCE;
  });
}

// 长窗保证连续实测和编号顺序，中窗要求每个人的实际路径都慢，
// 能作为卡片起止的短窗还必须完全落在原来所有人都没走的空档里。
function cut(edge: Edge, group: Pose[], gap: Span, paths: TrajectoryPath[], ground: GroundPlane): Stop | undefined {
  const inner=group.filter(f=>f.t>=gap.start-EPS && f.t<=gap.end+EPS);
  if (inner.length<3) return;
  const start=inner[0].t,end=inner[inner.length-1].t;
  if (end-start<MIN_PAUSE_SECONDS-EPS || start-edge.start<MIN_OWN_MOVE_SECONDS-EPS ||
      edge.end-end<MIN_OWN_MOVE_SECONDS-EPS) return;
  const rest=measureRest(group,inner,paths.map(p=>p.points),ground,edge.witness);
  if (rest && different(rest.cast.map(a=>a.point),paths,ground.unitsPerBody)) return restCard(edge.to,rest,"motion");
}

// 空档只取一次。连续测得全员同序不足指定时长时，不能凭一次速度低谷补卡。
function findStop(edge: Edge, rows:(Pose|undefined)[], ground: GroundPlane, seconds:number, step:number) {
  const paths=Array.from({length:edge.paths.size},(_,i)=>edge.paths.get(i+1)!);
  if (paths.some(p=>!p?.continuous)) return;
  const gaps=pauses(edge);
  let best: Stop|undefined;
  let i=0;
  while (i<rows.length) {
    if (!rows[i]) { i++;continue; }
    const seq: Pose[]=[rows[i++]!];
    while (i<rows.length) {
      const next=rows[i],diff=next ? next.t-seq[seq.length-1].t : 0;
      if (!next || next.order!==seq[0].order || Math.abs(diff/step-1)>=.5) break;
      seq.push(next); i++;
    }
    if (seq[seq.length-1].t-seq[0].t<seconds-EPS) continue;
    for (let j=0,k=0;j<seq.length;j++) {
      while (k<seq.length && seq[k].t-seq[j].t<CALM_WINDOW_SECONDS-EPS) k++;
      if (k===seq.length) break;
      for (const gap of gaps) {
        if (Math.min(seq[k].t,gap.end)-Math.max(seq[j].t,gap.start)<MIN_PAUSE_SECONDS-EPS) continue;
        const candidate=cut(edge,seq.slice(j,k+1),gap,paths,ground);
        if (candidate && (!best || candidate.speed<best.speed)) best=candidate;
      }
    }
  }
  return best;
}

/** 现有卡先占名额。只把原本就连续可见的实测停顿独立列出，保留原卡 ID 和未接通的边。 */
export function withMotionStops(run: Run, ground: GroundPlane, maxCards: number, seconds: number): Run {
  const {formations,segments,expectedPeople:count,formationTransitions:edges}=run;
  if (ground.source!=="fitted" || formations.length<2 || maxCards<=formations.length ||
      formations.length!==segments.length || !run.identity?.clicks?.length ||
      segments.some((s,i)=>s.holdSource==="motion" || s.holdSource==="pose" || formations[i].formationId!==s.linkedFormationId)) return run;
  const usable=(f:Formation)=>f.isAIGenerated && !f.isManuallyEdited && f.startTime==null && f.endTime==null &&
    f.dancers.length===count && new Set(f.dancers.map(d=>d.id)).size===count &&
    f.dancers.every(d=>!d.unidentified && d.id>=1 && d.id<=count && Number.isInteger(d.id) &&
      d.trackingState==="tracked" && d.trackId==="dancer-"+d.id && (d.identityConfidence??0)>=INFERRED_IDENTITY_CONFIDENCE);
  const linked=(i:number)=>edges.find(e=>e.fromFormationId===formations[i-1].formationId &&
    e.toFormationId===formations[i].formationId && Math.abs(e.startTime-segments[i-1].endTime)<=.005+EPS &&
    Math.abs(e.endTime-segments[i].startTime)<=.005+EPS);
  const candidates=formations.map((to,i)=>i && usable(to) && usable(formations[i-1]) &&
    segments[i].startTime-segments[i-1].endTime>=2*MIN_OWN_MOVE_SECONDS+MIN_PAUSE_SECONDS-EPS && linked(i));
  const loose=edges.length>0 && segments.some((s,i)=>s.holdSource==="loose" && usable(formations[i]));
  const pose=mayPose(run);
  if (!pose && !loose && !candidates.some(Boolean)) return run;
  const tracks=buildTrajectories(run,formations,null,{followVideo:true,ground});
  if (!tracks.motion) return run;
  const additions=new Map<number,Stop>();
  let raw: typeof tracks | undefined;
  let cursor=0;
  for (let i=1;i<formations.length && additions.size+formations.length<maxCards;i++) {
    if (!candidates[i]) continue;
    const from=formations[i-1],to=formations[i],paths=tracks.get(transitionKey(from.formationId,to.formationId));
    if (paths?.size!==count) continue;
    const start=segments[i-1].endTime,end=segments[i].startTime;
    const rows:(Pose|undefined)[]=[];
    while (cursor<run.frames.length && run.frames[cursor].timestamp<start) cursor++;
    for (let j=cursor;j<run.frames.length && run.frames[j].timestamp<=end;j++) {
      rows.push(tracks.motion.edits.has(j) ? undefined : observed(run.frames[j],count,routeGroundPointOf));
    }
    const edge={to,paths,start,end};
    let stop=findStop(edge,rows,ground,seconds,1/run.sampleFps);
    // 原始站位和标准站位的起步可能不同。只有两套时钟都停着，才允许把这段列成一张卡。
    if (stop && formations.some(f=>f.rawDancers)) {
      raw??=buildTrajectories(run,formations.map(f=>f.rawDancers ? {...f,dancers:f.rawDancers} : f),null,
        {followVideo:true,ground,useRaw:"alreadyApplied"});
      const other=raw.get(transitionKey(from.formationId,to.formationId));
      if (!raw.motion || other?.size!==count || [...other.values()].some(p=>!p.continuous)) continue;
      const shared={...edge,raw:other};
      const witness={time:stop.segment.representativeTime,imageHeight:run.frames[0].imageSize.height};
      // 有原结果就照旧。仅在两套时钟的交集未过整窗测量时，核对同一次落脚。
      stop=findStop(shared,rows,ground,seconds,1/run.sampleFps) ??
        findStop({...shared,witness},rows,ground,seconds,1/run.sampleFps);
    }
    if (stop && !formations.some(f=>f.formationId===stop.card.formationId)) additions.set(i,stop);
  }
  const original=tracks.motion;
  const finish=(result: Run)=>{
    const wide=loose && result.formations.length<maxCards
      ? splitWideHolds(result,original,ground,usable,maxCards,seconds) : result;
    return pose ? withPoseMoments(wide,original,ground,usable,maxCards) : wide;
  };
  if (!additions.size) return finish(run);
  const cards:Formation[]=[];
  formations.forEach((card,i)=>{
    const extra=additions.get(i);
    if (extra) cards.push({...extra.card,name:"队形 "+(cards.length+1)+" · "+extra.card.name});
    cards.push(card);
  });
  return finish({...run,formations:cards,segments:segments.flatMap((s,i)=>additions.has(i)?[additions.get(i)!.segment,s]:[s]),
    formationTransitions:edges.flatMap(e=>{
      const j=candidates.indexOf(e),stop=additions.get(j);
      return stop ? buildFormationTransitions([segments[j-1],stop.segment,segments[j]]) : [e];
    })});
}
