import type {
  Formation,
  FormationDancer,
  FormationReviewIssue,
  FormationTrackCandidate,
} from "./formation";
import type { FormationMarker } from "./formationMarker";

export type NativePoseEngine = "vision-2d" | "mediapipe" | "coreml";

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
  /** Temporary: record model/forward debug info natively (EXPO_PUBLIC_CHOREO_DEBUG=1). */
  debug?: boolean;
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
  /** 一路纵队：镜头里的人前后叠在一起，被挡住的人的前后次序是猜的。 */
  stacked?: boolean;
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

/**
 * 3 次点名 + 离线身份阶段的运行记录（Beta）。随项目保存：预检量和改错次数是以后调预检阈值唯一的数据来源。
 */
export interface IdentityRunMeta {
  method: "anchored-offline-colour-v1";
  detectionSource: "native" | "mock";
  detectionFps: number;
  /**
   * 这次推断有没有用服装颜色（分析入口的测试开关）。主模型（位置和动作）永远优先；
   * true 时颜色只给主模型没编上号的检测补号，false 时完全不用颜色。
   * 旧项目没有这个字段：当时颜色和动作一起参与推断（颜色优先），也记为 true。
   */
  colourCues?: boolean;
  /** 主模型的跟踪方式（分析入口的选项）：自动 / 积极 / 保守。旧项目没有这个字段，当时都是保守。 */
  tracking?: "auto" | "tracker" | "conservative";
  /** 点名时刻（秒）与每个时刻有效的点击数。 */
  anchorTimes: number[];
  usableClicks: number[];
  /** 服装可分度 S（算不出来为 null）、遮挡 C、缺人 U、多人 X 与分档。 */
  precheck: { S: number | null; C: number; U: number; X: number; comparablePairs: number; tier: "good" | "fair" | "poor" };
  /** 逐帧编号按来源计数：hard（你点的）/ appearance / rule1–3（推断的）。 */
  labelsBySource: Record<string, number>;
  consistencyCuts: number;
  /** 用户在复核页做过的对调：从 time 起 a 号与 b 号互换。 */
  corrections: Array<{ time: number; a: number; b: number }>;
  /** 用户在预览里删掉的队形所占的时段；改错重建时这些时段不再出队形。 */
  removedSpans?: Array<{ start: number; end: number }>;
}

export interface AutoFormationAnalysisRun {
  /** 只在 3 次点名的离线身份阶段产出的结果上存在。 */
  identity?: IdentityRunMeta;
  targetPoints?: NativePosePoint[];
  targetCoverage?: {
    usableFrameCount: number; totalFrameCount: number; firstRejectedTime?: number;
    /** usableFrameCount 里有多少帧靠"上一次的位置"顶上了没有编号的人。 */
    heldFrameCount?: number;
    /** usableFrameCount 里每个人的编号都来自识别本身（没有沿用旧位置、没有排除法补号）的帧数。 */
    completeFrameCount?: number;
  };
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
