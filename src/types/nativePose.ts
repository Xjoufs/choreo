import type {
  Formation,
  FormationDancer,
  FormationReviewReason,
  FormationShape,
} from "./formation";

/** coreml 是正式引擎（打包的 pose-960 模型）；vision-2d 是后备（系统自带的 Apple Vision）。 */
export type NativePoseEngine = "vision-2d" | "coreml";

export type NativePoseTrackingState =
  | "new"
  | "tracked"
  | "reacquired"
  | "lost";

/** 框的来源（D10x）："own" = 本帧直接绑定的实框；"borrowed" = 组帧时从邻帧借来的框。缺失或非法按来源不明处理。 */
export type NativePoseBoxSource = "own" | "borrowed";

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
  /** 框的来源（D10x）：只有 "own" 能当实名证据；"borrowed"、缺失或非法一律不算实名证据。 */
  boxSource?: NativePoseBoxSource;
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

export type AutoFormationHoldSource = "core" | "loose" | "stack" | "motion" | "pose" | "shape";

/**
 * 形状队形标记（cv/shapeHolds，D10o）：卡与卡之间的空档里，按舞者之间的相对站位看出「这里可能有一个队形」（整体可在移动）。
 * 默认不出卡，只在时间轴上标出；用户点选并确认后才升成正式队形卡（holdSource "shape"）。
 * 标记不存盘：每次从逐帧结果、现有站定段和删段现算（见 detectShapeHints），默认态的卡、段、过渡、存档一字不变。
 */
export interface ShapeFormationHint {
  /** shape-hint-<代表时刻毫秒> */
  hintId: string;
  startTime: number;
  endTime: number;
  representativeTime: number;
  /** 形状名（如「前 3 后 2」），行内条与新卡名字用。 */
  label: string;
  shape: FormationShape;
  shapeRows?: number[];
  templateId?: string;
  /** 0–1：段内实框确证的覆盖率与检测分，供时间轴截断排序。 */
  confidence: number;
  source: "shape";
  sourceFrameTimestamps: number[];
  positionFrameTimestamps: number[];
  /** 舞台坐标：代表帧有当帧实框、整段确证率 ≥ 一半的人用号，其余（借框、弱号、松接）一律匿名占位。 */
  dancers: FormationDancer[];
  /** 没认准、卡上没标号的编号（1..expectedPeople 升序）。 */
  missingDancerIds?: number[];
}

export interface AutoFormationSegment {
  segmentId: string;
  startTime: number;
  endTime: number;
  representativeTime: number;
  confidence: number;
  lowConfidence: boolean;
  needsReview: boolean;
  expectedPeople: number;
  detectedPeople: number;
  sourceFrameTimestamps: number[];
  /** 算站位与前后深度实际使用的稳态干净帧时间戳（代表时刻前后 ±0.5 秒子窗口）。 */
  positionFrameTimestamps?: number[];
  dancers: FormationDancer[];
  linkedFormationId: string;
  /** 一路纵队：镜头里的人前后叠在一起，被挡住的人的前后次序是猜的。 */
  stacked?: boolean;
  /** core 站定核心，loose 原地律动，stack 纵队，motion 全员停顿，pose 记录多人同步造型的实测区间，个人仍可移动；
   *  shape 用户点选形状队形标记（cv/shapeHolds，D10o）升成的卡，起止与代表时刻是标记的实测区间，整体可在移动。 */
  holdSource?: AutoFormationHoldSource;
  /** 待确认的具体原因（遮挡 / 蹲伏弯腰等），用户确认后清空。 */
  reviewReasons?: FormationReviewReason[];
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
}

/**
 * 3 次点名 + 离线身份阶段的运行记录（Beta）。随项目保存：预检量和改错次数是以后调预检阈值唯一的数据来源。
 */
/** 一次对调：从 time 起 a 号与 b 号互换；有 endTime 时只换到 endTime 之前（不含）。 */
export interface IdentityCorrection {
  time: number;
  a: number;
  b: number;
  endTime?: number;
  /**
   * 仅 corrections：true = 编辑页「从此起对调编号」换的，后面每个队形的站位（手动改过的也）一起换了；
   * false = 检查页换的，手动改过的没有跟着换。换回来时要照原样来（盲审第十轮 3.2）。旧作品没有这一项，分不清是哪一种。
   */
  placed?: boolean;
}

/** 存进项目的并框事件：time 时刻 dancers（升序、≥ 2 人）挤到了一起。 */
export interface IdentityMergeEventRecord {
  time: number;
  dancers: number[];
}

/** IdentityRunMeta.mergeEvents 最多存这么多条。 */
export const IDENTITY_MERGE_EVENT_LIMIT = 200;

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
  /** 上次识别输出的走位线索，编号已包含 numberingBasis.clicks 次全局改号。det 按原检测顺序，仅供过渡估位。 */
  routeEvidence?: Array<{ time: number; det: number; dancer: number }>;
  /** 排除法错号由点名外观库复核的实框。旧档无此记录时不把 0.8 当独立证据。 */
  reviewedExclusions?: Array<{ time: number; det: number; dancer: number }>;
  /** 识别时的逐帧号、保存的点名各自已包含前几次全段改号。仅用来还原原始证据，不存待核猜号。 */
  numberingBasis?: { labels: number; clicks: number };
  referenceTime?: number;
  mirrorExclusion?: import("../types").MirrorExclusion | null;
  usableClicks: number[];
  /** 每次点名点的位置（归一化，按时刻）：复核时「此处补点名」要带上原来的点名重跑认人。旧项目没有。 */
  clicks?: Array<{ pts: number; points: Array<{ dancer: number; x: number; y: number }> }>;
  /** 服装可分度 S（算不出来为 null）、遮挡 C、缺人 U、多人 X 与分档。 */
  precheck: { S: number | null; C: number; U: number; X: number; comparablePairs: number; tier: "good" | "fair" | "poor" };
  /** 逐帧编号按来源计数：hard（你点的）/ appearance / rule1–3（推断的）。 */
  labelsBySource: Record<string, number>;
  consistencyCuts: number;
  /**
   * 用户在复核页做过的对调：从 time 起 a 号与 b 号互换；有 endTime 时只换 [time, endTime)（2026-11-30 起，
   * 默认换到这两人下一次被确认为止）。同一对人可以有多条首尾相接（「一直改到结尾」= 从终点起再加一条不带终点的）。
   * 旧项目没有 endTime，都是换到结尾。
   */
  corrections: Array<IdentityCorrection>;
  /**
   * 「只在这个队形里对调」的记录（2026-12-25 起；旧项目没有）：这个队形站定的 [time, endTime) 里 a、b 的逐帧编号互换过。
   * 这是这一个队形自己的例外，不是整支舞的编号：「几号是谁」的小图读点名时刻的逐帧编号时要先把它还原
   * （cv/dancerReference）。不带进重新认人，也不计入改错次数。之后整支舞的对调盖到这一段时，记录里的编号跟着换。
   */
  scopedSwaps?: Array<IdentityCorrection>;
  /**
   * 认人时记下的并框事件（2026-11-30 起；旧项目没有）：time 时刻 dancers 这几个人挤到了一起（只存涉及 ≥ 2 个有号的人的，
   * 按时间排序，最多 IDENTITY_MERGE_EVENT_LIMIT 条）。复核时用来说明「编号是推断的」和算对调的终点。
   */
  mergeEvents?: Array<IdentityMergeEventRecord>;
  /** 用户在预览里删掉的队形所占的时段；改错重建时这些时段不再出队形。 */
  removedSpans?: Array<{ start: number; end: number }>;
}

export interface AutoFormationAnalysisRun {
  /** 只在 3 次点名的离线身份阶段产出的结果上存在。 */
  identity?: IdentityRunMeta;
  /**
   * D11a（R2）：原始数据里出现过 person.boxSource 字段（不论值是否合法）。读档规范化记下，存档、分享照写；
   * 有它就按新档口径，清洗掉非法来源也不会退回旧档。
   */
  boxSourceRecorded?: true;
  /** 无 identity 的旧分析删掉队形时记下的已删时段（D10x，1-S1）；有 identity 时仍记在 identity.removedSpans。 */
  removedSpans?: Array<{ start: number; end: number }>;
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
