import type { NativePoseFrameDetection as Frame, NativePosePoint as Point } from "../../types/nativePose";
import { median } from "../../utils/collections";
import { BODY_LENGTH_TO_HEIGHT_RATIO } from "../bodyPoints";
import { CALM_WINDOW_SECONDS, CROUCH_RATIO, NET_SPEED_LIMIT, SWAY_FEET_LEVEL_RATIO } from "../holdSegmentation";
import { ELIMINATION_TRACK_MIN_SCORE } from "../identityFrames";
import type { Sample } from "./fit";

type Location=Point & { t:number; estimated:boolean };
type Feet={left:Point;right:Point;h:number;hip:Point;floor:number;ground:Location};
type Contact=Omit<Feet,"ground"> & {ground:Point;first:number;last:number};
type Span={start:number;end:number};
const EPS=1e-6;
const distance=(a:Point,b:Point)=>Math.hypot(b.x-a.x,b.y-a.y);

function supported(p:Sample,ground:Location,frame:Frame):Feet|undefined {
  const {box,hip,owner,h}=p;
  if (ground.estimated || !owner || owner.targetDancerId!==p.id || !frame.persons.includes(owner) ||
      owner.needsReview || owner.identityConfidence!==1 || !(box.confidence>=ELIMINATION_TRACK_MIN_SCORE) ||
      !hip || !(hip.score>=ELIMINATION_TRACK_MIN_SCORE) || !(h>0) ||
      (p.y-hip.y)*BODY_LENGTH_TO_HEIGHT_RATIO<CROUCH_RATIO*h) return;
  const {x1,x2,y1,y2}=box.bbox;
  const ankles=box.keypoints.filter(a=>(a.name==="left_ankle" || a.name==="right_ankle") &&
    a.score>=.5 && a.x>=x1 && a.x<=x2 && a.y>=y1 && a.y<=y2);
  if (ankles.length!==2 || ankles[0].name===ankles[1].name) return;
  // 比较地面左右两个落脚点，不依赖转身时模型标的解剖学左右。
  const [left,right]=ankles.sort((a,b)=>a.x-b.x);
  return {left,right,h,hip,floor:p.y,ground};
}

function contact(seq:Feet[],first:number,last:number,units:number,spread:number):Contact|undefined {
  let moving=0,flat=0;
  for (let i=first;i<=last;i++) {
    const s=seq[i];
    if (Math.abs(s.left.y-s.right.y)<=SWAY_FEET_LEVEL_RATIO*s.h) flat++;
    if (i>first) moving+=distance(s.ground,seq[i-1].ground);
  }
  const n=last-first+1;
  if (n<3 || flat*2<=n || moving>(seq[last].ground.t-seq[first].ground.t)*units*NET_SPEED_LIMIT) return;
  const group=seq.slice(first,last+1);
  const centre=(k:"left"|"right"|"hip"|"ground")=>({
    x:median(group.map(s=>s[k].x)),y:median(group.map(s=>s[k].y)),
  });
  const left=centre("left"),right=centre("right"),h=median(group.map(s=>s.h));
  if (group.some(s=>distance(left,s.left)>spread*h || distance(right,s.right)>spread*h)) return;
  return {first,last,h,left,right,hip:centre("hip"),floor:median(group.map(s=>s.floor)),ground:centre("ground")};
}

function advances(seq:Feet[],a:Contact,b:Contact,units:number,spread:number) {
  const h=(a.h+b.h)/2,dx=(b.ground.x-a.ground.x)/units,dy=(b.ground.y-a.ground.y)/units;
  const threshold=2*spread;
  const across=Math.abs(dx)>threshold && (["left","right","hip"] as const).every(k=>
    (b[k].x-a[k].x)*Math.sign(dx)>threshold*h);
  const forward=Math.abs(dy)>threshold && (b.hip.y-a.hip.y)*dy>0 &&
    [b.floor-a.floor,b.left.y-a.left.y,b.right.y-a.right.y].every(d=>d*Math.sign(dy)>SWAY_FEET_LEVEL_RATIO*h);
  if (!across && !forward) return false;
  const samples=seq.slice(a.first,b.last+1);
  let length=0;
  for (let i=1;i<samples.length;i++) length+=distance(samples[i].ground,samples[i-1].ground);
  if (length>2*distance(a.ground,b.ground)) return false;
  // 两只脚必须有相对运动。仅镜头移动、整框抖动不会形成迈步。
  const range=(axis:"x"|"y")=>{
    const gaps=samples.map(s=>Math.abs(s.left[axis]-s.right[axis]));
    return Math.max(...gaps)-Math.min(...gaps);
  };
  return Math.max(range("x"),range("y"))>spread*h;
}

// 在原片时钟上逐人查找两次确证落脚间的短步。先于卡片分段和站位显示，远处卡边界不会重置它。
export function localSteps(frames:Frame[],line:Sample[],path:Location[],units:number,pause:number,spread:number) {
  const steps:Span[]=[];
  let seq:Feet[]=[],prev:Contact|undefined,j=0,last=-1;
  for (const p of line) {
    const feet=supported(p,path[p.i],frames[p.i]);
    if (!feet || p.i!==last+1) {
      seq=[];
      prev=undefined;
      j=0;
    }
    last=p.i;
    if (!feet) continue;
    seq.push(feet);
    const k=seq.length-1;
    while (j<k && feet.ground.t-seq[j].ground.t>=pause-EPS) {
      const rest=contact(seq,j++,k,units,spread);
      if (!rest) continue;
      if (prev && rest.first>prev.last) {
        const start=seq[prev.last].ground.t,end=seq[rest.first].ground.t;
        if (end-start<=2*CALM_WINDOW_SECONDS+EPS && advances(seq,prev,rest,units,spread)) steps.push({start,end});
      }
      prev=rest;
    }
  }
  return steps;
}
