import type { NativePoseFrameDetection as Frame, NativePosePerson as Person } from "../../types/nativePose";
import { NEIGHBOUR_SECONDS } from "../identity/preparedFrames";
import { recognitionView, sameObservation } from "../identityContinuity";
import { numberAfterSwaps } from "../swapRecords";
import { ELIMINATION_TRACK_MAX_SPEED_HEIGHTS, ELIMINATION_TRACK_MIN_SCORE, GUESSED_IDENTITY_CONFIDENCE } from "../identityFrames";
import { type Measurements, type Observation, measurementsOf, type ObservationRun } from "./observations";

type Span = { first: Observation; last: Observation; points: Observation[]; from: number; to: number };

// 与相邻实框互选用同一把尺。距离用人高表示，框高和底边允许受手臂及步幅影响。
const NEAR = .15;
const SEPARATION = .05;
const distance = (a: Observation,b: Observation) =>
  Math.hypot(a.x-b.x,a.hip!.y-b.hip!.y,.5*(a.bottom-b.bottom),.5*(a.h-b.h))/Math.min(a.h,b.h);

function residual(v: Observation, a: Observation, b = a) {
  const u = a === b ? 0 : (v.t-a.t)/(b.t-a.t);
  const delta = (x:number,l:number,r:number) => x - (l + u*(r-l));
  return Math.hypot(delta(v.x,a.x,b.x),.7*delta(v.hip?.y ?? v.bottom-.5*v.h,a.hip!.y,b.hip!.y),
    .7*delta(v.bottom,a.bottom,b.bottom),.35*delta(v.h,a.h,b.h))/(a.h+u*(b.h-a.h));
}

function bracket(track: Observation[], first: number, last: number) {
  let lo=0, hi=track.length;
  while (lo<hi) {
    const m=(lo+hi)>>>1;
    if (track[m].i<=first) lo=m+1;
    else hi=m;
  }
  const left=track[lo-1];
  while (lo<track.length && track[lo].i<last) lo++;
  return { left, right:track[lo] };
}

// 只接受 A 的真实观测中断，B 的实框占用 A 的路线，A 恰好借了端点的同一份观测。
// B 在画面中可能短暂停住。即使匀速插值不符，只要静止能解释，就保留原来的号。
function supported(data: Measurements, s: Span) {
  const { first,last,points,from,to } = s;
  const { frames,rows,direct } = data;
  const { left,right }=bracket(direct[from],first.i,last.i);
  if (!left || !right || Math.min(first.t-left.t,right.t-last.t) > 2*NEIGHBOUR_SECONDS+1e-6) return false;
  let maxError=0, oldError=0;
  for (const p of points) {
    const borrowed=frames[p.i].persons.filter(d=>d.targetDancerId===to || d.trackId==="dancer-"+to);
    const a=borrowed[0];
    if (borrowed.length!==1 || a.targetDancerId!==to || a.trackId!=="dancer-"+to || a.trackingState!=="tracked" ||
        a.needsReview || a.identityConfidence!==1 || rows[p.i].some(v=>sameObservation(v.box,a)) ||
        ![first,last].some(v=>Math.abs(p.t-v.t)<=NEIGHBOUR_SECONDS+1e-6 && sameObservation(v.box,a))) return false;
    const newer=residual(p,first,last), original=residual(p,left,right);
    if (newer>NEAR || original<=newer+SEPARATION || Math.min(residual(p,left),residual(p,right))<=newer ||
        rows[p.i].some(v=>v!==p && residual(v,first,last)<=newer+SEPARATION)) return false;
    maxError=Math.max(maxError,newer);
    oldError=Math.max(oldError,original);
  }
  if (oldError<=NEAR || oldError<=maxError+SEPARATION) return false;
  const sequence=[first,...points,last];
  const unique=(p:Observation,q:Observation) => rows[q.i].every(v=>v===q || !v.hip || distance(p,v)>distance(p,q)+SEPARATION);
  let links=0;
  for (let i=1;i<sequence.length;i++) {
    const a=sequence[i-1], b=sequence[i];
    if (distance(a,b)>ELIMINATION_TRACK_MAX_SPEED_HEIGHTS*(b.t-a.t)) return false;
    if (b.i!==a.i+1) continue;
    // 两端有一端被挡住时，另一端的互选无法排除第三人。回查相邻帧的所有实框，包括匿名框。
    const endpoint=a===first ? a : b===last ? b : undefined;
    const other=endpoint===a ? b : a;
    if (endpoint && rows[endpoint.i].some(q=>q!==endpoint && q.hip && distance(other,q)<=distance(other,endpoint))) return false;
    if (unique(a,b) && unique(b,a)) links++;
  }
  return links>=points.length;
}

// 最接近的身体也可能只是经过。必须和次近的拉开差距才算唯一。
function neighbour(a: Observation, row: Observation[]) {
  let best: Observation | undefined;
  let first=Infinity, second=Infinity;
  for (const b of row) if (b.hip) {
    const d=distance(a,b);
    if (d<first) {
      second=first; first=d; best=b;
    } else second=Math.min(second,d);
  }
  return first+SEPARATION<second ? best : undefined;
}

// 多人同时消失时，一帧中只有一个空框也可能是第三人。用两侧实名实框之间的整条互选链验证。
function confirmedBody(data: Measurements, left: Observation, right: Observation, candidate: Observation) {
  const { rows,run }=data, row=rows[candidate.i];
  if (row.length===run.expectedPeople && row.every(v=>v===candidate || v.id) &&
      new Set(row.map(v=>v.id)).size===row.length) return true;
  let a=left;
  for (let i=left.i+1;i<=right.i;i++) {
    const b=neighbour(a,rows[i]);
    if (!b || neighbour(b,rows[a.i])!==a || distance(a,b)>ELIMINATION_TRACK_MAX_SPEED_HEIGHTS*(b.t-a.t) ||
        (i===candidate.i && b!==candidate) || (i===right.i ? b!==right : b.id || b.owner)) return false;
    a=b;
  }
  return true;
}

// 认回 A 不代表能认出 B。两侧也直接看到 B、同一时刻另有唯一可达的空框，才补上它。
function separateBox(data: Measurements, span: Span, p: Observation) {
  const { left,right }=bracket(data.direct[span.from],span.first.i,span.last.i);
  if (!left || !right || !trusted(left) || !trusted(right) ||
      Math.max(p.t-left.t,right.t-p.t)>2*NEIGHBOUR_SECONDS+1e-6) return;
  const row=data.rows[p.i];
  const available=row.filter(v=>v!==p && !v.owner && !v.id && v.box.confidence>=ELIMINATION_TRACK_MIN_SCORE &&
    v.hip && v.hip.score>=ELIMINATION_TRACK_MIN_SCORE &&
    !data.frames[p.i].persons.some(a=>sameObservation(v.box,a)));
  return available.find(v=>{
    const error=residual(v,left,right);
    return error<=NEAR && residual(v,span.first,span.last)>error+SEPARATION &&
      distance(left,v)<=ELIMINATION_TRACK_MAX_SPEED_HEIGHTS*(p.t-left.t) &&
      distance(right,v)<=ELIMINATION_TRACK_MAX_SPEED_HEIGHTS*(right.t-p.t) &&
      row.every(q=>q===v || residual(q,left,right)>error+SEPARATION) && confirmedBody(data,left,right,v);
  });
}

const trusted=(q:Observation)=>q.owner?.identityConfidence===1 && q.box.confidence>=ELIMINATION_TRACK_MIN_SCORE;

function spans(data: Measurements) {
  const { frames,direct,rows,run }=data;
  const meta=run.identity!, fps=run.sampleFps;
  const anchors=[...meta.anchorTimes,...(meta.clicks??[]).map(c=>c.pts)];
  if (meta.referenceTime!==undefined) anchors.push(meta.referenceTime);
  const candidates: Span[]=[];
  const byFrame=frames.map(()=>[] as Observation[]);
  for (const track of direct) for (const p of track) byFrame[p.i].push(p);
  for (const [to,track] of direct.entries()) {
    for (let m=1;m<track.length;m++) {
      const first=track[m-1],last=track[m];
      if (last.i-first.i<2 || last.i-first.i>Math.floor(2*NEIGHBOUR_SECONDS*fps+1e-6) ||
          last.t-first.t>2*NEIGHBOUR_SECONDS+.5/fps || !trusted(first) || !trusted(last) ||
          distance(first,last)>ELIMINATION_TRACK_MAX_SPEED_HEIGHTS*(last.t-first.t) ||
          anchors.some(t=>t>=first.t-.5/fps && t<=last.t+.5/fps)) continue;
      const group=new Map<number, Observation[]>();
      const inside=rows.slice(first.i+1,last.i);
      if (inside.some(row=>row.some(v=>v.id===to && residual(v,first,last)>.25))) continue;
      for (let i=first.i+1;i<last.i;i++) for (const p of byFrame[i]) {
        const other=group.get(p.id!) ?? [];
        other.push(p);
        group.set(p.id!,other);
      }
      for (const [from,points] of group) {
        if (from===to || !points.some(p=>p.box.confidence>=ELIMINATION_TRACK_MIN_SCORE) ||
            points.some((p,i)=>i && p.i!==points[i-1].i+1) ||
            inside.some(row=>row.some(v=>v.id===from && !points.includes(v)))) continue;
        const s={first,last,points,from,to};
        if (supported(data,s)) candidates.push(s);
      }
    }
  }
  // 多条解释竞争时都不取。所有候选只看同一份原始输入。
  return candidates.filter(s=>!candidates.some(h=>s!==h && s.first.i<=h.last.i && h.first.i<=s.last.i &&
    (s.from===h.from || s.from===h.to || s.to===h.from || s.to===h.to)));
}

/** 复核和走位共用的临时视图。只改本帧归属，推测不进入点名、站定和存档。 */
export function shortBindingView(run: ObservationRun, frames: Frame[]):Frame[] {
  if (run.identity?.corrections?.length || run.identity?.scopedSwaps?.length) {
    const basis=recognitionView({...run,frames});
    if (!basis) return frames;
    const original=basis.source.frames;
    const fixed=shortBindingView(basis.source,original);
    if (fixed===original) return frames;
    return frames.map((f,i)=>{
      if (original[i]===fixed[i]) return f;
      const persons=fixed[i].persons.map(p=>{
        if (!p.targetDancerId || p.trackId!=="dancer-"+p.targetDancerId) return p;
        const id=numberAfterSwaps(basis.swaps,f.timestamp,p.targetDancerId);
        return id===p.targetDancerId ? p : {...p,targetDancerId:id,trackId:"dancer-"+id};
      });
      return {...fixed[i],persons:persons.sort((a,b)=>a.targetDancerId!-b.targetDancerId!)};
    });
  }
  const data=measurementsOf(run,frames);
  if (!data) return frames;
  const choices=spans(data);
  if (!choices.length) return frames;
  const result=frames.slice();
  const radius=Math.ceil(run.sampleFps*NEIGHBOUR_SECONDS);
  const alternatives=new Map<Observation,Observation>();
  const seen=new Set<Observation>(), conflicts=new Set<Observation>();
  for (const span of choices) for (const p of span.points) {
    const box=separateBox(data,span,p);
    if (!box) continue;
    if (seen.has(box)) conflicts.add(box);
    seen.add(box);
    alternatives.set(p,box);
  }
  for (const { points,from,to } of choices) for (const p of points) {
    const lo=Math.max(0,p.i-radius), hi=Math.min(frames.length-1,p.i+radius);
    for (let i=lo;i<=hi;i++) {
      const frame=result[i];
      if (Math.abs(frame.timestamp-p.t)>NEIGHBOUR_SECONDS+1e-6) continue;
      if (i!==p.i && frame.detectionCandidates?.some(q=>sameObservation(q,p.box))) continue;
      const stale=frame.persons.find(v=>v.targetDancerId===from && sameObservation(v,p.box));
      if (!stale) continue;
      const persons=frame.persons.filter(v=>v!==stale && (i!==p.i || v.targetDancerId!==to));
      if (i===p.i) {
        const current: Person={ ...stale, targetDancerId:to,trackId:"dancer-"+to,
          needsReview:true, identityConfidence:GUESSED_IDENTITY_CONFIDENCE };
        persons.push(current);
        const other=alternatives.get(p);
        if (other && !conflicts.has(other)) {
          persons.push({ ...stale, ...other.box, needsReview:true, identityConfidence:GUESSED_IDENTITY_CONFIDENCE });
        }
        persons.sort((a,b)=>a.targetDancerId!-b.targetDancerId!);
      }
      result[i]={...frame,persons,needsReview:true};
    }
  }
  return result;
}
