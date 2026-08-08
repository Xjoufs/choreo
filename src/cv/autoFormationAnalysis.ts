import type { StageCalibration } from "../types";
import type {
  Formation,
  FormationDancer,
  FormationTrackCandidate,
} from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  FormationTransition,
  NativePoseFrameDetection,
  NativePoseIdentityBreak,
  NativePosePerson,
  NativePosePoint,
} from "../types/nativePose";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { videoToStagePoint } from "../utils/stageCoords";

const STABLE_LAYOUT_DISTANCE = 9;
const MERGE_LAYOUT_DISTANCE = 5;

export interface BuildAutoFormationAnalysisOptions {
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  sampleFps: number;
  maxFormations: number;
  minStableSeconds: number;
  calibration: StageCalibration | null;
  platform: string;
  model: string;
  engine: AutoFormationAnalysisRun["engine"];
  processingTimeSeconds?: number;
}

interface TrackedFrame {
  timestamp: number;
  dancers: FormationDancer[];
  detectedPeople: number;
  meanConfidence: number;
  needsReview: boolean;
  identityBreaks: NativePoseIdentityBreak[];
  unassignedTracks: FormationTrackCandidate[];
}

interface Candidate {
  point: NativePosePoint;
  confidence: number;
  source: "foot" | "bbox" | "keypoint";
  trackId: string;
  trackingState: NativePosePerson["trackingState"];
  identityConfidence: number;
  needsReview: boolean;
}

export function buildAutoFormationAnalysisRun(
  options: BuildAutoFormationAnalysisOptions,
): AutoFormationAnalysisRun {
  if (!Number.isInteger(options.expectedPeople) || options.expectedPeople < 1 || options.expectedPeople > 8) {
    throw new Error("Native auto-formation analysis supports an integer dancer count from 1 to 8.");
  }
  const expectedPeople = options.expectedPeople;
  const trackedFrames = buildTrackedFrames({
    frames: options.frames,
    expectedPeople,
    calibration: options.calibration,
  });
  const segments = mergeSimilarSegments(
    buildStableSegments({
      trackedFrames,
      expectedPeople,
      minFrames: Math.max(
        1,
        Math.ceil(options.minStableSeconds * options.sampleFps),
      ),
    }),
  ).slice(0, Math.max(1, options.maxFormations));

  const formations = segments.map((segment, index): Formation => ({
    formationId: segment.linkedFormationId,
    name: `Formation ${index + 1}`,
    videoTime: segment.representativeTime,
    dancers: segment.dancers,
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: segment.needsReview,
    identityBreaks: segment.identityBreaks,
    unassignedTracks: segment.unassignedTracks,
  }));

  const formationMarkers = segments.map((segment, index): FormationMarker => ({
    markerId: `auto-marker-${index + 1}`,
    time: round2(segment.representativeTime),
    label: `F${index + 1}`,
    status: "draft",
    expectedPeople,
    linkedFormationId: segment.linkedFormationId,
    lastRun: {
      engine: options.engine === "vision-2d" ? "ios-vision-2d" : "ios-mediapipe",
      model: options.model,
      rawDetected: segment.detectedPeople,
      accepted: segment.dancers.length,
      degraded: segment.dancers.filter((dancer) => dancer.depthUncertain).length,
      rejected: 0,
      calibrated: options.calibration?.calibrated === true,
      needsReview: segment.needsReview,
      identityBreaks: segment.identityBreaks.length,
    },
  }));

  return {
    engine: options.engine,
    platform: options.platform,
    model: options.model,
    sampleFps: options.sampleFps,
    expectedPeople,
    processedAt: new Date().toISOString(),
    applicationStatus: "preview",
    ...(options.processingTimeSeconds !== undefined
      ? { processingTimeSeconds: options.processingTimeSeconds }
      : {}),
    frames: [...options.frames].sort((a, b) => a.timestamp - b.timestamp),
    segments,
    formations,
    formationMarkers,
    formationTransitions: buildFormationTransitions(segments),
  };
}

function buildTrackedFrames(options: {
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  calibration: StageCalibration | null;
}): TrackedFrame[] {
  const trackedFrames: TrackedFrame[] = [];
  let previous: FormationDancer[] = [];
  const dancerIdByTrackId = new Map<string, number>();

  for (const frame of [...options.frames].sort((a, b) => a.timestamp - b.timestamp)) {
    const candidates = frame.persons
      .map((person) => nativePersonToCandidate(person))
      .filter((candidate): candidate is Candidate => candidate !== null)
      .map((candidate) => ({
        ...candidate,
        stagePoint: videoToStagePoint(
          candidate.point.x,
          candidate.point.y,
          frame.imageSize.width,
          frame.imageSize.height,
          options.calibration,
        ),
      }))
      .filter((candidate) => candidate.trackingState !== "lost");

    const assigned = new Map<number, FormationDancer>();
    const unassignedTracks: FormationTrackCandidate[] = [];
    for (const candidate of candidates) {
      let dancerId = dancerIdByTrackId.get(candidate.trackId);
      if (dancerId === undefined) {
        dancerId = firstOpenTrackDancerId(dancerIdByTrackId, options.expectedPeople);
        if (dancerId === undefined) {
          unassignedTracks.push(candidateToUnassignedTrack(candidate));
          continue;
        }
        dancerIdByTrackId.set(candidate.trackId, dancerId);
      }
      assigned.set(dancerId, candidateToDancer(dancerId, candidate));
    }

    const dancers: FormationDancer[] = [];
    for (let dancerId = 1; dancerId <= options.expectedPeople; dancerId += 1) {
      const prior = previous.find((dancer) => dancer.id === dancerId);
      dancers.push(
        assigned.get(dancerId) ??
          (prior
            ? {
                ...prior,
                trackingState: "lost",
                identityConfidence: 0,
                depthUncertain: true,
              }
            : createPlaceholderDancer(dancerId, options.expectedPeople)),
      );
    }
    previous = dancers;

    trackedFrames.push({
      timestamp: frame.timestamp,
      dancers,
      detectedPeople: candidates.length,
      meanConfidence:
        candidates.length > 0
          ? candidates.reduce((sum, candidate) => sum + candidate.confidence, 0) /
            candidates.length
          : 0,
      needsReview:
        frame.needsReview ||
        frame.identityBreaks.length > 0 ||
        candidates.length < options.expectedPeople ||
        assigned.size < Math.min(candidates.length, options.expectedPeople) ||
        unassignedTracks.length > 0 ||
        dancers.some((dancer) => dancer.trackingState === "lost") ||
        candidates.some((candidate) => candidate.needsReview),
      identityBreaks: frame.identityBreaks,
      unassignedTracks,
    });
  }

  return trackedFrames;
}

function buildStableSegments(options: {
  trackedFrames: TrackedFrame[];
  expectedPeople: number;
  minFrames: number;
}): AutoFormationSegment[] {
  if (options.trackedFrames.length === 0) return [];

  const groups: TrackedFrame[][] = [];
  let currentGroup: TrackedFrame[] = [options.trackedFrames[0]];

  for (let i = 1; i < options.trackedFrames.length; i += 1) {
    const previous = options.trackedFrames[i - 1];
    const current = options.trackedFrames[i];
    if (layoutDistance(previous.dancers, current.dancers) <= STABLE_LAYOUT_DISTANCE) {
      currentGroup.push(current);
    } else {
      groups.push(currentGroup);
      currentGroup = [current];
    }
  }
  groups.push(currentGroup);

  const eligibleGroups = groups.filter((group) => group.length >= options.minFrames);
  const usesUnstableFallback = eligibleGroups.length === 0;
  const selectedGroups = usesUnstableFallback ? groups : eligibleGroups;

  return selectedGroups.map((group, index) => {
    const segment = groupToSegment(group, index + 1, options.expectedPeople);
    return usesUnstableFallback
      ? { ...segment, lowConfidence: true, needsReview: true }
      : segment;
  });
}

function mergeSimilarSegments(
  segments: AutoFormationSegment[],
): AutoFormationSegment[] {
  const merged: AutoFormationSegment[] = [];

  for (const segment of segments) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      layoutDistance(previous.dancers, segment.dancers) <= MERGE_LAYOUT_DISTANCE
    ) {
      merged[merged.length - 1] = mergeSegments(previous, segment);
    } else {
      merged.push(segment);
    }
  }

  return merged.map((segment, index) => ({
    ...segment,
    segmentId: `auto-segment-${index + 1}`,
    linkedFormationId: `auto-form-${index + 1}`,
  }));
}

function groupToSegment(
  group: TrackedFrame[],
  index: number,
  expectedPeople: number,
): AutoFormationSegment {
  const dancers = averageDancers(group.map((frame) => frame.dancers), expectedPeople);
  const confidence =
    group.reduce((sum, frame) => sum + frame.meanConfidence, 0) / group.length;
  const detectedPeople = Math.max(...group.map((frame) => frame.detectedPeople));
  const identityBreaks = uniqueIdentityBreaks(
    group.flatMap((frame) => frame.identityBreaks),
  );
  const needsReview = group.some((frame) => frame.needsReview);
  const unassignedTracks = averageUnassignedTracks(
    group.map((frame) => frame.unassignedTracks),
  );

  return {
    segmentId: `auto-segment-${index}`,
    startTime: round2(group[0].timestamp),
    endTime: round2(group[group.length - 1].timestamp),
    representativeTime: round2(group[Math.floor(group.length / 2)].timestamp),
    confidence: round3(confidence),
    lowConfidence:
      confidence < 0.55 ||
      group.some((frame) => frame.detectedPeople < expectedPeople) ||
      needsReview,
    needsReview,
    identityBreaks,
    reviewIssues: [],
    expectedPeople,
    detectedPeople,
    sourceFrameTimestamps: group.map((frame) => round2(frame.timestamp)),
    dancers,
    unassignedTracks,
    linkedFormationId: `auto-form-${index}`,
  };
}

function mergeSegments(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
): AutoFormationSegment {
  const sourceFrameTimestamps = [
    ...a.sourceFrameTimestamps,
    ...b.sourceFrameTimestamps,
  ];
  return {
    ...a,
    endTime: b.endTime,
    representativeTime: round2(
      sourceFrameTimestamps[Math.floor(sourceFrameTimestamps.length / 2)],
    ),
    confidence: round3((a.confidence + b.confidence) / 2),
    lowConfidence: a.lowConfidence || b.lowConfidence,
    needsReview: a.needsReview || b.needsReview,
    identityBreaks: uniqueIdentityBreaks([...a.identityBreaks, ...b.identityBreaks]),
    detectedPeople: Math.max(a.detectedPeople, b.detectedPeople),
    sourceFrameTimestamps,
    dancers: averageDancers([a.dancers, b.dancers], a.expectedPeople),
    unassignedTracks: averageUnassignedTracks([
      a.unassignedTracks ?? [],
      b.unassignedTracks ?? [],
    ]),
  };
}

function averageUnassignedTracks(
  frames: FormationTrackCandidate[][],
): FormationTrackCandidate[] {
  const byTrackId = new Map<string, FormationTrackCandidate[]>();
  for (const candidate of frames.flat()) {
    const samples = byTrackId.get(candidate.trackId) ?? [];
    samples.push(candidate);
    byTrackId.set(candidate.trackId, samples);
  }
  return [...byTrackId.entries()].map(([trackId, samples]) => ({
    trackId,
    x: round2(samples.reduce((sum, sample) => sum + sample.x, 0) / samples.length),
    y: round2(samples.reduce((sum, sample) => sum + sample.y, 0) / samples.length),
    confidence: round3(
      samples.reduce((sum, sample) => sum + sample.confidence, 0) / samples.length,
    ),
    trackingState: samples.some((sample) => sample.trackingState === "reacquired")
      ? "reacquired"
      : samples.some((sample) => sample.trackingState === "new")
        ? "new"
        : "tracked",
    identityConfidence: round3(
      samples.reduce((sum, sample) => sum + sample.identityConfidence, 0) /
        samples.length,
    ),
  }));
}

function averageDancers(
  frames: FormationDancer[][],
  expectedPeople: number,
): FormationDancer[] {
  const dancers: FormationDancer[] = [];
  for (let dancerId = 1; dancerId <= expectedPeople; dancerId += 1) {
    const samples = frames
      .map((frame) => frame.find((dancer) => dancer.id === dancerId))
      .filter((dancer): dancer is FormationDancer => Boolean(dancer));
    if (samples.length === 0) {
      dancers.push(createPlaceholderDancer(dancerId, expectedPeople));
      continue;
    }

    const x = samples.reduce((sum, sample) => sum + sample.x, 0) / samples.length;
    const y = samples.reduce((sum, sample) => sum + sample.y, 0) / samples.length;
    dancers.push({
      id: dancerId,
      name: String(dancerId),
      x: round2(x),
      y: round2(y),
      depthLayer: getDepthLayerForStageY(y),
      depthUncertain: samples.some((sample) => sample.depthUncertain),
      trackId: samples.find((sample) => sample.trackId)?.trackId,
      trackingState: worstTrackingState(samples.map((sample) => sample.trackingState)),
      identityConfidence: round3(
        samples.reduce((sum, sample) => sum + (sample.identityConfidence ?? 0), 0) /
          samples.length,
      ),
    });
  }
  return dancers;
}

function buildFormationTransitions(
  segments: AutoFormationSegment[],
): FormationTransition[] {
  const transitions: FormationTransition[] = [];
  for (let i = 1; i < segments.length; i += 1) {
    const previous = segments[i - 1];
    const current = segments[i];
    const startTime = round2(previous.endTime);
    const endTime = round2(current.startTime);
    transitions.push({
      transitionId: `transition-${previous.linkedFormationId}-${current.linkedFormationId}`,
      fromFormationId: previous.linkedFormationId,
      toFormationId: current.linkedFormationId,
      startTime,
      endTime,
      duration: round2(Math.max(0, endTime - startTime)),
      confidence: round3((previous.confidence + current.confidence) / 2),
      needsReview: previous.needsReview || current.needsReview,
      identityBreaks: uniqueIdentityBreaks([
        ...previous.identityBreaks,
        ...current.identityBreaks,
      ]),
    });
  }
  return transitions;
}

function nativePersonToCandidate(person: NativePosePerson): Candidate | null {
  if (person.trackingState === "lost") return null;
  if (person.footPoint && isFinitePoint(person.footPoint)) {
    return {
      point: person.footPoint,
      confidence: person.confidence,
      source: "foot",
      trackId: person.trackId,
      trackingState: person.trackingState,
      identityConfidence: person.identityConfidence,
      needsReview: person.needsReview,
    };
  }

  if (person.bbox && isFiniteBBox(person.bbox)) {
    return {
      point: {
        x: (person.bbox.x1 + person.bbox.x2) / 2,
        y: person.bbox.y2,
      },
      confidence: person.confidence,
      source: "bbox",
      trackId: person.trackId,
      trackingState: person.trackingState,
      identityConfidence: person.identityConfidence,
      needsReview: person.needsReview,
    };
  }

  const visibleKeypoints = (person.keypoints ?? []).filter(isFinitePoint);
  if (visibleKeypoints.length > 0) {
    return {
      point: {
        x:
          visibleKeypoints.reduce((sum, keypoint) => sum + keypoint.x, 0) /
          visibleKeypoints.length,
        y:
          visibleKeypoints.reduce((sum, keypoint) => sum + keypoint.y, 0) /
          visibleKeypoints.length,
      },
      confidence: person.confidence,
      source: "keypoint",
      trackId: person.trackId,
      trackingState: person.trackingState,
      identityConfidence: person.identityConfidence,
      needsReview: person.needsReview,
    };
  }

  return null;
}

function candidateToDancer(
  dancerId: number,
  candidate: Candidate & { stagePoint: NativePosePoint },
): FormationDancer {
  return {
    id: dancerId,
    name: String(dancerId),
    x: round2(candidate.stagePoint.x),
    y: round2(candidate.stagePoint.y),
    depthLayer: getDepthLayerForStageY(candidate.stagePoint.y),
    depthUncertain:
      candidate.source !== "foot" ||
      candidate.confidence < 0.5 ||
      candidate.identityConfidence < 0.55 ||
      candidate.needsReview,
    trackId: candidate.trackId,
    trackingState: candidate.trackingState,
    identityConfidence: candidate.identityConfidence,
  };
}

function candidateToUnassignedTrack(
  candidate: Candidate & { stagePoint: NativePosePoint },
): FormationTrackCandidate {
  return {
    trackId: candidate.trackId,
    x: round2(candidate.stagePoint.x),
    y: round2(candidate.stagePoint.y),
    confidence: round3(candidate.confidence),
    trackingState: candidate.trackingState === "lost"
      ? "tracked"
      : candidate.trackingState,
    identityConfidence: round3(candidate.identityConfidence),
  };
}

function createPlaceholderDancer(
  dancerId: number,
  expectedPeople: number,
): FormationDancer {
  return {
    id: dancerId,
    name: String(dancerId),
    x: round2((dancerId / (expectedPeople + 1)) * 100),
    y: 84,
    depthLayer: "front",
    depthUncertain: true,
    trackingState: "lost",
    identityConfidence: 0,
  };
}

function firstOpenTrackDancerId(
  assigned: Map<string, number>,
  expectedPeople: number,
): number | undefined {
  for (let dancerId = 1; dancerId <= expectedPeople; dancerId += 1) {
    if (![...assigned.values()].includes(dancerId)) return dancerId;
  }
  return undefined;
}

function uniqueIdentityBreaks(
  identityBreaks: NativePoseIdentityBreak[],
): NativePoseIdentityBreak[] {
  const seen = new Set<string>();
  return identityBreaks.filter((item) => {
    const key = `${item.trackId}:${item.timestamp}:${item.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function worstTrackingState(
  states: Array<FormationDancer["trackingState"]>,
): FormationDancer["trackingState"] {
  if (states.includes("lost")) return "lost";
  if (states.includes("reacquired")) return "reacquired";
  if (states.includes("new")) return "new";
  return "tracked";
}

function layoutDistance(a: FormationDancer[], b: FormationDancer[]): number {
  const count = Math.min(a.length, b.length);
  if (count === 0) return Infinity;
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    total += distance(a[i], b[i]);
  }
  return total / count;
}

function distance(a: NativePosePoint, b: NativePosePoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function isFinitePoint(point: NativePosePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function isFiniteBBox(bbox: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}): boolean {
  return (
    Number.isFinite(bbox.x1) &&
    Number.isFinite(bbox.y1) &&
    Number.isFinite(bbox.x2) &&
    Number.isFinite(bbox.y2)
  );
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
