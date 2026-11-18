import type {
  NativePoseAcceptanceThresholds,
  NativePoseAnalysisResponse,
  NativePoseCaseEvaluation,
  NativePoseEngine,
  NativePoseEngineAggregate,
  NativePoseEngineDecision,
  NativePoseEnergyImpact,
  NativePosePoint,
} from "../../src/types/nativePose";
import { unique } from "../../src/utils/collections";
import { distance } from "../../src/utils/geometry";

/** Every native engine the iOS module can run (mirrors NativePoseEngine). */
export const NATIVE_POSE_ENGINES: readonly NativePoseEngine[] = ["vision-2d", "mediapipe", "coreml"];

export interface NativePoseGroundTruthPerson {
  identity: string;
  footPoint: NativePosePoint;
  state?: "visible" | "occluded" | "out-of-frame";
  expectedDetection?: boolean;
}

export interface NativePoseGroundTruthFrame {
  timestamp: number;
  imageSize: { width: number; height: number };
  persons: NativePoseGroundTruthPerson[];
}

export interface EvaluateNativePoseCaseOptions {
  caseId: string;
  response: NativePoseAnalysisResponse;
  groundTruthFrames: NativePoseGroundTruthFrame[];
  expectedPeople: number;
  expectedFrameCount: number;
  durationSeconds: number;
  processingTimeSeconds?: number;
  peakMemoryMB?: number;
  energyImpact?: NativePoseEnergyImpact;
  formationSegmentAccuracy?: number;
  transitionIntervalAccuracy?: number;
  maxNormalizedMatchDistance?: number;
  maxTimestampDeltaSeconds?: number;
}

export function evaluateNativePoseCase(
  options: EvaluateNativePoseCaseOptions,
): NativePoseCaseEvaluation {
  const lastTrackByIdentity = new Map<string, string>();
  const tracksByIdentity = new Map<string, Set<string>>();
  let identitySwitches = 0;
  let expectedObservations = 0;
  let missedObservations = 0;
  let reviewFrames = 0;
  const footErrors: number[] = [];
  const maxDistance = options.maxNormalizedMatchDistance ?? 0.2;
  const timestampTolerance = options.maxTimestampDeltaSeconds ??
    Math.min(0.25, 0.5 / Math.max(options.response.sampleFps, 0.2));
  const usedPredictionFrameIndexes = new Set<number>();

  for (const truthFrame of options.groundTruthFrames) {
    const expectedPersons = truthFrame.persons.filter((person) =>
      person.expectedDetection ?? person.state !== "out-of-frame",
    );
    const predictedMatch = findFrameNearTimestamp(
      options.response.frames,
      truthFrame.timestamp,
      timestampTolerance,
      usedPredictionFrameIndexes,
    );
    expectedObservations += expectedPersons.length;
    if (!predictedMatch) {
      missedObservations += expectedPersons.length;
      reviewFrames += 1;
      continue;
    }
    usedPredictionFrameIndexes.add(predictedMatch.index);
    const predicted = predictedMatch.frame;
    const activePredictions = predicted.persons.filter(
      (person) => person.trackingState !== "lost",
    );
    const matches = minimumDistanceAssignment(
      expectedPersons.map((person) =>
        normalizePoint(person.footPoint, truthFrame.imageSize)
      ),
      activePredictions.map((person) =>
        normalizePoint(person.footPoint, predicted.imageSize)
      ),
      maxDistance,
    );
    missedObservations += expectedPersons.length - matches.length;
    if (predicted.needsReview || matches.length < expectedPersons.length) {
      reviewFrames += 1;
    }

    for (const match of matches) {
      const truthPerson = expectedPersons[match.truthIndex];
      footErrors.push(match.distance);
      const trackId = activePredictions[match.predictionIndex].trackId;
      const previousTrack = lastTrackByIdentity.get(truthPerson.identity);
      if (previousTrack && previousTrack !== trackId) identitySwitches += 1;
      lastTrackByIdentity.set(truthPerson.identity, trackId);
      const tracks = tracksByIdentity.get(truthPerson.identity) ?? new Set<string>();
      tracks.add(trackId);
      tracksByIdentity.set(truthPerson.identity, tracks);
    }
  }

  const trackFragments = [...tracksByIdentity.values()].reduce(
    (total, tracks) => total + Math.max(0, tracks.size - 1),
    0,
  );

  return {
    caseId: options.caseId,
    engine: options.response.engine,
    complete:
      options.expectedFrameCount > 0 &&
      options.groundTruthFrames.length === options.expectedFrameCount &&
      usedPredictionFrameIndexes.size === options.expectedFrameCount &&
      options.groundTruthFrames.every(
        (frame) => frame.persons.length === options.expectedPeople,
      ),
    identitySwitches,
    trackFragments,
    missedPeopleRate: expectedObservations > 0
      ? missedObservations / expectedObservations
      : 1,
    meanFootPointError: meanOrNull(footErrors),
    formationSegmentAccuracy: options.formationSegmentAccuracy ?? null,
    transitionIntervalAccuracy: options.transitionIntervalAccuracy ?? null,
    needsReviewRate: options.groundTruthFrames.length > 0
      ? reviewFrames / options.groundTruthFrames.length
      : 1,
    processingSecondsPerVideoMinute:
      options.processingTimeSeconds !== undefined && options.durationSeconds > 0
        ? options.processingTimeSeconds / (options.durationSeconds / 60)
        : null,
    peakMemoryMB: options.peakMemoryMB ?? null,
    energyImpact: options.energyImpact ?? "unknown",
  };
}

export function aggregateNativePoseEvaluation(
  results: NativePoseCaseEvaluation[],
): NativePoseEngineAggregate[] {
  const seen = new Set<string>();
  for (const result of results) {
    const key = `${result.engine}:${result.caseId}`;
    if (seen.has(key)) {
      throw new Error(`duplicate native pose evaluation record: ${key}`);
    }
    seen.add(key);
  }
  const present = new Set(results.map((result) => result.engine));
  return NATIVE_POSE_ENGINES.filter((engine) => present.has(engine)).map((engine) => {
    const engineResults = results.filter((result) => result.engine === engine);
    return {
      engine,
      caseIds: unique(engineResults.map((result) => result.caseId)),
      completeCaseIds: unique(
        engineResults
          .filter((result) => result.complete && hasCompleteCaseMetrics(result))
          .map((result) => result.caseId),
      ),
      identitySwitches: sum(engineResults.map((result) => result.identitySwitches)),
      trackFragments: sum(engineResults.map((result) => result.trackFragments)),
      meanMissedPeopleRate: meanOrZero(engineResults.map((result) => result.missedPeopleRate)),
      meanFootPointError: meanNullable(engineResults.map((result) => result.meanFootPointError)),
      meanFormationSegmentAccuracy: meanNullable(
        engineResults.map((result) => result.formationSegmentAccuracy),
      ),
      meanTransitionIntervalAccuracy: meanNullable(
        engineResults.map((result) => result.transitionIntervalAccuracy),
      ),
      meanNeedsReviewRate: meanOrZero(engineResults.map((result) => result.needsReviewRate)),
      meanProcessingSecondsPerVideoMinute: meanNullable(
        engineResults.map((result) => result.processingSecondsPerVideoMinute),
      ),
      peakMemoryMB: maxNullable(engineResults.map((result) => result.peakMemoryMB)),
      energyImpact: worstEnergyImpact(engineResults.map((result) => result.energyImpact)),
    };
  });
}

export function selectNativePoseEngine(
  aggregates: NativePoseEngineAggregate[],
  thresholds: NativePoseAcceptanceThresholds,
): NativePoseEngineDecision {
  const required = unique(thresholds.requiredCaseIds);
  const engines = new Set(aggregates.map((aggregate) => aggregate.engine));
  // Paired comparison: at least two distinct known engines, one aggregate each.
  const hasPairedEngines =
    aggregates.length >= 2 &&
    engines.size === aggregates.length &&
    aggregates.every((aggregate) => NATIVE_POSE_ENGINES.includes(aggregate.engine));
  const evidenceComplete = hasPairedEngines && aggregates.every((aggregate) =>
    required.every((caseId) => aggregate.completeCaseIds.includes(caseId)) &&
    hasCompleteMetrics(aggregate),
  );
  if (!evidenceComplete || required.length === 0) {
    return {
      status: "insufficient-evidence",
      reason: "At least two engines, each with complete paired results for every configured case, are required.",
    };
  }

  const qualified = aggregates.filter((aggregate) =>
    qualifies(aggregate, thresholds, required.length),
  );
  if (qualified.length === 0) {
    return {
      status: "no-qualified-engine",
      reason: "No engine meets the controlled-video acceptance thresholds.",
    };
  }

  qualified.sort(compareQualityFirst);
  return {
    status: "selected",
    selectedEngine: qualified[0].engine,
    reason:
      "Selected lexicographically by identity continuity, recall, foot-point error, review rate, then runtime, memory, and energy.",
  };
}

function qualifies(
  aggregate: NativePoseEngineAggregate,
  thresholds: NativePoseAcceptanceThresholds,
  caseCount: number,
): boolean {
  return aggregate.identitySwitches / caseCount <= thresholds.maxIdentitySwitchesPerCase &&
    aggregate.meanMissedPeopleRate <= thresholds.maxMissedPeopleRate &&
    aggregate.meanFootPointError !== null &&
    aggregate.meanFootPointError <= thresholds.maxMeanFootPointError &&
    aggregate.meanNeedsReviewRate <= thresholds.maxNeedsReviewRate;
}

function compareQualityFirst(
  a: NativePoseEngineAggregate,
  b: NativePoseEngineAggregate,
): number {
  return firstNonZero([
    a.identitySwitches - b.identitySwitches,
    a.trackFragments - b.trackFragments,
    a.meanMissedPeopleRate - b.meanMissedPeopleRate,
    nullableAsInfinity(a.meanFootPointError) - nullableAsInfinity(b.meanFootPointError),
    a.meanNeedsReviewRate - b.meanNeedsReviewRate,
    nullableAsInfinity(a.meanProcessingSecondsPerVideoMinute) -
      nullableAsInfinity(b.meanProcessingSecondsPerVideoMinute),
    nullableAsInfinity(a.peakMemoryMB) - nullableAsInfinity(b.peakMemoryMB),
    energyRank(a.energyImpact) - energyRank(b.energyImpact),
  ]) || a.engine.localeCompare(b.engine);
}

function normalizePoint(
  point: NativePosePoint,
  imageSize: { width: number; height: number },
): NativePosePoint {
  return {
    x: imageSize.width > 0 ? point.x / imageSize.width : point.x,
    y: imageSize.height > 0 ? point.y / imageSize.height : point.y,
  };
}

function findFrameNearTimestamp(
  frames: NativePoseAnalysisResponse["frames"],
  timestamp: number,
  tolerance: number,
  excludedIndexes: Set<number>,
): { frame: NativePoseAnalysisResponse["frames"][number]; index: number } | undefined {
  let best: { frame: NativePoseAnalysisResponse["frames"][number]; index: number } | undefined;
  let bestDelta = Infinity;
  for (const [index, frame] of frames.entries()) {
    if (excludedIndexes.has(index)) continue;
    const delta = Math.abs(frame.timestamp - timestamp);
    if (delta <= tolerance && delta < bestDelta) {
      best = { frame, index };
      bestDelta = delta;
    }
  }
  return best;
}

function hasCompleteMetrics(aggregate: NativePoseEngineAggregate): boolean {
  return isFiniteNonNegative(aggregate.identitySwitches) &&
    isFiniteNonNegative(aggregate.trackFragments) &&
    isFiniteRate(aggregate.meanMissedPeopleRate) &&
    isFiniteNonNegative(aggregate.meanFootPointError) &&
    isFiniteRate(aggregate.meanFormationSegmentAccuracy) &&
    isFiniteRate(aggregate.meanTransitionIntervalAccuracy) &&
    isFiniteRate(aggregate.meanNeedsReviewRate) &&
    isFiniteNonNegative(aggregate.meanProcessingSecondsPerVideoMinute) &&
    isFiniteNonNegative(aggregate.peakMemoryMB) &&
    isMeasuredEnergyImpact(aggregate.energyImpact);
}

function hasCompleteCaseMetrics(result: NativePoseCaseEvaluation): boolean {
  return isFiniteNonNegative(result.identitySwitches) &&
    isFiniteNonNegative(result.trackFragments) &&
    isFiniteRate(result.missedPeopleRate) &&
    isFiniteNonNegative(result.meanFootPointError) &&
    isFiniteRate(result.formationSegmentAccuracy) &&
    isFiniteRate(result.transitionIntervalAccuracy) &&
    isFiniteRate(result.needsReviewRate) &&
    isFiniteNonNegative(result.processingSecondsPerVideoMinute) &&
    isFiniteNonNegative(result.peakMemoryMB) &&
    isMeasuredEnergyImpact(result.energyImpact);
}

function isFiniteNonNegative(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFiniteRate(value: number | null): value is number {
  return isFiniteNonNegative(value) && value <= 1;
}

function isMeasuredEnergyImpact(value: unknown): value is Exclude<NativePoseEnergyImpact, "unknown"> {
  return value === "low" || value === "medium" || value === "high";
}

interface DistanceMatch {
  truthIndex: number;
  predictionIndex: number;
  distance: number;
}

function minimumDistanceAssignment(
  truthPoints: NativePosePoint[],
  predictionPoints: NativePosePoint[],
  maximumDistance: number,
): DistanceMatch[] {
  const initial = { matched: 0, distance: 0, pairs: [] as DistanceMatch[] };
  let assignments = new Map<number, typeof initial>([[0, initial]]);

  for (const [truthIndex, truthPoint] of truthPoints.entries()) {
    const next = new Map(assignments);
    for (const [usedMask, assignment] of assignments) {
      for (const [predictionIndex, predictionPoint] of predictionPoints.entries()) {
        const predictionBit = 1 << predictionIndex;
        if ((usedMask & predictionBit) !== 0) continue;
        const candidateDistance = distance(truthPoint, predictionPoint);
        if (candidateDistance > maximumDistance) continue;
        const candidate = {
          matched: assignment.matched + 1,
          distance: assignment.distance + candidateDistance,
          pairs: [
            ...assignment.pairs,
            { truthIndex, predictionIndex, distance: candidateDistance },
          ],
        };
        const nextMask = usedMask | predictionBit;
        const current = next.get(nextMask);
        if (!current || isBetterDistanceAssignment(candidate, current)) {
          next.set(nextMask, candidate);
        }
      }
    }
    assignments = next;
  }

  return [...assignments.values()].reduce((best, candidate) =>
    isBetterDistanceAssignment(candidate, best) ? candidate : best
  , initial).pairs;
}

function isBetterDistanceAssignment(
  candidate: { matched: number; distance: number },
  current: { matched: number; distance: number },
): boolean {
  return candidate.matched > current.matched ||
    (candidate.matched === current.matched && candidate.distance < current.distance);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function meanOrZero(values: number[]): number {
  return values.length > 0 ? sum(values) / values.length : 0;
}

function meanOrNull(values: number[]): number | null {
  return values.length > 0 ? sum(values) / values.length : null;
}

function meanNullable(values: Array<number | null>): number | null {
  return meanOrNull(values.filter((value): value is number => value !== null));
}

function maxNullable(values: Array<number | null>): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length > 0 ? Math.max(...present) : null;
}

function worstEnergyImpact(values: NativePoseEnergyImpact[]): NativePoseEnergyImpact {
  if (values.length === 0 || values.some((value) => !isMeasuredEnergyImpact(value))) {
    return "unknown";
  }
  return values.reduce<NativePoseEnergyImpact>((worst, value) =>
    energyRank(value) > energyRank(worst) ? value : worst
  , "low");
}

function energyRank(value: NativePoseEnergyImpact): number {
  return { unknown: 4, high: 3, medium: 2, low: 1 }[value];
}

function firstNonZero(values: number[]): number {
  return values.find((value) => value !== 0 && !Number.isNaN(value)) ?? 0;
}

function nullableAsInfinity(value: number | null): number {
  return value ?? Infinity;
}
