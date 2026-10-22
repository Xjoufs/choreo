import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto,createHash} from 'node:crypto';
import {renderStageSetup} from './build-stage-setup.mjs';
import * as stageBuilder from './build-stage-setup.mjs';

const template=fs.readFileSync(new URL('./stage-setup.html',import.meta.url),'utf8');
function harness(overrideCases){
  const nodes=new Map(),noop=()=>{};
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',disabled:false,handlers:{},
      addEventListener(event,fn){this.handlers[event]=fn;},append(option){this.value ||= option.value;},
      getContext:()=>new Proxy({},{get:()=>noop}),getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})});
    return nodes.get(id);
  };
  const cases=overrideCases??['1341_raw','case1','case3','case6'].map(id=>({id,expectedPeople:3,sourceSHA256:'a'.repeat(64),frameSHA256:'b'.repeat(64),
    frameIndex:0,timestamp:0,imageSize:{width:100,height:100},proxyPoints:[],missingRoleLabels:[],imageData:'data:image/png;base64,AA=='}));
  get('setup-data').textContent=JSON.stringify({cases,replayCommand:'node tools/research/run-slot-spread.ts'});
  const context=vm.createContext({document:{getElementById:get,createElement:()=>({})},console,Blob,URL,setTimeout,crypto:webcrypto,
    Image:class {width=100;height=100;set src(value){this.onload();}}});
  const script=[...template.matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
  vm.runInContext(script,context);
  vm.runInContext('state().corners=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];draw();',context);
  return {get,run:code=>vm.runInContext(code,context),json:()=>JSON.parse(vm.runInContext('JSON.stringify(payload())',context)),
    ratio(value){get('stage-depth-to-width').value=value;get('stage-depth-to-width').handlers.input();}};
}

test('unknown ratio omits field and retains ROI-only bbox-height coordinates',()=>{
  const h=harness();
  assert.equal(h.json().stageDepthToWidth,undefined);
  assert.equal(h.json().floorCoordinates,'roi-only-image-pixels-bbox-height');
  assert.equal(h.get('save').disabled,false);
});
test('positive ratio exports stage-width rectification without a square default',()=>{
  const h=harness();h.ratio('0.65');
  assert.equal(h.json().stageDepthToWidth,0.65);
  assert.equal(h.json().floorCoordinates,'rectified-stage-width');
  assert.equal(h.get('save').disabled,false);
});
test('nonpositive, nonfinite and malformed ratios disable saving',()=>{
  const h=harness();
  for(const value of ['0','-1','Infinity','NaN','bad']){
    h.ratio(value);assert.equal(h.get('save').disabled,true,value);
    assert.throws(()=>h.json(),/stageDepthToWidth/);
  }
  h.ratio('');assert.equal(h.get('save').disabled,false);
});
test('ratio is per-case and clearing one case preserves other cases',()=>{
  const h=harness();h.ratio('0.7');
  h.get('case').value='case1';h.get('case').handlers.change();
  assert.equal(h.get('stage-depth-to-width').value,'');h.ratio('1.4');
  h.get('case').value='1341_raw';h.get('case').handlers.change();
  assert.equal(h.get('stage-depth-to-width').value,'0.7');
  h.get('reset').handlers.click();assert.equal(h.get('stage-depth-to-width').value,'');
  h.get('case').value='case1';h.get('case').handlers.change();
  assert.equal(h.get('stage-depth-to-width').value,'1.4');
});
test('ratio without four corners does not claim rectified coordinates',()=>{
  const h=harness();h.ratio('0.6');
  h.run('state().roi=state().corners;state().corners=[];draw();');
  assert.equal(h.json().floorCoordinates,'roi-only-image-pixels-bbox-height');
  assert.equal(h.json().stageDepthToWidth,0.6);
});
test('setup tool gives current slot-spread replay command',()=>{
  const h=harness();assert.equal(h.get('command').textContent,'node tools/research/run-slot-spread.ts');
});
test('builder preserves the four development images and rejects sealed entries',()=>{
  const cases=['1341_raw','case1','case3','case6'].map(id=>({id,sourceSHA256:'a'.repeat(64),imageData:'data:image/png;base64,AA=='}));
  const previous=items=>'<script id="setup-data" type="application/json">'+JSON.stringify({cases:items})+'</script>';
  const html=renderStageSetup(template,previous(cases),{cases},'replay');
  assert.equal((html.match(/data:image\/png;base64,AA==/g)??[]).length,4);
  assert.equal(html.includes('__STAGE_DATA__'),false);
  assert.throws(()=>renderStageSetup(template,previous(cases.map((c,i)=>i===0?{...c,id:'case2'}:c)),{cases},'replay'),/forbidden/);
  assert.throws(()=>renderStageSetup(template,previous(cases),{cases:cases.map(c=>({...c,sourceSHA256:'b'.repeat(64)}))},'replay'),/hash mismatch/);
});

function studioFixture(){
  const development=['studio-01','studio-03','studio-05','studio-06','studio-08','studio-10','studio-11'];
  const files=Array.from({length:14},(_,i)=>({id:`studio-${String(i+1).padStart(2,'0')}`,fileName:`${i+1}人.mp4`,
    sha256:String(i+1).padStart(64,'0'),byteSize:123,width:1920,height:1080}));
  const policy={fixedCameraScope:{developmentIds:development,sealedIds:['studio-02','studio-04','studio-07','studio-09','studio-13'],
    excludedRecordingIds:['studio-14'],cameraCheckIds:['studio-12']},studioCases:files.map(f=>({id:f.id,sourceSHA256:f.sha256,
      partition:development.includes(f.id)?'development':f.id==='studio-12'?'camera-check':f.id==='studio-14'?'excluded':'sealed',declaredK:5}))};
  const cases=['1341_raw','case1','case3','case6'].map(id=>({id,sourceSHA256:'a'.repeat(64)}));
  return {development,policy,inventory:{files},cases,previous:'<script id="setup-data" type="application/json">'+JSON.stringify({cases})+'</script>'};
}
test('builder adds only the seven current studio development files, with inventory names and hashes',()=>{
  const f=studioFixture();
  const html=renderStageSetup(template,f.previous,{cases:f.cases},'replay',f);
  const data=JSON.parse(html.match(/<script id="setup-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(data.cases.filter(c=>c.id.startsWith('studio-')).map(c=>c.id),f.development);
  for(const row of data.cases.filter(c=>c.id.startsWith('studio-'))){
    const source=f.inventory.files.find(v=>v.id===row.id);
    assert.equal(row.fileName,source.fileName);assert.equal(row.sourceSHA256,source.sha256);
    assert.equal(row.imageData,undefined);assert.equal(row.sourcePath,undefined);
    assert.equal(row.mediaMode,'local-file-sha256');
  }
});
test('builder fails closed on an inventory/policy studio identity mismatch',()=>{
  const f=studioFixture();f.inventory.files[0].sha256='f'.repeat(64);
  assert.throws(()=>renderStageSetup(template,f.previous,{cases:f.cases},'replay',f),/studio.*hash/i);
});
test('builder can regenerate an expanded page without duplicating studios or trusting stale entries',()=>{
  const f=studioFixture();
  const once=renderStageSetup(template,f.previous,{cases:f.cases},'replay',f);
  const twice=renderStageSetup(template,once,{cases:f.cases},'replay',f);
  assert.equal(twice,once);
  const injected=once.replace('"id":"studio-01"','"id":"studio-02"');
  assert.throws(()=>renderStageSetup(template,injected,{cases:f.cases},'replay',f),/studio|unique/i);
  const changed=once.replace('"fileName":"1人.mp4"','"fileName":"unknown.mp4"');
  assert.throws(()=>renderStageSetup(template,changed,{cases:f.cases},'replay',f),/studio/i);
});
test('studio file authorization requires both the registered filename and SHA before video decode',async()=>{
  const bytes=new Uint8Array([1,2,3]);
  const entry={id:'studio-10',fileName:'5人.mp4',sourceSHA256:createHash('sha256').update(bytes).digest('hex'),
    byteSize:3,expectedPeople:5,frameIndex:0,timestamp:0,imageSize:{width:100,height:100},proxyPoints:[],missingRoleLabels:[]};
  const h=harness([entry]);h.run('globalThis.testFile = undefined');
  const make=name=>({name,size:3,arrayBuffer:async()=>bytes.buffer});
  const validate=h.run('validateVideoFile');
  assert.equal(await validate(make('5人.mp4'),entry),entry.sourceSHA256);
  await assert.rejects(validate(make('9人.mp4'),entry),/文件名/);
  await assert.rejects(validate({...make('5人.mp4'),arrayBuffer:async()=>new Uint8Array([4,5,6]).buffer},entry),/SHA-256/);
  await assert.rejects(validate({...make('5人.mp4'),size:4},entry),/大小/);
  assert.equal(h.get('save').disabled,true,'unloaded studio file cannot export');
});
test('studio setup uses stable studio-ID in payload and export filename',()=>{
  const f=studioFixture();const html=renderStageSetup(template,f.previous,{cases:f.cases},'replay',f);
  const cases=JSON.parse(html.match(/<script id="setup-data" type="application\/json">([\s\S]*?)<\/script>/)[1]).cases;
  const entry=cases.find(c=>c.id==='studio-10');const h=harness([entry]);
  assert.equal(h.json().caseId,'studio-10');assert.equal(h.json().sourceSHA256,entry.sourceSHA256);
  assert.equal(h.run('setupFileName(current)'),'studio-10.setup.json');
});
test('shared data injection replaces standalone defaults and escapes script-breaking names',()=>{
  const cases=[{id:'case1',label:'</script><script>not executable</script>'}];
  const html=stageBuilder.injectStageData(template,{cases});
  const data=JSON.parse(html.match(/<script id="setup-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(data,{cases});assert.equal(html.includes('</script><script>not executable'),false);
  const again=stageBuilder.injectStageData(html,{cases:[{id:'case3'}]});
  assert.deepEqual(JSON.parse(again.match(/<script id="setup-data" type="application\/json">([\s\S]*?)<\/script>/)[1]),{cases:[{id:'case3'}]});
});
