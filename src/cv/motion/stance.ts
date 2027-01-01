import type { NativePoseFrameDetection as Frame, NativePosePerson, NativePosePoint as Point } from "../../types/nativePose";
import { median } from "../../utils/collections";
import { sameObservation } from "../identityContinuity";
import { ELIMINATION_TRACK_MIN_SCORE, INFERRED_IDENTITY_CONFIDENCE } from "../identityFrames";
import { CALM_WINDOW_SECONDS, NET_SPEED_LIMIT, SWAY_FEET_LEVEL_RATIO } from "../holdSegmentation";
import type { Motion } from "./playback";
import { middleOf } from "./observations";

type Sample = { person: NativePosePerson; hip: Point & { score?: number }; height: number; feet: NativePosePerson["keypoints"]; floor: number };
export type Pose = { t: number; order: string; actors: Sample[] };
type Foot = (person: NativePosePerson) => Point;
const distance = (a: Point,b: Point) => Math.hypot(a.x-b.x,a.y-b.y);
const EPS = 1e-6;

// 同一帧一人一框。借框、需要复核的改号及空白插值不能成为一次独立站定的依据。
export function observed(frame: Frame, count: number, foot: Foot, minScore=ELIMINATION_TRACK_MIN_SCORE): Pose | undefined {
  if (frame.persons.length!==count || !frame.detectionCandidates?.length) return;
  const actors: Sample[]=[];
  const assigned=new Set<number>();
  for (const person of frame.persons) {
    const id=person.targetDancerId;
    if (!id || !Number.isInteger(id) || id<1 || id>count || actors[id-1] || person.trackId!=="dancer-"+id ||
        person.trackingState!=="tracked" || person.needsReview || !(person.identityConfidence>=INFERRED_IDENTITY_CONFIDENCE && person.identityConfidence<=1) ||
        !(person.confidence>=minScore && person.confidence<=1)) return;
    const boxes=frame.detectionCandidates;
    const index=boxes.findIndex(box=>sameObservation(person,box));
    if (index===-1 || assigned.has(index) || boxes.some((box,j)=>j>index && sameObservation(person,box))) return;
    assigned.add(index);
    const hip=middleOf(person,"hip");
    const {x1,x2,y1,y2}=person.bbox;
    if (!hip || !(y2>y1)) return;
    const feet=person.keypoints.filter(p=>(p.name==="left_ankle" || p.name==="right_ankle") &&
      p.score>=.5 && p.x>=x1 && p.x<=x2 && p.y>=y1 && p.y<=y2);
    actors[id-1]={person,hip,height:y2-y1,feet,floor:foot(person).y};
  }
  const order=[...actors].sort((a,b)=>a.hip.x-b.hip.x).map(a=>a.person.targetDancerId).join(",");
  return {t:frame.timestamp,order,actors};
}

// 同一只支撑脚可能被模型在左右脚之间切换。按真实位置寻找，且须在过半帧贴地。
export function planted(samples: Sample[], height: number, spread: number) {
  if (samples.some(p=>!p.feet.length)) return;
  const lower=(p: Sample,f: Point)=>Math.abs(p.floor-f.y)<=SWAY_FEET_LEVEL_RATIO*height;
  for (const p of samples) for (const seed of p.feet) {
    if (!lower(p,seed)) continue;
    const feet=samples.map(s=>s.feet.reduce((a,b)=>distance(a,seed)<=distance(b,seed)?a:b));
    if (feet.filter((f,i)=>lower(samples[i],f)).length*2<=feet.length) continue;
    const mid={x:median(feet.map(f=>f.x)),y:median(feet.map(f=>f.y))};
    if (feet.every(f=>distance(f,mid)<=spread*height)) return mid;
  }
}

export type StepEvidence = {
  motion: Motion; frames: Frame[]; fps: number; count: number;
  foot: Foot; spread: number; pause: number; duration: number;
};

// 不凭单人轨迹的速度低谷改时间。移动标记内要有一段能被全员实框和支撑脚证实的停顿。
function paused(start: number, end: number, units: number, e: StepEvidence) {
  const { frames, fps, motion, count, foot, spread, pause } = e;
  const window = CALM_WINDOW_SECONDS;
  let i = 0;
  while (i < frames.length && frames[i].timestamp < start + pause - window - 1/fps) i++;
  for (; i < frames.length && frames[i].timestamp <= end - pause + EPS; i++) {
    const a = frames[i].timestamp;
    let j = i;
    while (j < frames.length && frames[j].timestamp - a < window - EPS) j++;
    if (j === frames.length) break;
    const b = frames[j].timestamp;
    if (Math.min(end,b) - Math.max(start,a) < pause - EPS) continue;
    const group: Pose[] = [];
    for (let k = i; k <= j; k++) {
      if (motion.edits.has(k) || (k>i && Math.abs((frames[k].timestamp-frames[k-1].timestamp)*fps-1)>=.5)) break;
      const row = observed(frames[k],count,foot);
      if (!row || (group.length && group[0].order!==row.order)) break;
      group.push(row);
    }
    if (group.length!==j-i+1 || group.length<3) continue;
    if (group[0].actors.every((_,id)=>{
      const path = motion.leg(id+1,a,b);
      if (!path || path.length!==group.length) return false;
      let travel = 0;
      for (let k = 1; k < path.length; k++) travel += distance(path[k-1],path[k]);
      const body = group.map(p=>p.actors[id]);
      return travel<=(b-a)*units*NET_SPEED_LIMIT && !!planted(body,median(body.map(p=>p.height)),spread);
    })) return true;
  }
  return false;
}

type StepPoint = Point & { t: number; kind: string };

// 累计距离跨线的时刻可能晚于迈步。最后一窗仍在原地容差内时，回找真正沿该方向走过的窗口。
// 最多回到本次离开原位置的时刻。横摆、空白、慢漂和缺乏停顿证据的段沿用原时钟。
export function measuredStep(points: StepPoint[], base: StepPoint, still: number, end: number,
    units: number, e: StepEvidence) {
  const last=points[end], start=last.t-e.duration;
  if (start-points[still].t<e.duration-EPS) return;
  const tolerance=units*e.spread;
  let length=0;
  for (let j=end;j>=still && points[j].t>=start-EPS;j--) {
    if (distance(last,points[j])>tolerance) return;
    if (j<end) length+=distance(points[j+1],points[j]);
  }
  if (length>units*NET_SPEED_LIMIT*e.duration) return;
  const scale=distance(last,base);
  let best=2*tolerance, interval: {start:number; end:number} | undefined;
  for (let i=still,j=still;j<=end;j++) {
    const b=points[j];
    if (b.kind!=="seen") return;
    if (b.t>start+EPS) continue;
    while (points[i].t<b.t-e.duration-EPS) i++;
    const a=points[i];
    const forward=((b.x-a.x)*(last.x-base.x)+(b.y-a.y)*(last.y-base.y))/scale;
    if (forward>best+EPS) {
      best=forward;
      interval={start:a.t,end:b.t};
    }
  }
  if (interval && paused(start,last.t,units,e)) return interval;
}
