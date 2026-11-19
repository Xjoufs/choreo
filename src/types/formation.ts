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
  /** 归整后的形状（一排 / 一列 / 斜线 / 三角形 / V 字 / 两排 / 自由）；只有识别出来的队形有。 */
  shape?: "row" | "column" | "diagonal" | "triangle" | "v" | "inverted-v" | "rows" | "free";
  /** 每排人数，从离镜头近的一排数起（如 [2, 1, 2]）。 */
  shapeRows?: number[];
  /* ── 自动分析的复核信息（人工建的队形没有） ── */
  /** 识别出来、还没被用户确认的队形（缺人靠旧位置顶上、补号、一路纵队等）。 */
  needsReview?: boolean;
  identityBreaks?: FormationIdentityBreak[];
}

export interface FormationIdentityBreak {
  trackId: string;
  timestamp: number;
  reason: "lost" | "reacquired" | "identity-switch" | "low-confidence" | "legacy-track-id" | "ambiguous-match" | "no-confident-match";
}

export type DancerDepthLayer = "back" | "middle" | "front";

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
