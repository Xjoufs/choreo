import type { Formation } from "../../types/formation";
import type { AutoFormationAnalysisRun as Run, AutoFormationSegment as Segment } from "../../types/nativePose";
import { median, round2 } from "../../utils/collections";
import { buildFormationTransitions } from "../autoFormationAnalysis";
import type { GroundPlane } from "../groundPlane";
import { CALM_WINDOW_SECONDS, ORDER_MARGIN, SWAY_MAX_WIDTH_RATIO } from "../holdSegmentation";
import { MIN_PAUSE_SECONDS, MOVE_MIN_NET_BODY, routeGroundPointOf, type TrajectoryPoint } from "../realTrajectories";
import type { Motion } from "./playback";
import { measureRest, restCard, type Rest } from "./rest";
import { observed, type Pose } from "./stance";

const EPS=1e-6;
type Plateau={start:number;end:number;best:Rest};

// 舞台上和原片里都要有两翼反向移动，且变化不能由镜头等比缩放解释。
function changedWidth(a:Rest,b:Rest,units:number) {
  const span=(xs:number[])=>Math.max(...xs)-Math.min(...xs);
  const widths=({cast}:Rest)=>{
    const image=span(cast.map(p=>p.hip));
    return { image, body:image/median(cast.map(p=>p.height)), stage:span(cast.map(p=>p.point.x))/units };
  };
  const before=widths(a),after=widths(b);
  const [small,big]=before.stage<after.stage?[before,after]:[after,before];
  if (!(big.stage>small.stage*SWAY_MAX_WIDTH_RATIO && big.image>small.image*SWAY_MAX_WIDTH_RATIO &&
        big.stage-small.stage>=MOVE_MIN_NET_BODY && big.body-small.body>=MOVE_MIN_NET_BODY)) return false;
  let left=0,right=0;
  for (const [i,p] of a.cast.entries()) {
    const q=b.cast[i],dx=(q.point.x-p.point.x)/units,hip=(q.hip-p.hip)/((p.height+q.height)/2);
    if (dx>ORDER_MARGIN && hip>ORDER_MARGIN) right++;
    if (dx < -ORDER_MARGIN && hip < -ORDER_MARGIN) left++;
  }
  return left>0 && right>0 && 2*(left+right)>=a.cast.length;
}

function plateaus(poses:Pose[],motion:Motion,ground:GroundPlane) {
  const phases:Plateau[]=[];
  const paths:TrajectoryPoint[][]=[];
  for (let i=0;i<poses[0].actors.length;i++) {
    const path=motion.leg(i+1,poses[0].t,poses[poses.length-1].t);
    if (!path || path.length!==poses.length) return;
    paths.push(path.map(p=>({x:p.x,y:p.y,t:p.t,kind:p.estimated?"filled":"seen"})));
  }
  for (let i=0,j=0;i<poses.length;i++) {
    while (j<poses.length && poses[j].t-poses[i].t<CALM_WINDOW_SECONDS-EPS) j++;
    if (j===poses.length) break;
    const group=poses.slice(i,j+1);
    if (group.length<3) continue;
    const hit=measureRest(group,group,paths.map(p=>p.slice(i,j+1)),ground);
    if (!hit) continue;
    const last=phases[phases.length-1];
    if (!last || hit.start>last.end+EPS) {
      if (phases.length===2) return;
      phases.push({start:hit.start,end:hit.end,best:hit});
    } else {
      last.end=hit.end;
      if (hit.speed<last.best.speed) last.best=hit;
    }
  }
  return phases;
}

function split(s:Segment,card:Formation,poses:Pose[],motion:Motion,ground:GroundPlane) {
  const phases=plateaus(poses,motion,ground);
  if (phases?.length!==2) return;
  const [a,b]=phases;
  if (b.start-a.end<MIN_PAUSE_SECONDS-EPS || !changedWidth(a.best,b.best,ground.unitsPerBody)) return;
  const inside=(p:Plateau,t:number)=>t>=round2(p.start) && t<=round2(p.end);
  const first=inside(a,card.videoTime);
  if (!first && !inside(b,card.videoTime)) return;
  const other=first?b:a;
  // 旧卡的取位帧可含相邻的过渡，不能落进另一个已停稳的阶段。
  const samples=s.positionFrameTimestamps;
  if (!samples?.length || samples.some(t=>first ? t>=round2(other.start) : t<=round2(other.end))) return;
  const extra=restCard(card,other.best,"loose");
  const updated={...s,...(first?{endTime:round2(a.end)}:{startTime:round2(b.start)}),
    sourceFrameTimestamps:s.sourceFrameTimestamps.filter(t=>samples.includes(t) || (first?t<=round2(a.end):t>=round2(b.start)))};
  const inserted={...extra.segment,startTime:first?b.start:s.startTime,endTime:first?s.endTime:a.end,
    sourceFrameTimestamps:poses.filter(p=>first?p.t>=b.start-EPS:p.t<=a.end+EPS).map(p=>p.t)};
  return {first,card:extra.card,segments:first?[updated,inserted]:[inserted,updated]};
}

// 宽松段把同序的两次停留包在一起时，再查连续的全员实框。保留原卡和外侧时刻，不补接断开的边。
export function splitWideHolds(run:Run,motion:Motion,ground:GroundPlane,usable:(f:Formation)=>boolean,
    maxCards:number,seconds:number):Run {
  const {formations,segments,frames,formationTransitions:edges}=run;
  const cards:Formation[]=[],spans:Segment[]=[];
  const internal=new Set<number>(),incoming=new Map<number,Run["formationTransitions"][number]>();
  for (const edge of edges) {
    const i=segments.findIndex(s=>s.linkedFormationId===edge.toFormationId);
    if (i<1 || segments[i-1].linkedFormationId!==edge.fromFormationId || incoming.has(i) ||
        Math.abs(edge.startTime-segments[i-1].endTime)>.005+EPS ||
        Math.abs(edge.endTime-segments[i].startTime)>.005+EPS) return run;
    incoming.set(i,edge);
  }
  const oldEdges=new Map<number,Run["formationTransitions"][number]>();
  let cursor=0,added=0;
  for (const [i,s] of segments.entries()) {
    const card=formations[i];
    const check=()=>{
      if (formations.length+added>=maxCards || s.holdSource!=="loose" || s.stacked || !usable(card) ||
          s.endTime-s.startTime<seconds-EPS || s.representativeTime!==card.videoTime ||
          !s.sourceFrameTimestamps?.length || s.sourceFrameTimestamps[0]!==s.startTime ||
          s.sourceFrameTimestamps[s.sourceFrameTimestamps.length-1]!==s.endTime) return;
      const poses:Pose[]=[];
      // 原始采样保留实际时间。仅匹配旧段来源键时沿用组卡的百分秒精度，一一对应后才使用实测速度。
      while (cursor<frames.length && round2(frames[cursor].timestamp)<s.startTime) cursor++;
      for (let j=cursor;j<frames.length && round2(frames[j].timestamp)<=s.endTime;j++) {
        if (motion.edits.has(j)) return;
        const row=observed(frames[j],run.expectedPeople,routeGroundPointOf),prev=poses[poses.length-1];
        if (!row || round2(row.t)!==s.sourceFrameTimestamps[poses.length] ||
            (prev && (row.order!==prev.order || Math.abs((row.t-prev.t)*run.sampleFps-1)>=.5))) return;
        poses.push(row);
      }
      if (poses.length!==s.sourceFrameTimestamps.length) return;
      return split(s,card,poses,motion,ground);
    };
    const result=check();
    const edge=incoming.get(i);
    if (edge) oldEdges.set(spans.length,edge);
    if (!result || formations.some(f=>f.formationId===result.card.formationId)) {
      cards.push(card);
      spans.push(s);
      continue;
    }
    const extra={...result.card,name:"队形 "+(cards.length+(result.first?2:1))+" · "+result.card.name};
    internal.add(spans.length+1);
    cards.push(...(result.first?[card,extra]:[extra,card]));
    spans.push(...result.segments);
    added++;
  }
  if (!added) return run;
  const transitions=spans.flatMap((s,i)=>{
    const old=oldEdges.get(i);
    if (!old && !internal.has(i)) return [];
    if (old && old.fromFormationId===spans[i-1].linkedFormationId && old.toFormationId===s.linkedFormationId) return [old];
    return buildFormationTransitions([spans[i-1],s]);
  });
  return {...run,formations:cards,segments:spans,formationTransitions:transitions};
}
