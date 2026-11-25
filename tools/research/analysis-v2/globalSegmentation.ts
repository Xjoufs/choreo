import type {MotionFrame} from './localSlotSpread.ts';

export type LayoutPoint = {x:number; y:number; boxHeight:number};
export type LayoutMatch = {referenceIndex:number; pointIndex:number; distance:number};
export type GlobalStableSegment = {start:number; end:number; firstFrame:number; lastFrame:number; dataCost:number};
export type StableCostTable = {
  frameCount:number; expectedPeople:number; caps:number[]; missingCost:number;
  edges:number[]; timestamps:number[]; costs:number[][][];
};

function median(values:number[]):number {
  values.sort((a,b)=>a-b);
  const m=(values.length-1)/2;
  return (values[Math.floor(m)]+values[Math.ceil(m)])/2;
}

// Rectangular Hungarian, rows <= columns. Ascending scans resolve ties deterministically.
function hungarian(cost:number[][]):number[] {
  const n=cost.length,m=cost[0].length;
  const u=Array(n+1).fill(0),v=Array(m+1).fill(0),p=Array(m+1).fill(0),way=Array(m+1).fill(0);
  for(let i=1;i<=n;i++){
    p[0]=i;
    let j0=0;
    const min=Array(m+1).fill(Infinity),used=Array(m+1).fill(false);
    do{
      used[j0]=true;
      const i0=p[j0];let delta=Infinity,j1=0;
      for(let j=1;j<=m;j++)if(!used[j]){
        const cur=cost[i0-1][j-1]-u[i0]-v[j];
        if(cur<min[j]){min[j]=cur;way[j]=j0;}
        if(min[j]<delta){delta=min[j];j1=j;}
      }
      for(let j=0;j<=m;j++)if(used[j]){u[p[j]]+=delta;v[j]-=delta;}else min[j]-=delta;
      j0=j1;
    }while(p[j0]!==0);
    do{const j1=way[j0];p[j0]=p[j1];j0=j1;}while(j0!==0);
  }
  const assigned=Array(n).fill(-1);
  for(let j=1;j<=m;j++)if(p[j])assigned[p[j]-1]=j-1;
  return assigned;
}

export function matchLayout(reference:readonly LayoutPoint[],points:readonly LayoutPoint[]):LayoutMatch[] {
  if(!reference.length||!points.length)return [];
  const transpose=reference.length>points.length;
  const rows=transpose?points.length:reference.length,cols=transpose?reference.length:points.length;
  const cost=Array.from({length:rows},(_,i)=>Array.from({length:cols},(_,j)=>{
    const r=reference[transpose?j:i],p=points[transpose?i:j];
    return Math.hypot(r.x-p.x,r.y-p.y)/p.boxHeight;
  }));
  return hungarian(cost).map((j,i)=>({referenceIndex:transpose?j:i,pointIndex:transpose?i:j,distance:cost[i][j]}))
    .sort((a,b)=>a.referenceIndex-b.referenceIndex);
}

export function fitReference(frames:readonly MotionFrame[],expectedPeople:number):{
  reference:LayoutPoint[]; initialFrameIndex:number|null; iterations:number;
} {
  let initial:MotionFrame|undefined;
  for(const frame of frames)if(!initial||frame.points.length>initial.points.length)initial=frame;
  let reference:LayoutPoint[]=(initial?[...initial.points]:[])
    .sort((a,b)=>b.confidence-a.confidence||a.observationIndex-b.observationIndex).slice(0,expectedPeople)
    .map(({x,y,boxHeight})=>({x,y,boxHeight}));
  for(let iteration=0;iteration<2;iteration++){
    const matches=reference.map(()=>[] as LayoutPoint[]);
    for(const frame of frames)for(const pair of matchLayout(reference,frame.points)){
      matches[pair.referenceIndex].push(frame.points[pair.pointIndex]);
    }
    reference=reference.map((r,i)=>matches[i].length?{
      x:median(matches[i].map(p=>p.x)),y:median(matches[i].map(p=>p.y)),
      boxHeight:median(matches[i].map(p=>p.boxHeight)),
    }:r);
  }
  return {reference,initialFrameIndex:initial?.frameIndex??null,iterations:2};
}

export function stableIntervalCost(frames:readonly MotionFrame[],reference:readonly LayoutPoint[],
  expectedPeople:number,caps:readonly number[],missingCost:number):{costs:number[]; missingPoints:number} {
  const costs=caps.map(()=>0);let missingPoints=0;
  for(const frame of frames){
    const matches=matchLayout(reference,frame.points);
    const missing=expectedPeople-matches.length;missingPoints+=missing;
    for(let c=0;c<caps.length;c++)costs[c]+=missingCost*missing+
      matches.reduce((sum,m)=>sum+Math.min(m.distance,caps[c]),0);
  }
  return {costs,missingPoints};
}

function validateFrames(frames:readonly MotionFrame[]):void {
  if(!frames.length)throw new Error('At least one frame is required');
  for(let i=0;i<frames.length;i++){
    const f=frames[i];
    if(!Number.isFinite(f.timestamp)||(i>0&&f.timestamp<=frames[i-1].timestamp))throw new Error('Frame times must increase');
    for(const p of f.points)if(!Number.isFinite(p.x)||!Number.isFinite(p.y)||!Number.isFinite(p.confidence)||
      !Number.isFinite(p.boxHeight)||p.boxHeight<=0)throw new Error('Invalid ground point or bbox height');
  }
}

export function downsampleFrames(frames:readonly MotionFrame[],hz=5):MotionFrame[] {
  validateFrames(frames);
  if(!Number.isFinite(hz)||hz<=0)throw new Error('Sample frequency must be positive');
  const sampled:MotionFrame[]=[];
  const count=Math.floor((frames[frames.length-1].timestamp-frames[0].timestamp)*hz+1e-9);
  let j=0;
  for(let n=0;n<=count;n++){
    const target=frames[0].timestamp+n/hz;
    while(j+1<frames.length&&Math.abs(frames[j+1].timestamp-target)<Math.abs(frames[j].timestamp-target)-1e-12)j++;
    if(sampled[sampled.length-1]!==frames[j])sampled.push(frames[j]);
  }
  return sampled;
}

export function buildStableCostTable(frames:readonly MotionFrame[],expectedPeople:number,caps:readonly number[],
  missingCost:number,firstPTS:number,lastPTS:number,onProgress?:(completedStarts:number,total:number)=>void):StableCostTable {
  validateFrames(frames);
  if(!Number.isInteger(expectedPeople)||expectedPeople<1||!caps.length||caps.some(c=>!Number.isFinite(c)||c<=0)||
    !Number.isFinite(missingCost)||missingCost<0||!Number.isFinite(firstPTS)||!Number.isFinite(lastPTS)||
    lastPTS<=firstPTS||firstPTS>frames[0].timestamp||lastPTS<frames[frames.length-1].timestamp)throw new Error('Invalid interval cost policy');
  const n=frames.length,edges=[firstPTS];
  for(let i=1;i<n;i++)edges.push((frames[i-1].timestamp+frames[i].timestamp)/2);
  edges.push(lastPTS);
  const costs=caps.map(()=>Array.from({length:n},()=>[] as number[]));
  for(let a=0;a<n;a++){
    for(let b=a;b<n;b++){
      const segment=frames.slice(a,b+1),fit=fitReference(segment,expectedPeople);
      const result=stableIntervalCost(segment,fit.reference,expectedPeople,caps,missingCost);
      for(let c=0;c<caps.length;c++)costs[c][a].push(result.costs[c]);
    }
    onProgress?.(a+1,n);
  }
  return {frameCount:n,expectedPeople,caps:[...caps],missingCost,edges,timestamps:frames.map(f=>f.timestamp),costs};
}

export function segmentGlobally(table:StableCostTable,capIndex:number,transitionCost:number,beta:number,minimumDuration:number):{
  totalCost:number; stableSegments:GlobalStableSegment[]; transitionSegments:{start:number;end:number}[];
  stableDataCost:number; penaltyCost:number; transitionFrameCount:number;
} {
  if(!Number.isInteger(capIndex)||!table.costs[capIndex]||![transitionCost,beta,minimumDuration].every(Number.isFinite)||
    transitionCost<0||beta<0||minimumDuration<=0)throw new Error('Invalid DP parameters');
  const n=table.frameCount,stable=Array(n+1).fill(Infinity),transition=Array(n+1).fill(Infinity);
  const begin=Array(n+1).fill(-1),previous=Array(n+1).fill(0);
  transition[0]=0;
  for(let end=1;end<=n;end++){
    previous[end]=stable[end-1]<transition[end-1]?1:0;
    transition[end]=Math.min(stable[end-1],transition[end-1])+transitionCost;
    for(let start=0;start<end;start++){
      if(table.edges[end]-table.edges[start]+1e-9<minimumDuration)continue;
      const cost=transition[start]+table.costs[capIndex][start][end-start-1]+beta;
      if(cost<stable[end]){stable[end]=cost;begin[end]=start;}
    }
  }
  const stableSegments:GlobalStableSegment[]=[],isStable=Array(n).fill(false);
  let end=n,state=stable[n]<transition[n]?1:0;
  while(end>0){
    if(state===0){state=previous[end];end--;continue;}
    const start=begin[end];
    stableSegments.push({start:table.edges[start],end:table.edges[end],firstFrame:start,lastFrame:end-1,
      dataCost:table.costs[capIndex][start][end-start-1]});
    for(let i=start;i<end;i++)isStable[i]=true;
    end=start;state=0;
  }
  stableSegments.reverse();
  const transitionSegments:{start:number;end:number}[]=[];
  for(let i=0;i<n;){
    if(isStable[i]){i++;continue;}
    const start=i;while(i<n&&!isStable[i])i++;
    transitionSegments.push({start:table.edges[start],end:table.edges[i]});
  }
  return {totalCost:Math.min(stable[n],transition[n]),stableSegments,transitionSegments,
    stableDataCost:stableSegments.reduce((sum,s)=>sum+s.dataCost,0),penaltyCost:beta*stableSegments.length,
    transitionFrameCount:isStable.filter(x=>!x).length};
}

export function mergeSameLayout(segments:readonly {start:number;end:number}[],frames:readonly MotionFrame[],
  expectedPeople:number,threshold:number):{segments:{start:number;end:number}[];decisions:{leftIndex:number;rightIndex:number;merged:boolean;maximumDistance:number|null;matchedCount:number}[]} {
  const references=segments.map(s=>fitReference(frames.filter(f=>f.timestamp>=s.start-1e-9&&f.timestamp<=s.end+1e-9),expectedPeople).reference);
  const merged:{start:number;end:number}[]=[],decisions:{leftIndex:number;rightIndex:number;merged:boolean;maximumDistance:number|null;matchedCount:number}[]=[];
  for(let i=0;i<segments.length;i++){
    if(i===0){merged.push({start:segments[i].start,end:segments[i].end});continue;}
    const left=references[i-1],right=references[i];
    // Matching uses the same pairwise mean height as the final same-layout threshold.
    const costs=left.map(a=>right.map(b=>Math.hypot(a.x-b.x,a.y-b.y)/((a.boxHeight+b.boxHeight)/2)));
    const complete=left.length===expectedPeople&&right.length===expectedPeople;
    const distances=complete?hungarian(costs).map((j,k)=>costs[k][j]):[];
    const max=distances.length?Math.max(...distances):null;
    const same=complete&&max!==null&&max<=threshold+1e-9;
    decisions.push({leftIndex:i-1,rightIndex:i,merged:same,maximumDistance:max,matchedCount:distances.length});
    if(same)merged[merged.length-1].end=Math.max(merged[merged.length-1].end,segments[i].end);
    else merged.push({start:segments[i].start,end:segments[i].end});
  }
  return {segments:merged,decisions};
}
