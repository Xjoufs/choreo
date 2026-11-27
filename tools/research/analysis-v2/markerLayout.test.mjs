import test from 'node:test';
import assert from 'node:assert/strict';
import {extractMarkerLayout,evaluateMarkerLayout,matchMarkerPoints} from './markerLayout.ts';
import {matchLayout} from './globalSegmentation.ts';

const detection=(i,x,y=100,height=100,score=.9)=>({detectionIndex:i,confidence:score,
  bbox:{x1:x-10,x2:x+10,y1:y-height,y2:y},
  keypoints:[{index:15,x:x-3,y:y-30,score:.9},{index:16,x,y,score:.9}]});
const frame=(t,ds,index=Math.round(t*100))=>({timestamp:t,frameIndex:index,imageSize:{width:2000,height:1200},detections:ds});
const roi={roiPolygon:[{x:0,y:0},{x:1000,y:0},{x:1000,y:200},{x:0,y:200}]};
const run=(fs,K=2,t=.5,w=1,setup=roi)=>extractMarkerLayout(fs,K,setup,t,w);
test('local Hungarian preserves frozen matching for rectangular arrays and deterministic ties',()=>{
  for(let n=0;n<=8;n++)for(let m=0;m<=8;m++){
    const ref=Array.from({length:n},(_,i)=>({x:(i*97)%61,y:(i*31)%53,boxHeight:10+i}));
    const pts=Array.from({length:m},(_,i)=>({x:(i*47)%71,y:(i*13)%59,boxHeight:15+i}));
    assert.deepEqual(matchMarkerPoints(ref,pts),matchLayout(ref,pts));
  }
});
test('support ankle uses lower trusted foot; low scores fall back explicitly',()=>{
  const d=detection(0,50);d.keypoints[1].score=.29;
  const p=run([frame(.5,[d])],1).positions[0];assert.equal(p.y,70);
  assert.equal(p.groundPointSourceCounts['support-ankle-15'],1);
  d.keypoints[0].score=.29;
  const q=run([frame(.5,[d])],1).positions[0];assert.equal(q.y,100);
  assert.equal(q.groundPointSourceCounts['bbox-bottom-inference'],1);
});
test('maximum-count seed retains all slots until support ranking, extras not deleted',()=>{
  const result=run([frame(0,[detection(0,900),detection(1,100),detection(2,300)]),
    frame(.5,[detection(5,102),detection(6,302)]),frame(1,[detection(2,98),detection(7,298)])]);
  assert.deepEqual(result.positions.map(p=>p.x),[100,300]);
  assert.equal(result.possibleBystanders.length,1);assert.equal(result.possibleBystanders[0].x,900);
  assert.equal(result.initialFrameIndex,0);assert.equal(result.iterations,2);
});
test('ROI is whole-window slot median with 0.5 height margin, not per-frame dropping',()=>{
  const result=run([frame(0,[detection(0,50,100)]),frame(.5,[detection(0,50,400)]),frame(1,[detection(0,50,100)])],1);
  assert.equal(result.positions[0].supportFrameCount,3);assert.equal(result.roiExcludedDetectionCount,0);
  assert.equal(result.positions[0].supportFrameRatio,1);
  const edge=run([frame(.5,[detection(0,-50),detection(1,-50.001)])],2);
  assert.equal(edge.positions.length,1);assert.equal(edge.roiExcludedDetectionCount,1);
});
test('empty frames count in coverage and fewer than K never create placeholders',()=>{
  const r=run([frame(0,[]),frame(.5,[detection(0,100)]),frame(1,[])],3);
  assert.equal(r.positions.length,1);assert.equal(r.missingPeople,2);assert.equal(r.requiresReview,true);
  assert.equal(r.positions[0].supportFrameRatio,1/3);
  const empty=run([frame(.5,[])],3);assert.equal(empty.positions.length,0);assert.equal(empty.missingPeople,3);
});
test('width is total width; inclusivity, partial and empty windows are explicit',()=>{
  const fs=[frame(0,[detection(0,100)]),frame(.25,[detection(0,100)]),frame(.5,[detection(0,100)]),frame(.75,[detection(0,100)]),frame(1,[detection(0,100)])];
  assert.deepEqual([.5,1,1.5].map(w=>run(fs,1,.5,w).frameCount),[3,5,5]);
  assert.equal(run(fs,1,0,1).partialWindow,true);
  assert.equal(run(fs,1,3,1).frameCount,0);
});
test('median resists an outlier, dispersion uses per-sample bbox height',()=>{
  const r=run([frame(0,[detection(0,100)]),frame(.5,[detection(0,110)]),frame(1,[detection(0,200)])],1);
  assert.equal(r.positions[0].x,110);assert.ok(Math.abs(r.positions[0].dispersionBoxHeight-.58)<1e-10);
});
test('anonymous pipeline does not read identity, embeddings, old ground positions or stage mapping',()=>{
  const d=detection(0,50);for(const key of ['trackId','targetDancerId','embedding','position'])Object.defineProperty(d,key,{get(){throw Error(key);}});
  const setup={...roi};Object.defineProperty(setup,'stageCorners',{get(){throw Error('projection');}});
  assert.equal(run([frame(.5,[d])],1,.5,1,setup).positions[0].x,50);
});
test('input is not mutated; frame and detection permutations have deterministic geometry',()=>{
  const fs=[frame(0,[detection(5,300),detection(2,100)]),frame(1,[detection(2,101),detection(5,301)])];
  const before=JSON.stringify(fs);const r=run(fs);assert.equal(JSON.stringify(fs),before);
  const swapped=run(fs.map(f=>({...f,detections:[...f.detections].reverse()})));
  assert.deepEqual(r,swapped);
});
test('invalid K, times, bbox and ROI fail explicitly',()=>{
  const fs=[frame(0,[detection(0,100)])];assert.throws(()=>run(fs,0));assert.throws(()=>run(fs,1,NaN));
  assert.throws(()=>run(fs,1,0,0));assert.throws(()=>run([fs[0],fs[0]],1));
  assert.throws(()=>run(fs,1,0,1,{roiPolygon:[]}));
  const d=detection(0,100);d.bbox.y1=d.bbox.y2;assert.throws(()=>run([frame(0,[d])],1));
});
const truth=(points,K=points.length)=>({confirmed:true,source:'user-clicked',expectedPeople:K,
  imageSize:{width:2000,height:1200},normalizationHeight:100,
  points:points.map(p=>p?{status:'visible',x:p[0],y:p[1],reason:''}:{status:'invisible',x:null,y:null,reason:'occluded'})});
test('evaluation Hungarian is anonymous and reports literal mean/max normalized error',()=>{
  const t=truth([[300,100],[100,100]]);const r=evaluateMarkerLayout([{x:110,y:100},{x:320,y:100}],t);
  assert.ok(Math.abs(r.meanErrorBoxHeight-.15)<1e-9);assert.equal(r.maxErrorBoxHeight,.2);
  assert.equal(r.missingPeople,0);assert.equal(r.extraPeople,0);
});
test('unconfirmed annotations never score; invisibility is not a fabricated coordinate',()=>{
  const t=truth([[100,100],null]);t.confirmed=false;assert.equal(evaluateMarkerLayout([],t).status,'pending-annotation');
  t.confirmed=true;const r=evaluateMarkerLayout([{x:100,y:100},{x:300,y:100}],t);
  assert.equal(r.meanErrorBoxHeight,0);assert.equal(r.extraPeople,null);assert.equal(r.knownExcessAboveK,0);
  assert.equal(r.unassignedCouldBeInvisible,1);
});
test('count errors do not depend on a tuned distance gate; all invisible has null errors',()=>{
  assert.equal(evaluateMarkerLayout([],truth([[100,100],[200,100]])).missingPeople,2);
  assert.equal(evaluateMarkerLayout([{x:1,y:1},{x:2,y:2}],truth([[100,100]])).extraPeople,1);
  assert.equal(evaluateMarkerLayout([{x:1,y:1}],truth([null])).meanErrorBoxHeight,null);
});
