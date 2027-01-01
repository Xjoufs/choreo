import type { Formation } from "../../types/formation";
import type { AutoFormationAnalysisRun as Run, NativePosePerson, NativePosePoint as Point } from "../../types/nativePose";
import { median } from "../../utils/collections";
import { buildFormationTransitions } from "../autoFormationAnalysis";
import type { GroundPlane } from "../groundPlane";
import { recognitionView } from "../identityContinuity";
import { numberAfterSwaps, numberBeforeSwaps } from "../swapRecords";
import { DEPTH_MARGIN, NET_SPEED_LIMIT, ORDER_MARGIN, referenceHeights, SAME_FORMATION_DISTANCE } from "../holdSegmentation";
import { ELIMINATION_TRACK_MIN_SCORE, IDENTITY_MIN_DETECTION_SCORE } from "../identityFrames";
import { MIN_OWN_MOVE_SECONDS, MIN_PAUSE_SECONDS, MOVE_MIN_NET_BODY, routeGroundPointOf,
  SHORT_TRANSITION_STAND_SECONDS, SHORT_TRANSITION_STAND_SPREAD_BODY, type TrajectoryPoint } from "../realTrajectories";
import type { Motion } from "./playback";
import { restCard, type Stop } from "./rest";
import { observed, planted, type Pose } from "./stance";
import { supportedPose } from "./support";
import { orderedRuns, shapeChanges, projectedChange, type Moving } from "./shapeChange";

const EPS=1e-6;
const spread=SHORT_TRANSITION_STAND_SPREAD_BODY;
type Sample=Pose["actors"][number];
type Window={ first:number; last:number; start:number; end:number; inner:Pose[]; rep:Pose; ids:number[]; speed:number; moving?:Moving };
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const strong=({person:p}:Sample)=>p.confidence>=ELIMINATION_TRACK_MIN_SCORE && p.identityConfidence===1;
function lowKnee(p:NativePosePerson) {
  const left=p.keypoints.find(k=>k.name==="left_ankle" && k.score>=.5);
  const right=p.keypoints.find(k=>k.name==="right_ankle" && k.score>=.5);
  return left && right && p.keypoints.some(k=>(k.name==="left_knee" || k.name==="right_knee") &&
    k.score>=.5 && k.y>=Math.max(left.y,right.y));
}

export function mayPose(run:Run) {
  return run.sampleFps>=8 && run.frames.some(f=>f.persons.filter(lowKnee).length>=2 ||
    f.persons.length===run.expectedPeople && f.detectionCandidates?.length===run.expectedPeople &&
    f.persons.every(p=>p.identityConfidence===1 && p.keypoints.some(k=>
      (k.name==="left_knee" || k.name==="right_knee") && k.score>=.5)));
}

// 双踝都清晰，膝低至脚面，髋仍在脚上方。排除卧倒、抬脚和横向拉宽的框。
function contact({person,hip,height,feet}:Sample) {
  if (feet.length!==2 || feet[0].name===feet[1].name) return;
  const low=Math.max(feet[0].y,feet[1].y);
  const {x1,x2,y1,y2}=person.bbox;
  if (hip.y>=low || y2-y1<=x2-x1) return;
  const knees=person.keypoints.filter(p=>(p.name==="left_knee" || p.name==="right_knee") &&
    p.score>=.5 && p.x>=x1 && p.x<=x2 && p.y>=low && p.y<=y2 && p.y-hip.y>height*DEPTH_MARGIN);
  if (knees.length) return {x:median(knees.map(k=>k.x)),y:median(knees.map(k=>k.y))};
}

function inspect(inner:Pose[]):Window|undefined {
  const first=inner[0].t,last=inner[inner.length-1].t;
  const common=inner.filter(f=>f.actors.every(strong));
  if (common.length*2<=inner.length) return;
  const knees=inner.map(row=>row.actors.map(contact));
  if (!knees.some(row=>row.filter(Boolean).length>=2)) return;
  const n=Math.max(1,Math.floor(inner.length/3));
  const delta=(xs:number[])=>median(xs.slice(-n))-median(xs.slice(0,n));
  const duration=delta(inner.map(p=>p.t));
  let speed=0;
  const heights:number[]=[];
  for (let i=0;i<inner[0].actors.length;i++) {
    const body=inner.map(f=>f.actors[i]);
    const h=median(body.map(p=>p.height));
    const hip=body.map(p=>p.hip.x),bottom=body.map(p=>p.person.bbox.y2);
    if (Math.max(...hip)-Math.min(...hip)>ORDER_MARGIN*h ||
        Math.abs(bottom[0]-bottom[bottom.length-1])>DEPTH_MARGIN*h || !planted(body,h,spread)) return;
    speed=Math.max(speed,Math.hypot(delta(hip),delta(bottom))/(duration*h));
    if (!(speed<=NET_SPEED_LIMIT)) return;
    heights.push(h);
  }
  // 同一批人同时保持一段时间。个别相邻帧可帮助判断连续性，站位和点名只能取全员可靠的实测帧。
  let best: Window|undefined;
  for (let i=0,j=0;i<inner.length;i++) {
    while (j<inner.length && inner[j].t-inner[i].t<MIN_PAUSE_SECONDS-EPS) j++;
    if (j===inner.length) break;
    if (j-i<2) continue;
    const ids:number[]=[];
    for (const [k,h] of heights.entries()) {
      const points=knees.slice(i,j+1).map(row=>row[k]).filter((p):p is Point=>!!p);
      if (points.length!==j-i+1) continue;
      const mid={x:median(points.map(p=>p.x)),y:median(points.map(p=>p.y))};
      if (points.every(p=>distance(p,mid)<=spread*h)) ids.push(k+1);
    }
    if (ids.length<2) continue;
    for (const rep of common) {
      if (rep.t<inner[i].t || rep.t>inner[j].t) continue;
      if (!best || Math.abs(2*rep.t-first-last)<Math.abs(2*best.rep.t-first-last)-EPS) {
        best={first,last,rep,ids,speed,inner,start:inner[i].t,end:inner[j].t};
      }
    }
  }
  return best;
}

type Basis=ReturnType<typeof recognitionView>;
type Heights=ReturnType<typeof referenceHeights>;
function groups(run:Run,motion:Pick<Motion,"leg"|"edits">,basis:Basis,tall:Heights,ground?:GroundPlane) {
  const {expectedPeople,sampleFps}=run,frames=basis?.source.frames??run.frames;
  const found:{first:number;last:number;best:Window}[]=[];
  const seq:Pose[]=[];
  for (let i=0;i<frames.length;i++) {
    const f=frames[i];
    const row=motion.edits.has(i)?undefined:observed(f,expectedPeople,routeGroundPointOf,IDENTITY_MIN_DETECTION_SCORE);
    if (!row || ground && (f.needsReview || f.detectionCandidates?.length!==expectedPeople ||
        !row.actors.every(strong))) {seq.length=0;continue;}
    const previous=seq[seq.length-1];
    if (previous && (row.order!==previous.order || Math.abs((row.t-previous.t)*sampleFps-1)>=.5)) seq.length=0;
    const heights=ground ? undefined : tall.get(f);
    row.actors.forEach((p,j)=>{p.height=Math.max(p.height,heights?.get(j+1)??0);});
    seq.push(row);
    while (seq.length && row.t-seq[0].t>=SHORT_TRANSITION_STAND_SECONDS-EPS) {
      const win=ground ? supportedPose(seq.slice(),motion,ground) : inspect(seq.slice());
      seq.shift();
      if (!win) continue;
      const prior=found[found.length-1];
      if (!prior || win.first>prior.last+EPS || prior.best.rep.order!==win.rep.order) {
        found.push({first:win.first,last:win.last,best:win});
      } else {
        prior.last=win.last;
        if (win.speed<prior.best.speed) prior.best=win;
      }
    }
  }
  return found;
}

// 同序的完整观察段只取一次中心构图。去掉队伍平移后，主体相对站位持续，
// 允许少数人仍在迈步。原图落脚高度和舞台纵深须同时支持两组人的前后关系。
function layered(seq:Pose[],motion:Pick<Motion,"leg">,ground:GroundPlane) {
  const first=seq[0].t,last=seq[seq.length-1].t;
  if (last-first<SHORT_TRANSITION_STAND_SECONDS-EPS) return;
  const mid=Math.floor((seq.length-1)/2), rep=seq[mid];
  let n=1;
  while (mid>=n && seq[mid+n].t-seq[mid-n].t<MIN_PAUSE_SECONDS-EPS) n++;
  if (n>mid) return;
  const inner=seq.slice(mid-n,mid+n+1),start=inner[0].t,end=inner[inner.length-1].t;
  const paths=rep.actors.map((_,j)=>motion.leg(j+1,rep.t-MIN_OWN_MOVE_SECONDS,rep.t+MIN_OWN_MOVE_SECONDS));
  const at=(t:number)=>paths.flatMap(path=>path?.filter(p=>p.t===t)??[]);
  const current=at(rep.t),unit=ground.unitsPerBody;
  if (current.length!==paths.length) return;
  const project=(p:Point)=>(p.x-50)/(ground.middleDepth*unit+50-p.y);
  const order=current.map((p,j)=>({x:project(p),id:j+1})).sort((a,b)=>a.x-b.x);
  if (order.map(p=>p.id).join(",")!==rep.order) return;
  for (const t of [rep.t-MIN_OWN_MOVE_SECONDS,rep.t+MIN_OWN_MOVE_SECONDS]) {
    const side=at(t);
    if (side.length!==current.length || Math.max(...relative(current,side,unit))<SAME_FORMATION_DISTANCE) return;
  }
  const peak=current.map(()=>0);
  for (const f of inner) {
    const row=at(f.t);
    if (row.length!==current.length) return;
    relative(current,row,unit).forEach((d,j)=>{peak[j]=Math.max(peak[j],d);});
  }
  if (Math.max(...peak)>SAME_FORMATION_DISTANCE || peak.filter(v=>v<=spread).length*2<=peak.length) return;
  // 穿行时也可能短暂对齐。检查完整同序段内相对队伍中心的横向跨度，
  // 再要求至少两层都有横向分开的同排伙伴，独立领舞者自身必须稳定。
  const shifts=seq.map(f=>median(f.actors.map((p,j)=>p.hip.x-rep.actors[j].hip.x)));
  const levels=rep.actors.map((p,j)=>{
    const x=seq.map((f,i)=>f.actors[j].hip.x-shifts[i]);
    const height=median(seq.map(f=>f.actors[j].height));
    return {j,height,span:(Math.max(...x)-Math.min(...x))/height,
      floor:median(inner.map(f=>f.actors[j].floor)),...current[j]};
  }).sort((a,b)=>a.y-b.y);
  if (levels.some(p=>p.span>SAME_FORMATION_DISTANCE)) return;
  const paired=(row:typeof levels)=>row.filter(p=>row.some(q=>
    Math.abs(p.x-q.x)>=MOVE_MIN_NET_BODY*unit && Math.abs(p.y-q.y)<=SAME_FORMATION_DISTANCE*unit &&
    Math.abs(p.floor-q.floor)<=DEPTH_MARGIN*(p.height+q.height)/2));
  for (let i=2;i<=levels.length-2;i++) {
    if (levels[i].y-levels[i-1].y<MOVE_MIN_NET_BODY*unit) continue;
    const back=levels.slice(0,i),front=levels.slice(i);
    const a=paired(back),b=paired(front);
    if (!a.length || !b.length || levels.some(p=>!a.includes(p) && !b.includes(p) && peak[p.j]>spread)) continue;
    const gaps=inner.map(f=>(Math.min(...front.map(p=>f.actors[p.j].floor))-
      Math.max(...back.map(p=>f.actors[p.j].floor)))/median(f.actors.map(p=>p.height)));
    if (Math.min(...gaps)<=0 || median(gaps)<=DEPTH_MARGIN) continue;
    return {first,last,best:{first,last,inner,start,end,rep,speed:Math.max(...peak)/(end-start),ids:[]}};
  }
}

function relative(current:Point[],other:Point[],unit:number) {
  const dx=current.map((p,i)=>p.x-other[i].x),dy=current.map((p,i)=>p.y-other[i].y);
  const x=median(dx),y=median(dy);
  return dx.map((v,i)=>Math.hypot(v-x,dy[i]-y)/unit);
}

function distinct(current:Point[],other:Point[],units:number,moving?:Moving) {
  const steps=current.map((p,i)=>distance(p,other[i])/units);
  if (!(steps.reduce((sum,x)=>sum+x,0)>=steps.length*SAME_FORMATION_DISTANCE)) return false;
  if (moving && !projectedChange(moving,current,other,units)) return false;
  return moving?.change.axis==="x" || Math.max(...steps)>=MOVE_MIN_NET_BODY;
}

// 只在未被既有卡片覆盖的空档标注。前后代表时刻也从同一条物理轨迹取，不能用模板间距制造新队形。
export function withPoseMoments(run:Run,motion:Motion,ground:GroundPlane,usable:(f:Formation)=>boolean,maxCards:number) {
  // 先保留原有低位造型，再检查剩余空档；不占掉已有卡的名额或修改其时钟。
  // 原始实框、原始号和同一人的实测三者一起切换。只比较相邻构图，不在这里拼接走位。
  const basis=motion.poseSamples && recognitionView(run);
  const data=basis && motion.poseSamples ? {leg:motion.poseSamples,edits:motion.edits} : motion;
  if (run.formations.length>=maxCards) return run;
  const tall=referenceHeights(basis?.source.frames??run.frames);
  const low=insertPoses(run,data,ground,usable,maxCards,"low",basis,tall);
  const still=insertPoses(low,data,ground,usable,maxCards,"support",basis,tall);
  const moving=insertPoses(still,data,ground,usable,maxCards,"moving",basis,tall);
  return insertPoses(moving,data,ground,usable,maxCards,"layers",basis,tall);
}

function insertPoses(run:Run,motion:Pick<Motion,"leg"|"edits">,ground:GroundPlane,
    usable:(f:Formation)=>boolean,maxCards:number,mode:"low"|"support"|"moving"|"layers",basis:Basis,tall:Heights) {
  const {formations,segments,formationTransitions:edges}=run;
  if (formations.length>=maxCards) return run;
  const additions=new Map<number,Stop[]>();
  let count=formations.length, i=1;
  const candidates:ReturnType<typeof groups>=mode==="moving" ?
    shapeChanges(run,basis?.source.frames??run.frames,motion.edits,tall) :
    mode==="layers" ? orderedRuns(run,basis?.source.frames??run.frames,motion.edits,tall).flatMap(seq=>
      layered(seq.map(r=>r.pose),motion,ground)??[]) :
    groups(run,motion,basis,tall,mode==="support" ? ground : undefined);
  for (const {first,last,best} of candidates) {
    if (count>=maxCards) break;
    while (i<segments.length && first>=segments[i].endTime) i++;
    if (i===segments.length) break;
    const left=segments[i-1],right=segments[i];
    const from=formations[i-1],to=formations[i];
    const t=best.rep.t,swaps=basis?.swaps??[];
    // 造型的有效区间内必须是同一套显示编号。两侧的采样只用于判断实测是否持续。
    if (swaps.some(s=>[s.time,s.endTime].some(time=>
      time!==undefined && time>best.start+EPS && time<=best.end+EPS))) continue;
    if (mode!=="low" && !usable(from)) continue;
    // 短构图的全员实框和前卡足以提供身份。下一卡若只是有框失跟，
    // 只借前卡的名字与颜色，不把下一卡的失跟状态写进当前卡，也不改下一卡。
    const earlier=mode==="layers" && !usable(to) && to.dancers.some(d=>d.observedWhileLost) &&
      usable({...to,dancers:to.dancers.map(d=>d.trackingState==="lost" && d.observedWhileLost &&
        !d.unidentified && d.trackId==="dancer-"+d.id ? from.dancers.find(q=>q.id===d.id)??d : d)});
    if (first-left.endTime<MIN_OWN_MOVE_SECONDS-EPS || right.startTime-last<MIN_OWN_MOVE_SECONDS-EPS ||
        !from.isAIGenerated || from.isManuallyEdited || from.startTime!=null || from.endTime!=null || (!earlier && !usable(to))) continue;
    const list=additions.get(i)??[],prev=list[list.length-1];
    const start=prev?.card.videoTime??left.representativeTime;
    if (first-start<MIN_OWN_MOVE_SECONDS-EPS) continue;
    const before:Point[]=[],after:Point[]=[],cast:{point:TrajectoryPoint}[]=[];
    for (let id=1;id<=run.expectedPeople;id++) {
      const path=motion.leg(numberBeforeSwaps(swaps,t,id),start,right.representativeTime);
      const p=path?.find(q=>q.t===t);
      if (!path || !p) break;
      before.push(path[0]);
      after.push(path[path.length-1]);
      cast.push({point:{t,x:p.x,y:p.y,kind:p.estimated?"filled":"seen"}});
    }
    const current=cast.map(c=>c.point);
    const moving=best.moving;
    // 行进中的构图只与支持它的原卡比较相对位移。另一侧仍要满足普通队形的独立位移。
    const proof=moving && {...moving,ids:moving.ids.map(j=>numberAfterSwaps(swaps,t,j+1)-1)};
    const end=right.representativeTime;
    if (proof && proof.anchor!==start && proof.anchor!==end) continue;
    if (cast.length!==run.expectedPeople ||
        !distinct(current,before,ground.unitsPerBody,proof?.anchor===start?proof:undefined) ||
        !distinct(current,after,ground.unitsPerBody,proof?.anchor===end?proof:undefined)) continue;
    if (mode==="layers" && [before,after].some(side=>
      median(relative(current,side,ground.unitsPerBody))<SAME_FORMATION_DISTANCE)) continue;
    const inner=swaps.length ? best.inner.map(row=>({...row,
      actors:row.actors.map((_,j)=>row.actors[numberBeforeSwaps(swaps,t,j+1)-1])})) : best.inner;
    const ids=best.ids.map(id=>numberAfterSwaps(swaps,t,id)).sort((a,b)=>a-b);
    const stop=restCard(earlier?from:to,{...best,inner,cast},"pose",ids);
    if (formations.some(f=>f.formationId===stop.card.formationId)) continue;
    stop.card.name="队形 "+(i+1+count-formations.length)+" · "+stop.card.name;
    list.push(stop);
    additions.set(i,list);
    count++;
  }
  if (!additions.size) return run;
  const inserted=(j:number)=>(additions.get(j)??[]).map(s=>s.segment);
  return {...run,
    formations:formations.flatMap((f,j)=>[...(additions.get(j)??[]).map(s=>s.card),f]),
    segments:segments.flatMap((s,j)=>[...inserted(j),s]),
    formationTransitions:edges.flatMap(edge=>{
      const j=formations.findIndex(f=>f.formationId===edge.toFormationId);
      return additions.has(j) && formations[j-1].formationId===edge.fromFormationId
        ? buildFormationTransitions([segments[j-1],...inserted(j),segments[j]]) : [edge];
    })};
}
