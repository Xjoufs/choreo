import { buildAutoFormationAnalysisRun } from "../cv/autoFormationAnalysis";
import type { StageCalibration } from "../types";
import type {
  AutoFormationAnalysisRun,
  NativePoseAnalysisRequest,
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

/** Identity confidence below which a person is flagged for review (mirrors NativePoseIdentityTracker.swift). */
const IDENTITY_REVIEW_THRESHOLD = 0.55;

export interface ChoreoPoseNativeModule {
  analyzeVideo(request: NativePoseAnalysisRequest): Promise<unknown>;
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

export interface RunNativeAutoFormationAnalysisOptions {
  calibration: StageCalibration | null;
  nativeModule?: ChoreoPoseNativeModule | null;
  videoDuration?: number;
}

export interface RunNativePoseEngineComparisonOptions {
  nativeModule?: ChoreoPoseNativeModule | null;
}

export async function runNativeAutoFormationAnalysis(
  request: NativePoseAnalysisRequest,
  options: RunNativeAutoFormationAnalysisOptions,
): Promise<AutoFormationAnalysisRun> {
  assertSupportedNativePoseExpectedPeople(request.expectedPeople);
  assertTargetSelection(request);
  const nativeModule =
    options.nativeModule === undefined
      ? tryLoadChoreoPoseNativeModule()
      : options.nativeModule;

  if (!nativeModule) {
    if (isMockNativePoseEnabled() && !request.targetPoints) {
      const response = createMockPoseAnalysisResponse(request);
      const frames = filterFramesToVideoDuration(
        response.frames,
        options.videoDuration,
        response.sampleFps || request.sampleFps,
      );
      assertNativePoseFramesAvailable(frames, response.diagnostics);
      return buildAutoFormationAnalysisRun({
        frames,
        expectedPeople: request.expectedPeople,
        sampleFps: request.sampleFps,
        maxFormations: request.maxFormations,
        minStableSeconds: request.minStableSeconds,
        calibration: options.calibration,
        platform: response.platform,
        model: response.model,
        engine: response.engine,
        processingTimeSeconds: response.processingTimeSeconds,
        nativeDiagnostics: response.diagnostics,
      });
    }
    throw createChoreoPoseUnavailableError();
  }

  const rawResponse = await nativeModule.analyzeVideo(
    isPoseDebugEnabled() ? { ...request, debug: true } : request,
  );
  const response = normalizeNativePoseAnalysisResponse(rawResponse, request.engine);
  const frames = filterFramesToVideoDuration(
    response.frames,
    options.videoDuration,
    response.sampleFps || request.sampleFps,
  );
  assertNativePoseFramesAvailable(frames, response.diagnostics);
  if (request.targetPoints) {
    for (const frame of frames) {
      const ids = frame.persons.map((person) => person.targetDancerId);
      if (ids.length !== request.expectedPeople || new Set(ids).size !== request.expectedPeople ||
        ids.some((id) => !Number.isInteger(id) || id! < 1 || id! > request.expectedPeople)) {
        throw new Error("原生模块未返回完整的选人编号（targetDancerId），请安装支持选人的新版后重试。");
      }
    }
  }
  return buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: request.expectedPeople,
    sampleFps: response.sampleFps || request.sampleFps,
    maxFormations: request.maxFormations,
    minStableSeconds: request.minStableSeconds,
    calibration: options.calibration,
    platform: response.platform || "ios",
    model: response.model || `ios-${request.engine}`,
    engine: response.engine,
    processingTimeSeconds: response.processingTimeSeconds,
    nativeDiagnostics: response.diagnostics,
    targetPoints: request.targetPoints,
  });
}

function assertTargetSelection(request: NativePoseAnalysisRequest): void {
  const points = request.targetPoints;
  if (points === undefined) return;
  if (!Array.isArray(points) || points.length !== request.expectedPeople || points.some((point) =>
    !point || ![point.x, point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) ||
    new Set(points.map((point) => `${point.x},${point.y}`)).size !== points.length) {
    throw new Error("选人无效：请在首帧为每名舞者选择一个不同的身体位置（targetPoints）。");
  }
}

export async function runNativePoseEngineComparison(
  request: Omit<NativePoseAnalysisRequest, "engine">,
  options: RunNativePoseEngineComparisonOptions = {},
): Promise<[NativePoseAnalysisResponse, NativePoseAnalysisResponse]> {
  assertSupportedNativePoseExpectedPeople(request.expectedPeople);
  const nativeModule =
    options.nativeModule === undefined
      ? tryLoadChoreoPoseNativeModule()
      : options.nativeModule;
  if (!nativeModule) {
    throw createChoreoPoseUnavailableError();
  }

  const responses: NativePoseAnalysisResponse[] = [];
  for (const engine of ["vision-2d", "mediapipe"] as const) {
    const rawResponse = await nativeModule.analyzeVideo({ ...request, engine });
    responses.push(normalizeNativePoseAnalysisResponse(rawResponse, engine));
  }
  return responses as [NativePoseAnalysisResponse, NativePoseAnalysisResponse];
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

export function filterFramesToVideoDuration(
  frames: NativePoseFrameDetection[],
  videoDuration: number | undefined,
  sampleFps: number,
): NativePoseFrameDetection[] {
  const finiteFrames = frames.filter(
    (frame) => Number.isFinite(frame.timestamp) && frame.timestamp >= 0,
  );
  if (!Number.isFinite(videoDuration) || !videoDuration || videoDuration <= 0) {
    return finiteFrames;
  }
  const sampleInterval = Number.isFinite(sampleFps) && sampleFps > 0
    ? 1 / sampleFps
    : 1;
  return finiteFrames.filter(
    (frame) => frame.timestamp <= videoDuration + sampleInterval,
  );
}

function assertNativePoseFramesAvailable(
  frames: NativePoseFrameDetection[],
  diagnostics: NativePoseAnalysisDiagnostics | undefined,
): void {
  if (frames.length > 0) return;
  const attempted = diagnostics?.attemptedFrameCount ?? "unavailable";
  const decoded = diagnostics?.decodedFrameCount ?? "unavailable";
  const failures = diagnostics?.frameExtractionFailureCount ?? "unavailable";
  throw new Error(
    `Native pose analysis produced no valid frames after normalization and video-duration filtering (attempted=${attempted}, decoded=${decoded}, failures=${failures}).`,
  );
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

export function assertSupportedNativePoseExpectedPeople(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 8) {
    throw new Error("Native pose analysis supports an integer dancer count from 1 to 8.");
  }
  return value;
}

export function createChoreoPoseUnavailableError(): Error {
  return new Error(
    "ChoreoPose native module is unavailable. Install an iOS development build with the local ChoreoPose Expo module; Expo Go, web, and Docker cannot run offline native recognition.",
  );
}

function loadChoreoPoseNativeModule(): ChoreoPoseNativeModule {
  try {
    const expoModulesCore = require("expo-modules-core") as {
      requireNativeModule?: (moduleName: string) => ChoreoPoseNativeModule;
    };
    const module = expoModulesCore.requireNativeModule?.("ChoreoPose");
    if (!module) {
      throw createChoreoPoseUnavailableError();
    }
    return module;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("iOS development build")
    ) {
      throw error;
    }
    throw createChoreoPoseUnavailableError();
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
  // Untracked (legacy) payloads are always reviewable. Native tracks already carry
  // needsReview from NativePoseIdentityTracker; the same rule is re-applied here as a
  // floor so older persisted runs and partial payloads normalize identically.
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

function createMockPoseAnalysisResponse(
  request: NativePoseAnalysisRequest,
): NativePoseAnalysisResponse {
  const expectedPeople = Math.max(1, Math.min(8, Math.floor(request.expectedPeople)));
  return {
    engine: request.engine,
    platform: "ios",
    model: `mock-ios-${request.engine}`,
    sampleFps: request.sampleFps,
    diagnostics: {
      source: "mock",
      inputUri: request.uri,
      durationSeconds: 6,
      attemptedFrameCount: 4,
      decodedFrameCount: 4,
      frameExtractionFailureCount: 0,
      imageSize: { width: 1000, height: 1000 },
      frameExtractionFailures: [],
    },
    frames: [
      createMockFrame(0, expectedPeople, "line"),
      createMockFrame(1, expectedPeople, "line"),
      createMockFrame(4, expectedPeople, "arc"),
      createMockFrame(5, expectedPeople, "arc"),
    ],
  };
}

function createMockFrame(
  timestamp: number,
  expectedPeople: number,
  layout: "line" | "arc",
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1000, height: 1000 },
    detectionCount: expectedPeople,
    persons: Array.from({ length: expectedPeople }, (_, index) => {
      const point = mockFootPoint(index, expectedPeople, layout);
      const x = point.x * 1000;
      const y = point.y * 1000;
      return {
        trackId: `mock-track-${index + 1}`,
        trackingState: timestamp === 0 ? "new" : "tracked",
        identityConfidence: 0.92,
        confidence: 0.92,
        footPoint: { x, y },
        bbox: { x1: x - 24, y1: y - 160, x2: x + 24, y2: y },
        keypoints: [],
        needsReview: false,
      };
    }),
    identityBreaks: [],
    needsReview: false,
  };
}

function mockFootPoint(
  index: number,
  expectedPeople: number,
  layout: "line" | "arc",
): NativePosePoint {
  if (expectedPeople === 1) {
    return layout === "line" ? { x: 0.5, y: 0.78 } : { x: 0.5, y: 0.48 };
  }
  const t = index / (expectedPeople - 1);
  return layout === "line"
    ? { x: 0.2 + t * 0.6, y: 0.78 }
    : { x: 0.32 + t * 0.36, y: 0.38 + Math.abs(t - 0.5) * 0.62 };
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
