import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {convertRawObservations} from '../../src/analysis/v2/rawObservations.ts';
import {framePositions} from '../../src/analysis/v2/stageGeometry.ts';
import {analyzeAnonymous} from '../../src/analysis/v2/anonymousFormations.ts';
import {authorizeCase,authorizePath} from './funnel-policy.ts';

const args=process.argv.slice(2);
if(args.includes('--sealed'))throw Error('Sealed inference is forbidden before step 7');
const option=(key:string)=>args[args.indexOf(key)+1];
if(!args.includes('--inputs')||!args.includes('--out'))throw Error('Usage: --inputs INPUTS.json --out DIRECTORY [--setup-dir DIRECTORY]');
const inputPath=path.resolve(option('--inputs')),out=path.resolve(option('--out'));
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=(p:string)=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const write=(p:string,data:unknown)=>{
  const bytes=JSON.stringify(data)+'\n';
  if(fs.existsSync(p)&&fs.readFileSync(p,'utf8')!==bytes)throw Error(`Refusing to overwrite different evidence: ${p}`);
  fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes);read(p);return hash(p);
};
const inputs=read(inputPath),policy=read(inputs.policyPath),config=read(inputs.configPath);
if(hash(inputs.policyPath)!==inputs.policySHA256||hash(inputs.configPath)!==inputs.configSHA256)throw Error('Frozen policy/config changed');
for(const c of inputs.cases)authorizeCase(policy,c.id);
const results=[];
for(const c of inputs.cases){
  for(const p of [c.sourcePath,c.detectorPath,c.featurePath])authorizePath(policy,c.id,p);
  const detector=read(c.detectorPath),features=read(c.featurePath);
  if(hash(c.sourcePath)!==c.sourceSHA256||features.sourceSHA256!==c.sourceSHA256||features.configSHA256!==inputs.configSHA256)
    throw Error('Source/features/config provenance mismatch');
  if(detector.configuration.confidence!==config.detector.confidence)throw Error('Low-score detector configuration differs');
  const raw=convertRawObservations(features),rawPath=path.join(out,c.id,'RAW_OBSERVATIONS.json');
  const rawSHA256=write(rawPath,raw);
  const setupPath=path.join(args.includes('--setup-dir')?path.resolve(option('--setup-dir')):path.join(out,'setup'),c.id+'.setup.json');
  const setup=fs.existsSync(setupPath)?read(setupPath):null;
  if(setup&&(setup.source!=='review-confirmed'||setup.sourceSHA256!==c.sourceSHA256||
    setup.frameSHA256!==raw.frames[0].frameSHA256||setup.setupFrameIndex!==raw.frames[0].frameIndex))
    throw Error('Stage setup must be user-confirmed and bind the exact setup frame; synthetic/proxy setup is not calibration');
  const positionFrames=raw.frames.map(f=>framePositions(f,setup));
  const analysis=analyzeAnonymous(positionFrames,{...config.formation,expectedPeople:c.expectedPeople});
  const analysisPath=path.join(out,c.id,'ANONYMOUS_FORMATIONS.json');
  const analysisSHA256=write(analysisPath,{schema:'choreo-anonymous-formation-research-v1',caseId:c.id,
    rawPath,rawSHA256,sourceSHA256:c.sourceSHA256,configSHA256:inputs.configSHA256,
    setupPath:setup?setupPath:null,setupSHA256:setup?hash(setupPath):null,analysis,positionFrames});
  const rows=raw.frames.flatMap(f=>f.detections);
  results.push({id:c.id,expectedPeople:c.expectedPeople,frames:raw.frames.length,durationSeconds:raw.frames.at(-1)!.timestamp-raw.frames[0].timestamp,
    detections:rows.length,lowScoreDetections:rows.filter(d=>d.confidence<.25).length,
    embeddings:rows.filter(d=>d.embedding.length===512).length,reuse:features.reuse,
    positionSources:analysis.positionSources,framesWithExactlyK:analysis.framesWithExactlyK,
    timeResolution:analysis.timeResolution,scans:analysis.candidateScans.map(({candidates,...s})=>({...s,displayedCandidates:candidates.length})),
    rawPath,rawSHA256,analysisPath,analysisSHA256,detectorPath:c.detectorPath,detectorSHA256:hash(c.detectorPath),
    featurePath:c.featurePath,featureSHA256:hash(c.featurePath),sourcePath:c.sourcePath,sourceSHA256:c.sourceSHA256,
    perspectiveCorrected:!!setup?.stageCorners,roiSupplied:!!(setup?.roiPolygon??setup?.stageCorners),
    identityInputsConsumed:false,oldBarriersConsumed:false,M1:'未执行：GT未标注',acceptedSegments:'未执行：ROI/稳定门限待确认'});
  console.log(JSON.stringify({event:'anonymous_formation_scan_complete',caseId:c.id,frames:raw.frames.length,
    detections:rows.length,embeddings:rows.length,scans:analysis.candidateScans.length,rawPath,analysisPath}));
}
if(hash(inputs.configPath)!==inputs.configSHA256)throw Error('Config changed during analysis');
write(path.join(out,'results.json'),{schema:'choreo-step1a-step3-research-results-v1',configSHA256:inputs.configSHA256,
  policySHA256:inputs.policySHA256,inputPath,inputSHA256:hash(inputPath),cases:results,step0ClosedByUser:true,
  oldCase3Case6IdentityNotRun:true,oldSeedLogicUnchanged:true,identityCalibrationNotImplemented:true,
  missingRoiAndSpreadThresholdAreNotAcceptance:true});
