import type { AutoFormationAnalysisRun as Run, NativePoseFrameDetection as Frame, NativePosePoint as Point } from "../../types/nativePose";
import { median } from "../../utils/collections";
import { CALM_WINDOW_SECONDS as SIDE, CROUCH_RATIO, DEPTH_MARGIN as DEPTH, ORDER_MARGIN as ORDER,
  referenceHeights, SWAY_FEET_LEVEL_RATIO } from "../holdSegmentation";
import { ELIMINATION_TRACK_MIN_SCORE as STRONG, IDENTITY_MIN_DETECTION_SCORE } from "../identityFrames";
import { MOVE_MIN_NET_BODY, routeGroundPointOf } from "../realTrajectories";
import { observed, type Pose } from "./stance";

const EPS=1e-6;
const mean=(xs:number[])=>xs.reduce((sum,x)=>sum+x,0)/xs.length;
const rms=(xs:number[])=>Math.sqrt(mean(xs.map(x=>x*x)));
const opposite=<T,>(xs:T[],i:number)=>xs[xs.length-1-i];
const wings=<T,>(xs:T[])=>xs.slice(0,Math.floor(xs.length/2));
type Sample={pose:Pose; heights:number[]};
type Pair={a:number;b:number;sign:number};
type Layer=Pair & {gap:number;turn:boolean};
type Change={axis:"x"|"y";pairs:Pair[];extent:number};

// 只对同一批实框同序的连续段比较。剔除全队平移，同时保留固定身高和当帧身高两把尺，防变焦。
function measure({pose,heights}:Sample,unit:number) {
  const body=median(pose.actors.map(p=>p.height));
  const centre=mean(pose.actors.map(p=>p.hip.x)),level=mean(pose.actors.map(p=>p.floor));
  const row=pose.actors.map((p,id)=>{
    const {hip,floor,height,person,feet}=p;
    const ankles=feet.length===2 && feet[0].name!==feet[1].name ? feet.map(k=>k.x).sort((a,b)=>a-b) : [];
    const strong=person.confidence>=STRONG && feet.some(k=>Math.abs(floor-k.y)<=height*SWAY_FEET_LEVEL_RATIO);
    const lateral=[hip.x,...ankles].flatMap(x=>[(x-centre)/unit,(x-centre)/body]);
    const support=ankles.length ? feet.map(f=>({x:(f.x-centre)/unit,y:(f.y-level)/unit})) : [];
    const upper=ankles.length ? Math.min(feet[0].y,feet[1].y)/unit : NaN;
    return {id,strong,lateral,upper,support,x:lateral[0],floor:floor/unit,bottom:person.bbox.y2/unit,
      hip:hip.y/unit,leg:(floor-hip.y)/body,height:height/body,ratio:height/heights[id]};
  }).sort((a,b)=>a.x-b.x);
  const width=median(wings(row).map((p,i)=>opposite(row,i).x-p.x));
  const asymmetry=rms(row.map((p,i)=>p.x+opposite(row,i).x));
  return {pose,row,width,asymmetry,t:pose.t};
}
type Row=ReturnType<typeof measure>;
type Read=(r:Row)=>number;
const ground=["floor","bottom"] as const;

// 在候选时刻两侧分别核对原片。中间的转折须同时得到前、后窗支持，匀速穿过不算。
function profile(rows:Row[],i:number,left:number,right:number,canTurn:boolean) {
  const rep=rows[i],count=rep.row.length;
  const all=rows.slice(left,right+1),sides=[rows.slice(left,i),rows.slice(i+1,right+1)];
  const inner=all.filter(r=>Math.abs(r.t-rep.t)<=SIDE/2+EPS);
  const core=inner.filter(r=>Math.abs(r.t-rep.t)<=SIDE/4+EPS);
  if (core.length<3) return;
  const visible=rep.row.map((_,p)=>all.every(r=>r.row[p].strong));
  const paired=visible.map((v,p)=>v && opposite(visible,p));
  const pairs=wings(paired).flatMap((v,p)=>v?[p]:[]);
  if (!pairs.length || paired.filter(Boolean).length*2<=count) return;
  const balanced=(r:Row)=>r.asymmetry<=ORDER+EPS &&
    ground.every(k=>rms(pairs.map(p=>r.row[p][k]-opposite(r.row,p)[k]))<=DEPTH+EPS);
  if (sides.some(g=>g.filter(balanced).length*2<=g.length)) return;
  if (paired.some((v,p)=>v && sides.some(g=>median(g.map(r=>r.row[p].ratio))<CROUCH_RATIO))) return;
  const peak=(read:Read,sign:number)=>{
    const value=median(core.map(read));
    return sides.every(g=>sign*(value-median(g.map(read)))>=-EPS);
  };
  const wide=peak(r=>r.width,1),narrow=peak(r=>r.width,-1);
  if (!canTurn && !wide && !narrow) return;
  const layers=new Map<number,Layer>();
  for (let a=0;a<count;a++) for (let b=a+1;b<count;b++) {
    if (!paired[a] || !paired[b] || a+b===count-1) continue;
    const gap=(k:"floor"|"bottom"|"height"|"leg"|"hip"|"upper")=>(r:Row)=>r.row[a][k]-r.row[b][k];
    const dy=median(inner.map(gap("floor"))),sign=Math.sign(dy);
    if (Math.abs(dy)<=DEPTH+EPS || !ground.every(k=>
        [inner,...sides].every(g=>sign*median(g.map(gap(k)))>DEPTH+EPS))) continue;
    // 翻层需要脚底、框底、髋高、身高及腿长同向，两翼的层差同步到达极值。
    const upper=canTurn ? inner.map(gap("upper")).filter(Number.isFinite) : [];
    const turn=upper.length*2>inner.length && sign*median(upper)>DEPTH+EPS &&
      sign*median(inner.map(gap("hip")))>EPS &&
      sign*median(inner.map(gap("height")))>DEPTH+EPS && sign*median(inner.map(gap("leg")))>DEPTH+EPS &&
      ground.every(k=>peak(r=>gap(k)(r)+opposite(r.row,a)[k]-opposite(r.row,b)[k],sign));
    layers.set(a*count+b,{a,b,sign,turn,gap:Math.abs(dy)});
  }
  if (!layers.size) return;
  const lateral=paired.map((ok,p)=>ok ? Array.from({length:6},(_,j)=>{
    const xs=inner.map(r=>r.row[p].lateral[j]).filter(Number.isFinite);
    return xs.length*2>inner.length ? median(xs) : NaN;
  }) : undefined);
  return {rep,inner,layers,lateral,width:median(inner.map(r=>r.width)),wide,narrow};
}
type Profile=NonNullable<ReturnType<typeof profile>>;

// 同步屈膝可以抵消变焦产生的框高变化。由宽到窄，求所有成对距离允许的共同缩放区间。
// 若一次等比缩放加平移能解释髋横距、落脚和框底的全部差异，就没有证据表明两翼移动。
function sameProjection(a:Profile,b:Profile) {
  const [wide,narrow]=a.width>b.width?[a,b]:[b,a];
  const ids=a.lateral.flatMap((v,i)=>v && b.lateral[i]?[i]:[]);
  let lo=0,hi=1;
  for (const axis of ["x",...ground] as const) {
    const at=(p:Profile)=>ids.map(i=>median(p.inner.map(r=>r.row[i][axis])));
    const x=at(wide),y=at(narrow),tolerance=axis==="x"?ORDER:DEPTH;
    for (let i=0;i<x.length;i++) for (let j=i+1;j<x.length;j++) {
      const dx=x[j]-x[i],dy=y[j]-y[i];
      if (Math.abs(dx)<=EPS) {
        if (Math.abs(dy)>tolerance+EPS) return false;
        continue;
      }
      const scale=dy/dx,error=tolerance/Math.abs(dx);
      lo=Math.max(lo,scale-error);
      hi=Math.min(hi,scale+error);
      if (lo>hi+EPS) return false;
    }
  }
  return true;
}

// 全段复核。除去共同的移动，必须有一对相对的舞者都离开原支点。
// 比较同样长的半秒段，两翼间距的集中变化须明显超过两端的漂移。
function opening(rows:Row[],current:Profile,anchor:Profile,pairs:Pair[]) {
  const [a,b]=current.rep.t<anchor.rep.t?[current,anchor]:[anchor,current];
  const from=a.rep.t,to=b.rep.t,sign=Math.sign(b.width-a.width);
  const body=rows.filter(r=>r.t>=from-EPS && r.t<=to+EPS);
  const released=(i:number)=>{
    const feet=body.map(r=>r.row[i].support).filter(f=>f.length===2);
    if (feet.length*2<=body.length) return false;
    return !feet[0].some(p=>feet.every(sample=>
      sample.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<=SWAY_FEET_LEVEL_RATIO+EPS)));
  };
  if (!pairs.some(p=>released(p.a) && released(p.b))) return false;
  const whole=rows.filter(r=>r.t>=from-SIDE-EPS && r.t<=to+SIDE+EPS);
  const width:number[]=[],steps:number[]=[];
  for (let i=0,l=0,r=0;i<whole.length;i++) {
    const t=whole[i].t;
    while (t-whole[l].t>SIDE/2+EPS) l++;
    while (r<whole.length && whole[r].t-t<=SIDE/2+EPS) r++;
    width.push(median(whole.slice(l,r).map(s=>s.width)));
  }
  for (let i=0,j=0;i<whole.length;i++) {
    while (j<whole.length && whole[j].t-whole[i].t<SIDE-EPS) j++;
    if (j===whole.length) break;
    steps.push(sign*(width[j]-width[i])*SIDE/(whole[j].t-whole[i].t));
  }
  return Math.max(...steps)>Math.max(0,steps[0],steps[steps.length-1])+ORDER+EPS;
}

function compare(current:Profile,anchor:Profile,rows:Row[]):Change|undefined {
  const count=current.lateral.length;
  const common=current.lateral.map((p,j)=>p && anchor.lateral[j]);
  if (common.filter(Boolean).length*2<=count) return;
  const shared=[...current.layers].filter(([key])=>anchor.layers.has(key));
  const changed=shared.filter(([key,e])=>e.sign!==anchor.layers.get(key)!.sign);
  const both=(entries:typeof shared)=>entries.filter(([,p])=>entries.some(([,q])=>
    p.a+q.b===count-1 && p.b+q.a===count-1 && p.sign===-q.sign));
  if (changed.length) {
    const turns=both(changed.filter(([key,p])=>p.turn && anchor.layers.get(key)!.turn));
    if (!turns.length || !turns.every(([,p])=>[p.a,p.b].every(i=>
        [current,anchor].every(s=>s.lateral[i]!.every(Number.isFinite))))) return;
    const extent=Math.max(...turns.map(([key,p])=>p.gap+anchor.layers.get(key)!.gap));
    return {axis:"y",pairs:turns.map(([,p])=>p),extent};
  }
  const diff=current.width-anchor.width;
  if (!both(shared).length || Math.abs(diff)<=2*ORDER+EPS || sameProjection(current,anchor) ||
      !(diff>0 ? current.wide && anchor.narrow : current.narrow && anchor.wide)) return;
  // 收展必须是左右两翼一起移动。髋、左边的脚、右边的脚在两种尺度下都要越过横序容差。
  const pairs:Pair[]=[];
  for (const [a,v] of wings(common).entries()) if (v) {
    const b=count-1-a,sign=Math.sign(diff);
    for (const i of [a,b]) {
      const side=i===a?-sign:sign;
      if (!current.lateral[i]!.every((x,j)=>(x-anchor.lateral[i]![j])*side>ORDER+EPS)) return;
    }
    pairs.push({a,b,sign});
  }
  if (pairs.length && opening(rows,current,anchor,pairs)) return {axis:"x",pairs,extent:Math.abs(diff)};
}

type Candidate={phase:Profile;change:Change;anchor:number};
type Peaks=Map<number,{phase:Profile;value:number}[]>;
function collect(peaks:Peaks,p:Profile) {
  const add=(key:number,index:number,value:number)=>{
    const pair=peaks.get(key)??[];
    if (!pair[index] || pair[index].value<value-EPS) pair[index]={phase:p,value};
    peaks.set(key,pair);
  };
  if (p.narrow) add(-1,0,-p.width);
  if (p.wide) add(-1,1,p.width);
  for (const [key,layer] of p.layers) if (layer.turn) add(key,layer.sign>0?1:0,layer.gap);
}

// 各空档只与左右紧邻的卡配对。分别记录收、展和各层的相反极值，避免后面的动作抢走前面的证据。
function transition(seq:Sample[],segments:Run["segments"]) {
  if (!seq.length || seq[seq.length-1].pose.t-seq[0].pose.t<3*SIDE-EPS) return [];
  const first=seq[0].pose.t+SIDE-EPS,last=seq[seq.length-1].pose.t-SIDE+EPS;
  if (!segments.some(s=>s.startTime<=last && s.endTime>=first) ||
      segments.some(s=>s.startTime<=first && s.endTime>=last)) return [];
  const unit=median(seq.map(s=>median(s.heights)));
  const rows=seq.map(s=>measure(s,unit));
  // 两人相对身高从 +DEPTH 变到 -DEPTH，至少一人的身高变化必须超过 DEPTH。
  // 先检查全段变化上界，长时间静止或整队平移不必逐帧两两核对。
  const range=(read:Read)=>{
    let lo=Infinity,hi=-Infinity;
    for (const r of rows) {
      const value=read(r);
      lo=Math.min(lo,value);
      hi=Math.max(hi,value);
    }
    return hi-lo;
  };
  const canTurn=rows[0].row.some((_,j)=>range(r=>r.row[j].height)>DEPTH+EPS);
  if (!canTurn && range(r=>r.width)<=2*ORDER+EPS) return [];
  const held=new Map<number,Peaks>(),gaps=new Map<number,Peaks>();
  for (let i=0,left=0,right=0,j=0;i<rows.length;i++) {
    const {t}=rows[i];
    while (left<i && t-rows[left+1].t>=SIDE-EPS) left++;
    while (right<rows.length && rows[right].t-t<SIDE-EPS) right++;
    if (right===rows.length) break;
    if (t-rows[left].t<SIDE-EPS) continue;
    while (j<segments.length && t>segments[j].endTime) j++;
    const anchor=j<segments.length && t>=segments[j].startTime;
    if (!anchor && ((j && rows[left].t<=segments[j-1].endTime+EPS) ||
        (j<segments.length && rows[right].t>=segments[j].startTime-EPS))) continue;
    const p=profile(rows,i,left,right,canTurn);
    if (!p) continue;
    const map=anchor?held:gaps;
    const peaks=map.get(j)??new Map();
    collect(peaks,p);
    map.set(j,peaks);
  }
  const out=[];
  for (const [j,peaks] of gaps) {
    let best:Candidate|undefined;
    for (const k of [j-1,j]) {
      const anchors=held.get(k);
      if (!anchors) continue;
      for (const [key,pair] of peaks) for (const side of [0,1]) {
        const phase=pair[side]?.phase,other=anchors.get(key)?.[1-side]?.phase;
        if (!phase || !other || Math.abs(phase.rep.t-other.rep.t)<=SIDE+EPS) continue;
        const change=compare(phase,other,rows);
        if (change && (!best || change.extent>best.change.extent+EPS ||
            (Math.abs(change.extent-best.change.extent)<=EPS && phase.rep.t<best.phase.rep.t))) {
          best={phase,change,anchor:segments[k].representativeTime};
        }
      }
    }
    if (best) out.push(moment(best,unit));
  }
  return out;
}

function moment({phase,change,anchor}:Candidate,unit:number) {
  const inner=phase.inner.map(r=>r.pose),first=inner[0].t,last=inner[inner.length-1].t;
  const rep=phase.rep.pose,ids=phase.rep.row.map(p=>p.id);
  const speed=Math.max(...inner[0].actors.map((p,j)=>{
    const q=inner[inner.length-1].actors[j];
    return Math.hypot(p.hip.x-q.hip.x,p.floor-q.floor)/((last-first)*unit);
  }));
  const moving={change,anchor,ids};
  return {first,last,best:{first,last,rep,inner,start:first,end:last,speed,ids:[] as number[],moving}};
}
export type Moving=ReturnType<typeof moment>["best"]["moving"];

// 同一对人在舞台上的方向也要合得上。两翼反向走时看间距变化，不能靠整队横移凑位移。
export function projectedChange({ids,change}:Moving,current:Point[],anchor:Point[],unit:number) {
  const {pairs,axis}=change;
  if (axis==="y") return pairs.every(({a,b,sign})=>
    (current[ids[a]].y-current[ids[b]].y)*sign>DEPTH*unit &&
    (anchor[ids[b]].y-anchor[ids[a]].y)*sign>DEPTH*unit);
  const dx=current.map((p,i)=>(p.x-anchor[i].x)/unit),centre=mean(dx);
  return pairs.every(({a,b,sign})=>(centre-dx[ids[a]])*sign>ORDER && (dx[ids[b]]-centre)*sign>ORDER) &&
    pairs.some(({a,b,sign})=>(dx[ids[b]]-dx[ids[a]])*sign>=MOVE_MIN_NET_BODY);
}

export function shapeChanges(run:Run,frames:Frame[],edits:ReadonlyMap<number,unknown>,tall=referenceHeights(frames)) {
  return orderedRuns(run,frames,edits,tall).flatMap(seq=>transition(seq,run.segments));
}

export function orderedRuns(run:Run,frames:Frame[],edits:ReadonlyMap<number,unknown>,tall:ReturnType<typeof referenceHeights>) {
  const {expectedPeople:count,sampleFps:fps}=run;
  const out:Sample[][]=[];
  if (count<3 || fps<8) return out;
  const seq:Sample[]=[];
  const flush=()=>{
    if (seq.length) out.push(seq.slice());
    seq.length=0;
  };
  for (const [i,f] of frames.entries()) {
    const pose=!edits.has(i) && !f.needsReview && f.detectionCandidates?.length===count &&
      observed(f,count,routeGroundPointOf,IDENTITY_MIN_DETECTION_SCORE);
    if (!pose || !pose.actors.every(({person:p,hip})=>p.identityConfidence===1 && (hip.score??0)>=STRONG &&
        p.bbox.x1>=0 && p.bbox.y1>=0 && p.bbox.x2<=f.imageSize.width && p.bbox.y2<=f.imageSize.height)) {
      flush(); continue;
    }
    const heights=pose.actors.map((_,j)=>tall.get(f)?.get(j+1)??0);
    if (heights.some(h=>!(h>0))) {flush();continue;}
    const prev=seq[seq.length-1]?.pose;
    if (prev && (pose.order!==prev.order || Math.abs((pose.t-prev.t)*fps-1)>=.5)) flush();
    seq.push({pose,heights});
  }
  flush();
  return out;
}
