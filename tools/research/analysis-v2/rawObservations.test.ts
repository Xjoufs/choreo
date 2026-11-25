import assert from 'node:assert/strict';
import test from 'node:test';
import { convertRawObservations } from './rawObservations.ts';

const detection = (index = 0, x = 0, source = 'ankles') => ({ detectionIndex:index,
  bbox:{x1:x,y1:0,x2:x+10,y2:20}, confidence:.2,
  keypoints:[{index:15,x:x+4,y:19,score:.8}], footPoint:{x:x+4,y:19},
  footPointSource:source, footPointConfidence:source==='ankles'?.8:0,
  embedding:[1,...Array(511).fill(0)], embeddingProvenance:{origin:'reused-exact-detection'},
  quality:{usable:false,mixed:true,reasons:['unclean-crop']} });
const input = (rows:any[]) => ({ caseId:'case',sourcePath:'video.mp4',sourceSHA256:'a'.repeat(64),
  frames:[{frameIndex:0,timestamp:0,imageSize:{width:100,height:100},frameSHA256:'b'.repeat(64),detections:rows}] });

test('normal raw contract includes observed detections and all embeddings without identity fields', () => {
  const row:any = detection();
  for (const key of ['trackId','targetDancerId','identityConfidence','needsReview'])
    Object.defineProperty(row,key,{get(){throw new Error('Forbidden identity access');}});
  const raw=convertRawObservations(input([row]));
  assert.equal(raw.schema,'choreo-raw-observations-v1');
  assert.equal(raw.frames[0].detections[0].source,'observed');
  assert.equal(raw.frames[0].detections[0].embedding.length,512);
  assert.equal(raw.frames[0].detections[0].position.source,'observed');
  assert.equal(raw.frames[0].detections[0].confidence,.2);
});
test('missing detections remain empty, never interpolated or seed-blocked', () => {
  assert.deepEqual(convertRawObservations(input([])).frames[0].detections,[]);
});
test('overlapping people and low quality retain separate genuine embeddings', () => {
  const raw=convertRawObservations(input([detection(0),detection(1,2,'bbox')]));
  assert.equal(raw.frames[0].detections.length,2);
  assert.equal(raw.frames[0].detections[1].position.source,'predicted');
});
test('bystanders retained as raw observations, not automatically enrolled', () => {
  assert.equal(convertRawObservations(input([detection(0),detection(1,80)])).frames[0].detections.length,2);
});
test('missing or invalid embeddings fail the contract', () => {
  for (const vector of [null,Array(512).fill(0),[NaN,...Array(511).fill(0)]])
    assert.throws(()=>convertRawObservations(input([{...detection(),embedding:vector}])));
});
