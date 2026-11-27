import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {parseArgs,isDeepStrictEqual} from 'node:util';
import {extractMarkerLayout,evaluateMarkerLayout} from './analysis-v2/markerLayout.ts';

const {values}=parseArgs({options:{root:{type:'string'},annotations:{type:'string'},out:{type:'string'}}});
const root=path.resolve(values.root??'.tmp-tests/research/2026-10-13-marker-layout');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const manifestPath=path.join(root,'annotation','MANIFEST.json'),manifest=read(manifestPath);
const config=read(manifest.config.path);
if(hash(manifest.config.path)!==manifest.config.sha256)throw Error('Preregistered config changed');
const annotationPath=values.annotations?path.resolve(values.annotations):null;
let truthById=new Map();
if(annotationPath){
  const data=read(annotationPath);
  if(data.testEvidenceOnly||data.schema!=='choreo-marker-position-truth-v1'||data.manifestSHA256!==hash(manifestPath)||
    data.records.length!==manifest.records.length)throw Error('Independent annotation manifest mismatch or test-only data');
  truthById=new Map(data.records.map(r=>[r.id,r]));
  if(truthById.size!==manifest.records.length)throw Error('Duplicate manual marker IDs');
  const immutable=r=>Object.fromEntries(Object.entries(r).filter(([key])=>!['points','confirmed','source','notes'].includes(key)));
  for(const r of manifest.records)if(!truthById.has(r.id)||!isDeepStrictEqual(immutable(r),immutable(truthById.get(r.id))))
    throw Error('Manual frame metadata changed: '+r.id);
}
const rows=[],caseSummaries=[];
for(const c of manifest.cases){
  for(const input of [c.raw,c.setup,c.groundTruth])if(hash(input.path)!==input.sha256)throw Error('Input SHA mismatch: '+input.path);
  const raw=read(c.raw.path),setup=read(c.setup.path),records=manifest.records.filter(r=>r.caseId===c.caseId);
  for(const r of records){
    if(hash(r.framePath)!==r.frameSHA256)throw Error('Annotation image changed');
    const truth=truthById.get(r.id)??r;
    for(const width of config.windowWidthsSeconds)for(const offset of config.markerOffsetsSeconds){
      const extraction=extractMarkerLayout(raw.frames,c.K,{roiPolygon:setup.roiPolygon},r.markerTime+offset,width);
      rows.push({caseId:c.caseId,markerId:r.id,baseMarkerTime:r.markerTime,annotationTimestamp:r.timestamp,
        markerOffsetSeconds:offset,windowSeconds:width,shortInterval:r.shortInterval,
        normalizationHeight:r.normalizationHeight,extraction,
        evaluation:evaluateMarkerLayout(extraction.positions,truth),
        allCandidateEvaluation:evaluateMarkerLayout([...extraction.positions,...extraction.possibleBystanders],truth)});
    }
  }
  const own=rows.filter(r=>r.caseId===c.caseId),nominal=own.filter(r=>r.windowSeconds===1&&r.markerOffsetSeconds===0);
  caseSummaries.push({caseId:c.caseId,K:c.K,markers:records.length,expectedAnnotationPoints:records.length*c.K,
    confirmedFrames:records.filter(r=>truthById.get(r.id)?.confirmed).length,runs:own.length,
    nominal:nominal.map(r=>({markerId:r.markerId,t:r.baseMarkerTime,shortInterval:r.shortInterval,
      people:r.extraction.positions.length,possibleBystanders:r.extraction.possibleBystanders.length,
      missingPeople:r.extraction.missingPeople,roiExcludedDetections:r.extraction.roiExcludedDetectionCount,
      supportFrameRatios:r.extraction.positions.map(p=>p.supportFrameRatio),dispersions:r.extraction.positions.map(p=>p.dispersionBoxHeight),evaluation:r.evaluation})),
    sensitivity:config.windowWidthsSeconds.map(w=>({windowSeconds:w,offsets:config.markerOffsetsSeconds.map(offset=>{
      const selected=own.filter(r=>r.windowSeconds===w&&r.markerOffsetSeconds===offset);
      return {offsetSeconds:offset,markers:selected.map(r=>({markerId:r.markerId,people:r.extraction.positions.length,
        extras:r.extraction.possibleBystanders.length,emptyWindow:r.extraction.frameCount===0,partial:r.extraction.partialWindow,
        meanErrorBoxHeight:r.evaluation.meanErrorBoxHeight,maxErrorBoxHeight:r.evaluation.maxErrorBoxHeight,
        status:r.evaluation.status}))};})}))});
}
const output=path.resolve(values.out??path.join(root,annotationPath?'EVALUATION.json':'PREDICTIONS.json'));
const sourceFiles=['tools/research/analysis-v2/markerLayout.ts',
  'tools/research/analysis-v2/globalSegmentation.ts','tools/research/run-marker-layout.mjs'];
const result={schema:'choreo-marker-layout-evaluation-v1',createdAt:new Date().toISOString(),config:manifest.config,
  manifest:{path:manifestPath,sha256:hash(manifestPath)},annotation:annotationPath?{path:annotationPath,sha256:hash(annotationPath)}:null,
  code:sourceFiles.map(p=>({path:path.resolve(p),sha256:hash(p)})),cases:caseSummaries,rows,
  identityAssignmentImplemented:false,cameraCompensationApplied:false,stageMappingImplemented:false,
  evaluationNote:'Cardinality misses are not spatial matching failures. Occluded truth leaves extra count ambiguous. No acceptance threshold is invented; no cross-video averaging.'};
fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
const reopened=read(output);if(reopened.rows.length!==rows.length)throw Error('Result reopen failed');
console.log(JSON.stringify({event:'marker_layout_runs_completed',runs:rows.length,output,
  cases:caseSummaries.map(c=>({caseId:c.caseId,K:c.K,markers:c.markers,confirmedFrames:c.confirmedFrames,
    nominalCounts:c.nominal.map(r=>r.people),possibleBystanders:c.nominal.map(r=>r.possibleBystanders)}))}));
