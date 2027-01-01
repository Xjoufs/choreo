/**
 * 真实走位轨迹（设计稿 1.4，副方案 2.1–2.4；队形质量设计稿 E1–E4）：从已保存的逐帧（10 Hz）编号和脚点现算，不存盘。
 *
 * 每段过渡 = 上一个队形站定段结束 → 下一个队形站定段开始（整段，不限 3 秒）。每个人：
 *   1. 取这段里这个人的检测：去掉丢失、低分（< 0.3）、被前面的人挡住一大半（> 60%）的帧；
 *      脚点（E1）：两踝都可信、且两踝 y 差 < 0.05 框高时，x 取两踝中点、y 取较低（画面里更靠下）的那只——
 *      两脚同高时支撑脚在两只脚之间来回换边，脚点会左右跳 100–200 像素，被误判成串号；
 *      其余情况照旧用 bodyPoints.groundPointOf（支撑脚，没有可靠踝点就 max(footPoint.y, bbox.y2)）。
 *      蹲下 / 起跳（框高不到 0.75 人高且脚点突然往上跳 > 0.08 人高）的帧去掉。
 *   2. 按步速切段：相邻两帧快过 3.5 人高 / 秒就断开；再挑一串前后接得上（≤ 2.5 人高 / 秒）的段，帧数最多的那串。
 *      没挑上的段：≤ 3 帧是尖刺（按短洞补，标 filled）；更长的是中途串号（切掉，这段标 suspect，直线连）。
 *   3. 每一段连续的点做对称平滑（3 帧中位数 + 5 帧二项式），不让圆点落后于视频。
 *   4. 换成舞台坐标（与队形同源：有校准用校准，没有用地面估计，估不出来按画面比例）。
 *   5. 补洞（E3）：≤ 1 秒三次 Hermite 平滑补；更长的（不论多长，被挡住的人）缓入缓出补（都标 filled），看得见的部分保留。
 *      只有看到的帧 < 35%、或可信（非 suspect）帧 < 50% 时，这个人这段才整段退回直线（fallback: "linear"）。
 *   6. 接到队形站位（E2，返工 1 C-R1/R2）：每个队形估一个「实测站位 → 显示站位」的变换（平移 + 横纵各自缩放，全组最小二乘；
 *      缩放夹在 0.67–1.5，不把原地晃动按模板尺度放大 2–5 倍；实测站位 = 站定段里每人脚点的舞台坐标中位数，和走位线同一套坐标）。
 *      过渡中变换按时间从前一个队形线性插到后一个，作用在实测路线上；剩下的个人残差再沿整段线性分摊（零跳变，绕行形状保留）。
 *      摊开前的个人残差按实测格数（除回缩放）> 16 格退回直线。
 *   7. 走动段（E4，返工 2 C-R5）：在实测路线上，每帧取前后各 0.5 秒（共 1 秒）的中位位置 m(t)，「1 秒净速」=
 *      |m(t + 0.5) − m(t − 0.5)| ÷ 1 秒；净速 > 0.5 人高 / 秒的帧算在走，间隔 < 0.5 秒的走动帧连成一段，首尾净位移 < 0.4 人高的段丢掉
 *      （原地晃）。每人得到若干走动段 moves；leaveAt = 第一段开始、arriveAt = 最后一段结束。一段过渡的走动时段 =
 *      全组走动段的并集（间隔 < 0.5 秒的合并，前后各留 0.2 秒，transitionActiveSpans）。
 *      短过渡（< 3 秒）里算不出走动段的人（S8，审查第 1 轮；第 2 轮 A1 / A2；收尾 F1）：起止实测位移 ≥ 0.5 人高、显示站位也动了
 *      （> 4 格、方向和实测一致）时，按投影进度取他自己离开（最后一次进度 < 10%）到到达（之后第一次进度 > 90%）的那一段当走动
 *      （displacementMove），不是整段过渡。
 *      全组走动时段之间不到 0.3 秒的「原地」并掉（收尾 F2）；没有路线（没 activePoints）的人显示位移 ÷ 走动时段总长超过
 *      NO_ROUTE_MAX_SPEED 时，以全组时段为中心把走动时段扩到够长（收尾 F1）。
 *   8. 默认模式的路线（C-R4 / C-R6）：activePoints 覆盖 [leaveAt, arriveAt]，1 秒中位数 + 轻平滑；走动段之间的停顿保持在上一段结束的位置；
 *      接到显示站位上时变换和残差只在走动段里推进（停顿时不漂），首点 = 起点站位、末点 = 终点站位；points 仍是完整路线。
 *      残差太大退直线时也按走动钟走（每段走动起止各一个点，停顿是平的；第 2 轮 A3）。
 */
import { KEYPOINT_MIN_SCORE, groundPointOf } from "./bodyPoints";
import { videoMotion, type Motion } from "./motion/playback";
import { measuredStep, type StepEvidence } from "./motion/stance";
import { blendDuration, clearExchange, gapVelocities, limitJoinSpeed, smoothstep, steadyExchange } from "./shortExchange";
import { NEIGHBOUR_SECONDS } from "./identity/preparedFrames";
import { anonymousTransition, measuredCard, observedBoxes, sameCard, type AnonymousTransition } from "./anonymousTransition";
import { isShapeCard, observationFor, observationScope, resolveRemovedSpans, type ObservationScope } from "./slotOccupancy";
import { swapDancersFrom } from "./swapRecords";
import { continuityView, reviewCut, routeObservations, routeOwner, sameObservation } from "./identityContinuity";
import { ELIMINATION_TRACK_HEIGHT_RANGE, ELIMINATION_TRACK_LINK_IOU, ELIMINATION_TRACK_MIN_SCORE,
  INFERRED_IDENTITY_CONFIDENCE, OVERLAP_FOOT_THRESHOLD, boxIou, foregroundOverlapOf } from "./identityFrames";
import { estimateGroundPlane, groundToStage, type GroundPlane } from "./groundPlane";
import { videoToStagePoint } from "../utils/stageCoords";
import type { StageCalibration } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun, NativePoseDetectionCandidate, NativePoseFrameDetection, NativePosePerson } from "../types/nativePose";

export type TrajectoryPointKind = "seen" | "filled" | "suspect";

export interface TrajectoryPoint { t: number; x: number; y: number; kind: TrajectoryPointKind }

export interface TrajectoryPath {
  /** 从过渡开始到结束，按帧（0.1 秒）一个点；第一个点正好是 start、最后一个正好是 end。 */
  points: TrajectoryPoint[];
  /** 这个人这段不可靠：按直线走（时间线照旧「最后 3 秒直线换位」）。 */
  fallback?: "linear";
  /** 轨迹分摊到的起点 / 终点（舞台坐标）。时间线上的站位不同（原始站位、手动改过）时按差值再分摊一次。 */
  start: { x: number; y: number };
  end: { x: number; y: number };
  /**
   * 这个人的走动段（秒，视频时刻，按时间排好、互不重叠），见文件头第 7 条。没有走动段（原地不动）的人、退直线的人不填。
   */
  moves?: Array<{ start: number; end: number }>;
  /** 走动开始：第一段走动段的开始。不填的情况同 moves。 */
  leaveAt?: number;
  /** 只在显示接缝与实测起步分离时使用，和走动段计时分开。 */
  estimatedLeaveAt?: number;
  /** 走动结束：最后一段走动段的结束。不填的情况同 moves。 */
  arriveAt?: number;
  /**
   * 默认模式画的路线：覆盖 [leaveAt, arriveAt]（首点 t = leaveAt、末点 t = arriveAt），1 秒中位数 + 轻平滑后接到显示站位上，
   * 首点正好是 start、末点正好是 end；走动段之间的停顿是平的（停在上一段结束的位置）。区间前人停在 start、区间后停在 end。
   * 没有走动段的人不填。
   */
  activePoints?: TrajectoryPoint[];
  /** 同步播放的长过渡及可核实的短换边。按实测时刻采样，不把走动窗口的停顿位置当成当前站位。 */
  videoClock?: true;
  /** 已在全程实测上与手摆端点对齐，不能按卡片模板重新摊开。 */
  continuous?: true;
  /** 手摆使显示路线接到模板上时，未挪人的走位和提示仍按视频原路线判断。 */
  cuePoints?: TrajectoryPoint[];
  /** 整段原有走位，分卡后仍连续测到本人走出原位再收脚。 */
  observedDeparture?: true;
  /** 同一次走位被造型分段之前的原始时钟，仅时间条扩窗使用。 */
  poseInterval?: { start:number; end:number; moves:{start:number;end:number}[] };
  /** 按视频跟随，整段无可靠轨迹。直线只是估计，不应显示为实测。 */
  estimatedPosition?: true;
  /** 只有局部到位证据时仍然没有可计时的路线。仅播放估位使用。 */
  estimate?: { standAt: number; maxSpeed: number; points: (TrajectoryPoint & { weight: number })[] };
}

/** 过渡编号 → 舞者编号 → 轨迹。 */
type OpeningSample = { t: number; dancers: FormationDancer[]; estimated?: true };
type VideoRun = Pick<AutoFormationAnalysisRun, "frames" | "segments" | "sampleFps"> &
  Partial<Pick<AutoFormationAnalysisRun, "formations" | "identity" | "expectedPeople" | "nativeDiagnostics">>;
export type TrajectoryMap = Map<string, Map<number, TrajectoryPath>> & {
  /** 原时钟的连续实测，独立于卡片模板和单段换位的端点。 */
  motion?: Motion;
  /** 这条编辑路线以出发时的号为准，过切点后改用到达时的号。 */
  labelCuts?: Map<string, {time:number;a:number;b:number}>;
  /** 排法不变但整组在移动时，段内用代表帧对齐，出入路线接在该段两端。 */
  holds?: Map<string, Map<number, TrajectoryPath>>;
  /** 同号实框支持原本失跟的卡位。只在当前采样提示，不改卡位或接入路线。 */
  heldHints?: Map<string, { step: number; samples: Array<{ t: number; ids: number[] }> }>;
  ending?: { formationId: string; from: number; until: number };
  /** 首卡前的局部观测不属于任何转场，也不写入队形。 */
  opening?: { formationId: string; until: number; step: number; samples: OpeningSample[] };
  /** 有问号的两卡之间只在同步播放时逐帧看原框。 */
  observed?: Map<string, AnonymousTransition>;
  /**
   * 点选形状标记升出的卡（D10o R3 → D10y）上没认准、留空或匿名的人：两侧原卡都有实名时，按两侧之间的整段实测接出一条跨卡路线，
   * 经过的各条过渡里补上这一截；跟看时在 (from, to) 内由 cv/slotOccupancy 裁决占位（精确替换同源匿名位，满员 fullCount 时不追加）。
   */
  bridges?: Array<{ dancer: FormationDancer; path: TrajectoryPath; from: number; to: number; fullCount: number }>;
};

export function transitionKey(fromFormationId: string, toFormationId: string): string {
  return `${fromFormationId}->${toFormationId}`;
}

/* ─── 常量（副方案 2.2–2.4） ─────────────────────────────── */

export const MIN_PERSON_CONFIDENCE = 0.3;
/** 被前面的人挡住超过这个比例的帧不用。 */
export const MAX_FOREGROUND_OVERLAP = 0.6;
/** 正常换位最快约 2.5 人高 / 秒（经验值）；接得上的两段之间不超过这个速度。 */
export const MAX_SPEED_BODY_PER_SECOND = 2.5;
/** 相邻两帧快过 3.5 人高 / 秒就断开（编号串了或一闪而过的错号）。 */
export const JUMP_SPEED_BODY_PER_SECOND = 3.5;
/** 断开判定的余量（人高）：脚点本身有几像素抖动。 */
const JUMP_SLACK_BODY = 0.15;
/** 段与段之间接得上的余量（人高）。 */
const JOIN_SLACK_BODY = 0.3;
/** 没挑上的段不超过这么多帧算尖刺（按短洞补），更长的算中途串号（suspect）。 */
export const SPIKE_MAX_FRAMES = 3;
/** ≤ 这么长的洞三次 Hermite 平滑补；更长的（E3：不论多长）缓入缓出补。 */
export const SMOOTH_HOLE_SECONDS = 1;
/** 看到的帧不到这一比例，这个人这段整段退回直线（E3：长洞本身不再退直线）。 */
export const MIN_SEEN_SHARE = 0.35;
export const MIN_TRUSTED_SHARE = 0.5;
/** 跟视频重接长边段需要比普通轨迹更密的实测点。 */
const MIN_EDGE_SEEN_SHARE = 0.8;
/**
 * 时间线按差值再分摊一次（原始站位、手动改过的站位和轨迹的 start / end 不同）时，差值超过这么多格不分摊、退回直线。
 * 只管这一步；轨迹自己接到队形站位时用 MAX_RESIDUAL_SHIFT。
 */
export const MAX_ENDPOINT_SHIFT = 35;
/**
 * E2：实测路线经队形变换后，端点和显示站位还差（摊开前的个人残差）超过这么多格，退回直线。
 * 返工 1 C-R2：按实测格数量（横、纵各自除回变换的缩放），不按模板格数。
 */
export const MAX_RESIDUAL_SHIFT = 16;
/** E1：两踝 y 差小于这个比例的框高时，脚点 x 取两踝中点。 */
export const ANKLE_LEVEL_SHARE = 0.05;
/** E2：站定段里看到某人的帧不到这么多（且不到站定段帧数的 FIT_MIN_SEEN_SHARE），他不参与队形变换的拟合。 */
const FIT_MIN_FRAMES = 3;
const FIT_MIN_SEEN_SHARE = 0.2;
/** E2：实测站位在某个方向上散开不到这么多格（标准差），这个方向只平移、不缩放（例如一列的左右）。 */
export const FIT_MIN_SPREAD = 1.5;
/** E2（返工 1 C-R1）：横、纵缩放各自夹在这个范围里：模板排距 22 格、实测只有 6–10 格时，不把原地晃动放大 2–5 倍。 */
export const FIT_SCALE_RANGE: readonly [number, number] = [0.67, 1.5];
/** C-R5：中位位置的窗口（秒，前后各一半）；「1 秒净速」也按这么长算。C-R4 activePoints 的平滑也用它。 */
export const ACTIVE_SMOOTH_SECONDS = 1;
/** C-R5：1 秒净速超过这么多人高 / 秒的帧算在走。 */
export const MOVE_SPEED_BODY = 0.5;
/** C-R5：间隔小于这么多秒的走动帧连成一段；C-R7 全组时段间隔小于这么多秒的也合并。 */
export const MOVE_JOIN_SECONDS = 0.5;
/** C-R5：一段走动首尾净位移不到这么多人高的丢掉（原地晃）。 */
export const MOVE_MIN_NET_BODY = 0.4;
/**
 * 点选形状标记升出的卡（holdSource "shape"，D10o R4）本来就是整体可在移动的一段：卡内整体平移的门槛（人高），
 * 两端各取 min(0.4 秒, 段长 / 4) 的端窗中位点（至少 2 帧）比较，仍要八成以上的人同向、连续实框。其他卡门槛不变。
 */
const SHAPE_TRAVEL_MIN_BODY = 0.25;
const SHAPE_TRAVEL_EDGE_SECONDS = 0.4;
/** C-R7：全组走动时段每段前后各留这么多秒（transitionActiveWindow 也是）。 */
export const ACTIVE_PADDING_SECONDS = 0.2;
/**
 * 某人自己的走动区间（第一段开始到最后一段结束）不足这么多秒时，时间线让他用这么长走完（以中点为中心扩，夹在过渡里；
 * formationTimeline.dancerMoveWindow），不会 0.4 秒冲 25 格。审查第 2 轮 A4：全组走动时段也把扩出来的这一秒包进去，
 * 扩出去的部分不落进时间条上的「原地」，也不会被夹在不到 1 秒的时段里冲得更快。
 */
export const MIN_OWN_MOVE_SECONDS = 1;
/**
 * 第 2 轮收尾 F2：全组走动时段之间不到这么多秒的「原地」直接并成换位（transitionActiveSpans）。时间条不再画这种极短的「原地」，
 * 缓动（formationTimeline.easedSpanProgress）和时间条用同一套时段：原来缓动上把它当成一段、时间条却标「这几秒没人在走」，
 * 没有路线的人在这一小段「原地」里照样在挪（最多约 2.5 格）。
 */
export const MIN_PAUSE_SECONDS = 0.3;
/**
 * 第 2 轮收尾 F1：没有路线（没 activePoints：退直线、没有走动段的）的人，显示位移 ÷ 走动时段总长不超过这么多格 / 秒。
 * 他们只在全组走动时段里按缓入缓出直线挪（formationTimeline.easedSpanProgress），最快时是平均速度的 1.5 倍（easeInOut 的斜率峰值）。
 * 项目口径任意 0.4 秒不超过 25 格；取保守值 0.4 秒 ≤ 20 格，留出几段走动之间分份额、0.05 秒采样的余量：
 * 平均速度 ≤ 20 ÷ 0.4 ÷ 1.5 ≈ 33.3 格 / 秒。例：Contemporary Piece(1) 9.1–11.5 秒 5 号显示位移 47.5 格，至少要 1.43 秒。
 */
export const NO_ROUTE_MAX_SPEED = 20 / 0.4 / 1.5;
/**
 * 审查第 1 轮 S8：短过渡（不到这么多秒）里，1 秒净速的窗口前后各 0.5 秒常出过渡范围、样本也不够，明明在走却算不出走动段
 * （ITZY 19 段过渡里 9 段、Ditto 18 段里 11 段，例如 ITZY 89.5–92.3、177.9–179.1、186.1–187.5，完整路线每秒走 10–27 格）。
 * 这时某人起止实测位移 ≥ SHORT_TRANSITION_MOVE_BODY 人高、两个队形里他的显示站位也动了（见 SHORT_TRANSITION_MIN_SHOWN_SHIFT），
 * 就取他自己离开和到达的时刻当一段走动（displacementMove，收尾 F1 起按投影进度），路线和其他人一样平滑、接到站位上。
 */
export const SHORT_TRANSITION_SECONDS = 3;
export const SHORT_TRANSITION_MOVE_BODY = 0.5;
/**
 * 审查第 2 轮 A1（D0）：S8 还要两个队形里这个人的显示站位位移超过这么多格（= formationTimeline.MOVE_EPSILON，约一个圆点半径），
 * 且实测首尾位移方向和显示位移方向一致（点积 > 0）。前后站位一样、只是过渡首尾脚点偏了（抬脚、框跳、最后一帧编号对调）的人不算。
 */
export const SHORT_TRANSITION_MIN_SHOWN_SHIFT = 4;
/**
 * 第 2 轮收尾 F1：S8 的离开 / 到达按投影进度算——实测路线投到起点 → 终点方向上，进度 < 这个值算还在起点、
 * > 1 − 这个值算已到终点。离开 = 最后一次进度 < 10% 的时刻，到达 = 这之后第一次进度 > 90% 的时刻。
 * 原来（A2）用离起点 / 终点 0.3 人高的圈：起止只差 0.5–0.67 人高时只截到路线中间 10%–40%，很多只剩 0.1–0.2 秒、2–3 个点，
 * 慢慢挪了 1.5–2 秒的人被压成一下子走完。
 */
export const SHORT_TRANSITION_PROGRESS_EDGE = 0.1;
/**
 * 收尾 F1（在清单的投影进度上另加的一条）：原地晃完才走 / 走到了再晃一会儿。离开前在起点附近（顺着走的方向离起点不到
 * SHORT_TRANSITION_STAND_NEAR_BODY 人高）站了 SHORT_TRANSITION_STAND_SECONDS 秒以上、这段里顺着走的方向挪动不到
 * SHORT_TRANSITION_STAND_SPREAD_BODY 人高的，离开取站完的那一刻；到达后同理（到终点附近站住的那一刻）。
 * 例：ITZY 未命名编舞(5) T7（63.8–66.3）4 号 64.1–64.4 秒先往前错了 3 格（起止 10 格的 30%）、站到 65.4 秒才走，
 * 只按进度 < 10% 离开是 64.1 秒，全组时间条 63.9–66.2 整段换位；加这一条后离开 65.4 秒，时间条 65.0–66.25 换位，
 * 和关掉 S8 时（65.1–66.1）接近。匀速慢走的人 0.5 秒至少走起止的 1/6（过渡 < 3 秒），挪动远超 0.05 人高，不受影响。
 * 「附近」另封顶到起止距离的 SHORT_TRANSITION_STAND_NEAR_SHARE 倍：起止只有 0.5 人高左右时，0.25 人高是一半路程，
 * 走到一半停一会儿再走完的人会被当成已经到了（未命名编舞(2) 78.21–80.63 4 号：52% 处停 0.7 秒再走完，原来 79.33 秒就算到达）。
 */
export const SHORT_TRANSITION_STAND_SECONDS = 0.5;
export const SHORT_TRANSITION_STAND_SPREAD_BODY = 0.05;
export const SHORT_TRANSITION_STAND_NEAR_BODY = 0.25;
export const SHORT_TRANSITION_STAND_NEAR_SHARE = 0.4;
/** 舞台上一个人高约多少格（与 groundPlane.MAX_UNITS_PER_BODY 同值），没有地面估计时舞台坐标里去尖刺用。 */
export const STAGE_BODY_UNITS = 16;
/** 蹲下 / 起跳：框高不到参考人高的这个比例、且脚点比邻近帧往上跳超过 0.08 人高的帧不用。 */
const CROUCH_RATIO = 0.75;
const CROUCH_JUMP = 0.08;

/* ─── 小工具 ─────────────────────────────────────────────── */

const clamp100 = (value: number) => Math.min(100, Math.max(0, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function overlapShare(person: NativePosePerson, others: NativePosePerson[]): number {
  const box = person.bbox;
  const area = Math.max(1e-6, (box.x2 - box.x1) * (box.y2 - box.y1));
  let worst = 0;
  for (const other of others) {
    if (other === person || other.bbox.y2 <= box.y2) continue; // 只算站在前面（框底更低）的人
    const w = Math.min(box.x2, other.bbox.x2) - Math.max(box.x1, other.bbox.x1);
    const h = Math.min(box.y2, other.bbox.y2) - Math.max(box.y1, other.bbox.y1);
    if (w > 0 && h > 0) worst = Math.max(worst, (w * h) / area);
  }
  return worst;
}

/* ─── 画面里的清洗（可单独调用：对照图把清洗后的路线画回视频） ─────────── */

export interface ImageObservation { t: number; x: number; y: number; height: number }

export interface CleanedImageTrack {
  /** 留下来的点（已平滑，画面像素）。 */
  kept: ImageObservation[];
  /** 被判成中途串号切掉的时段（秒）。 */
  suspectSpans: Array<{ start: number; end: number }>;
  /** 被判成尖刺去掉的帧时刻。 */
  spikeTimes: number[];
  refHeight: number;
}

function ankleOf(person: NativePoseDetectionCandidate, name: string): { x: number; y: number } | null {
  let best: { x: number; y: number; score: number } | null = null;
  for (const kp of person.keypoints ?? []) {
    if (kp.name !== name || !Number.isFinite(kp.x) || !Number.isFinite(kp.y) || !(kp.score >= KEYPOINT_MIN_SCORE)) continue;
    if (!best || kp.score > best.score) best = kp;
  }
  return best;
}

/**
 * 走位线自己的脚点（E1，只用在这里；队形、切段用的 footPoint / groundPointOf 不变）：
 * 两踝都可信且两踝 y 差 < ANKLE_LEVEL_SHARE × 框高 → x 取两踝中点、y 取较低的那只；其余照旧 groundPointOf。
 */
export function routeGroundPointOf(person: NativePoseDetectionCandidate): { x: number; y: number } {
  const left = ankleOf(person, "left_ankle");
  const right = ankleOf(person, "right_ankle");
  const box = person.bbox;
  if (left && right && box && Math.abs(left.y - right.y) < ANKLE_LEVEL_SHARE * (box.y2 - box.y1)) {
    return { x: (left.x + right.x) / 2, y: Math.max(left.y, right.y) };
  }
  return groundPointOf(person);
}

/** 一个人在一段时间里的检测（去掉丢失、低分、被挡、蹲下 / 起跳的帧）。 */
export function observationsOf(frames: NativePoseFrameDetection[], dancerId: number, t0: number, t1: number,
  /** D11a（R3b）：本处取点口径（slotOccupancy.observationScope）；不给时按旧档放行。 */
  scope?: ObservationScope): ImageObservation[] {
  const out: ImageObservation[] = [];
  for (const frame of frames) {
    if (frame.timestamp < t0 - 1e-6 || frame.timestamp > t1 + 1e-6) continue;
    const person = frame.persons.find((item) => item.targetDancerId === dancerId);
    if (!person || person.trackingState === "lost" || !(person.confidence >= MIN_PERSON_CONFIDENCE)) continue;
    if (scope && !observationFor(scope, frame, person).seen) continue;
    const box = person.bbox;
    if (!box || ![box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) || box.y2 <= box.y1) continue;
    if (overlapShare(person, frame.persons) > MAX_FOREGROUND_OVERLAP) continue;
    const ground = routeGroundPointOf(person);
    if (!Number.isFinite(ground.x) || !Number.isFinite(ground.y)) continue;
    out.push({ t: frame.timestamp, x: ground.x, y: ground.y, height: box.y2 - box.y1 });
  }
  return out;
}

function smoothRun(run: ImageObservation[]): ImageObservation[] {
  if (run.length < 3) return run;
  const med = (values: number[], i: number) => {
    const window = values.slice(Math.max(0, i - 1), Math.min(values.length, i + 2));
    return median(window);
  };
  const xs = run.map((p) => p.x);
  const ys = run.map((p) => p.y);
  const mx = xs.map((_, i) => (i === 0 || i === xs.length - 1 ? xs[i] : med(xs, i)));
  const my = ys.map((_, i) => (i === 0 || i === ys.length - 1 ? ys[i] : med(ys, i)));
  const kernel = [1, 4, 6, 4, 1];
  const smooth = (values: number[], i: number) => {
    // 对称窗口：靠边时缩小半径，保证零相位、端点不动。
    const radius = Math.min(2, i, values.length - 1 - i);
    if (radius === 0) return values[i];
    const weights = radius === 2 ? kernel : [1, 2, 1];
    let sum = 0;
    let total = 0;
    for (let k = -radius; k <= radius; k += 1) { sum += values[i + k] * weights[k + radius]; total += weights[k + radius]; }
    return sum / total;
  };
  return run.map((point, i) => ({ ...point, x: smooth(mx, i), y: smooth(my, i) }));
}

/** 清洗一个人一段的画面轨迹：去蹲跳、按步速去尖刺 / 切串号、对称平滑。 */
export function cleanImageTrack(observations: ImageObservation[], step: number, exchangeBreaks?: Jump[]): CleanedImageTrack {
  const empty: CleanedImageTrack = { kept: [], suspectSpans: [], spikeTimes: [], refHeight: 0 };
  if (observations.length === 0) return empty;
  const refHeight = median(observations.map((o) => o.height));
  // 蹲下 / 起跳：框明显变矮、脚点突然往上跳。
  const steady = observations.filter((o, i) => {
    if (o.height >= CROUCH_RATIO * refHeight) return true;
    const near = observations.slice(Math.max(0, i - 3), i + 4).filter((_, k) => k !== Math.min(3, i)).map((p) => p.y);
    return !(near.length > 0 && o.y < median(near) - CROUCH_JUMP * refHeight);
  });
  if (steady.length === 0) return { ...empty, refHeight };
  // 按步速切段。
  const pieces: ImageObservation[][] = [[steady[0]]];
  for (let i = 1; i < steady.length; i += 1) {
    const a = steady[i - 1];
    const b = steady[i];
    const dt = Math.max(step, b.t - a.t);
    const limit = (JUMP_SPEED_BODY_PER_SECOND * dt + JUMP_SLACK_BODY) * refHeight;
    if (Math.hypot(b.x - a.x, b.y - a.y) > limit) pieces.push([]);
    pieces[pieces.length - 1].push(b);
  }
  // 挑一串前后接得上的段，帧数最多（动态规划，段数很少）。
  const joins = (a: ImageObservation[], b: ImageObservation[]) => {
    const end = a[a.length - 1];
    const start = b[0];
    const dt = Math.max(step, start.t - end.t);
    return Math.hypot(start.x - end.x, start.y - end.y) <= (MAX_SPEED_BODY_PER_SECOND * dt + JOIN_SLACK_BODY) * refHeight;
  };
  const best = pieces.map((piece) => piece.length);
  const prev = pieces.map(() => -1);
  for (let j = 0; j < pieces.length; j += 1) {
    for (let i = 0; i < j; i += 1) {
      if (joins(pieces[i], pieces[j]) && best[i] + pieces[j].length > best[j]) {
        best[j] = best[i] + pieces[j].length;
        prev[j] = i;
      }
    }
  }
  let last = 0;
  best.forEach((value, index) => { if (value > best[last]) last = index; });
  const chosen = new Set<number>();
  for (let k = last; k >= 0; k = prev[k]) chosen.add(k);
  const kept: ImageObservation[] = [];
  const suspectSpans: Array<{ start: number; end: number }> = [];
  const spikeTimes: number[] = [];
  pieces.forEach((piece, index) => {
    if (chosen.has(index)) { kept.push(...piece); return; }
    if (piece.length <= SPIKE_MAX_FRAMES) spikeTimes.push(...piece.map((p) => p.t));
    else suspectSpans.push({ start: piece[0].t, end: piece[piece.length - 1].t });
  });
  return { kept: exchangeBreaks ? smoothExchange(kept,step,exchangeBreaks) : smoothRuns(kept,step),
    suspectSpans, spikeTimes, refHeight };
}

/** 短换边丢帧时，缺口两侧的点不应突然变成没有邻居的端点。
 * 仅给去抖窗口临时提供相邻采样，平滑后移除。帧数、时间、原始位置和实测标记均不补。 */
function smoothExchange(kept: ImageObservation[], step: number, jumps: Jump[]) {
  const samples: ImageObservation[] = [];
  const virtual = new Set<number>();
  for (const [i,a] of kept.entries()) {
    samples.push(a);
    const b = kept[i+1];
    if (!b) break;
    const dt = b.t-a.t;
    if (dt <= 1.5*step || dt > SHORT_TRANSITION_STAND_SECONDS + step/2 + 1e-6) continue;
    // 核半径为两帧，任何原始跳变落进窗口都不跨过去。
    if (jumps.some(j => j.end >= a.t-2*step-1e-6 && j.start <= b.t+2*step+1e-6)) continue;
    const max = (MAX_SPEED_BODY_PER_SECOND*dt + JOIN_SLACK_BODY)*Math.min(a.height,b.height);
    if (Math.hypot(a.x-b.x,a.y-b.y) > max) continue;
    const count = Math.round(dt/step);
    for (let j=1; j<count; j++) {
      const u = j/count, t = a.t+dt*u;
      virtual.add(t);
      samples.push({ t, x:a.x+(b.x-a.x)*u, y:a.y+(b.y-a.y)*u, height:a.height });
    }
  }
  return smoothRuns(samples,step).filter(p => !virtual.has(p.t));
}

/** 每一段连续的点各自平滑，洞两边不互相拖。 */
function smoothRuns(kept: ImageObservation[], step: number): ImageObservation[] {
  const runs: ImageObservation[][] = [];
  for (const point of kept) {
    const run = runs[runs.length - 1];
    if (run && point.t - run[run.length - 1].t <= 1.5 * step) run.push(point);
    else runs.push([point]);
  }
  return runs.flatMap(smoothRun);
}

/* ─── 舞台坐标、补洞、接端点 ─────────────────────────────── */

type Knot = { t: number; x: number; y: number };

function hermite(a: Knot, b: Knot, ta: { x: number; y: number }, tb: { x: number; y: number }, t: number): { x: number; y: number } {
  const span = b.t - a.t;
  const s = (t - a.t) / span;
  const h00 = 2 * s ** 3 - 3 * s ** 2 + 1;
  const h10 = s ** 3 - 2 * s ** 2 + s;
  const h01 = -2 * s ** 3 + 3 * s ** 2;
  const h11 = s ** 3 - s ** 2;
  return {
    x: h00 * a.x + h10 * span * ta.x + h01 * b.x + h11 * span * tb.x,
    y: h00 * a.y + h10 * span * ta.y + h01 * b.y + h11 * span * tb.y,
  };
}

/** 短遮挡两侧都在原位，只有洞口一帧偏出时，三次插值还可能把偏差放大。
 * 只修这种局部极值；换到了新位置、两侧都在走或有串号嫌疑时不跨洞平滑。 */
function steadyGapEdges(knots: Knot[], step: number, body: number) {
  const stable = SHORT_TRANSITION_STAND_SPREAD_BODY * body;
  const axes = ["x", "y"] as const;
  for (let i = 2; i + 3 < knots.length; i++) {
    const a = knots[i], b = knots[i + 1];
    const gap = b.t - a.t;
    if (gap <= 1.5 * step || gap > SMOOTH_HOLE_SECONDS + 1e-6 ||
        a.t - knots[i-2].t > 2.5 * step || knots[i+3].t - b.t > 2.5 * step) continue;
    const left = knots.slice(i-2, i+1), right = knots.slice(i+1, i+4);
    const centre = (side: Knot[], axis: keyof Point) => median(side.map(p => p[axis]));
    if (axes.some(axis => Math.abs(centre(left, axis) - centre(right, axis)) > stable)) continue;
    const va = velocityAt(knots, i, 1), vb = velocityAt(knots, i + 1, -1);
    for (const axis of axes) {
      const spread = (side: Knot[]) => {
        const values = side.map(p => p[axis]);
        return Math.max(...values) - Math.min(...values);
      };
      if (Math.min(spread(left), spread(right)) > stable) continue;
      for (const edge of [i, i+1]) {
        const value = knots[edge][axis], before = knots[edge-1][axis], after = knots[edge+1][axis];
        const distance = Math.abs(value - centre(edge === i ? left : right, axis));
        if (distance <= stable || distance > SHORT_TRANSITION_STAND_NEAR_BODY * body ||
            (value - before) * (value - after) <= 0) continue;
        for (let t = a.t + step; t < b.t - step / 2; t += step) {
          if ((hermite(a,b,va,vb,t)[axis] - value) * (value - before) > 0) {
            knots[edge][axis] = median([before, value, after]);
            break;
          }
        }
      }
    }
  }
}

function velocityAt(knots: Knot[], index: number, toward: -1 | 1): { x: number; y: number } {
  // 洞口一侧的速度（用洞外那一侧的相邻点），洞口另一侧没有点时为 0。
  const other = knots[index - toward];
  const here = knots[index];
  if (!other || Math.abs(here.t - other.t) < 1e-9 || Math.abs(here.t - other.t) > 0.35) return { x: 0, y: 0 };
  return { x: (here.x - other.x) / (here.t - other.t), y: (here.y - other.y) / (here.t - other.t) };
}

export interface BuildTrajectoriesOptions {
  /** 同步页用逐帧时刻还原长过渡及可核实的短换边。手摆、删卡和调时的区间仍按编排走。 */
  followVideo?: boolean;
  /** true 直接取 rawDancers。同步页已按手改筛过原始站位时传 alreadyApplied，保留传入的端点。 */
  useRaw?: boolean | "alreadyApplied";
  /** 地面估计（缺省：没有手动校准时从逐帧估计；传 null 表示不估、按画面比例）。 */
  ground?: GroundPlane | null;
}

/* ─── E2：实测站位 → 显示站位的变换 ─────────────────────── */

type Point = { x: number; y: number };

/** 实测站位 → 显示站位：x' = sx·x + bx，y' = sy·y + by（横纵各自缩放 + 平移）。 */
export interface StageTransform { sx: number; bx: number; sy: number; by: number }

export const IDENTITY_TRANSFORM: StageTransform = { sx: 1, bx: 0, sy: 1, by: 0 };

export function applyTransform(transform: StageTransform, point: Point): Point {
  return { x: transform.sx * point.x + transform.bx, y: transform.sy * point.y + transform.by };
}

function fitAxis(measured: number[], shown: number[]): { scale: number; offset: number } {
  const n = measured.length;
  if (n === 0) return { scale: 1, offset: 0 };
  const mm = measured.reduce((sum, v) => sum + v, 0) / n;
  const ms = shown.reduce((sum, v) => sum + v, 0) / n;
  let variance = 0;
  let covariance = 0;
  for (let i = 0; i < n; i += 1) {
    variance += (measured[i] - mm) ** 2;
    covariance += (measured[i] - mm) * (shown[i] - ms);
  }
  // 人太少或这个方向上几乎没散开（一列的左右）：斜率估不准，只平移。
  if (n < 2 || Math.sqrt(variance / n) < FIT_MIN_SPREAD) return { scale: 1, offset: ms - mm };
  const scale = Math.min(FIT_SCALE_RANGE[1], Math.max(FIT_SCALE_RANGE[0], covariance / variance));
  return { scale, offset: ms - scale * mm };
}

function fitOnce(pairs: ReadonlyArray<{ measured: Point; shown: Point }>): StageTransform {
  const x = fitAxis(pairs.map((p) => p.measured.x), pairs.map((p) => p.shown.x));
  const y = fitAxis(pairs.map((p) => p.measured.y), pairs.map((p) => p.shown.y));
  return { sx: x.scale, bx: x.offset, sy: y.scale, by: y.offset };
}

/**
 * 显示站位 shown 和变换后的实测点差多少，按实测格数量（横、纵各自除回缩放；返工 1 C-R2）。
 */
export function measuredResidual(transform: StageTransform, shown: Point, measured: Point): number {
  const q = applyTransform(transform, measured);
  return Math.hypot((shown.x - q.x) / transform.sx, (shown.y - q.y) / transform.sy);
}

/**
 * 全组「实测站位 → 显示站位」最小二乘拟合（横纵分开，缩放夹在 FIT_SCALE_RANGE）。没有人时为恒等。
 * 有 ≥ 4 人且拟合后最差的一个人差（实测格数）> MAX_RESIDUAL_SHIFT 时，去掉他再拟合一次：一个人的槽位和实测前后顺序对不上
 * （例如一列里排错了位置），不该把全组的变换拖歪、让其余人也退直线。他自己照样按残差判断要不要退直线。
 */
export function fitStageTransform(pairs: ReadonlyArray<{ measured: Point; shown: Point }>): StageTransform {
  const first = fitOnce(pairs);
  if (pairs.length < 4) return first;
  // 去掉谁：去掉后其余人里最差的那个差得最少的那一个，而且只有确实比不去掉好时才去掉。缩放夹住以后，一列这种前后拉得
  // 很长的模板两头本来就对不上，「去掉最差的那个」会去掉对得上的人、把变换拖歪（ITZY 卡 3 一列：前后缩放成了 0.9）。
  const worstOf = (transform: StageTransform, group: ReadonlyArray<{ measured: Point; shown: Point }>) =>
    Math.max(...group.map((p) => measuredResidual(transform, p.shown, p.measured)));
  const firstWorst = worstOf(first, pairs);
  if (firstWorst <= MAX_RESIDUAL_SHIFT) return first;
  let best = first;
  let bestWorst = firstWorst;
  for (let skip = 0; skip < pairs.length; skip += 1) {
    const rest = pairs.filter((_, index) => index !== skip);
    const transform = fitOnce(rest);
    const worst = worstOf(transform, rest);
    if (worst < bestWorst - 1e-9) { best = transform; bestWorst = worst; }
  }
  return best;
}

/* ─── E4：走动段（返工 2 C-R5）、默认模式路线（C-R6）、全组走动时段（C-R7） ─────────────── */

/** 按时间窗口（前后各 seconds / 2）逐点取中位数，横纵分开。 */
function medianSmoothed(points: TrajectoryPoint[], seconds: number): TrajectoryPoint[] {
  const half = seconds / 2 + 1e-6;
  let lo = 0;
  let hi = 0;
  return points.map((point, i) => {
    while (points[lo].t < point.t - half) lo += 1;
    if (hi < i) hi = i;
    while (hi + 1 < points.length && points[hi + 1].t <= point.t + half) hi += 1;
    const window = points.slice(lo, hi + 1);
    return { ...point, x: median(window.map((q) => q.x)), y: median(window.map((q) => q.y)) };
  });
}

/** 轻平滑：5 点二项式（靠边缩小半径，零相位）。 */
function binomialSmoothed(points: TrajectoryPoint[]): TrajectoryPoint[] {
  const kernel = [1, 4, 6, 4, 1];
  return points.map((point, i) => {
    const radius = Math.min(2, i, points.length - 1 - i);
    if (radius === 0) return point;
    const weights = radius === 2 ? kernel : [1, 2, 1];
    let x = 0;
    let y = 0;
    let total = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const w = weights[k + radius];
      x += points[i + k].x * w;
      y += points[i + k].y * w;
      total += w;
    }
    return { ...point, x: x / total, y: y / total };
  });
}

/** 按时间排好的点里离 t 最近的那个（超出范围取端点）。 */
export function nearestAt<P extends { t: number }>(points: P[], t: number): P {
  let lo = 0;
  let hi = points.length - 1;
  if (t <= points[0].t) return points[0];
  if (t >= points[hi].t) return points[hi];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid; else hi = mid;
  }
  return t - points[lo].t <= points[hi].t - t ? points[lo] : points[hi];
}

/**
 * 一个人的走动段（返工 2 C-R5），在实测路线（还没接到站位）上算：
 * - m(t) = 前后各 ACTIVE_SMOOTH_SECONDS / 2 秒的中位位置；「1 秒净速」= |m(t + 0.5) − m(t − 0.5)| ÷ 1 秒（路线两头按端点截）。
 * - 净速 > MOVE_SPEED_BODY 人高 / 秒的帧算在走；间隔 < MOVE_JOIN_SECONDS 秒的走动帧连成一段；
 *   一段首尾（m(段首) → m(段尾)）净位移 < MOVE_MIN_NET_BODY 人高的丢掉（原地晃）。
 */
export function moveSegments(points: TrajectoryPoint[], bodyUnits: number): Array<{ start: number; end: number }> {
  if (points.length < 2) return [];
  const smooth = medianSmoothed(points, ACTIVE_SMOOTH_SECONDS);
  const half = ACTIVE_SMOOTH_SECONDS / 2;
  const speedLimit = MOVE_SPEED_BODY * bodyUnits * ACTIVE_SMOOTH_SECONDS;
  const segments: Array<{ start: number; end: number }> = [];
  for (const point of smooth) {
    const a = nearestAt(smooth, point.t - half);
    const b = nearestAt(smooth, point.t + half);
    if (!(Math.hypot(b.x - a.x, b.y - a.y) > speedLimit)) continue;
    const last = segments[segments.length - 1];
    if (last && point.t - last.end < MOVE_JOIN_SECONDS - 1e-6) last.end = point.t;
    else segments.push({ start: point.t, end: point.t });
  }
  const minNet = MOVE_MIN_NET_BODY * bodyUnits;
  return segments.filter((segment) => {
    const a = nearestAt(smooth, segment.start);
    const b = nearestAt(smooth, segment.end);
    return Math.hypot(b.x - a.x, b.y - a.y) >= minNet;
  });
}

/** 「走动钟」：只在走动段里往前走，[moves 第一段开始, 最后一段结束] 上从 0 到 1；停顿时不动。没有走动时长时按时间。 */
function moveClock(moves: ReadonlyArray<{ start: number; end: number }>, a: number, b: number): (t: number) => number {
  const total = moves.reduce((sum, m) => sum + Math.max(0, m.end - m.start), 0);
  if (!(total > 1e-9)) return (t) => (b > a ? Math.max(0, Math.min(1, (t - a) / (b - a))) : 0);
  return (t) => moves.reduce((sum, m) => sum + Math.max(0, Math.min(m.end, t) - m.start), 0) / total;
}

/**
 * 残差太大、默认路线退成直线时的点（审查第 2 轮 A3）：每段走动的起止各一个点，位置按走动钟在 start → end 之间插值，
 * 所以几段走动之间的停顿是平的（不再是首尾两点、停顿里照样匀速挪）。首点 t = a、位置 start，末点 t = b、位置 end。
 */
export function clockLine(
  moves: ReadonlyArray<{ start: number; end: number }>,
  a: number,
  b: number,
  start: Point,
  end: Point,
): TrajectoryPoint[] {
  const clock = moveClock(moves, a, b);
  const times = [a, ...moves.flatMap((m) => [m.start, m.end]).filter((t) => t > a + 1e-6 && t < b - 1e-6), b];
  const out: TrajectoryPoint[] = [];
  for (const t of times) {
    if (out.length > 0 && t <= out[out.length - 1].t + 1e-6) continue;
    const u = t === a ? 0 : t === b ? 1 : clock(t);
    out.push({ t, x: round2(start.x + (end.x - start.x) * u), y: round2(start.y + (end.y - start.y) * u), kind: "filled" });
  }
  out[0] = { ...out[0], x: start.x, y: start.y };
  out[out.length - 1] = { ...out[out.length - 1], x: end.x, y: end.y };
  return out;
}

/**
 * 默认模式的路线（C-R4 / C-R6）：实测路线按 1 秒中位数 + 轻平滑，截出 [第一段开始, 最后一段结束]；
 * 走动段之间的停顿保持在上一段结束的位置（下一段从这里平滑接回它自己的路线，不跳）；再接到显示站位上，
 * 变换和残差只在走动段里推进（缩放同样夹住）。首点 = start，末点 = end。
 * 区间里的残差（实测格数）> MAX_RESIDUAL_SHIFT 时退成直线：clockLine（每段走动起止各一个点、停顿是平的，审查第 2 轮 A3）。
 */
export function activeRoute(
  measured: TrajectoryPath,
  moves: ReadonlyArray<{ start: number; end: number }>,
  start: Point,
  end: Point,
  transforms: TransitionTransforms,
): TrajectoryPoint[] | undefined {
  if (moves.length === 0) return undefined;
  const a = moves[0].start;
  const b = moves[moves.length - 1].end;
  const smooth = binomialSmoothed(medianSmoothed(measured.points, ACTIVE_SMOOTH_SECONDS));
  const segment = smooth.filter((p) => p.t >= a - 1e-6 && p.t <= b + 1e-6);
  if (segment.length < 2) return undefined;
  const held: TrajectoryPoint[] = [];
  let current = -1;
  let offset = { x: 0, y: 0 };
  let last: Point | null = null;
  for (const point of segment) {
    const k = moves.findIndex((m) => point.t >= m.start - 1e-6 && point.t <= m.end + 1e-6);
    if (k < 0) {
      held.push({ ...point, x: last ? last.x : point.x, y: last ? last.y : point.y });
      continue;
    }
    if (k !== current) {
      current = k;
      offset = last ? { x: last.x - point.x, y: last.y - point.y } : { x: 0, y: 0 };
    }
    const m = moves[k];
    const left = m.end > m.start ? 1 - (point.t - m.start) / (m.end - m.start) : 0;
    const p = { x: point.x + offset.x * left, y: point.y + offset.y * left };
    held.push({ ...point, ...p });
    last = p;
  }
  const head = held[0];
  const tail = held[held.length - 1];
  const anchored = anchorWith(
    { points: held, start: { x: head.x, y: head.y }, end: { x: tail.x, y: tail.y } }, start, end, transforms, moveClock(moves, a, b));
  if (anchored.fallback) return clockLine(moves, head.t, tail.t, start, end);
  return anchored.points;
}

/**
 * 审查第 1 轮 S8、第 2 轮 A1 / A2、收尾 F1：短过渡里 1 秒净速算不出走动段时，这个人自己的那一段走动；不算走动时返回 null。
 * 条件（都要满足）：起止实测位移 ≥ SHORT_TRANSITION_MOVE_BODY 人高；
 * 显示站位 shownStart → shownEnd 的位移 > SHORT_TRANSITION_MIN_SHOWN_SHIFT 格，且和实测首尾位移方向一致（点积 > 0）。
 * 区间（收尾 F1，按投影进度）：实测路线（已做 3 帧中位数 + 5 帧二项式平滑）每个点投到起点 → 终点方向上得进度
 * （起点 0、终点 1）；离开 = 最后一次进度 < SHORT_TRANSITION_PROGRESS_EDGE 的时刻（一直没低于时取过渡开头），
 * 到达 = 离开之后第一次进度 > 1 − SHORT_TRANSITION_PROGRESS_EDGE 的时刻（一直没超过时取过渡结尾）。
 * 另加（SHORT_TRANSITION_STAND_*）：离开前在起点附近站了 0.5 秒以上的（原地晃完才走），离开取站完的那一刻；到达前已经在终点附近
 * 站住了的，到达取站住的那一刻。「附近」= 顺着走的方向不到 0.25 人高、也不到起止距离的 0.4 倍。
 * 慢慢挪了 1.5–2 秒的人，走动段就是那 1.5–2 秒；原地晃一下（横着晃不算进度）最后才走的人，走动段只在后面。
 * 不再把整段过渡当成他的走动（审查第 2 轮 S14），也不再用 0.3 人高的圈（只截到路线中间一小段）。
 * 起点 / 终点取路线首尾 0.3 秒的中位位置，过渡首尾单帧偏一下不影响离开、到达的时刻。
 * 不在 activeRoute 那条 1 秒中位数的路线上找：短过渡里 1 秒中位数把首尾压扁，离开、到达都往中间缩（Ditto T11 5 号缩 0.6 秒）。
 */
export function displacementMove(
  measured: TrajectoryPath,
  shownStart: Point,
  shownEnd: Point,
  t0: number,
  t1: number,
  bodyUnits: number,
): { start: number; end: number } | null {
  const points = measured.points;
  if (!(t1 > t0) || points.length < 2) return null;
  const real = { x: measured.end.x - measured.start.x, y: measured.end.y - measured.start.y };
  const shown = { x: shownEnd.x - shownStart.x, y: shownEnd.y - shownStart.y };
  if (Math.hypot(real.x, real.y) < SHORT_TRANSITION_MOVE_BODY * bodyUnits - 1e-9) return null;
  if (!(Math.hypot(shown.x, shown.y) > SHORT_TRANSITION_MIN_SHOWN_SHIFT)) return null;
  if (!(real.x * shown.x + real.y * shown.y > 0)) return null;
  const edge = (list: TrajectoryPoint[]) => ({ x: median(list.map((p) => p.x)), y: median(list.map((p) => p.y)) });
  const from = edge(points.filter((p) => p.t <= points[0].t + 0.3 + 1e-6));
  const to = edge(points.filter((p) => p.t >= points[points.length - 1].t - 0.3 - 1e-6));
  const axis = { x: to.x - from.x, y: to.y - from.y };
  const length2 = axis.x * axis.x + axis.y * axis.y;
  if (!(length2 > 1e-9)) return null;
  const progress = points.map((p) => ((p.x - from.x) * axis.x + (p.y - from.y) * axis.y) / length2);
  let leave = -1;
  for (let i = progress.length - 1; i >= 0; i -= 1) {
    if (progress[i] < SHORT_TRANSITION_PROGRESS_EDGE) { leave = i; break; }
  }
  const firstAbove = (from: number) => {
    for (let i = from; i < progress.length; i += 1) if (progress[i] > 1 - SHORT_TRANSITION_PROGRESS_EDGE) return i;
    return progress.length - 1;
  };
  // 原地晃完才走：到达之前最后一次在起点附近站住（窗口以 i 结尾），离开取站完的那一刻。
  const distance = Math.sqrt(length2);
  const along = progress.map((u) => u * distance);
  const near = Math.min(SHORT_TRANSITION_STAND_NEAR_BODY * bodyUnits, SHORT_TRANSITION_STAND_NEAR_SHARE * distance);
  const stoodAt = (i: number, side: -1 | 1, target: number) => {
    const lo = side < 0 ? points[i].t - SHORT_TRANSITION_STAND_SECONDS - 1e-6 : points[i].t - 1e-6;
    const hi = side < 0 ? points[i].t + 1e-6 : points[i].t + SHORT_TRANSITION_STAND_SECONDS + 1e-6;
    const window = along.filter((_, j) => points[j].t >= lo && points[j].t <= hi);
    const times = points.filter((p) => p.t >= lo && p.t <= hi).map((p) => p.t);
    if (window.length < 3 || times[times.length - 1] - times[0] < SHORT_TRANSITION_STAND_SECONDS - 0.1) return false;
    return Math.max(...window) - Math.min(...window) < SHORT_TRANSITION_STAND_SPREAD_BODY * bodyUnits &&
      window.every((u) => Math.abs(u - target) < near);
  };
  const above = firstAbove(leave + 1);
  for (let i = above - 1; i > leave; i -= 1) {
    if (stoodAt(i, -1, 0)) { leave = i; break; }
  }
  // 到达 = 离开之后第一次进度 > 90%；在这之前已经到终点附近站住了（窗口以 i 开头）的，取站住的那一刻。
  let arrive = firstAbove(leave + 1);
  for (let i = leave + 1; i < arrive; i += 1) {
    if (stoodAt(i, 1, distance)) { arrive = i; break; }
  }
  const leaveAt = leave >= 0 ? points[leave].t : points[0].t;
  const arriveAt = points[arrive].t;
  return arriveAt > leaveAt ? { start: leaveAt, end: arriveAt } : null;
}

/** 一条路线的走动段：有 moves 用 moves，只有 leaveAt / arriveAt 的当一段。退直线的没有。 */
function movesOf(path: TrajectoryPath): Array<{ start: number; end: number }> {
  if (path.fallback) return [];
  if (path.moves && path.moves.length > 0) return path.moves;
  const times = [path.leaveAt, path.arriveAt].filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  return times.length > 0 ? [{ start: Math.min(...times), end: Math.max(...times) }] : [];
}

/**
 * 某人自己走的那几秒（own = 他的走动区间）：不足 MIN_OWN_MOVE_SECONDS 秒的以中点为中心扩到这么长，再夹进 range
 * （碰到 range 一头就往另一头挪；range 更短时就是整个 range）。够长的原样返回。
 */
export function ownMoveWindow(own: { start: number; end: number }, range: { start: number; end: number }): { start: number; end: number } {
  return widenedWindow(own, MIN_OWN_MOVE_SECONDS, range);
}

/** own 不足 length 秒时以中点为中心扩到这么长，再夹进 range（碰到 range 一头就往另一头挪；range 更短时就是整个 range）。 */
function widenedWindow(
  own: { start: number; end: number },
  length: number,
  range: { start: number; end: number },
): { start: number; end: number } {
  let start = own.start;
  let end = own.end;
  if (end - start < length) {
    const middle = (start + end) / 2;
    start = middle - length / 2;
    end = middle + length / 2;
  }
  if (start < range.start) { end += range.start - start; start = range.start; }
  if (end > range.end) { start -= end - range.end; end = range.end; }
  return { start: Math.max(range.start, start), end: Math.min(range.end, end) };
}

/** 没有路线的人：时间线上没有 activePoints 可走（退直线、没有走动段），只在全组走动时段里直线挪。 */
function hasNoRoute(path: TrajectoryPath): boolean {
  return !(path.activePoints && path.activePoints.length >= 2);
}

/**
 * 一段过渡里真正走动的时段（C-R7）：所有人（不算退直线的）走动段的并集，间隔 < MOVE_JOIN_SECONDS 秒的合并，
 * 每段前后各留 ACTIVE_PADDING_SECONDS 秒，夹在 [start, end] 里；按时间排好。没人有走动段时是空数组。
 * - 自己的走动区间不足 MIN_OWN_MOVE_SECONDS 秒的人，扩成的那一秒（ownMoveWindow，夹在过渡里）也包进来（审查第 2 轮 A4）。
 * - 相邻两段之间不到 MIN_PAUSE_SECONDS 秒的「原地」并掉（收尾 F2）。
 * - 没有路线的人（hasNoRoute）里显示位移最大的那个，显示位移 ÷ 走动时段总长超过 NO_ROUTE_MAX_SPEED 时，
 *   以全组时段（第一段开始到最后一段结束）的中点为中心扩出一段够长的（位移 ÷ NO_ROUTE_MAX_SPEED 秒，夹在过渡里）也包进来（收尾 F1）：
 *   他只在走动时段里挪，用时就够了；扩出去的部分是走动时段，不会让他在「原地」里挪。过渡本身不够长时就是整段过渡。
 * 时间条用它画换位线，段与段之间画「原地」。
 */
export function transitionActiveSpans(
  paths: ReadonlyMap<number, TrajectoryPath>,
  start: number,
  end: number,
): Array<{ start: number; end: number }> {
  const list = [...paths.values()];
  const full = list[0]?.poseInterval;
  // 先在完整走位上做扩窗和合并，最后再按造型分段。两截各自扩窗会平白延长换位。
  if (full && start>=full.start && end<=full.end &&
      list.every(p=>p.poseInterval?.start===full.start && p.poseInterval.end===full.end && p.continuous)) {
    const whole=list.map(p=>({...p,moves:p.poseInterval!.moves,leaveAt:undefined,arriveAt:undefined}));
    return activeWindows(whole,full.start,full.end)
      .filter(m=>m.end>start && m.start<end)
      .map(m=>({start:Math.max(m.start,start),end:Math.min(m.end,end)}));
  }
  return activeWindows(list,start,end);
}

function activeWindows(list: TrajectoryPath[], start: number, end: number) {
  const all = list.flatMap(movesOf).sort((p, q) => p.start - q.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const m of all) {
    const last = merged[merged.length - 1];
    if (last && m.start - last.end < MOVE_JOIN_SECONDS - 1e-6) last.end = Math.max(last.end, m.end);
    else merged.push({ start: m.start, end: m.end });
  }
  const padded = merged.map((m) => ({ start: m.start - ACTIVE_PADDING_SECONDS, end: m.end + ACTIVE_PADDING_SECONDS }));
  const stretched = list.flatMap((path) => {
    const moves = movesOf(path);
    if (moves.length === 0) return [];
    const own = { start: moves[0].start, end: moves[moves.length - 1].end };
    return own.end - own.start < MIN_OWN_MOVE_SECONDS ? [ownMoveWindow(own, { start, end })] : [];
  });
  const out = unionOfSpans([...padded, ...stretched], start, end);
  if (out.length === 0) return out;
  const farthest = list.filter(hasNoRoute)
    .reduce((most, path) => Math.max(most, Math.hypot(path.end.x - path.start.x, path.end.y - path.start.y)), 0);
  const need = farthest / NO_ROUTE_MAX_SPEED;
  const busy = out.reduce((sum, span) => sum + span.end - span.start, 0);
  if (!(need > busy + 1e-3)) return out;
  const middle = (out[0].start + out[out.length - 1].end) / 2;
  return unionOfSpans([...out, widenedWindow({ start: middle, end: middle }, need, { start, end })], start, end);
}

/** 时段并集：夹在 [start, end] 里、取到毫秒，间隔不到 MIN_PAUSE_SECONDS 的相邻两段并成一段（收尾 F2）。 */
function unionOfSpans(
  list: ReadonlyArray<{ start: number; end: number }>,
  start: number,
  end: number,
): Array<{ start: number; end: number }> {
  const round3 = (value: number) => Math.round(value * 1000) / 1000;
  const out: Array<{ start: number; end: number }> = [];
  for (const m of [...list].sort((p, q) => p.start - q.start)) {
    const from = Math.min(end, Math.max(start, round3(m.start)));
    const to = Math.max(from, Math.min(end, round3(m.end)));
    const last = out[out.length - 1];
    if (last && from - last.end < MIN_PAUSE_SECONDS - 1e-6) last.end = Math.max(last.end, to);
    else out.push({ start: from, end: to });
  }
  return out;
}

/**
 * 一段过渡的走动区间（返工 2 起）：transitionActiveSpans 的第一段开始到最后一段结束。没人有走动段时返回 null（时间线照旧处理）。
 */
export function transitionActiveWindow(
  paths: ReadonlyMap<number, TrajectoryPath>,
  start: number,
  end: number,
): { start: number; end: number } | null {
  const spans = transitionActiveSpans(paths, start, end);
  return spans.length > 0 ? { start: spans[0].start, end: spans[spans.length - 1].end } : null;
}

function positionOf(formation: Formation, id: number, useRaw: boolean): FormationDancer | undefined {
  const list = useRaw ? (formation.rawDancers ?? formation.dancers) : formation.dancers;
  return list.find((dancer) => dancer.id === id);
}

function linearPath(t0: number, t1: number, start: { x: number; y: number }, end: { x: number; y: number }): TrajectoryPath {
  return {
    points: [{ t: t0, x: start.x, y: start.y, kind: "filled" }, { t: t1, x: end.x, y: end.y, kind: "filled" }],
    fallback: "linear",
    start: { x: start.x, y: start.y },
    end: { x: end.x, y: end.y },
  };
}

/** 前后两个队形的「实测 → 显示」变换（E2）。 */
export interface TransitionTransforms { from: StageTransform; to: StageTransform }

type Jump = { start: number; end: number };

/** 以本帧的原始检测判定跳变，不能用已经平滑过的位置替自身背书。 */
function exchangeJumps(frames: NativePoseFrameDetection[], id: number,
  toStage: (x: number, y: number, size: {width: number; height: number}) => Point, body: number, step: number) {
  const jumps: Jump[] = [];
  let previous: Knot | undefined;
  for (const frame of frames) {
    const person = frame.persons.find(p => p.targetDancerId === id);
    if (!person || !frame.detectionCandidates?.some(q => sameObservation(q,person))) continue;
    const foot = routeGroundPointOf(person);
    const point = { t:frame.timestamp, ...toStage(foot.x,foot.y,frame.imageSize) };
    if (previous && Math.hypot(point.x-previous.x,point.y-previous.y) >
        body*(JUMP_SPEED_BODY_PER_SECOND*Math.max(step,point.t-previous.t)+JUMP_SLACK_BODY)) {
      jumps.push({start:previous.t,end:point.t});
    }
    previous = point;
  }
  return jumps;
}

interface ExchangeSample {
  measured: TrajectoryPath;
  fromSpan: number;
  toSpan: number;
  jumps: Jump[];
}

/** 借框可以留下编号，但不能证明一段停留。保留直接采样的脚点，
 * 只有洞内的估位才用两侧躯干的横向和落脚点的纵深。 */
function exchangeEvidence(points: TrajectoryPoint[], frames: NativePoseFrameDetection[], id: number,
  toStage: (x: number, y: number, size: {width: number; height: number}) => Point) {
  const samples = points.map((p): Knot | undefined => {
    if (p.kind !== "seen") return;
    const i = lowerBound(frames,p.t), frame = frames[i];
    if (frame?.timestamp !== p.t) return;
    if (borrowedSourceTime(frames,i,id) !== undefined) {
      p.kind = "filled";
      return;
    }
    const person = frame.persons.find(q => q.targetDancerId === id);
    if (!person || !frame.detectionCandidates?.some(q => sameObservation(q,person))) return;
    if (person.identityConfidence !== 1 || person.trackingState !== "tracked" || person.needsReview) {
      p.kind = "filled";
      return;
    }
    const foot = routeGroundPointOf(person);
    const hips = person.keypoints.filter(q => (q.name === "left_hip" || q.name === "right_hip") &&
      q.score >= ELIMINATION_TRACK_MIN_SCORE && Number.isFinite(q.x));
    if (hips.length !== 2 || hips[0].name === hips[1].name) return p;
    const x = (hips[0].x + hips[1].x)/2;
    return { t:p.t, x:toStage(x,foot.y,frame.imageSize).x, y:p.y };
  });
  let last = -1;
  for (const [i,b] of samples.entries()) {
    if (!b) continue;
    const j = last;
    last = i;
    if (j < 0 || i === j+1) continue;
    const a = samples[j]!;
    const {before,after} = gapVelocities(samples,j,i,SHORT_TRANSITION_STAND_SECONDS);
    for (let k = j+1; k < i; k++) {
      const p = points[k];
      if (p.kind === "filled") Object.assign(p,hermite(a,b,before,after,p.t));
    }
  }
}

/** 原框本身跳变的边不能靠限速变成可信观测。越界或限速后仍不可达时保留旧算法。 */
function playableExchange(path: TrajectoryPath, sample: ExchangeSample, speed: number) {
  const points = path.points;
  const inside = (p: TrajectoryPoint) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100;
  if (!path.videoClock || !points.every(inside)) return false;
  if (withinRouteSpeed(points,speed)) return true;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    if (Math.hypot(a.x-b.x,a.y-b.y) > speed*(b.t-a.t) &&
        sample.jumps.some(s => s.start <= b.t && s.end >= a.t)) return false;
  }
  limitJoinSpeed(points,speed);
  return points.every(inside) && withinRouteSpeed(points,speed);
}

/** 走动按原片判断。归整偏移令圆点先离开，或很久以后才离开时，
 * 只给下一步提示一个估计时刻，不改实测走动区间或其他人的时钟。 */
function exchangeCue(path: TrajectoryPath, bodyUnits: number) {
  const points = path.points;
  const outside = points.findIndex(p => Math.hypot(p.x-path.start.x,p.y-path.start.y) > MOVE_EPSILON);
  if (outside < 1 || (!path.moves?.length && !showsMove(path.start,path.end,0))) return;
  const edge = points[outside-1].t;
  if (path.leaveAt !== undefined && path.leaveAt <= edge &&
      points[outside].t-path.leaveAt <= ACTIVE_SMOOTH_SECONDS) return;
  const shown = observedMoves(points,bodyUnits)[0]?.start;
  path.estimatedLeaveAt = shown !== undefined && edge-shown <= ACTIVE_SMOOTH_SECONDS ? Math.min(shown,edge) : edge;
}

/** 原始卡位也可能是推算的。只有站定时真正见到的人才有相应的锚点。 */
interface MeasuredEnds {
  start: boolean; end: boolean; movingStart?: boolean; movingEnd?: boolean;
  shortHold?: boolean;
  exchange?: ExchangeSample;
  exchangeBreaks?: Jump[];
  /** 两张卡实际用过的源帧区间，可能延伸到裁短的站定边界以外。 */
  holdEdges?: { left: number; right: number };
  departures?: Map<TrajectoryPoint[], TrajectoryPoint[]>;
  /** D11a：这条路线所在卡 / 过渡的取点口径。 */
  scope?: ObservationScope;
}

/** 补上净速门遗漏的慢走。离开上次位置超过原地容差才记一步，从最后一帧静止处算起。
 * 连续小步合并，整段停在模板旁边不会产生一次假折返。 */
function observedMoves(points: TrajectoryPoint[], bodyUnits: number, evidence?: StepEvidence, id?: number) {
  const walks = moveSegments(points, bodyUnits);
  const steps = id && evidence ? evidence.motion.steps(id,points[0].t,points[points.length-1].t) : [];
  const intervals = [...walks,...steps];
  let base = points[0];
  let still = 0;
  for (const [i,p] of points.entries()) {
    const distance = Math.hypot(p.x - base.x, p.y - base.y);
    if (distance <= SHORT_TRANSITION_STAND_SPREAD_BODY * bodyUnits) still = i;
    if (distance <= SHORT_TRANSITION_STAND_NEAR_BODY * bodyUnits) continue;
    const measured = evidence && measuredStep(points,base,still,i,bodyUnits,evidence);
    intervals.push(measured ?? { start: Math.max(points[still].t, p.t - SHORT_TRANSITION_STAND_SECONDS), end: p.t });
    base = p;
    still = i;
  }
  return unionOfSpans(intervals, points[0].t, points[points.length - 1].t);
}

// 播放已把用户摆过的位置锁住。原片同一批人、同一时刻时，锁点可作运动的
// 起点或终点。量步伐不能改变锁住的坐标，也不能把锁点本身解释成一次新走位。
function manualEndpoint(f: Formation, original: Formation, span: VideoRun["segments"][number]) {
  if (!f.isManuallyEdited || !f.isAIGenerated || !original.isAIGenerated || original.isManuallyEdited ||
      f.vacated || f.rebuildOrigin || f.startTime!==undefined || f.endTime!==undefined ||
      f.formationId!==original.formationId || f.videoTime!==original.videoTime || f.videoTime!==span.representativeTime ||
      f.dancers.length!==original.dancers.length || new Set(f.dancers.map(d=>d.id)).size!==f.dancers.length) return false;
  return f.dancers.every(d=>!d.unidentified && d.id>0 && d.trackId &&
    original.dancers.some(p=>!p.unidentified && p.id===d.id && p.trackId===d.trackId));
}

function changedRoute(before: Formation,after: Formation,id: number) {
  const a=before.dancers.find(d=>d.id===id),b=after.dancers.find(d=>d.id===id);
  return !a || !b || showsMove(a,b,0);
}

// 标记停顿或途中的造型不能重置慢走的累计距离。按原过渡量一次，
// 停顿中不得有走位，穿过造型的动作则原样分给卡前、卡内、卡后三段。
function movesAcrossStop(run: VideoRun, ordered: Formation[], motion: Motion, i: number,
    id: number, bodyUnits: number, evidence?: StepEvidence) {
  const spans=run.segments,original=run.formations;
  if (!original || spans.length!==ordered.length || original.length!==ordered.length) return;
  const reroutedAt=(j:number)=>changedRoute(original[j],ordered[j],id);
  // 停稳卡内原本就不能有一步。只要本人没改走法，量前后两步仍可沿用原片的
  // 累计距离。造型卡内可能正在走，改成手摆时则必须在这一侧截断。
  const crosses=(j:number)=>{
    const s=spans[j];
    if (!s || motion.regions && !motion.regions.covers(s.startTime,s.endTime)) return false;
    if (s.holdSource==="motion") return !ordered[j].isManuallyEdited || !reroutedAt(j);
    return s.holdSource==="pose" && !ordered[j].isManuallyEdited;
  };
  let lo=i-1,hi=i;
  while (lo>=0 && crosses(lo)) lo--;
  while (hi<spans.length && crosses(hi)) hi++;
  if (hi===lo+1 || lo<0 || hi>=ordered.length) return;
  let hand=false,rerouted=false;
  for (let j=lo;j<=hi;j++) {
    const s=spans[j],f=ordered[j];
    if (s.linkedFormationId!==f.formationId || (j!==lo && s.startTime<=spans[j-1].endTime)) return;
    if (manualEndpoint(f,original[j],s)) {
      hand=true;
      if (reroutedAt(j)) rerouted=true;
    } else if (!sameCard(f,original[j],s)) return;
  }
  const seam=motion.regions && [spans[lo].endTime,spans[hi].startTime].some(t=>motion.regions!.projection(t)===0);
  const get=(hand || seam) && !rerouted && motion.clockLeg ? motion.clockLeg : motion.leg;
  const full=get(id,spans[lo].endTime,spans[hi].startTime);
  if (!full) return;
  const route=full.map((p):TrajectoryPoint=>({
    t:p.t,x:p.x,y:p.y,kind:p.estimated ? "filled" : "seen",
  }));
  const moves=observedMoves(route,bodyUnits,evidence,id);
  if (spans.slice(lo+1,hi).some(s=>s.holdSource==="motion" &&
      moves.some(m=>m.end>s.startTime+1e-6 && m.start<s.endTime-1e-6))) return;
  const clip=(from:number,to:number)=>moves.filter(m=>m.end>from+1e-6 && m.start<to-1e-6)
    .map(m=>({start:Math.max(m.start,from),end:Math.min(m.end,to)}));
  let l=i-1,r=i;
  while (l>lo && spans[l].holdSource==="pose") l--;
  while (r<hi && spans[r].holdSource==="pose") r++;
  const start=spans[l].endTime,end=spans[r].startTime;
  const poseInterval=r-l>1 ? {start,end,moves:clip(start,end)} : undefined;
  const part=clip(spans[i-1].endTime,spans[i].startTime);
  // 只有原来就能看见的整步可以延续。分卡后仍要有本段的起步和连续实测，
  // 不能借下一段的位移，也不能把手摆、推算或孤立的尖峰当作出发。
  let departed=false;
  if (!rerouted && part.length && showsMove(route[0],route[route.length-1],travelOf(route))) {
    const local=route.filter(p=>p.t>=spans[i-1].endTime && p.t<=spans[i].startTime);
    const seen=(p:TrajectoryPoint)=>p.t>=part[0].start && p.kind==="seen" && showsMove(local[0],p,0);
    departed=local[0]?.kind==="seen" && local.some((p,j)=>j>0 && seen(p) && seen(local[j-1]) &&
      p.t-local[j-1].t<=1.5/run.sampleFps);
  }
  return {moves:part,poseInterval,departed,
    held:i<hi && spans[i].holdSource==="pose" ? clip(spans[i].startTime,spans[i].endTime) : undefined};
}

function videoPath(points: TrajectoryPoint[], moves:{start:number;end:number}[],
    poseInterval?:TrajectoryPath["poseInterval"]):TrajectoryPath {
  return {points,start:points[0],end:points[points.length-1],activePoints:points,continuous:true,videoClock:true,
    ...(poseInterval ? {poseInterval} : {}),
    ...(moves.length ? {moves,leaveAt:moves[0].start,arriveAt:moves[moves.length-1].end} : {})};
}

/**
 * 一个人一段过渡的轨迹（已接到起点 start、终点 end）。
 * rawStart / rawEnd：两端很久（> 1 秒）看不到人时顶上的实测站位（和走位线同一套舞台坐标）。
 * transforms：前后队形的「实测 → 显示」变换（E2）；不给时两端都是恒等，等于只把端点偏差线性摊开。
 */
export function dancerTrajectory(
  frames: NativePoseFrameDetection[],
  dancerId: number,
  t0: number,
  t1: number,
  step: number,
  toStage: (x: number, y: number, frame: { width: number; height: number }) => { x: number; y: number },
  imageSize: { width: number; height: number },
  rawStart: { x: number; y: number },
  rawEnd: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number },
  /** 舞台上一个人高多少格（地面估计的 unitsPerBody；没有时 16）：舞台坐标里再按步速去一次尖刺、算走动区间用。 */
  bodyUnits = STAGE_BODY_UNITS,
  transforms: TransitionTransforms = { from: IDENTITY_TRANSFORM, to: IDENTITY_TRANSFORM },
  followVideo = false,
  measuredEnds?: MeasuredEnds,
): TrajectoryPath {
  const exchange = measuredEnds?.exchange;
  const videoClock = followVideo && (t1 - t0 > SHORT_TRANSITION_SECONDS || !!measuredEnds?.shortHold || !!exchange);
  const measured = exchange?.measured ?? measuredTrajectory(frames, dancerId, t0, t1, step, toStage, imageSize, rawStart, rawEnd, bodyUnits,
    videoClock, measuredEnds);
  if (measured.fallback) {
    const path = linearPath(t0, t1, start, end);
    if (followVideo) path.estimatedPosition = true;
    return path;
  }
  const observed = videoClock ? observedMoves(measured.points, bodyUnits) : [];
  if (observed.length > 0 || exchange) {
    // 走动段是按净速划的。慢走、折返、停在两卡之间都可能没有走动段。
    // 用已过遮挡、跳变、可见比例检查的轨迹。只在两端各一秒内接回卡片，
    // 避免把卡片吸附到模板的偏差摊到中间每一帧。
    const blend = ACTIVE_SMOOTH_SECONDS;
    const blendAtEnds = (point: TrajectoryPoint) => {
      const a = smoothstep(Math.max(0, Math.min(1, 1 - (point.t - t0) / (exchange?.fromSpan ?? blend))));
      const b = smoothstep(Math.max(0, Math.min(1, 1 - (t1 - point.t) / (exchange?.toSpan ?? blend))));
      // 短换边只消去卡片与当端实测的差值。即使本人的位置变化很小，也保留同一时刻的两轴实测。
      if (exchange) return { ...point,
        x: point.x + (start.x-measured.start.x)*a + (end.x-measured.end.x)*b,
        y: point.y + (start.y-measured.start.y)*a + (end.y-measured.end.y)*b };
      // 两段实测已经在同一帧、同一地点接上，不让已走出的人再从静止起步。
      // 中间有遮挡或投影不同则保留凸组合，不能平移整条轨迹把折返点推到舞台外。
      if (a > 0 && measuredEnds?.movingStart && measured.points[0].kind === "seen" &&
          start.x === measured.start.x && start.y === measured.start.y) return point;
      if (b > 0 && measuredEnds?.movingEnd && measured.points[measured.points.length - 1].kind === "seen" &&
          end.x === measured.end.x && end.y === measured.end.y) return point;
      return { ...point, x: point.x * (1 - a - b) + start.x * a + end.x * b,
        y: point.y * (1 - a - b) + start.y * a + end.y * b };
    };
    const blendPoint = (point: TrajectoryPoint) => {
      const p = blendAtEnds(point);
      // 两端都在场内，遮挡中的三次插值仍可能越过场边。只约束衔接后的补点，
      // 不改实测、步速取证，换边分支由整段可达性检查决定是否采用。
      if (exchange || p.kind !== "filled" || (p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100)) return p;
      return { ...p, x: Math.max(0, Math.min(100, p.x)), y: Math.max(0, Math.min(100, p.y)) };
    };
    const points = measured.points.map(blendPoint);
    points[0] = { ...points[0], x: start.x, y: start.y, t: t0 };
    points[points.length - 1] = { ...points[points.length - 1], x: end.x, y: end.y, t: t1 };
    // 接缝产生的位移不能算作舞者迈步。
    const moves = exchange ? observed : observedMoves(points, bodyUnits);
    if (moves.length || exchange) {
      // 估位不能给其他舞者计时。确定走动区间后，只改本人播放时的补点。
      if (!points.some(p => p.kind === "suspect")) {
        let last = -1;
        for (const [i,point] of measured.points.entries()) {
          if (point.kind !== "seen") continue;
          const a = measured.points[last], lo = last;
          last = i;
          if (!a || point.t-a.t <= SMOOTH_HOLE_SECONDS) continue;
          const stand = standInGap(frames,dancerId,a,point,step,bodyUnits,toStage);
          if (!stand) continue;
          for (let j = lo+1; j < i; j++) {
            // 换边调整也要从已经修正的停留点衔接，不能把洞里的旧插值带回来。
            measured.points[j] = throughStand(points[j].t,a,stand,point);
            points[j] = blendPoint(measured.points[j]);
          }
        }
      }
      measuredEnds?.departures?.set(points, measured.points);
      return { start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y }, points, activePoints: points,
        videoClock: true, ...(moves.length ? { moves, leaveAt: moves[0].start, arriveAt: moves[moves.length-1].end } : {}) };
    }
  }
  const full = anchoredPath(measured, start, end, transforms);
  if (full.fallback) {
    if (followVideo) full.estimatedPosition = true;
    return full;
  }
  // 卡片边界落在两个采样之间时，补出来的端点仍保留在完整路线中。
  // 相邻实帧已经属于站定区间时，平滑走动段不能再把它的副本算作一次测量。
  const samples = measured.points;
  const edges = measuredEnds?.holdEdges;
  const repeated = (p: TrajectoryPoint, q: TrajectoryPoint) => p.kind === "filled" && q.kind === "seen" &&
    p.x === q.x && p.y === q.y && Math.abs(p.t-q.t) < step;
  let movement = measured;
  if (edges && samples.length > 2) {
    const last = samples.length-1;
    const l = samples[1].t <= edges.left && repeated(samples[0],samples[1]);
    const r = samples[last-1].t >= edges.right && repeated(samples[last],samples[last-1]);
    if (l || r) movement = { ...measured, points:samples.slice(l ? 1 : 0, r ? last : undefined) };
  }
  const moves = moveSegments(movement.points, bodyUnits);
  if (moves.length === 0) {
    // S8：速度窗口算不出走动段、可起止实测位移够大、显示站位也动了：取他自己离开和到达的那一段当走动（第 2 轮 A1 / A2），
    // 路线和有走动段的人一样（activeRoute：1 秒中位数 + 轻平滑，截出这一段，接到站位上）。
    const own = displacementMove(movement, start, end, t0, t1, bodyUnits);
    const active = own ? activeRoute(movement, [own], start, end, transforms) : undefined;
    if (own && active) return { ...full, moves: [own], leaveAt: own.start, arriveAt: own.end, activePoints: active };
    return full;
  }
  const active = activeRoute(movement, moves, start, end, transforms);
  return {
    ...full, moves, leaveAt: moves[0].start, arriveAt: moves[moves.length - 1].end, ...(active ? { activePoints: active } : {}),
  };
}

// 旁人沿用上一帧，或只多出可信度低的半身重复框时，整帧计数会失配。
// 必须能把每处差异解释清楚。本人始终独占实框，剩余人和实框也须逐一配对。
function accountedStandFrame(frame: NativePoseFrameDetection, person: NativePosePerson, boxes: NativePoseDetectionCandidate[]) {
  if (new Set(frame.persons.map(p => p.trackId)).size !== frame.persons.length) return false;
  if (boxes.length === frame.persons.length) return true;
  if (frame.rawDetectionCount !== boxes.length || frame.detectionCount !== boxes.length) return false;
  const occupied = new Set<NativePoseDetectionCandidate>();
  for (const p of frame.persons) {
    const matches = boxes.filter(b => sameObservation(p,b));
    if (!matches.length && p !== person && boxes.length + 1 === frame.persons.length &&
        p.bbox && boxIou(p.bbox,person.bbox) < OVERLAP_FOOT_THRESHOLD) continue;
    if (matches.length !== 1 || occupied.has(matches[0])) return false;
    occupied.add(matches[0]);
  }
  if (boxes.length < frame.persons.length) return occupied.size === boxes.length;
  const height = (b: NativePoseDetectionCandidate) => b.bbox.y2-b.bbox.y1;
  return boxes.every(b => {
    if (occupied.has(b)) return true;
    if (!b.bbox || !b.keypoints?.length || !(b.confidence < ELIMINATION_TRACK_MIN_SCORE) || !(height(b) > 0) ||
        b.keypoints.some(q => (q.name === "left_ankle" || q.name === "right_ankle") && q.score >= ELIMINATION_TRACK_MIN_SCORE)) return false;
    const owners = [...occupied].filter(q => boxIou(b.bbox,q.bbox) >= ELIMINATION_TRACK_LINK_IOU);
    const host = owners[0];
    return owners.length === 1 && b.confidence < host.confidence && measuredBody(host) !== undefined &&
      height(b) < ELIMINATION_TRACK_HEIGHT_RANGE[0]*height(host) && b.bbox.y2 < host.bbox.y2 &&
      Math.abs(b.bbox.y1-host.bbox.y1) <= SHORT_TRANSITION_STAND_SPREAD_BODY*height(host);
  });
}

// 遮挡造成的长洞里，后排可能已经到位。由露出端向回查连续实框，
// 只推断「何时站到这里」，不把遮挡中的脚点当成直接实测。
function standSample(frame: NativePoseFrameDetection, id: number) {
  const boxes = frame.detectionCandidates;
  if (!boxes?.length ||
      (frame.rawDetectionCount ?? boxes.length) !== boxes.length ||
      (frame.detectionCount ?? boxes.length) !== boxes.length) return;
  const people = frame.persons.filter(p => p.targetDancerId === id || p.trackId === "dancer-"+id);
  const p = people[0];
  if (people.length !== 1 || p.trackId !== "dancer-"+id || p.targetDancerId !== id ||
      p.trackingState !== "tracked" || p.needsReview || p.identityConfidence !== 1 ||
      !(p.confidence >= MIN_PERSON_CONFIDENCE) ||
      boxes.filter(b => sameObservation(b,p)).length !== 1 ||
      frame.persons.some(q => q !== p && boxIou(q.bbox,p.bbox) === 1) ||
      !accountedStandFrame(frame,p,boxes)) return;
  const covered = overlapShare(p,frame.persons) > MAX_FOREGROUND_OVERLAP;
  const strong = p.confidence >= ELIMINATION_TRACK_MIN_SCORE;
  if (!covered && !strong) return;
  const body = measuredBody(p);
  if (body) return { ...body, strong, covered, partial: boxes.length !== frame.persons.length };
}

function measuredBody(p: NativePoseDetectionCandidate) {
  if (!p.bbox) return;
  const joints = ["left_hip","right_hip","left_ankle","right_ankle"].map(name => {
    const matches = p.keypoints.filter(q => q.name === name);
    return matches.length === 1 ? matches[0] : undefined;
  });
  const { x1,x2,y1,y2 } = p.bbox;
  if (!(x2 > x1 && y2 > y1) ||
      !joints.every(q => q && q.score >= ELIMINATION_TRACK_MIN_SCORE && Number.isFinite(q.x) && q.y >= y1 && q.y <= y2)) return;
  const inside = (q: typeof joints[number]) => q && q.x >= x1 && q.x <= x2;
  if (!inside(joints[0]) || !inside(joints[1])) return;
  const feet = joints.slice(2).filter(inside);
  if (!feet.length || (feet.length === 1 && Math.abs(joints[2]!.y-joints[3]!.y) > ANKLE_LEVEL_SHARE*(y2-y1))) return;
  return { x: (joints[0]!.x+joints[1]!.x)/2, y: Math.max(...feet.map(q => q!.y)), height: y2-y1 };
}

type Stand = Knot & { edge: number; arrival?: Knot };

// 遮挡中已连续站稳，原插值却会提前穿过这片站位。只沿原线估计进度，
// 先接到站定区间，再按离开前的连续实框接回远端。前后反放用同一条线。
function supportedStand(edge: Knot, far: Knot, stand: Stand, rows: { t: number; pos: Point }[], body: number): Stand {
  const dx = far.x-edge.x, dy = far.y-edge.y, distance = Math.hypot(dx,dy);
  const along = (p: Point) => ((p.x-edge.x)*dx+(p.y-edge.y)*dy)/distance;
  const at = (t: number, d: number) => ({t,x:edge.x+dx*d/distance,y:edge.y+dy*d/distance});
  const near = SHORT_TRANSITION_STAND_NEAR_BODY * body;
  const centre = along(stand), projected = at(stand.t,centre);
  const original = distance*smoothstep((stand.t-edge.t)/(far.t-edge.t));
  if (!(centre > 0 && original-centre > near) ||
      Math.hypot(projected.x-stand.x,projected.y-stand.y) > near || rows.length < 3) return stand;
  const start = rows.slice(0,3), end = rows.slice(-3);
  if (Math.abs(end[0].t-stand.t) > SHORT_TRANSITION_STAND_SECONDS ||
      Math.abs(start[2].t-edge.t) > SHORT_TRANSITION_STAND_SECONDS) return stand;
  const last = median(end.map(q => along(q.pos)));
  const arrival = at(start[1].t,centre);
  // smoothstep 的峰速是平均速度的 1.5 倍。不能为了赶上新位置把位移挤到一个采样里。
  const safe = (d: number, dt: number) => 1.5*d <= MAX_SPEED_BODY_PER_SECOND*body*Math.abs(dt);
  if (!(last >= centre && last < distance) || !safe(centre,arrival.t-edge.t) ||
      !safe(last-centre,stand.t-arrival.t) || !safe(distance-last,far.t-stand.t)) return stand;
  return { ...at(stand.t,last), edge: edge.t, arrival };
}

function throughStand(t: number, a: Knot, stand: Stand, b: Knot): TrajectoryPoint {
  let [u,v] = t <= stand.t ? [a,stand] : [stand,b];
  const q = stand.arrival;
  if (q && q.t > u.t && q.t < v.t) {
    if (t <= q.t) v = q;
    else u = q;
  }
  const w = smoothstep((t-u.t)/(v.t-u.t));
  return { t, kind: "filled", x: u.x+(v.x-u.x)*w, y: u.y+(v.y-u.y)*w };
}

function standInGap(frames: NativePoseFrameDetection[], id: number, a: Knot, b: Knot, step: number,
  body: number, toStage: (x: number, y: number, size: { width: number; height: number }) => Point, atCard = false) {
  // 原地摆动不能变成多走一步。
  if (!(step > 0 && step <= .125) || b.t-a.t < SMOOTH_HOLE_SECONDS ||
      Math.max(Math.abs(b.x-a.x),Math.abs(b.y-a.y)) <= SHORT_TRANSITION_STAND_SPREAD_BODY*body) return;
  const hints: Stand[] = [];
  for (const sign of [1,-1]) {
    const edge = sign === 1 ? a : b, far = sign === 1 ? b : a;
    // 卡片时刻与实际 PTS 未必完全相等。早到和晚到按同一个采样窗口处理。
    const i = lowerBound(frames,edge.t-step/2);
    if (i+1 < frames.length && frames[i+1].timestamp <= edge.t+step/2) continue;
    const sample = (k: number) => {
      const frame = frames[i+sign*k];
      if (!frame || Math.abs(frame.timestamp-edge.t-sign*k*step) > step/2) return;
      const q = standSample(frame,id);
      if (!q || (k <= 0 && q.covered) || (!atCard && k > 0 && !q.covered) || (q.partial && (atCard || k === 0))) return;
      return { ...q, t: frame.timestamp, pos: toStage(q.x,q.y,frame.imageSize) };
    };
    const anchor = sample(0);
    // 洞口向实测侧取相邻证据。靠卡片边缘时只在过渡内取证，不借另一段的号。
    const side = atCard ? 1 : -1;
    if (!anchor) continue;
    const one = sample(side), two = sample(2*side);
    if (!one?.strong || !two?.strong) continue;
    const near = SHORT_TRANSITION_STAND_NEAR_BODY;
    const rows: Array<NonNullable<ReturnType<typeof sample>>> = [];
    for (let k = 1; ; k++) {
      const q = sample(k);
      if (!q || (far.t-q.t)*sign <= step/2 ||
          Math.hypot(q.x-anchor.x,q.y-anchor.y) > near*Math.min(q.height,anchor.height)) break;
      rows.push(q);
    }
    if (rows.length < 2) continue;
    // 计数失配只容忍短暂的相邻采样。反复出现的同位置残框也可能是另一人。
    let partial = 0;
    if (rows.some(q => {
      partial = q.partial ? partial + 1 : 0;
      return partial*step > NEIGHBOUR_SECONDS + 1e-6;
    })) continue;
    // 用整段的中位位置检查是否始终在同一处。单次抬脚会使投影的前后距离大幅变化。
    const x = median(rows.map(q => q.pos.x)), y = median(rows.map(q => q.pos.y));
    // 到位时刻也要有脚点支持，不能把连续抬脚或尚在走动的区间算进去。
    const close = (q: typeof rows[number]) => Math.hypot(q.pos.x-x,q.pos.y-y) <= near*body;
    while (rows.length && !close(rows[rows.length-1])) rows.pop();
    const first = rows[rows.length-1];
    if (!first || Math.abs(first.t-rows[0].t) < SMOOTH_HOLE_SECONDS-1e-6 ||
        rows.filter(q => q.covered).length < MIN_EDGE_SEEN_SHARE*rows.length) continue;
    const supported = rows.filter(close);
    // 若两个端点本来都能解释这处站位，不能靠计数有出入的帧另设一次停留。
    if ((one.partial || two.partial || rows.some(q => q.partial)) && Math.hypot(x-far.x,y-far.y) <= near*body) continue;
    if (!(Math.hypot(x-edge.x,y-edge.y) <= near*body) ||
        supported.length < MIN_EDGE_SEEN_SHARE*rows.length ||
        1.5*Math.hypot(x-far.x,y-far.y) > MAX_SPEED_BODY_PER_SECOND*body*Math.abs(first.t-far.t)) continue;
    const stand = { t: first.t, x, y, edge: edge.t };
    hints.push(atCard ? stand : supportedStand(edge,far,stand,supported,body));
  }
  if (hints.length === 1) return hints[0];
}

/** 允许暂时看不见，但不能靠重复号、重新找回或排除法补上的号重接走位。 */
function reliableIdentity(frames: NativePoseFrameDetection[], id: number, start = -Infinity, end = Infinity): boolean {
  for (const frame of frames) {
    if (frame.timestamp < start || frame.timestamp > end) continue;
    let seen = false;
    for (const p of frame.persons) {
      if (p.targetDancerId !== id) continue;
      if (seen || p.trackingState !== "tracked" || p.needsReview ||
          !(p.identityConfidence >= INFERRED_IDENTITY_CONFIDENCE && p.identityConfidence <= 1)) return false;
      seen = true;
    }
  }
  return true;
}

/** 画面里的身体是否接得上？跳点另一侧有更近的别人的框时，不能凭同号排除换人。 */
function continuousBody(frames: NativePoseFrameDetection[], id: number, last: number, kept: number, horizontal: boolean): boolean {
  const left = frames.find(f => f.timestamp === last)?.persons;
  const right = frames.find(f => f.timestamp === kept)?.persons;
  const a = left?.find(p => p.targetDancerId === id), b = right?.find(p => p.targetDancerId === id);
  if (!left || !right || !a || !b) return false;
  const cx = (p: NativePosePerson) => (p.bbox.x1 + p.bbox.x2) / 2;
  const cy = (p: NativePosePerson) => (p.bbox.y1 + p.bbox.y2) / 2;
  const distance = (p: NativePosePerson, q: NativePosePerson) => Math.hypot(cx(p) - cx(q), cy(p) - cy(q));
  const gap = distance(a, b);
  const h = Math.min(a.bbox.y2 - a.bbox.y1, b.bbox.y2 - b.bbox.y1);
  const limit = (MAX_SPEED_BODY_PER_SECOND * Math.abs(last - kept) + JUMP_SLACK_BODY) * h;
  const closer = (other: NativePosePerson, p: NativePosePerson) =>
    other.targetDancerId !== id && other.trackingState !== "lost" && distance(other, p) <= gap;
  if (!(gap <= limit) || left.some(p => closer(p, b)) || right.some(p => closer(p, a))) return false;
  if (!horizontal) return true;
  // 横跳必须像换支撑脚：身体和至少一只同侧脚踝的横移都明显小于脚点跳距。
  const jump = Math.abs(routeGroundPointOf(a).x - routeGroundPointOf(b).x);
  return jump > 0 && Math.abs(cx(a) - cx(b)) <= jump / 2 && ["left_ankle", "right_ankle"].some(name => {
    const first = ankleOf(a, name), second = ankleOf(b, name);
    return first && second && Math.abs(first.x - second.x) <= jump / 2;
  });
}

/** 投影可能放大脚点跳变。保留有依据的边段，接缝仍标可疑。 */
function restoreProjectedEdge(
  projected: ImageObservation[], track: CleanedImageTrack, anchor: Point, t: number, step: number, sign: 1 | -1,
  evidence?: { frames: NativePoseFrameDetection[]; id: number; duration: number },
) {
  if (!track.kept.length) return;
  const span = track.suspectSpans.find(s => Math.abs((sign === 1 ? s.start : s.end) - t) <= step);
  if (!span || span.end - span.start < SMOOTH_HOLE_SECONDS) return;
  const piece = projected.filter(p => p.t >= span.start && p.t <= span.end);
  if (sign === -1) piece.reverse();
  const edge = piece[0];
  const last = piece[piece.length - 1];
  const kept = sign === 1 ? track.kept[0] : track.kept[track.kept.length - 1];
  if (!edge || Math.hypot(edge.x - anchor.x, edge.y - anchor.y) > SHORT_TRANSITION_MOVE_BODY * edge.height) return;
  const gap = (kept.t - last.t) * sign;
  const dx = Math.abs(kept.x - last.x);
  const dy = Math.abs(kept.y - last.y);
  if (gap <= 0 || gap > 2 * step + 1e-6) return;
  const horizontal = dx >= dy || dx > (MAX_SPEED_BODY_PER_SECOND * gap + JUMP_SLACK_BODY) * edge.height;
  const holes = piece.some((p, i) => i > 0 && Math.abs(p.t - piece[i - 1].t) > 1.5 * step);
  if (horizontal || holes) {
    // 仅复核一处跳变丢掉四分之一以上过渡的情况，须有站定实测和持续的画面证据。
    const length = span.end - span.start;
    const jump = Math.hypot(dx, dy);
    if (!evidence || track.suspectSpans.length !== 1 || length <= evidence.duration / 4 ||
        jump > edge.height || piece.length < MIN_EDGE_SEEN_SHARE * (Math.round(length / step) + 1) ||
        !reliableIdentity(evidence.frames, evidence.id, Math.min(edge.t, kept.t), Math.max(edge.t, kept.t)) ||
        !continuousBody(evidence.frames, evidence.id, last.t, kept.t, horizontal)) return;
    const speed = MAX_SPEED_BODY_PER_SECOND * edge.height;
    for (let i = 1; i < piece.length; i++) {
      const a = piece[i - 1], b = piece[i], dt = Math.abs(a.t - b.t);
      if (dt <= 1.5 * step) continue;
      if (dt > MOVE_JOIN_SECONDS + 1e-6 || Math.hypot(a.x - b.x, a.y - b.y) > speed * dt + JUMP_SLACK_BODY * edge.height) return;
    }
    // 两边各让出至少一帧。接缝两头都按原步速走得完，才用短直线连接。
    for (let trim = 1; trim <= Math.min(track.kept.length, piece.length) - 3; trim++) {
      const a = piece[piece.length - 1 - trim];
      const b = track.kept[sign === 1 ? trim : track.kept.length - 1 - trim];
      const dt = (b.t - a.t) * sign;
      if (dt > SMOOTH_HOLE_SECONDS + 1e-6) return;
      if (Math.max(jump, Math.hypot(a.x - b.x, a.y - b.y)) > speed * dt) continue;
      const stable = piece.slice(0, -trim);
      track.kept = sign === 1 ? [...smoothRuns(stable, step), ...track.kept.slice(trim)]
        : [...track.kept.slice(0, -trim), ...smoothRuns(stable.reverse(), step)];
      span.start = Math.min(a.t, b.t) + step;
      span.end = Math.max(a.t, b.t) - step;
      return;
    }
    return;
  }
  const stable = piece.filter(p => Math.abs(kept.t - p.t) >= Math.max(2 * step, dy / (MAX_SPEED_BODY_PER_SECOND * edge.height)));
  if (stable.length < 3) return;
  const tip = stable[stable.length - 1].t;
  if (sign === 1) {
    track.kept = [...smoothRun(stable), ...track.kept];
    span.start = tip + step;
    span.end = kept.t - step;
  } else {
    track.kept.push(...smoothRun(stable.reverse()));
    span.start = kept.t + step;
    span.end = tip - step;
  }
}

/**
 * 一个人一段过渡的实测路线（舞台坐标，还没接到队形站位；start / end 是路线自己的首尾点）。
 * 不可靠（看到的帧 < 35%、可信帧 < 50%）时返回 rawStart → rawEnd 的直线（fallback）。对照图、诊断也用它。
 */
export function measuredTrajectory(
  frames: NativePoseFrameDetection[],
  dancerId: number,
  t0: number,
  t1: number,
  step: number,
  toStage: (x: number, y: number, frame: { width: number; height: number }) => { x: number; y: number },
  imageSize: { width: number; height: number },
  rawStart: { x: number; y: number },
  rawEnd: { x: number; y: number },
  bodyUnits = STAGE_BODY_UNITS,
  followVideo = false,
  measuredEnds?: MeasuredEnds,
): TrajectoryPath {
  const start = rawStart;
  const end = rawEnd;
  const total = Math.max(1, Math.round((t1 - t0) / step) + 1);
  const cleaned = cleanImageTrack(observationsOf(frames, dancerId, t0, t1, measuredEnds?.scope), step, measuredEnds?.exchangeBreaks);
  // 换成舞台坐标后再按步速清一次：站在后面的人，画面里几像素的抖动（蹲下、框底跳）在舞台上会被透视放大成十几格。
  const projected = cleaned.kept.map((o) => ({ t: o.t, ...toStage(o.x, o.y, imageSize), height: bodyUnits }));
  const onStage = cleanImageTrack(projected, step);
  if (followVideo && onStage.suspectSpans.length && !cleaned.suspectSpans.length) {
    const evidence = { frames, id: dancerId, duration: t1 - t0 };
    restoreProjectedEdge(projected, onStage, rawStart, t0, step, 1, measuredEnds?.start ? evidence : undefined);
    restoreProjectedEdge(projected, onStage, rawEnd, t1, step, -1, measuredEnds?.end ? evidence : undefined);
  }
  const suspectSpans = [...cleaned.suspectSpans, ...onStage.suspectSpans];
  const seenShare = onStage.kept.length / total;
  const suspectFrames = suspectSpans.reduce((sum, span) => sum + Math.round((span.end - span.start) / step) + 1, 0);
  if (seenShare < MIN_SEEN_SHARE || (total - suspectFrames) / total < MIN_TRUSTED_SHARE) return linearPath(t0, t1, start, end);
  // 舞台坐标的「节点」：看到的点 + 两端。两端 1 秒内看得到人时从看到的第一个 / 最后一个点出发（端点偏差交给分摊）；
  // 更久看不到时用实测站位顶上、按洞补。
  const knots: Array<Knot & { seen: boolean }> = onStage.kept.map((o) => ({ t: o.t, x: o.x, y: o.y, seen: true }));
  if (knots.length === 0) return linearPath(t0, t1, start, end);
  if (followVideo && !suspectSpans.length) steadyGapEdges(knots, step, bodyUnits);
  const first = knots[0];
  if (first.t > t0 + step / 2) {
    knots.unshift(first.t - t0 <= SMOOTH_HOLE_SECONDS ? { t: t0, x: first.x, y: first.y, seen: false } : { t: t0, x: rawStart.x, y: rawStart.y, seen: false });
  }
  const lastKnot = knots[knots.length - 1];
  if (lastKnot.t < t1 - step / 2) {
    knots.push(t1 - lastKnot.t <= SMOOTH_HOLE_SECONDS ? { t: t1, x: lastKnot.x, y: lastKnot.y, seen: false } : { t: t1, x: rawEnd.x, y: rawEnd.y, seen: false });
  }
  const inSuspect = (t: number) => suspectSpans.some((span) => t >= span.start - step / 2 && t <= span.end + step / 2);
  const points: TrajectoryPoint[] = [];
  for (let k = 0; k < knots.length; k += 1) {
    const knot = knots[k];
    points.push({ t: knot.t, x: knot.x, y: knot.y, kind: knot.seen ? "seen" : "filled" });
    const next = knots[k + 1];
    if (!next) break;
    const gap = next.t - knot.t;
    if (gap <= 1.5 * step) continue;
    // E3：长洞（被挡住超过 3 秒）不再整段退直线，和 1–3 秒的洞一样缓入缓出补上，看得见的部分保留。
    const suspect = inSuspect((knot.t + next.t) / 2);
    const va = velocityAt(knots, k, 1);
    const vb = velocityAt(knots, k + 1, -1);
    for (let t = knot.t + step; t < next.t - step / 2; t += step) {
      const tt = Math.round(t * 1000) / 1000;
      let p: { x: number; y: number };
      if (!suspect && gap <= SMOOTH_HOLE_SECONDS + 1e-6) p = hermite(knot, next, va, vb, tt);
      else {
        const k2 = suspect ? (tt - knot.t) / gap : smoothstep((tt - knot.t) / gap);
        p = { x: knot.x + (next.x - knot.x) * k2, y: knot.y + (next.y - knot.y) * k2 };
      }
      points.push({ t: tt, x: p.x, y: p.y, kind: suspect ? "suspect" : "filled" });
    }
  }
  return { points, start: { x: points[0].x, y: points[0].y }, end: { x: points[points.length - 1].x, y: points[points.length - 1].y } };
}

/**
 * 把轨迹的起点 / 终点挪到新的 from / to，中间的弯保留。
 * - 给了 transforms（E2，轨迹接到队形站位）：path 是实测路线；先把前后队形的「实测 → 显示」变换按时间从 transforms.from
 *   线性插到 transforms.to、作用在每个点上，再把剩下的个人残差（from − 变换后的起点、to − 变换后的终点）沿时间线性分摊。
 *   残差任一端按实测格数（除回那一端的缩放）超过 MAX_RESIDUAL_SHIFT 时退回直线。
 * - 不给（时间线按差值再摊一次：原始站位、手动改过的站位）：偏差沿时间线性分摊（u = 0 时全给起点，u = 1 时全给终点），
 *   偏差超过 MAX_ENDPOINT_SHIFT 时退回直线；走动段沿用原来的，activePoints 按同样的差值再摊一次（按走动钟，停顿时不漂）。
 */
export function anchoredPath(
  path: TrajectoryPath,
  from: { x: number; y: number },
  to: { x: number; y: number },
  transforms?: TransitionTransforms,
): TrajectoryPath {
  const points = path.points;
  if (points.length === 0) return path;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  const span = t1 - t0;
  const out = anchorWith(path, from, to, transforms, (t) => (span > 0 ? (t - t0) / span : 0));
  if (!transforms && !out.fallback) {
    if (path.moves) out.moves = path.moves.map((m) => ({ ...m }));
    if (path.leaveAt !== undefined) out.leaveAt = path.leaveAt;
    if (path.arriveAt !== undefined) out.arriveAt = path.arriveAt;
    if (path.activePoints && path.activePoints.length >= 2) {
      const active = path.activePoints;
      const clock = moveClock(path.moves ?? [], active[0].t, active[active.length - 1].t);
      out.activePoints = anchorWith({ points: active, start: path.start, end: path.end }, from, to, undefined, clock).points;
    }
  }
  return out;
}

/** anchoredPath 的核心：变换和残差按 progress(t)（0..1）推进。 */
function anchorWith(
  path: TrajectoryPath,
  from: { x: number; y: number },
  to: { x: number; y: number },
  transforms: TransitionTransforms | undefined,
  progress: (t: number) => number,
): TrajectoryPath {
  const points = path.points;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  if (path.fallback) return linearPath(t0, t1, from, to);
  const shown = transforms
    ? points.map((point) => {
      const u = progress(point.t);
      const a = applyTransform(transforms.from, point);
      const b = applyTransform(transforms.to, point);
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    })
    : points.map((point) => ({ x: point.x, y: point.y }));
  const head = transforms ? shown[0] : path.start;
  const tail = transforms ? shown[shown.length - 1] : path.end;
  const d0 = { x: from.x - head.x, y: from.y - head.y };
  const d1 = { x: to.x - tail.x, y: to.y - tail.y };
  const tooFar = transforms
    ? Math.hypot(d0.x / transforms.from.sx, d0.y / transforms.from.sy) > MAX_RESIDUAL_SHIFT ||
      Math.hypot(d1.x / transforms.to.sx, d1.y / transforms.to.sy) > MAX_RESIDUAL_SHIFT
    : Math.hypot(d0.x, d0.y) > MAX_ENDPOINT_SHIFT || Math.hypot(d1.x, d1.y) > MAX_ENDPOINT_SHIFT;
  if (tooFar) return linearPath(t0, t1, from, to);
  const moved = points.map((point, index) => {
    if (index === 0) return { ...point, x: from.x, y: from.y };
    if (index === points.length - 1) return { ...point, x: to.x, y: to.y };
    const u = progress(point.t);
    return {
      ...point,
      x: round2(clamp100(shown[index].x + (1 - u) * d0.x + u * d1.x)),
      y: round2(clamp100(shown[index].y + (1 - u) * d0.y + u * d1.y)),
    };
  });
  return { points: moved, start: { x: from.x, y: from.y }, end: { x: to.x, y: to.y } };
}

/** 轨迹在时刻 t 的位置（相邻两点线性插值；超出范围取端点）。 */
export function samplePath(path: TrajectoryPath, t: number): { x: number; y: number } {
  const points = path.points;
  if (points.length === 0) return { x: path.start.x, y: path.start.y };
  if (t <= points[0].t) return { x: points[0].x, y: points[0].y };
  const last = points[points.length - 1];
  if (t >= last.t) return { x: last.x, y: last.y };
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

/** 轨迹的起止时刻。 */
export function pathSpan(path: TrajectoryPath): { start: number; end: number } {
  return { start: path.points[0]?.t ?? 0, end: path.points[path.points.length - 1]?.t ?? 0 };
}

/** 一段过渡里有没有可用（不是全部退回直线）的轨迹。 */
export function hasUsableTrajectory(paths: ReadonlyMap<number, TrajectoryPath> | undefined): boolean {
  if (!paths) return false;
  for (const path of paths.values()) if (!path.fallback && path.points.length >= 2) return true;
  return false;
}

/** 只在本帧实名之间补问号，防止把两侧镜像、还未入场的人或同一人的重框算进来。 */
function openingBoxes(frame: NativePoseFrameDetection, sample: OpeningSample, cast: Map<number, FormationDancer>,
  scope: ObservationScope) {
  const { dancers, estimated } = sample;
  const boxes = frame.detectionCandidates;
  if (estimated || dancers.length < 2 || dancers.length >= cast.size || !boxes ||
      Math.max(frame.rawDetectionCount ?? 0, frame.detectionCount ?? 0, boxes.length) > cast.size) return [];
  const xs = frame.persons.filter(p => dancers.some(d => d.id === p.targetDancerId)).map(p => routeGroundPointOf(p).x);
  const left = Math.min(...xs), right = Math.max(...xs);
  return observedBoxes(frame, cast, routeGroundPointOf, scope).filter(({ box, foot }) =>
    foot.x > left && foot.x < right && box.confidence >= ELIMINATION_TRACK_MIN_SCORE && box.confidence <= 1 &&
    ["left_ankle", "right_ankle"].every(name => box.keypoints?.some(k => k.name === name &&
      Number.isFinite(k.x) && Number.isFinite(k.y) && k.score >= ELIMINATION_TRACK_MIN_SCORE && k.score <= 1)) &&
    !frame.persons.some(p => p.bbox && boxIou(p.bbox, box.bbox) === 1) &&
    boxes.filter(b => b.bbox && boxIou(b.bbox, box.bbox) > .5).length === 1);
}

/** 开场只认同一份识别结果、同一批人。首卡挪过位置也从它的起点起严格照用户摆的画。 */
function openingBefore(run: VideoRun, first: Formation | undefined, frames: NativePoseFrameDetection[],
  toStage: (x: number, y: number, size: NativePoseFrameDetection["imageSize"]) => Point): TrajectoryMap["opening"] {
  const measured = run.formations?.[0];
  const span = run.segments?.[0];
  if (!first?.isAIGenerated || !measured?.isAIGenerated || measured.isManuallyEdited || !span ||
      first.formationId !== measured.formationId || span.linkedFormationId !== first.formationId ||
      !(span.startTime > 0 && span.startTime <= first.videoTime && first.videoTime <= span.endTime) ||
      first.videoTime !== measured.videoTime || first.videoTime !== span.representativeTime ||
      first.startTime !== undefined || first.endTime !== undefined || resolveRemovedSpans(run).some(s => s.start < span.startTime) ||
      !(run.sampleFps > 0) || !Number.isFinite(run.sampleFps) || first.dancers.length !== measured.dancers.length ||
      new Set(first.dancers.map(d => d.id)).size !== first.dancers.length ||
      new Set(first.dancers.map(d => d.trackId)).size !== first.dancers.length ||
      first.dancers.some(d => d.unidentified || !d.trackId ||
        !measured.dancers.some(p => !p.unidentified && p.id === d.id && p.trackId === d.trackId))) return;
  const sameSpots = (list?: FormationDancer[]) => list && first.dancers.every(d =>
    list.some(p => p.id === d.id && p.trackId === d.trackId && p.x === d.x && p.y === d.y));
  if (!first.isManuallyEdited && !sameSpots(measured.dancers) && !sameSpots(measured.rawDancers)) return;
  const step = 1 / run.sampleFps;
  // 包括首卡边缘的采样点，和视频贴号共用最近一帧。首卡开始时就停止使用这些点。
  const lead = frames.slice(0, lowerBound(frames, span.startTime + .55 * step));
  // D11a（R3c）：开场实名与补匿名框都按首卡的取点口径问 slotOccupancy.observationFor。
  const scope = observationScope(run, first, span);
  if (lead.length < 2 || lead.some((f, i) => i > 0 && f.timestamp <= lead[i - 1].timestamp)) return;
  const samples: OpeningSample[] = lead.map(f => {
    const dancers: FormationDancer[] = [];
    const boxes = f.detectionCandidates;
    const { width, height } = f.imageSize;
    if (boxes?.length && f.rawDetectionCount !== 0 && f.detectionCount !== 0 && width > 0 && height > 0) {
      for (const d of first.dancers) {
        const matches = f.persons.filter(p => p.trackId === d.trackId || p.targetDancerId === d.id);
        const p = matches[0];
        if (matches.length !== 1 || p.trackId !== d.trackId || p.targetDancerId !== d.id ||
            p.trackingState !== "tracked" || p.needsReview || p.identityConfidence !== 1 ||
            !(p.confidence >= MIN_PERSON_CONFIDENCE) || !p.bbox || !p.footPoint ||
            p.bbox.x1 < 0 || p.bbox.y1 < 0 || p.bbox.x2 > width || p.bbox.y2 > height ||
            boxes.filter(b => b.confidence >= MIN_PERSON_CONFIDENCE && b.bbox && boxIou(b.bbox, p.bbox) === 1).length !== 1 ||
            f.persons.some(q => q !== p && q.bbox && boxIou(q.bbox, p.bbox) === 1) ||
            !observationFor(scope, f, p).named) continue;
        const foot = routeGroundPointOf(p);
        const point = toStage(foot.x, foot.y, f.imageSize);
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
        dancers.push({ ...d, ...point, trackingState: p.trackingState, identityConfidence: p.identityConfidence,
          depthUncertain: foregroundOverlapOf(p, f) > OVERLAP_FOOT_THRESHOLD });
      }
    }
    return { t: f.timestamp, dancers };
  });
  const observed = samples.some((s, i) => s.t < span.startTime && samples[i + 1]?.t - s.t <= 1.5 * step &&
    s.dancers.some(d => samples[i + 1].dancers.some(p => p.id === d.id)));
  // 有连续空画面的检测记录时，不能拿未来的首卡当实测。无检测记录的旧档保留预览。
  if (!observed) {
    const before = lead.filter(f => f.timestamp < span.startTime);
    if (before.length < 2 || !before.every(f => !f.persons.length && f.rawDetectionCount === 0 &&
        f.detectionCount === 0 && f.detectionCandidates?.length === 0)) return;
  }
  const [zero, next] = lead;
  // 只在空白起始帧逐人借到紧邻的同号实框时，才给出带虚线圈的估位。
  if (zero.timestamp === 0 && zero.rawDetectionCount === 0 && zero.detectionCount === 0 &&
      zero.detectionCandidates?.length === 0 && next.timestamp < Math.min(1.5 * step, span.startTime) &&
      zero.persons.length > 0 && zero.persons.length === samples[1].dancers.length &&
      samples[1].dancers.every(d => zero.persons.some(p => p.trackingState === "tracked" && !p.needsReview &&
        p.identityConfidence === 1 && p.confidence >= MIN_PERSON_CONFIDENCE && p.trackId === d.trackId && p.targetDancerId === d.id &&
        next.persons.some(q => q.trackId === d.trackId && p.bbox && q.bbox && boxIou(p.bbox, q.bbox) === 1)))) {
    samples[0] = { t: 0, estimated: true, dancers: samples[1].dancers.map(d => ({ ...d, depthUncertain: true })) };
  }
  if (first.dancers.length === run.expectedPeople) {
    const cast = new Map(first.dancers.map(d => [d.id, d]));
    const groups = lead.map((f, i) => f.timestamp < span.startTime ? openingBoxes(f, samples[i], cast, scope) : []);
    for (const [i, f] of lead.entries()) {
      const sample = samples[i];
      for (const { box, foot } of groups[i]) {
        // 邻帧只印证有这个人。孤立的框、完全重复的观测都不算，不借编号和位置。
        if (![i - 1, i + 1].some(j => {
          const g = lead[j];
          if (!g || Math.abs(g.timestamp - f.timestamp) > 1.5 * step ||
              g.imageSize.width !== f.imageSize.width || g.imageSize.height !== f.imageSize.height) return false;
          return groups[j].some(o => boxIou(box.bbox, o.box.bbox) > .5 &&
            (o.foot.x !== foot.x || o.foot.y !== foot.y || o.box.confidence !== box.confidence));
        })) continue;
        const point = toStage(foot.x, foot.y, f.imageSize);
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y) ||
            sample.dancers.some(d => d.x === point.x && d.y === point.y)) continue;
        // 逐帧独立占位，检测分排序改变时两个问号不会连成换位动画。
        sample.dancers.push({ ...point, id: -(i * cast.size + sample.dancers.length + 1), name: "?",
          unidentified: true, depthUncertain: true, identityConfidence: 0 });
        if (sample.dancers.length === cast.size) break;
      }
    }
  }
  return { formationId: first.formationId, until: span.startTime, step, samples };
}

/**
 * 一张长卡内，排法可以没变而整队换了地方。只用同一批人的连续实框证明迁移。
 * 起末各一秒的中位点抗迈腿；至少八成沿共同方向走够一次有效位移。
 * 达标后按每人相对代表帧的实测增量回放，整排中途回摆、末尾单人前出也能保留。
 */
function travelInHold(card: Formation, frames: NativePoseFrameDetection[], step: number, body: number,
  samplesByPath: WeakMap<TrajectoryPath, TrajectoryPoint[]>,
  toStage: (x: number, y: number, size: NativePoseFrameDetection["imageSize"]) => Point, shape: boolean,
  scope: ObservationScope) {
  const cast = new Map(card.dancers.map(d => [d.id, d]));
  // D10z → D11a：取点口径由调用方按这张卡经 observationScope 取得（形状卡按段标记或卡 ID 一律严格，R4）。
  // shape 只决定门槛（需完整形状段），不决定来源口径。
  if (cast.size < (shape ? 2 : 3) || card.dancers.some(d => !d.trackId || d.unidentified || d.trackingState === "lost") ||
      step > .25 || !frames.length || frames.some((f,i) => i > 0 &&
        (f.timestamp <= frames[i-1].timestamp || f.timestamp - frames[i-1].timestamp > 1.5 * step))) return;
  const start = frames[0].timestamp;
  const end = frames[frames.length - 1].timestamp;
  const edge = shape ? Math.min(SHAPE_TRAVEL_EDGE_SECONDS, (end - start) / 4) : 1;
  const minEdge = shape ? 2 : .5 / step;
  const minNet = (shape ? SHAPE_TRAVEL_MIN_BODY : MOVE_MIN_NET_BODY) * body;
  // 人员记录确认身份和遮挡。只用核实过的本帧候选脚点，旧档里关联后的脚点可能已偏离实框。
  const observed = new Map<number, ImageObservation[]>(card.dancers.map(d => [d.id, []]));
  for (const frame of frames) {
    for (const { dancer, box, foot } of observedBoxes(frame, cast, routeGroundPointOf, scope)) {
      if (!dancer) continue;
      const person = frame.persons.find(p => p.targetDancerId === dancer.id);
      if (!person || overlapShare(person, frame.persons) > MAX_FOREGROUND_OVERLAP) continue;
      observed.get(dancer.id)?.push({ t: frame.timestamp, x: foot.x, y: foot.y, height: box.bbox.y2 - box.bbox.y1 });
    }
  }
  const paths = new Map<number, TrajectoryPath>();
  const deltas: Point[] = [];
  for (const d of card.dancers) {
    const { kept, suspectSpans } = cleanImageTrack(observed.get(d.id) ?? [], step);
    if (suspectSpans.length || kept.length < frames.length * .75 ||
        kept[0].t - start > SMOOTH_HOLE_SECONDS + 1e-6 || end - kept[kept.length - 1].t > SMOOTH_HOLE_SECONDS + 1e-6 ||
        kept.some((p,i) => i > 0 && p.t - kept[i-1].t > SMOOTH_HOLE_SECONDS + step + 1e-6)) return;
    const samples = kept.map(p => ({ t: p.t, kind: "seen" as const, ...toStage(p.x, p.y, frames[0].imageSize) }));
    const first = samples.filter(p => p.t <= start + edge + 1e-6);
    const last = samples.filter(p => p.t >= end - edge - 1e-6);
    // 某人恰在边缘被挡时不得拿两个孤立脚点证明平移。他仍计入全队人数。
    if (Math.min(first.length, last.length) >= minEdge) {
      const delta = (axis: keyof Point) => median(last.map(p => p[axis])) - median(first.map(p => p[axis]));
      deltas.push({ x: delta("x"), y: delta("y") });
    }
    const points = binomialSmoothed(medianSmoothed(samples, .6));
    const ref = points.find(p => Math.abs(p.t - card.videoTime) < 1e-6);
    if (!ref) return;
    const moved = points.map(p => ({ ...p, x: d.x + (p.x - ref.x), y: d.y + (p.y - ref.y) }));
    if (moved.some(p => !(p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100))) return;
    const held = { points: moved, start: moved[0], end: moved[moved.length - 1] };
    paths.set(d.id, held);
    samplesByPath.set(held, samples);
  }
  if (deltas.length < .8 * cast.size) return;
  const x = median(deltas.map(p => p.x)), y = median(deltas.map(p => p.y));
  const distance = Math.hypot(x, y);
  if (distance < minNet) return;
  const agree = deltas.filter(p => p.x * x + p.y * y >= minNet * distance);
  if (agree.length >= .8 * cast.size) return paths;
}

/** 末卡之后的静默片尾。原生解码完整且直到片尾至少一秒连续明确零检测时才停止预览。
 * 刚变黑时跟踪器还会短暂借用上个框，不能据此继续给片尾标识贴号。 */
function emptyEnding(run: VideoRun, last: Formation | undefined, frames: NativePoseFrameDetection[], step: number): TrajectoryMap["ending"] {
  const diag = run.nativeDiagnostics;
  const span = run.segments?.[run.segments.length - 1];
  const end = frames[frames.length - 1];
  if (!last || !span || !diag || !run.formations?.length || !end || !(step > 0 && step <= .5) ||
      span.linkedFormationId !== last.formationId || !sameCard(last, run.formations[run.formations.length - 1], span) ||
      !(span.endTime >= last.videoTime && span.endTime < end.timestamp) ||
      diag.decodedFrameCount !== frames.length || diag.attemptedFrameCount !== frames.length ||
      diag.frameExtractionFailureCount !== 0 || !Number.isFinite(diag.durationSeconds) ||
      Math.abs(diag.durationSeconds - end.timestamp) > step * 1.5 ||
      resolveRemovedSpans(run).some(s => s.end > span.endTime)) return;
  let first = frames.length;
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i], next = frames[i + 1];
    if (f.timestamp <= span.endTime || f.rawDetectionCount !== 0 || f.detectionCount !== 0 ||
        f.detectionCandidates?.length !== 0 || (next && !(next.timestamp > f.timestamp && next.timestamp - f.timestamp <= 1.5 * step))) break;
    first = i;
  }
  const at = frames[first]?.timestamp;
  if (!(end.timestamp - at >= 1 - 1e-6) || end.persons.length) return;
  return { formationId: last.formationId, from: at, until: Math.max(diag.durationSeconds, end.timestamp) };
}

/** 只挪了部分人时，核实仍站在原位的实名舞者。卡片本身、手摆的人和长卡衔接仍按手改处理。 */
function untouchedDancers(run: VideoRun, i: number, from: Formation, to: Formation): Set<number> | undefined {
  const count = run.expectedPeople;
  if (!count || !run.formations || !(run.sampleFps > 0)) return;
  const cast = new Map(from.dancers.map(d => [d.id, d.trackId]));
  if (cast.size !== count || new Set(cast.values()).size !== count) return;
  const unchanged = new Set(cast.keys());
  for (const [index, card] of [[i - 1, from], [i, to]] as const) {
    const original = run.formations[index], span = run.segments[index];
    if (!original?.isAIGenerated || original.isManuallyEdited || original.formationId !== card.formationId ||
        span?.linkedFormationId !== card.formationId || span.representativeTime !== card.videoTime ||
        original.videoTime !== card.videoTime || card.startTime !== undefined || card.endTime !== undefined ||
        card.rebuildOrigin || card.vacated || original.dancers.length !== count || card.dancers.length !== count ||
        original.rawDancers?.length !== count || card.rawDancers?.length !== count ||
        new Set(card.dancers.map(d => d.id)).size !== count) return;
    if (!card.isManuallyEdited && !sameCard(card, original, span)) return;
    for (const d of card.dancers) {
      const prev = original.dancers.find(p => p.id === d.id);
      // 两份分析可能有相同的序号、时刻和模板。逐人核对吸附前的站位，不能把另一份结果当作手改前的底稿。
      const raw = card.rawDancers.find(p => p.id === d.id);
      const source = original.rawDancers.find(p => p.id === d.id);
      if (!prev || prev.unidentified || d.unidentified || !d.trackId ||
          !raw || !source || raw.unidentified || source.unidentified || raw.x !== source.x || raw.y !== source.y ||
          raw.trackId !== d.trackId || source.trackId !== d.trackId ||
          d.trackId !== prev.trackId || cast.get(d.id) !== d.trackId) return;
      if (card.isManuallyEdited && (prev.x !== d.x || prev.y !== d.y)) unchanged.delete(d.id);
    }
  }
  return unchanged.size < count ? unchanged : undefined;
}

/** 这段是否需要画路线和提示起步。播放与轨迹接缝校验使用同一条件。 */
export const MOVE_EPSILON = 4;

export function travelOf(points: TrajectoryPoint[]): number {
  return points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0);
}

export function showsMove(from: Point, to: Point, travelled: number): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) > MOVE_EPSILON || travelled > 1.5 * MOVE_EPSILON;
}

export function withinRouteSpeed(points: TrajectoryPoint[], maxSpeed: number): boolean {
  return points.every((p, i) => !i || Math.hypot(p.x - points[i-1].x, p.y - points[i-1].y) <= maxSpeed * (p.t - points[i-1].t));
}

type HoldEntry = { hold: TrajectoryPath; route: TrajectoryPath };
type Paths = Map<number, TrajectoryPath>;

/** 编号可以沿用邻帧，位置却只能算一次实测。旧档缺少原框或来源不唯一时不推断。 */
function borrowedSourceTime(frames: NativePoseFrameDetection[], index: number, id: number) {
  const frame = frames[index];
  const p = frame.persons.find(q => q.targetDancerId === id);
  if (!p?.footPoint || !frame.detectionCandidates || frame.detectionCandidates.some(b => sameObservation(p,b)) ||
      frames[index-1]?.timestamp === frame.timestamp || frames[index+1]?.timestamp === frame.timestamp ||
      frame.persons.some(q => q !== p && q.targetDancerId === id)) return;
  let source: number | undefined;
  for (const sign of [-1,1]) {
    for (let j = index + sign; frames[j]; j += sign) {
      const other = frames[j];
      if (Math.abs(other.timestamp-frame.timestamp) > NEIGHBOUR_SECONDS + 1e-9) break;
      for (const b of other.detectionCandidates ?? []) {
        if (!sameObservation(b,p)) continue;
        if (source !== undefined) return;
        const owners = other.persons.filter(q => sameObservation(q,b));
        const q = owners[0];
        if (owners.length !== 1 || !q.footPoint || q.targetDancerId !== id || q.trackId !== p.trackId ||
            q.footPoint.x !== p.footPoint.x || q.footPoint.y !== p.footPoint.y) return;
        source = other.timestamp;
      }
    }
  }
  return source;
}

// 接缝、同行者和走动时钟确定后才标注。仅更新新建的播放采样，保留原观测和编号。
function markBorrowedPositions(frames: NativePoseFrameDetection[], paths: Paths) {
  for (const [id,path] of paths) {
    if (!path.videoClock || !path.points.length) continue;
    let i = lowerBound(frames,path.points[0].t);
    for (const p of path.points) {
      if (p.kind !== "seen") continue;
      while (i < frames.length && frames[i].timestamp < p.t) i++;
      if (frames[i]?.timestamp === p.t && borrowedSourceTime(frames,i,id) !== undefined) p.kind = "filled";
    }
  }
}

type DirectPosition = { person: NativePosePerson; height: number; hip: number; foot: number; imageHip: number; imageFoot: number };
type DepartureFrame = { frame: NativePoseFrameDetection; t: number; direct: Map<number,DirectPosition> };
type DepartureRoute = { id: number; path: TrajectoryPath; raw: TrajectoryPoint[] };

// 起点被遮住时，净化序列的首个 seen 可能只是提前复用露出后的框。
// 仅在露出后直到接缝结束一直有独占原框，且脚、髋与净化点一致支持离开时，
// 才把横向接缝收至首个实测。之前的帧仍按估位显示，不改走动时钟。
function rejoinAfterGap(
  { id,path,raw }: DepartureRoute, rows: DepartureFrame[], step: number, body: number,
): TrajectoryPath | undefined {
  const start = path.points[0], until = start.t + ACTIVE_SMOOTH_SECONDS;
  const window = rows.filter(r => r.t <= until + 1e-6);
  const at = window.findIndex(r => r.direct.has(id));
  if (at <= 0 || window.length-at < 3 || until-window[window.length-1].t > 1.5*step) return;
  const first = window[at], source = first.direct.get(id)!.person;
  let absent = false;
  let borrowed = false;
  for (const {frame,t} of window.slice(0,at)) {
    const people = frame.persons.filter(p => p.targetDancerId === id || p.trackId === source.trackId);
    if (!people.length && !borrowed) { absent = true; continue; }
    const p = people[0];
    if (people.length !== 1 || p.targetDancerId !== id || p.trackId !== source.trackId ||
        p.needsReview || p.trackingState !== "tracked" || p.identityConfidence !== 1 ||
        first.t-t > NEIGHBOUR_SECONDS+1e-9 || !sameObservation(p,source) ||
        !frame.detectionCandidates || frame.detectionCandidates.some(b => sameObservation(b,source))) return;
    borrowed = true;
  }
  if (!absent) return;
  const j = raw.findIndex(p => p.t === first.t);
  if (j < 1) return;
  // 重复使用同一张未来框会改变对称滤波的边界。首点不要越过当帧髋、脚共同限定的范围。
  const { foot,hip } = first.direct.get(id)!;
  const entry = Math.max(Math.min(foot,hip),Math.min(raw[j].x,Math.max(foot,hip)));
  const sign = Math.sign(entry-start.x);
  let excursion = false, feet = 0, hips = 0;
  for (const [i,row] of window.slice(at).entries()) {
    const direct = row.direct.get(id), p = raw[j+i], old = path.points[j+i];
    const previous = window[at+i-1], dt = row.t-previous.t;
    if (!direct || !p || p.t !== row.t || p.kind !== "seen" || dt > 1.5*step) return;
    // 看净化之前的髋中点。单帧换错人可能已经被中位滤波抹平。
    const prior = previous.direct.get(id);
    if (prior && Math.abs(prior.imageHip-direct.imageHip) >
        MAX_SPEED_BODY_PER_SECOND * Math.min(prior.height,direct.height) * dt) return;
    const x = i ? p.x : entry;
    const near = Math.min(...[x,direct.foot,direct.hip].map(v => sign*(v-start.x)));
    if (!(near > 0) || (!i && near - sign*(old.x-start.x) <= JUMP_SLACK_BODY*body)) return;
    if (near >= MOVE_MIN_NET_BODY*body) excursion = true;
    feet += Math.abs(old.x-direct.foot) - Math.abs(x-direct.foot);
    hips += Math.abs(old.x-direct.hip) - Math.abs(x-direct.hip);
  }
  if (!excursion || !(feet > 0 && hips > 0)) return;
  const points = path.points.map((p,i): TrajectoryPoint => {
    if (!i || p.t >= until-1e-6) return p;
    const w = smoothstep(Math.max(0,(first.t-p.t)/(first.t-start.t)));
    const x = i <= j ? entry : raw[i].x;
    return {...p,x:x*(1-w)+start.x*w,kind:p.t < first.t ? "filled" : p.kind};
  });
  const peak = (ps: TrajectoryPoint[]) => ps.reduce((max,_,i) => i ? Math.max(max,speedAt(ps,i)) : max,0);
  if (!(peak(points) <= Math.min(MAX_SPEED_BODY_PER_SECOND*body,peak(path.points)))) return;
  return {...path,points,activePoints:points};
}

// 回到原框不能制造一次新的穿越。地面与画面各自对照，防止前后排的透视差被当作换边。
function keepsPassingOrder(
  paths: Paths, id: number, next: TrajectoryPath, rows: DepartureFrame[], ground: GroundPlane | null,
) {
  const path = paths.get(id)!, start = path.points[0].t, end = path.points[path.points.length-1].t;
  const until = start + ACTIVE_SMOOTH_SECONDS;
  const image = ({x,y}: Point) => {
    if (!ground) return x;
    const depth = ground.middleDepth+(50-y)/ground.unitsPerBody;
    return depth > 0 ? (x-50)/depth : NaN;
  };
  const horizontal = [(p: Point) => p.x,image];
  const times = (p: TrajectoryPath) => p.points.filter(q => q.t < until).map(q => q.t);
  for (const [otherId,other] of paths) {
    if (otherId === id) continue;
    if (!other.videoClock) {
      // 无独立时钟时以可达区间为界。两层平滑各自的最大导数为 1.5。
      const busy = transitionActiveSpans(paths,start,end).reduce((s,v) => s + v.end-v.start,0);
      const span = other.estimate?.points ?? other.activePoints;
      const a = other.start, b = other.end;
      if (next.points.some((p,i) => {
        const old = path.points[i];
        if (p.x === old.x) return false;
        const limit = Math.min(1,1.5*1.5*(p.t-start)/busy);
        // 正深度直线的画面投影也在两个端点之间。前排即使原地不动也须检查两种横序。
        const range = span ?? [a,{x:a.x+(b.x-a.x)*limit,y:a.y+(b.y-a.y)*limit}];
        return horizontal.some(x => {
          const lo = Math.min(x(old),x(p)), hi = Math.max(x(old),x(p));
          return !range.every(q => x(q) < lo) && !range.every(q => x(q) > hi);
        });
      })) return false;
      continue;
    }
    const knots = [...new Set([...times(path),...times(other),until])].sort((a,b) => a-b);
    const order = (p: TrajectoryPath, x: (q: Point) => number) => {
      const changes: number[] = [];
      for (const t of knots) {
        const sign = Math.sign(x(samplePath(p,t))-x(samplePath(other,t)));
        if (sign && sign !== changes[changes.length-1]) changes.push(sign);
      }
      return changes.join();
    };
    for (const x of horizontal) if (order(path,x) !== order(next,x)) return false;
    for (const {t,direct} of rows) {
      const a = direct.get(id), b = direct.get(otherId);
      if (t >= until || !a || !b) continue;
      const peer = samplePath(other,t), old = samplePath(path,t), now = samplePath(next,t);
      const worse = (before: number, after: number, measured: number) => before*measured >= 0 && after*measured < 0;
      if ([a.hip-b.hip,a.foot-b.foot].some(d => worse(old.x-peer.x,now.x-peer.x,d)) ||
          [a.imageHip-b.imageHip,a.imageFoot-b.imageFoot].some(d => worse(image(old)-image(peer),image(now)-image(peer),d))) return false;
    }
  }
  return true;
}

// 卡片按模板拉开间距后，首秒混合可能把已经交换左右的两人又拉回旧序。
// 先算好原走动时钟，不能把接缝当成额外的走动。
function followEarlyMotion(
  paths: Paths, measured: Map<TrajectoryPoint[], TrajectoryPoint[]>, frames: NativePoseFrameDetection[],
  cast: Map<number, FormationDancer>, t0: number, step: number, body: number, ground: GroundPlane | null,
  canRejoin: (id: number) => boolean,
  toStage: (x: number, y: number, size: { width: number; height: number }) => Point,
  scope: ObservationScope,
) {
  const maxSpeed = MAX_SPEED_BODY_PER_SECOND * body;
  const until = t0 + ACTIVE_SMOOTH_SECONDS;
  const routes = [...paths].flatMap(([id,path]) => {
    const raw = measured.get(path.points);
    if (!raw || !path.videoClock || path.activePoints !== path.points || path.estimatedPosition ||
        path.points.some(p => p.kind === "suspect")) return [];
    const samples = new Map<number, { x: number; shown: number }>();
    for (const [i,p] of raw.entries()) {
      if (p.t > until + 3*step) break;
      if (p.kind === "seen" && p.t === path.points[i].t) samples.set(p.t,{x:p.x,shown:path.points[i].x});
    }
    return [{id,path,raw,samples}];
  });
  if (!routes.length) return;
  const rows = frames.filter(f => f.timestamp >= t0 && f.timestamp <= until + 3*step).map(frame => {
    const xs = new Map<number,number>(), direct = new Map<number,DirectPosition>();
    for (const {dancer,foot} of observedBoxes(frame,cast,routeGroundPointOf,scope)) {
      if (!dancer) continue;
      const person = frame.persons.find(p => p.targetDancerId === dancer.id);
      if (!person) continue;
      const pt = routeGroundPointOf(person);
      if (pt.x !== foot.x || pt.y !== foot.y) continue;
      const x = toStage(pt.x,pt.y,frame.imageSize).x;
      xs.set(dancer.id,x);
      const pose = measuredBody(person);
      if (!pose) continue;
      const imageHip = pose.x;
      direct.set(dancer.id,{person,height:pose.height,hip:toStage(imageHip,pt.y,frame.imageSize).x,
        foot:x,imageHip,imageFoot:pt.x});
    }
    return {frame,t:frame.timestamp,xs,direct};
  });
  if (rows.some((r,i) => i && r.t <= rows[i-1].t)) return;
  type Route = typeof routes[number];
  const pairs: { a: Route; b: Route; at: number }[] = [];
  for (const [i,a] of routes.entries()) for (const b of routes.slice(i+1)) {
    const sign = Math.sign(a.path.start.x-b.path.start.x);
    if (!sign) continue;
    const order = rows.map(({t,xs}) => {
      const u = a.samples.get(t), v = b.samples.get(t), x = xs.get(a.id), y = xs.get(b.id);
      if (!u || !v || x === undefined || y === undefined) return;
      return { raw: sign*(x-y), clean: sign*(u.x-v.x), shown: sign*(u.shown-v.shown) };
    });
    // 上一帧须能直接看到旧序。清洗若提前一帧交叉，再向前一帧核实双重旧序。
    const near = (j: number) => j > 0 && rows[j].t-rows[j-1].t <= 1.5*step;
    const agreed = (j: number, side: 1 | -1) => {
      const p = order[j];
      return p && side * p.raw > 0 && side * p.clean > 0;
    };
    for (let j=1; j+2<rows.length && rows[j].t<until; j++) {
      const prev = order[j-1], now = order[j];
      if (!prev || prev.raw <= 0 || !now || now.shown <= 0 ||
          !(agreed(j-1,1) || (near(j-1) && agreed(j-2,1)))) continue;
      if (![j,j+1,j+2].every(k => near(k) && agreed(k,-1))) continue;
      pairs.push({a,b,at:rows[j].t});
      break;
    }
  }
  const proposals: Paths = new Map();
  const partner = new Map<number, number>();
  for (const {a,b,at} of pairs) {
    // 同时与多人交叉，缩短一对的接缝可能破坏另一对的先后关系。
    if (pairs.some(p => (p.a !== a || p.b !== b) && (p.a === a || p.b === a || p.a === b || p.b === b))) continue;
    const adjust = ({path,raw}: Route): TrajectoryPath => {
      const points = path.points.map((p,i) => {
        if (!i || p.t >= until) return p;
        const w = smoothstep(Math.max(0, (at-p.t)/(at-t0)));
        return {...p, x: raw[i].x*(1-w) + path.start.x*w};
      });
      return {...path, points, activePoints: points};
    };
    const left = adjust(a), right = adjust(b);
    if (!withinRouteSpeed(left.points,maxSpeed) || !withinRouteSpeed(right.points,maxSpeed)) continue;
    // 净化可能比原框提前过线，缩短后也必须保留换边前的旧序。
    const sign = Math.sign(left.start.x - right.start.x);
    if (rows.some(({t}) => t < at && sign*(samplePath(left,t).x - samplePath(right,t).x) <= 0)) continue;
    proposals.set(a.id,left);
    proposals.set(b.id,right);
    partner.set(a.id,b.id);
    partner.set(b.id,a.id);
  }
  applyIndependentPasses(paths, proposals, partner, until);
  if (proposals.size) return;
  const recovered = routes.flatMap(route => {
    if (!canRejoin(route.id)) return [];
    const path = rejoinAfterGap(route,rows,step,body);
    return path ? [{id:route.id,path}] : [];
  });
  // 同段多条路线同时补位时，不能互相替对方证明顺序。
  if (recovered.length !== 1) return;
  const {id,path} = recovered[0];
  if (keepsPassingOrder(paths,id,path,rows,ground)) paths.set(id,path);
}

function applyIndependentPasses(paths: Paths, proposals: Paths, partner: Map<number, number>, until: number) {
  // 第三人可能与当事人同向并行。按所有原路线和候选路线核对，不能新增穿越。
  // 没有视频时钟的邻人只知道范围，无法证明不相交就放弃这对调整。
  const knots = (p: TrajectoryPath) => {
    const times: number[] = [];
    for (const sample of p.points) {
      if (sample.t >= until) break;
      times.push(sample.t);
    }
    return times;
  };
  const blocked = new Set<number>();
  for (const [id,next] of proposals) {
    const path = paths.get(id)!;
    const own = knots(next);
    for (const [otherId,other] of paths) {
      if (otherId === id || otherId === partner.get(id)) continue;
      const alt = proposals.get(otherId) ?? other;
      const range = other.videoClock ? [] :
        [other.start,other.end,...(other.estimate?.points ?? other.activePoints ?? [])].map(p => p.x);
      const lo = Math.min(...range), hi = Math.max(...range);
      // 两条分段线性的轨迹可能使用不同的补点时刻，两边节点都要验。
      const times = other.videoClock ? new Set([...own,...knots(other)]) : new Set(own);
      if ([...times].some(t => {
        const old = samplePath(path,t).x, x = samplePath(next,t).x;
        if (x === old) return false;
        if (!other.videoClock) return Math.min(x,old) <= hi && Math.max(x,old) >= lo;
        const before = samplePath(other,t).x;
        return (old-before)*(x-before) <= 0 || (old-before)*(x-samplePath(alt,t).x) <= 0;
      })) {
        blocked.add(id);
        blocked.add(partner.get(id)!);
        break;
      }
    }
  }
  for (const [id,next] of proposals) if (!blocked.has(id)) paths.set(id,next);
}

/** 只许去掉原位和同帧实测共同证实的模板扩宽。保留模板中心与顺序，
 * 避免把某个人脚点的固定误差扩散到整张卡。 */
function rowScale(card: Formation, original: Formation, holds: Paths, samples: WeakMap<TrajectoryPath, TrajectoryPoint[]>,
  identity: VideoRun["identity"]) {
  const row = [...card.dancers].sort((a, b) => a.x - b.x);
  const n = row.length;
  // 仅编号待确认时，所有站位仍须逐个通过底卡和实测校验。保留提醒，不把改号当成行宽变化。
  const reason = card.reviewReasons?.length === 1 ? card.reviewReasons[0] : undefined;
  const numbersOnly = !original.needsReview && reason?.kind === "renumbered" && reason.updated &&
    reason.before && reason.before.swaps < (identity?.corrections?.length ?? 0) && identity?.numberingBasis;
  if ((card.needsReview && !numbersOnly) || card.shape !== "row" || card.shapeRows?.length !== 1 || card.shapeRows[0] !== n ||
      original.shape !== card.shape || card.rawDancers?.length !== n || original.rawDancers?.length !== n) return;
  const raw: FormationDancer[] = [];
  const edges: TrajectoryPoint[][] = [];
  for (const [i, d] of row.entries()) {
    const p = card.rawDancers.find(q => q.id === d.id), source = original.rawDancers.find(q => q.id === d.id);
    const slot = original.dancers.find(q => q.id === d.id);
    if (!p || !source || !slot || p.x !== source.x || p.y !== source.y || slot.x !== d.x || slot.y !== d.y ||
        [d, p, source, slot].some(q => q.unidentified || q.trackId !== d.trackId ||
          q.trackingState !== "tracked" || q.identityConfidence !== 1) ||
        (i && !(row[i-1].x < d.x && raw[i-1].x < p.x))) return;
    raw.push(p);
    if (i === 0 || i === n - 1) {
      const points = samples.get(holds.get(d.id)!);
      if (!points) return;
      edges.push(points);
    }
  }
  const width = row[n-1].x - row[0].x;
  const left = new Map(edges[0].map(p => [p.t, p.x]));
  let observed: number | undefined;
  for (const p of edges[1]) {
    const x = left.get(p.t);
    if (x === undefined) continue;
    // 队伍中途真的展开过，不能把宽度差全算给模板。
    if (!(p.x > x && p.x - x < width)) return;
    if (Math.abs(p.t - card.videoTime) < 1e-6) observed = p.x - x;
  }
  if (!observed) return;
  const target = Math.max(observed, raw[n-1].x - raw[0].x);
  if (width - target <= 2 * SHORT_TRANSITION_MIN_SHOWN_SHIFT) return;
  return { row, center: (row[0].x + row[n-1].x) / 2, factor: target / width };
}

// 入口只换最后一秒的横坐标。若单步突然加速，先让相邻两点分担相同的偏移量，
// 这样该步速度回到原值。邻段仍然过快则放弃整组，不挪端点，不重算起步和到位时间。
function rowArrival(path: TrajectoryPath, observed: TrajectoryPoint[], start: number, step: number, limit: number) {
  const previous = path.estimate?.points ?? path.activePoints;
  const [a, b] = observed.slice(-2);
  if (!previous || previous.length !== observed.length || a?.kind !== "seen" || b?.kind !== "seen" ||
      b.t !== start || b.t - a.t > 1.5 * step || previous.some((p, i) => p.t !== observed[i].t ||
        (!path.estimate && p.kind !== observed[i].kind) ||
        (p.t <= start - ACTIVE_SMOOTH_SECONDS && p.x !== observed[i].x))) return;
  const points = previous.map((p, i) => ({ ...p, x: observed[i].x }));
  const over = (p: TrajectoryPoint, i: number) => i > 0 && p.t >= start - ACTIVE_SMOOTH_SECONDS &&
    speedAt(points, i) > limit + 1e-6;
  for (let i = 1; i < points.length; i++) {
    if (!over(points[i], i)) continue;
    if (i === points.length - 1 || points[i-1].t <= start - ACTIVE_SMOOTH_SECONDS) return;
    const offset = (points[i].x - previous[i].x + points[i-1].x - previous[i-1].x) / 2;
    for (const j of [i-1, i]) points[j].x = previous[j].x + offset;
  }
  const end = { ...path.end, x: b.x };
  if (points.some((p, i) => !(p.x >= 0 && p.x <= 100) || over(p, i)) ||
      showsMove(path.start, path.end, travelOf(previous)) !== showsMove(path.start, end, travelOf(points))) return;
  if (!path.estimate) return { ...path, end, points, activePoints: points };
  // 旧估位若已因超速退回直线，不能靠改末秒让播放器重新启用更早的曲线。
  if (!withinRouteSpeed(previous, path.estimate.maxSpeed) || !withinRouteSpeed(points, path.estimate.maxSpeed)) return;
  return { ...path, end, points: [path.points[0], { ...path.points[1], x: b.x }],
    estimate: { ...path.estimate, points: points.map(p => ({ ...p, weight: 1 })) } };
}

function speedAt(points: TrajectoryPoint[], i: number) {
  const a = points[i-1], b = points[i];
  return Math.hypot(b.x-a.x, b.y-a.y) / (b.t-a.t);
}

/** 两边的路线和时钟都已经选定。只对有完整出入口的单排整体接续，不改其他人的时钟和纵深。 */
function followRow(run: VideoRun, i: number, ordered: Formation[], out: TrajectoryMap,
  entries: Map<number, HoldEntry>, exits: WeakSet<TrajectoryPath>, samples: WeakMap<TrajectoryPath, TrajectoryPoint[]>,
  step: number, speed: number) {
  const card = ordered[i], before = ordered[i-1], after = ordered[i+1], n = card.dancers.length;
  const span = run.segments[i], prev = run.segments[i-1];
  if (!before || !after || !span || !prev || !run.formations || n !== run.expectedPeople || entries.size !== n ||
      out.holds?.has(before.formationId) || out.holds?.has(after.formationId)) return;
  const start = span.startTime, ref = card.videoTime;
  if (card.dancers.some(d => !routeOwner(run.identity,n,d.id,start-ACTIVE_SMOOTH_SECONDS,span.endTime))) return;
  for (const j of [i-1,i,i+1]) {
    const f = ordered[j], s = run.segments[j];
    if (!s || s.linkedFormationId !== f.formationId || f.vacated || f.rebuildOrigin || !sameCard(f, run.formations[j], s) ||
        f.dancers.length !== n || f.dancers.some(d => d.unidentified || !d.trackId ||
          !card.dancers.some(q => q.id === d.id && q.trackId === d.trackId))) return;
  }
  const holds = out.holds?.get(card.formationId);
  const incoming = out.get(transitionKey(before.formationId,card.formationId));
  const outgoing = out.get(transitionKey(card.formationId,after.formationId));
  if (!holds || !incoming || !outgoing || holds.size !== n || incoming.size !== n || outgoing.size !== n) return;
  const scale = rowScale(card, run.formations[i], holds, samples, run.identity);
  if (!scale) return;
  const spans = transitionActiveSpans(incoming, prev.endTime, start);
  let peak = 0;
  for (const { id } of scale.row) {
    const p = incoming.get(id), h = holds.get(id), z = outgoing.get(id), entry = entries.get(id);
    if (!p || !h || !entry?.route.videoClock || !entry.route.activePoints || !z?.videoClock || !exits.has(h) ||
        z.start.x !== h.end.x || z.start.y !== h.end.y || !(h.points[h.points.length-1].t > ref)) return;
    const points = p.estimate?.points ?? p.activePoints;
    if (!points || (!p.videoClock && !p.estimate) || (p.estimate && (spans.length !== 1 ||
        spans[0].start !== prev.endTime || spans[0].end !== start || p.estimate.points.some(q => q.weight !== 1)))) return;
    for (const list of [points, h.points]) for (let k = 1; k < list.length; k++) {
      if (list[k].t >= start - ACTIVE_SMOOTH_SECONDS) peak = Math.max(peak, speedAt(list, k));
    }
  }
  const limit = Math.min(speed, peak);
  const routes: Paths = new Map(), shifted: Paths = new Map(), times = new Set<number>();
  for (const d of scale.row) {
    const h = holds.get(d.id)!, entry = entries.get(d.id)!;
    const route = rowArrival(incoming.get(d.id)!, entry.route.activePoints!, start, step, limit);
    if (!route || route.end.x !== entry.hold.start.x || h.points[0].t !== start) return;
    const last = h.points[h.points.length-1].t;
    const delta = (d.x - scale.center) * (scale.factor - 1);
    const points = h.points.map(p => {
      times.add(p.t);
      if (p.t === start) return { ...p, x: route.end.x };
      if (p.t === last) return p;
      const a = smoothstep(Math.min(1, (p.t-start)/(ref-start)));
      const b = smoothstep(Math.min(1, (last-p.t)/Math.min(ACTIVE_SMOOTH_SECONDS, last-ref)));
      return { ...p, x: p.x + (1-a)*(route.end.x-h.start.x) + a*b*delta };
    });
    if (points.some((p, j) => !(p.x >= 0 && p.x <= 100) || (j && speedAt(points,j) > limit + 1e-6))) return;
    shifted.set(d.id, { ...h, start: points[0], points });
    routes.set(d.id, route);
  }
  // 分段线性轨迹只需比较双方采样时刻的并集。
  for (const t of times) {
    const xs = scale.row.map(d => samplePath(shifted.get(d.id)!,t).x);
    if (xs.some((x,j) => j && x <= xs[j-1]) || xs[n-1]-xs[0] >= scale.row[n-1].x-scale.row[0].x) return;
  }
  const next = transitionActiveSpans(routes,prev.endTime,start);
  if (next.length !== spans.length || next.some((s,j) => s.start !== spans[j].start || s.end !== spans[j].end)) return;
  for (const [id, path] of routes) {
    incoming.set(id, path);
    holds.set(id, shifted.get(id)!);
  }
}



/**
 * 全曲的真实轨迹：formations 按时间排序，相邻两个都有识别出来的站定段（站定段包含队形时刻，与时间线同一规则）才算。
 * 手工项目（没有逐帧数据或站定段）返回空表，时间线照旧直线。
 */
export function buildTrajectories(
  run: VideoRun,
  formations: Formation[],
  calibration: StageCalibration | null,
  options: BuildTrajectoriesOptions = {},
): TrajectoryMap {
  const out: TrajectoryMap = new Map();
  const frames = Array.isArray(run.frames) ? [...run.frames].sort((a, b) => a.timestamp - b.timestamp) : [];
  if (frames.length < 2 || !formations.length || (formations.length < 2 && !options.followVideo)) return out;
  const step = 1 / (run.sampleFps > 0 ? run.sampleFps : 10);
  const spans = new Map((run.segments ?? []).map((segment) => [segment.linkedFormationId, segment]));
  const sorted = formations.filter((formation) => Number.isFinite(formation.videoTime)).sort((a, b) => a.videoTime - b.videoTime);
  const ground = options.ground !== undefined ? options.ground
    : calibration?.calibrated ? null : estimateGroundPlane(frames);
  const ordered = options.followVideo && ground?.source==="fitted" && !calibration?.calibrated && run.identity?.corrections?.length
    ? sorted.map((card,i)=>measuredCard(run,card,run.formations?.length===sorted.length ? i :
        run.formations?.findIndex(f=>f.formationId===card.formationId)??-1)) : sorted;
  const toStage = (x: number, y: number, size: { width: number; height: number }) => {
    const p = ground ? groundToStage(ground, x, y, size.height) : videoToStagePoint(x, y, size.width, size.height, calibration);
    return { x: clamp100(p.x), y: clamp100(p.y) };
  };
  const imageSize = frames[0].imageSize;
  if (options.followVideo) {
    const opening = openingBefore(run, ordered[0], frames, toStage);
    if (opening) out.opening = opening;
    const ending = emptyEnding(run, ordered[ordered.length - 1], frames, step);
    if (ending) out.ending = ending;
  }
  // 局部编辑时先算完整的编辑器路线。相邻长卡自己可能还在走，接点要取
  // 这一刻真实显示的位置，不能拿代表画面或模板当成它的进出端点。
  const removedSpans = resolveRemovedSpans(run);
  const local=options.followVideo && ground?.source==="fitted" && !calibration?.calibrated &&
    (removedSpans.length || ordered.some((f,i)=>f.startTime!=null || f.endTime!=null ||
      f.isManuallyEdited || run.formations?.[i]?.isManuallyEdited));
  const later=local ? new Array<()=>void>() : undefined;
  const bodyUnits = ground?.unitsPerBody && ground.unitsPerBody > 0 ? ground.unitsPerBody : STAGE_BODY_UNITS;
  let videoEvidence:StepEvidence|undefined;
  const measure=()=>{
    if (!options.followVideo || !ground || calibration?.calibrated) return;
    const motion=videoMotion(run,ordered,ground,{
      speed:MAX_SPEED_BODY_PER_SECOND,jump:JUMP_SPEED_BODY_PER_SECOND,minShare:MIN_TRUSTED_SHARE,
      gap:SHORT_TRANSITION_SECONDS,padding:SMOOTH_HOLE_SECONDS,near:SHORT_TRANSITION_MOVE_BODY,foot:routeGroundPointOf,
      pause:MIN_PAUSE_SECONDS,spread:SHORT_TRANSITION_STAND_SPREAD_BODY,
    },out.opening,options.useRaw,(id,time,d)=>{
      const path=out.holds?.get(id)?.get(d.id);
      return path ? {...d,...samplePath(path,time)} : d;
    });
    if (!motion) return;
    out.motion=motion;
    if (run.expectedPeople) videoEvidence={
      motion, frames, fps:run.sampleFps, count:run.expectedPeople, foot:routeGroundPointOf,
      spread:SHORT_TRANSITION_STAND_SPREAD_BODY, pause:MIN_PAUSE_SECONDS, duration:SHORT_TRANSITION_STAND_SECONDS,
    };
  };
  if (!later) measure();
  if (options.followVideo && run.formations?.length) {
    for (const card of ordered) {
      const lost = card.dancers.filter(d => d.trackingState === "lost" && d.trackId && !d.unidentified);
      const span = spans.get(card.formationId);
      if (!lost.length || !span || !card.needsReview ||
          !sameCard(card,run.formations.find(f => f.formationId === card.formationId),span)) continue;
      const { proposals } = continuityView(run);
      if (!proposals.size) break;
      const samples = frames.slice(lowerBound(frames,span.startTime),lowerBound(frames,span.endTime+1e-6)).map(frame => {
        const ids: number[] = [];
        for (const box of frame.detectionCandidates ?? []) {
          const hint = proposals.get(box);
          if (!hint) continue;
          const dancer = lost.find(d => d.id === hint.targetDancerId && d.trackId === hint.trackId);
          if (!dancer) continue;
          const raw = card.rawDancers?.find(d => d.id === dancer.id && d.trackId === dancer.trackId) ?? dancer;
          const left = box.keypoints.find(p => p.name === "left_hip"), right = box.keypoints.find(p => p.name === "right_hip");
          if (!left || !right) continue;
          const pos = toStage((left.x+right.x)/2,groundPointOf(box).y,frame.imageSize);
          if (Math.hypot(raw.x-pos.x, raw.y-pos.y) <= SHORT_TRANSITION_STAND_NEAR_BODY*bodyUnits) ids.push(dancer.id);
        }
        return { t: frame.timestamp, ids };
      });
      // 孤立一帧的相合不证明在原处，窗口边缘也不往外借。
      const supported = samples.map(({t,ids},i) => ({ t, ids: ids.filter(id =>
        [i-1,i+1].every(j => samples[j]?.ids.includes(id) && Math.abs(t-samples[j].t) <= step*1.5)) }));
      if (supported.some(s => s.ids.length)) (out.heldHints ??= new Map()).set(card.formationId,{ step, samples: supported });
    }
  }
  const useRaw = options.useRaw === true;
  const holdOf = (formation: Formation) => {
    const span = spans.get(formation.formationId);
    return span && Number.isFinite(span.startTime) && Number.isFinite(span.endTime) &&
      span.startTime <= formation.videoTime + 1e-6 && span.endTime >= formation.videoTime - 1e-6 ? span : null;
  };
  // E2：每个队形一份「实测站位」（站定段里脚点舞台坐标的中位数，和走位线同一套坐标）和「实测 → 显示」变换，前后两段过渡共用。
  type HoldPoint = Point & { reliable: boolean };
  const measuredCache = new Map<string, Map<number, HoldPoint>>();
  const samplesByPath = new WeakMap<TrajectoryPath, TrajectoryPoint[]>();
  const rowEntries = new Map<number, Map<number, HoldEntry>>();
  const exits = new WeakSet<TrajectoryPath>();
  // 走入长卡后逐渐接回代表帧的原位。走出仍只在末尾一秒解除模板间距，两边不互相覆盖。
  const joinHold = (held: TrajectoryPath, card: Formation, side: "entry" | "exit") => {
    const samples = samplesByPath.get(held);
    if (!samples) return;
    const points = held.points;
    const edge = points[side === "entry" ? 0 : points.length - 1].t;
    const span = side === "entry" ? card.videoTime - edge : Math.min(ACTIVE_SMOOTH_SECONDS, edge - card.videoTime);
    if (span < ACTIVE_SMOOTH_SECONDS / 2) return;
    const joined = points.map((p, i) => {
      const k = smoothstep(Math.max(0, 1 - Math.abs(edge - p.t) / span));
      if (!k) return p;
      return { ...p, x: p.x + k * (samples[i].x - p.x), y: p.y + k * (samples[i].y - p.y) };
    });
    if (!withinRouteSpeed(joined, MAX_SPEED_BODY_PER_SECOND * bodyUnits)) return;
    const path = { points: joined, start: joined[0], end: joined[joined.length - 1] };
    samplesByPath.set(path, samples);
    return path;
  };
  if (options.followVideo && !useRaw && run.formations && step > 0) {
    for (const [i, card] of ordered.entries()) {
      const span = holdOf(card);
      // 点选形状标记升出的卡（D10o R4）：1 秒以上、两人以上就看卡内整体平移。
      const shape = span?.holdSource === "shape";
      if (!span || span.endTime - span.startTime < (shape ? 1 : SHORT_TRANSITION_SECONDS) ||
          !sameCard(card, run.formations[i], span) ||
          removedSpans.some(s => s.start < span.endTime && s.end > span.startTime)) continue;
      // 仅当同一段明确列出边界采样时，才容许它与取整后的时间相差不足半帧。
      const times = span.sourceFrameTimestamps;
      const first = times?.[0] ?? span.startTime, last = times?.[times.length-1] ?? span.endTime;
      const lo = first < span.startTime && span.startTime-first < step/2 ? first : span.startTime;
      const hi = last > span.endTime && last-span.endTime < step/2 ? last : span.endTime;
      const window = frames.slice(lowerBound(frames, lo - 1e-6), lowerBound(frames, hi + 1e-6));
      // 两端只认最近半个采样间隔内的实帧。缺一帧时不能因毫秒抖动把下一帧当成端点。
      if (!window.length || window[0].timestamp - span.startTime > step / 2 + 1e-6 ||
          span.endTime - window[window.length - 1].timestamp > step / 2 + 1e-6) continue;
      const paths = travelInHold(card, window, step, bodyUnits, samplesByPath, toStage, shape, observationScope(run, card, span));
      if (paths) (out.holds ??= new Map()).set(card.formationId, paths);
    }
  }
  const measuredOf = (formation: Formation): Map<number, HoldPoint> => {
    const hit = measuredCache.get(formation.formationId);
    if (hit) return hit;
    const measured = new Map<number, HoldPoint>();
    const hold = holdOf(formation);
    if (hold) {
      const window = frames.slice(lowerBound(frames, hold.startTime - 1e-6), lowerBound(frames, hold.endTime + 1e-6));
      const need = Math.max(FIT_MIN_FRAMES, FIT_MIN_SEEN_SHARE * window.length);
      for (const dancer of formation.dancers) {
        if (dancer.unidentified) continue;
        const seen = observationsOf(window, dancer.id, hold.startTime, hold.endTime, observationScope(run, formation, hold)).map((o) => toStage(o.x, o.y, imageSize));
        if (seen.length >= need) measured.set(dancer.id, {
          x: median(seen.map((p) => p.x)), y: median(seen.map((p) => p.y)),
          reliable: !!options.followVideo && reliableIdentity(window, dancer.id),
        });
      }
    }
    measuredCache.set(formation.formationId, measured);
    return measured;
  };
  const transformCache = new Map<string, StageTransform>();
  const transformOf = (formation: Formation): StageTransform => {
    const hit = transformCache.get(formation.formationId);
    if (hit) return hit;
    const measured = measuredOf(formation);
    // 站定段里几乎没看到的人（一列里被挡在后面的）用原始站位代替：原始站位也是实测 / 推断出来的、和走位线差不多同一套坐标
    // （ITZY 实测两者差中位约 1 格）。只用看到的人拟合，一列只剩最前面一个人，就只能平移，后面的人残差几十格。
    const pairs = formation.dancers.flatMap((dancer) => {
      if (dancer.unidentified) return [];
      const m = measured.get(dancer.id) ?? formation.rawDancers?.find((raw) => raw.id === dancer.id);
      const shown = positionOf(formation, dancer.id, useRaw);
      return m && shown ? [{ measured: { x: m.x, y: m.y }, shown: { x: shown.x, y: shown.y } }] : [];
    });
    const transform = fitStageTransform(pairs);
    transformCache.set(formation.formationId, transform);
    return transform;
  };
  for (let i = 1; i < ordered.length; i += 1) {
    const from = ordered[i - 1];
    const to = ordered[i];
    const a = holdOf(from);
    const b = holdOf(to);
    if (!a || !b) continue;
    const t0 = a.endTime;
    const t1 = b.startTime;
    if (!(t1 > t0)) continue;
    // D11a（R3a）：过渡的取点口径按两边各自的卡（任一边形状卡就严格），不再用整片口径。
    const edgeScope = observationScope(run, from, to, a, b);
    const adjacentAI = options.followVideo && from.isAIGenerated && to.isAIGenerated &&
      from.endTime === undefined && to.startTime === undefined &&
      !run.segments.some(span => span !== a && span !== b && span.startTime >= t0 && span.endTime <= t1);
    const follow = adjacentAI && !from.isManuallyEdited && !to.isManuallyEdited;
    const untouched = adjacentAI && !follow && !useRaw && t1 - t0 > SHORT_TRANSITION_SECONDS &&
      !removedSpans.some(s => s.start < t1 && s.end > t0)
      ? untouchedDancers(run, i, from, to) : undefined;
    if (follow && run.sampleFps > 0) {
      const adjacent = frames.slice(lowerBound(frames, t0 - 2 * step - 1e-6), lowerBound(frames, t1 + 2 * step + 1e-6));
      const edge = anonymousTransition(run, from, to, a, b, adjacent, step, routeGroundPointOf, toStage);
      if (edge) (out.observed ??= new Map()).set(transitionKey(from.formationId, to.formationId), edge);
    }
    // 一帧也能看到人，但要算走位线仍至少要两个采样间隔。
    if (!(t1 - t0 >= 2 * step)) continue;
    // 只取这段（前后各多一帧）的帧，省得每个人都扫全曲。
    const lo = lowerBound(frames, t0 - step);
    const hi = lowerBound(frames, t1 + step + 1e-6);
    const window = frames.slice(lo, hi);
    const paths = new Map<number, TrajectoryPath>();
    const overlay=()=>{
      const motion=out.motion;
      if (!motion) return;
      if (motion.regions && !motion.regions.covers(t0,t1)) {
        // 手调时钟和删卡过渡沿用编辑器。若两端编号不同，按出发时的同一
        // 个人算路，显示时才换号。删卡只接直线，绝不把删去的步伐补回来。
        const removed=removedSpans.some(s=>s.start<t1 && s.end>t0);
        if (!removed && from.endTime==null && to.startTime==null) return;
        const cut=reviewCut(run,t0,t1,MAX_SPEED_BODY_PER_SECOND,MIN_PAUSE_SECONDS);
        if (!cut || cut.time<=(from.endTime??t0) || cut.time>(to.startTime??t1)) return;
        const {a:x,b:y,entering}=cut;
        // 改时间只改播放时钟。原站定和屏幕上的整张卡都在同一次换号内，
        // 代表帧、编号和坐标逐一不变，才可按出发时的同一个人重算路线。
        const inside=entering ? to : from, end=entering ? b : a;
        const start=Math.min(inside.startTime??end.startTime,end.startTime);
        const stop=Math.max(inside.endTime??end.endTime,end.endTime);
        const current=run.identity!.corrections.find(s=>s.a===x && s.b===y && s.placed===false &&
          (entering ? s.time : s.endTime)===cut.time && s.time<=start && (s.endTime===undefined || s.endTime>stop));
        const original=run.formations?.find(f=>f.formationId===inside.formationId);
        if (!current || inside.positionEdited ||
            !sameCard({...inside,startTime:undefined,endTime:undefined},original,end)) return;
        const ids=[x,y];
        if ([from,to].some(f=>!f.isAIGenerated || f.vacated || f.rebuildOrigin || f.scopedAutoOrigin ||
            f.dancers.some(d=>d.unidentified) || ids.some(id=>f.dancers.filter(d=>d.id===id &&
              d.trackId==="dancer-"+id && d.trackingState==="tracked").length!==1))) return;
        if (!removed) {
          const same=swapDancersFrom(window,cut.time,x,y);
          const fixed=new Map<number,TrajectoryPath>();
          for (const id of ids) {
            const dest=id===x ? y : x;
            const left=measuredOf(from).get(id),right=measuredOf(to).get(dest);
            const rawA=left??positionOf(from,id,true),rawB=right??positionOf(to,dest,true);
            const start=out.holds?.get(from.formationId)?.get(id)?.end??positionOf(from,id,useRaw);
            const finish=out.holds?.get(to.formationId)?.get(dest)?.start??positionOf(to,dest,useRaw);
            if (!rawA || !rawB || !start || !finish) return;
            fixed.set(id,dancerTrajectory(same,id,t0,t1,step,toStage,imageSize,rawA,rawB,start,finish,bodyUnits,
              {from:transformOf(from),to:transformOf(to)},false,{start:!!left?.reliable,end:!!right?.reliable,scope:edgeScope}));
          }
          for (const [id,path] of fixed) paths.set(id,path);
        }
        (out.labelCuts??=new Map()).set(transitionKey(from.formationId,to.formationId),cut);
        return;
      }
      const routes=new Map<number,TrajectoryPath>();
      const evidence = follow ? videoEvidence : undefined;
      const measuredCards=motion.anchors??ordered;
      const index=motion.anchors ? measuredCards.indexOf(to) : i;
      if (index<=0 || measuredCards[index-1]!==from) return;
      const anchors=[index-1,index].filter(j=>measuredCards[j].isManuallyEdited);
      const sameCast=anchors.length && run.formations?.length===measuredCards.length && run.segments.length===measuredCards.length &&
        anchors.every(j=>manualEndpoint(measuredCards[j],run.formations![j],run.segments[j]));
      for (const dancer of from.dancers) {
        if (dancer.unidentified || !to.dancers.some(d=>!d.unidentified && d.id===dancer.id)) continue;
        const points=motion.leg(dancer.id,t0,t1)?.map((p):TrajectoryPoint=>({
          t:p.t,x:p.x,y:p.y,kind:p.estimated ? "filled" : "seen",
        }));
        if (!points) continue;
        const measured=movesAcrossStop(run,measuredCards,motion,index,dancer.id,bodyUnits,videoEvidence);
        const keep=sameCast && anchors.every(j=>!changedRoute(run.formations![j],measuredCards[j],dancer.id));
        const cue=keep ? motion.clockLeg?.(dancer.id,t0,t1)?.map((p):TrajectoryPoint=>({
          t:p.t,x:p.x,y:p.y,kind:p.estimated ? "filled" : "seen",
        })) : undefined;
        const moves=measured?.moves??observedMoves(cue??points,bodyUnits,cue ? videoEvidence : evidence,dancer.id);
        const path=videoPath(points,moves,measured?.poseInterval);
        if (measured?.departed) path.observedDeparture=true;
        if (cue) path.cuePoints=cue;
        routes.set(dancer.id,path);
        if (measured?.held && measured.poseInterval) {
          const onCard=motion.leg(dancer.id,b.startTime,b.endTime)?.map((p):TrajectoryPoint=>({
            t:p.t,x:p.x,y:p.y,kind:p.estimated ? "filled" : "seen",
          }));
          if (!onCard) continue;
          const held=out.holds?.get(to.formationId)??new Map<number,TrajectoryPath>();
          held.set(dancer.id,videoPath(onCard,measured.held,measured.poseInterval));
          (out.holds??=new Map()).set(to.formationId,held);
        }
      }
      out.set(transitionKey(from.formationId,to.formationId),routes);
    };
    if (out.motion) {
      overlay();
      continue;
    }
    later?.push(overlay);
    const individual = untouched?.size ? new Map<number, (video: boolean) => TrajectoryPath>() : undefined;
    const transforms = { from: transformOf(from), to: transformOf(to) };
    const uninterrupted = follow &&
      !removedSpans.some(s => s.start < t1 && s.end > t0) &&
      !out.observed?.has(transitionKey(from.formationId, to.formationId));
    const joinable = uninterrupted && t1 - t0 > SHORT_TRANSITION_SECONDS;
    // 两次换位间只锁住站稳的核心。两侧接缝有各自的时间时，保留原视频节奏，
    // 避免把中间的一次折返拉成直线，或让各人的起步重新排序。
    const short = uninterrupted && !joinable && t1-t0 > 2 * ACTIVE_SMOOTH_SECONDS + 1e-6 &&
      !out.holds?.has(from.formationId) && !out.holds?.has(to.formationId) &&
      sameCard(from,run.formations?.[i-1],a) && sameCard(to,run.formations?.[i],b);
    const shortHold = short && [a,b].some(s => s.holdSource === "loose" && s.sourceFrameTimestamps?.[0] < s.startTime &&
      s.sourceFrameTimestamps[s.sourceFrameTimestamps.length-1] > s.endTime);
    // 同一侧共用衰减时长，避免先后把不同的人拉回模板，合成一次视频里没有的换位。
    const exchange = new Map<number, ExchangeSample>();
    const speed = MAX_SPEED_BODY_PER_SECOND * bodyUnits;
    // 必须有一帧在两侧站定证据和接缝之外。界面切原始站位时会直接替换 dancers。
    const sourceEnd = a.sourceFrameTimestamps?.[a.sourceFrameTimestamps.length-1] ?? t0;
    const sourceStart = b.sourceFrameTimestamps?.[0] ?? t1;
    const standard = (card: Formation, index: number) => card.dancers.every(d =>
      run.formations?.[index]?.dancers.some(p => p.id === d.id && p.x === d.x && p.y === d.y));
    const standardExchange = short && !shortHold && !options.useRaw && run.sampleFps > 0 &&
      standard(from,i-1) && standard(to,i) &&
      clearExchange(from,to,run.expectedPeople,SHORT_TRANSITION_STAND_SPREAD_BODY*bodyUnits);
    if (standardExchange &&
        window.some(f => f.timestamp > Math.max(t0,sourceEnd) + ACTIVE_SMOOTH_SECONDS + 1e-6 &&
          f.timestamp < Math.min(t1,sourceStart) - ACTIVE_SMOOTH_SECONDS - 1e-6)) {
      let fromSpan = 0, toSpan = 0;
      for (const end of to.dancers) {
        const start = from.dancers.find(d => d.id === end.id)!;
        const first = measuredOf(from).get(end.id), last = measuredOf(to).get(end.id);
        const jumps = exchangeJumps(window,end.id,toStage,bodyUnits,step);
        const measured = measuredTrajectory(window, end.id, t0, t1, step, toStage, imageSize,
          first ?? positionOf(from,end.id,true) ?? start, last ?? positionOf(to,end.id,true) ?? end,
          bodyUnits,true,{ start: !!first?.reliable, end: !!last?.reliable, exchangeBreaks:jumps, scope: edgeScope });
        if (measured.fallback) { exchange.clear(); break; }
        if (measured.points.some(p => p.kind === "suspect")) continue;
        exchangeEvidence(measured.points,window,end.id,toStage);
        fromSpan = Math.max(fromSpan,blendDuration(measured.points,t0,start,speed,ACTIVE_SMOOTH_SECONDS));
        toSpan = Math.max(toSpan,blendDuration([...measured.points].reverse(),t1,end,speed,ACTIVE_SMOOTH_SECONDS));
        exchange.set(end.id,{ measured, fromSpan, toSpan, jumps });
      }
      for (const sample of exchange.values()) { sample.fromSpan = fromSpan; sample.toSpan = toSpan; }
    }
    const departures = joinable && !useRaw && run.sampleFps > 0 && !out.holds?.has(from.formationId) &&
      !out.holds?.has(to.formationId) && sameCard(from,run.formations?.[i-1],a) && sameCard(to,run.formations?.[i],b)
      ? new Map<TrajectoryPoint[], TrajectoryPoint[]>() : undefined;
    const continueHold = joinable && out.holds?.has(from.formationId) && sameCard(to, run.formations?.[i], b);
    const nextHold = out.holds?.get(to.formationId);
    const enterHold = joinable && nextHold && sameCard(from, run.formations?.[i - 1], a) &&
      from.dancers.length === to.dancers.length && from.dancers.every(d =>
        !d.unidentified && to.dancers.some(p => p.id === d.id && p.trackId === d.trackId));
    // 走位清洗会接纳借来的邻帧框。与长卡首点相邻的上一帧也要能核实本人的实框。
    const prior = enterHold ? frames[lowerBound(frames, t1 - 1e-6) - 1] : undefined;
    const entries = prior && t1 - prior.timestamp <= 1.5 * step &&
      observedBoxes(prior, new Map(to.dancers.map(d => [d.id, d])), routeGroundPointOf, edgeScope)
        .filter(o => o.dancer).length === to.dancers.length
      ? new Map<number, HoldEntry>() : undefined;
    if (entries && prior && to.shape === "row" && to.dancers.length === run.expectedPeople) {
      const cast = new Map(to.dancers.map(d => [d.id, d]));
      const confirmed = (frame: NativePoseFrameDetection) => {
        const hits = observedBoxes(frame, cast, routeGroundPointOf, edgeScope).filter(o => o.dancer);
        return new Set(hits.map(o => o.dancer!.id)).size === cast.size && hits.every(o => {
          const person = frame.persons.find(p => p.targetDancerId === o.dancer!.id);
          if (!person) return false;
          const foot = routeGroundPointOf(person);
          return foot.x === o.foot.x && foot.y === o.foot.y;
        });
      };
      const first = frames[lowerBound(frames, t1 - 1e-6)];
      if (first?.timestamp === t1 && confirmed(prior) && confirmed(first)) rowEntries.set(i, entries);
    }
    for (const dancer of to.dancers) {
      if (dancer.unidentified || from.dancers.find((p) => p.id === dancer.id)?.unidentified) continue;
      const holdPaths = out.holds?.get(from.formationId);
      const held = holdPaths?.get(dancer.id);
      const startStd = held?.end ?? positionOf(from, dancer.id, useRaw);
      const arrival = nextHold?.get(dancer.id);
      const endStd = arrival?.start ?? positionOf(to, dancer.id, useRaw);
      // 两端很久看不到人时顶上的实测站位：优先用站定段实测（和走位线同一套坐标），没有时用原始站位。
      const measuredStart = measuredOf(from).get(dancer.id), measuredEnd = measuredOf(to).get(dancer.id);
      const rawStart = measuredStart ?? positionOf(from, dancer.id, true);
      const rawEnd = measuredEnd ?? positionOf(to, dancer.id, true);
      if (!startStd || !endStd || !rawStart || !rawEnd) continue;
      const build = (exit?: TrajectoryPath, entry?: TrajectoryPath, video = follow, sample?: ExchangeSample) =>
        dancerTrajectory(window, dancer.id, t0, t1, step, toStage, imageSize,
        rawStart, rawEnd, exit?.end ?? startStd, entry?.start ?? endStd, bodyUnits, transforms, video,
        { start: !!measuredStart?.reliable, end: !!measuredEnd?.reliable, movingEnd: !!entry, departures, shortHold, exchange: sample, scope: edgeScope,
          holdEdges: standardExchange ? { left: sourceEnd, right: sourceStart } : undefined,
          movingStart: !!exit && Math.abs(exit.points[exit.points.length - 1].t - t0) < step / 2 });
      if (individual && untouched?.has(dancer.id)) {
        individual.set(dancer.id, video => build(undefined, undefined, video));
        continue;
      }
      const exit = held && continueHold ? joinHold(held, from, "exit") : undefined;
      const sample = exchange.get(dancer.id);
      const candidate = build(exit, undefined, follow, sample);
      const route = sample && !playableExchange(candidate,sample,speed) ? build() : candidate;
      // 被超过的人也可能一直站在实测位置。仍把他钉在加宽后的槽位会拖迟两人的交叉。
      const connected = !route.fallback && (route.videoClock || !route.moves?.length);
      if (exit && connected) {
        holdPaths!.set(dancer.id, exit);
        exits.add(exit);
      }
      paths.set(dancer.id, exit && !connected ? build() : route);
      if (!entries || !arrival || Math.abs(arrival.points[0].t - t1) >= 1e-6) continue;
      const entry = joinHold(arrival, to, "entry");
      if (!entry) continue;
      const incoming = build(connected ? exit : undefined, entry);
      const [penultimate, last] = incoming.points.slice(-2);
      if (incoming.videoClock && penultimate?.kind === "seen" && last?.kind === "seen" && last.t - penultimate.t <= 1.5 * step) {
        entries.set(dancer.id, { hold: entry, route: incoming });
      }
    }
    // 全队都在最后两帧连续实测才接入。混用模板间距和实测位置会把相邻的人挤到一起。
    if (entries && nextHold && entries.size === to.dancers.length) {
      for (const [id, entry] of entries) {
        nextHold.set(id, entry.hold);
        paths.set(id, entry.route);
      }
    }
    // 没有个人路线的人跟着全组的走动时段挪。保留他的路径对象还不够，连时钟也不能换。
    if (individual) {
      const independent = paths.size + individual.size === to.dancers.length && [...paths.values()].every(path =>
        !hasNoRoute(path) || (path.start.x === path.end.x && path.start.y === path.end.y));
      for (const [id, build] of individual) paths.set(id, build(independent));
    }
    // 同组已有独立视频时钟，退直线的人若在卡边仍有完整的一段实框，
    // 可以确定一处提前到位或延迟出发的估计。全组计时和可靠路线仍只认原实测。
    if (joinable && !useRaw && from.startTime === undefined && to.endTime === undefined &&
        [...paths.values()].some(p => p.videoClock)) {
      for (const [id,path] of paths) {
        if (!path.fallback || !path.estimatedPosition) continue;
        const [start,end] = path.points;
        // 吸附前的实测才是判断到位的依据。只在卡片附近过渡到显示点。
        const before = positionOf(from,id,true), after = positionOf(to,id,true);
        if (!before || !after || before.unidentified || after.unidentified ||
            Math.hypot(before.x-start.x,before.y-start.y) > MAX_RESIDUAL_SHIFT ||
            Math.hypot(after.x-end.x,after.y-end.y) > MAX_RESIDUAL_SHIFT ||
            Math.hypot(before.x-after.x,before.y-after.y) <= SHORT_TRANSITION_STAND_NEAR_BODY*bodyUnits ||
            (after.x-before.x)*(end.x-start.x)+(after.y-before.y)*(end.y-start.y) <= 0) continue;
        const left = { ...before,t:t0 }, right = { ...after,t:t1 };
        const stand = standInGap(window,id,left,right,step,bodyUnits,toStage,true);
        if (!stand) continue;
        // 只在有证据的这一侧施加估位，最多用一秒衔接，不越过另一侧的实测。
        const sign = Math.sign(stand.edge-stand.t);
        const distance = (t: number) => (stand.t-t)*sign;
        const limit = Math.min(ACTIVE_SMOOTH_SECONDS,...observationsOf(window,id,t0,t1,edgeScope)
          .map(p => distance(p.t)).filter(dt => dt > 0));
        if (limit < step) continue;
        const middle = window.filter(f => f.timestamp > t0+1e-6 && f.timestamp < t1-1e-6)
          .map(({timestamp:t}) => {
            const point = throughStand(t,left,stand,right);
            const w = smoothstep(Math.max(0,1-Math.abs(t-stand.edge)/ACTIVE_SMOOTH_SECONDS));
            const card = stand.edge === t0 ? start : end;
            return { ...point,x: point.x+(card.x-point.x)*w, y: point.y+(card.y-point.y)*w,
              weight: smoothstep(Math.max(0,Math.min(1,1-distance(t)/limit))) };
          });
        path.estimate = { standAt: stand.t, maxSpeed: MAX_SPEED_BODY_PER_SECOND*bodyUnits,
          points: [{...start,weight:0},...middle,{...end,weight:0}] };
      }
      // 全队接续已决定。仍是直线且没有站定估位时才能试另一条曲线。
      // 保留 fallback 和全组时钟，不能因补足一人而重新拉伸其他人进出长卡的节奏。
      if (run.identity?.routeEvidence?.length && run.formations && a.endTime > a.startTime && b.endTime > b.startTime &&
          sameCard(from,run.formations[i-1],a) && sameCard(to,run.formations[i],b)) {
        for (const [id,path] of paths) {
          if (!path.fallback || !path.estimatedPosition || path.estimate) continue;
          const before = positionOf(from,id,true), after = positionOf(to,id,true);
          if (!before || !after || before.unidentified || after.unidentified ||
              before.trackId !== "dancer-"+id || after.trackId !== before.trackId) continue;
          const extra = routeObservations(run,window,id,t0,t1);
          if (!extra) continue;
          const candidate = dancerTrajectory(extra.frames,id,t0,t1,step,toStage,imageSize,
            measuredOf(from).get(id) ?? before, measuredOf(to).get(id) ?? after,
            path.start,path.end,bodyUnits,transforms,true,{ start:false,end:false,scope:edgeScope });
          if (!candidate.videoClock || !candidate.activePoints) continue;
          path.estimate = { standAt:extra.time,maxSpeed:MAX_SPEED_BODY_PER_SECOND*bodyUnits,
            points:candidate.activePoints.map(p => ({...p,kind:"filled",weight:1})) };
          // 全队时钟已经选好。补候选只用于接缝取横坐标，绝不参与前面的路线选择。
          const arrival = entries && rowEntries.has(i) && nextHold?.get(id);
          const entry = arrival && joinHold(arrival, to, "entry");
          if (entry && entries) {
            const route = dancerTrajectory(extra.frames,id,t0,t1,step,toStage,imageSize,
              measuredOf(from).get(id) ?? before, measuredOf(to).get(id) ?? after,
              path.start,entry.start,bodyUnits,transforms,true,{ start:false,end:false,movingEnd:true,scope:edgeScope });
            if (route.videoClock && route.activePoints) entries.set(id, { hold: entry, route });
          }
        }
      }
    }
    if (departures?.size) {
      const cast = new Map(from.dancers.filter(d => !d.unidentified &&
        to.dancers.some(p => p.id === d.id && p.trackId === d.trackId && !p.unidentified)).map(d => [d.id,d]));
      const identity = run.identity, until = t0 + ACTIVE_SMOOTH_SECONDS;
      const canRejoin = (id: number) => {
        const owner = routeOwner(identity,run.expectedPeople,id,t0,until);
        return !calibration?.calibrated && !!owner &&
          !identity?.mergeEvents?.some(e => e.time >= t0 && e.time <= until && e.dancers.includes(owner.merge));
      };
      followEarlyMotion(paths, departures, window, cast, t0, step, bodyUnits, ground, canRejoin, toStage, edgeScope);
    }
    if (exchange.size) {
      const group = [...paths.values()].filter(p => p.videoClock);
      steadyExchange(group,MOVE_EPSILON,speed);
      for (const path of group) exchangeCue(path,bodyUnits);
    }
    out.set(transitionKey(from.formationId, to.formationId), paths);
  }
  for (const [i, entries] of rowEntries) {
    followRow(run, i, ordered, out, entries, exits, samplesByPath, step, MAX_SPEED_BODY_PER_SECOND * bodyUnits);
  }
  if (options.followVideo && !out.motion) for (const paths of out.values()) markBorrowedPositions(frames,paths);
  if (later) {
    measure();
    if (out.motion) for (const overlay of later) overlay();
  }
  // D10o R3：点选升出的 shape 卡上缺号的人，原来跨空档可跟的实名路线不能因为插卡就断了。
  // 只在作品上有 holdSource "shape" 的段时才做，默认态（没有升卡）一字不变。
  const isPromoted = (card: Formation) => holdOf(card)?.holdSource === "shape";
  if (ordered.some(isPromoted)) {
    const named = (card: Formation, id: number) => card.dancers.some(d => d.id === id && !d.unidentified);
    for (let k = 1; k < ordered.length - 1; k += 1) {
      if (!isPromoted(ordered[k]) || isPromoted(ordered[k - 1])) continue;
      let m = k;
      while (m + 1 < ordered.length && isPromoted(ordered[m + 1])) m += 1;
      if (m + 1 >= ordered.length) break;
      const chain = ordered.slice(k - 1, m + 2);
      const from = chain[0], to = chain[chain.length - 1];
      const a = holdOf(from), b = holdOf(to);
      if (!a || !b || isPromoted(to)) continue;
      const t0 = a.endTime, t1 = b.startTime;
      if (!(t1 - t0 >= 2 * step) || removedSpans.some(s => s.start < t1 && s.end > t0)) continue;
      const fullCount = (run.expectedPeople ?? 0) > 0 ? run.expectedPeople! : Math.max(from.dancers.length, to.dancers.length);
      const window = frames.slice(lowerBound(frames, t0 - step), lowerBound(frames, t1 + step + 1e-6));
      for (const dancer of to.dancers) {
        const id = dancer.id;
        const missing = chain.slice(1, -1).filter(card => !named(card, id));
        if (dancer.unidentified || id <= 0 || !named(from, id) || !missing.length) continue;
        let path: TrajectoryPath | undefined;
        if (out.motion) {
          const points = out.motion.leg(id, t0, t1)?.map((p): TrajectoryPoint => ({ t: p.t, x: p.x, y: p.y, kind: p.estimated ? "filled" : "seen" }));
          if (points?.length) path = { points, start: points[0], end: points[points.length - 1] };
        } else {
          const startStd = out.holds?.get(from.formationId)?.get(id)?.end ?? positionOf(from, id, useRaw);
          const endStd = out.holds?.get(to.formationId)?.get(id)?.start ?? positionOf(to, id, useRaw);
          const ms = measuredOf(from).get(id), me = measuredOf(to).get(id);
          const rawStart = ms ?? positionOf(from, id, true), rawEnd = me ?? positionOf(to, id, true);
          if (!startStd || !endStd || !rawStart || !rawEnd) continue;
          // D11a（R3b）：桥接取点按整条链（含形状卡）的口径，借框与来源不明的框不当实测点。
          path = dancerTrajectory(window, id, t0, t1, step, toStage, imageSize, rawStart, rawEnd, startStd, endStd, bodyUnits,
            { from: transformOf(from), to: transformOf(to) }, false,
            { start: !!ms?.reliable, end: !!me?.reliable, scope: observationScope(run, ...chain) });
        }
        if (!path || path.points.length < 2) continue;
        const meta = from.dancers.find(d => d.id === id && !d.unidentified)!;
        (out.bridges ??= []).push({ dancer: meta, path, from: t0, to: t1, fullCount });
        for (let j = 1; j < chain.length; j += 1) {
          const x = chain[j - 1], y = chain[j], hx = holdOf(x), hy = holdOf(y);
          if (!hx || !hy || (named(x, id) && named(y, id))) continue;
          const key = transitionKey(x.formationId, y.formationId);
          const edge = out.get(key) ?? new Map<number, TrajectoryPath>();
          const piece = edge.has(id) ? undefined : slicePath(path, hx.endTime, hy.startTime);
          if (piece) edge.set(id, piece);
          if (edge.size) out.set(key, edge);
        }
      }
    }
  }
  return out;
}

/** 一条路线在 [from, to] 内的一截（两端按插值补点，点的实测 / 估算标记取最近点的）。 */
function slicePath(path: TrajectoryPath, from: number, to: number): TrajectoryPath | undefined {
  if (!(to > from)) return;
  const edge = (t: number): TrajectoryPoint => ({ t, ...samplePath(path, t), kind: nearestAt(path.points, t).kind });
  const points = [edge(from), ...path.points.filter(p => p.t > from + 1e-6 && p.t < to - 1e-6), edge(to)];
  return { points, start: { x: points[0].x, y: points[0].y }, end: { x: points[points.length - 1].x, y: points[points.length - 1].y },
    ...(path.fallback ? { fallback: path.fallback } : {}) };
}

function lowerBound(frames: NativePoseFrameDetection[], time: number): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].timestamp < time) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** 镜像看：轨迹 x 翻转（x → 100 − x）。不翻时原样返回同一张表。 */
export function mirrorTrajectories(map: TrajectoryMap, mirrored: boolean): TrajectoryMap {
  if (!mirrored) return map;
  const flip = <P extends { x: number; y: number }>(point: P): P => ({ ...point, x: 100 - point.x });
  const out: TrajectoryMap = new Map();
  if (map.motion) out.motion={...map.motion,mirrored:!map.motion.mirrored};
  if (map.opening) out.opening = { ...map.opening, samples: map.opening.samples.map(s => ({ ...s, dancers: s.dancers.map(flip) })) };
  if (map.labelCuts) out.labelCuts=map.labelCuts;
  if (map.ending) out.ending = map.ending;
  if (map.heldHints) out.heldHints = map.heldHints;
  if (map.observed) out.observed = new Map([...map.observed].map(([key, edge]) =>
    [key, { ...edge, samples: edge.samples.map(s => ({ ...s, dancers: s.dancers.map(flip) })) }]));
  const flippedPaths = (paths: Map<number, TrajectoryPath>) =>
    new Map([...paths].map(([id, path]) => [id, {
      ...path, points: path.points.map(flip), start: flip(path.start), end: flip(path.end),
      ...(path.activePoints ? { activePoints: path.activePoints.map(flip) } : {}),
      ...(path.cuePoints ? { cuePoints: path.cuePoints.map(flip) } : {}),
      ...(path.estimate ? { estimate: { ...path.estimate,points:path.estimate.points.map(flip) } } : {}),
    }] as const));
  if (map.holds) out.holds = new Map([...map.holds].map(([key, paths]) => [key, flippedPaths(paths)]));
  // D10t（审查 R3-4）：跨卡补回的实名路线也一起翻。
  if (map.bridges) out.bridges = map.bridges.map(b => ({ ...b, dancer: flip(b.dancer), path: flippedPaths(new Map([[0, b.path]])).get(0)! }));
  for (const [key, paths] of map) out.set(key, flippedPaths(paths));
  return out;
}
