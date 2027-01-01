/**
 * T-049 — Formation 队形数据模型
 *
 * 将旧模型（以舞者轨迹为核心）重构为新模型（以离散队形快照为核心）。
 * 每个 Formation 是一个时间点上的舞者站位快照。
 */

/** 队形待确认的具体原因（遮挡 / 蹲伏弯腰），按种类汇总涉及的舞者编号。 */
export interface FormationReviewReason {
  unidentifiedCount?: number;
  /**
   * renumbered：编号在 time 秒被改过（对调 / 补点名），请用户核对 dancerIds。手动改过的队形没有跟着重算；updated 的已经跟着换了。
   * identity：这几个人在这段里有时没认准——没认出来、靠旧位置顶上，或者编号是排除法补的、挤成一团后推断的
   * （审查第 2 轮 S7、S8：这些待确认原来不写原因）。只用来显示，不降配准权重、不参与合并挑胜者。
   * shape：站位不太像常见的标准队形，按识别到的原样显示（形状待确认）。
   * nearby：相邻几段合并成这一段时，并进来的段里这几个人被挡住或在蹲下，而显示的这一刻（胜者的代表时刻）他们没有这类问题
   * （第 2 轮收尾 F4：原来把并进来的被挡 / 蹲下原样合并，复核页说「5 号当时在蹲下」，显示的却是 5 号站着那一刻的站位）。
   * 只用来显示（「在前后几秒里被挡住或蹲下过」，不指具体时刻），不降配准权重、不参与合并挑胜者；优先级最低。
   * occluded / posture 只记显示的这一刻（胜者自己）的人，配准按它们降权。
   * relative：用户在时间轴上点选「可能是队形」标记升成的卡（cv/shapeHolds，D10o）：按舞者之间的相对站位找出，站定判断没有收它
   * （大家可能在一起移动、律动或跳），整张卡请用户核对；dancerIds 是全体编号。只用来显示，不参与配准、合并。
   */
  kind: "occluded" | "posture" | "renumbered" | "identity" | "shape" | "nearby" | "relative";
  dancerIds: number[];
  /** 是否存在整段找不到干净帧、只能用原始检测兜底的舞者（为 true 时不应表述为「按相邻时刻补的」）。 */
  whole?: boolean;
  /** 其中触发全段无干净帧兜底的具体舞者编号（dancerIds 的子集，从小到大）。 */
  wholeDancerIds?: number[];
  /** 仅 renumbered：编号从哪一刻起改的（秒）。 */
  time?: number;
  /** 仅 renumbered：这个原来已确认的队形，站位已经按新编号换过了（识别出来的重算过，视频放完以后的直接换了两人）。 */
  updated?: boolean;
  /**
   * 仅 renumbered：改号之前这个队形不用确认。swaps 是那时已经有过几次对调，confirmed 是有没有人点过「正确」。
   * 之后把人换回来、编号和那时一样了，就照这个恢复，不用再确认一遍（盲审第十轮 4.6）。补点名重新认过人以后作废。
   */
  before?: { swaps: number; confirmed?: boolean };
}

/**
 * 队形的形状。row 一排 / column 一列 / diagonal 斜线 / triangle 三角形（含金字塔）/ v 倒 V 字（尖朝后台）、inverted-v V 字（尖朝观众，图上看就是 V；
 * 编号是早先按相反的叫法起的，存在作品里，不改）/
 * rows 多排（含交错）/ grid 对齐方阵 / diamond 菱形 / arc 弧形 / circle 圆形 / free 自由队形。
 */
export type FormationShape =
  | "row" | "column" | "diagonal" | "triangle" | "v" | "inverted-v" | "rows"
  | "grid" | "diamond" | "arc" | "circle" | "free";

/**
 * 一个队形：一段时间里的站位（2026-12-25 主人定：「一个队形应该是多少秒到多少秒，这不是摆 pose，是在队形里跳舞」）。
 * 从几秒到几秒一律取 buildFormationTimeline（src/cv/formationTimeline.ts）算出来的 start / end，不要拿 videoTime 当「这个队形的时间」。
 */
export interface Formation {
  formationId: string;
  name: string;              // 如 "开场队形"、"副歌 V 字"
  /** 代表画面时刻（秒）：检查时对着看的那一帧，总在这个队形的起止时间之内。 */
  videoTime: number;
  /**
   * 人亲手定的起止时间（秒），两个一起给才算数（SET_FORMATION_RANGE 写）。
   * 没有时按识别出来的站定段算；手工队形没有站定段，按相邻队形的时间推算。旧项目没有这两个字段，原样打开。
   */
  startTime?: number;
  endTime?: number;
  dancers: FormationDancer[];
  isAIGenerated: boolean;    // AI 是否生成
  isManuallyEdited: boolean; // 站位由人改过。旧作品只有这一项时仍保护站位。
  /** 编辑器实际改过坐标，切到原始站位仍显示手摆结果。旧档缺省时沿用站位容差。 */
  positionEdited?: true;
  /** 单卡改号临时保护自动站位。记首笔记录和未撤回的笔数，手摆后作废，旧稿没有时不推断。 */
  scopedAutoOrigin?: { formationId: string; videoTime: number; time: number; endTime?: number; a: number; b: number; depth: number };
  nameEdited?: true; // 人亲自改过卡名，即使恰好与自动名同格式也不随识形改写。
  /** 重切拆分、合并或暂时没有对应段时，保留原站定段的时间。下次重建不能在原处再加一张。 */
  rebuildOrigin?: { startTime: number; endTime: number; representativeTime: number };
  thumbnail?: string;        // 队形缩略图 dataURL（可选）
  /** 归整后的形状（一排 / 一列 / 斜线 / 三角形 / V 字 / 两排 / 自由）；只有识别出来的队形有。 */
  shape?: FormationShape;
  /** 命中的标准队形模板（如 rows-3-2、grid-3x2、v-5、arc-7、free），见 src/cv/formationTemplates.ts。 */
  templateId?: string;
  /**
   * 归整前识别到的原始站位（舞台 0–100）。自动识别的队形都有；手工建的、旧项目没有（读档时视为与 dancers 相同）。
   * dancers 是吸附到标准队形后的站位；自由队形 / 形状待确认时两者相同。
   */
  rawDancers?: FormationDancer[];
  /** 每排人数，从离镜头近的一排数起（如 [2, 1, 2]）。 */
  shapeRows?: number[];
  /* ── 自动分析的复核信息（人工建的队形没有） ── */
  /** 识别出来、还没被用户确认的队形（缺人靠旧位置顶上、补号、一路纵队等）。 */
  needsReview?: boolean;
  /** 待确认的具体原因（遮挡 / 蹲伏弯腰等），用户确认后清空。 */
  reviewReasons?: FormationReviewReason[];
  /**
   * 有人对着视频点过「正确」，之后也没有又变成待确认。只有 confirmedFormation（cv/runCorrections）写它。
   * 没有这一项又不待确认，是识别有把握、没列进待确认的（或者旧作品，分不出来）：界面上不能写「已确认」（盲审第十轮 4.2）。
   */
  confirmed?: boolean;
  /** 上一次去掉人时记下的站位：之后加人，新来的人顶上空位用（见 cv/vacatedSpots）。旧作品没有。 */
  vacated?: VacatedSpots;
}

/** 去掉人时记下的站位（主人 2026-12-25：换队员时新来的人直接站到走的人的位置，其他人不动）。 */
export interface VacatedSpots {
  /** 去掉之前每个人（含被去掉的人）站在哪。 */
  before: FormationDancer[];
  /** 去掉之后剩下的人站在哪。之后只要有人不在这里了（被手动挪过、又增减过别的人），这份记录就作废。 */
  after: Array<{ id: number; x: number; y: number }>;
}

export type DancerDepthLayer = "back" | "middle" | "front";

/** 队形中的单个舞者 */
export interface FormationDancer {
  /** 新生成的匿名站位使用全曲唯一负整数；旧档可能沿用缺号。 */
  unidentified?: boolean;
  /** 仅匿名占位（unidentified === true，由 cv/shapeHolds 等生成）：生成该匿名位时实际关联的舞者编号，供桥接与改号精确对应。 */
  fromDancerId?: number;
  id: number;
  name: string;              // 舞者名称/编号
  color?: string;            // 全曲统一显示颜色（#RRGGBB）
  x: number;                 // 舞台坐标 0–100
  y: number;
  depthLayer?: DancerDepthLayer;
  depthUncertain?: boolean;
  trackId?: string;
  trackingState?: "new" | "tracked" | "reacquired" | "lost";
  /** 失跟时本段仍有局部检测框支持位置估计。仅用于归整，身份仍待确认。 */
  observedWhileLost?: true;
  identityConfidence?: number;
}
