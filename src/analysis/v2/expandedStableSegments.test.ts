import test from 'node:test';
import assert from 'node:assert/strict';
import {expandedStableSegments} from './expandedStableSegments.ts';

test('normal: a single stable center qualifies by expanded length, not center duration',()=>{
  assert.deepEqual(expandedStableSegments([{centerTime:1,eligible:true,value:0,weak:false}], .1,.5,.5,0,3,false),
    [{start:.5,end:1.5,startCenterTime:1,endCenterTime:1,windowCount:1,durationSeconds:1,weak:false}]);
});
test('missing support separates runs; expanded overlap does not silently merge',()=>{
  const windows=[0,1,2].map((i)=>({centerTime:1+i*.1,eligible:i!==1,value:0,weak:i===2}));
  const result=expandedStableSegments(windows,.1,.5,.5,0,3,false);
  assert.equal(result.length,2);assert.ok(result[0].end>result[1].start);assert.equal(result[1].weak,true);
});
test('overlap and bystander motion above threshold break continuity',()=>{
  const windows=[0,.2,0].map((v,i)=>({centerTime:1+i,eligible:true,value:v,weak:false}));
  assert.equal(expandedStableSegments(windows,.1,.25,.5,0,4,false).length,2);
});
test('strict drift threshold, clipping and null inputs',()=>{
  const row={centerTime:.2,eligible:true,value:.1,weak:false};
  assert.equal(expandedStableSegments([row],.1,.5,.5,0,1,true).length,0);
  assert.equal(expandedStableSegments([row],.1,.5,.5,0,1,false)[0].start,0);
  assert.deepEqual(expandedStableSegments([{...row,value:null}],.1,.5,.5,0,1,false),[]);
});
