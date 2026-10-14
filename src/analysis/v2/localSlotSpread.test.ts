import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeLocalSlotSpread } from './localSlotSpread.ts';
import type { LocalSlotSpreadOptions, MotionFrame, MotionPoint } from './localSlotSpread.ts';

const options: LocalSlotSpreadOptions = {
  expectedPeople: 2, unit: 'stage-width', linkMaxDistance: 3,
  windowsSeconds: [0.5, 0.75, 1], minimumDurationsSeconds: [0.5, 0.75, 1],
  candidateThresholds: [0, 0.2, 1], minimumSlotSamples: 2, minimumSlotCoverage: .5, allowedMissingSlots: 1,
};
const point = (x: number, observationIndex = 0, boxHeight = 1, y = 0): MotionPoint =>
  ({ x, y, boxHeight, observationIndex, source: 'ankles', confidence: 0.8 });
const frames = (rows: MotionPoint[][], step = 0.25): MotionFrame[] =>
  rows.map((points, frameIndex) => ({ frameIndex, timestamp: frameIndex * step, points }));
const run = (rows: MotionPoint[][], overrides: Partial<LocalSlotSpreadOptions> = {}) =>
  analyzeLocalSlotSpread(frames(rows), { ...options, ...overrides });

test('stationary slots produce full center-time signals and all W/threshold/Tmin scans', () => {
  const result = run(Array.from({ length: 9 }, () => [point(0), point(1, 1)]));
  assert.equal(result.slotSemantics, 'local-motion-not-person-identity');
  assert.equal(result.series.length, 3);
  assert.equal(result.segmentScans.length, 27);
  const series = result.series.find(row => row.windowSeconds === 0.5)!;
  assert.deepEqual(series.windows.map(row => row.centerTime), [0, .25, .5, .75, 1, 1.25, 1.5, 1.75, 2]);
  assert.equal(series.windows[0].partialWindow, true);
  assert.equal(series.windows[1].partialWindow, false);
  assert.deepEqual(series.quantiles, { p50: 0, p80: 0, p95: 0, finiteWindowCount: 9 });
  const scan = result.segmentScans.find(row => row.windowSeconds === .5 && row.threshold === 0 && row.minimumDurationSeconds === 1)!;
  assert.deepEqual(scan.segments, [{
    startCenterTime: .25, endCenterTime: 1.75, durationSeconds: 1.5, windowCount: 7,
    weak: false, weakWindowCount: 0, minimumQualifiedSlotCount: 2,
    slotCoverage: [0, 1].map(slotId => ({ slotId, presentWindowCount: 7, qualifiedWindowCount: 7,
      minimumCoverage: 1, maximumCoverage: 1, meanCoverage: 1 })),
  }]);
  assert.deepEqual(series.eligibleQuantiles, { p50: 0, p80: 0, p95: 0, finiteWindowCount: 7 });
});

test('spread is p80 distance to coordinate medians, never adjacent-frame displacement', () => {
  const result = run([0, 1, 2, 3, 4].map(x => [point(x)]), { expectedPeople: 1, windowsSeconds: [1] });
  const window = result.series[0].windows[2];
  assert.equal(window.spread, 2);
  assert.deepEqual(window.slots[0].medianPosition, { x: 2, y: 0, source: 'predicted' });
  assert.equal(window.slots[0].spread, 2);
  assert.equal(window.slots[0].sampleCount, 5);
  assert.deepEqual(window.slots[0].sourceCounts, { ankles: 5 });
});

test('uncalibrated edge costs use pair mean height and spreads use slot-window median height', () => {
  const result = run([0, 1, 2, 3, 4].map((x, index) => [point(x, 0, index + 1)]), {
    expectedPeople: 1, unit: 'bbox-height', linkMaxDistance: .7, windowsSeconds: [1],
  });
  assert.equal(result.slots.length, 1);
  assert.equal(result.series[0].windows[2].slots[0].normalizationHeight, 3);
  assert.equal(result.series[0].windows[2].spread, 2 / 3);
});

test('calibrated spreads and links are unaffected by box heights', () => {
  const ordinary = run([[point(0)], [point(.1)], [point(.2)]], { expectedPeople: 1, windowsSeconds: [.5] });
  const varied = run([[point(0, 0, 0)], [point(.1, 0, 100)], [point(.2, 0, Number.NaN)]], { expectedPeople: 1, windowsSeconds: [.5] });
  assert.equal(varied.slots.length, ordinary.slots.length);
  assert.equal(varied.series[0].windows[1].spread, ordinary.series[0].windows[1].spread);
  assert.equal(varied.series[0].windows[1].slots[0].normalizationHeight, null);
});

test('a missing detection breaks a slot rather than interpolating or reconnecting it', () => {
  const result = run([[point(0)], [], [point(0)]], { expectedPeople: 1, windowsSeconds: [.5] });
  assert.deepEqual(result.slots.map(slot => slot.samples.map(sample => sample.frameIndex)), [[0], [2]]);
  const window = result.series[0].windows[1];
  assert.equal(window.extraSlotCount, 1);
  assert.equal(window.minimumObservedPeople, 0);
  assert.equal(window.possibleFragmentation, true);
  assert.equal(window.eligibleForSegments, false);
  assert.equal(window.spread, null);
  assert.equal(window.rawSelectedSpread, 0);
  assert.equal(window.slots[0].enoughSamples, false);
});

test('distance gate breaks even a sole pair and uses inclusive boundary', () => {
  assert.equal(run([[point(0)], [point(1)]], { linkMaxDistance: .999 }).slots.length, 2);
  assert.equal(run([[point(0)], [point(1)]], { linkMaxDistance: 1 }).slots.length, 1);
});

test('an explicitly zero distance gate links only coincident points', () => {
  assert.equal(run([[point(0)], [point(0)]], { linkMaxDistance: 0 }).slots.length, 1);
  assert.equal(run([[point(0)], [point(.001)]], { linkMaxDistance: 0 }).slots.length, 2);
});

test('Hungarian finds a global assignment instead of a greedy nearest pair', () => {
  const result = run([[point(0), point(.11, 1)], [point(.1), point(-2, 1)]]);
  assert.deepEqual(result.slots.map(slot => slot.samples.map(sample => sample.x)), [[0, -2], [.11, .1]]);
});

test('unmatched dummies preserve the best legal assignment before distance filtering', () => {
  const result = run([[point(0), point(1, 1)], [point(0), point(-.62, 1, 1, Math.sqrt(1 - .62 ** 2))]], {
    linkMaxDistance: 1.1,
  });
  assert.equal(result.slots.length, 2);
  assert.deepEqual(result.slots.map(slot => slot.samples.map(sample => sample.observationIndex)), [[0, 1], [1, 0]]);
});

test('overlap retains separate local slots with deterministic ties, not physical identities', () => {
  const result = run([[point(0, 3), point(0, 2)], [point(0, 8), point(0, 7)]]);
  assert.equal(result.slots.length, 2);
  assert.deepEqual(result.slots.map(slot => slot.samples.map(sample => sample.observationIndex)), [[2, 7], [3, 8]]);
});

test('select K most-present slots; intermittent bystander spread is reported but excluded', () => {
  const rows = Array.from({ length: 5 }, (_, index) => [point(0), point(1, 1), ...(index === 0 ? [] : [point(20 + index, 2)])]);
  const window = run(rows, { windowsSeconds: [1] }).series[0].windows[2];
  assert.equal(window.actualSelectedSlotCount, 2);
  assert.equal(window.extraSlotCount, 1);
  assert.equal(window.maximumObservedPeople, 3);
  assert.equal(window.spread, 0);
  assert.deepEqual(window.slots.map(slot => [slot.sampleCount, slot.selected]), [[5, true], [5, true], [4, false]]);
  assert.equal(window.slots[2].spread, 1.5);
});

test('K minus one fully supported slots form weak segments without requiring every dancer', () => {
  const rows = Array.from({ length: 9 }, () => [point(0)]);
  const result = run(rows, { windowsSeconds: [.5] });
  const window = result.series[0].windows[4];
  assert.equal(window.actualSelectedSlotCount, 1);
  assert.equal(window.qualifiedSlotCount, 1);
  assert.equal(window.missingSlotCount, 1);
  assert.equal(window.spread, 0);
  assert.equal(window.eligibleForSegments, true);
  assert.equal(window.weak, true);
  assert.equal(window.slots[0].coverage, 1);
  assert.equal(result.segmentScans.every(scan => scan.segments.every(segment => segment.weak)), true);
  assert.equal(result.segmentScans.some(scan => scan.segments.length > 0), true);
});

test('insufficient-support top K motion remains explicit but does not control spread', () => {
  const window = analyzeLocalSlotSpread([
    { frameIndex: 0, timestamp: 0, points: [point(0), point(10, 1), point(20, 2)] },
    { frameIndex: 1, timestamp: .25, points: [point(0), point(10, 1), point(22, 2)] },
    { frameIndex: 2, timestamp: .5, points: [point(0), point(10, 1)] },
    { frameIndex: 3, timestamp: .8, points: [point(0)] },
    { frameIndex: 4, timestamp: 1, points: [point(0)] },
    { frameIndex: 5, timestamp: 1.1, points: [point(0)] },
    { frameIndex: 6, timestamp: 1.5, points: [point(0)] },
  ], { ...options, expectedPeople: 3, windowsSeconds: [1] }).series[0].windows[2];
  assert.equal(window.frameCount, 5);
  assert.equal(window.slots[1].coverage, 3 / 5);
  assert.equal(window.slots[2].coverage, 2 / 5);
  assert.equal(window.slots[2].qualifiedForSegments, false);
  assert.equal(window.qualifiedSlotCount, 2);
  assert.equal(window.eligibleForSegments, true);
  assert.equal(window.weak, true);
  assert.equal(window.spread, 0);
  assert.equal(window.rawSelectedSpread, 1);
});

test('exactly 50 percent support qualifies; one sample never qualifies even at 50 percent', () => {
  const input: MotionFrame[] = [
    { frameIndex: 0, timestamp: 0, points: [point(0), point(10, 1)] },
    { frameIndex: 1, timestamp: .3, points: [point(0), point(10, 1)] },
    { frameIndex: 2, timestamp: .5, points: [point(0)] },
    { frameIndex: 3, timestamp: 1, points: [point(0)] },
  ];
  const window = analyzeLocalSlotSpread(input, { ...options, windowsSeconds: [1] }).series[0].windows[2];
  assert.equal(window.slots[1].coverage, .5);
  assert.equal(window.slots[1].qualifiedForSegments, true);
  assert.equal(window.qualifiedSlotCount, 2);
  assert.equal(window.weak, true);
  const singleton = run([[point(0)], [point(1)]], { windowsSeconds: [.5], linkMaxDistance: .5 });
  assert.equal(singleton.series[0].windows[0].slots[0].coverage, .5);
  assert.equal(singleton.series[0].windows[0].slots[0].qualifiedForSegments, false);
  assert.equal(singleton.series[0].windows[0].spread, null);
});

test('fewer than K minus one qualified slots and empty K=1 windows cannot form segments', () => {
  const result = run(Array.from({ length: 9 }, () => [point(0)]), { expectedPeople: 3 });
  assert.equal(result.series[0].windows[4].eligibleForSegments, false);
  assert.equal(result.segmentScans.every(scan => scan.segments.length === 0), true);
  assert.equal(run([[], [], []], { expectedPeople: 1 }).series[0].windows[1].eligibleForSegments, false);
});

test('mixed strong and weak windows keep one continuous segment and honest slot coverage summaries', () => {
  const rows = Array.from({ length: 9 }, (_, index) => [point(0), ...(index < 5 ? [point(10, 1)] : [])]);
  const result = run(rows, { windowsSeconds: [.5], candidateThresholds: [0], minimumDurationsSeconds: [.5] });
  const segment = result.segmentScans[0].segments[0];
  assert.equal(result.segmentScans[0].segments.length, 1);
  assert.equal(segment.startCenterTime, .25);
  assert.equal(segment.endCenterTime, 1.75);
  assert.equal(segment.weak, true);
  assert.equal(segment.weakWindowCount, 4);
  assert.equal(segment.minimumQualifiedSlotCount, 1);
  assert.deepEqual(segment.slotCoverage[1], { slotId: 1, presentWindowCount: 5, qualifiedWindowCount: 4,
    minimumCoverage: 0, maximumCoverage: 1, meanCoverage: 4 / 7 });
  assert.equal(result.series[0].windows[0].eligibleForSegments, false);
  assert.equal(result.series[0].windows[8].eligibleForSegments, false);
});

test('the slowest selected slot controls spread, and quantiles ignore empty windows', () => {
  const result = run([[point(0), point(1, 1)], [point(0), point(1.2, 1)], [point(0), point(1.4, 1)], [], [], []], { windowsSeconds: [.5] });
  assert.ok(Math.abs(result.series[0].windows[1].spread! - .2) < 1e-10);
  assert.equal(result.series[0].windows[5].spread, null);
  assert.equal(result.series[0].quantiles.finiteWindowCount, 3);
});

test('low sample windows expose spreads but cannot form stable segments', () => {
  const result = run(Array.from({ length: 9 }, () => [point(0), point(1, 1)]), { windowsSeconds: [.5], minimumSlotSamples: 4 });
  assert.equal(result.series[0].windows[4].spread, null);
  assert.equal(result.series[0].windows[4].rawSelectedSpread, 0);
  assert.equal(result.series[0].windows[4].eligibleForSegments, false);
  assert.equal(result.segmentScans.every(scan => scan.segments.length === 0), true);
});

test('stable runs break at ineligible centers and do not extend by window radius', () => {
  const result = run(Array.from({ length: 9 }, (_, index) => index === 4 ? [] : [point(0), point(1, 1)]), {
    windowsSeconds: [.5], minimumDurationsSeconds: [.75], candidateThresholds: [0], minimumSlotSamples: 3,
  });
  assert.deepEqual(result.segmentScans[0].segments, []);
});

test('identity, embeddings, barriers and review metadata are never read or copied', () => {
  const input = frames([[point(0)], [point(.1)], [point(.2)]]);
  for (const object of [input, ...input, ...input.flatMap(frame => frame.points)]) {
    for (const field of ['trackId', 'targetDancerId', 'identityConfidence', 'embedding', 'review', 'needsReview', 'barrier']) {
      Object.defineProperty(object, field, { enumerable: true, get() { throw new Error(`Forbidden: ${field}`); } });
    }
  }
  assert.equal(analyzeLocalSlotSpread(input, { ...options, expectedPeople: 1 }).slots.length, 1);
});

test('empty input remains empty and all policy parameters are required', () => {
  const result = analyzeLocalSlotSpread([], options);
  assert.deepEqual(result.slots, []);
  assert.deepEqual(result.series[0].quantiles, { p50: null, p80: null, p95: null, finiteWindowCount: 0 });
  assert.deepEqual(result.series[0].eligibleQuantiles, { p50: null, p80: null, p95: null, finiteWindowCount: 0 });
  for (const field of ['linkMaxDistance', 'candidateThresholds', 'minimumSlotSamples', 'minimumSlotCoverage', 'allowedMissingSlots']) {
    const incomplete: any = { ...options };
    delete incomplete[field];
    assert.throws(() => analyzeLocalSlotSpread([], incomplete));
  }
});

test('invalid chronology, coordinates, and uncalibrated heights fail rather than fake samples', () => {
  assert.throws(() => analyzeLocalSlotSpread(frames([[point(0)], [point(0)]]).reverse(), options));
  assert.throws(() => run([[point(Number.NaN)]]));
  assert.throws(() => run([[point(0, 0, 0)]], { unit: 'bbox-height' }));
  assert.throws(() => run([[point(0), point(1)]]));
  assert.throws(() => run([[point(0)]], { minimumSlotSamples: 1 }));
  assert.throws(() => run([[point(0)]], { minimumSlotCoverage: 0 }));
  assert.throws(() => run([[point(0)]], { minimumSlotCoverage: 1.1 }));
  assert.throws(() => run([[point(0)]], { allowedMissingSlots: -1 }));
});
