export type AICandidateSource =
  | "ankle_midpoint"
  | "bbox_bottom_center"
  | "fallback_center"
  | "head_assisted_floor_estimate";

export type AIRecognitionEngine = "mediapipe-web" | "docker-yolo-pose";

export type AICandidateReason =
  | "calibrated_homography"
  | "uncalibrated_linear"
  | "calibrated_out_of_bounds_clamped"
  | "invalid_coords";

export interface AICandidatePoint {
  x: number;
  y: number;
}

export interface AICandidate {
  id: number;
  x: number;
  y: number;
  confidence: number;
  source: AICandidateSource;
  rawImagePoint: AICandidatePoint;
  stagePoint: AICandidatePoint;
  originalStagePoint?: AICandidatePoint;
  reason: AICandidateReason;
  calibrated: boolean;
}

export interface CandidateKeypoint {
  x: number;
  y: number;
  visibility: number;
}

export interface CandidatePoseInput {
  keypoints: ReadonlyArray<CandidateKeypoint>;
  score: number;
}

export type RejectedAICandidateReason =
  | "fallback_center"
  | "invalid_raw_point"
  | "invalid_stage_point"
  | "stage_out_of_bounds"
  | "duplicate_stage_point"
  | "overflow_expected_people";

export interface RejectedAICandidate {
  id: number;
  reason: RejectedAICandidateReason;
  confidence: number;
  source?: AICandidateSource;
  rawImagePoint?: AICandidatePoint;
  stagePoint?: AICandidatePoint;
}

export interface AICandidateRunSummary {
  engine: AIRecognitionEngine;
  model?: string;
  serviceLatencyMs?: number;
  fallbackUsed?: boolean;
  error?: string;
  rawDetected: number;
  acceptedCount: number;
  expectedPeople: number;
  calibrated: boolean;
  degradedCount: number;
  rejected: RejectedAICandidate[];
}

export interface StageProjection {
  stagePoint: AICandidatePoint;
  calibrated: boolean;
  reason: AICandidateReason;
}

export interface BuildAICandidatesOptions {
  persons: ReadonlyArray<CandidatePoseInput>;
  expectedPeople: number;
  imageWidth: number;
  imageHeight: number;
  projectPoint: (point: AICandidatePoint) => StageProjection;
  minStageDistance?: number;
  stageBoundsTolerance?: number;
  engine?: AIRecognitionEngine;
  model?: string;
  serviceLatencyMs?: number;
  fallbackUsed?: boolean;
}

interface ScoredCandidate extends AICandidate {
  qualityScore: number;
}

const KP_LEFT_HIP = 23;
const KP_RIGHT_HIP = 24;
const KP_LEFT_KNEE = 25;
const KP_RIGHT_KNEE = 26;
const KP_LEFT_ANKLE = 27;
const KP_RIGHT_ANKLE = 28;
const VISIBILITY_THRESHOLD = 0.5;
const DEFAULT_MIN_STAGE_DISTANCE = 4;
const DEFAULT_STAGE_BOUNDS_TOLERANCE = 3;
const OUT_OF_BOUNDS_CONFIDENCE_FACTOR = 0.65;

export function buildFilteredAICandidates(
  options: BuildAICandidatesOptions,
): { candidates: AICandidate[]; summary: AICandidateRunSummary } {
  const {
    persons,
    expectedPeople,
    projectPoint,
    minStageDistance = DEFAULT_MIN_STAGE_DISTANCE,
    stageBoundsTolerance = DEFAULT_STAGE_BOUNDS_TOLERANCE,
    engine = "mediapipe-web",
    model,
    serviceLatencyMs,
    fallbackUsed = false,
  } = options;

  const rejected: RejectedAICandidate[] = [];
  const scored: ScoredCandidate[] = [];
  let calibrated = false;

  persons.forEach((person, index) => {
    const id = index + 1;
    const bottomCenter = computeBottomCenter(person.keypoints);

    if (bottomCenter.source === "fallback_center") {
      rejected.push({
        id,
        reason: "fallback_center",
        confidence: person.score,
        source: bottomCenter.source,
      });
      return;
    }

    if (!isNormalizedFinitePoint(bottomCenter)) {
      rejected.push({
        id,
        reason: "invalid_raw_point",
        confidence: person.score,
        source: bottomCenter.source,
        rawImagePoint: { x: bottomCenter.x, y: bottomCenter.y },
      });
      return;
    }

    const projection = projectPoint({ x: bottomCenter.x, y: bottomCenter.y });
    calibrated ||= projection.calibrated;

    if (!isFinitePoint(projection.stagePoint)) {
      rejected.push({
        id,
        reason: "invalid_stage_point",
        confidence: person.score,
        source: bottomCenter.source,
        rawImagePoint: { x: bottomCenter.x, y: bottomCenter.y },
        stagePoint: projection.stagePoint,
      });
      return;
    }

    const outOfBounds = !isStagePointInBounds(
      projection.stagePoint,
      stageBoundsTolerance,
    );
    const stagePoint = outOfBounds
      ? resolveOutOfBoundsStagePoint(projection.stagePoint, bottomCenter)
      : projection.stagePoint;
    const confidence = outOfBounds
      ? round3(person.score * OUT_OF_BOUNDS_CONFIDENCE_FACTOR)
      : person.score;

    scored.push({
      id,
      x: round3(stagePoint.x / 100),
      y: round3(stagePoint.y / 100),
      confidence,
      source: bottomCenter.source,
      rawImagePoint: { x: bottomCenter.x, y: bottomCenter.y },
      stagePoint,
      originalStagePoint: outOfBounds ? projection.stagePoint : undefined,
      reason: outOfBounds
        ? "calibrated_out_of_bounds_clamped"
        : projection.reason,
      calibrated: projection.calibrated,
      qualityScore: scorePose(person) * (outOfBounds ? OUT_OF_BOUNDS_CONFIDENCE_FACTOR : 1),
    });
  });

  scored.sort((a, b) => b.qualityScore - a.qualityScore);

  const accepted: ScoredCandidate[] = [];
  for (const candidate of scored) {
    if (
      accepted.some(
        (existing) =>
          distance(existing.stagePoint, candidate.stagePoint) < minStageDistance,
      )
    ) {
      rejected.push({
        id: candidate.id,
        reason: "duplicate_stage_point",
        confidence: candidate.confidence,
        source: candidate.source,
        rawImagePoint: candidate.rawImagePoint,
        stagePoint: candidate.stagePoint,
      });
      continue;
    }

    if (accepted.length >= expectedPeople) {
      rejected.push({
        id: candidate.id,
        reason: "overflow_expected_people",
        confidence: candidate.confidence,
        source: candidate.source,
        rawImagePoint: candidate.rawImagePoint,
        stagePoint: candidate.stagePoint,
      });
      continue;
    }

    accepted.push(candidate);
  }

  const candidates = accepted
    .sort((a, b) => a.stagePoint.x - b.stagePoint.x)
    .map(({ qualityScore: _qualityScore, ...candidate }, index) => ({
      ...candidate,
      id: index + 1,
    }));

  return {
    candidates,
    summary: {
      engine,
      model,
      serviceLatencyMs,
      fallbackUsed,
      rawDetected: persons.length,
      acceptedCount: candidates.length,
      expectedPeople,
      calibrated,
      degradedCount: countDegradedCandidates(candidates),
      rejected,
    },
  };
}

export function filterProjectedAICandidates(
  inputCandidates: ReadonlyArray<AICandidate>,
  options: {
    rawDetected: number;
    expectedPeople: number;
    calibrated: boolean;
    minStageDistance?: number;
    stageBoundsTolerance?: number;
    engine?: AIRecognitionEngine;
    model?: string;
    serviceLatencyMs?: number;
    fallbackUsed?: boolean;
  },
): { candidates: AICandidate[]; summary: AICandidateRunSummary } {
  const {
    rawDetected,
    expectedPeople,
    calibrated,
    minStageDistance = DEFAULT_MIN_STAGE_DISTANCE,
    stageBoundsTolerance = DEFAULT_STAGE_BOUNDS_TOLERANCE,
    engine = "mediapipe-web",
    model,
    serviceLatencyMs,
    fallbackUsed = false,
  } = options;
  const rejected: RejectedAICandidate[] = [];

  const eligible: AICandidate[] = [];
  for (const candidate of inputCandidates) {
    if (candidate.source === "fallback_center") {
      rejected.push(toRejected(candidate, "fallback_center"));
      continue;
    }

    if (!isFinitePoint(candidate.rawImagePoint)) {
      rejected.push(toRejected(candidate, "invalid_raw_point"));
      continue;
    }

    if (!isFinitePoint(candidate.stagePoint)) {
      rejected.push(toRejected(candidate, "invalid_stage_point"));
      continue;
    }

    if (!isStagePointInBounds(candidate.stagePoint, stageBoundsTolerance)) {
      eligible.push(degradeOutOfBoundsCandidate(candidate));
      continue;
    }

    eligible.push(candidate);
  }

  eligible.sort((a, b) => scoreProjectedCandidate(b) - scoreProjectedCandidate(a));

  const accepted: AICandidate[] = [];
  for (const candidate of eligible) {
    if (
      accepted.some(
        (existing) =>
          distance(existing.stagePoint, candidate.stagePoint) < minStageDistance,
      )
    ) {
      rejected.push(toRejected(candidate, "duplicate_stage_point"));
      continue;
    }

    if (accepted.length >= expectedPeople) {
      rejected.push(toRejected(candidate, "overflow_expected_people"));
      continue;
    }

    accepted.push(candidate);
  }

  const candidates = accepted
    .sort((a, b) => a.stagePoint.x - b.stagePoint.x)
    .map((candidate, index) => ({ ...candidate, id: index + 1 }));

  return {
    candidates,
    summary: {
      engine,
      model,
      serviceLatencyMs,
      fallbackUsed,
      rawDetected,
      acceptedCount: candidates.length,
      expectedPeople,
      calibrated,
      degradedCount: countDegradedCandidates(candidates),
      rejected,
    },
  };
}

export function shouldWarnCalibrationProjection(
  summary: AICandidateRunSummary | null,
): boolean {
  return Boolean(
    summary?.calibrated &&
    summary.acceptedCount > 0 &&
    summary.degradedCount > 0,
  );
}

function computeBottomCenter(
  keypoints: ReadonlyArray<CandidateKeypoint>,
): AICandidatePoint & { source: AICandidateSource } {
  const leftAnkle = keypoints[KP_LEFT_ANKLE];
  const rightAnkle = keypoints[KP_RIGHT_ANKLE];

  if (
    leftAnkle &&
    rightAnkle &&
    leftAnkle.visibility > VISIBILITY_THRESHOLD &&
    rightAnkle.visibility > VISIBILITY_THRESHOLD
  ) {
    return {
      x: (leftAnkle.x + rightAnkle.x) / 2,
      y: (leftAnkle.y + rightAnkle.y) / 2,
      source: "ankle_midpoint",
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasVisible = false;

  for (const kp of keypoints) {
    if (kp.visibility > VISIBILITY_THRESHOLD) {
      minX = Math.min(minX, kp.x);
      maxX = Math.max(maxX, kp.x);
      maxY = Math.max(maxY, kp.y);
      hasVisible = true;
    }
  }

  if (hasVisible) {
    return {
      x: (minX + maxX) / 2,
      y: maxY,
      source: "bbox_bottom_center",
    };
  }

  return { x: 0.5, y: 0.5, source: "fallback_center" };
}

function scorePose(person: CandidatePoseInput): number {
  const visibleCount = person.keypoints.filter(
    (kp) => kp.visibility > VISIBILITY_THRESHOLD,
  ).length;
  const visibleRatio =
    person.keypoints.length > 0 ? visibleCount / person.keypoints.length : 0;
  const lowerBodyIndices = [
    KP_LEFT_HIP,
    KP_RIGHT_HIP,
    KP_LEFT_KNEE,
    KP_RIGHT_KNEE,
    KP_LEFT_ANKLE,
    KP_RIGHT_ANKLE,
  ];
  const lowerVisible = lowerBodyIndices.filter(
    (index) => person.keypoints[index]?.visibility > VISIBILITY_THRESHOLD,
  ).length;
  const lowerBodyRatio = lowerVisible / lowerBodyIndices.length;

  return person.score * (0.5 + visibleRatio * 0.2 + lowerBodyRatio * 0.3);
}

function isNormalizedFinitePoint(point: AICandidatePoint): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= 0 &&
    point.x <= 1 &&
    point.y >= 0 &&
    point.y <= 1
  );
}

function isFinitePoint(point: AICandidatePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function isStagePointInBounds(
  point: AICandidatePoint,
  tolerance: number,
): boolean {
  return (
    point.x >= -tolerance &&
    point.x <= 100 + tolerance &&
    point.y >= -tolerance &&
    point.y <= 100 + tolerance
  );
}

function clampStagePoint(point: AICandidatePoint): AICandidatePoint {
  return {
    x: clamp(point.x, 0, 100),
    y: clamp(point.y, 0, 100),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function distance(a: AICandidatePoint, b: AICandidatePoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function toRejected(
  candidate: AICandidate,
  reason: RejectedAICandidateReason,
): RejectedAICandidate {
  return {
    id: candidate.id,
    reason,
    confidence: candidate.confidence,
    source: candidate.source,
    rawImagePoint: candidate.rawImagePoint,
    stagePoint: candidate.stagePoint,
  };
}

function degradeOutOfBoundsCandidate(candidate: AICandidate): AICandidate {
  const stagePoint = resolveOutOfBoundsStagePoint(
    candidate.stagePoint,
    candidate.rawImagePoint,
  );
  return {
    ...candidate,
    x: round3(stagePoint.x / 100),
    y: round3(stagePoint.y / 100),
    confidence: round3(candidate.confidence * OUT_OF_BOUNDS_CONFIDENCE_FACTOR),
    stagePoint,
    originalStagePoint: candidate.originalStagePoint ?? candidate.stagePoint,
    reason: "calibrated_out_of_bounds_clamped",
  };
}

function resolveOutOfBoundsStagePoint(
  stagePoint: AICandidatePoint,
  rawImagePoint: AICandidatePoint,
): AICandidatePoint {
  if (isNormalizedFinitePoint(rawImagePoint)) {
    return {
      x: round3(rawImagePoint.x * 100),
      y: round3(rawImagePoint.y * 100),
    };
  }

  return clampStagePoint(stagePoint);
}

function countDegradedCandidates(candidates: ReadonlyArray<AICandidate>): number {
  return candidates.filter(
    (candidate) => candidate.reason === "calibrated_out_of_bounds_clamped",
  ).length;
}

function scoreProjectedCandidate(candidate: AICandidate): number {
  const sourceWeight =
    candidate.source === "ankle_midpoint"
      ? 1
      : candidate.source === "bbox_bottom_center"
        ? 0.75
        : candidate.source === "head_assisted_floor_estimate"
          ? 0.45
          : 0.25;
  return candidate.confidence * sourceWeight;
}
