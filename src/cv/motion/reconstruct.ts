import { continuityView, recognitionView } from "../identityContinuity";
import { ELIMINATION_TRACK_MIN_SCORE, foregroundOverlapOf, frameAllValidBoxes, INFERRED_IDENTITY_CONFIDENCE,
  OVERLAP_FOOT_THRESHOLD } from "../identityFrames";
import { groundToStage, type GroundPlane } from "../groundPlane";
import type { NativePoseDetectionCandidate as Box } from "../../types/nativePose";
import { localSteps } from "./steps";
import { measurementsOf, middleOf, type ObservationRun } from "./observations";
import { shortBindingView } from "./shortBindings";
import { fitTrack, type Sample } from "./fit";
import { matchGaps } from "./matching";
import { resolveCrossings } from "./crossing";
import { numberAfterSwaps } from "../swapRecords";
import type { NativePosePerson } from "../../types/nativePose";

export type Settings = {
  speed:number; jump:number; minShare:number; gap:number; padding:number; near:number;
  pause:number; spread:number;
  foot:(box:Box)=>{ x:number; y:number };
};
export type Position = { t:number; x:number; y:number; estimated:boolean; locked?:boolean };
type Track = {
  path:Position[]; supported:Uint8Array; first:number; last:number;
};

function evidence(t:number[], line:Sample[]) {
  const left=new Float64Array(t.length), right=new Float64Array(t.length);
  let j=0;
  for (let i=0;i<t.length;i++) {
    while (line[j]?.i<i) j++;
    left[i]=line[j]?.i===i ? 0 : t[i]-(line[j-1]?.t??-Infinity);
    right[i]=(line[j]?.t??Infinity)-t[i];
  }
  return { left,right };
}

// 只有真实观测才能为缺席者补位置。连续空框可以说明走位，但不能把推测身份延续到片尾。
function support(t:number[], line:Sample[], start:number, {gap,padding}:Settings) {
  const seen=evidence(t,line.filter(p=>!p.estimated && p.confidence>=INFERRED_IDENTITY_CONFIDENCE && p.hip));
  const any=evidence(t,line);
  const supported=new Uint8Array(t.length);
  for (let i=0;i<t.length;i++) {
    const a=any.left[i], b=any.right[i], l=seen.left[i], r=seen.right[i];
    if (a+b>gap+padding+1e-6) continue;
    if (!Number.isFinite(l+r)) {
      if (t[i]<start && r<=gap && Math.max(a,b)<=padding) supported[i]=1;
      continue;
    }
    if (l+r>gap+padding && (Math.max(a,b)>gap || Math.min(a,b)>gap/2)) continue;
    if (Math.min(l,r)>gap && Math.min(a,b)>padding) continue;
    supported[i]=1;
  }
  return supported;
}

// 只有前后都按原频率采样、恰好缺一个时刻时，才在内部时钟上留下空槽。
// 让现有的缺观测逻辑处理它。绝不复制实框，也不把新下标用于原视频或存档。
function samplingGrid(run:ObservationRun) {
  const {frames,sampleFps:fps}=run;
  if (!(fps>=8 && Number.isFinite(fps))) return;
  const slots=(i:number)=>(frames[i].timestamp-frames[i-1].timestamp)*fps;
  const regular=(i:number)=>Math.abs(slots(i)-1)<.5;
  let padded:typeof frames|undefined;
  let original:number[]|undefined;
  for (let i=1;i<frames.length;i++) {
    if (!regular(i)) {
      if (!(Math.abs(slots(i)-2)<.5) || i<2 || i+1>=frames.length || !regular(i-1) || !regular(i+1)) return;
      padded??=frames.slice(0,i);
      original??=padded.map((_,j)=>j);
      const timestamp=(frames[i-1].timestamp+frames[i].timestamp)/2;
      padded.push({timestamp,imageSize:frames[i-1].imageSize,persons:[],detectionCandidates:[],needsReview:true});
      original.push(-1);
    }
    padded?.push(frames[i]);
    original?.push(i);
  }
  return {source:padded ? {...run,frames:padded} : run,original};
}

/** 从原始时钟、原候选一次联合求解。先按物理轨迹算，再按当前时刻的手动对调显示。 */
export function reconstruct(run:ObservationRun, ground:GroundPlane, start:number, end:number, cfg:Settings) {
  if (ground.source!=="fitted" || !(ground.unitsPerBody>0 && ground.slope>0 && ground.focal>0) ||
      ![ground.horizonY,ground.centreX,ground.middleDepth].every(Number.isFinite) || !run.identity?.clicks?.length) return;
  const grid=samplingGrid(run);
  if (!grid) return;
  const basis=recognitionView(grid.source), raw=basis?.source??grid.source;
  const view=continuityView(raw);
  const frames=shortBindingView(raw,view.frames);
  const measured=measurementsOf(raw,frames);
  if (!measured) return;
  const k=raw.expectedPeople!, t=frames.map(f=>f.timestamp);
  const totals=Array<number>(k+1).fill(0);
  const rows:Sample[][]=[];
  let count=0, observed=0, extra=0;
  for (const [i,row] of measured.rows.entries()) {
    const frame=raw.frames[i], boxes=frameAllValidBoxes(frame);
    const points:Sample[]=[];
    let strong=0;
    for (const item of row) {
      const {box,id,owner,hip}=item;
      if (!(box.confidence>=.35)) continue;
      const {y}=cfg.foot(box);
      if (![item.h,item.x,y].every(Number.isFinite)) return;
      const confidence=id && owner ? owner.identityConfidence : 0;
      const estimated=!!view.proposals.get(box) || !!owner?.needsReview;
      points.push({...item,y,centreY:hip?.y??y-.5*item.h,ankleX:middleOf(box,"ankle")?.x,
        overlap:foregroundOverlapOf(box,frame,boxes),confidence,estimated});
      if (box.confidence>=ELIMINATION_TRACK_MIN_SCORE) strong++;
      if (id && t[i]>=start && t[i]<=end && confidence>=INFERRED_IDENTITY_CONFIDENCE) totals[id]++;
    }
    rows.push(points);
    if (t[i]<start || t[i]>end) continue;
    count++;
    if (grid.original?.[i]!==-1) observed++;
    if (strong>k) extra++;
  }
  if (!count || extra*2>=observed || totals.slice(1).some(n=>n<count*cfg.minShare)) return;
  const anchors=[...raw.identity!.anchorTimes,...(raw.identity!.clicks??[]).map(c=>c.pts)];
  if (raw.identity!.referenceTime!==undefined) anchors.push(raw.identity!.referenceTime);
  const linked=resolveCrossings(rows,anchors,1/run.sampleFps,cfg.speed);
  const edits=new Map<number,NativePosePerson[]>();
  const lines:Sample[][]=totals.map(()=>[]);
  for (const [i,row] of linked.entries()) for (const [j,p] of row.entries()) {
    if (!p.id) continue;
    lines[p.id].push(p);
    if (p===rows[i][j]) continue;
    const id=numberAfterSwaps(basis?.swaps??[],t[i],p.id);
    const index=grid.original?.[i]??i;
    if (index<0) return;
    const list=edits.get(index)??[];
    list.push({...p.box,targetDancerId:id,trackId:"dancer-"+id,trackingState:"tracked",
      identityConfidence:p.confidence,needsReview:true});
    edits.set(index,list);
  }
  const resolved=matchGaps(t,linked,lines,ground,1/run.sampleFps,cfg.speed);
  if (!resolved) return;
  const tracks=new Map<number,Track>();
  const steps=new Map<number,ReturnType<typeof localSteps>>();
  const height=frames[0].imageSize.height;
  for (let id=1;id<=k;id++) {
    const line=resolved.filled[id], fit=fitTrack(t,line,resolved.extra[id]);
    if (!fit.x.every(Number.isFinite) || !fit.y.every(Number.isFinite)) return;
    let j=0;
    const path:Position[]=t.map((time,i)=>{
      const p=line[j]?.i===i ? line[j++] : undefined;
      const estimated=!p || p.estimated || p.confidence!==1 || p.overlap>OVERLAP_FOOT_THRESHOLD;
      return { t:time,...groundToStage(ground,fit.x[i],fit.y[i],height),estimated };
    });
    steps.set(id,localSteps(raw.frames,line,path,ground.unitsPerBody,cfg.pause,cfg.spread));
    tracks.set(id,{ path,supported:support(t,line,start,cfg),first:line[0].t,last:line[line.length-1].t });
  }
  return { t,tracks,swaps:basis?.swaps??[],edits,steps };
}
