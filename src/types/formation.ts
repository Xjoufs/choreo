/**
 * T-049 — Formation 队形数据模型
 *
 * 将旧模型（以舞者轨迹为核心）重构为新模型（以离散队形快照为核心）。
 * 每个 Formation 是一个时间点上的舞者站位快照。
 */

/** 一个队形：时间点上的舞者站位快照 */
export interface Formation {
  formationId: string;
  name: string;              // 如 "开场队形"、"副歌 V 字"
  videoTime: number;         // 视频时间点（秒）
  dancers: FormationDancer[];
  isAIGenerated: boolean;    // AI 是否生成
  isManuallyEdited: boolean; // 是否被手动修正过
  thumbnail?: string;        // 队形缩略图 dataURL（可选）
  /* ── 自动分析的复核信息（人工建的队形没有） ── */
  needsReview?: boolean;
  unassignedTracks?: FormationTrackCandidate[];
  reviewIssues?: FormationReviewIssue[];
  identityBreaks?: FormationIdentityBreak[];
}

export interface FormationIdentityBreak {
  trackId: string;
  timestamp: number;
  reason: "lost" | "reacquired" | "identity-switch" | "low-confidence" | "legacy-track-id" | "ambiguous-match" | "no-confident-match";
}

export type DancerDepthLayer = "back" | "middle" | "front";

export type FormationReviewReason =
  | "missing-dancer"
  | "identity-ambiguous"
  | "low-confidence"
  | "extra-detection"
  | "legacy";

export interface FormationReviewIssue {
  issueId: string;
  dancerId?: number;
  startTime: number;
  endTime: number;
  reason: FormationReviewReason;
  confidence: number;
  candidateDancerIds?: number[];
  sourceTrackIds: string[];
  status: "open" | "resolved";
}

/** 队形中的单个舞者 */
export interface FormationDancer {
  id: number;
  name: string;              // 舞者名称/编号
  color?: string;            // 全曲统一显示颜色（#RRGGBB）
  x: number;                 // 舞台坐标 0–100
  y: number;
  depthLayer?: DancerDepthLayer;
  depthUncertain?: boolean;
  trackId?: string;
  trackingState?: "new" | "tracked" | "reacquired" | "lost";
  identityConfidence?: number;
}

export interface FormationTrackCandidate {
  trackId: string;
  x: number;
  y: number;
  confidence: number;
  trackingState: "new" | "tracked" | "reacquired";
  identityConfidence: number;
}
