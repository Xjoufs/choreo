export type MotionPoint = {
  x: number;
  y: number;
  boxHeight: number;
  source: string;
  confidence: number;
  observationIndex: number;
};

// Points have already passed ROI filtering and, when available, corner calibration.
export type MotionFrame = { frameIndex: number; timestamp: number; points: readonly MotionPoint[] };
export type LocalSlotSpreadOptions = {
  expectedPeople: number;
  unit: 'stage-width' | 'bbox-height';
  linkMaxDistance: number;
  windowsSeconds: readonly number[];
  minimumDurationsSeconds: readonly number[];
  candidateThresholds: readonly number[];
  minimumSlotSamples: number;
  minimumSlotCoverage: number;
  allowedMissingSlots: number;
};
export type SlotSample = MotionPoint & { frameIndex: number; timestamp: number };
export type MotionSlot = { slotId: number; samples: SlotSample[] };
export type WindowSlotSpread = {
  slotId: number;
  selected: boolean;
  sampleCount: number;
  coverage: number;
  enoughSamples: boolean;
  qualifiedForSegments: boolean;
  firstTimestamp: number;
  lastTimestamp: number;
  medianPosition: { x: number; y: number; source: 'predicted' };
  normalizationHeight: number | null;
  sourceCounts: Record<string, number>;
  spread: number;
};
export type SpreadWindow = {
  centerTime: number;
  startTime: number;
  endTime: number;
  partialWindow: boolean;
  frameCount: number;
  minimumObservedPeople: number;
  maximumObservedPeople: number;
  missingPeopleFrameCount: number;
  extraPeopleFrameCount: number;
  actualSelectedSlotCount: number;
  qualifiedSlotCount: number;
  unqualifiedSelectedSlotCount: number;
  missingSlotCount: number;
  extraSlotCount: number;
  possibleFragmentation: boolean;
  slots: WindowSlotSpread[];
  spread: number | null;
  rawSelectedSpread: number | null;
  eligibleForSegments: boolean;
  weak: boolean;
};
export type StableCenterSegment = {
  startCenterTime: number;
  endCenterTime: number;
  durationSeconds: number;
  windowCount: number;
  weak: boolean;
  weakWindowCount: number;
  minimumQualifiedSlotCount: number;
  slotCoverage: {
    slotId: number;
    presentWindowCount: number;
    qualifiedWindowCount: number;
    minimumCoverage: number;
    maximumCoverage: number;
    meanCoverage: number;
  }[];
};
export type LocalSlotSpreadResult = {
  slotSemantics: 'local-motion-not-person-identity';
  unit: LocalSlotSpreadOptions['unit'];
  slots: MotionSlot[];
  series: {
    windowSeconds: number;
    windows: SpreadWindow[];
    quantiles: { p50: number | null; p80: number | null; p95: number | null; finiteWindowCount: number };
    eligibleQuantiles: { p50: number | null; p80: number | null; p95: number | null; finiteWindowCount: number };
  }[];
  segmentScans: {
    windowSeconds: number;
    threshold: number;
    minimumDurationSeconds: number;
    segments: StableCenterSegment[];
  }[];
};

// Linear interpolation at (n - 1) * p, used for both medians and report quantiles.
function quantile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  return sorted[lo] + (sorted[Math.ceil(at)] - sorted[lo]) * (at - lo);
}

function validate(frames: readonly MotionFrame[], options: LocalSlotSpreadOptions): void {
  const positive = (value: number) => Number.isFinite(value) && value > 0;
  if (!Number.isInteger(options.expectedPeople) || options.expectedPeople < 1 ||
      !Number.isInteger(options.minimumSlotSamples) || options.minimumSlotSamples < 2 ||
      !Number.isFinite(options.minimumSlotCoverage) || options.minimumSlotCoverage <= 0 || options.minimumSlotCoverage > 1 ||
      !Number.isInteger(options.allowedMissingSlots) || options.allowedMissingSlots < 0 ||
      !Number.isFinite(options.linkMaxDistance) || options.linkMaxDistance < 0 ||
      !['stage-width', 'bbox-height'].includes(options.unit)) throw new Error('Invalid explicit slot policy');
  for (const list of [options.windowsSeconds, options.minimumDurationsSeconds, options.candidateThresholds]) {
    if (!Array.isArray(list) || !list.length || list.some(value => !Number.isFinite(value) || value < 0)) {
      throw new Error('Explicit nonempty finite parameter lists are required');
    }
  }
  if (options.windowsSeconds.some(value => value === 0) || options.minimumDurationsSeconds.some(value => value === 0)) {
    throw new Error('Window and minimum duration must be positive');
  }
  frames.forEach((frame, index) => {
    if (!Number.isFinite(frame.timestamp) || !Number.isInteger(frame.frameIndex) || frame.frameIndex < 0 ||
        (index > 0 && (frame.timestamp <= frames[index - 1].timestamp || frame.frameIndex <= frames[index - 1].frameIndex))) {
      throw new Error('Frames must have strictly increasing timestamps and frame indices');
    }
    const seen = new Set<number>();
    for (const point of frame.points) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.confidence) ||
          typeof point.source !== 'string' || !point.source || !Number.isInteger(point.observationIndex) ||
          point.observationIndex < 0 || seen.has(point.observationIndex) ||
          (options.unit === 'bbox-height' && !positive(point.boxHeight))) {
        throw new Error('Invalid or duplicate motion observation');
      }
      seen.add(point.observationIndex);
    }
  });
}

// Square Hungarian assignment. Ascending column scans make equal-cost ties deterministic.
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

function linkSlots(frames: readonly MotionFrame[], options: LocalSlotSpreadOptions): MotionSlot[] {
  const slots: MotionSlot[] = [];
  let previous: { point: MotionPoint; slot: MotionSlot }[] = [];
  for (const frame of frames) {
    const current = [...frame.points].sort((a, b) => a.observationIndex - b.observationIndex);
    const inherited = new Map<number, MotionSlot>();
    if (previous.length && current.length) {
      const n = previous.length + current.length;
      const unmatched = n + 1, forbidden = 4 * unmatched ** 2;
      const distances = previous.map(({ point: a }) => current.map(b => {
        const scale = options.unit === 'stage-width' ? 1 : (a.boxHeight + b.boxHeight) / 2;
        return Math.hypot(a.x - b.x, a.y - b.y) / scale;
      }));
      // Dedicated dummy capacity permits every row/column to remain unmatched.
      // The penalty prioritizes maximum legal cardinality, then minimum total distance.
      const cost = Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, column) => {
        if (row >= previous.length) return column >= current.length ? 0 : unmatched;
        if (column >= current.length) return unmatched;
        return distances[row][column] <= options.linkMaxDistance
          ? distances[row][column] / (options.linkMaxDistance || 1) : forbidden;
      }));
      hungarian(cost).slice(0, previous.length).forEach((column, row) => {
        if (column < current.length && distances[row][column] <= options.linkMaxDistance) {
          inherited.set(column, previous[row].slot);
        }
      });
    }
    previous = current.map((point, index) => {
      let slot = inherited.get(index);
      if (!slot) { slot = { slotId: slots.length, samples: [] }; slots.push(slot); }
      slot.samples.push({
        frameIndex: frame.frameIndex, timestamp: frame.timestamp,
        x: point.x, y: point.y, boxHeight: point.boxHeight,
        source: point.source, confidence: point.confidence, observationIndex: point.observationIndex,
      });
      return { point, slot };
    });
  }
  return slots;
}

function summarizeWindow(frames: readonly MotionFrame[], slots: MotionSlot[], centerTime: number,
  windowSeconds: number, options: LocalSlotSpreadOptions): SpreadWindow {
  const startTime = centerTime - windowSeconds / 2, endTime = centerTime + windowSeconds / 2;
  const inWindow = (time: number) => time >= startTime - 1e-9 && time <= endTime + 1e-9;
  const windowFrames = frames.filter(frame => inWindow(frame.timestamp));
  const summaries: WindowSlotSpread[] = [];
  for (const slot of slots) {
    const samples = slot.samples.filter(sample => inWindow(sample.timestamp));
    if (!samples.length) continue;
    const x = quantile(samples.map(sample => sample.x), .5)!;
    const y = quantile(samples.map(sample => sample.y), .5)!;
    const normalizationHeight = options.unit === 'stage-width' ? null : quantile(samples.map(sample => sample.boxHeight), .5)!;
    const sourceCounts = Object.fromEntries([...new Set(samples.map(sample => sample.source))]
      .sort().map(source => [source, samples.filter(sample => sample.source === source).length]));
    summaries.push({
      slotId: slot.slotId, selected: false, sampleCount: samples.length,
      coverage: samples.length / windowFrames.length, qualifiedForSegments: false,
      enoughSamples: samples.length >= options.minimumSlotSamples,
      firstTimestamp: samples[0].timestamp, lastTimestamp: samples[samples.length - 1].timestamp,
      medianPosition: { x, y, source: 'predicted' }, normalizationHeight, sourceCounts,
      spread: quantile(samples.map(sample => Math.hypot(sample.x - x, sample.y - y)), .8)! / (normalizationHeight ?? 1),
    });
  }
  const selectedIds = new Set([...summaries].sort((a, b) => b.sampleCount - a.sampleCount || a.slotId - b.slotId)
    .slice(0, options.expectedPeople).map(slot => slot.slotId));
  for (const slot of summaries) {
    slot.selected = selectedIds.has(slot.slotId);
    slot.qualifiedForSegments = slot.selected && slot.enoughSamples && slot.coverage >= options.minimumSlotCoverage;
  }
  const selected = summaries.filter(slot => slot.selected);
  const qualified = selected.filter(slot => slot.qualifiedForSegments);
  const counts = windowFrames.map(frame => frame.points.length);
  const maximumObservedPeople = Math.max(0, ...counts);
  const partialWindow = startTime < frames[0].timestamp - 1e-9 || endTime > frames[frames.length - 1].timestamp + 1e-9;
  const missingSlotCount = Math.max(0, options.expectedPeople - selected.length);
  const eligibleForSegments = !partialWindow && qualified.length >= Math.max(1, options.expectedPeople - options.allowedMissingSlots);
  return {
    centerTime, startTime, endTime, partialWindow, frameCount: windowFrames.length,
    minimumObservedPeople: counts.length ? Math.min(...counts) : 0, maximumObservedPeople,
    missingPeopleFrameCount: counts.filter(count => count < options.expectedPeople).length,
    extraPeopleFrameCount: counts.filter(count => count > options.expectedPeople).length,
    actualSelectedSlotCount: selected.length, missingSlotCount,
    qualifiedSlotCount: qualified.length, unqualifiedSelectedSlotCount: selected.length - qualified.length,
    extraSlotCount: Math.max(0, summaries.length - options.expectedPeople),
    possibleFragmentation: summaries.length > maximumObservedPeople, slots: summaries,
    spread: qualified.length ? Math.max(...qualified.map(slot => slot.spread)) : null,
    rawSelectedSpread: selected.length ? Math.max(...selected.map(slot => slot.spread)) : null,
    eligibleForSegments,
    weak: eligibleForSegments && (qualified.length < options.expectedPeople || qualified.some(slot => slot.coverage < 1)),
  };
}

function stableSegments(windows: SpreadWindow[], threshold: number, minimumDurationSeconds: number): StableCenterSegment[] {
  const segments: StableCenterSegment[] = [];
  let start = -1;
  for (let index = 0; index <= windows.length; index++) {
    const window = windows[index];
    if (window && window.eligibleForSegments && window.spread !== null && window.spread <= threshold) {
      if (start < 0) start = index;
    } else if (start >= 0) {
      const startCenterTime = windows[start].centerTime, endCenterTime = windows[index - 1].centerTime;
      const durationSeconds = endCenterTime - startCenterTime;
      if (durationSeconds + 1e-9 >= minimumDurationSeconds) {
        const segmentWindows = windows.slice(start, index);
        const weakWindowCount = segmentWindows.filter(window => window.weak).length;
        const slotIds = [...new Set(segmentWindows.flatMap(window => window.slots.filter(slot => slot.selected).map(slot => slot.slotId)))].sort((a, b) => a - b);
        const slotCoverage = slotIds.map(slotId => {
          const slots = segmentWindows.map(window => window.slots.find(slot => slot.slotId === slotId));
          const coverage = slots.map(slot => slot?.coverage ?? 0);
          return {
            slotId, presentWindowCount: slots.filter(Boolean).length,
            qualifiedWindowCount: slots.filter(slot => slot?.qualifiedForSegments).length,
            minimumCoverage: Math.min(...coverage), maximumCoverage: Math.max(...coverage),
            meanCoverage: coverage.reduce((sum, value) => sum + value, 0) / segmentWindows.length,
          };
        });
        segments.push({ startCenterTime, endCenterTime, durationSeconds, windowCount: index - start,
          weak: weakWindowCount > 0, weakWindowCount,
          minimumQualifiedSlotCount: Math.min(...segmentWindows.map(window => window.qualifiedSlotCount)), slotCoverage });
      }
      start = -1;
    }
  }
  return segments;
}

export function analyzeLocalSlotSpread(frames: readonly MotionFrame[], options: LocalSlotSpreadOptions): LocalSlotSpreadResult {
  validate(frames, options);
  const slots = linkSlots(frames, options);
  const series = options.windowsSeconds.map(windowSeconds => {
    const windows = frames.map(frame => summarizeWindow(frames, slots, frame.timestamp, windowSeconds, options));
    const summarizeQuantiles = (subset: SpreadWindow[]) => {
      const spreads = subset.map(window => window.spread).filter((spread): spread is number => spread !== null && Number.isFinite(spread));
      return { p50: quantile(spreads, .5), p80: quantile(spreads, .8), p95: quantile(spreads, .95), finiteWindowCount: spreads.length };
    };
    return { windowSeconds, windows, quantiles: summarizeQuantiles(windows),
      eligibleQuantiles: summarizeQuantiles(windows.filter(window => window.eligibleForSegments)) };
  });
  return {
    slotSemantics: 'local-motion-not-person-identity', unit: options.unit, slots, series,
    segmentScans: series.flatMap(({ windowSeconds, windows }) => options.candidateThresholds.flatMap(threshold =>
      options.minimumDurationsSeconds.map(minimumDurationSeconds => ({
        windowSeconds, threshold, minimumDurationSeconds,
        segments: stableSegments(windows, threshold, minimumDurationSeconds),
      })))),
  };
}
