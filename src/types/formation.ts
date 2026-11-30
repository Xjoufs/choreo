/**
 * T-049 — Formation 队形数据模型
 *
 * 将旧模型（以舞者轨迹为核心）重构为新模型（以离散队形快照为核心）。
 * 每个 Formation 是一个时间点上的舞者站位快照。
 */

/** 队形待确认的具体原因（遮挡 / 蹲伏弯腰），按种类汇总涉及的舞者编号。 */
export interface FormationReviewReason {
  /** renumbered：编号在 time 秒被改过（对调 / 补点名），这个手动改过的队形没有跟着重算，请用户核对 dancerIds。 */
  kind: "occluded" | "posture" | "renumbered";
  dancerIds: number[];
  /** 是否存在整段找不到干净帧、只能用原始检测兜底的舞者（为 true 时不应表述为「按相邻时刻补的」）。 */
  whole?: boolean;
  /** 其中触发全段无干净帧兜底的具体舞者编号（dancerIds 的子集，从小到大）。 */
  wholeDancerIds?: number[];
  /** 仅 renumbered：编号从哪一刻起改的（秒）。 */
  time?: number;
}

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
  /** 待确认的具体原因（遮挡 / 蹲伏弯腰等），用户确认后清空。 */
  reviewReasons?: FormationReviewReason[];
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
