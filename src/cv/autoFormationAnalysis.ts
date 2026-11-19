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
  IdentityRunMeta,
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
import { round2, round3 } from "../utils/collections";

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
  /** 第一次点名时每个编号点在画面上的位置（归一化），原样写进结果。 */
  targetPoints: NativePosePoint[];
  /** 3 次点名的离线身份阶段的运行记录；给了就原样写进结果。 */
  identity?: IdentityRunMeta;
  /** 一个编号被采用所需的检测分数下限；缺省 0.5。 */
  targetMinimumConfidence?: number;
  /**
   * 一帧里最多允许几位舞者没有编号而仍然出队形：缺的人停在最后一次确定的位置并标成不确定。
   * 缺省 0（缺一个人这一帧就不用）。从没出现过的人没有位置可用，不算在内。
   */
  maxHeldDancers?: number;
  /** 把落在校准舞台之外的位置夹回舞台边缘并标成不确定。 */
  clampToStage?: boolean;
  /**
   * 每个抽样帧的动静（按时间戳查）：hold 是它所属的站定段编号，同一个编号的连续帧算一个队形；
   * null（或查不到）表示在换位，不进任何队形；calmness 越小越稳，队形的代表画面取段内最稳的一帧。
   */
  frameMotion: (timestamp: number) => { hold: number | null; calmness: number; loose?: boolean; stack?: boolean } | undefined;
}

interface TrackedFrame {
  /** 这一帧里靠上一次位置顶上的舞者数。 */
  heldDancers: number;
  /** 这一帧里靠排除法补上编号的舞者数（身份置信度不到 1）。 */
  guessedDancers: number;
  /** 所属站定段；null = 正在换位（不进任何队形）。 */
  hold: number | null;
  /** 越小越稳。 */
  calmness: number;
  /** 靠「排法没变」并进这一段的帧：只延长时间，段里有站定帧时不参与算站位。 */
  loose?: boolean;
  /** 一路纵队的帧：看不见的人是被前面的人挡住了。 */
  stack?: boolean;
  timestamp: number;
  dancers: FormationDancer[];
  detectedPeople: number;
  meanConfidence: number;
  needsReview: boolean;
  identityBreaks: NativePoseIdentityBreak[];
  unassignedTracks: FormationTrackCandidate[];
  reviewObservations: FormationReviewObservation[];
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
    targetMinimumConfidence: options.targetMinimumConfidence,
    maxHeldDancers: options.maxHeldDancers,
    clampToStage: options.clampToStage,
    frameMotion: options.frameMotion,
  });
  // 分段完全由站定段决定；不再按舞台坐标合并相邻段（那样会把「只是前后换了人」的两个队形并成一个）。
  const segments = buildStableSegments({
    trackedFrames,
    expectedPeople,
    sampleFps: options.sampleFps,
    minStableSeconds: options.minStableSeconds,
  }).slice(0, Math.max(1, options.maxFormations));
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
      engine: options.engine === "vision-2d" ? "ios-vision-2d"
        : options.engine === "coreml" ? "ios-coreml" : "ios-mediapipe",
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
    ...(options.identity ? { identity: options.identity } : {}),
    targetPoints: options.targetPoints.map((point) => ({ ...point })),
    targetCoverage: {
      totalFrameCount: Math.max(trackedFrames.length + missingSampleCount, options.nativeDiagnostics?.attemptedFrameCount ?? 0),
      usableFrameCount: trackedFrames.filter((frame) => !frame.needsReview).length,
      ...(options.maxHeldDancers ? {
        heldFrameCount: trackedFrames.filter((frame) => !frame.needsReview && frame.heldDancers > 0).length,
        completeFrameCount: trackedFrames.filter((frame) =>
          !frame.needsReview && frame.heldDancers === 0 && frame.guessedDancers === 0).length,
      } : {}),
      ...(rejectedTimes.length > 0 ? {
        firstRejectedTime: Math.min(...rejectedTimes),
      } : {}),
    },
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
    formationTransitions: buildFormationTransitions(segments).filter((transition) =>
      trackedFrames.filter((frame) => frame.timestamp >= transition.startTime && frame.timestamp <= transition.endTime)
        .every((frame, index, frames) => !frame.needsReview &&
          (index === 0 || frame.timestamp - frames[index - 1].timestamp <= 1.5 / options.sampleFps))),
  };
}

function buildTrackedFrames(options: {
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  calibration: StageCalibration | null;
  targetMinimumConfidence?: number;
  maxHeldDancers?: number;
  clampToStage?: boolean;
  frameMotion: BuildAutoFormationAnalysisOptions["frameMotion"];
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
    options.targetMinimumConfidence,
  );
  let previous: FormationDancer[] = [];
  const seen = new Set<number>();
  const maxHeld = Math.max(0, options.maxHeldDancers ?? 0);
  return stableFrames.map((stableFrame, frameIndex) => {
    const frame = sortedFrames[frameIndex];
    const motion = options.frameMotion(stableFrame.timestamp);
    let heldDancers = 0;
    let heldWithoutPosition = false;
    const dancers = stableFrame.slots.map((slot) => {
      if (slot.detection) {
        seen.add(slot.dancerId);
        const dancer = stableDetectionToDancer(slot.dancerId, slot.detection);
        return options.clampToStage ? clampDancerToStage(dancer) : dancer;
      }
      heldDancers += 1;
      if (!seen.has(slot.dancerId)) heldWithoutPosition = true;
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
      heldDancers,
      guessedDancers: maxHeld > 0
        ? stableFrame.slots.filter((slot) => slot.detection && slot.detection.identityConfidence < 1).length : 0,
      hold: motion?.hold ?? null,
      calmness: motion?.calmness ?? Infinity,
      loose: motion?.loose,
      stack: motion?.stack,
      // 一路纵队里看不见的人是被挡住了，这一帧照样用。
      needsReview: motion?.stack ? false : maxHeld > 0
        ? heldDancers > maxHeld || heldWithoutPosition
        : assignedDetections.length < options.expectedPeople,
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
}): AutoFormationSegment[] {
  const groups: TrackedFrame[][] = [];
  let currentGroup: TrackedFrame[] = [];
  const close = () => {
    if (currentGroup.length > 0) groups.push(currentGroup);
    currentGroup = [];
  };

  for (let i = 0; i < options.trackedFrames.length; i += 1) {
    const current = options.trackedFrames[i];
    // 换位中的帧不属于任何队形：结束当前这一段，这一帧本身跳过。
    if (current.hold === null) {
      close();
      continue;
    }
    // 看不清的帧（缺的人太多）不进队形，也不把同一个站定段切成两半。
    if (current.needsReview) continue;
    // 抽样帧本身缺了一截（不是看不清，而是没有这一帧）时照旧断开。
    const unbroken = currentGroup.length > 0 &&
      current.timestamp - options.trackedFrames[i - 1].timestamp <= 1.5 / options.sampleFps;
    if (!unbroken || current.hold !== currentGroup[0].hold) close();
    currentGroup.push(current);
  }
  close();

  return groups
    .filter((trackedFrames) =>
      // 一路纵队哪怕只有一帧也算一个队形：这种叠在一起的样子不会是碰巧走出来的。
      trackedFrames.every((frame) => frame.stack) ||
      trackedFrames[trackedFrames.length - 1].timestamp - trackedFrames[0].timestamp + 1e-9 >=
        Math.max(0, options.minStableSeconds))
    .map((trackedFrames, index) => groupToSegment(trackedFrames, index + 1, options.expectedPeople, options.sampleFps));
}

function groupToSegment(
  group: TrackedFrame[],
  index: number,
  expectedPeople: number,
  sampleFps: number,
): AutoFormationSegment {
  // 段里有每个人都认出来的帧时，站位只按这些帧算；靠旧位置顶上或排除法补号的帧不参与平均。
  // 靠「排法没变」并进来的帧只延长这一段的时间；段里有站定的帧时，站位、画面和待确认都只看站定的帧。
  const wholeGroup = group;
  const stacked = group.every((frame) => frame.stack);
  const steady = group.filter((frame) => !frame.loose);
  if (steady.length > 0) group = steady;
  const cleanFrames = group.filter((frame) => frame.heldDancers === 0 && frame.guessedDancers === 0);
  const dancers = averageDancers((cleanFrames.length > 0 ? cleanFrames : group).map((frame) => frame.dancers), expectedPeople);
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
  const needsReview =
    reviewIssues.some((issue) => issue.status === "open") ||
    group.some((frame) => frame.needsReview || frame.heldDancers > 0 || frame.guessedDancers > 0) || stacked;
  // 代表画面：段内最稳的一帧（并列取靠前的）。
  const representativePool = cleanFrames.length > 0 ? cleanFrames : group;
  const representativeFrame = representativePool.reduce((best, frame) => frame.calmness < best.calmness ? frame : best);

  return {
    segmentId: `auto-segment-${index}`,
    startTime: round2(wholeGroup[0].timestamp),
    endTime: round2(wholeGroup[wholeGroup.length - 1].timestamp),
    representativeTime: round2(representativeFrame.timestamp),
    ...(stacked ? { stacked: true } : {}),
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

function clampDancerToStage(dancer: FormationDancer): FormationDancer {
  const x = Math.min(100, Math.max(0, dancer.x));
  const y = Math.min(100, Math.max(0, dancer.y));
  if (x === dancer.x && y === dancer.y) return dancer;
  return { ...dancer, x, y, depthLayer: getDepthLayerForStageY(y), depthUncertain: true };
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

function worstTrackingState(
  states: Array<FormationDancer["trackingState"]>,
): FormationDancer["trackingState"] {
  if (states.includes("lost")) return "lost";
  if (states.includes("reacquired")) return "reacquired";
  if (states.includes("new")) return "new";
  return "tracked";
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

