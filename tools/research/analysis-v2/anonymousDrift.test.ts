import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeAnonymousDrift } from './anonymousDrift.ts';
import type { AnonymousDriftOptions } from './anonymousDrift.ts';
import { analyzeLocalSlotSpread } from './localSlotSpread.ts';
import type { MotionFrame, MotionPoint, MotionSlot, SlotSample } from './localSlotSpread.ts';

const options: AnonymousDriftOptions = {
  expectedPeople: 2, distancesSeconds: [.5, .75, 1],
  minimumSlotSamples: 2, minimumSlotCoverage: .5, allowedMissingSlots: 1,
};
const point = (x: number, observationIndex = 0, boxHeight = 1): MotionPoint =>
  ({ x, y: 0, boxHeight, observationIndex, source: 'ankles', confidence: .8 });
const frames = (rows: MotionPoint[][], step = .25): MotionFrame[] =>
  rows.map((points, frameIndex) => ({ frameIndex, timestamp: frameIndex * step, points }));
const slot = (slotId: number, entries: [number, number, number?, string?][]): MotionSlot => ({
  slotId,
  samples: entries.map(([frameIndex, x, boxHeight = 1, source = 'ankles']) => ({
    ...point(x, slotId, boxHeight), source, frameIndex, timestamp: frameIndex * .25,
  })),
});
const runSlots = (slots: MotionSlot[], overrides: Partial<AnonymousDriftOptions> = {}) => {
  const input = frames(Array.from({ length: 5 }, (_, frameIndex) =>
    slots.flatMap(row => row.samples.filter(sample => sample.frameIndex === frameIndex))));
  return analyzeAnonymousDrift(input, slots, { ...options, distancesSeconds: [.5], ...overrides }).series[0].windows[2];
};
const run = (rows: MotionPoint[][], overrides: Partial<AnonymousDriftOptions> = {}) => {
  const input = frames(rows);
  const local = analyzeLocalSlotSpread(input, {
    expectedPeople: 2, unit: 'bbox-height', linkMaxDistance: 1000,
    windowsSeconds: [.5], minimumDurationsSeconds: [.5], candidateThresholds: [.1],
    minimumSlotSamples: 2, minimumSlotCoverage: .5, allowedMissingSlots: 1,
  });
  return analyzeAnonymousDrift(input, local.slots, { ...options, ...overrides });
};

test('stationary input has zero drift and full-window eligibility for all three distances', () => {
  const result = run(Array.from({ length: 13 }, () => [point(0), point(2, 1)]));
  assert.deepEqual(result.series.map(row => row.distanceSeconds), [.5, .75, 1]);
  for (const series of result.series) {
    assert.equal(series.windows.length, 13);
    const center = series.windows[6];
    assert.equal(center.drift, 0);
    assert.equal(center.selectedPairCount, 2);
    assert.equal(center.eligibleForSegments, true);
    assert.equal(center.weak, false);
    assert.equal(center.partialWindow, false);
    assert.equal(series.windows[0].partialWindow, true);
    assert.equal(series.windows[0].eligibleForSegments, false);
    assert.equal(series.windows[12].eligibleForSegments, false);
  }
});

test('linear translation compares inclusive side medians, in bbox-height units', () => {
  const result = run(Array.from({ length: 9 }, (_, index) => [point(index * .5, 0, .5)]), {
    expectedPeople: 1, distancesSeconds: [.5],
  });
  const window = result.series[0].windows[4];
  assert.deepEqual(window.left.slots[0].medianPosition, { x: 1.5, y: 0, source: 'predicted' });
  assert.deepEqual(window.right.slots[0].medianPosition, { x: 2.5, y: 0, source: 'predicted' });
  assert.equal(window.left.frameCount, 3);
  assert.equal(window.right.frameCount, 3);
  assert.equal(window.drift, 2);
});

test('large translations are matched without a displacement gate', () => {
  const window = runSlots([
    slot(0, [[0, 0], [1, 0], [2, 0]]),
    slot(1, [[3, 1000], [4, 1000]]),
  ], { expectedPeople: 1 });
  assert.equal(window.selectedPairCount, 1);
  assert.equal(window.drift, 1000);
  assert.equal(window.eligibleForSegments, true);
});

test('K minus one matched pairs are eligible but weak; two missing pairs are not eligible', () => {
  const rows = Array.from({ length: 9 }, () => [point(0), point(2, 1)]);
  const tolerated = run(rows, { expectedPeople: 3 }).series[0].windows[4];
  assert.equal(tolerated.selectedPairCount, 2);
  assert.equal(tolerated.eligibleForSegments, true);
  assert.equal(tolerated.weak, true);
  assert.equal(run(rows, { expectedPeople: 4 }).series[0].windows[4].eligibleForSegments, false);
});

test('missing detections remain in coverage denominators and no one-sample pair is allowed', () => {
  const window = runSlots([
    slot(0, [[0, 0], [1, 0]]), slot(1, [[3, 0], [4, 0]]),
    slot(2, [[2, 20]]),
  ], { expectedPeople: 1 });
  assert.equal(window.left.frameCount, 3);
  assert.equal(window.right.frameCount, 3);
  assert.equal(window.left.slots[0].coverage, 2 / 3);
  assert.equal(window.left.slots.find(row => row.slotId === 2)!.qualifiedForMatching, false);
  assert.equal(window.right.slots.find(row => row.slotId === 2)!.qualifiedForMatching, false);
  assert.equal(window.selectedPairCount, 1);
  assert.equal(window.weak, true);
  assert.equal(window.drift, 0);
  assert.equal(window.eligibleForSegments, true);
});

test('a single sample on either side cannot produce a finite drift', () => {
  const window = runSlots([slot(0, [[0, 0], [1, 0]]), slot(1, [[4, 0]])], { expectedPeople: 1 });
  assert.equal(window.drift, null);
  assert.equal(window.selectedPairCount, 0);
  assert.equal(window.eligibleForSegments, false);
  assert.equal(window.unmatchedLeftCount, 1);
  assert.equal(window.unmatchedRightCount, 0);
});

test('anonymous matching ignores reversed slot continuity and source identity fields', () => {
  const slots = [
    slot(0, [[0, 0], [1, 0], [2, 0], [3, 10], [4, 10]]),
    slot(1, [[0, 10], [1, 10], [2, 10], [3, 0], [4, 0]]),
  ];
  for (const row of slots) for (const sample of row.samples) {
    for (const key of ['trackId', 'dancerId', 'nativeTrackId', 'identity']) {
      Object.defineProperty(sample, key, { get() { throw new Error(`Identity field read: ${key}`); } });
    }
  }
  const window = runSlots(slots);
  assert.equal(window.drift, 0);
  assert.deepEqual(window.pairs.map(pair => [pair.leftSlotId, pair.rightSlotId]), [[0, 1], [1, 0]]);
});

test('coincident overlapping positions still maximize assignment cardinality', () => {
  const window = runSlots([
    slot(0, [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]),
    slot(1, [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]),
  ]);
  assert.equal(window.pairs.length, 2);
  assert.equal(window.selectedPairCount, 2);
  assert.equal(window.drift, 0);
  assert.equal(window.unmatchedLeftCount, 0);
  assert.equal(window.unmatchedRightCount, 0);
  assert.deepEqual(window.pairs.map(pair => [pair.leftSlotId, pair.rightSlotId]), [[0, 0], [1, 1]]);
});

test('all qualified slots are matched before top-K ranking, including a bystander', () => {
  const window = runSlots([
    slot(0, [[0, 0], [1, 0], [2, 0]]),
    slot(1, [[0, .2], [1, .2]]),
    slot(2, [[2, .1], [3, .1], [4, .1]]),
    slot(3, [[3, -1], [4, -1]]),
  ], { expectedPeople: 1 });
  assert.equal(window.pairs.length, 2);
  assert.deepEqual(window.pairs.map(pair => [pair.leftSlotId, pair.rightSlotId]), [[0, 3], [1, 2]]);
  assert.deepEqual(window.pairs.filter(pair => pair.selected).map(pair => [pair.leftSlotId, pair.rightSlotId]), [[0, 3]]);
  assert.equal(window.drift, 1);
  assert.equal(window.unmatchedLeftCount, 0);
  assert.equal(window.unmatchedRightCount, 0);
});

test('joint coverage outranks displacement and deterministic IDs break equal coverage ties', () => {
  const window = runSlots([
    slot(9, [[0, 100], [1, 100], [2, 100], [3, 110], [4, 110]]),
    slot(0, [[0, 0], [1, 0], [3, 0], [4, 0]]),
  ], { expectedPeople: 1 });
  assert.equal(window.drift, 10);
  assert.equal(window.pairs.find(pair => pair.selected)!.leftSlotId, 9);
  assert.deepEqual(runSlots([
    slot(4, [[0, 10], [1, 10], [3, 10], [4, 10]]),
    slot(1, [[0, 0], [1, 0], [3, 0], [4, 0]]),
  ], { expectedPeople: 1 }).pairs.filter(pair => pair.selected).map(pair => pair.leftSlotId), [1]);
});

test('minimum side sample count breaks a joint-coverage tie before slot IDs', () => {
  const timestamps = [0, .25, .5, .6, .7, .8, .9, 1];
  const input: MotionFrame[] = timestamps.map((timestamp, frameIndex) => ({ timestamp, frameIndex, points: [] }));
  const slots = [
    { slotId: 0, samples: [0, 1, 3, 4, 5].map(frameIndex => ({ ...point(0), frameIndex, timestamp: timestamps[frameIndex] })) },
    { slotId: 1, samples: [0, 1, 2, 3, 4].map(frameIndex => ({ ...point(10, 1), frameIndex, timestamp: timestamps[frameIndex] })) },
  ];
  const window = analyzeAnonymousDrift(input, slots, { ...options, distancesSeconds: [.5], expectedPeople: 1 })
    .series[0].windows[2];
  assert.deepEqual(window.pairs.map(pair => [pair.minimumCoverage, pair.minimumSampleCount]), [[.5, 2], [.5, 3]]);
  assert.deepEqual(window.pairs.filter(pair => pair.selected).map(pair => pair.leftSlotId), [1]);
});

test('window drift is the maximum selected pair distance, not its mean or median', () => {
  const window = runSlots([
    slot(0, [[0, 0], [1, 0], [2, 0], [3, .25], [4, .25]]),
    slot(1, [[0, 10], [1, 10], [2, 10], [3, 10.75], [4, 10.75]]),
  ]);
  assert.deepEqual(window.pairs.map(pair => pair.normalizedDistance), [.25, .75]);
  assert.equal(window.drift, .75);
});

test('rectangular matching exposes unmatched qualified slots, not unselected top-K pairs', () => {
  const slots = [
    slot(0, [[0, 0], [1, 0]]), slot(1, [[0, 10], [1, 10]]), slot(2, [[0, 100], [1, 100]]),
    slot(3, [[3, 0], [4, 0]]), slot(4, [[3, 10], [4, 10]]),
  ];
  const forward = runSlots(slots, { expectedPeople: 1 });
  assert.equal(forward.pairs.length, 2);
  assert.equal(forward.selectedPairCount, 1);
  assert.equal(forward.unmatchedLeftCount, 1);
  assert.equal(forward.unmatchedRightCount, 0);
  const reversed = slots.map(row => ({ slotId: row.slotId, samples: row.samples.map(sample => ({
    ...sample, frameIndex: 4 - sample.frameIndex, timestamp: 1 - sample.timestamp,
  })).reverse() }));
  const backward = runSlots(reversed, { expectedPeople: 1 });
  assert.equal(backward.unmatchedLeftCount, 0);
  assert.equal(backward.unmatchedRightCount, 1);
});

test('pair normalization uses pooled side sample heights while preserving source counts', () => {
  const window = runSlots([slot(0, [
    [0, 0, 1, 'ankles'], [1, 0, 1, 'hips'], [2, 0, 10, 'predicted'],
    [3, 10, 10, 'bboxBottom'], [4, 10, 10, 'bboxBottom'],
  ])], { expectedPeople: 1 });
  assert.equal(window.left.slots[0].normalizationHeight, 1);
  assert.equal(window.right.slots[0].normalizationHeight, 10);
  assert.equal(window.pairs[0].normalizationHeight, 10);
  assert.equal(window.drift, 1);
  assert.deepEqual(window.left.slots[0].sourceCounts, { ankles: 1, hips: 1, predicted: 1 });
  assert.deepEqual(window.right.slots[0].sourceCounts, { bboxBottom: 2, predicted: 1 });
  assert.equal(window.left.slots[0].medianPosition.source, 'predicted');
  assert.equal(window.right.slots[0].medianPosition.source, 'predicted');
});

test('coverage threshold is inclusive and uses every sampled frame, including empty frames', () => {
  const input = frames([[], [], [], [], [], [], []]);
  const slots = [slot(0, [[0, 0], [1, 0]]), slot(1, [[5, 0], [6, 0]])];
  const window = analyzeAnonymousDrift(input, slots, { ...options, expectedPeople: 1, distancesSeconds: [.75] })
    .series[0].windows[3];
  assert.equal(window.left.frameCount, 4);
  assert.equal(window.right.frameCount, 4);
  assert.equal(window.left.slots[0].coverage, .5);
  assert.equal(window.eligibleForSegments, true);
  const rejected = analyzeAnonymousDrift(input, slots, { ...options, expectedPeople: 1,
    distancesSeconds: [.75], minimumSlotCoverage: .51 }).series[0].windows[3];
  assert.equal(rejected.selectedPairCount, 0);
});

test('empty input returns explicit empty series without inventing windows', () => {
  assert.deepEqual(analyzeAnonymousDrift([], [], options), {
    series: [.5, .75, 1].map(distanceSeconds => ({ distanceSeconds, windows: [] })),
  });
});

test('invalid explicit policies and nonpositive bbox scales are rejected', () => {
  for (const overrides of [
    { expectedPeople: 0 }, { minimumSlotSamples: 1 }, { minimumSlotCoverage: .49 },
    { distancesSeconds: [0] }, { distancesSeconds: [] }, { allowedMissingSlots: -1 },
  ]) assert.throws(() => analyzeAnonymousDrift([], [], { ...options, ...overrides }));
  const bad: SlotSample = { ...point(0, 0, 0), frameIndex: 0, timestamp: 0 };
  assert.throws(() => analyzeAnonymousDrift(frames([[bad]]), [{ slotId: 0, samples: [bad] }], options));
});
