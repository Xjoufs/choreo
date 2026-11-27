import type {AnonymousPosition,Point,PositionFrame} from './stageGeometry.ts';

type Options={expectedPeople:number;windowsSeconds:number[];minimumDurationsSeconds:number[];
  spreadThreshold:null;candidateDisplayLimit:number};
type Representative=Point&{source:'predicted';method:'window-spatial-median';confidence:number;
  confidenceKind:'mean-anchor-score-not-identity-confidence';observedSamples:number;predictedSamples:number};
type Window={W:number;start:number;end:number;frameIndices:number[];spread:number|null;observedOnlySpread:number|null;
  missingFrameCount:number;framesWithExactlyK:number;frameCount:number;minimumCount:number;maximumCount:number;
  representativePositions:Representative[]};
const median=(values:number[])=>{
  const sorted=[...values].sort((a,b)=>a-b),i=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[i]:(sorted[i-1]+sorted[i])/2;
};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
function setDistance(a:Point[],b:Point[]) {
  if(!a.length||!b.length)return null;
  const directed=(from:Point[],to:Point[])=>Math.max(...from.map(p=>Math.min(...to.map(q=>distance(p,q)))));
  return Math.max(directed(a,b),directed(b,a));
}
function maximumSpread(sets:Point[][]) {
  const visible=sets.filter(points=>points.length);
  if(!visible.length)return null;
  let result=0;
  for(let i=0;i<visible.length;i++)for(let j=i+1;j<visible.length;j++)result=Math.max(result,setDistance(visible[i],visible[j])!);
  return result;
}
function representatives(sets:AnonymousPosition[][]):Representative[] {
  const visible=sets.filter(points=>points.length);
  if(!visible.length)return [];
  const ranked=visible.map(points=>({points,score:Math.max(...visible.map(other=>setDistance(points,other)!))}));
  ranked.sort((a,b)=>a.score-b.score);
  return ranked[0].points.map(anchor=>{
    const samples=visible.map(points=>points.reduce((a,b)=>distance(a,anchor)<=distance(b,anchor)?a:b));
    return {x:median(samples.map(p=>p.x)),y:median(samples.map(p=>p.y)),source:'predicted',method:'window-spatial-median',
      confidence:samples.reduce((sum,p)=>sum+p.confidence,0)/samples.length,confidenceKind:'mean-anchor-score-not-identity-confidence',
      observedSamples:samples.filter(p=>p.source==='observed').length,predictedSamples:samples.filter(p=>p.source==='predicted').length};
  });
}

export function analyzeAnonymous(frames:PositionFrame[],options:Options) {
  if(options.spreadThreshold!==null)throw Error('This research run requires threshold-free scans; freezing an acceptance gate is a later action');
  if(!Number.isInteger(options.expectedPeople)||options.expectedPeople<1)throw Error('Positive known K required');
  for(let i=0;i<frames.length;i++)if(!Number.isFinite(frames[i].timestamp)||(i&&frames[i].timestamp<=frames[i-1].timestamp))
    throw Error('Increasing actual source times required');
  const windows:Window[]=[];
  for(const W of options.windowsSeconds){
    for(let i=0;i<frames.length;i++){
      let end=i;while(end<frames.length&&frames[end].timestamp-frames[i].timestamp<W-1e-9)end++;
      if(end===frames.length)break;
      const rows=frames.slice(i,end+1),sets=rows.map(f=>f.positions),counts=sets.map(p=>p.length);
      windows.push({W,start:rows[0].timestamp,end:rows.at(-1)!.timestamp,frameIndices:rows.map(f=>f.frameIndex),
        spread:maximumSpread(sets),observedOnlySpread:maximumSpread(sets.map(points=>points.filter(p=>p.source==='observed'))),
        missingFrameCount:counts.filter(n=>n===0).length,framesWithExactlyK:counts.filter(n=>n===options.expectedPeople).length,
        frameCount:rows.length,minimumCount:Math.min(...counts),maximumCount:Math.max(...counts),
        representativePositions:representatives(sets)});
    }
  }
  const candidateScans=options.windowsSeconds.flatMap(W=>options.minimumDurationsSeconds.map(T_min=>{
    const rows=windows.filter(w=>w.W===W),intervals=[];
    for(let i=0;i<rows.length;i++){
      let end=i;while(end<rows.length&&rows[end].end-rows[i].start<T_min-1e-9)end++;
      if(end===rows.length)break;
      const band=rows.slice(i,end+1),spreads=band.map(w=>w.spread);
      if(spreads.some(s=>s===null))continue;
      const ids=new Set(band.flatMap(w=>w.frameIndices)),covered=frames.filter(f=>ids.has(f.frameIndex));
      intervals.push({start:rows[i].start,end:rows[end].end,duration:rows[end].end-rows[i].start,
        requiredSpreadThreshold:Math.max(...spreads as number[]),framesWithExactlyK:covered.filter(f=>f.positions.length===options.expectedPeople).length,
        frameCount:covered.length,representativePositions:representatives(covered.map(f=>f.positions)),
        status:'candidate-only-not-accepted',reason:'ROI/spread gate/GT pending; no best-K subset selected'});
    }
    intervals.sort((a,b)=>a.requiredSpreadThreshold-b.requiredSpreadThreshold||a.start-b.start);
    const shown:typeof intervals=[];
    for(const candidate of intervals){
      if(shown.every(other=>candidate.end<=other.start||candidate.start>=other.end))shown.push(candidate);
      if(shown.length===options.candidateDisplayLimit)break;
    }
    return {W,T_min,testedIntervals:intervals.length,bestRequiredSpreadThreshold:intervals[0]?.requiredSpreadThreshold??null,candidates:shown};
  }));
  const gaps=frames.slice(1).map((f,i)=>f.timestamp-frames[i].timestamp);
  const all=frames.flatMap(f=>f.positions);
  return {frames:frames.length,expectedPeople:options.expectedPeople,coordinates:frames[0]?.coordinates??null,
    framesWithExactlyK:frames.filter(f=>f.positions.length===options.expectedPeople).length,
    positionSources:{observed:all.filter(p=>p.source==='observed').length,predicted:all.filter(p=>p.source==='predicted').length,
      'review-confirmed':all.filter(p=>p.source==='review-confirmed').length},
    timeResolution:{minimumFrameGap:gaps.length?Math.min(...gaps):null,medianFrameGap:gaps.length?median(gaps):null,
      maximumFrameGap:gaps.length?Math.max(...gaps):null,windowSupportSeconds:options.windowsSeconds,
      candidateBoundaryGrid:'actual source timestamps; uncertainty includes W-sized temporal support, not just frame spacing'},
    windows,candidateScans,acceptedStableSegments:null,formations:null,transitions:null,M1:null,
    pending:['stage ROI/physical floor setup','spread threshold confirmation','GT annotation'],
    identityInputsConsumed:false,oldBarriersConsumed:false};
}
