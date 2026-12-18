import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareLocalSlotInput} from './localSlotInput.ts';

const corners=[{x:0,y:0},{x:200,y:0},{x:200,y:100},{x:0,y:100}];
const detection=(x:number,y:number,index=0)=>({detectionIndex:index,bbox:{x1:x-5,y1:y-20,x2:x+5,y2:y},
  position:{x,y,source:'observed',confidence:.8}});
const frame=(detections:any[])=>({frameIndex:0,timestamp:0,imageSize:{width:200,height:100},detections});

test('unknown aspect keeps pixel geometry and bbox-height units, with corners used only as ROI',()=>{
  const result=prepareLocalSlotInput([frame([detection(100,50)])] as any,{stageCorners:corners});
  assert.equal(result.unit,'bbox-height');
  assert.equal(result.perspectiveStatus,'uncorrected-roi-only');
  assert.deepEqual([result.motionFrames[0].points[0].x,result.motionFrames[0].points[0].y],[100,50]);
});
test('known aspect transforms both axes into stage-width units, not a unit square',()=>{
  const result=prepareLocalSlotInput([frame([detection(100,50)])] as any,{stageCorners:corners,stageDepthToWidth:.4});
  assert.equal(result.unit,'stage-width');
  assert.ok(Math.abs(result.motionFrames[0].points[0].x-.5)<1e-10);
  assert.ok(Math.abs(result.motionFrames[0].points[0].y-.2)<1e-10);
});
test('missing observations do not become predicted slots',()=>{
  assert.deepEqual(prepareLocalSlotInput([frame([])] as any,null).motionFrames[0].points,[]);
});
test('overlapping detections remain two independent motion points without identity reads',()=>{
  const a=detection(50,50,0),b=detection(50,50,1);
  for(const point of [a,b])for(const key of ['trackId','targetDancerId','identityConfidence','needsReview','embedding'])
    Object.defineProperty(point,key,{get(){throw Error('Forbidden field accessed');}});
  const points=prepareLocalSlotInput([frame([a,b])] as any,null).motionFrames[0].points;
  assert.equal(points.length,2);assert.equal(points[0].source,'observed');
});
test('bystanders removed by ROI before connection even when aspect is unknown',()=>{
  const result=prepareLocalSlotInput([frame([detection(50,50),detection(250,50,1)])] as any,{stageCorners:corners});
  assert.equal(result.motionFrames[0].points.length,1);assert.equal(result.motionFrames[0].excludedByROI,1);
});
test('invalid declared aspects fail rather than silently assuming a square',()=>{
  for(const ratio of [0,-1,NaN,Infinity,null,'0.4'])
    assert.throws(()=>prepareLocalSlotInput([frame([])] as any,{stageCorners:corners,stageDepthToWidth:ratio} as any),/stageDepthToWidth/);
});
