export type FormationInterval = {start: number; end: number};
export type BoundaryMetrics = {
  predictedCount: number;
  groundTruthCount: number;
  truePositive: number;
  falsePositive: number;
  falseNegative: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
};
export type BoundaryScore = {
  start: BoundaryMetrics;
  end: BoundaryMetrics;
  combined: BoundaryMetrics;
  formationCountSignedError: number;
  formationCountAbsoluteError: number;
};

function validateIntervals(intervals: readonly FormationInterval[]) {
  for (const {start, end} of intervals) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new Error('Formation intervals require finite seconds with 0 <= start < end');
    }
  }
}

function metrics(predictedCount: number, groundTruthCount: number, truePositive: number): BoundaryMetrics {
  return {predictedCount, groundTruthCount, truePositive,
    falsePositive:predictedCount - truePositive, falseNegative:groundTruthCount - truePositive,
    precision:predictedCount ? truePositive / predictedCount : null,
    recall:groundTruthCount ? truePositive / groundTruthCount : null,
    f1:predictedCount + groundTruthCount ? 2 * truePositive / (predictedCount + groundTruthCount) : null};
}

function matchBoundaries(predicted: number[], groundTruth: number[], tolerance: number) {
  predicted.sort((a, b) => a - b);
  groundTruth.sort((a, b) => a - b);
  let p = 0, g = 0, matches = 0;
  // Earliest feasible pairs maximize one-to-one cardinality for ordered points with fixed tolerance.
  while (p < predicted.length && g < groundTruth.length) {
    if (Math.abs(predicted[p] - groundTruth[g]) <= tolerance) {
      matches++; p++; g++;
    } else if (predicted[p] < groundTruth[g]) {
      p++;
    } else {
      g++;
    }
  }
  return metrics(predicted.length, groundTruth.length, matches);
}

export function scoreBoundaries(
  predicted: readonly FormationInterval[], groundTruth: readonly FormationInterval[], tolerance = .5,
): BoundaryScore {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('Tolerance must be finite and non-negative');
  validateIntervals(predicted);
  validateIntervals(groundTruth);
  const start = matchBoundaries(predicted.map(row => row.start), groundTruth.map(row => row.start), tolerance);
  const end = matchBoundaries(predicted.map(row => row.end), groundTruth.map(row => row.end), tolerance);
  const formationCountSignedError = predicted.length - groundTruth.length;
  return {start, end,
    combined:metrics(predicted.length * 2, groundTruth.length * 2, start.truePositive + end.truePositive),
    formationCountSignedError, formationCountAbsoluteError:Math.abs(formationCountSignedError)};
}

export type BoundaryConfiguration = {id: string; W: number; T_min: number; spreadThreshold: number};
export type BoundaryEvaluationCase = {
  caseId: string;
  groundTruthIntervals: readonly FormationInterval[];
  predictedIntervalsByConfiguration: Readonly<Record<string, readonly FormationInterval[]>>;
};
type CaseScore = {caseId: string; metrics: BoundaryScore};
type FoldCandidate = {
  configuration: BoundaryConfiguration;
  training: CaseScore[];
  heldOut: CaseScore;
};
export type BoundaryEvaluationFold = {
  heldOutCaseId: string;
  trainingCaseIds: string[];
  candidates: FoldCandidate[];
  paretoConfigurationIds: string[];
  chosenConfigurationId: null;
  selectionStatus: 'no-chosen-configuration';
};

function dominates(a: FoldCandidate, b: FoldCandidate) {
  let strictlyBetter = false;
  for (let i = 0; i < a.training.length; i++) {
    const left = a.training[i].metrics, right = b.training[i].metrics;
    const leftF1 = left.combined.f1, rightF1 = right.combined.f1;
    // Undefined F1 stays incomparable with a defined score; never impute zero or one.
    if (leftF1 === null || rightF1 === null) {
      if (leftF1 !== rightF1) return false;
    } else {
      if (leftF1 < rightF1) return false;
      if (leftF1 > rightF1) strictlyBetter = true;
    }
    if (left.formationCountAbsoluteError > right.formationCountAbsoluteError) return false;
    if (left.formationCountAbsoluteError < right.formationCountAbsoluteError) strictlyBetter = true;
  }
  return strictlyBetter;
}

export function leaveOneCaseOut(
  cases: readonly BoundaryEvaluationCase[], configurations: readonly BoundaryConfiguration[], tolerance = .5,
): BoundaryEvaluationFold[] {
  if (cases.length < 2 || new Set(cases.map(row => row.caseId)).size !== cases.length || cases.some(row => !row.caseId)) {
    throw new Error('Leave-one-case-out requires at least two uniquely identified cases');
  }
  if (!configurations.length || new Set(configurations.map(row => row.id)).size !== configurations.length) {
    throw new Error('Configurations require unique identities and a non-empty grid');
  }
  for (const configuration of configurations) {
    if (!configuration.id || !Number.isFinite(configuration.W) || configuration.W <= 0 ||
        !Number.isFinite(configuration.T_min) || configuration.T_min <= 0 ||
        !Number.isFinite(configuration.spreadThreshold) || configuration.spreadThreshold < 0) {
      throw new Error('Configurations require a non-empty id, positive W/T_min and non-negative finite threshold');
    }
  }
  const scored = configurations.map(configuration => ({configuration, scores:cases.map(row => {
    if (!Object.hasOwn(row.predictedIntervalsByConfiguration, configuration.id)) {
      throw new Error(`Missing predictions for ${row.caseId} / ${configuration.id}`);
    }
    return {caseId:row.caseId, metrics:scoreBoundaries(
      row.predictedIntervalsByConfiguration[configuration.id], row.groundTruthIntervals, tolerance)};
  })}));
  return cases.map((heldOut, index) => {
    const candidates = scored.map(({configuration, scores}) => ({configuration,
      training:scores.filter((_, i) => i !== index), heldOut:scores[index]}));
    return {heldOutCaseId:heldOut.caseId, trainingCaseIds:cases.filter((_, i) => i !== index).map(row => row.caseId),
      candidates, paretoConfigurationIds:candidates
        .filter(candidate => !candidates.some(other => dominates(other, candidate)))
        .map(candidate => candidate.configuration.id),
      chosenConfigurationId:null, selectionStatus:'no-chosen-configuration'};
  });
}
