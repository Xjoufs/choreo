import type {
  Formation,
  FormationDancer,
  FormationReviewIssue,
  FormationTrackCandidate,
} from "./formation";
import type { FormationMarker } from "./formationMarker";

export type NativePoseEngine = "vision-2d" | "mediapipe" | "yolo";

export type NativePoseTrackingState =
  | "new"
  | "tracked"
  | "reacquired"
  | "lost";

export type NativePoseIdentityBreakReason =
  | "lost"
  | "reacquired"
  | "identity-switch"
  | "low-confidence"
  | "ambiguous-match"
  | "no-confident-match"
  | "legacy-track-id";

export interface NativePoseIdentityBreak {
  trackId: string;
  timestamp: number;
  reason: NativePoseIdentityBreakReason;
}

export interface NativePoseAnalysisRequest {
  uri: string;
  engine: NativePoseEngine;
  expectedPeople: number;
  sampleFps: number;
  maxFormations: number;
  minStableSeconds: number;
  /** First-frame torso points in normalized, top-left video coordinates. */
  targetPoints?: NativePosePoint[];
  /**
   * Bridge per-person keypoint arrays from the native module. Defaults to false:
   * the formation pipeline only consumes footPoint/bbox, and keypoints dominate
   * the bridged and persisted payload size.
   */
  includeKeypoints?: boolean;
}

export interface NativePosePoint {
  x: number;
  y: number;
}

export interface NativePoseBBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface NativePoseKeypoint extends NativePosePoint {
  name?: string;
  index?: number;
  score: number;
}

export interface NativePosePerson {
  targetDancerId?: number;
  trackId: string;
  trackingState: NativePoseTrackingState;
  identityConfidence: number;
  confidence: number;
  keypoints: NativePoseKeypoint[];
  footPoint: NativePosePoint;
  bbox: NativePoseBBox;
  needsReview: boolean;
}

export interface NativePoseFrameDetection {
  timestamp: number;
  /** 采样帧号：导出时补 `round(timestamp × sampleFps)`（T1-4 一致性实验要求）。 */
  frameIndex?: number;
  imageSize: {
    width: number;
    height: number;
  };
  /** Observations sent to tracking; legacy mode may truncate by confidence. */
  detectionCount?: number;
  rawDetectionCount?: number;
  detectionCandidates?: NativePoseDetectionCandidate[];
  matchingDiagnostics?: NativePoseMatchingDiagnostic[];
  persons: NativePosePerson[];
  identityBreaks: NativePoseIdentityBreak[];
  needsReview: boolean;
}

export interface NativePoseDetectionCandidate {
  confidence: number;
  keypoints: NativePoseKeypoint[];
  bbox: NativePoseBBox;
  footPoint: NativePosePoint;
}

export interface NativePoseMatchingDiagnostic {
  trackId: string;
  targetDancerId: number;
  predictionConfidence: number;
  predictionBBox: NativePoseBBox;
  acceptedDetectionIndex: number;
  reason: string;
  candidates: Array<{ detectionIndex: number; score: number; reason: string }>;
}

export interface NativePoseFrameExtractionFailure {
  requestedTimestamp: number;
  message: string;
}

export interface NativePoseAnalysisDiagnostics {
  tracking?: {
    mode: "continuous-video-frames";
    decodedFrameCount: number;
    processedFrameCount: number;
    visionRequestFrameCount: number;
    skippedTimestampCount: number;
    maximumFrameGapSeconds: number;
    firstLosses: Array<{ trackId: string; timestamp: number; reason: string }>;
  };
  targetSelectionMode?: "legacy" | "explicit-first-frame";
  targetRecoveryPolicy?: "legacy" | "hold-lost-until-restart";
  source: "native" | "mock" | "unknown";
  inputUri: string;
  durationSeconds: number;
  attemptedFrameCount: number;
  decodedFrameCount: number;
  frameExtractionFailureCount: number;
  imageSize: {
    width: number;
    height: number;
  };
  frameExtractionFailures: NativePoseFrameExtractionFailure[];
}

export interface NativePoseAnalysisResponse {
  engine: NativePoseEngine;
  platform: string;
  model: string;
  sampleFps: number;
  processingTimeSeconds?: number;
  diagnostics?: NativePoseAnalysisDiagnostics;
  frames: NativePoseFrameDetection[];
}

export interface AutoFormationSegment {
  segmentId: string;
  startTime: number;
  endTime: number;
  representativeTime: number;
  confidence: number;
  lowConfidence: boolean;
  needsReview: boolean;
  identityBreaks: NativePoseIdentityBreak[];
  reviewIssues: FormationReviewIssue[];
  expectedPeople: number;
  detectedPeople: number;
  sourceFrameTimestamps: number[];
  dancers: FormationDancer[];
  unassignedTracks?: FormationTrackCandidate[];
  linkedFormationId: string;
}

export interface FormationTransition {
  transitionId: string;
  fromFormationId: string;
  toFormationId: string;
  startTime: number;
  endTime: number;
  duration: number;
  confidence: number;
  needsReview?: boolean;
  identityBreaks?: NativePoseIdentityBreak[];
}

export interface AutoFormationAnalysisRun {
  targetPoints?: NativePosePoint[];
  targetCoverage?: { usableFrameCount: number; totalFrameCount: number; firstRejectedTime?: number };
  engine: NativePoseEngine;
  platform: string;
  model: string;
  sampleFps: number;
  /** 导出时写出的帧率别名，供研究侧 `convert_iphone_export()` 直接读取（T1-4 一致性实验要求）。 */
  fps?: number;
  expectedPeople: number;
  processedAt: string;
  applicationStatus: "preview" | "applied";
  processingTimeSeconds?: number;
  nativeDiagnostics?: NativePoseAnalysisDiagnostics;
  frames: NativePoseFrameDetection[];
  segments: AutoFormationSegment[];
  formations: Formation[];
  formationMarkers: FormationMarker[];
  formationTransitions: FormationTransition[];
}

export type NativePoseEnergyImpact = "low" | "medium" | "high" | "unknown";

export interface NativePoseCaseEvaluation {
  caseId: string;
  engine: NativePoseEngine;
  complete: boolean;
  identitySwitches: number;
  trackFragments: number;
  missedPeopleRate: number;
  meanFootPointError: number | null;
  formationSegmentAccuracy: number | null;
  transitionIntervalAccuracy: number | null;
  needsReviewRate: number;
  processingSecondsPerVideoMinute: number | null;
  peakMemoryMB: number | null;
  energyImpact: NativePoseEnergyImpact;
}

export interface NativePoseEngineAggregate {
  engine: NativePoseEngine;
  caseIds: string[];
  completeCaseIds: string[];
  identitySwitches: number;
  trackFragments: number;
  meanMissedPeopleRate: number;
  meanFootPointError: number | null;
  meanFormationSegmentAccuracy: number | null;
  meanTransitionIntervalAccuracy: number | null;
  meanNeedsReviewRate: number;
  meanProcessingSecondsPerVideoMinute: number | null;
  peakMemoryMB: number | null;
  energyImpact: NativePoseEnergyImpact;
}

export interface NativePoseAcceptanceThresholds {
  requiredCaseIds: string[];
  maxIdentitySwitchesPerCase: number;
  maxMissedPeopleRate: number;
  maxMeanFootPointError: number;
  maxNeedsReviewRate: number;
}

export interface NativePoseEngineDecision {
  status: "insufficient-evidence" | "no-qualified-engine" | "selected";
  selectedEngine?: NativePoseEngine;
  reason: string;
}
