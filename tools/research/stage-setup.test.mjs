import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {renderStageSetup} from './build-stage-setup.mjs';

const template=fs.readFileSync(new URL('./stage-setup.html',import.meta.url),'utf8');
function harness(){
  const nodes=new Map(),noop=()=>{};
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',disabled:false,handlers:{},
      addEventListener(event,fn){this.handlers[event]=fn;},append(option){this.value ||= option.value;},
      getContext:()=>new Proxy({},{get:()=>noop}),getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})});
    return nodes.get(id);
  };
  const cases=['1341_raw','case1','case3','case6'].map(id=>({id,expectedPeople:3,sourceSHA256:'a'.repeat(64),frameSHA256:'b'.repeat(64),
    frameIndex:0,timestamp:0,imageSize:{width:100,height:100},proxyPoints:[],missingRoleLabels:[],imageData:'data:image/png;base64,AA=='}));
  get('setup-data').textContent=JSON.stringify({cases,replayCommand:'node tools/research/run-slot-spread.ts'});
  const context=vm.createContext({document:{getElementById:get,createElement:()=>({})},console,Blob,URL,setTimeout,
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
