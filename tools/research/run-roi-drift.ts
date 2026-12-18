import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {authorizeCase,authorizePath} from './funnel-policy.ts';
import {prepareLocalSlotInput} from './analysis-v2/localSlotInput.ts';
import {analyzeLocalSlotSpread} from './analysis-v2/localSlotSpread.ts';
import {analyzeAnonymousDrift} from './analysis-v2/anonymousDrift.ts';
import {expandedStableSegments} from './analysis-v2/expandedStableSegments.ts';

const args=process.argv.slice(2);
if(args.some(a=>a.startsWith('--sealed')))throw Error('Sealed data forbidden');
const value=(key:string)=>{const i=args.indexOf(key);if(i<0||!args[i+1])throw Error(`${key} required`);return path.resolve(args[i+1]);};
const previousPath=value('--previous-results'),catalogPath=value('--catalog'),configPath=value('--config');
const setupDir=value('--setup-dir'),out=value('--out');
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=(p:string)=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const write=(file:string,data:unknown)=>{const p=path.join(out,file),bytes=JSON.stringify(data)+'\n';
  if(fs.existsSync(p)&&fs.readFileSync(p,'utf8')!==bytes)throw Error(`Refusing changed evidence ${p}`);
  fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes);return p;};
const previous=read(previousPath),inputs=read(previous.inputPath),policy=read(inputs.policyPath);
if(hash(inputs.policyPath)!==inputs.policySHA256)throw Error('Policy mismatch');
const config=read(configPath),configSHA256=hash(configPath),catalog=read(catalogPath);
if(config.schema!=='choreo-roi-drift-evaluate-config-v1'||config.selectedPointsRequired!==false||config.projection!=='ROI-only-no-homography')throw Error('Explicit research configuration required');
if(JSON.stringify(previous.cases.map((c:any)=>c.id))!==JSON.stringify(config.developmentCaseOrder))throw Error('Development suite identity mismatch');
write('PREREGISTERED_CONFIG.json',{configPath,configSHA256,config,recordedBeforeReplayAndScoring:true});
const pinnedPath=path.join(out,'evaluate.config.json');
if(fs.existsSync(pinnedPath)&&hash(pinnedPath)!==configSHA256)throw Error('Pinned configuration differs');
fs.writeFileSync(pinnedPath,fs.readFileSync(configPath));
console.log(JSON.stringify({event:'CONFIG_PINNED_BEFORE_RESULTS',configSHA256}));
const cases:any[]=[];
for(const c of previous.cases){
  authorizeCase(policy,c.id);
  for(const p of [c.rawPath,path.join(setupDir,`${c.id}.setup.json`)]){
    authorizePath(policy,c.id,p);authorizePath(policy,c.id,fs.realpathSync(p));
  }
  if(hash(c.rawPath)!==c.rawSHA256)throw Error('Raw hash mismatch');
  const raw=read(c.rawPath),setupPath=path.join(setupDir,`${c.id}.setup.json`),setup=read(setupPath);
  const cat=catalog.cases.find((r:any)=>r.id===c.id),input=inputs.cases.find((r:any)=>r.id===c.id);
  if(raw.schema!=='choreo-raw-observations-v1'||raw.sourceSHA256!==c.sourceSHA256||cat?.sourceSHA256!==c.sourceSHA256)throw Error('Source mismatch');
  if(setup.schema!=='choreo-stage-setup-v1'||setup.caseId!==c.id||setup.source!=='review-confirmed'||setup.sourceSHA256!==c.sourceSHA256||
    setup.frameSHA256!==raw.frames[0].frameSHA256||setup.setupFrameIndex!==raw.frames[0].frameIndex)throw Error('Setup mismatch');
  const roi=setup.roiPolygon??setup.stageCorners;
  if(!Array.isArray(roi)||roi.length!==4)throw Error('Four ROI vertices required');
  const firstPTS=cat.frameTimes[0],lastPTS=cat.frameTimes.at(-1);
  const caseRow:any={id:c.id,expectedPeople:c.expectedPeople,sourcePath:c.sourcePath,sourceSHA256:c.sourceSHA256,
    rawPath:c.rawPath,rawSHA256:c.rawSHA256,setupPath,setupSHA256:hash(setupPath),frameManifestPath:input.manifestPath,
    sourceBounds:{firstPTS,lastPTS,firstFrameDuration:cat.frameTimes[1]-firstPTS,lastFrameDuration:lastPTS-cat.frameTimes.at(-2)},
    containerDurationSeconds:cat.durationSeconds,roiPolygon:roi,selectedPointsRequired:false,identityInputsConsumed:false,
    oldBarriersConsumed:false,groundTruthConsumed:false,unit:'bbox-height',perspectiveStatus:'uncorrected-roi-only-no-homography',variants:[]};
  for(const mode of config.roiModes){
    // Deliberately pass only the ROI polygon; selectedPoints and aspect/projection are not runtime inputs.
    const {motionFrames}=prepareLocalSlotInput(raw.frames,mode==='roi'?{roiPolygon:roi}:null);
    const gates:any[]=[];
    for(const gate of config.linkDistancesBoxHeight){
      const spread=analyzeLocalSlotSpread(motionFrames,{expectedPeople:c.expectedPeople,unit:'bbox-height',linkMaxDistance:gate,
        windowsSeconds:config.windowsSeconds,minimumDurationsSeconds:config.minimumDurationsSeconds,candidateThresholds:config.spreadThresholdsBoxHeight,
        minimumSlotSamples:config.minimumSlotSamples,minimumSlotCoverage:config.minimumSlotCoverage,allowedMissingSlots:config.allowedMissingSlots});
      const drift=analyzeAnonymousDrift(motionFrames,spread.slots,{expectedPeople:c.expectedPeople,distancesSeconds:config.driftDistancesSeconds,
        minimumSlotSamples:config.minimumSlotSamples,minimumSlotCoverage:config.minimumSlotCoverage,allowedMissingSlots:config.allowedMissingSlots});
      const series=[...spread.series.map(s=>({family:'spread',scaleSeconds:s.windowSeconds,windows:s.windows})),
        ...drift.series.map(s=>({family:'drift',scaleSeconds:s.distanceSeconds,windows:s.windows}))];
      const scans=series.flatMap((s:any)=>(config.minimumDurationsSeconds as number[]).flatMap(T_min=>
        (s.family==='spread'?config.spreadThresholdsBoxHeight:config.driftThresholdsBoxHeight).map((threshold:number)=>({
          id:JSON.stringify([mode,s.family,gate,s.scaleSeconds,T_min,threshold]),mode,family:s.family,linkDistance:gate,
          scaleSeconds:s.scaleSeconds,T_min,threshold,
          segments:expandedStableSegments(s.windows.map((w:any)=>({centerTime:w.centerTime,eligible:w.eligibleForSegments,
            value:s.family==='spread'?w.spread:w.drift,weak:w.weak})),threshold,s.family==='spread'?s.scaleSeconds/2:s.scaleSeconds,
            T_min,firstPTS,lastPTS,s.family==='drift')}))));
      gates.push({linkDistance:gate,slots:spread.slots,series,scans});
      console.log(JSON.stringify({event:'REPLAY',caseId:c.id,mode,gate,frames:motionFrames.length,slots:spread.slots.length,scans:scans.length}));
    }
    const variantPath=write(`${c.id}/${mode}.json`,{caseId:c.id,mode,motionFrames,gates});
    caseRow.variants.push({mode,path:variantPath,sha256:hash(variantPath),frames:motionFrames.length,
      rawPositions:raw.frames.reduce((n:number,f:any)=>n+f.detections.length,0),retainedPositions:motionFrames.reduce((n,f)=>n+f.points.length,0),
      positionSources:Object.fromEntries(['observed','predicted','review-confirmed'].map(source=>[source,motionFrames.reduce((n,f)=>n+f.points.filter(p=>p.source===source).length,0)])),
      sampledTimeResolutionSeconds:motionFrames.length>1?(motionFrames.at(-1)!.timestamp-motionFrames[0].timestamp)/(motionFrames.length-1):null});
  }
  cases.push(caseRow);
}
const resultsPath=write('REPLAY.json',{schema:'choreo-roi-drift-replay-v1',policyPath:inputs.policyPath,policySHA256:inputs.policySHA256,
  configPath:pinnedPath,configSHA256,config,cases,groundTruthConsumed:false});
write('REPLAY_RUN.json',{command:[process.execPath,...process.argv.slice(1)],exitCode:0,configSHA256,
  codeSHA256:Object.fromEntries(['tools/research/run-roi-drift.ts','tools/research/analysis-v2/anonymousDrift.ts','tools/research/analysis-v2/localSlotSpread.ts','tools/research/analysis-v2/localSlotInput.ts','tools/research/analysis-v2/expandedStableSegments.ts'].map(p=>[path.resolve(p),hash(p)])),
  inputs:[{path:previousPath,sha256:hash(previousPath)},{path:catalogPath,sha256:hash(catalogPath)},
    ...cases.flatMap(c=>[{path:c.rawPath,sha256:c.rawSHA256},{path:c.setupPath,sha256:c.setupSHA256}])],resultsPath});
console.log(JSON.stringify({event:'REPLAY_COMPLETE',resultsPath,exitCode:0}));
