import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {authorizeCase,authorizePath} from './funnel-policy.ts';
import {scoreResearchBoundaries,pickCandidate} from './analysis-v2/researchBoundaryScoring.ts';

const args=process.argv.slice(2);
if(args.some(a=>a.startsWith('--sealed')))throw Error('Sealed data forbidden');
const value=(k:string)=>{const i=args.indexOf(k);if(i<0||!args[i+1])throw Error(`${k} required`);return path.resolve(args[i+1]);};
const resultsPath=value('--results'),gtDir=value('--gt-dir'),out=value('--out');
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=(p:string)=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const write=(name:string,data:unknown)=>{const p=path.join(out,name),bytes=JSON.stringify(data)+'\n';
  if(fs.existsSync(p)&&fs.readFileSync(p,'utf8')!==bytes)throw Error(`Refusing changed evidence ${p}`);
  fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes);return p;};
const replay=read(resultsPath),config=replay.config,policy=read(replay.policyPath);
if(hash(replay.policyPath)!==replay.policySHA256||hash(replay.configPath)!==replay.configSHA256)throw Error('Policy/config hash mismatch');
if(JSON.stringify(config)!==JSON.stringify(read(replay.configPath)))throw Error('Embedded config differs from pinned bytes');
if(JSON.stringify(replay.cases.map((c:any)=>c.id))!==JSON.stringify(config.developmentCaseOrder))throw Error('Development cases missing or reordered');
const cases:any[]=[];
// Read and validate every GT before scoring any case. GT never enters the replay process.
for(const c of replay.cases){
  authorizeCase(policy,c.id);
  const p=path.join(gtDir,`${c.id}.ground-truth.json`);
  authorizePath(policy,c.id,p);authorizePath(policy,c.id,fs.realpathSync(p));
  const g=read(p);
  if(g.schema!=='choreo-ground-truth-v1'||g.caseId!==c.id||g.sourceSHA256!==c.sourceSHA256||
    g.reviewComplete!==true||g.source!=='review-confirmed'||g.annotationLayer!=='formation-intervals'||g.boundaryTimeBasis!=='source-frame-timestamps')throw Error('GT provenance/review invalid');
  let end=-Infinity;
  for(const i of g.formations){
    if(!Number.isFinite(i.start)||!Number.isFinite(i.end)||i.end<=i.start||i.start<end||i.start<c.sourceBounds.firstPTS||
      i.end>c.sourceBounds.lastPTS+1e-6||i.source!=='review-confirmed')throw Error(`GT sorted/disjoint/range invalid: ${c.id}`);
    end=i.end;
  }
  cases.push({id:c.id,gt:{path:p,sha256:hash(p),intervals:g.formations},sourceBounds:c.sourceBounds,scores:[]});
}
console.log(JSON.stringify({event:'GT_VALIDATED_BEFORE_SCORING',cases:cases.map(c=>({id:c.id,intervals:c.gt.intervals.length})),configSHA256:replay.configSHA256}));
for(let i=0;i<replay.cases.length;i++){
  const c=replay.cases[i],row=cases[i];
  for(const variant of c.variants){
    authorizePath(policy,c.id,variant.path);
    authorizePath(policy,c.id,fs.realpathSync(variant.path));
    if(hash(variant.path)!==variant.sha256)throw Error('Variant hash mismatch');
    const v=read(variant.path);
    if(v.caseId!==c.id||v.mode!==variant.mode)throw Error('Variant case/mode mismatch');
    for(const gate of v.gates)for(const scan of gate.scans){
      const {segments,...configuration}=scan;
      const metrics=scoreResearchBoundaries(segments,row.gt.intervals,{...c.sourceBounds,
        toleranceSeconds:config.boundaryToleranceSeconds,truncatedMinimumSeconds:config.truncatedMinimumSeconds,minimumDurationSeconds:scan.T_min});
      const temporalSupport=scan.family==='spread'?scan.scaleSeconds:2*scan.scaleSeconds;
      row.scores.push({configuration,segments,metrics,
        fullWindowSupportShortGT:row.gt.intervals.filter((s:any)=>s.end-s.start<temporalSupport-1e-9),
        fullWindowSupportNote:'Shorter than temporal support; no window can fit entirely inside this GT interval. Not automatically removed from headline metrics.'});
    }
  }
  console.log(JSON.stringify({event:'SCORED',caseId:c.id,combinations:row.scores.length}));
}
const configs=cases[0].scores.map((s:any)=>s.configuration);
const expectedIDs=config.roiModes.flatMap((mode:string)=>config.metricFamilies.flatMap((family:string)=>
  config.linkDistancesBoxHeight.flatMap((gate:number)=>(family==='spread'?config.windowsSeconds:config.driftDistancesSeconds).flatMap((scale:number)=>
    config.minimumDurationsSeconds.flatMap((T:number)=>(family==='spread'?config.spreadThresholdsBoxHeight:config.driftThresholdsBoxHeight)
      .map((threshold:number)=>JSON.stringify([mode,family,gate,scale,T,threshold])))))));
for(const c of cases){
  const actual=c.scores.map((s:any)=>s.configuration.id);
  if(new Set(actual).size!==actual.length||actual.length!==expectedIDs.length||expectedIDs.some((id:string)=>!actual.includes(id)))throw Error('Incomplete or duplicate configuration grid');
  for(const s of c.scores){const p=s.configuration;
    if(p.id!==JSON.stringify([p.mode,p.family,p.linkDistance,p.scaleSeconds,p.T_min,p.threshold]))throw Error('Configuration id/fields mismatch');}
}
const ordered=[...configs].sort((a,b)=>config.roiModes.indexOf(a.mode)-config.roiModes.indexOf(b.mode)||
  config.metricFamilies.indexOf(a.family)-config.metricFamilies.indexOf(b.family)||a.linkDistance-b.linkDistance||
  a.scaleSeconds-b.scaleSeconds||a.T_min-b.T_min||a.threshold-b.threshold);
const ids=cases.map(c=>c.id);
const candidates=ordered.map((cfg,order)=>({id:cfg.id,order,scores:cases.map(c=>{
  const s=c.scores.find((s:any)=>s.configuration.id===cfg.id);if(!s)throw Error('Incomplete grid');
  return {caseId:c.id,metrics:s.metrics};})}));
const selectedDetails=(id:string)=>cases.map(c=>{const s=c.scores.find((s:any)=>s.configuration.id===id);
  return {caseId:c.id,configuration:s.configuration,segments:s.segments,metrics:s.metrics};});
const folds=(pool:any[])=>ids.map(heldOutCaseId=>{
  const trainingIDs=ids.filter(id=>id!==heldOutCaseId),selection=pickCandidate(pool,trainingIDs);
  return {heldOutCaseId,trainingIDs,candidateId:selection.chosenCandidateId,trainingRank:selection.ranking[0],
    heldOut:selectedDetails(selection.chosenCandidateId).find(c=>c.caseId===heldOutCaseId)};
});
const sensitivity=(candidateId:string)=>{
  const chosen=ordered.find(c=>c.id===candidateId)!;
  const keys=['linkDistance','scaleSeconds','T_min','threshold'];
  const neighbors:any[]=[];
  for(const key of keys){
    const axis=ordered.filter(c=>c.mode===chosen.mode&&c.family===chosen.family&&keys.filter(k=>k!==key).every(k=>c[k]===chosen[k])).sort((a,b)=>a[key]-b[key]);
    const index=axis.findIndex(c=>c.id===candidateId);
    for(const neighbor of [axis[index-1],axis[index+1]].filter(Boolean))neighbors.push({axis:key,from:chosen[key],to:neighbor[key],configuration:neighbor,
      byCase:cases.map(c=>{const a=c.scores.find((s:any)=>s.configuration.id===candidateId).metrics;
        const b=c.scores.find((s:any)=>s.configuration.id===neighbor.id).metrics;
        return {caseId:c.id,baselineF1:a.combined.f1,neighborF1:b.combined.f1,
          f1Drop:a.combined.f1===null||b.combined.f1===null?null:a.combined.f1-b.combined.f1,
          baselineCountError:a.formationCountSignedError,neighborCountError:b.formationCountSignedError,neighborFalseBoundaries:b.combined.falsePositive};})});
  }
  return neighbors;
};
const groups=config.roiModes.flatMap((mode:string)=>config.metricFamilies.map((family:string)=>{
  const pool=candidates.filter(c=>{const cfg=ordered.find(r=>r.id===c.id);return cfg.mode===mode&&cfg.family===family;});
  const selection=pickCandidate(pool,ids),loocv=folds(pool);
  return {mode,family,candidateId:selection.chosenCandidateId,candidateRank:selection.ranking[0],candidate:selectedDetails(selection.chosenCandidateId),
    folds:loocv,foldParametersConsistent:new Set(loocv.map(f=>f.candidateId)).size===1,sensitivity:sensitivity(selection.chosenCandidateId)};
}));
const pooled=pickCandidate(candidates,ids),pooledFolds=folds(candidates);
const evaluation={schema:'choreo-roi-drift-evaluation-v1',policyPath:replay.policyPath,policySHA256:replay.policySHA256,
  replayPath:resultsPath,configPath:replay.configPath,configSHA256:replay.configSHA256,candidateStatus:config.candidateStatus,
  caseMetricsAveraged:false,positionM1:'NOT_EXECUTED-second-layer-GT-unavailable',cases,groups,
  candidateId:pooled.chosenCandidateId,candidate:selectedDetails(pooled.chosenCandidateId),candidateRank:pooled.ranking[0],
  pooledFolds,pooledFoldParametersConsistent:new Set(pooledFolds.map(f=>f.candidateId)).size===1,
  sensitivity:sensitivity(pooled.chosenCandidateId),
  pureTranslationReference:{caseId:'case6',source:'review-confirmed',start:8.066667,end:9.633333,
    treatment:'ordinary-transition-no-camera-exemption; end-is-excluded-truncated-by-general-rule',
    candidates:groups.map((g:any)=>{const c=g.candidate.find((c:any)=>c.caseId==='case6');
      const ends=c.segments.map((s:any)=>s.end),starts=c.segments.map((s:any)=>s.start);
      const nearest=(a:number[],t:number)=>a.length?[...a].sort((x,y)=>Math.abs(x-t)-Math.abs(y-t))[0]:null;
      return {mode:g.mode,family:g.family,configuration:c.configuration,
        scoredExitBoundary:c.metrics.details.matchedPairs.find((m:any)=>m.kind==='end'&&Math.abs(m.groundTruth.time-8.066667)<1e-6)??null,
        nearestPredictedEnd:nearest(ends,8.066667),excludedReturnBoundary:9.633333,nearestPredictedStartForDisplay:nearest(starts,9.633333)};})}};
const evaluationPath=write('EVALUATION.json',evaluation);
const rows=[['mode','family','linkDistance','W_or_D','T_min','threshold',...ids.flatMap(id=>[`${id}:F1`,`${id}:countError`,`${id}:FP`,`${id}:FN`,`${id}:structuralShort`])]];
for(const cfg of ordered)rows.push([cfg.mode,cfg.family,cfg.linkDistance,cfg.scaleSeconds,cfg.T_min,cfg.threshold,...cases.flatMap(c=>{
  const m=c.scores.find((s:any)=>s.configuration.id===cfg.id).metrics;
  return [m.combined.f1??'N/A',m.formationCountSignedError,m.combined.falsePositive,m.combined.falseNegative,m.structuralShortGT.length];})]);
fs.writeFileSync(path.join(out,'ALL_COMBINATIONS.csv'),'\uFEFF'+rows.map(row=>row.join(',')).join('\n')+'\n');
write('EVALUATION_RUN.json',{command:[process.execPath,...process.argv.slice(1)],exitCode:0,evaluationPath,configSHA256:replay.configSHA256,
  codeSHA256:Object.fromEntries(['tools/research/evaluate-roi-drift.ts','tools/research/analysis-v2/researchBoundaryScoring.ts'].map(p=>[path.resolve(p),hash(p)])),
  inputs:[{path:resultsPath,sha256:hash(resultsPath)},...cases.map(c=>({path:c.gt.path,sha256:c.gt.sha256}))]});
console.log(JSON.stringify({event:'EVALUATION_COMPLETE',evaluationPath,candidateId:pooled.chosenCandidateId,exitCode:0}));
