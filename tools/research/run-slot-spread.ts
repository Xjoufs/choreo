import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {prepareLocalSlotInput} from '../../src/analysis/v2/localSlotInput.ts';
import {analyzeLocalSlotSpread} from '../../src/analysis/v2/localSlotSpread.ts';
import {authorizeCase,authorizePath} from './funnel-policy.ts';

const args=process.argv.slice(2),value=(key:string)=>args[args.indexOf(key)+1];
if(args.includes('--sealed'))throw Error('Sealed data is forbidden before step 7');
for(const key of ['--previous-results','--config','--catalog','--out'])if(!args.includes(key))throw Error(`${key} required`);
const previousPath=path.resolve(value('--previous-results')),configPath=path.resolve(value('--config'));
const catalogPath=path.resolve(value('--catalog')),out=path.resolve(value('--out'));
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=(p:string)=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const write=(name:string,data:unknown)=>{
  const p=path.join(out,name),bytes=JSON.stringify(data)+'\n';
  if(fs.existsSync(p)&&fs.readFileSync(p,'utf8')!==bytes)throw Error(`Use a new run directory; refusing to overwrite ${p}`);
  fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes);read(p);return p;
};
const previous=read(previousPath),config=read(configPath),catalog=read(catalogPath);
const inputs=read(previous.inputPath),policy=read(inputs.policyPath),configSHA256=hash(configPath);
if(hash(inputs.policyPath)!==inputs.policySHA256)throw Error('Policy changed');
for(const c of previous.cases)authorizeCase(policy,c.id);
if(config.decisionStatus!=='confirmed-exploration'){
  console.error('NOT EXECUTED: link gate, threshold grid, support policy and stage aspect policy await user confirmation.');
  process.exitCode=2;
} else {
  const cases=[];
  for(const c of previous.cases){
    authorizePath(policy,c.id,c.rawPath);
    authorizePath(policy,c.id,fs.realpathSync(c.rawPath));
    if(hash(c.rawPath)!==c.rawSHA256)throw Error('Raw observations changed');
    const raw=read(c.rawPath),entry=inputs.cases.find((row:any)=>row.id===c.id);
    if(raw.schema!=='choreo-raw-observations-v1'||raw.sourceSHA256!==c.sourceSHA256)throw Error('Raw source contract mismatch');
    const catalogEntry=catalog.cases.find((v:any)=>v.id===c.id);
    if(catalogEntry?.sourceSHA256!==c.sourceSHA256)throw Error('Catalog source mismatch');
    const setupPath=args.includes('--setup-dir')?path.join(path.resolve(value('--setup-dir')),c.id+'.setup.json'):null;
    if(setupPath){
      authorizePath(policy,c.id,setupPath);
      if(fs.existsSync(setupPath))authorizePath(policy,c.id,fs.realpathSync(setupPath));
    }
    const setup=setupPath&&fs.existsSync(setupPath)?read(setupPath):null;
    if(setup&&(setup.schema!=='choreo-stage-setup-v1'||setup.caseId!==c.id||setup.source!=='review-confirmed'||setup.sourceSHA256!==c.sourceSHA256||
      setup.frameSHA256!==raw.frames[0].frameSHA256||setup.setupFrameIndex!==raw.frames[0].frameIndex))throw Error('Setup provenance mismatch');
    const {motionFrames,unit,perspectiveStatus}=prepareLocalSlotInput(raw.frames,setup);
    const linkMaxDistance=config.linkMaxDistance[unit];
    const gates=config.linkSensitivity[unit];
    if(!Array.isArray(gates)||!gates.includes(linkMaxDistance)||new Set(gates).size!==gates.length)
      throw Error('Unique sensitivity gates must include the display gate');
    const linkSensitivity=gates.map((gate:number)=>({linkMaxDistance:gate,
      analysis:analyzeLocalSlotSpread(motionFrames,{expectedPeople:c.expectedPeople,unit,
      linkMaxDistance:gate,candidateThresholds:config.candidateThresholds[unit],
      windowsSeconds:config.windowsSeconds,minimumDurationsSeconds:config.minimumDurationsSeconds,
      minimumSlotSamples:config.minimumSlotSamples,minimumSlotCoverage:config.minimumSlotCoverage,
      allowedMissingSlots:config.allowedMissingSlots})}));
    const analysis=linkSensitivity.find((item:any)=>item.linkMaxDistance===linkMaxDistance)!.analysis;
    const caseResult={id:c.id,sourceSHA256:c.sourceSHA256,expectedPeople:c.expectedPeople,unit,
      durationSeconds:catalogEntry.durationSeconds,
      perspectiveStatus,linkMaxDistance,
      rawPath:c.rawPath,rawSHA256:c.rawSHA256,setupPath:setup?setupPath:null,setupSHA256:setup?hash(setupPath!):null,
      frameManifestPath:entry.manifestPath,oldComparisonPath:c.analysisPath,
      motionFrames,analysis,linkSensitivity,identityInputsConsumed:false,oldBarriersConsumed:false};
    write(c.id+'/LOCAL_SLOT_SPREAD.json',caseResult);cases.push(caseResult);
    console.log(JSON.stringify({caseId:c.id,frames:motionFrames.length,slots:analysis.slots.length,unit,
      gates:gates.length,scansPerGate:analysis.segmentScans.length,scansTotal:gates.length*analysis.segmentScans.length}));
  }
  const resultsPath=write('slot-results.json',{schema:'choreo-slot-spread-research-v1',configPath,configSHA256,
    policyPath:inputs.policyPath,policySHA256:inputs.policySHA256,config,cases,groundTruthEvaluation:'not-executed-awaiting-annotations'});
  write('CONFIG.json',config);
  const frozenConfigPath=path.join(out,'FROZEN.config.json'),configBytes=fs.readFileSync(configPath);
  if(fs.existsSync(frozenConfigPath)&&!fs.readFileSync(frozenConfigPath).equals(configBytes))throw Error('Frozen config changed');
  fs.writeFileSync(frozenConfigPath,configBytes);
  if(hash(frozenConfigPath)!==configSHA256)throw Error('Frozen config copy mismatch');
  write('run.json',{command:[process.execPath,...process.argv.slice(1)],exitCode:0,configPath,configSHA256,
    inputs:[{path:previousPath,sha256:hash(previousPath)},{path:catalogPath,sha256:hash(catalogPath)},
      ...cases.map(c=>({path:c.rawPath,sha256:c.rawSHA256})),...cases.filter(c=>c.setupPath).map(c=>({path:c.setupPath,sha256:c.setupSHA256}))],
    byCase:cases.map(c=>({caseId:c.id,unit:c.unit,frames:c.motionFrames.length,slotCount:c.analysis.slots.length,
      linkSensitivity:c.linkSensitivity.map((g:any)=>({linkMaxDistance:g.linkMaxDistance,slotCount:g.analysis.slots.length,
        series:g.analysis.series.map((s:any)=>({windowSeconds:s.windowSeconds,quantiles:s.quantiles,eligibleQuantiles:s.eligibleQuantiles,
          eligibleWindows:s.windows.filter((w:any)=>w.eligibleForSegments).length,weakWindows:s.windows.filter((w:any)=>w.weak).length})),
        scans:g.analysis.segmentScans.map((s:any)=>({...s,segments:s.segments}))}))})),resultsPath});
}
