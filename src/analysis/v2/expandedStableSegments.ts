export type StableMetricWindow = {centerTime:number; eligible:boolean; value:number|null; weak:boolean};
export type ExpandedStableSegment = {start:number;end:number;startCenterTime:number;endCenterTime:number;windowCount:number;durationSeconds:number;weak:boolean};

export function expandedStableSegments(windows:readonly StableMetricWindow[], threshold:number,
  expansion:number, minimumDuration:number, firstPTS:number,lastPTS:number,strict:boolean):ExpandedStableSegment[] {
  const result:ExpandedStableSegment[]=[];
  let begin=-1;
  for(let i=0;i<=windows.length;i++){
    const row=windows[i];
    const stable=row&&row.eligible&&row.value!==null&&Number.isFinite(row.value)&&
      (strict?row.value<threshold:row.value<=threshold);
    if(stable){if(begin<0)begin=i;continue;}
    if(begin<0)continue;
    const startCenterTime=windows[begin].centerTime,endCenterTime=windows[i-1].centerTime;
    const start=Math.max(firstPTS,startCenterTime-expansion),end=Math.min(lastPTS,endCenterTime+expansion);
    if(end-start+1e-9>=minimumDuration)result.push({start,end,startCenterTime,endCenterTime,
      windowCount:i-begin,durationSeconds:end-start,weak:windows.slice(begin,i).some(w=>w.weak)});
    begin=-1;
  }
  return result;
}
