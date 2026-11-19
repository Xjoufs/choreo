import type {
  AutoFormationAnalysisRun,
  NativePoseAnalysisResponse,
  NativePoseAnalysisDiagnostics,
  NativePoseBBox,
  NativePoseEngine,
  NativePoseFrameDetection,
  NativePoseIdentityBreak,
  NativePoseKeypoint,
  NativePosePerson,
  NativePosePoint,
  NativePoseTrackingState,
} from "../types/nativePose";

declare const require: (name: string) => unknown;

/** Identity confidence below which a stored person is flagged for review (the stable-slot gate is the same 0.55). */
const IDENTITY_REVIEW_THRESHOLD = 0.55;

export interface ChoreoPoseNativeModule {
  /** Temporary debug snapshot (see PoseDebugRecorder.swift); absent in older builds. */
  getPoseDebugSnapshot?(): unknown;
}

/** Temporary on-device debug strip / debug-pose.json; build-time flag. */
export function isPoseDebugEnabled(): boolean {
  return process.env.EXPO_PUBLIC_CHOREO_DEBUG === "1";
}

export function readPoseDebugSnapshot(): unknown {
  return tryLoadChoreoPoseNativeModule()?.getPoseDebugSnapshot?.() ?? null;
}

export function normalizeNativePoseAnalysisResponse(
  value: unknown,
  requestedEngine: NativePoseEngine,
): NativePoseAnalysisResponse {
  const response = asRecord(value);
  const engine = isNativePoseEngine(response.engine)
    ? response.engine
    : requestedEngine;
  const rawFrames = Array.isArray(response.frames) ? response.frames : [];
  const diagnostics = normalizeNativePoseAnalysisDiagnostics(response.diagnostics);

  return {
    engine,
    platform: typeof response.platform === "string" ? response.platform : "ios",
    model:
      typeof response.model === "string"
        ? response.model
        : engine === "vision-2d"
          ? "apple-vision-2d"
          : engine === "coreml"
            ? "pose-960-coreml"
            : "mediapipe-pose-landmarker",
    sampleFps: finiteNumber(response.sampleFps, 1),
    ...(typeof response.processingTimeSeconds === "number" &&
    Number.isFinite(response.processingTimeSeconds)
      ? { processingTimeSeconds: response.processingTimeSeconds }
      : {}),
    ...(diagnostics ? { diagnostics } : {}),
    frames: rawFrames.flatMap((frame, frameIndex) => {
      const timestamp = asRecord(frame).timestamp;
      return typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp >= 0
        ? [normalizeFrame(frame, frameIndex)]
        : [];
    }),
  };
}

function normalizeNativePoseAnalysisDiagnostics(
  value: unknown,
): NativePoseAnalysisDiagnostics | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const diagnostics = asRecord(value);
  const tracking = asRecord(diagnostics.tracking);
  const imageSize = asRecord(diagnostics.imageSize);
  const rawFailures = Array.isArray(diagnostics.frameExtractionFailures)
    ? diagnostics.frameExtractionFailures
    : [];
  const source = diagnostics.source === "native" || diagnostics.source === "mock"
    ? diagnostics.source
    : "unknown";

  return {
    source,
    ...(tracking.mode === "continuous-video-frames" ? {
      tracking: {
        mode: "continuous-video-frames" as const,
        decodedFrameCount: nonNegativeInteger(tracking.decodedFrameCount),
        processedFrameCount: nonNegativeInteger(tracking.processedFrameCount),
        visionRequestFrameCount: nonNegativeInteger(tracking.visionRequestFrameCount),
        skippedTimestampCount: nonNegativeInteger(tracking.skippedTimestampCount),
        maximumFrameGapSeconds: Math.max(0, finiteNumber(tracking.maximumFrameGapSeconds, 0)),
        firstLosses: (Array.isArray(tracking.firstLosses) ? tracking.firstLosses : []).flatMap((item) => {
          const loss = asRecord(item);
          return typeof loss.trackId === "string" && typeof loss.reason === "string" &&
            typeof loss.timestamp === "number" && Number.isFinite(loss.timestamp) && loss.timestamp >= 0
            ? [{ trackId: loss.trackId, timestamp: loss.timestamp, reason: loss.reason }] : [];
        }),
      },
    } : {}),
    ...(diagnostics.targetSelectionMode === "legacy" || diagnostics.targetSelectionMode === "explicit-first-frame"
      ? { targetSelectionMode: diagnostics.targetSelectionMode } : {}),
    ...(diagnostics.targetRecoveryPolicy === "legacy" || diagnostics.targetRecoveryPolicy === "hold-lost-until-restart"
      ? { targetRecoveryPolicy: diagnostics.targetRecoveryPolicy } : {}),
    inputUri: typeof diagnostics.inputUri === "string" ? diagnostics.inputUri : "",
    durationSeconds: Math.max(0, finiteNumber(diagnostics.durationSeconds, 0)),
    attemptedFrameCount: nonNegativeInteger(diagnostics.attemptedFrameCount),
    decodedFrameCount: nonNegativeInteger(diagnostics.decodedFrameCount),
    frameExtractionFailureCount: nonNegativeInteger(
      diagnostics.frameExtractionFailureCount,
    ),
    imageSize: {
      width: Math.max(0, finiteNumber(imageSize.width, 0)),
      height: Math.max(0, finiteNumber(imageSize.height, 0)),
    },
    frameExtractionFailures: rawFailures.flatMap((item) => {
      const failure = asRecord(item);
      if (
        typeof failure.requestedTimestamp !== "number" ||
        !Number.isFinite(failure.requestedTimestamp)
      ) return [];
      return [{
        requestedTimestamp: Math.max(0, failure.requestedTimestamp),
        message: typeof failure.message === "string" ? failure.message : "",
      }];
    }),
  };
}

export function getConfiguredNativePoseEngine(): NativePoseEngine {
  const configured = process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE;
  if (configured === "vision-2d" || configured === "mediapipe" || configured === "coreml") {
    return configured;
  }
  if (isMockNativePoseEnabled()) {
    return "mediapipe";
  }
  throw new Error(
    "Set EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE to vision-2d, mediapipe or coreml for this experimental build. No production default has been selected.",
  );
}

function loadChoreoPoseNativeModule(): ChoreoPoseNativeModule {
  try {
    const expoModulesCore = require("expo-modules-core") as {
      requireNativeModule?: (moduleName: string) => ChoreoPoseNativeModule;
    };
    const module = expoModulesCore.requireNativeModule?.("ChoreoPose");
    if (!module) throw new Error("ChoreoPose native module is unavailable.");
    return module;
  } catch {
    throw new Error("ChoreoPose native module is unavailable.");
  }
}

function tryLoadChoreoPoseNativeModule(): ChoreoPoseNativeModule | null {
  try {
    return loadChoreoPoseNativeModule();
  } catch {
    return null;
  }
}

export function isMockNativePoseEnabled(): boolean {
  const value = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  return value === "1" || value?.toLowerCase() === "true";
}

function normalizeFrame(value: unknown, frameIndex: number): NativePoseFrameDetection {
  const frame = asRecord(value);
  const imageSize = asRecord(frame.imageSize);
  const timestamp = finiteNumber(frame.timestamp, frameIndex);
  const rawPersons = Array.isArray(frame.persons) ? frame.persons : [];
  const normalizedPersons = rawPersons.map((person, personIndex) =>
    normalizePerson(person, frameIndex, personIndex),
  );
  const identityBreaks = normalizeIdentityBreaks(frame.identityBreaks, timestamp);

  for (const person of normalizedPersons) {
    if (person.needsReview && !identityBreaks.some((item) => item.trackId === person.trackId)) {
      identityBreaks.push({
        trackId: person.trackId,
        timestamp,
        reason: person.trackingState === "reacquired" ? "reacquired" : "legacy-track-id",
      });
    }
  }

  return {
    timestamp,
    imageSize: {
      width: finiteNumber(imageSize.width, 0),
      height: finiteNumber(imageSize.height, 0),
    },
    ...(Number.isFinite(frame.detectionCount)
      ? { detectionCount: nonNegativeInteger(frame.detectionCount) }
      : {}),
    ...(Number.isFinite(frame.rawDetectionCount)
      ? { rawDetectionCount: nonNegativeInteger(frame.rawDetectionCount) } : {}),
    ...(Array.isArray(frame.detectionCandidates) ? {
      detectionCandidates: frame.detectionCandidates.map((item) => {
        const candidate = asRecord(item);
        const keypoints = normalizeKeypoints(candidate.keypoints);
        const bbox = normalizeBBox(candidate.bbox, keypoints);
        return { confidence: clamp01(finiteNumber(candidate.confidence, 0)), keypoints, bbox,
          footPoint: normalizeFootPoint(candidate.footPoint, bbox, keypoints) };
      }),
    } : {}),
    ...(Array.isArray(frame.matchingDiagnostics) ? {
      matchingDiagnostics: frame.matchingDiagnostics.map((item) => {
        const diagnostic = asRecord(item);
        return {
          trackId: String(diagnostic.trackId ?? ""),
          targetDancerId: nonNegativeInteger(diagnostic.targetDancerId),
          predictionConfidence: finiteNumber(diagnostic.predictionConfidence, 0),
          predictionBBox: normalizeBBox(diagnostic.predictionBBox, []),
          acceptedDetectionIndex: finiteNumber(diagnostic.acceptedDetectionIndex, -1),
          reason: String(diagnostic.reason ?? ""),
          candidates: (Array.isArray(diagnostic.candidates) ? diagnostic.candidates : []).map((raw) => {
            const candidate = asRecord(raw);
            return { detectionIndex: finiteNumber(candidate.detectionIndex, -1),
              score: finiteNumber(candidate.score, 0), reason: String(candidate.reason ?? "") };
          }),
        };
      }),
    } : {}),
    persons: normalizedPersons,
    identityBreaks,
    needsReview:
      frame.needsReview === true ||
      identityBreaks.length > 0 ||
      normalizedPersons.some((person) => person.needsReview),
  };
}

function normalizePerson(
  value: unknown,
  frameIndex: number,
  personIndex: number,
): NativePosePerson {
  const person = asRecord(value);
  const hasNativeTrackId = typeof person.trackId === "string" && person.trackId.length > 0;
  const trackId = hasNativeTrackId
    ? person.trackId as string
    : typeof person.id === "string" || typeof person.id === "number"
      ? String(person.id)
      : `untracked-${frameIndex}-${personIndex}`;
  const trackingState = isTrackingState(person.trackingState)
    ? person.trackingState
    : "new";
  const confidence = clamp01(finiteNumber(person.confidence, 0));
  const identityConfidence = clamp01(
    finiteNumber(person.identityConfidence, hasNativeTrackId ? confidence : 0),
  );
  const keypoints = normalizeKeypoints(person.keypoints);
  const bbox = normalizeBBox(person.bbox, keypoints);
  const footPoint = normalizeFootPoint(person.footPoint, bbox, keypoints);
  // Payloads without a track id are always reviewable; the same rule is re-applied to
  // stored runs so partial payloads normalize identically.
  const needsReview =
    !hasNativeTrackId ||
    person.needsReview === true ||
    identityConfidence < IDENTITY_REVIEW_THRESHOLD ||
    trackingState === "reacquired" ||
    trackingState === "lost";

  return {
    trackId,
    ...(Number.isInteger(person.targetDancerId) && Number(person.targetDancerId) >= 1 && Number(person.targetDancerId) <= 8
      ? { targetDancerId: Number(person.targetDancerId) } : {}),
    trackingState,
    identityConfidence,
    confidence,
    keypoints,
    footPoint,
    bbox,
    needsReview,
  };
}

function normalizeKeypoints(value: unknown): NativePoseKeypoint[] {
  if (!Array.isArray(value)) return [];
  return value.map((item, index) => {
    const keypoint = asRecord(item);
    return {
      ...(typeof keypoint.name === "string" ? { name: keypoint.name } : {}),
      index: typeof keypoint.index === "number" ? keypoint.index : index,
      x: finiteNumber(keypoint.x, 0),
      y: finiteNumber(keypoint.y, 0),
      score: clamp01(
        finiteNumber(keypoint.score, finiteNumber(keypoint.confidence, 0)),
      ),
    };
  });
}

function normalizeBBox(value: unknown, keypoints: NativePoseKeypoint[]): NativePoseBBox {
  const bbox = asRecord(value);
  if ([bbox.x1, bbox.y1, bbox.x2, bbox.y2].every(Number.isFinite)) {
    return {
      x1: Number(bbox.x1),
      y1: Number(bbox.y1),
      x2: Number(bbox.x2),
      y2: Number(bbox.y2),
    };
  }
  if ([bbox.x, bbox.y, bbox.width, bbox.height].every(Number.isFinite)) {
    const x = Number(bbox.x);
    const y = Number(bbox.y);
    return {
      x1: x,
      y1: y,
      x2: x + Number(bbox.width),
      y2: y + Number(bbox.height),
    };
  }
  if (keypoints.length > 0) {
    return {
      x1: Math.min(...keypoints.map((point) => point.x)),
      y1: Math.min(...keypoints.map((point) => point.y)),
      x2: Math.max(...keypoints.map((point) => point.x)),
      y2: Math.max(...keypoints.map((point) => point.y)),
    };
  }
  return { x1: 0, y1: 0, x2: 0, y2: 0 };
}

function normalizeFootPoint(
  value: unknown,
  bbox: NativePoseBBox,
  keypoints: NativePoseKeypoint[],
): NativePosePoint {
  const point = asRecord(value);
  if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
    return { x: Number(point.x), y: Number(point.y) };
  }
  const feet = keypoints.filter((item) =>
    item.name?.toLowerCase().includes("ankle") ||
    item.name?.toLowerCase().includes("heel") ||
    item.name?.toLowerCase().includes("foot"),
  );
  if (feet.length > 0) {
    return {
      x: feet.reduce((sum, item) => sum + item.x, 0) / feet.length,
      y: feet.reduce((sum, item) => sum + item.y, 0) / feet.length,
    };
  }
  return { x: (bbox.x1 + bbox.x2) / 2, y: bbox.y2 };
}

function normalizeIdentityBreaks(
  value: unknown,
  fallbackTimestamp: number,
): NativePoseIdentityBreak[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const identityBreak = asRecord(item);
    if (typeof identityBreak.trackId !== "string") return [];
    const reason = isIdentityBreakReason(identityBreak.reason)
      ? identityBreak.reason
      : "low-confidence";
    return [{
      trackId: identityBreak.trackId,
      timestamp: finiteNumber(identityBreak.timestamp, fallbackTimestamp),
      reason,
    }];
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nonNegativeInteger(value: unknown): number {
  return Math.max(0, Math.floor(finiteNumber(value, 0)));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function isNativePoseEngine(value: unknown): value is NativePoseEngine {
  return value === "vision-2d" || value === "mediapipe" || value === "coreml";
}

function isTrackingState(value: unknown): value is NativePoseTrackingState {
  return value === "new" || value === "tracked" || value === "reacquired" || value === "lost";
}

function isIdentityBreakReason(
  value: unknown,
): value is NativePoseIdentityBreak["reason"] {
  return value === "lost" ||
    value === "reacquired" ||
    value === "identity-switch" ||
    value === "low-confidence" ||
    value === "ambiguous-match" ||
    value === "no-confident-match" ||
    value === "legacy-track-id";
}
