import type { NativePosePoint as Point } from "../../types/nativePose";
import { median } from "../../utils/collections";
import type { GroundPlane } from "../groundPlane";
import { DEPTH_MARGIN, NET_SPEED_LIMIT, ORDER_MARGIN, SWAY_FEET_LEVEL_RATIO } from "../holdSegmentation";
import { MIN_PAUSE_SECONDS, SHORT_TRANSITION_STAND_SPREAD_BODY as spread } from "../realTrajectories";
import type { Motion } from "./playback";
import { planted, type Pose } from "./stance";

type Actor=Pose["actors"][number];
const EPS=1e-6;
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const centre=(points:Point[])=>({x:median(points.map(p=>p.x)),y:median(points.map(p=>p.y))});
const still=(points:Point[],anchor:Point,h:number)=>points.every(p=>distance(p,anchor)<=spread*h);

// 脚尖并拢或一个踝被重复检测不能算两个支点。同一位置的左右脚标签可能互换。
function paired(samples:Actor[],h:number) {
  if (!samples.every(p=>p.feet.length===2 && p.feet[0].name!==p.feet[1].name)) return false;
  const ordered=samples.map(p=>p.feet.slice().sort((a,b)=>a.x-b.x));
  const a=centre(ordered.map(f=>f[0])),b=centre(ordered.map(f=>f[1]));
  const near=(p:Point,q:Point)=>distance(p,q)<=spread*h;
  return distance(a,b)>2*spread*h && ordered.every(([l,r])=>near(l,a) && near(r,b) || near(l,b) && near(r,a));
}

// 全窗跟住同一只脚。只看首尾会漏掉脚尖短暂收回、再放到原处的动作。
function support(samples:Actor[],height:number,dt:number,side:string) {
  const leg:Actor[]=[];
  let travel=0;
  for (const p of samples) {
    const foot=p.feet.find(a=>a.name===side+"_ankle");
    if (!foot || foot.y<=p.hip.y || Math.abs(foot.y-p.person.footPoint.y)>SWAY_FEET_LEVEL_RATIO*height) return;
    if (leg.length) travel+=distance(leg[leg.length-1].feet[0],foot);
    leg.push({...p,feet:[foot]});
  }
  if (travel>NET_SPEED_LIMIT*height*dt) return;
  const anchor=planted(leg,height,spread);
  if (anchor) return {side,anchor,travel};
}

function brace(samples:Actor[],h:number,side:string) {
  for (const joint of ["knee","hip"]) {
    const points:Point[]=[];
    for (const {person} of samples) {
      const {x1,x2,y1,y2}=person.bbox;
      const p=person.keypoints.find(q=>q.name===side+"_"+joint && q.score>=.5 &&
        q.x>=x1 && q.x<=x2 && q.y>=y1 && q.y<=y2);
      if (!p) return false;
      points.push(p);
    }
    if (!still(points,centre(points),h)) return false;
  }
  return true;
}

// 先核实原框的支撑和共同姿态，随后比对实测路线。只读，不把支撑点当成站位。
export function supportedPose(rows:Pose[],motion:Pick<Motion,"leg">,ground:GroundPlane) {
  const first=rows[0].t,last=rows[rows.length-1].t;
  const cast=[];
  let pairs=0;
  for (let id=0;id<rows[0].actors.length;id++) {
    const samples=rows.map(r=>r.actors[id]),h=median(samples.map(s=>s.height));
    const xs=samples.map(s=>s.hip.x);
    if (Math.max(...xs)-Math.min(...xs)>ORDER_MARGIN*h) return;
    const legs=["left","right"].flatMap(s=>support(samples,h,last-first,s)??[]).sort((a,b)=>a.travel-b.travel);
    if (!legs.length) return;
    if (paired(samples,h)) pairs++;
    cast.push({samples,legs,h});
  }
  if (pairs*2<=cast.length) return;
  let best;
  for (let i=0,j=0;i<rows.length;i++) {
    while (j<rows.length && rows[j].t-rows[i].t<MIN_PAUSE_SECONDS-EPS) j++;
    if (j===rows.length) break;
    if (j-i<2) continue;
    const core=rows.slice(i,j+1),third=Math.max(1,Math.floor(core.length/3));
    const delta=(xs:number[])=>median(xs.slice(-third))-median(xs.slice(0,third));
    const dt=delta(core.map(p=>p.t));
    let speed=0;
    const ready=cast.every(({samples,legs,h})=>{
      const part=samples.slice(i,j+1);
      speed=Math.max(speed,Math.hypot(delta(part.map(s=>s.hip.x)),delta(part.map(s=>s.hip.y)))/(dt*h));
      return speed<=NET_SPEED_LIMIT && legs.some(p=>brace(part,h,p.side));
    });
    if (!ready) continue;
    const start=rows[i].t,end=rows[j].t;
    if (best && Math.abs(start+end-first-last)>=Math.abs(best.start+best.end-first-last)-EPS) continue;
    const rep=core.reduce((a,b)=>Math.abs(2*b.t-first-last)<Math.abs(2*a.t-first-last)-EPS ? b : a);
    best={first,last,start,end,speed,inner:rows,rep,ids:[] as number[]};
  }
  if (!best) return;
  const placed=[];
  for (const [i,{h,legs}] of cast.entries()) {
    const path=motion.leg(i+1,first,last);
    if (!path || path.length!==rows.length || path.some((p,j)=>p.estimated || Math.abs(p.t-rows[j].t)>EPS)) return;
    const p=path[rows.indexOf(best.rep)],hip=best.rep.actors[i].hip;
    const depth=ground.middleDepth*ground.unitsPerBody+50-p.y;
    const x=ground.centreX+(p.x-50)*ground.focal/depth;
    if (!(depth>0 && Math.abs(x-hip.x)<=ORDER_MARGIN*h)) return;
    const foot=legs[0].anchor;
    for (const other of placed) {
      const body=(other.h+h)/2,dx=other.hip.x-hip.x,dy=other.foot.y-foot.y;
      if (Math.abs(dx)>ORDER_MARGIN*body && ((other.p.x-p.x)*dx<=0 || (other.x-x)*dx<=0)) return;
      if (Math.abs(dy)>DEPTH_MARGIN*body && (other.p.y-p.y)*dy<=0) return;
    }
    placed.push({p,hip,h,x,foot});
  }
  return best;
}
