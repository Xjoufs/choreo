/**
 * 认人离线评测工具（replay:identity）的共享数据结构。
 */

export type ClickMode = "recorded" | "auto";
export type RunMode = "app" | "frozen-colour" | "main-only";

export interface SparseTruthDancer {
  state: "visible" | "occluded" | "out_of_view" | "uncertain";
  point_xy_norm: [number, number] | null;
  point_xy_px: [number, number] | null;
}

export interface SparseTruthCheckpoint {
  pts: number;
  source_frame_index?: number;
  dancers: Record<string, SparseTruthDancer>;
}

export interface SparseTruth {
  source_id: string;
  image_size: [number, number];
  K: number;
  detection_hz: number;
  checkpoints: SparseTruthCheckpoint[];
  non_targets?: Array<{ pts: number; point_xy_norm: [number, number] }>;
}

/** App 导出 .dance 对应的脚点真值格式。 */
export interface DanceTruthSample {
  t: number;
  dancers: Array<{ id: number; x: number; y: number }>;
}

export interface DanceIdentityTruth {
  video: string;
  people: number;
  samples: DanceTruthSample[];
}

export interface AnchorPickRecord {
  time: number;
  reason?: string;
  usableClicks: number;
}

export interface IdentityEvalMetrics {
  /** 是否存在真值并完成准确度评测 */
  hasTruth: boolean;
  /** 非点名帧总计分格数 */
  cells: number;
  /** 正确格数 */
  correct: number;
  /** 非点名帧编号正确率 (0..1) */
  accuracy: number;
  /** 错认格数 */
  errors: number;
  /** 缺号格数 */
  missing: number;
  /** 缺号但有未编号框盖住的格数 */
  missingWithBox: number;
  /** 重叠遮挡格数（v2 口径，仅研究稀疏真值） */
  overlap: number;
  /** 幻影格数（不可见却给了该号） */
  phantom: number;
  /** 对调次数（同舞者跨检查点编号切入错误编号或从一个错号跳到另一个错号） */
  idSwitches: number;
  /** 最长持续错认时长（秒） */
  longestErrorS: number;
  /** 被挡格：真值人数多于检测框数的采样时刻的格，单独计数，不进 cells（2026-11-30 起；旧报告没有） */
  occludedCells?: number;
  /** 错认格里所给编号把握度 < 1 的格数（会被标待确认的来源；2026-11-30 起） */
  errorsLowConfidence?: number;
  /** 点名次数 */
  anchorCount: number;
  /** 点名时刻列表（升序） */
  anchorTimes: number[];
  /** 相邻点名最大空窗（秒；含片头到首锚与末锚到片尾的全程最大无锚空窗） */
  maxAnchorGapS: number;
  /** 点名之间的内部最大间隔（秒） */
  maxInteriorAnchorGapS: number;
  /** 排除法猜号帧数 */
  guessedFrames: number;
  /** 总抽样帧数 */
  totalFrames: number;
  /** 排除法猜号帧占比 (0..1) */
  guessedFrameRatio: number;
  /** 认人原始输出标签覆盖率 (0..1) */
  rawLabelCoverage: number;
}

export interface IdentityAssetReport {
  asset: string;
  sourceKind: "dev-fixture" | "dance";
  mode: RunMode;
  clicksMode: ClickMode;
  expectedPeople: number;
  durationSeconds: number;
  frameCount: number;
  anchors: AnchorPickRecord[];
  stats: Record<string, number>;
  metrics: IdentityEvalMetrics;
}

export interface IdentityReplayReport {
  schema: "choreostage-identity-replay-v1";
  generatedAt: string;
  mode: RunMode;
  clicksMode: ClickMode;
  assets: IdentityAssetReport[];
  summary: {
    totalCells: number;
    totalCorrect: number;
    totalErrors: number;
    totalMissing: number;
    totalOverlap: number;
    totalOccluded?: number;
    totalErrorsLowConfidence?: number;
    overallAccuracy: number;
    totalIdSwitches: number;
    maxLongestErrorS: number;
    meanGuessedFrameRatio: number;
  };
}
