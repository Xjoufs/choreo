import type { MotionFrame, MotionSlot } from './localSlotSpread.ts';

export type AnonymousDriftOptions = {
  expectedPeople: number;
  distancesSeconds: readonly number[];
  minimumSlotSamples: number;
  minimumSlotCoverage: number;
  allowedMissingSlots: number;
};
export type DriftSideSlot = {
  slotId: number;
  sampleCount: number;
  coverage: number;
  enoughSamples: boolean;
  qualifiedForMatching: boolean;
  medianPosition: { x: number; y: number; source: 'predicted' };
  normalizationHeight: number;
  sourceCounts: Record<string, number>;
};
export type DriftSide = {
  startTime: number;
  endTime: number;
  frameCount: number;
  slots: DriftSideSlot[];
};
export type AnonymousDriftPair = {
  leftSlotId: number;
  rightSlotId: number;
  minimumCoverage: number;
  minimumSampleCount: number;
  normalizationHeight: number;
  normalizedDistance: number;
  selected: boolean;
};
export type AnonymousDriftWindow = {
  centerTime: number;
  partialWindow: boolean;
  eligibleForSegments: boolean;
  weak: boolean;
  drift: number | null;
  selectedPairCount: number;
  unmatchedLeftCount: number;
  unmatchedRightCount: number;
  left: DriftSide;
  right: DriftSide;
  pairs: AnonymousDriftPair[];
};
export type AnonymousDriftResult = {
  series: { distanceSeconds: number; windows: AnonymousDriftWindow[] }[];
};

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) / 2;
  return (sorted[Math.floor(at)] + sorted[Math.ceil(at)]) / 2;
}

function validate(frames: readonly MotionFrame[], slots: readonly MotionSlot[], options: AnonymousDriftOptions): void {
  if (!Number.isInteger(options.expectedPeople) || options.expectedPeople < 1 ||
      !Number.isInteger(options.minimumSlotSamples) || options.minimumSlotSamples < 2 ||
      !Number.isFinite(options.minimumSlotCoverage) || options.minimumSlotCoverage < .5 || options.minimumSlotCoverage > 1 ||
      !Number.isInteger(options.allowedMissingSlots) || options.allowedMissingSlots < 0 ||
      !Array.isArray(options.distancesSeconds) || !options.distancesSeconds.length ||
      options.distancesSeconds.some(value => !Number.isFinite(value) || value <= 0)) {
    throw new Error('Invalid explicit anonymous drift policy');
  }
  const frameTimes = new Map<number, number>();
  frames.forEach((frame, index) => {
    if (!Number.isFinite(frame.timestamp) || !Number.isInteger(frame.frameIndex) || frame.frameIndex < 0 ||
        (index > 0 && (frame.timestamp <= frames[index - 1].timestamp || frame.frameIndex <= frames[index - 1].frameIndex))) {
      throw new Error('Frames must have strictly increasing timestamps and frame indices');
    }
    frameTimes.set(frame.frameIndex, frame.timestamp);
  });
  const ids = new Set<number>();
  for (const slot of slots) {
    if (!Number.isInteger(slot.slotId) || slot.slotId < 0 || ids.has(slot.slotId)) throw new Error('Invalid or duplicate local slot');
    ids.add(slot.slotId);
    const seen = new Set<number>();
    for (const sample of slot.samples) {
      if (!Number.isFinite(sample.x) || !Number.isFinite(sample.y) ||
          !Number.isFinite(sample.boxHeight) || sample.boxHeight <= 0 ||
          typeof sample.source !== 'string' || !sample.source ||
          frameTimes.get(sample.frameIndex) !== sample.timestamp || seen.has(sample.frameIndex)) {
        throw new Error('Invalid or duplicate local slot sample');
      }
      seen.add(sample.frameIndex);
    }
  }
}

function summarizeSide(frames: readonly MotionFrame[], slots: readonly MotionSlot[], startTime: number,
  endTime: number, options: AnonymousDriftOptions): { side: DriftSide; heights: Map<number, number[]> } {
  const inWindow = (timestamp: number) => timestamp >= startTime - 1e-9 && timestamp <= endTime + 1e-9;
  const frameCount = frames.filter(frame => inWindow(frame.timestamp)).length;
  const summaries: DriftSideSlot[] = [];
  const heights = new Map<number, number[]>();
  for (const slot of slots) {
    const samples = slot.samples.filter(sample => inWindow(sample.timestamp));
    if (!samples.length) continue;
    const boxHeights = samples.map(sample => sample.boxHeight);
    heights.set(slot.slotId, boxHeights);
    const coverage = samples.length / frameCount;
    const enoughSamples = samples.length >= options.minimumSlotSamples;
    summaries.push({
      slotId: slot.slotId, sampleCount: samples.length, coverage, enoughSamples,
      qualifiedForMatching: enoughSamples && coverage >= options.minimumSlotCoverage,
      medianPosition: { x: median(samples.map(sample => sample.x)), y: median(samples.map(sample => sample.y)), source: 'predicted' },
      normalizationHeight: median(boxHeights),
      sourceCounts: Object.fromEntries([...new Set(samples.map(sample => sample.source))].sort()
        .map(source => [source, samples.filter(sample => sample.source === source).length])),
    });
  }
  summaries.sort((a, b) => a.slotId - b.slotId);
  return { side: { startTime, endTime, frameCount, slots: summaries }, heights };
}

// Complete rectangular matching is padded to max(rows, columns), not gated.
// Every assignment therefore has min(rows, columns) real pairs. Ascending scans
// and slot-ID-sorted inputs make equal-cost assignments deterministic.
function hungarian(cost: number[][]): number[] {
  const n = cost.length;
  const u = Array(n + 1).fill(0), v = Array(n + 1).fill(0);
  const matchedRow = Array(n + 1).fill(0), way = Array(n + 1).fill(0);
  for (let row = 1; row <= n; row++) {
    matchedRow[0] = row;
    let column = 0;
    const minimum = Array(n + 1).fill(Infinity), used = Array(n + 1).fill(false);
    do {
      used[column] = true;
      const currentRow = matchedRow[column];
      let delta = Infinity, nextColumn = 0;
      for (let candidate = 1; candidate <= n; candidate++) {
        if (used[candidate]) continue;
        const reduced = cost[currentRow - 1][candidate - 1] - u[currentRow] - v[candidate];
        if (reduced < minimum[candidate]) { minimum[candidate] = reduced; way[candidate] = column; }
        if (minimum[candidate] < delta) { delta = minimum[candidate]; nextColumn = candidate; }
      }
      for (let candidate = 0; candidate <= n; candidate++) {
        if (used[candidate]) { u[matchedRow[candidate]] += delta; v[candidate] -= delta; }
        else minimum[candidate] -= delta;
      }
      column = nextColumn;
    } while (matchedRow[column] !== 0);
    do {
      const previous = way[column];
      matchedRow[column] = matchedRow[previous];
      column = previous;
    } while (column !== 0);
  }
  const assignment = Array(n).fill(-1);
  for (let column = 1; column <= n; column++) assignment[matchedRow[column] - 1] = column - 1;
  return assignment;
}

function summarizeWindow(frames: readonly MotionFrame[], slots: readonly MotionSlot[], centerTime: number,
  distanceSeconds: number, options: AnonymousDriftOptions): AnonymousDriftWindow {
  const left = summarizeSide(frames, slots, centerTime - distanceSeconds, centerTime, options);
  const right = summarizeSide(frames, slots, centerTime, centerTime + distanceSeconds, options);
  const leftQualified = left.side.slots.filter(slot => slot.qualifiedForMatching);
  const rightQualified = right.side.slots.filter(slot => slot.qualifiedForMatching);
  const edges = leftQualified.map(a => rightQualified.map(b => {
    // Pool both inclusive side sample lists, rather than averaging their medians.
    // A shared center sample appears once in each side and hence twice in this pool.
    const normalizationHeight = median([...left.heights.get(a.slotId)!, ...right.heights.get(b.slotId)!]);
    return { normalizationHeight,
      normalizedDistance: Math.hypot(a.medianPosition.x - b.medianPosition.x, a.medianPosition.y - b.medianPosition.y) / normalizationHeight,
    };
  }));
  const pairs: AnonymousDriftPair[] = [];
  if (leftQualified.length && rightQualified.length) {
    const n = Math.max(leftQualified.length, rightQualified.length);
    const cost = Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, column) =>
      edges[row]?.[column]?.normalizedDistance ?? 0));
    hungarian(cost).slice(0, leftQualified.length).forEach((column, row) => {
      if (column >= rightQualified.length) return;
      const a = leftQualified[row], b = rightQualified[column];
      pairs.push({ leftSlotId: a.slotId, rightSlotId: b.slotId,
        minimumCoverage: Math.min(a.coverage, b.coverage),
        minimumSampleCount: Math.min(a.sampleCount, b.sampleCount),
        ...edges[row][column], selected: false,
      });
    });
  }
  // Assignment uses all qualified slots; reliability ranking applies only afterwards.
  const selected = [...pairs].sort((a, b) => b.minimumCoverage - a.minimumCoverage ||
    b.minimumSampleCount - a.minimumSampleCount || a.leftSlotId - b.leftSlotId || a.rightSlotId - b.rightSlotId)
    .slice(0, options.expectedPeople);
  for (const pair of selected) pair.selected = true;
  const partialWindow = left.side.startTime < frames[0].timestamp - 1e-9 ||
    right.side.endTime > frames[frames.length - 1].timestamp + 1e-9;
  return { centerTime, partialWindow,
    eligibleForSegments: !partialWindow && selected.length >= Math.max(1, options.expectedPeople - options.allowedMissingSlots),
    weak: selected.length < options.expectedPeople || selected.some(pair => pair.minimumCoverage < 1),
    drift: selected.length ? Math.max(...selected.map(pair => pair.normalizedDistance)) : null,
    selectedPairCount: selected.length,
    unmatchedLeftCount: leftQualified.length - pairs.length,
    unmatchedRightCount: rightQualified.length - pairs.length,
    left: left.side, right: right.side, pairs,
  };
}

export function analyzeAnonymousDrift(frames: readonly MotionFrame[], slots: readonly MotionSlot[],
  options: AnonymousDriftOptions): AnonymousDriftResult {
  validate(frames, slots, options);
  return { series: options.distancesSeconds.map(distanceSeconds => ({ distanceSeconds,
    windows: frames.map(frame => summarizeWindow(frames, slots, frame.timestamp, distanceSeconds, options)),
  })) };
}
