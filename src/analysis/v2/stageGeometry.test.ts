import assert from 'node:assert/strict';
import test from 'node:test';
import {framePositions} from './stageGeometry.ts';
const d=(x:number,y:number,index=0)=>({detectionIndex:index,confidence:.2,position:{x,y,source:'observed',confidence:.8,method:'ankles'}});
const frame=(detections:any[])=>({frameIndex:0,timestamp:0,sourcePTS:null,sourceTimeScale:null,frameSHA256:'',imageSize:{width:100,height:100},detections});
const setup={stageCorners:[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}],roiPolygon:[{x:0,y:0},{x:60,y:0},{x:60,y:100},{x:0,y:100}]};
test('normal corner projection and normalized preview keep sources explicit',()=>{
  const p=framePositions(frame([d(50,50)]),setup);
  assert.ok(Math.abs(p.positions[0].x-.5)<1e-10);
  assert.equal(p.coordinates,'rectified-unit-square-not-meters');
  assert.equal(framePositions(frame([d(50,50)])).coordinates,'image-normalized-perspective-uncorrected');
  assert.equal(p.positions[0].source,'observed');
});
test('missing detection frame has no synthetic positions',()=>assert.deepEqual(framePositions(frame([])).positions,[]));
test('overlapping genuine observations are not merged into an invented dancer',()=>{
  assert.equal(framePositions(frame([d(50,50,0),d(50,50,1)])).positions.length,2);
});
test('bystanders outside supplied ROI are excluded geometrically, including boundary',()=>{
  const p=framePositions(frame([d(30,50,0),d(80,50,1),d(60,50,2)]),setup);
  assert.equal(p.positions.length,2);assert.equal(p.excludedByROI,1);
});
test('invalid or self-crossing corners fail rather than silently project',()=>{
  assert.throws(()=>framePositions(frame([d(20,20)]),{stageCorners:[{x:0,y:0},{x:100,y:100},{x:100,y:0},{x:0,y:100}]}));
});
