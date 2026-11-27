export function scoreFrameAccuracy(times:readonly number[],predicted:readonly {start:number;end:number}[],
  truth:readonly {start:number;end:number}[]) {
  if(!times.length||times.some((t,i)=>!Number.isFinite(t)||(i>0&&t<=times[i-1])))throw new Error('Source timestamps must be nonempty and increasing');
  for(const s of [...predicted,...truth])if(!Number.isFinite(s.start)||!Number.isFinite(s.end)||s.end<s.start)throw new Error('Invalid interval');
  const contains=(intervals:readonly {start:number;end:number}[],t:number)=>intervals.some(s=>t>=s.start-1e-6&&t<=s.end+1e-6);
  const confusion={trueStatic:0,falseStatic:0,falseTransition:0,trueTransition:0};
  for(const t of times){
    const p=contains(predicted,t),g=contains(truth,t);
    if(p&&g)confusion.trueStatic++;else if(p)confusion.falseStatic++;else if(g)confusion.falseTransition++;else confusion.trueTransition++;
  }
  const staticFrames=confusion.trueStatic+confusion.falseTransition,transitionFrames=confusion.trueTransition+confusion.falseStatic;
  const stableRecall=staticFrames?confusion.trueStatic/staticFrames:null;
  const transitionRecall=transitionFrames?confusion.trueTransition/transitionFrames:null;
  return {totalFrames:times.length,staticFrames,transitionFrames,confusion,
    accuracy:(confusion.trueStatic+confusion.trueTransition)/times.length,stableRecall,transitionRecall,
    balancedAccuracy:stableRecall!==null&&transitionRecall!==null?(stableRecall+transitionRecall)/2:null};
}
