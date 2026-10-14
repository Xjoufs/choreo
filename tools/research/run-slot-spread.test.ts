import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

const ids=['1341_raw','case1','case3','case6'];
const save=(file:string,data:unknown)=>{const bytes=JSON.stringify(data);fs.writeFileSync(file,bytes);return crypto.createHash('sha256').update(bytes).digest('hex');};
function fixture(t:{after:(fn:()=>void)=>void}){
  const parent=path.resolve(os.tmpdir()),root=fs.mkdtempSync(path.join(parent,'slot-replay-synthetic-'));
  t.after(()=>{assert.equal(path.dirname(path.resolve(root)),parent);assert.match(path.basename(root),/^slot-replay-synthetic-/);fs.rmSync(root,{recursive:true,force:true});});
  const policyPath=path.join(root,'policy.json'),inputPath=path.join(root,'inputs.json'),previousPath=path.join(root,'previous.json');
  const catalogPath=path.join(root,'catalog.json'),configPath=path.join(root,'config.json'),out=path.join(root,'output');
  const policySHA256=save(policyPath,{mandatoryOriginalVideo:'1341_raw.MP4',cases:[...ids.slice(1).map(id=>({id,partition:'development'})),{id:'case2',partition:'sealed'}]});
  const cases=ids.map((id,i)=>{
    const sourceSHA256=String(i+1).repeat(64),rawPath=path.join(root,id+'.raw.json');
    const frames=Array.from({length:31},(_,frameIndex)=>({frameIndex,timestamp:frameIndex/10,frameSHA256:'f'.repeat(64),imageSize:{width:500,height:500},
      detections:[0,1,2].map(detectionIndex=>({detectionIndex,bbox:{x1:50+100*detectionIndex,y1:100,x2:100+100*detectionIndex,y2:300},
        position:{x:75+100*detectionIndex,y:300,source:'observed',confidence:.9}}))}));
    const rawSHA256=save(rawPath,{schema:'choreo-raw-observations-v1',caseId:id,sourceSHA256,frames});
    return {id,expectedPeople:3,sourceSHA256,rawPath,rawSHA256,analysisPath:path.join(root,id+'.legacy.json'),manifestPath:path.join(root,id+'.manifest.json')};
  });
  save(inputPath,{policyPath,policySHA256,cases});save(previousPath,{inputPath,cases});
  const catalog={cases:cases.map(c=>({id:c.id,sourceSHA256:c.sourceSHA256,durationSeconds:3}))};save(catalogPath,catalog);
  const config={schema:'choreo-local-slot-spread-config-v1',decisionStatus:'confirmed-exploration',windowsSeconds:[.5,.75,1],minimumDurationsSeconds:[.5,.75,1],
    linkMaxDistance:{'bbox-height':.5,'stage-width':.1},linkSensitivity:{'bbox-height':[.3,.5,.8],'stage-width':[.06,.1,.16]},
    candidateThresholds:{'bbox-height':[.02,.03,.05,.07,.1,.15,.2],'stage-width':[.005,.0075,.01,.015,.02,.03,.04]},
    minimumSlotSamples:2,minimumSlotCoverage:.5,allowedMissingSlots:1,stageAspectPolicy:'require-depth-width-ratio'};save(configPath,config);
  const args=['--previous-results',previousPath,'--config',configPath,'--catalog',catalogPath,'--out',out];
  const run=(extra:string[]=[])=>spawnSync(process.execPath,[path.resolve('tools/research/run-slot-spread.ts'),...args,...extra],{encoding:'utf8',windowsHide:true});
  return {root,out,cases,config,configPath,previousPath,inputPath,catalog,catalogPath,run};
}

test('unconfirmed configuration exits 2 without loading raw observations',t=>{
  const f=fixture(t);f.config.decisionStatus='pending-user-confirmation';save(f.configPath,f.config);
  save(f.previousPath,{inputPath:f.inputPath,cases:f.cases.map(c=>({...c,rawPath:path.join(f.root,'not-present.json')}))});
  const proc=f.run();assert.equal(proc.status,2,proc.stderr);assert.match(proc.stderr,/NOT EXECUTED/);assert.equal(fs.existsSync(f.out),false);
});

test('sealed setup-directory name is rejected before any setup payload is read',t=>{
  const f=fixture(t),setupDir=path.join(f.root,'case2');assert.equal(fs.existsSync(setupDir),false);
  const proc=f.run(['--setup-dir',setupDir]);
  assert.equal(proc.status,1,proc.stderr);assert.match(proc.stderr,/Path references sealed case: case2/);
  assert.doesNotMatch(proc.stderr,/ENOENT|Unexpected token/);assert.equal(fs.existsSync(f.out),false);
});

test('catalog source SHA mismatch is rejected before results are written',t=>{
  const f=fixture(t);f.catalog.cases[0].sourceSHA256='0'.repeat(64);save(f.catalogPath,f.catalog);
  const proc=f.run();assert.equal(proc.status,1,proc.stderr);assert.match(proc.stderr,/Catalog source mismatch/);assert.equal(fs.existsSync(f.out),false);
});

test('confirmed four-case synthetic replay produces 3 gates by 63 scans without ground truth',t=>{
  const f=fixture(t),proc=f.run();assert.equal(proc.status,0,proc.stderr);
  const result=JSON.parse(fs.readFileSync(path.join(f.out,'slot-results.json'),'utf8'));
  assert.deepEqual(result.cases.map((c:any)=>c.id),ids);assert.equal(result.groundTruthEvaluation,'not-executed-awaiting-annotations');
  for(const c of result.cases){
    assert.equal(c.unit,'bbox-height');assert.equal(c.identityInputsConsumed,false);assert.equal(c.oldBarriersConsumed,false);
    assert.equal(c.motionFrames.length,31);assert.equal(c.analysis.slots.length,3);assert.equal(c.linkSensitivity.length,3);
    assert.deepEqual(c.linkSensitivity.map((g:any)=>g.linkMaxDistance),[.3,.5,.8]);
    for(const gate of c.linkSensitivity){assert.equal(gate.analysis.segmentScans.length,63);assert.ok(gate.analysis.segmentScans.every((s:any)=>s.segments.length===1));}
  }
  const run=JSON.parse(fs.readFileSync(path.join(f.out,'run.json'),'utf8'));assert.equal(run.exitCode,0);assert.equal(run.byCase.length,4);
});
