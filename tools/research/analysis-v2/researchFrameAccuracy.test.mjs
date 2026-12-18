import test from 'node:test';
import assert from 'node:assert/strict';
import {scoreFrameAccuracy} from './researchFrameAccuracy.ts';
test('all source frames counted; overlapping predicted intervals counted once',()=>{
  const r=scoreFrameAccuracy([0,1,2,3,4],[{start:0,end:2},{start:1,end:3}],[{start:1,end:2}]);
  assert.deepEqual(r.confusion,{trueStatic:2,falseStatic:2,falseTransition:0,trueTransition:1});
  assert.equal(r.accuracy,.6);assert.equal(r.stableRecall,1);assert.equal(r.transitionRecall,1/3);
});
test('source PTS rounding tolerance, no-boundary all-static video, no edge exclusion',()=>{
  const r=scoreFrameAccuracy([0,1/3,2/3],[{start:0,end:2/3}],[{start:0,end:.666667}]);
  assert.equal(r.accuracy,1);assert.equal(r.transitionRecall,null);assert.equal(r.totalFrames,3);
  assert.equal(scoreFrameAccuracy([0,1],[],[{start:0,end:1}]).accuracy,0);
});
