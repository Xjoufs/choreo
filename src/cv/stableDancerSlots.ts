import type { FormationReviewObservation } from "./formationReviewIssues";
import type {
  NativePoseBBox,
  NativePoseTrackingState,
} from "../types/nativePose";

export interface StableDancerDetection {
  trackId: string;
  x: number;
  y: number;
  bbox: NativePoseBBox;
  confidence: number;
  identityConfidence: number;
  trackingState: NativePoseTrackingState;
  needsReview: boolean;
}

export interface StableDancerInputFrame {
  timestamp: number;
  detections: StableDancerDetection[];
}

export interface StableDancerSlotSample {
  dancerId: number;
  detection?: StableDancerDetection;
  trackingState: NativePoseTrackingState;
  identityConfidence: number;
}

export interface StableDancerOutputFrame {
  timestamp: number;
  slots: StableDancerSlotSample[];
  unassignedDetections: StableDancerDetection[];
  reviewObservations: FormationReviewObservation[];
}

interface StagePosition {
  x: number;
  y: number;
}

interface SlotState {
  dancerId: number;
  positions: StagePosition[];
  bbox?: NativePoseBBox;
  trackId?: string;
}

interface AssignmentResult {
  cost: number;
  detectionIndexes: Array<number | undefined>;
}

interface ProvisionalExtra {
  position: StagePosition;
  samples: number;
  timestamp: number;
}

interface ExtraMatchResult {
  matches: number;
  distance: number;
  previousIndexes: Array<number | undefined>;
}

const MIN_DETECTION_CONFIDENCE = 0.2;
const MAX_STAGE_DISTANCE = 35;
const AMBIGUITY_MARGIN = 0.08;
const PERSISTENT_EXTRA_SAMPLES = 2;
const UNMATCHED_SLOT_COST = 0.6;

export function buildStableDancerFrames(
  frames: StableDancerInputFrame[],
  expectedPeople: number,
  sampleFps: number,
): StableDancerOutputFrame[] {
  if (!Number.isInteger(expectedPeople) || expectedPeople < 1 || expectedPeople > 8) {
    throw new Error("Stable dancer assignment supports 1 through 8 dancers.");
  }

  const sortedFrames = frames
    .map((frame) => ({
      timestamp: frame.timestamp,
      detections: frame.detections.map(cloneDetection),
    }))
    .sort((first, second) => first.timestamp - second.timestamp);

  return assignFrames(sortedFrames, expectedPeople, sampleFps);
}

function assignFrames(
  frames: StableDancerInputFrame[],
  expectedPeople: number,
  sampleFps: number,
): StableDancerOutputFrame[] {
  const slots: SlotState[] = Array.from({ length: expectedPeople }, (_, index) => ({
    dancerId: index + 1,
    positions: [],
  }));
  let initialized = false;
  let provisionalExtras: ProvisionalExtra[] = [];

  return frames.map((frame) => {
    const candidates = frame.detections
      .filter((detection) => (
        detection.trackingState !== "lost"
        && detection.confidence >= MIN_DETECTION_CONFIDENCE
      ))
      .sort((first, second) => detectionScore(second) - detectionScore(first))
      .slice(0, expectedPeople + 1);
    const assignedDetectionIndexes = new Set<number>();
    const slotDetections = new Map<number, StableDancerDetection>();
    const reviewObservations: FormationReviewObservation[] = [];

    if (!initialized && candidates.length > 0) {
      const leftToRight = candidates
        .map((detection, candidateIndex) => ({ detection, candidateIndex }))
        .sort((first, second) => first.detection.x - second.detection.x);

      for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
        const initial = leftToRight[slotIndex];
        if (!initial) {
          reviewObservations.push(missingObservation(frame.timestamp, slots[slotIndex]));
          continue;
        }
        assignedDetectionIndexes.add(initial.candidateIndex);
        slotDetections.set(slotIndex, initial.detection);
        updateSlot(slots[slotIndex], initial.detection);
        addDetectionObservations(
          reviewObservations,
          frame.timestamp,
          slots[slotIndex],
          initial.detection,
          false,
        );
      }
      initialized = true;
    } else if (initialized) {
      const assignment = solveSlotAssignment(slots, candidates);
      for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
        const detectionIndex = assignment.detectionIndexes[slotIndex];
        if (detectionIndex === undefined) {
          reviewObservations.push(missingObservation(frame.timestamp, slots[slotIndex]));
          continue;
        }

        const detection = candidates[detectionIndex];
        const ambiguous = isAmbiguousAssignment(slots[slotIndex], candidates);
        assignedDetectionIndexes.add(detectionIndex);
        slotDetections.set(slotIndex, detection);
        updateSlot(slots[slotIndex], detection);
        addDetectionObservations(
          reviewObservations,
          frame.timestamp,
          slots[slotIndex],
          detection,
          ambiguous,
        );
      }
    }

    const unassignedDetections = candidates.filter(
      (_, candidateIndex) => !assignedDetectionIndexes.has(candidateIndex),
    );
    const extraResult = updateProvisionalExtras(
      provisionalExtras,
      unassignedDetections,
      frame.timestamp,
      sampleFps,
    );
    provisionalExtras = extraResult.extras;
    reviewObservations.push(...extraResult.observations);

    return {
      timestamp: frame.timestamp,
      slots: slots.map((slot, slotIndex) => {
        const detection = slotDetections.get(slotIndex);
        return {
          dancerId: slot.dancerId,
          detection,
          trackingState: detection?.trackingState ?? "lost",
          identityConfidence: detection?.identityConfidence ?? 0,
        };
      }),
      unassignedDetections,
      reviewObservations,
    };
  });
}

function solveSlotAssignment(
  slots: SlotState[],
  detections: StableDancerDetection[],
): AssignmentResult {
  const memo = new Map<string, AssignmentResult>();

  function visit(slotIndex: number, usedMask: number): AssignmentResult {
    if (slotIndex === slots.length) {
      return { cost: 0, detectionIndexes: [] };
    }

    const key = `${slotIndex}:${usedMask}`;
    const cached = memo.get(key);
    if (cached) return cached;

    const unmatchedTail = visit(slotIndex + 1, usedMask);
    let best: AssignmentResult = {
      cost: UNMATCHED_SLOT_COST + unmatchedTail.cost,
      detectionIndexes: [undefined, ...unmatchedTail.detectionIndexes],
    };

    for (let detectionIndex = 0; detectionIndex < detections.length; detectionIndex += 1) {
      const detectionBit = 1 << detectionIndex;
      if ((usedMask & detectionBit) !== 0) continue;

      const pairCost = assignmentCost(slots[slotIndex], detections[detectionIndex]);
      if (!Number.isFinite(pairCost)) continue;

      const tail = visit(slotIndex + 1, usedMask | detectionBit);
      const totalCost = pairCost + tail.cost;
      if (totalCost < best.cost) {
        best = {
          cost: totalCost,
          detectionIndexes: [detectionIndex, ...tail.detectionIndexes],
        };
      }
    }

    memo.set(key, best);
    return best;
  }

  return visit(0, 0);
}

function assignmentCost(slot: SlotState, detection: StableDancerDetection): number {
  if (slot.positions.length === 0) {
    return 0.2 + (1 - detection.identityConfidence) * 0.15;
  }

  const predicted = predictPosition(slot);
  const stageDistance = distance(predicted, detection) / 100;
  if (slot.trackId !== detection.trackId && stageDistance > MAX_STAGE_DISTANCE / 100) {
    return Number.POSITIVE_INFINITY;
  }

  const sameTrackBonus = slot.trackId === detection.trackId ? -0.45 : 0;
  const bboxCost = slot.bbox ? 1 - intersectionOverUnion(slot.bbox, detection.bbox) : 1;
  const confidenceCost = (1 - detection.identityConfidence) * 0.15;
  return stageDistance * 0.65 + bboxCost * 0.2 + confidenceCost + sameTrackBonus;
}

function isAmbiguousAssignment(
  slot: SlotState,
  detections: StableDancerDetection[],
): boolean {
  const finiteCosts = detections
    .map((detection) => assignmentCost(slot, detection))
    .filter(Number.isFinite)
    .sort((first, second) => first - second);
  return finiteCosts.length > 1 && finiteCosts[1] - finiteCosts[0] < AMBIGUITY_MARGIN;
}

function updateProvisionalExtras(
  previous: ProvisionalExtra[],
  detections: StableDancerDetection[],
  timestamp: number,
  sampleFps: number,
): { extras: ProvisionalExtra[]; observations: FormationReviewObservation[] } {
  const maxSampleGap = 1.5 / Math.max(sampleFps, 0.1);
  const continuable = previous.filter(
    (extra) => timestamp - extra.timestamp >= 0 && timestamp - extra.timestamp <= maxSampleGap,
  );
  const matches = solveExtraContinuation(continuable, detections);
  const extras = detections.map((detection, detectionIndex) => {
    const previousIndex = matches.previousIndexes[detectionIndex];
    return {
      position: { x: detection.x, y: detection.y },
      samples: previousIndex === undefined ? 1 : continuable[previousIndex].samples + 1,
      timestamp,
    };
  });
  const observations = extras.flatMap((extra, index) => (
    extra.samples >= PERSISTENT_EXTRA_SAMPLES
      ? [{
          timestamp,
          reason: "extra-detection" as const,
          confidence: detections[index].identityConfidence,
          sourceTrackId: detections[index].trackId,
        }]
      : []
  ));

  return { extras, observations };
}

function solveExtraContinuation(
  previous: ProvisionalExtra[],
  detections: StableDancerDetection[],
): ExtraMatchResult {
  const memo = new Map<string, ExtraMatchResult>();

  function visit(detectionIndex: number, usedMask: number): ExtraMatchResult {
    if (detectionIndex === detections.length) {
      return { matches: 0, distance: 0, previousIndexes: [] };
    }

    const key = `${detectionIndex}:${usedMask}`;
    const cached = memo.get(key);
    if (cached) return cached;

    const unmatchedTail = visit(detectionIndex + 1, usedMask);
    let best: ExtraMatchResult = {
      matches: unmatchedTail.matches,
      distance: unmatchedTail.distance,
      previousIndexes: [undefined, ...unmatchedTail.previousIndexes],
    };

    for (let previousIndex = 0; previousIndex < previous.length; previousIndex += 1) {
      const previousBit = 1 << previousIndex;
      if ((usedMask & previousBit) !== 0) continue;

      const stageDistance = distance(previous[previousIndex].position, detections[detectionIndex]);
      if (stageDistance > MAX_STAGE_DISTANCE) continue;

      const tail = visit(detectionIndex + 1, usedMask | previousBit);
      const candidate: ExtraMatchResult = {
        matches: tail.matches + 1,
        distance: tail.distance + stageDistance,
        previousIndexes: [previousIndex, ...tail.previousIndexes],
      };
      if (
        candidate.matches > best.matches
        || (candidate.matches === best.matches && candidate.distance < best.distance)
      ) {
        best = candidate;
      }
    }

    memo.set(key, best);
    return best;
  }

  return visit(0, 0);
}

function addDetectionObservations(
  observations: FormationReviewObservation[],
  timestamp: number,
  slot: SlotState,
  detection: StableDancerDetection,
  ambiguous: boolean,
): void {
  if (ambiguous) {
    observations.push({
      timestamp,
      dancerId: slot.dancerId,
      reason: "identity-ambiguous",
      confidence: detection.identityConfidence,
      sourceTrackId: detection.trackId,
    });
  }
  if (detection.identityConfidence < 0.55 || detection.needsReview) {
    observations.push({
      timestamp,
      dancerId: slot.dancerId,
      reason: "low-confidence",
      confidence: detection.identityConfidence,
      sourceTrackId: detection.trackId,
    });
  }
}

function missingObservation(
  timestamp: number,
  slot: SlotState,
): FormationReviewObservation {
  return {
    timestamp,
    dancerId: slot.dancerId,
    reason: "missing-dancer",
    confidence: 0,
    sourceTrackId: slot.trackId ?? `slot-${slot.dancerId}`,
  };
}

function updateSlot(slot: SlotState, detection: StableDancerDetection): void {
  slot.positions.push({ x: detection.x, y: detection.y });
  if (slot.positions.length > 2) slot.positions.shift();
  slot.bbox = { ...detection.bbox };
  slot.trackId = detection.trackId;
}

function predictPosition(slot: SlotState): StagePosition {
  const latest = slot.positions[slot.positions.length - 1];
  if (slot.positions.length < 2) return latest;
  const previous = slot.positions[slot.positions.length - 2];
  return {
    x: latest.x + (latest.x - previous.x),
    y: latest.y + (latest.y - previous.y),
  };
}

function intersectionOverUnion(first: NativePoseBBox, second: NativePoseBBox): number {
  const intersectionWidth = Math.max(0, Math.min(first.x2, second.x2) - Math.max(first.x1, second.x1));
  const intersectionHeight = Math.max(0, Math.min(first.y2, second.y2) - Math.max(first.y1, second.y1));
  const intersectionArea = intersectionWidth * intersectionHeight;
  const firstArea = Math.max(0, first.x2 - first.x1) * Math.max(0, first.y2 - first.y1);
  const secondArea = Math.max(0, second.x2 - second.x1) * Math.max(0, second.y2 - second.y1);
  const unionArea = firstArea + secondArea - intersectionArea;
  return unionArea > 0 ? intersectionArea / unionArea : 0;
}

function distance(first: StagePosition, second: StagePosition): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function detectionScore(detection: StableDancerDetection): number {
  return detection.confidence * detection.identityConfidence;
}

function cloneDetection(detection: StableDancerDetection): StableDancerDetection {
  return {
    ...detection,
    bbox: { ...detection.bbox },
  };
}
