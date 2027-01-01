import { ELIMINATION_TRACK_MIN_SCORE as STRONG, GUESSED_IDENTITY_CONFIDENCE } from "../identityFrames";
import type { Sample } from "./fit";

type Pair = [Sample,Sample];
type Window = { left:Pair; right:Pair };
type Link = { pair:Pair; holder:number; clear:boolean };
type Proposal = { ids:[number,number]; links:Link[] };
const sides=[0,1] as const;
const reliable=(p:Sample)=>p.id && p.hip && p.confidence===1 && p.box.confidence>=STRONG && !p.estimated;
const distance=(a:Sample,b:Sample)=>Math.hypot(a.x-b.x,.7*(a.centreY-b.centreY),.7*(a.bottom-b.bottom),
  .35*(a.h-b.h))/Math.min(a.h,b.h);

function residual(a:Sample,b:Sample,p:Sample) {
  const u=(p.t-a.t)/(b.t-a.t);
  const delta=(field:"x"|"centreY"|"bottom"|"h")=>p[field]-(a[field]+u*(b[field]-a[field]));
  return Math.hypot(delta("x"),.7*delta("centreY"),.7*delta("bottom"),.35*delta("h"))/(a.h+u*(b.h-a.h));
}

// 两次同时认清这对人，中间至少两格没能同时认清，且已经换边。点名附近不允许改。
function windows(rows:Sample[][], anchors:number[], step:number, speed:number) {
  const prior=new Map<string,Pair>(), result:Window[]=[];
  for (const row of rows) {
    const visible=row.filter(reliable);
    for (const a of visible) for (const b of visible) {
      if (a.id!>=b.id!) continue;
      const key=a.id+"/"+b.id, left=prior.get(key), right:Pair=[a,b];
      prior.set(key,right);
      if (!left || a.i-left[0].i<3 || (a.x-b.x)*(left[0].x-left[1].x)>=0) continue;
      const dt=a.t-left[0].t;
      if (dt>2+1e-6 || anchors.some(t=>t>=left[0].t-step/2 && t<=a.t+step/2)) continue;
      if (sides.every(k=>Math.hypot(left[k].x-right[k].x,left[k].y-right[k].y)<=
          (dt*speed+.1)*Math.min(left[k].h,right[k].h))) result.push({ left,right });
    }
  }
  return result;
}

// 只能替换「一人占错框、另一实框空着」。两人原本都在，或者有多个可用解释时不动。
function candidate(row:Sample[], w:Window):Link|undefined {
  const score=(p:Sample,k:0|1)=>residual(w.left[k],w.right[k],p);
  const occupied=row.filter(p=>p.id===w.left[0].id || p.id===w.left[1].id);
  if (occupied.length!==1 || !occupied[0].hip) return;
  const used=occupied[0];
  let result:Link|undefined;
  for (const free of row) {
    if (free.id || !free.hip || free.owner) continue;
    const pair:Pair=used.id===w.left[0].id ? [free,used] : [used,free];
    const a=score(pair[0],0), b=score(pair[1],1);
    const margin=Math.min(score(pair[0],1),score(pair[1],0))-Math.max(a,b);
    if (Math.max(a,b)>.35 || margin<0) continue;
    if (result) return;
    const clear=Math.max(a,b)<=.25 && margin>=.1 &&
      row.every(p=>score(p,0)>=a && score(p,1)>=b);
    result={pair,holder:used.id!,clear};
  }
  return result;
}

// 代价为速度及偏离两邻帧的残差。只在原来至少一个人不可能按时赶到、两条新路线各自
// 都能显著降低代价时，才接受近距离交叉中仅凭逐格位置分不清的候选。
function assess(path:Sample[]) {
  const first=path[0], last=path[path.length-1];
  let peak=0, cost=0, deviation=0, worst=0, travel=0;
  for (let i=1;i<path.length;i++) {
    const a=path[i-1],b=path[i],dt=b.t-a.t,d=distance(a,b);
    peak=Math.max(peak,d/dt);
    cost+=d*d/dt;
    travel+=Math.abs(b.x-a.x);
    if (i+1<path.length) {
      const c=path[i+1],e=residual(first,last,b);
      cost+=residual(a,c,b)**2/Math.min(dt,c.t-b.t);
      deviation+=e*e;
      worst=Math.max(worst,e);
    }
  }
  const drift=(travel-Math.abs(first.x-last.x))/(first.h+last.h);
  return {peak,cost,deviation,worst,drift};
}

function verify(rows:Sample[][],w:Window,links:Link[],speed:number) {
  const strong=links.filter(l=>l.pair.every(p=>p.box.confidence>=STRONG));
  if (strong.length<2) return;
  const ids:[number,number]=[w.left[0].id!,w.left[1].id!];
  if (links.every(l=>l.clear)) {
    // 清晰分离的两个实框沿同一方向运动。只保留有强检测或紧邻强检测且髋清楚的部分。
    for (const k of sides) {
      const path=[w.left[k],...links.map(l=>l.pair[k]),w.right[k]];
      const {drift}=assess(path);
      if (drift>.05) return;
      for (let i=1;i<path.length;i++) {
        const a=path[i-1], b=path[i];
        const d=Math.hypot(a.x-b.x,a.centreY-b.centreY,.35*(a.h-b.h),.6*(a.bottom-b.bottom));
        if (d>speed*(b.t-a.t)*Math.min(a.h,b.h)) return;
      }
    }
    const lo=strong[0].pair[0].i,hi=strong[strong.length-1].pair[0].i;
    return {ids,links:links.filter(({pair})=>{
      const i=pair[0].i;
      return (i>=lo && i<=hi) || ((i===lo-1 || i===hi+1) && pair.every(p=>p.hip!.score>=STRONG));
    })};
  }
  if (strong.filter(l=>l.pair.every(p=>p.hip!.score>=STRONG)).length<2) return;
  for (const k of sides) {
    const near=(start:number,end:number,dir:number)=>{
      for (let i=start;i!==end+dir;i+=dir) {
        const p=rows[i].find(v=>v.id===ids[k] && reliable(v) && v.hip!.score>=STRONG);
        if (p) return p;
      }
    };
    const a=near(links[0].pair[0].i-1,w.left[k].i,-1);
    const b=near(links[links.length-1].pair[0].i+1,w.right[k].i,1);
    if (!a || !b) return;
    const path=(j:number)=>assess([a,...links.map(l=>l.pair[j]),b]);
    const own=path(k),other=path(1-k);
    if (own.peak>speed || own.drift>.05 || own.worst>.25 || own.deviation>=other.deviation ||
        own.cost>=.5*other.cost || (ids[k]===links[0].holder && other.peak<=speed)) return;
  }
  return {ids,links};
}

export function resolveCrossings(rows:Sample[][],anchors:number[],step:number,speed:number) {
  const proposals:Proposal[]=[];
  for (const w of windows(rows,anchors,step,speed)) {
    let group:Link[]=[];
    const flush=()=>{
      if (group.length>=2) {
        const proof=verify(rows,w,group,speed);
        if (proof) proposals.push(proof);
      }
      group=[];
    };
    for (let i=w.left[0].i+1;i<w.right[0].i;i++) {
      const next=candidate(rows[i],w),last=group[group.length-1];
      if (!next || (last && last.holder!==next.holder)) flush();
      if (next) group.push(next);
    }
    flush();
  }
  const changes=new Map<Sample,number>();
  for (const p of proposals) {
    const collision=proposals.some(q=>q!==p && q.links.some(b=>p.links.some(a=>a.pair[0].i===b.pair[0].i &&
      (q.ids.some(id=>p.ids.includes(id)) || a.pair.some(box=>b.pair.includes(box))))));
    if (collision) continue;
    for (const {pair} of p.links) for (const k of sides) changes.set(pair[k],p.ids[k]);
  }
  if (!changes.size) return rows;
  return rows.map(row=>row.map(p=>{
    const id=changes.get(p);
    return id ? {...p,id,confidence:GUESSED_IDENTITY_CONFIDENCE,estimated:true} : p;
  }));
}
