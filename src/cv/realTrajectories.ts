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
 *      （shortTransitionMove），不是整段过渡。
 *      全组走动时段之间不到 0.3 秒的「原地」并掉（收尾 F2）；没有路线（没 activePoints）的人显示位移 ÷ 走动时段总长超过
 *      NO_ROUTE_MAX_SPEED 时，以全组时段为中心把走动时段扩到够长（收尾 F1）。
 *   8. 默认模式的路线（C-R4 / C-R6）：activePoints 覆盖 [leaveAt, arriveAt]，1 秒中位数 + 轻平滑；走动段之间的停顿保持在上一段结束的位置；
 *      接到显示站位上时变换和残差只在走动段里推进（停顿时不漂），首点 = 起点站位、末点 = 终点站位；points 仍是完整路线。
 *      残差太大退直线时也按走动钟走（每段走动起止各一个点，停顿是平的；第 2 轮 A3）。
 */
import { KEYPOINT_MIN_SCORE, groundPointOf } from "./bodyPoints";
import { estimateGroundPlane, groundToStage, type GroundPlane } from "./groundPlane";
import { videoToStagePoint } from "../utils/stageCoords";
import type { StageCalibration } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection, NativePosePerson } from "../types/nativePose";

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
  /** 走动结束：最后一段走动段的结束。不填的情况同 moves。 */
  arriveAt?: number;
  /**
   * 默认模式画的路线：覆盖 [leaveAt, arriveAt]（首点 t = leaveAt、末点 t = arriveAt），1 秒中位数 + 轻平滑后接到显示站位上，
   * 首点正好是 start、末点正好是 end；走动段之间的停顿是平的（停在上一段结束的位置）。区间前人停在 start、区间后停在 end。
   * 没有走动段的人不填。
   */
  activePoints?: TrajectoryPoint[];
}

/** 过渡编号 → 舞者编号 → 轨迹。 */
export type TrajectoryMap = Map<string, Map<number, TrajectoryPath>>;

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
 * 就取他自己离开和到达的时刻当一段走动（shortTransitionMove，收尾 F1 起按投影进度），路线和其他人一样平滑、接到站位上。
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

function ankleOf(person: NativePosePerson, name: string): { x: number; y: number } | null {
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
export function routeGroundPointOf(person: NativePosePerson): { x: number; y: number } {
  const left = ankleOf(person, "left_ankle");
  const right = ankleOf(person, "right_ankle");
  const box = person.bbox;
  if (left && right && box && Math.abs(left.y - right.y) < ANKLE_LEVEL_SHARE * (box.y2 - box.y1)) {
    return { x: (left.x + right.x) / 2, y: Math.max(left.y, right.y) };
  }
  return groundPointOf(person);
}

/** 一个人在一段时间里的检测（去掉丢失、低分、被挡、蹲下 / 起跳的帧）。 */
export function observationsOf(frames: NativePoseFrameDetection[], dancerId: number, t0: number, t1: number): ImageObservation[] {
  const out: ImageObservation[] = [];
  for (const frame of frames) {
    if (frame.timestamp < t0 - 1e-6 || frame.timestamp > t1 + 1e-6) continue;
    const person = frame.persons.find((item) => item.targetDancerId === dancerId);
    if (!person || person.trackingState === "lost" || !(person.confidence >= MIN_PERSON_CONFIDENCE)) continue;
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
export function cleanImageTrack(observations: ImageObservation[], step: number): CleanedImageTrack {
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
  // 每一段连续的点各自平滑（洞两边不互相拖）。
  const runs: ImageObservation[][] = [];
  for (const point of kept) {
    const run = runs[runs.length - 1];
    if (run && point.t - run[run.length - 1].t <= 1.5 * step) run.push(point);
    else runs.push([point]);
  }
  return { kept: runs.flatMap(smoothRun), suspectSpans, spikeTimes, refHeight };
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

const smoothstep = (k: number) => k * k * (3 - 2 * k);

function velocityAt(knots: Knot[], index: number, toward: -1 | 1): { x: number; y: number } {
  // 洞口一侧的速度（用洞外那一侧的相邻点），洞口另一侧没有点时为 0。
  const other = knots[index - toward];
  const here = knots[index];
  if (!other || Math.abs(here.t - other.t) < 1e-9 || Math.abs(here.t - other.t) > 0.35) return { x: 0, y: 0 };
  return { x: (here.x - other.x) / (here.t - other.t), y: (here.y - other.y) / (here.t - other.t) };
}

export interface BuildTrajectoriesOptions {
  /** 端点用原始站位（rawDancers）而不是标准队形。 */
  useRaw?: boolean;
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
function nearestAt<P extends { t: number }>(points: P[], t: number): P {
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
 * 条件（都要满足）：过渡不到 SHORT_TRANSITION_SECONDS 秒；起止实测位移 ≥ SHORT_TRANSITION_MOVE_BODY 人高；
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
export function shortTransitionMove(
  measured: TrajectoryPath,
  shownStart: Point,
  shownEnd: Point,
  t0: number,
  t1: number,
  bodyUnits: number,
): { start: number; end: number } | null {
  const points = measured.points;
  if (!(t1 - t0 < SHORT_TRANSITION_SECONDS - 1e-6) || points.length < 2) return null;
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
  const all = [...paths.values()].flatMap(movesOf).sort((p, q) => p.start - q.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const m of all) {
    const last = merged[merged.length - 1];
    if (last && m.start - last.end < MOVE_JOIN_SECONDS - 1e-6) last.end = Math.max(last.end, m.end);
    else merged.push({ start: m.start, end: m.end });
  }
  const padded = merged.map((m) => ({ start: m.start - ACTIVE_PADDING_SECONDS, end: m.end + ACTIVE_PADDING_SECONDS }));
  const stretched = [...paths.values()].flatMap((path) => {
    const moves = movesOf(path);
    if (moves.length === 0) return [];
    const own = { start: moves[0].start, end: moves[moves.length - 1].end };
    return own.end - own.start < MIN_OWN_MOVE_SECONDS ? [ownMoveWindow(own, { start, end })] : [];
  });
  const out = unionOfSpans([...padded, ...stretched], start, end);
  if (out.length === 0) return out;
  const farthest = [...paths.values()].filter(hasNoRoute)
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
): TrajectoryPath {
  const measured = measuredTrajectory(frames, dancerId, t0, t1, step, toStage, imageSize, rawStart, rawEnd, bodyUnits);
  if (measured.fallback) return linearPath(t0, t1, start, end);
  const full = anchoredPath(measured, start, end, transforms);
  if (full.fallback) return full;
  const moves = moveSegments(measured.points, bodyUnits);
  if (moves.length === 0) {
    // S8：短过渡里算不出走动段、可起止实测位移够大、显示站位也动了：取他自己离开和到达的那一段当走动（第 2 轮 A1 / A2），
    // 路线和有走动段的人一样（activeRoute：1 秒中位数 + 轻平滑，截出这一段，接到站位上）。
    const own = shortTransitionMove(measured, start, end, t0, t1, bodyUnits);
    const active = own ? activeRoute(measured, [own], start, end, transforms) : undefined;
    if (own && active) return { ...full, moves: [own], leaveAt: own.start, arriveAt: own.end, activePoints: active };
    return full;
  }
  const active = activeRoute(measured, moves, start, end, transforms);
  return {
    ...full, moves, leaveAt: moves[0].start, arriveAt: moves[moves.length - 1].end, ...(active ? { activePoints: active } : {}),
  };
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
): TrajectoryPath {
  const start = rawStart;
  const end = rawEnd;
  const total = Math.max(1, Math.round((t1 - t0) / step) + 1);
  const cleaned = cleanImageTrack(observationsOf(frames, dancerId, t0, t1), step);
  // 换成舞台坐标后再按步速清一次：站在后面的人，画面里几像素的抖动（蹲下、框底跳）在舞台上会被透视放大成十几格。
  const onStage = cleanImageTrack(
    cleaned.kept.map((o) => ({ t: o.t, ...toStage(o.x, o.y, imageSize), height: bodyUnits })), step);
  const suspectSpans = [...cleaned.suspectSpans, ...onStage.suspectSpans];
  const seenShare = onStage.kept.length / total;
  const suspectFrames = suspectSpans.reduce((sum, span) => sum + Math.round((span.end - span.start) / step) + 1, 0);
  if (seenShare < MIN_SEEN_SHARE || (total - suspectFrames) / total < MIN_TRUSTED_SHARE) return linearPath(t0, t1, start, end);
  // 舞台坐标的「节点」：看到的点 + 两端。两端 1 秒内看得到人时从看到的第一个 / 最后一个点出发（端点偏差交给分摊）；
  // 更久看不到时用实测站位顶上、按洞补。
  const knots: Array<Knot & { seen: boolean }> = onStage.kept.map((o) => ({ t: o.t, x: o.x, y: o.y, seen: true }));
  if (knots.length === 0) return linearPath(t0, t1, start, end);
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

/**
 * 全曲的真实轨迹：formations 按时间排序，相邻两个都有识别出来的站定段（站定段包含队形时刻，与时间线同一规则）才算。
 * 手工项目（没有逐帧数据或站定段）返回空表，时间线照旧直线。
 */
export function buildTrajectories(
  run: Pick<AutoFormationAnalysisRun, "frames" | "segments" | "sampleFps">,
  formations: Formation[],
  calibration: StageCalibration | null,
  options: BuildTrajectoriesOptions = {},
): TrajectoryMap {
  const out: TrajectoryMap = new Map();
  const frames = Array.isArray(run.frames) ? [...run.frames].sort((a, b) => a.timestamp - b.timestamp) : [];
  if (frames.length < 2 || formations.length < 2) return out;
  const step = 1 / (run.sampleFps > 0 ? run.sampleFps : 10);
  const spans = new Map((run.segments ?? []).map((segment) => [segment.linkedFormationId, segment]));
  const ordered = formations.filter((formation) => Number.isFinite(formation.videoTime)).sort((a, b) => a.videoTime - b.videoTime);
  const ground = options.ground !== undefined ? options.ground
    : calibration?.calibrated ? null : estimateGroundPlane(frames);
  const toStage = (x: number, y: number, size: { width: number; height: number }) => {
    const p = ground ? groundToStage(ground, x, y, size.height) : videoToStagePoint(x, y, size.width, size.height, calibration);
    return { x: clamp100(p.x), y: clamp100(p.y) };
  };
  const imageSize = frames[0].imageSize;
  const bodyUnits = ground?.unitsPerBody && ground.unitsPerBody > 0 ? ground.unitsPerBody : STAGE_BODY_UNITS;
  const useRaw = options.useRaw === true;
  const holdOf = (formation: Formation) => {
    const span = spans.get(formation.formationId);
    return span && Number.isFinite(span.startTime) && Number.isFinite(span.endTime) &&
      span.startTime <= formation.videoTime + 1e-6 && span.endTime >= formation.videoTime - 1e-6 ? span : null;
  };
  // E2：每个队形一份「实测站位」（站定段里脚点舞台坐标的中位数，和走位线同一套坐标）和「实测 → 显示」变换，前后两段过渡共用。
  const measuredCache = new Map<string, Map<number, Point>>();
  const measuredOf = (formation: Formation): Map<number, Point> => {
    const hit = measuredCache.get(formation.formationId);
    if (hit) return hit;
    const measured = new Map<number, Point>();
    const hold = holdOf(formation);
    if (hold) {
      const window = frames.slice(lowerBound(frames, hold.startTime - 1e-6), lowerBound(frames, hold.endTime + 1e-6));
      const need = Math.max(FIT_MIN_FRAMES, FIT_MIN_SEEN_SHARE * window.length);
      for (const dancer of formation.dancers) {
        if (dancer.unidentified) continue;
        const seen = observationsOf(window, dancer.id, hold.startTime, hold.endTime).map((o) => toStage(o.x, o.y, imageSize));
        if (seen.length >= need) measured.set(dancer.id, { x: median(seen.map((p) => p.x)), y: median(seen.map((p) => p.y)) });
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
    if (!(t1 - t0 >= 2 * step)) continue;
    // 只取这段（前后各多一帧）的帧，省得每个人都扫全曲。
    const lo = lowerBound(frames, t0 - step);
    const hi = lowerBound(frames, t1 + step + 1e-6);
    const window = frames.slice(lo, hi);
    const paths = new Map<number, TrajectoryPath>();
    const transforms = { from: transformOf(from), to: transformOf(to) };
    for (const dancer of to.dancers) {
      if (dancer.unidentified || from.dancers.find((p) => p.id === dancer.id)?.unidentified) continue;
      const startStd = positionOf(from, dancer.id, useRaw);
      const endStd = positionOf(to, dancer.id, useRaw);
      // 两端很久看不到人时顶上的实测站位：优先用站定段实测（和走位线同一套坐标），没有时用原始站位。
      const rawStart = measuredOf(from).get(dancer.id) ?? positionOf(from, dancer.id, true);
      const rawEnd = measuredOf(to).get(dancer.id) ?? positionOf(to, dancer.id, true);
      if (!startStd || !endStd || !rawStart || !rawEnd) continue;
      paths.set(dancer.id, dancerTrajectory(window, dancer.id, t0, t1, step, toStage, imageSize, rawStart, rawEnd, startStd, endStd, bodyUnits, transforms));
    }
    out.set(transitionKey(from.formationId, to.formationId), paths);
  }
  return out;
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
  for (const [key, paths] of map) {
    out.set(key, new Map([...paths].map(([id, path]) => [id, {
      ...path, points: path.points.map(flip), start: flip(path.start), end: flip(path.end),
      ...(path.activePoints ? { activePoints: path.activePoints.map(flip) } : {}),
    }])));
  }
  return out;
}
