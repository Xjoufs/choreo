import type { StageCalibration } from "../types";
import type {
  Formation,
  FormationDancer,
  FormationReviewIssue,
  FormationTrackCandidate,
} from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  FormationTransition,
  NativePoseFrameDetection,
  NativePoseAnalysisDiagnostics,
  NativePoseIdentityBreak,
  NativePosePerson,
  NativePosePoint,
} from "../types/nativePose";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { videoToStagePoint } from "../utils/stageCoords";
import {
  groupFormationReviewObservations,
  type FormationReviewObservation,
} from "./formationReviewIssues";
import {
  buildStableDancerFrames,
  type StableDancerDetection,
  type StableDancerInputFrame,
} from "./stableDancerSlots";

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
  nativeDiagnostics?: NativePoseAnalysisDiagnostics;
  targetPoints?: NativePosePoint[];
}

interface TrackedFrame {
  timestamp: number;
  dancers: FormationDancer[];
  detectedPeople: number;
  meanConfidence: number;
  needsReview: boolean;
  identityBreaks: NativePoseIdentityBreak[];
  unassignedTracks: FormationTrackCandidate[];
  reviewObservations: FormationReviewObservation[];
}

interface StableSegmentCandidate {
  segment: AutoFormationSegment;
  trackedFrames: TrackedFrame[];
  firstGroupIndex: number;
  lastGroupIndex: number;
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

interface StableCandidate extends StableDancerDetection {
  source: Candidate["source"];
}

interface ReviewIssueTiming {
  dancerId?: number;
  reason: FormationReviewIssue["reason"];
  startTime: number;
  endTime: number;
}

const reviewIssueTimings = new WeakMap<FormationReviewIssue, ReviewIssueTiming>();

export function buildAutoFormationAnalysisRun(
  options: BuildAutoFormationAnalysisOptions,
): AutoFormationAnalysisRun {
  if (!Number.isInteger(options.expectedPeople) || options.expectedPeople < 1 || options.expectedPeople > 8) {
    throw new Error("Native auto-formation analysis supports an integer dancer count from 1 to 8.");
  }
  const expectedPeople = options.expectedPeople;
  const useNativeTargets = options.targetPoints !== undefined;
  const trackedFrames = buildTrackedFrames({
    frames: options.frames,
    expectedPeople,
    sampleFps: options.sampleFps,
    calibration: options.calibration,
    useNativeTargets,
  });
  const segments = mergeSimilarSegments(
    buildStableSegments({
      trackedFrames,
      expectedPeople,
      sampleFps: options.sampleFps,
      minStableSeconds: options.minStableSeconds,
      useNativeTargets,
    }),
    options.sampleFps,
    useNativeTargets,
  ).slice(0, Math.max(1, options.maxFormations));
  const rejectedTimes = trackedFrames.flatMap((frame, index) => [
    ...(frame.needsReview ? [frame.timestamp] : []),
    ...(index > 0 && frame.timestamp - trackedFrames[index - 1].timestamp > 1.5 / options.sampleFps
      ? [trackedFrames[index - 1].timestamp + 1 / options.sampleFps] : []),
  ]);
  rejectedTimes.push(...(options.nativeDiagnostics?.frameExtractionFailures.map((failure) => failure.requestedTimestamp) ?? []));
  const missingSampleCount = trackedFrames.reduce((count, frame, index) => count + (index === 0 ? 0 :
    Math.max(0, Math.round((frame.timestamp - trackedFrames[index - 1].timestamp) * options.sampleFps) - 1)), 0);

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
    reviewIssues: segment.reviewIssues,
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
    ...(options.targetPoints ? {
      targetPoints: options.targetPoints.map((point) => ({ ...point })),
      targetCoverage: {
        totalFrameCount: Math.max(trackedFrames.length + missingSampleCount, options.nativeDiagnostics?.attemptedFrameCount ?? 0),
        usableFrameCount: trackedFrames.filter((frame) => !frame.needsReview).length,
        ...(rejectedTimes.length > 0 ? {
          firstRejectedTime: Math.min(...rejectedTimes),
        } : {}),
      },
    } : {}),
    ...(options.processingTimeSeconds !== undefined
      ? { processingTimeSeconds: options.processingTimeSeconds }
      : {}),
    ...(options.nativeDiagnostics
      ? { nativeDiagnostics: options.nativeDiagnostics }
      : {}),
    frames: [...options.frames].sort((a, b) => a.timestamp - b.timestamp),
    segments,
    formations,
    formationMarkers,
    formationTransitions: buildFormationTransitions(segments).filter((transition) => !useNativeTargets ||
      trackedFrames.filter((frame) => frame.timestamp >= transition.startTime && frame.timestamp <= transition.endTime)
        .every((frame, index, frames) => !frame.needsReview &&
          (index === 0 || frame.timestamp - frames[index - 1].timestamp <= 1.5 / options.sampleFps))),
  };
}

function buildTrackedFrames(options: {
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  sampleFps: number;
  calibration: StageCalibration | null;
  useNativeTargets: boolean;
}): TrackedFrame[] {
  const sortedFrames = [...options.frames].sort((a, b) => a.timestamp - b.timestamp);
  const stableInputFrames: StableDancerInputFrame[] = sortedFrames.map((frame) => ({
    timestamp: frame.timestamp,
    detections: frame.persons
      .map((person) => nativePersonToStableDetection(person, frame, options.calibration))
      .filter((item): item is StableCandidate => item !== null),
  }));
  const stableFrames = buildStableDancerFrames(
    stableInputFrames,
    options.expectedPeople,
    options.sampleFps,
    options.useNativeTargets,
  );
  let previous: FormationDancer[] = [];
  return stableFrames.map((stableFrame, frameIndex) => {
    const frame = sortedFrames[frameIndex];
    const dancers = stableFrame.slots.map((slot) => {
      if (slot.detection) {
        return stableDetectionToDancer(slot.dancerId, slot.detection);
      }
      const prior = previous.find((dancer) => dancer.id === slot.dancerId);
      return prior
        ? {
            ...prior,
            trackingState: "lost" as const,
            identityConfidence: 0,
            depthUncertain: true,
          }
        : createPlaceholderDancer(slot.dancerId, options.expectedPeople);
    });
    previous = dancers;

    const assignedDetections = stableFrame.slots.flatMap(
      (slot) => slot.detection ? [slot.detection] : [],
    );
    const candidates = [...assignedDetections, ...stableFrame.unassignedDetections];
    const persistentExtraTrackIds = new Set(
      stableFrame.reviewObservations
        .filter((observation) => observation.reason === "extra-detection")
        .map((observation) => observation.sourceTrackId),
    );
    const unassignedTracks = stableFrame.unassignedDetections
      .filter((detection) => persistentExtraTrackIds.has(detection.trackId))
      .map(candidateToUnassignedTrack);

    return {
      timestamp: stableFrame.timestamp,
      dancers,
      detectedPeople: candidates.length,
      meanConfidence:
        candidates.length > 0
          ? candidates.reduce((sum, candidate) => sum + candidate.confidence, 0) /
            candidates.length
          : 0,
      needsReview:
        assignedDetections.length < options.expectedPeople,
      identityBreaks: frame.identityBreaks,
      unassignedTracks,
      reviewObservations: stableFrame.reviewObservations,
    };
  });
}

function buildStableSegments(options: {
  trackedFrames: TrackedFrame[];
  expectedPeople: number;
  sampleFps: number;
  minStableSeconds: number;
  useNativeTargets: boolean;
}): StableSegmentCandidate[] {
  if (options.trackedFrames.length === 0) return [];

  const groups: TrackedFrame[][] = [];
  let currentGroup: TrackedFrame[] = [options.trackedFrames[0]];

  for (let i = 1; i < options.trackedFrames.length; i += 1) {
    const current = options.trackedFrames[i];
    if (
      (!options.useNativeTargets || (!current.needsReview && !currentGroup.some((frame) => frame.needsReview) &&
        current.timestamp - options.trackedFrames[i - 1].timestamp <= 1.5 / options.sampleFps)) &&
      currentGroup.every(
        (frame) => layoutDistance(frame.dancers, current.dancers) <= STABLE_LAYOUT_DISTANCE,
      )
    ) {
      currentGroup.push(current);
    } else {
      groups.push(currentGroup);
      currentGroup = [current];
    }
  }
  groups.push(currentGroup);

  const indexedGroups = groups.map((trackedFrames, groupIndex) => ({
    trackedFrames,
    groupIndex,
  }));
  const eligibleGroups = indexedGroups.filter(({ trackedFrames }) => (
    (!options.useNativeTargets || trackedFrames.every((frame) => !frame.needsReview)) &&
    trackedFrames[trackedFrames.length - 1].timestamp - trackedFrames[0].timestamp + 1e-9 >=
    Math.max(0, options.minStableSeconds)
  ));
  const usesUnstableFallback = !options.useNativeTargets && eligibleGroups.length === 0;
  const selectedGroups = usesUnstableFallback ? indexedGroups : eligibleGroups;

  return selectedGroups.map(({ trackedFrames, groupIndex }, index) => {
    const segment = groupToSegment(
      trackedFrames,
      index + 1,
      options.expectedPeople,
      options.sampleFps,
    );
    return {
      segment: usesUnstableFallback
        ? { ...segment, lowConfidence: true, needsReview: true }
        : segment,
      trackedFrames,
      firstGroupIndex: groupIndex,
      lastGroupIndex: groupIndex,
    };
  });
}

function mergeSimilarSegments(
  segments: StableSegmentCandidate[],
  sampleFps: number,
  useNativeTargets: boolean,
): AutoFormationSegment[] {
  const merged: StableSegmentCandidate[] = [];

  for (const candidate of segments) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      (!useNativeTargets || candidate.trackedFrames[0].timestamp -
        previous.trackedFrames[previous.trackedFrames.length - 1].timestamp <= 1.5 / sampleFps) &&
      previous.lastGroupIndex + 1 === candidate.firstGroupIndex &&
      layoutDistance(previous.segment.dancers, candidate.segment.dancers) <=
        MERGE_LAYOUT_DISTANCE &&
      groupsWithinLayoutDistance(
        previous.trackedFrames,
        candidate.trackedFrames,
        STABLE_LAYOUT_DISTANCE,
      )
    ) {
      merged[merged.length - 1] = {
        segment: mergeSegments(previous.segment, candidate.segment, sampleFps),
        trackedFrames: [...previous.trackedFrames, ...candidate.trackedFrames],
        firstGroupIndex: previous.firstGroupIndex,
        lastGroupIndex: candidate.lastGroupIndex,
      };
    } else {
      merged.push(candidate);
    }
  }

  return merged.map(({ segment }, index) => ({
    ...segment,
    segmentId: `auto-segment-${index + 1}`,
    linkedFormationId: `auto-form-${index + 1}`,
  }));
}

function groupsWithinLayoutDistance(
  first: TrackedFrame[],
  second: TrackedFrame[],
  maxDistance: number,
): boolean {
  return first.every((firstFrame) => second.every(
    (secondFrame) => (
      layoutDistance(firstFrame.dancers, secondFrame.dancers) <= maxDistance
    ),
  ));
}

function groupToSegment(
  group: TrackedFrame[],
  index: number,
  expectedPeople: number,
  sampleFps: number,
): AutoFormationSegment {
  const dancers = averageDancers(group.map((frame) => frame.dancers), expectedPeople);
  const confidence =
    group.reduce((sum, frame) => sum + frame.meanConfidence, 0) / group.length;
  const detectedPeople = Math.max(...group.map((frame) => frame.detectedPeople));
  const identityBreaks = uniqueIdentityBreaks(
    group.flatMap((frame) => frame.identityBreaks),
  );
  const reviewIssues = groupFormationReviewObservations(
    group.flatMap((frame) => frame.reviewObservations),
    sampleFps,
  );
  recordReviewIssueTimings(
    reviewIssues,
    group.flatMap((frame) => frame.reviewObservations),
    sampleFps,
  );
  const needsReview =
    reviewIssues.some((issue) => issue.status === "open") ||
    group.some((frame) => frame.needsReview);
  const representativeFrame = group[Math.floor(group.length / 2)];

  return {
    segmentId: `auto-segment-${index}`,
    startTime: round2(group[0].timestamp),
    endTime: round2(group[group.length - 1].timestamp),
    representativeTime: round2(representativeFrame.timestamp),
    confidence: round3(confidence),
    lowConfidence:
      confidence < 0.55 ||
      group.some((frame) => frame.detectedPeople < expectedPeople) ||
      needsReview,
    needsReview,
    identityBreaks,
    reviewIssues,
    expectedPeople,
    detectedPeople,
    sourceFrameTimestamps: group.map((frame) => round2(frame.timestamp)),
    dancers,
    unassignedTracks: representativeFrame.unassignedTracks,
    linkedFormationId: `auto-form-${index}`,
  };
}

function mergeSegments(
  a: AutoFormationSegment,
  b: AutoFormationSegment,
  sampleFps: number,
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
    reviewIssues: mergeReviewIssues(a.reviewIssues, b.reviewIssues, sampleFps),
    detectedPeople: Math.max(a.detectedPeople, b.detectedPeople),
    sourceFrameTimestamps,
    dancers: averageDancers([a.dancers, b.dancers], a.expectedPeople),
    unassignedTracks: b.unassignedTracks,
  };
}

function mergeReviewIssues(
  first: FormationReviewIssue[],
  second: FormationReviewIssue[],
  sampleFps: number,
): FormationReviewIssue[] {
  const maxGap = 1.5 / Math.max(sampleFps, 0.1);
  const merged: FormationReviewIssue[] = [];
  const issues = [...first, ...second]
    .map(cloneReviewIssue)
    .sort(compareReviewIssues);

  for (const issue of issues) {
    const previous = [...merged].reverse().find((candidate) => {
      const issueTiming = getReviewIssueTiming(issue);
      const candidateTiming = getReviewIssueTiming(candidate);
      const gap = issueTiming.startTime - candidateTiming.endTime;
      return (
        candidate.dancerId === issue.dancerId &&
        candidate.reason === issue.reason &&
        gap <= maxGap
      );
    });
    if (previous) {
      const previousTiming = getReviewIssueTiming(previous);
      const issueTiming = getReviewIssueTiming(issue);
      previous.startTime = Math.min(previous.startTime, issue.startTime);
      previous.endTime = Math.max(previous.endTime, issue.endTime);
      previous.confidence = Math.min(previous.confidence, issue.confidence);
      previous.sourceTrackIds = uniqueStrings([
        ...previous.sourceTrackIds,
        ...issue.sourceTrackIds,
      ]);
      previous.status =
        previous.status === "open" || issue.status === "open"
          ? "open"
          : "resolved";
      if (previous.candidateDancerIds || issue.candidateDancerIds) {
        previous.candidateDancerIds = uniqueNumbers([
          ...(previous.candidateDancerIds ?? []),
          ...(issue.candidateDancerIds ?? []),
        ]);
      }
      reviewIssueTimings.set(previous, {
        dancerId: previous.dancerId,
        reason: previous.reason,
        startTime: Math.min(previousTiming.startTime, issueTiming.startTime),
        endTime: Math.max(previousTiming.endTime, issueTiming.endTime),
      });
      continue;
    }

    issue.issueId = uniqueReviewIssueId(issue.issueId, merged);
    merged.push(issue);
  }
  return merged;
}

function cloneReviewIssue(issue: FormationReviewIssue): FormationReviewIssue {
  const clone: FormationReviewIssue = {
    ...issue,
    sourceTrackIds: [...issue.sourceTrackIds],
    ...(issue.candidateDancerIds
      ? { candidateDancerIds: [...issue.candidateDancerIds] }
      : {}),
  };
  const timing = reviewIssueTimings.get(issue);
  if (timing) reviewIssueTimings.set(clone, { ...timing });
  return clone;
}

function compareReviewIssues(
  first: FormationReviewIssue,
  second: FormationReviewIssue,
): number {
  const firstTiming = getReviewIssueTiming(first);
  const secondTiming = getReviewIssueTiming(second);
  return (
    firstTiming.startTime - secondTiming.startTime ||
    firstTiming.endTime - secondTiming.endTime ||
    (first.dancerId ?? -1) - (second.dancerId ?? -1) ||
    compareStrings(first.reason, second.reason) ||
    compareStrings(first.issueId, second.issueId)
  );
}

function uniqueReviewIssueId(
  issueId: string,
  existing: FormationReviewIssue[],
): string {
  const used = new Set(existing.map((issue) => issue.issueId));
  if (!used.has(issueId)) return issueId;
  let suffix = 2;
  while (used.has(`${issueId}-${suffix}`)) suffix += 1;
  return `${issueId}-${suffix}`;
}

function recordReviewIssueTimings(
  issues: FormationReviewIssue[],
  observations: FormationReviewObservation[],
  sampleFps: number,
): void {
  const maxGap = 1.5 / Math.max(sampleFps, 0.1);
  const windows: Array<ReviewIssueTiming & { lastTimestamp: number }> = [];
  const sortedObservations = [...observations].sort(compareReviewObservations);

  for (const observation of sortedObservations) {
    const current = [...windows].reverse().find((window) => (
      window.dancerId === observation.dancerId &&
      window.reason === observation.reason &&
      observation.timestamp - window.lastTimestamp <= maxGap
    ));
    if (current) {
      current.endTime = observation.timestamp;
      current.lastTimestamp = observation.timestamp;
    } else {
      windows.push({
        dancerId: observation.dancerId,
        reason: observation.reason,
        startTime: observation.timestamp,
        endTime: observation.timestamp,
        lastTimestamp: observation.timestamp,
      });
    }
  }

  for (const issue of issues) {
    const matchingIndex = windows.findIndex((window) => (
      window.dancerId === issue.dancerId && window.reason === issue.reason
    ));
    if (matchingIndex < 0) continue;
    const [window] = windows.splice(matchingIndex, 1);
    reviewIssueTimings.set(issue, {
      dancerId: issue.dancerId,
      reason: issue.reason,
      startTime: window.startTime,
      endTime: window.endTime,
    });
  }
}

function getReviewIssueTiming(issue: FormationReviewIssue): ReviewIssueTiming {
  return reviewIssueTimings.get(issue) ?? {
    dancerId: issue.dancerId,
    reason: issue.reason,
    startTime: issue.startTime,
    endTime: issue.endTime,
  };
}

function compareReviewObservations(
  first: FormationReviewObservation,
  second: FormationReviewObservation,
): number {
  return (
    first.timestamp - second.timestamp ||
    (first.dancerId ?? -1) - (second.dancerId ?? -1) ||
    compareStrings(first.reason, second.reason) ||
    compareStrings(first.sourceTrackId, second.sourceTrackId)
  );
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
      trackId: [...samples].reverse().find((sample) => sample.trackId)?.trackId,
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

function nativePersonToStableDetection(
  person: NativePosePerson,
  frame: NativePoseFrameDetection,
  calibration: StageCalibration | null,
): StableCandidate | null {
  const candidate = nativePersonToCandidate(person);
  if (
    !candidate ||
    frame.imageSize.width <= 0 ||
    frame.imageSize.height <= 0 ||
    !isFiniteBBox(person.bbox)
  ) {
    return null;
  }
  const stagePoint = videoToStagePoint(
    candidate.point.x,
    candidate.point.y,
    frame.imageSize.width,
    frame.imageSize.height,
    calibration,
  );
  return {
    trackId: candidate.trackId,
    targetDancerId: person.targetDancerId,
    x: stagePoint.x,
    y: stagePoint.y,
    bbox: {
      x1: person.bbox.x1 / frame.imageSize.width,
      y1: person.bbox.y1 / frame.imageSize.height,
      x2: person.bbox.x2 / frame.imageSize.width,
      y2: person.bbox.y2 / frame.imageSize.height,
    },
    confidence: candidate.confidence,
    identityConfidence: candidate.identityConfidence,
    trackingState: candidate.trackingState,
    needsReview: candidate.needsReview,
    source: candidate.source,
  };
}

function stableDetectionToDancer(
  dancerId: number,
  detection: StableDancerDetection,
): FormationDancer {
  const source = (detection as StableCandidate).source;
  return {
    id: dancerId,
    name: String(dancerId),
    x: round2(detection.x),
    y: round2(detection.y),
    depthLayer: getDepthLayerForStageY(detection.y),
    depthUncertain:
      source !== "foot" ||
      detection.confidence < 0.5 ||
      detection.identityConfidence < 0.55 ||
      detection.needsReview,
    trackId: detection.trackId,
    trackingState: detection.trackingState,
    identityConfidence: detection.identityConfidence,
  };
}

function candidateToUnassignedTrack(
  candidate: StableDancerDetection,
): FormationTrackCandidate {
  return {
    trackId: candidate.trackId,
    x: round2(candidate.x),
    y: round2(candidate.y),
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

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function compareStrings(first: string, second: string): number {
  if (first < second) return -1;
  if (first > second) return 1;
  return 0;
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
