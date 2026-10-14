import assert from 'node:assert/strict';
import test from 'node:test';
import {selectionDiagnostic} from './selection-diagnostics.ts';
const detection=(index=0,confidence=.9,bbox={x1:0,y1:0,x2:10,y2:10})=>({detectionIndex:index,confidence,bbox,
  keypoints:[5,6,11,12].map(index=>({index,x:5,y:5,score:.9}))});
const frames=(rows:any[])=>[{frameIndex:0,timestamp:0,imageSize:{width:100,height:100},detections:rows}];
const setup=(own:number|null=0)=>({proxyPoint:{x:5,y:5},firstFrameOwnDetectionIndex:own,firstFrameCoveringOtherPersonIndexes:[],
  earliestDistinctTargetCandidate:own===null?null:{frameIndex:0,detectionIndex:own}});
const config={reliableDetectionConfidence:.35,trustedKeypointScore:.5,minimumTorsoPoints:3,maximumSeconds:2};
test('normal setup point has a reliable observed detection',()=>assert.equal(selectionDiagnostic(frames([detection()]),setup(),config).classification,'no-miss'));
test('missing own detection is not disguised as a threshold issue',()=>assert.equal(selectionDiagnostic(frames([]),setup(null),config).classification,'a'));
test('low-score own detection is classified separately',()=>assert.equal(selectionDiagnostic(frames([detection(0,.2)]),
  {...setup(),earliestDistinctTargetCandidate:null},config).classification,'b'));
test('overlapping detection boxes flag point-match ambiguity',()=>assert.equal(selectionDiagnostic(frames([detection(),detection(1)]),setup(),config).classification,'c'));
test('bystander coverage does not become target detection',()=>{
  const d=selectionDiagnostic(frames([detection(1)]),setup(null),config);
  assert.equal(d.classification,'a');assert.equal(d.pointOverlapRisk,true);
  assert.equal(d.earliestDistinctReliableCandidate,null);
});
