export type MarkerPoint = {x:number; y:number};
export type MarkerDetection = {
  detectionIndex:number; confidence:number;
  bbox:{x1:number;y1:number;x2:number;y2:number};
  keypoints:readonly {index:number;x:number;y:number;score:number}[];
};
export type MarkerFrame = {frameIndex:number;timestamp:number;detections:readonly MarkerDetection[]};
export type MarkerSetup = {roiPolygon:readonly MarkerPoint[]};
export type MarkerSample = MarkerPoint & {
  boxHeight:number; frameIndex:number; timestamp:number; detectionIndex:number; groundPointSource:string;
};
export type MarkerPosition = MarkerPoint & {
  slotIndex:number; boxHeight:number; supportFrameCount:number; supportFrameRatio:number;
  dispersionBoxHeight:number; groundPointSourceCounts:Record<string,number>; samples:MarkerSample[];
};

// The frozen rectangular Hungarian algorithm, kept local so this pure TS entry
// does not depend on research-only .ts runtime imports in application builds.
export function matchMarkerPoints(reference:readonly (MarkerPoint & {boxHeight:number})[],
  points:readonly (MarkerPoint & {boxHeight:number})[]) {
  if(!reference.length||!points.length)return [];
  const transpose=reference.length>points.length;
  const n=transpose?points.length:reference.length,m=transpose?reference.length:points.length;
  const cost=Array.from({length:n},(_,i)=>Array.from({length:m},(_,j)=>{
    const r=reference[transpose?j:i],p=points[transpose?i:j];
    return Math.hypot(r.x-p.x,r.y-p.y)/p.boxHeight;
  }));
  const u=Array(n+1).fill(0),v=Array(m+1).fill(0),p=Array(m+1).fill(0),way=Array(m+1).fill(0);
  for(let i=1;i<=n;i++){
    p[0]=i;let j0=0;
    const minimum=Array(m+1).fill(Infinity),used=Array(m+1).fill(false);
    do{
      used[j0]=true;const i0=p[j0];let delta=Infinity,j1=0;
      for(let j=1;j<=m;j++)if(!used[j]){
        const current=cost[i0-1][j-1]-u[i0]-v[j];
        if(current<minimum[j]){minimum[j]=current;way[j]=j0;}
        if(minimum[j]<delta){delta=minimum[j];j1=j;}
      }
      for(let j=0;j<=m;j++)if(used[j]){u[p[j]]+=delta;v[j]-=delta;}else minimum[j]-=delta;
      j0=j1;
    }while(p[j0]!==0);
    do{const j1=way[j0];p[j0]=p[j1];j0=j1;}while(j0!==0);
  }
  const assigned=Array(n).fill(-1);
  for(let j=1;j<=m;j++)if(p[j])assigned[p[j]-1]=j-1;
  return assigned.map((j,i)=>({referenceIndex:transpose?j:i,pointIndex:transpose?i:j,distance:cost[i][j]}))
    .sort((a,b)=>a.referenceIndex-b.referenceIndex);
}

function quantile(values:readonly number[],p:number):number {
  const sorted=[...values].sort((a,b)=>a-b),at=(sorted.length-1)*p,lo=Math.floor(at);
  return sorted[lo]+(sorted[Math.ceil(at)]-sorted[lo])*(at-lo);
}
function groundPoint(d:MarkerDetection,f:MarkerFrame):MarkerSample {
  const b=d.bbox;
  if(![b.x1,b.y1,b.x2,b.y2,d.confidence].every(Number.isFinite)||b.x2<=b.x1||b.y2<=b.y1)
    throw Error('Finite positive bbox and confidence required');
  const ankle=d.keypoints.filter(p=>(p.index===15||p.index===16)&&Number.isFinite(p.score)&&p.score>=.3&&
    Number.isFinite(p.x)&&Number.isFinite(p.y)).sort((a,b)=>b.y-a.y||a.index-b.index)[0];
  return {x:ankle?.x??(b.x1+b.x2)/2,y:ankle?.y??b.y2,boxHeight:b.y2-b.y1,
    frameIndex:f.frameIndex,timestamp:f.timestamp,detectionIndex:d.detectionIndex,
    groundPointSource:ankle?`support-ankle-${ankle.index}`:'bbox-bottom-inference'};
}
function polygonDirection(p:readonly MarkerPoint[]):number {
  if(p.length<3||p.some(v=>![v.x,v.y].every(Number.isFinite)))throw Error('Finite convex ROI required');
  const turns=p.map((a,i)=>{const b=p[(i+1)%p.length],c=p[(i+2)%p.length];
    return (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);});
  if(turns.some(t=>Math.abs(t)<1e-9||Math.sign(t)!==Math.sign(turns[0])))throw Error('Convex ordered ROI required');
  return Math.sign(turns[0]);
}
function insideExpandedROI(p:MarkerPosition,polygon:readonly MarkerPoint[],direction:number):boolean {
  // Same offset half-planes as R2, using the whole-slot median bbox height.
  return polygon.every((a,i)=>{const b=polygon[(i+1)%polygon.length],dx=b.x-a.x,dy=b.y-a.y;
    return direction*(dx*(p.y-a.y)-dy*(p.x-a.x))/Math.hypot(dx,dy)>=-.5*p.boxHeight-1e-9;});
}

export function extractMarkerLayout(rawFrames:readonly MarkerFrame[],K:number,setup:MarkerSetup,
  markerTime:number,windowSeconds=1) {
  if(!Number.isInteger(K)||K<1||!Number.isFinite(markerTime)||!Number.isFinite(windowSeconds)||windowSeconds<=0)
    throw Error('Positive integer K, finite marker and positive total window width required');
  const direction=polygonDirection(setup.roiPolygon);
  rawFrames.forEach((f,i)=>{
    if(!Number.isFinite(f.timestamp)||!Number.isInteger(f.frameIndex)||f.frameIndex<0||
      (i>0&&(f.timestamp<=rawFrames[i-1].timestamp||f.frameIndex<=rawFrames[i-1].frameIndex)))
      throw Error('Strictly ordered RAW frames required');
  });
  const startTime=markerTime-windowSeconds/2,endTime=markerTime+windowSeconds/2;
  const frames=rawFrames.filter(f=>f.timestamp>=startTime-1e-9&&f.timestamp<=endTime+1e-9).map(f=>{
    const seen=new Set<number>();
    const points=[...f.detections].sort((a,b)=>a.detectionIndex-b.detectionIndex).map(d=>{
      if(!Number.isInteger(d.detectionIndex)||d.detectionIndex<0||seen.has(d.detectionIndex))throw Error('Unique detection indices required');
      seen.add(d.detectionIndex);return groundPoint(d,f);
    });
    return {frameIndex:f.frameIndex,timestamp:f.timestamp,points};
  });
  let initial=frames[0];
  for(const f of frames)if(f.points.length>(initial?.points.length??-1))initial=f;
  let reference=(initial?.points??[]).map(p=>({x:p.x,y:p.y,boxHeight:p.boxHeight}));
  let groups:MarkerSample[][]=reference.map(()=>[]);
  for(let iteration=0;iteration<2;iteration++){
    groups=reference.map(()=>[]);
    for(const f of frames)for(const pair of matchMarkerPoints(reference,f.points))groups[pair.referenceIndex].push(f.points[pair.pointIndex]);
    reference=reference.map((p,i)=>groups[i].length?{x:quantile(groups[i].map(s=>s.x),.5),
      y:quantile(groups[i].map(s=>s.y),.5),boxHeight:quantile(groups[i].map(s=>s.boxHeight),.5)}:p);
  }
  const candidates:MarkerPosition[]=reference.map((p,i)=>{
    const samples=groups[i],sourceCounts:Record<string,number>={};
    for(const s of samples)sourceCounts[s.groundPointSource]=(sourceCounts[s.groundPointSource]??0)+1;
    return {...p,slotIndex:i,supportFrameCount:samples.length,supportFrameRatio:samples.length/frames.length,
      dispersionBoxHeight:quantile(samples.map(s=>Math.hypot(s.x-p.x,s.y-p.y)/s.boxHeight),.8),
      groundPointSourceCounts:sourceCounts,samples};
  }).filter(p=>p.supportFrameCount>0);
  const retained=candidates.filter(p=>insideExpandedROI(p,setup.roiPolygon,direction))
    .sort((a,b)=>b.supportFrameCount-a.supportFrameCount||a.slotIndex-b.slotIndex);
  const roiExcluded=candidates.filter(p=>!insideExpandedROI(p,setup.roiPolygon,direction));
  const positions=retained.slice(0,K),missingPeople=Math.max(0,K-positions.length);
  return {schema:'choreo-marker-layout-v1' as const,coordinates:'image-pixels' as const,
    slotSemantics:'window-local-anonymous-not-identity' as const,markerTime,windowSeconds,startTime,endTime,
    observedStartTime:frames[0]?.timestamp??null,observedEndTime:frames.at(-1)?.timestamp??null,
    partialWindow:rawFrames.length===0||startTime<rawFrames[0].timestamp-1e-9||endTime>rawFrames.at(-1)!.timestamp+1e-9,
    frameCount:frames.length,initialFrameIndex:initial?.frameIndex??null,iterations:2,
    expectedPeople:K,positions,possibleBystanders:retained.slice(K),roiExcluded,
    roiExcludedDetectionCount:roiExcluded.reduce((n,p)=>n+p.samples.length,0),
    retainedDetectionCount:retained.reduce((n,p)=>n+p.samples.length,0),
    missingPeople,requiresReview:missingPeople>0||retained.length>K||frames.length===0};
}

export type MarkerTruth = {
  confirmed:boolean;source:string;expectedPeople:number;normalizationHeight:number;
  imageSize:{width:number;height:number};
  points:readonly {status:string;x:number|null;y:number|null;reason:string}[];
};
export function evaluateMarkerLayout(predicted:readonly MarkerPoint[],truth:MarkerTruth) {
  const pending={status:'pending-annotation',meanErrorBoxHeight:null,maxErrorBoxHeight:null,
    missingPeople:null,extraPeople:null,visiblePeople:null,invisiblePeople:null,matchedPeople:0,
    knownExcessAboveK:null,unassignedCouldBeInvisible:null,missingVsK:null,pairs:[]};
  if(!truth.confirmed)return pending;
  if(truth.source!=='user-clicked'||!Number.isInteger(truth.expectedPeople)||truth.expectedPeople<1||
    truth.points.length!==truth.expectedPeople||!Number.isFinite(truth.normalizationHeight)||truth.normalizationHeight<=0)
    throw Error('Confirmed independent manual points and fixed positive bbox scale required');
  const {width,height}=truth.imageSize;
  if(![width,height].every(v=>Number.isFinite(v)&&v>0))throw Error('Valid image dimensions required');
  for(const p of truth.points){
    if(p.status==='visible'){
      if(p.x===null||p.y===null||![p.x,p.y].every(Number.isFinite)||p.x<0||p.x>width||p.y<0||p.y>height)
        throw Error('Visible manual point must be inside the image');
    }else if(p.status!=='invisible'||p.x!==null||p.y!==null||!p.reason.trim())throw Error('Invisible point requires null coordinates and a reason');
  }
  if(predicted.some(p=>![p.x,p.y].every(Number.isFinite)))throw Error('Finite predictions required');
  const visible=truth.points.flatMap((p,i)=>p.status==='visible'?[{x:p.x!,y:p.y!,boxHeight:truth.normalizationHeight,manualIndex:i}]:[]);
  const matches=matchMarkerPoints(visible,predicted.map(p=>({...p,boxHeight:truth.normalizationHeight})));
  const pairs=matches.map(m=>({manualIndex:visible[m.referenceIndex].manualIndex,predictedIndex:m.pointIndex,errorBoxHeight:m.distance}));
  const invisible=truth.points.length-visible.length;
  return {status:invisible?'partial-visible-only':'evaluated',
    meanErrorBoxHeight:pairs.length?pairs.reduce((n,p)=>n+p.errorBoxHeight,0)/pairs.length:null,
    maxErrorBoxHeight:pairs.length?Math.max(...pairs.map(p=>p.errorBoxHeight)):null,
    missingPeople:Math.max(0,visible.length-predicted.length),extraPeople:invisible?null:Math.max(0,predicted.length-visible.length),
    visiblePeople:visible.length,invisiblePeople:invisible,matchedPeople:pairs.length,
    knownExcessAboveK:Math.max(0,predicted.length-truth.expectedPeople),
    unassignedCouldBeInvisible:Math.min(invisible,Math.max(0,predicted.length-visible.length)),
    missingVsK:Math.max(0,truth.expectedPeople-predicted.length),pairs};
}
