import assert from 'node:assert/strict';
import test from 'node:test';
import {analyzeAnonymous} from './anonymousFormations.ts';
const point=(x:number,y:number,index=0)=>({x,y,source:'observed' as const,confidence:1,frameDetectionIndex:index});
const frames=(count=11)=>Array.from({length:count},(_,i)=>({frameIndex:i,timestamp:i/10,coordinates:'image-normalized-perspective-uncorrected',excludedByROI:0,
  positions:i%2?[point(.2,.3,1),point(.7,.8,0)]:[point(.7,.8,1),point(.2,.3,0)]}));
const options={expectedPeople:2,windowsSeconds:[.5,.75,1],minimumDurationsSeconds:[.5,.75,1],spreadThreshold:null,candidateDisplayLimit:3};
test('normal stationary unordered sets have zero temporal spread and nine threshold-free scans',()=>{
  const a=analyzeAnonymous(frames(),options);
  assert.ok(a.windows.every((w:any)=>w.spread===0));
  assert.equal(a.candidateScans.length,9);
  assert.equal(a.acceptedStableSegments,null);
  assert.equal(a.M1,null);
});
test('missing detections are reported as missing geometry, not old identity barriers',()=>{
  const f=frames();f[2].positions=[];
  const a=analyzeAnonymous(f,options);
  assert.ok(a.windows.some((w:any)=>w.missingFrameCount===1));
  assert.equal(a.framesWithExactlyK,10);
});
test('overlap preserves cardinality uncertainty even when set distance is zero',()=>{
  const f=frames();f[3].positions=[point(.2,.3)];
  assert.equal(analyzeAnonymous(f,options).framesWithExactlyK,10);
});
test('bystanders are not selected into a best-K subset when ROI is missing',()=>{
  const f=frames();for(const row of f)row.positions.push(point(.95,.05,2));
  const a=analyzeAnonymous(f,options);
  assert.equal(a.framesWithExactlyK,0);
  assert.ok(a.windows.every((w:any)=>w.representativePositions.length===3));
});
test('identity, review and old barrier fields are never read',()=>{
  const f=frames();for(const row of f){for(const key of ['trackId','targetDancerId','identityConfidence','needsReview','barrier'])
    Object.defineProperty(row,key,{get(){throw Error('Forbidden identity/barrier input');}});}
  assert.equal(analyzeAnonymous(f,options).framesWithExactlyK,11);
});
test('moving geometry changes temporal spread independently of identity permutation',()=>{
  const f=frames();for(let i=0;i<f.length;i++)f[i].positions.forEach(p=>p.x+=i*.01);
  assert.ok(analyzeAnonymous(f,options).windows.some((w:any)=>w.spread>.04));
});
