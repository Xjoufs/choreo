import test from 'node:test';
import assert from 'node:assert/strict';
import { detectionFunnel, largestLosses } from './funnel.ts';

const d = (index: number, x: number) => ({ detectionIndex: index, bbox: {x1:x,y1:0,x2:x+10,y2:20}, source:'observed' });
const input = (frames: any[]) => ({ frames, seeds:[{roleId:1,frameIndex:0,detectionIndex:0}] });
test('normal: per-frame counts and an exact static seed neighbourhood', () => {
  const value = detectionFunnel(input([{frameIndex:0,timestamp:0,detections:[d(0,0)]}]));
  assert.equal(value.rawDetectionCount,1); assert.equal(value.nearSelectedCount,1);
});
test('missing detections are recorded, not interpolated', () => {
  const value = detectionFunnel(input([{frameIndex:0,timestamp:0,detections:[d(0,0)]},
    {frameIndex:1,timestamp:.1,detections:[]}]));
  assert.equal(value.frames[1].rawDetectionCount,0);
});
test('overlapping boxes count raw observations rather than claiming identities', () => {
  const value = detectionFunnel(input([{frameIndex:0,timestamp:0,detections:[d(0,0),d(1,0)]}]));
  assert.equal(value.nearSelectedCount,2); assert.equal(value.identityCorrectnessVerified,false);
});
test('bystander box outside seed neighbourhood is not a selected observation', () => {
  const value = detectionFunnel(input([{frameIndex:0,timestamp:0,detections:[d(0,0),d(1,40)]}]));
  assert.equal(value.rawDetectionCount,2); assert.equal(value.nearSelectedCount,1);
  assert.deepEqual(largestLosses([{stage:'a',lost:2,denominator:4},{stage:'b',lost:3,denominator:5}]).map(x=>x.stage),['b','a']);
});
