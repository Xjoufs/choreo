import type {BoundaryMetrics, FormationInterval} from './formationBoundaryEvaluation.ts';

export type ResearchBoundaryOptions = {
  firstPTS: number;
  lastPTS: number;
  firstFrameDuration: number;
  lastFrameDuration: number;
  toleranceSeconds: number;
  truncatedMinimumSeconds: number;
  minimumDurationSeconds: number;
};
export type ResearchBoundaryEvent = {kind: 'start' | 'end'; intervalIndex: number; time: number};
export type ResearchBoundaryMatch = {
  kind: ResearchBoundaryEvent['kind'];
  prediction: ResearchBoundaryEvent;
  groundTruth: ResearchBoundaryEvent;
  offsetSeconds: number;
};
type IntervalRecord = FormationInterval & {intervalIndex: number; durationSeconds: number};
export type ResearchBoundaryScore = {
  start: BoundaryMetrics;
  end: BoundaryMetrics;
  combined: BoundaryMetrics;
  predictedFormationCount: number;
  groundTruthFormationCount: number;
  formationCountSignedError: number;
  formationCountAbsoluteError: number;
  excludedTruncated: (IntervalRecord & {reason: 'excluded-truncated'})[];
  structuralShortGT: (IntervalRecord & {reason: 'below-minimum-duration'})[];
  details: {
    matchedPairs: ResearchBoundaryMatch[];
    falsePositives: ResearchBoundaryEvent[];
    falseNegatives: ResearchBoundaryEvent[];
    possibleOffsets: (ResearchBoundaryMatch & {countsAsTruePositive: false})[];
    excludedEdgePredictions: ResearchBoundaryEvent[];
    excludedEdgeGroundTruth: ResearchBoundaryEvent[];
    structuralFalseNegatives: ResearchBoundaryEvent[];
    algorithmFalseNegatives: ResearchBoundaryEvent[];
  };
};

function validateOptions(options: ResearchBoundaryOptions) {
  if (!Number.isFinite(options.firstPTS) || !Number.isFinite(options.lastPTS) ||
      options.lastPTS <= options.firstPTS) throw new Error('Source PTS bounds require finite firstPTS < lastPTS');
  for (const value of [options.firstFrameDuration, options.lastFrameDuration,
    options.truncatedMinimumSeconds, options.minimumDurationSeconds]) {
    if (!Number.isFinite(value) || value <= 0) throw new Error('Frame and minimum durations must be positive finite seconds');
  }
  if (!Number.isFinite(options.toleranceSeconds) || options.toleranceSeconds < 0) {
    throw new Error('Boundary tolerance must be non-negative finite seconds');
  }
}

function intervalRecords(intervals: readonly FormationInterval[]): IntervalRecord[] {
  return intervals.map(({start, end}, intervalIndex) => {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new Error('Formation intervals require finite start < end');
    }
    return {start, end, intervalIndex, durationSeconds:end - start};
  });
}

function metrics(predictedCount: number, groundTruthCount: number, truePositive: number): BoundaryMetrics {
  return {predictedCount, groundTruthCount, truePositive,
    falsePositive:predictedCount - truePositive, falseNegative:groundTruthCount - truePositive,
    precision:predictedCount ? truePositive / predictedCount : null,
    recall:groundTruthCount ? truePositive / groundTruthCount : null,
    f1:groundTruthCount ? 2 * truePositive / (predictedCount + groundTruthCount) : null};
}

function events(intervals: IntervalRecord[], kind: ResearchBoundaryEvent['kind']): ResearchBoundaryEvent[] {
  return intervals.map(row => ({kind, intervalIndex:row.intervalIndex, time:row[kind]}))
    .sort((a, b) => a.time - b.time || a.intervalIndex - b.intervalIndex);
}

function pair(prediction: ResearchBoundaryEvent, groundTruth: ResearchBoundaryEvent): ResearchBoundaryMatch {
  return {kind:prediction.kind, prediction, groundTruth, offsetSeconds:prediction.time - groundTruth.time};
}

function compareDuration(start: number, end: number, limit: number): number {
  const difference = end - start - limit;
  // Only absorb floating-point subtraction roundoff, not a source-frame tolerance.
  const roundoff = 2 * Number.EPSILON * Math.max(1, Math.abs(start), Math.abs(end), Math.abs(limit));
  return difference < -roundoff ? -1 : difference > roundoff ? 1 : 0;
}

function matchEvents(predicted: ResearchBoundaryEvent[], truth: ResearchBoundaryEvent[], tolerance: number) {
  const matchedPairs: ResearchBoundaryMatch[] = [];
  const falsePositives: ResearchBoundaryEvent[] = [];
  const falseNegatives: ResearchBoundaryEvent[] = [];
  let p = 0, g = 0;
  // Earliest feasible same-type pairs maximize cardinality for ordered points.
  while (p < predicted.length && g < truth.length) {
    if (compareDuration(Math.min(predicted[p].time, truth[g].time),
      Math.max(predicted[p].time, truth[g].time), tolerance) <= 0) {
      matchedPairs.push(pair(predicted[p++], truth[g++]));
    } else if (predicted[p].time < truth[g].time) {
      falsePositives.push(predicted[p++]);
    } else {
      falseNegatives.push(truth[g++]);
    }
  }
  falsePositives.push(...predicted.slice(p));
  falseNegatives.push(...truth.slice(g));
  // These are hypotheses between unmatched events, not inferred correspondences or TPs.
  const possibleOffsets = falseNegatives.flatMap(groundTruth => falsePositives
    .filter(prediction => compareDuration(Math.min(prediction.time, groundTruth.time),
      Math.max(prediction.time, groundTruth.time), tolerance) > 0)
    .map(prediction => ({...pair(prediction, groundTruth), countsAsTruePositive:false as const})));
  return {metrics:metrics(predicted.length, truth.length, matchedPairs.length),
    matchedPairs, falsePositives, falseNegatives, possibleOffsets};
}

export function scoreResearchBoundaries(
  predicted: readonly FormationInterval[], groundTruth: readonly FormationInterval[], options: ResearchBoundaryOptions,
): ResearchBoundaryScore {
  validateOptions(options);
  const predictions = intervalRecords(predicted), truth = intervalRecords(groundTruth);
  const atEdge = (time: number) => compareDuration(options.firstPTS, time, options.firstFrameDuration) <= 0 ||
    compareDuration(time, options.lastPTS, options.lastFrameDuration) <= 0;
  const isTruncated = (row: IntervalRecord) =>
    compareDuration(row.start, row.end, options.truncatedMinimumSeconds) < 0 &&
    (atEdge(row.start) || atEdge(row.end));
  const excludedTruncated = truth.filter(isTruncated).map(row => ({...row, reason:'excluded-truncated' as const}));
  const eligibleTruth = truth.filter(row => !isTruncated(row));
  const structuralShortGT = eligibleTruth.filter(row =>
    compareDuration(row.start, row.end, options.minimumDurationSeconds) < 0)
    .map(row => ({...row, reason:'below-minimum-duration' as const}));
  const structuralIndices = new Set(structuralShortGT.map(row => row.intervalIndex));
  const excludedEdgePredictions: ResearchBoundaryEvent[] = [];
  const excludedEdgeGroundTruth: ResearchBoundaryEvent[] = [];
  const byKind = (['start', 'end'] as const).map(kind => {
    const predictionEvents = events(predictions, kind), truthEvents = events(eligibleTruth, kind);
    excludedEdgePredictions.push(...predictionEvents.filter(row => atEdge(row.time)));
    excludedEdgeGroundTruth.push(...truthEvents.filter(row => atEdge(row.time)));
    return matchEvents(predictionEvents.filter(row => !atEdge(row.time)),
      truthEvents.filter(row => !atEdge(row.time)), options.toleranceSeconds);
  });
  const [start, end] = byKind;
  const falseNegatives = byKind.flatMap(row => row.falseNegatives);
  const formationCountSignedError = predicted.length - eligibleTruth.length;
  return {start:start.metrics, end:end.metrics,
    combined:metrics(start.metrics.predictedCount + end.metrics.predictedCount,
      start.metrics.groundTruthCount + end.metrics.groundTruthCount,
      start.metrics.truePositive + end.metrics.truePositive),
    predictedFormationCount:predicted.length, groundTruthFormationCount:eligibleTruth.length,
    formationCountSignedError, formationCountAbsoluteError:Math.abs(formationCountSignedError),
    excludedTruncated, structuralShortGT,
    details:{matchedPairs:byKind.flatMap(row => row.matchedPairs),
      falsePositives:byKind.flatMap(row => row.falsePositives), falseNegatives,
      possibleOffsets:byKind.flatMap(row => row.possibleOffsets),
      excludedEdgePredictions, excludedEdgeGroundTruth,
      structuralFalseNegatives:falseNegatives.filter(row => structuralIndices.has(row.intervalIndex)),
      algorithmFalseNegatives:falseNegatives.filter(row => !structuralIndices.has(row.intervalIndex))}};
}

export type ResearchCandidate = {
  id: string;
  order: number;
  scores: readonly {caseId: string; metrics: ResearchBoundaryScore}[];
};
export type ResearchCandidateRank = {
  id: string;
  order: number;
  minimumValidF1: number | null;
  validF1CaseCount: number;
  absoluteFormationCountErrorSum: number;
  noGroundTruthFalseBoundarySum: number;
};

export function pickCandidate(
  rows: readonly ResearchCandidate[], trainingIDs: readonly string[],
): {chosenCandidateId: string; ranking: ResearchCandidateRank[]} {
  if (!rows.length || new Set(rows.map(row => row.id)).size !== rows.length ||
      new Set(rows.map(row => row.order)).size !== rows.length ||
      rows.some(row => !row.id || !Number.isInteger(row.order) || row.order < 0)) {
    throw new Error('Candidates require unique identities and fixed non-negative integer orders');
  }
  if (new Set(trainingIDs).size !== trainingIDs.length || trainingIDs.some(id => !id)) {
    throw new Error('Training case identities must be unique and non-empty');
  }
  const ranking: ResearchCandidateRank[] = rows.map(row => {
    const scores = new Map(row.scores.map(value => [value.caseId, value.metrics]));
    if (scores.size !== row.scores.length) throw new Error(`Duplicate case score for ${row.id}`);
    const training = trainingIDs.map(id => {
      const value = scores.get(id);
      if (!value) throw new Error(`Missing training case ${id} for ${row.id}`);
      return value;
    });
    const validF1 = training.map(value => value.combined.f1).filter((value): value is number => value !== null);
    return {id:row.id, order:row.order,
      minimumValidF1:validF1.length ? Math.min(...validF1) : null,
      validF1CaseCount:validF1.length,
      absoluteFormationCountErrorSum:training.reduce((sum, value) => sum + value.formationCountAbsoluteError, 0),
      noGroundTruthFalseBoundarySum:training.reduce((sum, value) =>
        sum + (value.combined.groundTruthCount === 0 ? value.combined.falsePositive : 0), 0)};
  });
  ranking.sort((a, b) => {
    if (a.minimumValidF1 !== b.minimumValidF1) {
      if (a.minimumValidF1 === null) return 1;
      if (b.minimumValidF1 === null) return -1;
      return b.minimumValidF1 - a.minimumValidF1;
    }
    return a.absoluteFormationCountErrorSum - b.absoluteFormationCountErrorSum ||
      a.noGroundTruthFalseBoundarySum - b.noGroundTruthFalseBoundarySum || a.order - b.order;
  });
  return {chosenCandidateId:ranking[0].id, ranking};
}
