import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeGraph } from './funnel-graph.ts';

const vector = index => Array.from({ length: 512 }, (_, i) => i === index ? 1 : 0);
function detection(index = 0, ankles = true, x = 0) {
  return { detectionIndex: index, bbox: { x1: x, y1: 0, x2: x + 20, y2: 100 }, confidence: .9,
    keypoints: [5, 6, 11, 12, ...(ankles ? [15, 16] : [])].map(index => ({ index, x: x + 10, y: index * 4, score: .9 })),
    embedding: vector(0), quality: { usable: true, mixed: false, reasons: [] } };
}
const frame = (frameIndex, timestamp, detections) => ({ frameIndex, timestamp, sourcePTS: frameIndex,
  sourceTimestamp: timestamp, frameSHA256: 'a'.repeat(64), detections });
const input = frames => ({ frames, seeds: [{ roleId: 1, frameIndex: 0, detectionIndex: 0 }], gate: { tau: .8, delta: .1 } });
const output = (trustedEdges = [], tracklets = [], frames = []) => ({ trustedEdges, tracklets, frames,
  galleries: [], gate: { tau: .8, delta: .1 } });

test('ankle-only rejection is counted without inventing an observed assignment', () => {
  const data = input([frame(0, 0, [detection()]), frame(1, .1, [detection(0, false)])]);
  const result = analyzeGraph(data, output([], [], [{ frameIndex: 1, assignments: [
    { roleId: 1, detectionIndex: null, state: 'unknown', reason: 'no-path' }] }]));
  assert.equal(result.usability.usableCount, 1);
  assert.equal(result.usability.onlyMissingTrustedAnkleCount, 1);
  assert.equal(result.graph.noObservedAssignmentSlots, 1);
  assert.equal(result.graph.assignments[0].observationAttribution, 'unknown-unattributable');
});

test('pose counterfactual requires original-edge parity and keeps raw-candidate competition', () => {
  const data = input([frame(0, 0, [detection()]), frame(1, .1, [detection(0, false)])]);
  const result = analyzeGraph(data, output());
  assert.equal(result.ankleCounterfactual.baselinePoseEdgeParity, true);
  assert.equal(result.ankleCounterfactual.addedPoseEdges.length, 1);
  assert.equal(result.ankleCounterfactual.noIncomingNodeCountReduction, 1);
  const competing = structuredClone(data);
  competing.frames[1].detections.push(detection(1, false, 1));
  assert.equal(analyzeGraph(competing, output()).ankleCounterfactual.addedPoseEdges.length, 0);
  assert.equal(analyzeGraph(data, output([{ from: '0:0', to: '1:0', proofKind: 'unique-trusted-pose-transport' }]))
    .ankleCounterfactual.addedPoseEdges, null);
});

test('actual conflict reasons, states and per-node incoming edges are preserved', () => {
  const data = input([frame(0, 0, [detection()]), frame(1, .1, [detection()])]);
  const actual = output([{ from: '0:0', to: '1:0', proofKind: 'unique-trusted-pose-transport' }],
    [{ id: 'component-1', roleId: null, rootRoleIds: [1, 2], conflicts: ['multiple-immutable-role-roots'],
      members: [{ frameIndex: 0, detectionIndex: 0, timestamp: 0 }, { frameIndex: 1, detectionIndex: 0, timestamp: .1 }] }],
    [{ frameIndex: 0, assignments: [{ roleId: 1, detectionIndex: null, state: 'unknown', reason: 'no-path' }] }]);
  const result = analyzeGraph(data, actual);
  assert.equal(result.graph.components.conflictHistogram['multiple-immutable-role-roots'], 1);
  assert.equal(result.graph.nodes.find(n => n.observation === '1:0').incomingCount, 1);
  assert.equal(result.graph.unknownReasonHistogram['no-path'], 1);
  assert.equal(result.graph.assignments[0].state, 'unknown');
});

test('long-distance seed cosine uses observed vectors, not gallery size or configured thresholds', () => {
  const late = detection(); late.embedding = vector(1);
  const data = input([frame(0, 0, [detection()]), frame(1, 1, [late])]);
  const actual = output([], [{ id: 'component-1', roleId: 1, rootRoleIds: [1], conflicts: [], members: [
    { frameIndex: 0, detectionIndex: 0, timestamp: 0 }, { frameIndex: 1, detectionIndex: 0, timestamp: 1 }] }]);
  const result = analyzeGraph(data, actual, { contexts: [], acceptedAncestors: [] });
  assert.equal(result.calibration.seedComponentCosines[0].distribution.count, 1);
  assert.equal(result.calibration.seedComponentCosines[0].distribution.median, 0);
  assert.equal(result.calibration.seedComponentCosines[0].belowRoleTauCount, 1);
  assert.equal(result.graph.contextRoots.contextCount, 0);
  assert.equal(result.ankleCounterfactual.addedPoseEdges.length, 0);
  assert.deepEqual(data.frames[1].detections[0].embedding, vector(1));
});
