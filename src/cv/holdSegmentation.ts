/**
 * 切队形：从带编号的抽样帧里找出「大家都站定」的时段（hold），每个时段之后成为一个队形。
 * 入口是 frameMotionOf；同一文件里还有比较站位要用的前后深度估计。不看舞台坐标，只看画面里的人框。
 */
import type { AutoFormationSegment, NativePoseFrameDetection, NativePosePerson, NativePosePoint } from "../types/nativePose";
import { median } from "../utils/collections";
import { BODY_LENGTH_TO_HEIGHT_RATIO, KEYPOINT_MIN_SCORE, bodyLengthOf, estimatedHeightOf } from "./bodyPoints";
import { IDENTITY_MIN_DETECTION_SCORE, INFERRED_IDENTITY_CONFIDENCE, OVERLAP_FOOT_THRESHOLD,
  boxIou, foregroundOverlapOf, samplingStepOf } from "./identityFrames";

// ── 新增门限常量（按「人高 + 秒」归一，附 contemporary-piece.dance 标定依据） ──

/** 窗口速度与稳度分半径（秒）：左半窗 [t - 0.5, t]、右半窗 [t, t + 0.5]、双侧窗 ±0.5s；采样 ≥ 0.5s 时自动退化为 ±1 帧。 */
export const CALM_WINDOW_SECONDS = 0.5;

/** 半窗有效最小跨度（秒，R-09）：片头 / 片尾单侧跨度不足此值时该侧无效，只用另一侧有效半窗。 */
const MIN_HALF_WINDOW_SECONDS = 0.2;

/**
 * 站定进段的净位移速度上限（前后加权人高 / 秒）。
 * 标定（contemporary-piece.dance）：4 个已知正确站定段代表帧 ±0.5s 最大 0.135，11 个真值站定区间中位数 0.024–0.091（p75 0.033–0.115）；
 * 4 个已知错误切点（61/71.3/143.7/164.5s）与 7 个旧 loose 段中位数 0.176–0.449；缓走漂移段（seg3/8/19）中位数 0.194–0.221。
 */
export const NET_SPEED_LIMIT = 0.15;

/**
 * 站定进段的原始脚速上限（先做 0.2s 脚点中位数平滑，再算人高 / 秒，R-08；采样 ≥ 0.5s 时不检查）。
 * 标定（contemporary-piece.dance）：0.2s 中位数平滑后，4 个已知正确站定段代表帧窗口最大 0.074，11 个真值站定区间最大 0.091；
 * 缓走 / 动作中伪段中位 0.11–0.17；设为 0.10（约对应未平滑 0.22–0.28），原地大幅律动走 loose 通道。
 */
export const RAW_SPEED_LIMIT = 0.10;

/**
 * 姿态蹲伏比门限（单人框高 ÷ 参考身高 < 0.75 视为弯腰 / 蹲下 / 下地）。
 * 标定（contemporary-piece.dance）：4 个已知正确站定段全员中位最小 0.77（中位 0.88–0.97），
 * 而已知全员弯腰下地的第 27 段（141.0–144.0s）中位为 0.44–0.71。
 */
export const CROUCH_RATIO = 0.75;

/**
 * 全员中位 postureRatio < CROUCH_RATIO 时的进段脚速上限（R-07）。
 * 静止蹲 / 跪造型（平滑脚速约 0–0.05）照常出队形；动态下地 / 翻滚（样本第 27 段 141.0–143.4s 为 0.14–0.32）被拦。
 */
export const CROUCH_RAW_SPEED_LIMIT = 0.08;

/** 稳度分姿态惩罚起点与权重（设计稿 2.5）：2 × max(0, 0.85 - postureRatio)，让代表时刻避开弯腰/蹲下帧。 */
const POSTURE_CALMNESS_THRESHOLD = 0.85;
const POSTURE_CALMNESS_WEIGHT = 2;

/** 稳度分中 ±0.5 秒框高变化率权重（派活单 D2）：压低起身 / 下蹲 / 举手途中帧的稳度排名。 */
const HEIGHT_RATE_CALMNESS_WEIGHT = 1;

/**
 * 框高辅助深度筛选门限（派活单 D1.1）：防举手、甩发、张开手臂、蹲下或被挡把框高撑大/截短。
 * - 相邻帧框高变化 < 5% 才视为"稳"帧；
 * - 框高不超过参考身高的 1.08 倍（举手、甩发时往往跳到 1.10–1.30 倍）；
 * - 宽高比 w/h ≤ 0.65（张开手臂大跨步时 > 0.65）；
 * - 取窗口内稳帧框高的 25% 分位数（低分位去向上撑大）。
 */
export const BOX_HEIGHT_STABLE_STEP = 0.05;
export const BOX_HEIGHT_MAX_REF_RATIO = 1.08;
export const BOX_HEIGHT_MAX_ASPECT = 0.65;
export const BOX_HEIGHT_QUANTILE = 0.25;
/** 脚点深度与稳态框高换算深度不一致的判定门槛（按人高归一，容忍舞者间约 ±6–8% 自然身高差）。 */
export const HEIGHT_DEPTH_DISAGREE_LIMIT = 0.08;

/**
 * 独立宽松段（原地律动）用的 2 秒宽窗净速上限（人高 / 秒，C-01）。
 * 标定：振幅 0.12 人高的周期原地律动在最不利非整周期频率（0.75 Hz）下 2 秒宽窗最大净速为 0.126，
 * 0.5 / 1.0 / 1.25 / 1.5 Hz 均 ≤ 0.100；而过渡走位斜坡在 2 秒宽窗下超过 0.13 会被自然截断，不再把短停顿拉长成假队形。
 */
const LOOSE_WIDE_NET_SPEED_LIMIT = 0.13;

/** 宽松段（sameArrangement）整组平均平移上限（按人高，左右和前后加权均受此限；设计稿 2.3；旧原地跳动单测为 0.25）。 */
export const LOOSE_MEAN_SHIFT_LIMIT = 0.35;

/**
 * 宽松段（sameArrangement）前后离散度上限（乘 DEPTH_WEIGHT=5 后的值，R-08）。
 * 标定：tests/identityAnalysis.test.ts:620 原地跳动旧单测为 0.240；样本高速 loose 段（seg17/18/30/31）为 0.289–0.472。
 */
export const LOOSE_DEPTH_SPREAD = 0.25;

/** 一路纵队在高采样率（sampleStep < 0.5s）下的最小时长（秒，R-10）；1 Hz 旧单测仍允许 1 帧。 */
const STACK_MIN_SECONDS = 0.8;

/** 单框纵队前后检查走出 / 躲入的时间窗口（秒）与最少需要沿中线露面的隐藏舞者数（设计稿 2.4 + R-10）。 */
const STACK_SINGLE_BOX_EMERGE_SECONDS = 2;
const STACK_SINGLE_BOX_MIN_EMERGED = 2;

/** 高采样率下 core-merge 接回瞬时晃动的最大空档（秒，R-05）；1 Hz 时最多接回 2 帧（保住 1 秒晃动单测）。 */
const CORE_BRIDGE_MAX_SECONDS = 0.5;

/**
 * 一帧里最多几位舞者可以没有编号而仍然出队形（缺的人停在最后一次确定的位置、标成不确定）。
 * 3 人以上允许 1 位，8 人允许 2 位，12 人起允许 3 位；1–2 人不允许。这是产品侧的取舍，没有研究数据支持。
 */
export function maxHeldDancersFor(expectedPeople: number): number {
  return expectedPeople < 3 ? 0 : Math.max(1, Math.floor(expectedPeople / 4));
}

/**
 * 基础修复派活单 B-5：6 人以上的大组，缺的人都在 FRESH_HELD_SECONDS 秒内露过面（短时被挡 / 认人留空）时，
 * 比 maxHeldDancersFor 多允许 1 位用「待确认」旧位置顶上（7 人 1 → 2，9 人 2 → 3，12 人 3 → 4）。
 * 缺的人里有超过 3 秒没露面的，仍按 maxHeldDancersFor：不靠太旧的位置造卡。5 人以下不变。
 */
export const FRESH_HELD_SECONDS = 3;
export const FRESH_HELD_MIN_PEOPLE = 6;
export function maxFreshHeldDancersFor(expectedPeople: number): number {
  const base = maxHeldDancersFor(expectedPeople);
  return expectedPeople >= FRESH_HELD_MIN_PEOPLE ? base + 1 : base;
}

/** 纵队前后多少秒内露面才算「从纵队里走出来的」；离纵队线多远（按人高）以内。 */
const COLUMN_EMERGE_SECONDS = 3;

const COLUMN_EMERGE_DISTANCE = 0.6;

const COLUMN_EMERGE_WINDOW = 0.5;

/**
 * 派活单 D1：纵队期间可见帧占纵队帧数 ≥ 这个比例、框底最低（离镜头最近）的人是领头人；
 * 纵队期间没露面、位置靠露面推出来的人不许排到他前面。
 */
export const COLUMN_LEADER_VISIBLE_SHARE = 0.5;
/** D1：两人框底差小于这么多个中位框高算平手，平手时纵队期间可见帧多的排前面。 */
export const COLUMN_TIE_HEIGHT_SHARE = 0.03;
/**
 * D1：露面推断不收和别的已编号人同帧框交叠（IoU）超过这个值的框（一人身上两个号）。放到 0.5 而不是 0.3：
 * 刚从纵队里走出来的人框本来就和领头人重叠，合成纵队 8.0–8.3 秒 IoU 0.82 → 0.39（调查复核）。
 */
export const COLUMN_EMERGE_MAX_IOU = 0.5;
/** 判「框是从邻帧借来的」：这一帧的候选框里没有和它几乎一样（IoU ≥ 这个值）的框。 */
const BORROWED_BOX_IOU = 0.9;

/**
 * 这个编号的框是不是从邻帧借来的（identityFrames.ts buildIdentityPoseFrames：某号这一帧没有标签就借前后 0.25 秒内的框）。
 * 这一帧没存候选框（旧数据）时分不出来，按不是借的算。
 */
export function isBorrowedBox(person: Pick<NativePosePerson, "bbox">, frame: Pick<NativePoseFrameDetection, "detectionCandidates">): boolean {
  const candidates = frame.detectionCandidates ?? [];
  if (candidates.length === 0 || !person.bbox) return false;
  return !candidates.some((candidate) => candidate.bbox && boxIou(candidate.bbox, person.bbox) >= BORROWED_BOX_IOU);
}

export interface ColumnFeetEntry {
  /** 脚底像素纵坐标（框底，越大越靠近镜头）。 */
  feet: number;
  /** 纵队期间（不含借来的框）露面的帧数。 */
  visibleFrames: number;
  /** true：纵队期间没露面，靠纵队前后露面推出来的。 */
  inferred: boolean;
}

export interface ColumnFeetDetail {
  entries: Map<number, ColumnFeetEntry>;
  /** 纵队期间的帧数。 */
  columnFrames: number;
  /** 纵队期间看得见的人框高的中位数（像素）。 */
  height: number;
}

/**
 * 纵队里每个人的脚底像素纵坐标（越大越靠近镜头），固定机位下不同时刻可以直接比。
 * 纵队期间露过面（包括探身）的人：纵队期间的中位数。从头到尾没露面的人：纵队结束后（不行再看开始前）几秒内第一次露面起 0.5 秒的中位数，
 * 且露面时离纵队线不超过 0.6 个人高；否则不给（推不出来）。
 * D1：从邻帧借来的框（isBorrowedBox）不算露面；推断露面时也不收和别的已编号人同帧 IoU > COLUMN_EMERGE_MAX_IOU 的框
 * （未命名编舞(5) 卡 3：15.0–15.5 秒的「2」框是借来的、或者就套在 3 号身上，量出来的其实是 3 号自己）。
 * 审查第 2 轮 S9：纵队窗口按 ±半个采样间隔对齐帧（sampleFps 不传时按总时长 ÷ (帧数 − 1) 估，见 samplingStepOf）。
 * 段的起止是 round2 过的，每秒 1 帧的旧文件帧时间是 7.007 这种三位小数，原来 ±1e-6 一帧都取不到，全员算「推不出」、按编号排。
 * 纵队前后的露面窗口也从这半个间隔以外算起，和纵队窗口不重叠（inColumnEmergeWindow）。
 */
export function columnFeetDetail(
  frames: NativePoseFrameDetection[],
  start: number,
  end: number,
  ids: number[],
  sampleFps?: number,
): ColumnFeetDetail {
  const entries = new Map<number, ColumnFeetEntry>();
  const half = 0.5 * samplingStepOf(frames, sampleFps);
  const inColumn = frames.filter((frame) => frame.timestamp >= start - half && frame.timestamp <= end + half);
  // 自己的框：不是借来的；也不收沿用旧框的 lost 人和没有框的人（不带候选框的旧格式帧里 isBorrowedBox 恒为 false，审查第 1 轮建议 5）。
  const own = (frame: NativePoseFrameDetection, id: number) =>
    frame.persons.filter((person) => person.targetDancerId === id && person.trackingState !== "lost" && Boolean(person.bbox) &&
      !isBorrowedBox(person, frame));
  const xs: number[] = [];
  const heights: number[] = [];
  const hidden: number[] = [];
  for (const id of ids) {
    const people = inColumn.flatMap((frame) => own(frame, id));
    if (people.length === 0) {
      hidden.push(id);
      continue;
    }
    const visibleFrames = inColumn.filter((frame) => own(frame, id).length > 0).length;
    entries.set(id, { feet: median(people.map((person) => person.bbox.y2)), visibleFrames, inferred: false });
    xs.push(...people.map((person) => person.footPoint.x));
    heights.push(...people.map((person) => person.bbox.y2 - person.bbox.y1));
  }
  if (xs.length === 0) return { entries, columnFrames: inColumn.length, height: 0 };
  const line = median(xs);
  const height = median(heights);
  // 露面推断可用的框：不是借来的，也不和这一帧别的已编号人的框大面积重叠。
  const usable = (frame: NativePoseFrameDetection, id: number) => own(frame, id).filter((person) =>
    !frame.persons.some((other) => other.targetDancerId !== undefined && other.targetDancerId !== id && other.bbox &&
      boxIou(other.bbox, person.bbox) > COLUMN_EMERGE_MAX_IOU));
  const emerge = (id: number, after: boolean) => {
    const near = frames.filter((frame) => inColumnEmergeWindow(frame.timestamp, start, end, half, after));
    if (!after) near.reverse();
    const firstAt = near.findIndex((frame) => usable(frame, id).length > 0);
    if (firstAt < 0) return undefined;
    const t0 = near[firstAt].timestamp;
    const people = near.filter((frame) => Math.abs(frame.timestamp - t0) <= COLUMN_EMERGE_WINDOW)
      .flatMap((frame) => usable(frame, id));
    const x = median(people.map((person) => person.footPoint.x));
    if (Math.abs(x - line) > COLUMN_EMERGE_DISTANCE * height) return undefined;
    return median(people.map((person) => person.bbox.y2));
  };
  for (const id of hidden) {
    const y = emerge(id, true) ?? emerge(id, false);
    if (y !== undefined) entries.set(id, { feet: y, visibleFrames: 0, inferred: true });
  }
  return { entries, columnFrames: inColumn.length, height };
}

/**
 * 纵队后（after）/ 前的露面窗口：从纵队窗口（±half，半个采样间隔）的边上往外 COLUMN_EMERGE_SECONDS 秒，不含纵队窗口本身。
 * 审查第 2 轮 S9 / 收尾 F3：每秒 1 帧时纵队那一帧（如 7.007，段起止 round2 成 7.01）落在纵队窗口里，不再同时落进「纵队前露面」窗口；
 * 往外数的 3 秒也从纵队窗口的边上算起（7.01 − 0.5 − 3 = 3.51，4.007 那一帧还在窗口里）。
 */
export function inColumnEmergeWindow(t: number, start: number, end: number, half: number, after: boolean): boolean {
  return after
    ? t > end + half && t <= end + half + COLUMN_EMERGE_SECONDS
    : t < start - half && t >= start - half - COLUMN_EMERGE_SECONDS;
}

/** 纵队里每个人的脚底像素纵坐标（见 columnFeetDetail）。推不出来的人不在里面。 */
export function columnFeet(
  frames: NativePoseFrameDetection[], start: number, end: number, ids: number[], sampleFps?: number,
): Map<number, number> {
  return new Map([...columnFeetDetail(frames, start, end, ids, sampleFps).entries].map(([id, entry]) => [id, entry.feet]));
}

export interface ColumnOrder {
  /** 从前（离镜头近）到后的编号。 */
  order: number[];
  /** 位置是推出来的人（纵队期间没露面）。 */
  inferred: number[];
  /** 推不出来、排在最后的人。 */
  unknown: number[];
  /** 领头人（没有满足条件的人时为 undefined）。 */
  leader?: number;
}

/**
 * 派活单 D1：一列的前后顺序。
 * 1. 按框底从低（近）到高（远）排；两人框底差 < COLUMN_TIE_HEIGHT_SHARE × 中位框高算平手，平手时纵队期间可见帧多的排前面；
 * 2. 领头人：纵队期间可见帧 ≥ COLUMN_LEADER_VISIBLE_SHARE、框底最低的人；推出来的人排在他前面的，挪到紧跟在他后面；
 * 3. 推不出来的人按编号排在最后。
 * sampleFps：纵队窗口按 ±半个采样间隔对齐帧（见 columnFeetDetail）。
 */
export function columnOrderOf(
  frames: NativePoseFrameDetection[], start: number, end: number, ids: number[], sampleFps?: number,
): ColumnOrder {
  const { entries, columnFrames, height } = columnFeetDetail(frames, start, end, ids, sampleFps);
  const known = ids.filter((id) => entries.has(id));
  const unknown = ids.filter((id) => !entries.has(id)).sort((a, b) => a - b);
  const feet = (id: number) => entries.get(id)!.feet;
  const visible = (id: number) => entries.get(id)!.visibleFrames;
  const order = [...known].sort((a, b) => feet(b) - feet(a) || a - b);
  const tolerance = COLUMN_TIE_HEIGHT_SHARE * height;
  // 平手的相邻两人按可见帧多少调换；反复扫到不再变（冒泡，人数 ≤ 15）。
  for (let pass = 0; pass < order.length; pass += 1) {
    let swapped = false;
    for (let k = 0; k + 1 < order.length; k += 1) {
      const a = order[k];
      const b = order[k + 1];
      if (Math.abs(feet(a) - feet(b)) < tolerance && visible(b) > visible(a)) {
        order[k] = b;
        order[k + 1] = a;
        swapped = true;
      }
    }
    if (!swapped) break;
  }
  const leaders = known.filter((id) => !entries.get(id)!.inferred && columnFrames > 0 &&
    visible(id) >= COLUMN_LEADER_VISIBLE_SHARE * columnFrames - 1e-9);
  const leader = leaders.length > 0 ? leaders.reduce((best, id) => (feet(id) > feet(best) ? id : best)) : undefined;
  let finalOrder = order;
  if (leader !== undefined) {
    const at = order.indexOf(leader);
    const ahead = order.slice(0, at).filter((id) => entries.get(id)!.inferred);
    if (ahead.length > 0) {
      const rest = order.filter((id) => !ahead.includes(id));
      const leaderAt = rest.indexOf(leader);
      finalOrder = [...rest.slice(0, leaderAt + 1), ...ahead, ...rest.slice(leaderAt + 1)];
    }
  }
  return {
    order: [...finalOrder, ...unknown],
    inferred: known.filter((id) => entries.get(id)!.inferred).sort((a, b) => a - b),
    unknown,
    ...(leader !== undefined ? { leader } : {}),
  };
}

/**
 * 派活单 B1 第 4 条的开关：前后深度归一的「人高」改用髋到踝长度 × 2.1（true），还是仍用人框高（false，派活单 A 及以前）。
 * 现在关着。实测（.workflow/formation-quality/31-backend-result-b.md「B1」）：髋到踝 × 2.1 在手机文件上比框高小 5–21%
 * （未命名编舞(5) 各段中位 0.97–1.21 倍），深度整体被放大，前后反而更敏感；主人认可的卡 4（19.4–24.8 前 2 后 3）
 * 在前 2 后 3 和 2-1-2 之间只差 0.002 的代价，翻成 2-1-2；卡 15 并进 16 的合并也被拆开（146.6–153.8 / 154.3–156.6）。
 */
export let DEPTH_NORM_BY_BODY_LENGTH = false;
/** 测试 / 回放对照用：切换上面的开关，返回原值。 */
export function setDepthNormByBodyLength(on: boolean): boolean {
  const previous = DEPTH_NORM_BY_BODY_LENGTH;
  DEPTH_NORM_BY_BODY_LENGTH = on;
  return previous;
}

/**
 * 前后深度归一用的「人高」（派活单 B1）：开关 DEPTH_NORM_BY_BODY_LENGTH 打开时用髋到踝长度 × 2.1（bodyPoints.ts estimatedHeightOf，
 * 没有可信髋、踝关键点时用人框高），关着时用人框高。人框高会被甩头发、举手撑大（主人 2026-11-30：不能拿框高直接当身高）。
 * relativeDepths、段内补位（autoFormationAnalysis analyzeSegmentDepths）和测量误差（estimateFootDepthError /
 * segmentDancerDepthErrors）都用这一个口径，深度和误差才是同一把尺。
 */
export function depthNormHeightOf(person: Pick<NativePosePerson, "keypoints" | "bbox" | "footPoint">): number {
  return DEPTH_NORM_BY_BODY_LENGTH ? estimatedHeightOf(person) : person.bbox.y2 - person.bbox.y1;
}

/**
 * 每位舞者在这些抽样帧上「按人高归一的前后位置」：人框底边的像素纵坐标（取各帧中位数）÷ 所有人「人高」的中位数
 * （depthNormHeightOf：髋到踝 × 2.1，没有关键点时用框高）。
 * 越大越靠近镜头。用几帧的中位数是为了压掉单帧的抖动。分子仍用框底：头发和手臂几乎不影响框底。
 */
export function relativeDepths(
  frames: NativePoseFrameDetection[],
  timestamps: number[],
  /** 派活单 C 第 1 条：给了就在全员蹲地时改用站立身高做分母（见 crouchedStandingHeight）。 */
  tall?: ReferenceHeights,
): Map<number, number> {
  const bottoms = new Map<number, number[]>();
  const heights: number[] = [];
  for (const frame of frames) {
    if (!timestamps.some((time) => Math.abs(time - frame.timestamp) < 0.02)) continue;
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const list = bottoms.get(person.targetDancerId) ?? [];
      list.push(person.bbox.y2);
      bottoms.set(person.targetDancerId, list);
      heights.push(depthNormHeightOf(person));
    }
  }
  const out = new Map<number, number>();
  const height = crouchedStandingHeight(frames, timestamps, tall) ?? (heights.length ? median(heights) : 0);
  if (!(height > 0)) return out;
  for (const [dancer, list] of bottoms) out.set(dancer, median(list) / height);
  return out;
}

/**
 * 派活单 C 第 1 条：蹲 / 坐 / 趴地时按人高归一深度的分母。给了 tall（referenceHeights，前后 5 秒的站立身高）而且这些帧里
 * 全员中位「人高 ÷ 站立身高」（人高 = depthNormHeightOf，现在是框高）< CROUCH_RATIO 时，返回站立身高的中位数；
 * 否则 undefined（照旧用人高中位数）。蹲下后框高缩到一半左右，同样几像素的前后差被放大一倍（tippytoes 175.4 秒全员趴地一横排
 * 被吸成深 V）。比的是框高不是髋到踝：趴地、坐地时腿伸着，髋到踝几乎不短（那一段 0.6–0.75，crouchedDancers 有时认不出），
 * 框高只剩 0.55–0.6；站着时框高 ÷ 站立身高 ≈ 1.0–1.2，远离门槛。
 * relativeDepths 和段内补位（autoFormationAnalysis analyzeSegmentDepths）共用，深度才是同一把尺。
 * 站立身高是髋到踝 × 2.1 的口径，比框高小 5–21%（见 DEPTH_NORM_BY_BODY_LENGTH），蹲地段的深度因此比站着时略大一点，远小于原来的一倍。
 */
export function crouchedStandingHeight(
  frames: NativePoseFrameDetection[],
  timestamps: number[],
  tall?: ReferenceHeights,
): number | undefined {
  if (!tall) return undefined;
  const postures: number[] = [];
  const standing: number[] = [];
  // tall 按帧对象存；清洗过的帧（cleanDepthFramesForSegment）是新对象，按时刻对回去。
  const byTime = new Map([...tall].map(([frame, refs]) => [Math.round(frame.timestamp * 100), refs]));
  for (const frame of frames) {
    if (!timestamps.some((time) => Math.abs(time - frame.timestamp) < 0.02)) continue;
    const refs = tall.get(frame) ?? byTime.get(Math.round(frame.timestamp * 100));
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const refH = refs?.get(person.targetDancerId);
      const own = depthNormHeightOf(person);
      if (refH !== undefined && refH > 0 && own > 0) {
        postures.push(own / refH);
        standing.push(refH);
      }
    }
  }
  return postures.length > 0 && median(postures) < CROUCH_RATIO ? median(standing) : undefined;
}

function quantileOf(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/**
 * 派活单 D1.1：稳态低分位框高（像素），作为前后深度的第二辅助信号。
 * 只保留满足以下全部条件的帧，再取 25% 分位数（至少 2 个稳帧才输出）：
 * 1. 未丢失、未被前景框交叠超过 OVERLAP_FOOT_THRESHOLD (0.25)、未蹲下（h / refH ≥ CROUCH_RATIO）；
 * 2. 框高不超过 BOX_HEIGHT_MAX_REF_RATIO × 参考身高（剔除举手、甩发撑大）；
 * 3. 宽高比 w / h ≤ BOX_HEIGHT_MAX_ASPECT（剔除张开手臂）；
 * 4. 窗口内相邻帧框高变化 < BOX_HEIGHT_STABLE_STEP (5%)。
 */
export function stableBoxHeightDepths(
  frames: NativePoseFrameDetection[],
  timestamps: number[],
  tall?: ReferenceHeights,
): Map<number, number> {
  const windowFrames = frames
    .filter((frame) => timestamps.some((time) => Math.abs(time - frame.timestamp) < 0.02))
    .sort((a, b) => a.timestamp - b.timestamp);
  const series = new Map<number, Array<{ h: number; eligible: boolean }>>();
  for (const frame of windowFrames) {
    for (const person of frame.persons) {
      const id = person.targetDancerId;
      if (id === undefined || person.trackingState === "lost" || !person.bbox) continue;
      const bodyLen = bodyLengthOf(person);
      const boxH = person.bbox.y2 - person.bbox.y1;
      const w = person.bbox.x2 - person.bbox.x1;
      const h = bodyLen !== null ? bodyLen * BODY_LENGTH_TO_HEIGHT_RATIO : boxH;
      if (!(h > 0) || !(w > 0)) continue;
      const refH = tall?.get(frame)?.get(id) ?? h;
      const ov = foregroundOverlapOf(person, frame);
      const aspectOk = bodyLen !== null ? true : w / h <= BOX_HEIGHT_MAX_ASPECT;
      const eligible =
        ov <= OVERLAP_FOOT_THRESHOLD &&
        h / refH >= CROUCH_RATIO &&
        h <= BOX_HEIGHT_MAX_REF_RATIO * refH &&
        aspectOk;
      const list = series.get(id) ?? [];
      list.push({ h, eligible });
      series.set(id, list);
    }
  }
  const out = new Map<number, number>();
  for (const [id, list] of series) {
    const stable: number[] = [];
    for (let i = 0; i < list.length; i += 1) {
      if (!list[i].eligible) continue;
      const cur = list[i].h;
      const prev = i > 0 ? list[i - 1].h : null;
      const next = i + 1 < list.length ? list[i + 1].h : null;
      const okPrev = prev !== null && Math.abs(cur - prev) / Math.max(cur, prev) < BOX_HEIGHT_STABLE_STEP;
      const okNext = next !== null && Math.abs(cur - next) / Math.max(cur, next) < BOX_HEIGHT_STABLE_STEP;
      if (okPrev || okNext) stable.push(cur);
    }
    if (stable.length >= 2) {
      out.set(id, quantileOf(stable, BOX_HEIGHT_QUANTILE));
    }
  }
  return out;
}

/**
 * 派活单 D1.2：用视频里真正站定（core）段内部非蹲伏帧中同一人框底 y2 的抖动（1.4826 × MAD ÷ 框高中位数）
 * 估测全片站定脚点前后测量误差（按人高归一）。样本不足时返回 0（保持静态分排门槛）。
 */
export function estimateFootDepthError(
  sortedFrames: NativePoseFrameDetection[],
  segments: ReadonlyArray<Pick<AutoFormationSegment, "startTime" | "endTime" | "holdSource" | "stacked" | "dancers"> &
    Partial<Pick<AutoFormationSegment, "sourceFrameTimestamps">>>,
  tall?: ReferenceHeights,
): number {
  const sigmas: number[] = [];
  for (const seg of segments) {
    if (seg.stacked || (seg.holdSource && seg.holdSource !== "core")) continue;
    const innerStart = seg.startTime + 0.3 - 0.02;
    const innerEnd = seg.endTime - 0.3 + 0.02;
    // 只用段的来源帧（站定核心帧）：合并进来的宽松段 / 排法站定段只延长了起止，来回摆的帧不该放大测量误差（2026-12-01）。
    const sources = seg.sourceFrameTimestamps;
    const isSource = sourceMatcher(sources);
    const segFrames = sortedFrames.filter(
      (frame) => frame.timestamp >= innerStart && frame.timestamp <= innerEnd && isSource(frame.timestamp),
    );
    if (segFrames.length < 5) continue;
    const heights = segFrames.flatMap((frame) =>
      frame.persons
        .filter((person) => person.trackingState !== "lost" && person.bbox)
        .map((person) => depthNormHeightOf(person))
        .filter((h) => h > 0),
    );
    const medH = heights.length > 0 ? median(heights) : 0;
    if (!(medH > 0)) continue;
    const ids = new Set<number>(seg.dancers.map((d) => d.id));
    for (const id of ids) {
      const y2s: number[] = [];
      for (const frame of segFrames) {
        const person = frame.persons.find((p) => p.targetDancerId === id && p.trackingState !== "lost" && p.bbox);
        if (!person) continue;
        const h = person.bbox.y2 - person.bbox.y1;
        const refH = tall?.get(frame)?.get(id) ?? h;
        if (!(h > 0) || !(refH > 0) || h / refH < CROUCH_RATIO) continue;
        y2s.push(person.bbox.y2);
      }
      if (y2s.length >= 5) {
        const m = median(y2s);
        sigmas.push((1.4826 * median(y2s.map((v) => Math.abs(v - m)))) / medH);
      }
    }
  }
  return sigmas.length >= 5 ? median(sigmas) : 0;
}

/**
 * 派活单 D1.2：计算单个站定段内每位舞者的站定脚点前后测量误差（按人高归一），
 * 取 max(videoFloor, 站位子窗口 MADσ, 段内非蹲伏帧 MADσ)。
 */
export function segmentDancerDepthErrors(
  sortedFrames: NativePoseFrameDetection[],
  segment: Pick<AutoFormationSegment, "startTime" | "endTime" | "positionFrameTimestamps" | "sourceFrameTimestamps" | "dancers">,
  tall: ReferenceHeights | undefined,
  videoFloor: number,
): Map<number, number> {
  const out = new Map<number, number>();
  const primaryTs = Array.isArray(segment.positionFrameTimestamps) && segment.positionFrameTimestamps.length > 0
    ? segment.positionFrameTimestamps
    : segment.sourceFrameTimestamps;
  const posFrames = sortedFrames.filter((frame) =>
    primaryTs.some((time) => Math.abs(time - frame.timestamp) < 0.02),
  );
  // 只用段的来源帧（同 estimateFootDepthError，2026-12-01）：合并进来的宽松段 / 排法站定段只延长了起止，来回摆的帧不算测量误差。
  const sources = segment.sourceFrameTimestamps;
  const isSource = sourceMatcher(sources);
  const segFrames = sortedFrames.filter(
    (frame) => frame.timestamp >= segment.startTime - 0.02 && frame.timestamp <= segment.endTime + 0.02 &&
      isSource(frame.timestamp),
  );
  const heights = (posFrames.length > 0 ? posFrames : segFrames).flatMap((frame) =>
    frame.persons
      .filter((person) => person.trackingState !== "lost" && person.bbox)
      .map((person) => depthNormHeightOf(person))
      .filter((h) => h > 0),
  );
  const medH = heights.length > 0 ? median(heights) : 0;
  for (const dancer of segment.dancers) {
    if (!(medH > 0)) {
      out.set(dancer.id, videoFloor);
      continue;
    }
    const collectY2 = (pool: NativePoseFrameDetection[]) =>
      pool.flatMap((frame) => {
        const p = frame.persons.find((item) => item.targetDancerId === dancer.id && item.trackingState !== "lost" && item.bbox);
        if (!p) return [];
        const h = p.bbox.y2 - p.bbox.y1;
        const refH = tall?.get(frame)?.get(dancer.id) ?? h;
        return h > 0 && refH > 0 && h / refH >= CROUCH_RATIO ? [p.bbox.y2] : [];
      });
    const posY2 = collectY2(posFrames);
    const segY2 = collectY2(segFrames);
    // 中位数先算好再求 MAD（返工 2：原来在 map 里每个元素都重算一次中位数，排法站定段并进来后一段可达上千帧，变成 O(n² log n)）。
    const madSigma = (values: number[]) => {
      const center = median(values);
      return (1.4826 * median(values.map((v) => Math.abs(v - center)))) / medH;
    };
    const winSig = posY2.length >= 3 ? madSigma(posY2) : 0;
    const segSig = segY2.length >= 5 ? madSigma(segY2) : 0;
    out.set(dancer.id, Math.max(videoFloor, winSig, segSig));
  }
  return out;
}

/**
 * 「这一帧是不是段的来源帧」：来源帧时间戳是 round2 过的，按 0.01 秒取整放进 Set，查本帧和相邻 ±0.01 秒（审查建议 5：
 * 原来每帧对整串来源帧线性比较，180 秒的段约 1800 × 1800 次）。没有来源帧时全部算。
 */
function sourceMatcher(sources: readonly number[] | undefined): (time: number) => boolean {
  if (!sources || sources.length === 0) return () => true;
  const keys = new Set(sources.map((t) => Math.round(t * 100)));
  return (time) => {
    const key = Math.round(time * 100);
    return keys.has(key) || keys.has(key - 1) || keys.has(key + 1);
  };
}

/** 站位差里前后方向的权重：前后挪一点在画面里只有几个像素，但对队形的意义和左右挪一大步一样。 */
export const DEPTH_WEIGHT = 5;

/**
 * 两帧算同一个队形的站位差上限（按人高归一，前后加权，所有人取平均）。
 * 三段真机视频上：同一个队形内的帧互相之间 ≤ 0.18，换了队形的 ≥ 0.30。
 */
export const SAME_FORMATION_DISTANCE = 0.22;

/**
 * 单独一个人两帧之间的站位差上限（同样按人高归一、前后乘 5）。
 * 只看平均值时，一个人走到新位置、其余人不动，会被摊薄成很小的站位差而算成同一个队形；所以每个人也要各自在这个范围内。
 */
export const ONE_DANCER_DISTANCE = 0.6;

/**
 * 历史常量：2026-11-18 曾用于 gap === 0 的 core-merge 放宽，2026-11-29 按 R-05 已取消放宽，保留导出避免破坏外部引用。
 */
export const ADJACENT_FORMATION_DISTANCE = 0.3;

/** 比较站位时每个人的脚点先取前后这么多秒内的中位数，压掉检测抖动和起跳（每秒 10 帧时是前后各 2 帧，每秒 1 帧时不起作用）。 */
const POSITION_SMOOTH_SECONDS = 0.2;

/** 每帧里每位舞者的脚点在前后 POSITION_SMOOTH_SECONDS 秒内的中位数。 */
export function smoothFootPoints(sorted: NativePoseFrameDetection[]): Map<NativePoseFrameDetection, Map<number, NativePosePoint>> {
  const out = new Map<NativePoseFrameDetection, Map<number, NativePosePoint>>();
  let from = 0;
  let to = 0;
  sorted.forEach((frame, index) => {
    while (sorted[from].timestamp < frame.timestamp - POSITION_SMOOTH_SECONDS - 1e-6) from += 1;
    if (to < index) to = index;
    while (to + 1 < sorted.length && sorted[to + 1].timestamp <= frame.timestamp + POSITION_SMOOTH_SECONDS + 1e-6) to += 1;
    const points = new Map<number, NativePosePoint>();
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let j = from; j <= to; j += 1) {
        const other = sorted[j].persons.find((item) => item.targetDancerId === person.targetDancerId);
        if (!other) continue;
        xs.push(other.footPoint.x);
        ys.push(other.footPoint.y);
      }
      points.set(person.targetDancerId, { x: median(xs), y: median(ys) });
    }
    out.set(frame, points);
  });
  return out;
}

/**
 * 按人高归一时用的「人高」：这位舞者前后 HEIGHT_WINDOW_SECONDS 秒内人框高的 HEIGHT_PERCENTILE 分位。
 * 不用这一帧自己的框高：蹲下、躺地、大跨步时框高会缩到一半甚至更少，按它归一会把脚下没动的人算成走了一大步，
 * 把同一个队形切开（studio-10 第 23–30 秒有人蹲下、第 86–90 秒全体躺地，都被当成了过渡）。
 */
export const HEIGHT_WINDOW_SECONDS = 5;

const HEIGHT_PERCENTILE = 0.9;

export type ReferenceHeights = Map<NativePoseFrameDetection, Map<number, number>>;

export function referenceHeights(sorted: NativePoseFrameDetection[]): ReferenceHeights {
  const series = new Map<number, Array<{ t: number; h: number }>>();
  for (const frame of sorted) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const h = estimatedHeightOf(person);
      if (!(h > 0)) continue;
      const list = series.get(person.targetDancerId) ?? [];
      list.push({ t: frame.timestamp, h });
      series.set(person.targetDancerId, list);
    }
  }
  const lookup = new Map<number, Map<number, number>>();
  for (const [dancer, list] of series) {
    const byTime = new Map<number, number>();
    let from = 0;
    let to = 0;
    list.forEach((sample, index) => {
      while (list[from].t < sample.t - HEIGHT_WINDOW_SECONDS - 1e-6) from += 1;
      if (to < index) to = index;
      while (to + 1 < list.length && list[to + 1].t <= sample.t + HEIGHT_WINDOW_SECONDS + 1e-6) to += 1;
      const heights = list.slice(from, to + 1).map((item) => item.h).sort((a, b) => a - b);
      byTime.set(sample.t, heights[Math.min(heights.length - 1, Math.floor(HEIGHT_PERCENTILE * heights.length))]);
    });
    lookup.set(dancer, byTime);
  }
  const out: ReferenceHeights = new Map();
  for (const frame of sorted) {
    const heights = new Map<number, number>();
    for (const person of frame.persons) {
      const h = person.targetDancerId === undefined ? undefined : lookup.get(person.targetDancerId)?.get(frame.timestamp);
      if (h !== undefined) heights.set(person.targetDancerId!, h);
    }
    out.set(frame, heights);
  }
  return out;
}

/** 找出这一帧里姿态不是站立（框高 ÷ 参考身高 < CROUCH_RATIO）的舞者编号（R-07）。 */
export function crouchedDancers(
  frame: NativePoseFrameDetection,
  refHeights: Map<number, number> | undefined,
): Set<number> {
  const crouched = new Set<number>();
  if (!refHeights) return crouched;
  for (const person of frame.persons) {
    if (person.targetDancerId === undefined || person.trackingState === "lost" || !person.bbox) continue;
    const h = estimatedHeightOf(person);
    const refH = refHeights.get(person.targetDancerId);
    if (refH && refH > 0 && h > 0 && h / refH < CROUCH_RATIO) {
      crouched.add(person.targetDancerId);
    }
  }
  return crouched;
}

/** 一帧全员中位姿态比（身高 ÷ 参考身高）；没有人或无参考高时返回 1。 */
function framePostureRatio(
  frame: NativePoseFrameDetection,
  refHeights: Map<number, number> | undefined,
): number {
  const ratios: number[] = [];
  for (const person of frame.persons) {
    if (person.targetDancerId === undefined || person.trackingState === "lost" || !person.bbox) continue;
    const h = estimatedHeightOf(person);
    const refH = refHeights?.get(person.targetDancerId);
    if (refH && refH > 0 && h > 0) ratios.push(h / refH);
  }
  return ratios.length > 0 ? median(ratios) : 1;
}

/** 相邻抽样帧的典型间隔（秒）；算不出来时按每秒 1 帧。 */
function sampleStep(sorted: NativePoseFrameDetection[]): number {
  const steps = sorted.slice(1).map((frame, index) => frame.timestamp - sorted[index].timestamp).filter((step) => step > 0);
  return steps.length ? median(steps) : 1;
}

/** 均匀挑出至多 limit 个元素（保留首尾）。 */
function evenly<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  return Array.from({ length: limit }, (_, index) => items[Math.round((index * (items.length - 1)) / (limit - 1))]);
}

/**
 * 基础修复派活单 B-2：大组（在场 ≥ LARGE_GROUP_MIN_PEOPLE 人）里个别人的局部小动作不再一票否决「同一个队形」：
 * 每 6 人里最多 1 人可以超过单人上限（ONE_DANCER_DISTANCE 等），但不能超过 LARGE_GROUP_OUTLIER_DISTANCE（7 人起 0.75 个人高，6 人仍为 1）。
 * 走远了（> 1 人高）的照样切开。5 人以下和原来一样取最大值。
 * 用在：core 段聚类与相邻 core 段并段（frameDistanceBetween.robustWorst）、独立宽松段首尾 1/3 校验、排法站定通道去平移后的单人残差。
 * 实测只有排法站定通道这一处在全部视频上起作用（mascara 90–96、shootingstar 75.8–78.2 / 178.7–180.8 秒补回，都在人工列的漏卡时段里）；
 * core 段卡在站定速度门限上，放宽单人上限不改变任何一段。宽松段（sameArrangement）试过同样放宽，studio-06 反而少一张卡，没用。
 */
export const LARGE_GROUP_MIN_PEOPLE = 6;
export const LARGE_GROUP_OUTLIER_DISTANCE = 0.75;

/** 见 LARGE_GROUP_MIN_PEOPLE：去掉允许的少数局部动作后的单人最大值（被去掉的人超过 LARGE_GROUP_OUTLIER_DISTANCE 时返回它）。 */
export function robustWorstOf(values: number[]): number {
  if (values.length === 0) return -Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  const top = sorted[sorted.length - 1];
  const allowed = sorted.length >= LARGE_GROUP_MIN_PEOPLE ? Math.floor(sorted.length / LARGE_GROUP_MIN_PEOPLE) : 0;
  if (allowed === 0 || top > (values.length > LARGE_GROUP_MIN_PEOPLE ? LARGE_GROUP_OUTLIER_DISTANCE : 1) + 1e-9) return top;
  return sorted[sorted.length - 1 - allowed];
}

export interface FrameLayoutDistance {
  displacement: number;
  shape: number;
  layout: number;
  worst: number;
  /** 大组去掉个别局部小动作后的单人最大值（见 robustWorstOf）；5 人以下等于 worst。 */
  robustWorst: number;
}

/**
 * 比较两帧里共同舞者的画面站位差（按人高归一、前后乘 DEPTH_WEIGHT）。
 * 供 frameMotionOf 与相邻队形合并（R-04）共用。
 */
export function frameDistanceBetween(
  a: NativePoseFrameDetection,
  b: NativePoseFrameDetection,
  tall?: ReferenceHeights,
  smoothed?: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>,
): FrameLayoutDistance | null {
  const displacement: number[] = [];
  const moves: Array<{ dx: number; dy: number }> = [];
  const shape: number[] = [];
  for (const person of a.persons) {
    const other = b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    if (!other || person.targetDancerId === undefined) continue;
    const heightA = person.bbox.y2 - person.bbox.y1;
    const heightB = other.bbox.y2 - other.bbox.y1;
    const height = ((tall?.get(a)?.get(person.targetDancerId) ?? heightA) + (tall?.get(b)?.get(person.targetDancerId) ?? heightB)) / 2;
    if (!(height > 0)) continue;
    const dx = person.footPoint.x - other.footPoint.x;
    const dy = person.footPoint.y - other.footPoint.y;
    displacement.push(Math.hypot(dx, dy) / height);
    const footA = smoothed?.get(a)?.get(person.targetDancerId) ?? person.footPoint;
    const footB = smoothed?.get(b)?.get(person.targetDancerId) ?? other.footPoint;
    moves.push({ dx: (footA.x - footB.x) / height, dy: (footA.y - footB.y) / height });
    shape.push((Math.abs((person.bbox.x2 - person.bbox.x1) - (other.bbox.x2 - other.bbox.x1)) + Math.abs(heightA - heightB)) / height);
  }
  const dists = moves.map((move) => Math.hypot(move.dx, DEPTH_WEIGHT * move.dy));
  return displacement.length ? {
    displacement: Math.max(...displacement), shape: median(shape),
    layout: dists.reduce((sum, value) => sum + value, 0) / dists.length,
    worst: Math.max(...dists),
    robustWorst: robustWorstOf(dists),
  } : null;
}

/**
 * 把抽样帧分成「站定段」，并给每帧一个稳不稳的分数。全部按人高归一，不依赖舞台校准。
 *
 * 2026-11-29 升级：
 * - 进段先过半窗速度门限（左半窗 [t - 0.5, t] 与右半窗 [t, t + 0.5] 任一有效侧同时满足 netLayoutSpeed ≤ NET_SPEED_LIMIT
 *   与平滑脚速 rawFootSpeed ≤ RAW_SPEED_LIMIT，采样 ≥ 0.5s 时跳过脚速检查；全员中位 postureRatio < CROUCH_RATIO 时改用
 *   CROUCH_RAW_SPEED_LIMIT，静止蹲姿仍出队形），未过门限则 hold = null，自然隔开前后队形。
 * - 稳度分 calmness 改用双侧 ±0.5s 窗口：rawFootSpeed + 框形变化率 + 0.5 × netLayoutSpeed + 2 × max(0, 0.85 - postureRatio)。
 * - 宽松段（loose）收紧整组平移与前后离散度，独立成段须前 1/3 与后 1/3 中位站位差 ≤ SAME_FORMATION_DISTANCE 且中位净速受限。
 * - 单框纵队须前后 2 秒内至少 2 名隐藏舞者贴着中线走出/躲入；高采样率下纵队至少持续 0.5 秒。
 */
export function frameMotionOf(
  frames: NativePoseFrameDetection[],
  expectedPeople?: number,
  adjacentUntil = Infinity,
  recheck?: readonly AutoFormationSegment[],
): Map<number, FrameMotion> {
  const sorted = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const smoothed = smoothFootPoints(sorted);
  const tall = referenceHeights(sorted);
  const step = sampleStep(sorted);
  const highFps = step < 0.5;
  // 「隔几帧还能并」按秒算，换抽样率时含义不变（每秒 1 帧时就是 2 帧）。
  const maxGapFrames = Math.max(1, Math.round(MERGE_GAP_SECONDS / step));
  // R-05：高采样率下 core-merge 只接回 ≤ 0.5s 的瞬时晃动；1 Hz 下最多接回 2 帧。
  const maxCoreBridgeFrames = highFps ? Math.max(2, Math.round(CORE_BRIDGE_MAX_SECONDS / step)) : maxGapFrames;

  // 试过「整组一起平移不算换队形」（2026-11-14）：能补上第三段视频 48–73 秒的空档，
  // 但会把用户指出是换位中的画面（第二段 125 秒）重新算成队形，加上限后结果随上限大幅摆动，所以没有采用。
  // 2026-11-29 的窗口速度门限与该旧尝试不同：这里不是放宽整组平移，而是用净位移速度与脚速拦下持续走位。
  const between = (a: NativePoseFrameDetection, b: NativePoseFrameDetection) =>
    frameDistanceBetween(a, b, tall, smoothed);

  // 相邻帧脚速（人高 / 秒）与框形变化率（人高 / 秒）：
  // - adjSmoothRawRate（先 0.2s 中位数平滑，R-08）用于进段速度门限，防止单帧检测抖动打断站定段；
  // - adjRawRate（未平滑原始脚点）用于双侧稳度分 calmness，让代表时刻避开单帧起跳 / 抖动帧。
  const adjSmoothRawRate: Array<number | null> = new Array(Math.max(0, sorted.length - 1)).fill(null);
  const adjRawRate: Array<number | null> = new Array(Math.max(0, sorted.length - 1)).fill(null);
  const adjShapeRate: Array<number | null> = new Array(Math.max(0, sorted.length - 1)).fill(null);
  for (let k = 0; k + 1 < sorted.length; k += 1) {
    const a = sorted[k];
    const b = sorted[k + 1];
    const dt = b.timestamp - a.timestamp;
    if (!(dt > 0)) continue;
    const smoothDists: number[] = [];
    const rawDists: number[] = [];
    const shapes: number[] = [];
    for (const person of a.persons) {
      if (person.targetDancerId === undefined) continue;
      const other = b.persons.find((item) => item.targetDancerId === person.targetDancerId);
      if (!other) continue;
      const heightA = person.bbox.y2 - person.bbox.y1;
      const heightB = other.bbox.y2 - other.bbox.y1;
      const height = ((tall.get(a)?.get(person.targetDancerId) ?? heightA) + (tall.get(b)?.get(person.targetDancerId) ?? heightB)) / 2;
      if (!(height > 0)) continue;
      const footA = smoothed.get(a)?.get(person.targetDancerId) ?? person.footPoint;
      const footB = smoothed.get(b)?.get(person.targetDancerId) ?? other.footPoint;
      smoothDists.push(Math.hypot(footA.x - footB.x, footA.y - footB.y) / height / dt);
      rawDists.push(Math.hypot(person.footPoint.x - other.footPoint.x, person.footPoint.y - other.footPoint.y) / height / dt);
      shapes.push((Math.abs((person.bbox.x2 - person.bbox.x1) - (other.bbox.x2 - other.bbox.x1)) + Math.abs(heightA - heightB)) / height / dt);
    }
    if (smoothDists.length > 0) adjSmoothRawRate[k] = smoothDists.reduce((s, v) => s + v, 0) / smoothDists.length;
    if (rawDists.length > 0) adjRawRate[k] = rawDists.reduce((s, v) => s + v, 0) / rawDists.length;
    if (shapes.length > 0) adjShapeRate[k] = median(shapes);
  }

  const medianLayoutOf = (subset: NativePoseFrameDetection[]) => {
    const xs = new Map<number, number[]>();
    const ys = new Map<number, number[]>();
    const hs = new Map<number, number[]>();
    for (const frame of subset) {
      for (const person of frame.persons) {
        if (person.targetDancerId === undefined) continue;
        const id = person.targetDancerId;
        const foot = smoothed.get(frame)?.get(id) ?? person.footPoint;
        const h = tall.get(frame)?.get(id) ?? (person.bbox.y2 - person.bbox.y1);
        if (!(h > 0)) continue;
        xs.set(id, [...(xs.get(id) ?? []), foot.x]);
        ys.set(id, [...(ys.get(id) ?? []), foot.y]);
        hs.set(id, [...(hs.get(id) ?? []), h]);
      }
    }
    const pos = new Map<number, { x: number; y: number; h: number }>();
    for (const [id, xList] of xs) {
      pos.set(id, { x: median(xList), y: median(ys.get(id)!), h: median(hs.get(id)!) });
    }
    return pos;
  };

  /** D-03：宽窗两半窗 [lo, mid] 与 [mid, hi] 有效帧中位脚点差 ÷ 两半窗中心时间差，抗非整周期原地律动且不被单帧空检打成 Infinity。 */
  const wideHalfWindowNetSpeed = (lo: number, hi: number): number | null => {
    if (hi <= lo) return null;
    const mid = Math.floor((lo + hi) / 2);
    const secondStart = hi - lo === 1 ? hi : mid;
    const firstHalf = sorted.slice(lo, mid + 1).filter((f) => f.persons.length > 0);
    const secondHalf = sorted.slice(secondStart, hi + 1).filter((f) => f.persons.length > 0);
    if (firstHalf.length === 0 || secondHalf.length === 0) return null;
    const firstPos = medianLayoutOf(firstHalf);
    const secondPos = medianLayoutOf(secondHalf);
    const dists: number[] = [];
    for (const [id, p1] of firstPos) {
      const p2 = secondPos.get(id);
      if (!p2) continue;
      const h = (p1.h + p2.h) / 2;
      if (!(h > 0)) continue;
      dists.push(Math.hypot((p1.x - p2.x) / h, DEPTH_WEIGHT * ((p1.y - p2.y) / h)));
    }
    if (dists.length === 0) return null;
    const span = median(secondHalf.map((f) => f.timestamp)) - median(firstHalf.map((f) => f.timestamp));
    if (!(span > 0)) return null;
    return dists.reduce((s, v) => s + v, 0) / dists.length / span;
  };

  const windowSpeed = (lo: number, hi: number): { net: number; smoothRaw: number; raw: number; shapeRate: number } | null => {
    if (hi <= lo) return null;
    const dt = sorted[hi].timestamp - sorted[lo].timestamp;
    if (!(dt > 0)) return null;
    const pair = between(sorted[lo], sorted[hi]);
    if (!pair) return null;
    const smoothRaws: number[] = [];
    const raws: number[] = [];
    const shapes: number[] = [];
    for (let k = lo; k < hi; k += 1) {
      if (adjSmoothRawRate[k] !== null) smoothRaws.push(adjSmoothRawRate[k]!);
      if (adjRawRate[k] !== null) raws.push(adjRawRate[k]!);
      if (adjShapeRate[k] !== null) shapes.push(adjShapeRate[k]!);
    }
    return {
      net: pair.layout / dt,
      smoothRaw: smoothRaws.length > 0 ? smoothRaws.reduce((s, v) => s + v, 0) / smoothRaws.length : Infinity,
      raw: raws.length > 0 ? raws.reduce((s, v) => s + v, 0) / raws.length : Infinity,
      shapeRate: shapes.length > 0 ? shapes.reduce((s, v) => s + v, 0) / shapes.length : Infinity,
    };
  };

  /** 派活单 D2：±0.5 秒窗口内各舞者框高极差（按参考身高归一）÷ 窗口时长，取全员中位数。 */
  const windowHeightChangeRate = (lo: number, hi: number): number => {
    if (hi <= lo) return 0;
    const dt = sorted[hi].timestamp - sorted[lo].timestamp;
    if (!(dt > 0)) return 0;
    const byId = new Map<number, number[]>();
    for (let k = lo; k <= hi; k += 1) {
      const frame = sorted[k];
      for (const person of frame.persons) {
        if (person.targetDancerId === undefined || person.trackingState === "lost" || !person.bbox) continue;
        const h = estimatedHeightOf(person);
        const refH = tall.get(frame)?.get(person.targetDancerId) ?? h;
        if (!(h > 0) || !(refH > 0)) continue;
        const list = byId.get(person.targetDancerId) ?? [];
        list.push(h / refH);
        byId.set(person.targetDancerId, list);
      }
    }
    const spans: number[] = [];
    for (const list of byId.values()) {
      if (list.length < 2) continue;
      spans.push((Math.max(...list) - Math.min(...list)) / dt);
    }
    return spans.length > 0 ? median(spans) : 0;
  };

  // 每帧的半窗进段判定、双侧 1 秒净速（护住 core 段首尾不被走位粘连）、宽窗 2 秒净速（C-01：抗周期相位混叠，护住独立 loose 段不被走位斜坡拉长）和双侧稳度分。
  const standingGate: boolean[] = new Array(sorted.length).fill(false);
  const fullNetSpeeds: number[] = new Array(sorted.length).fill(Infinity);
  const wideNetSpeeds: number[] = new Array(sorted.length).fill(Infinity);
  const heightChangeRateOf: number[] = new Array(sorted.length).fill(0);
  const calmnessOf: number[] = new Array(sorted.length).fill(Infinity);

  let leftPtr = 0;
  let rightPtr = 0;
  let wideLeftPtr = 0;
  let wideRightPtr = 0;
  const wideHalfWindow = CALM_WINDOW_SECONDS * 2;
  for (let i = 0; i < sorted.length; i += 1) {
    const frame = sorted[i];
    const posture = framePostureRatio(frame, tall.get(frame));
    const crouchPenalty = POSTURE_CALMNESS_WEIGHT * Math.max(0, POSTURE_CALMNESS_THRESHOLD - posture);

    if (highFps) {
      while (leftPtr < i && frame.timestamp - sorted[leftPtr].timestamp > CALM_WINDOW_SECONDS + 1e-6) leftPtr += 1;
      if (rightPtr < i) rightPtr = i;
      while (rightPtr + 1 < sorted.length && sorted[rightPtr + 1].timestamp - frame.timestamp <= CALM_WINDOW_SECONDS + 1e-6) {
        rightPtr += 1;
      }
      while (wideLeftPtr < i && frame.timestamp - sorted[wideLeftPtr].timestamp > wideHalfWindow + 1e-6) wideLeftPtr += 1;
      if (wideRightPtr < i) wideRightPtr = i;
      while (wideRightPtr + 1 < sorted.length && sorted[wideRightPtr + 1].timestamp - frame.timestamp <= wideHalfWindow + 1e-6) {
        wideRightPtr += 1;
      }
      const leftValid = leftPtr < i && frame.timestamp - sorted[leftPtr].timestamp >= MIN_HALF_WINDOW_SECONDS - 1e-6;
      const rightValid = rightPtr > i && sorted[rightPtr].timestamp - frame.timestamp >= MIN_HALF_WINDOW_SECONDS - 1e-6;
      const leftStats = leftValid ? windowSpeed(leftPtr, i) : null;
      const rightStats = rightValid ? windowSpeed(i, rightPtr) : null;
      const rawLimit = posture < CROUCH_RATIO ? CROUCH_RAW_SPEED_LIMIT : RAW_SPEED_LIMIT;
      const halfPasses = (stats: { net: number; smoothRaw: number } | null) =>
        stats !== null && stats.net <= NET_SPEED_LIMIT && stats.smoothRaw <= rawLimit;
      if (frame.persons.length === 0) {
        standingGate[i] = false;
      } else if (!leftValid && !rightValid) {
        standingGate[i] = true;
      } else {
        standingGate[i] = halfPasses(leftStats) || halfPasses(rightStats);
      }

      const fullStats = windowSpeed(leftPtr, rightPtr);
      fullNetSpeeds[i] = fullStats ? fullStats.net : Infinity;
      // 片头 / 片尾不足单侧 1 秒时，把 2 秒宽窗贴边平移到 [0, 2s] / [end-2s, end]，保持完整 2 秒跨度避免边界相位截断。
      let wLo = wideLeftPtr;
      let wHi = wideRightPtr;
      const targetWideSpan = wideHalfWindow * 2;
      if (sorted[wHi].timestamp - sorted[wLo].timestamp < targetWideSpan - 1e-6) {
        if (wLo === 0) {
          while (wHi + 1 < sorted.length && sorted[wHi + 1].timestamp - sorted[wLo].timestamp <= targetWideSpan + 1e-6) {
            wHi += 1;
          }
        } else if (wHi === sorted.length - 1) {
          while (wLo > 0 && sorted[wHi].timestamp - sorted[wLo - 1].timestamp <= targetWideSpan + 1e-6) {
            wLo -= 1;
          }
        }
      }
      const wideSpan = sorted[wHi].timestamp - sorted[wLo].timestamp;
      if (wideSpan >= wideHalfWindow - 1e-6) {
        const halfSpeed = wideHalfWindowNetSpeed(wLo, wHi);
        const chordSpeed = windowSpeed(wLo, wHi)?.net ?? null;
        if (halfSpeed !== null && chordSpeed !== null) {
          wideNetSpeeds[i] = Math.min(halfSpeed, chordSpeed);
        } else {
          wideNetSpeeds[i] = halfSpeed ?? chordSpeed ?? (fullStats ? fullStats.net : Infinity);
        }
      } else {
        const halfSpeed = wideHalfWindowNetSpeed(leftPtr, rightPtr);
        wideNetSpeeds[i] = halfSpeed ?? (fullStats ? fullStats.net : Infinity);
      }
      const heightRate = windowHeightChangeRate(leftPtr, rightPtr);
      heightChangeRateOf[i] = heightRate;
      calmnessOf[i] = fullStats
        ? fullStats.raw + fullStats.shapeRate + 0.5 * fullStats.net + HEIGHT_RATE_CALMNESS_WEIGHT * heightRate + crouchPenalty
        : Infinity;
    } else {
      // 低采样率（≥ 0.5s，如 1 Hz 旧测试）：窗口退化为 ±1 帧，不检查 rawFootSpeed。
      const leftValid = i > 0 && frame.timestamp - sorted[i - 1].timestamp <= step * 1.5 + 1e-6;
      const rightValid = i + 1 < sorted.length && sorted[i + 1].timestamp - frame.timestamp <= step * 1.5 + 1e-6;
      const leftStats = leftValid ? windowSpeed(i - 1, i) : null;
      const rightStats = rightValid ? windowSpeed(i, i + 1) : null;
      if (frame.persons.length === 0) {
        standingGate[i] = false;
      } else if (!leftValid && !rightValid) {
        standingGate[i] = true;
      } else {
        // C-02：低采样率（如 1 Hz）下脚点无平滑效果，净速上限按 SAME_FORMATION_DISTANCE / step 与同段门限衔接。
        const lowFpsNetLimit = SAME_FORMATION_DISTANCE / step;
        standingGate[i] = (leftStats !== null && leftStats.net <= lowFpsNetLimit) ||
          (rightStats !== null && rightStats.net <= lowFpsNetLimit);
      }
      const spanLo = leftValid ? i - 1 : i;
      const spanHi = rightValid ? i + 1 : i;
      const spanStats = windowSpeed(spanLo, spanHi);
      fullNetSpeeds[i] = spanStats ? spanStats.net : 0;
      wideNetSpeeds[i] = fullNetSpeeds[i];
      const heightRate = windowHeightChangeRate(spanLo, spanHi);
      heightChangeRateOf[i] = heightRate;
      const sides = [i > 0 ? between(frame, sorted[i - 1]) : null, i + 1 < sorted.length ? between(frame, sorted[i + 1]) : null]
        .filter((side): side is NonNullable<ReturnType<typeof between>> => side !== null);
      calmnessOf[i] = sides.length
        ? Math.max(...sides.map((side) => side.displacement)) + Math.max(...sides.map((side) => side.shape)) + HEIGHT_RATE_CALMNESS_WEIGHT * heightRate + crouchPenalty
        : Infinity;
    }
  }

  const out = new Map<number, FrameMotion>();
  let hold = -1;
  let members: NativePoseFrameDetection[] = [];
  sorted.forEach((frame, index) => {
    if (frame.persons.length === 0 || !standingGate[index]) {
      // 未通过站定速度门限：标记为过渡帧（hold = null），自然把前后两段隔开。
      members = [];
      out.set(frame.timestamp, {
        hold: null,
        calmness: calmnessOf[index],
        standing: false,
        heightChangeRate: heightChangeRateOf[index],
      });
      return;
    }
    const same = members.length > 0 && members.every((member) => {
      const distance = between(frame, member);
      return distance !== null && distance.layout <= SAME_FORMATION_DISTANCE && distance.robustWorst <= ONE_DANCER_DISTANCE;
    });
    if (!same) {
      hold += 1;
      members = [];
    }
    members.push(frame);
    out.set(frame.timestamp, {
      hold,
      calmness: calmnessOf[index],
      standing: true,
      heightChangeRate: heightChangeRateOf[index],
    });
  });

  // 同一个站位被一两帧瞬时晃动切成前后两段时并回一段（R-05）：
  // 去掉旧的 gap === 0 放宽到 0.30 分支，始终用 SAME_FORMATION_DISTANCE；
  // 合并时不再把中间 hold === null 的过渡帧塞进 a.frames，只标成 loose 桥接以免打断连续时间轴。
  const holds: Array<{ id: number; frames: NativePoseFrameDetection[] }> = [];
  for (const frame of sorted) {
    const id = out.get(frame.timestamp)?.hold;
    if (id === null || id === undefined) continue;
    const last = holds[holds.length - 1];
    if (last && last.id === id) last.frames.push(frame);
    else holds.push({ id, frames: [frame] });
  }
  const indexOf = new Map(sorted.map((frame, index) => [frame.timestamp, index]));
  let anchor = 0;
  for (let next = 1; next < holds.length; next += 1) {
    const a = holds[anchor];
    const b = holds[next];
    // 只并本身就够得上队形的两段（各自站满 MERGE_MIN_SECONDS）；一两帧的碎片不并，免得把换位过程吸进来。
    const spans = (item: { frames: NativePoseFrameDetection[] }) =>
      item.frames[item.frames.length - 1].timestamp - item.frames[0].timestamp + 1e-9 >= MERGE_MIN_SECONDS;
    if (!spans(b)) continue;
    const aEndIdx = indexOf.get(a.frames[a.frames.length - 1].timestamp)!;
    const bStartIdx = indexOf.get(b.frames[0].timestamp)!;
    const gap = bStartIdx - aEndIdx - 1;
    // 每秒 10 帧时两段各有几百帧，两两比太慢；各均匀挑至多 40 帧比，中位数不受影响。
    const pairs = evenly(a.frames, 40).flatMap((first) => evenly(b.frames, 40).map((second) => between(first, second)));
    // 试过再加一种「左右没挪、前后顺序没变就并」（2026-11-18）：studio-10 第 50–60 秒是同一排人从 V 字变成一字，
    // studio-08 第 86–88 秒 4 号从前排退回一排，这种只差前后的变化会被并掉，所以没有采用。
    if (spans(a) && gap <= maxCoreBridgeFrames &&
        median(pairs.map((pair) => pair?.layout ?? Infinity)) <= SAME_FORMATION_DISTANCE &&
        median(pairs.map((pair) => pair?.robustWorst ?? Infinity)) <= ONE_DANCER_DISTANCE) {
      // 中间的短暂晃动空档只桥接 hold 编号并记 loose=true（不塞进 a.frames，不参与算站位或代表帧）。
      for (let index = aEndIdx + 1; index < bStartIdx; index += 1) {
        const entry = out.get(sorted[index].timestamp)!;
        entry.hold = a.id;
        entry.loose = true;
      }
      for (const frame of b.frames) {
        const entry = out.get(frame.timestamp)!;
        entry.hold = a.id;
        a.frames.push(frame);
      }
    } else {
      anchor = next;
    }
  }

  // —— 以下两步只补「没有进任何站定段」的帧，已经成段的站定段成员不变 ——
  let nextHold = hold + 1;
  const holdSpan = new Map<number, { first: number; last: number }>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.hold === null || entry.loose) continue;
    const span = holdSpan.get(entry.hold);
    if (span) span.last = frame.timestamp;
    else holdSpan.set(entry.hold, { first: frame.timestamp, last: frame.timestamp });
  }
  const isCore = (id: number | null) => {
    const span = id === null ? undefined : holdSpan.get(id);
    return span !== undefined && span.last - span.first + 1e-9 >= MERGE_MIN_SECONDS;
  };
  const labelledCount = (frame: NativePoseFrameDetection) =>
    frame.persons.filter((person) => person.targetDancerId !== undefined).length;

  // 一路纵队（设计稿 2.4 + R-10）：
  // 先把连续候选帧归成 run，再按整段检查时长与前后上下文：
  // - ≥ 2 框：沿用原前后可见性规则，高采样率要求持续 ≥ 0.5 秒（1 Hz 允许 1 帧）。
  // - 只有 1 个框：不再靠 emptyBefore/emptyAfter 直接放行，须前后 2 秒内至少 2 名隐藏舞者沿中线走出或躲入。
  if (expectedPeople !== undefined && expectedPeople >= STACK_MIN_PEOPLE) {
    const boxCounts = sorted.map((frame) => stackedBoxCount(frame, expectedPeople));
    const runs: Array<{ start: number; end: number }> = [];
    for (let start = 0; start < sorted.length; start += 1) {
      if (boxCounts[start] === 0 || (start > 0 && boxCounts[start - 1] > 0)) continue;
      let end = start;
      while (end + 1 < sorted.length && boxCounts[end + 1] > 0) end += 1;
      runs.push({ start, end });
    }
    // 纵队里有人探出身来露个脸（studio-08 第 12–14、17–18 秒）会把一路纵队切成几截。前后两截隔得不到 2 秒、
    // 站在同一条线上（相差不到 0.6 个人高）的，连同中间探身的那几帧并成一个纵队；高采样率下忽略单帧毛刺。
    const lineOf = (run: { start: number; end: number }) => {
      const people = sorted.slice(run.start, run.end + 1).flatMap((frame) =>
        frame.persons.filter((person) => person.targetDancerId !== undefined));
      return {
        x: median(people.map((person) => person.footPoint.x)),
        height: median(people.map((person) => person.bbox.y2 - person.bbox.y1)),
      };
    };
    const merged: Array<{ start: number; end: number }> = [];
    for (const run of runs) {
      if (highFps && run.end === run.start) continue;
      const last = merged[merged.length - 1];
      if (last && sorted[run.start].timestamp - sorted[last.end].timestamp <= MERGE_GAP_SECONDS + 1e-9) {
        const a = lineOf(last);
        const b = lineOf(run);
        if (Math.abs(a.x - b.x) <= ONE_DANCER_DISTANCE * Math.max(a.height, b.height)) {
          last.end = run.end;
          continue;
        }
      }
      merged.push({ ...run });
    }

    const everyoneNear = (from: number, dir: -1 | 1) => {
      for (let index = from + dir; index >= 0 && index < sorted.length; index += dir) {
        if (Math.abs(sorted[index].timestamp - sorted[from].timestamp) > STACK_CONTEXT_SECONDS) return false;
        if (labelledCount(sorted[index]) >= expectedPeople - 1) return true;
      }
      return false;
    };

    // 同一侧的上下文中，缺席者最近一次露面分居两翼。
    const hiddenOnBothWings = (boundary: number, dir: -1 | 1, line: { x: number; height: number }) => {
      const seen = new Set(sorted[boundary].persons.map((person) => person.targetDancerId));
      let left = false;
      let right = false;
      for (let i = boundary + dir; i >= 0 && i < sorted.length; i += dir) {
        if (Math.abs(sorted[i].timestamp - sorted[boundary].timestamp) > STACK_CONTEXT_SECONDS) break;
        for (const person of sorted[i].persons) {
          const id = person.targetDancerId;
          if (id === undefined || seen.has(id)) continue;
          seen.add(id);
          const offset = person.footPoint.x - line.x;
          if (offset < -line.height) left = true;
          if (offset > line.height) right = true;
        }
        if (left && right) return true;
      }
      return false;
    };

    const singleBoxHasMidlineEmergence = (run: { start: number; end: number }) => {
      const line = lineOf(run);
      if (!(line.height > 0)) return false;
      const startTime = sorted[run.start].timestamp;
      const endTime = sorted[run.end].timestamp;
      // C-03：只排除单框帧里出现频次最高的 1 位领头舞者（众数 ID），避免 4 人纵队单框编号闪现时把其余舞者都排掉。
      const singleFrameCounts = new Map<number, number>();
      for (let index = run.start; index <= run.end; index += 1) {
        if (boxCounts[index] === 1) {
          for (const person of sorted[index].persons) {
            if (person.targetDancerId !== undefined) {
              singleFrameCounts.set(
                person.targetDancerId,
                (singleFrameCounts.get(person.targetDancerId) ?? 0) + 1,
              );
            }
          }
        }
      }
      let leadDancer: number | undefined;
      let leadCount = 0;
      for (const [id, count] of singleFrameCounts) {
        if (count > leadCount || (count === leadCount && (leadDancer === undefined || id < leadDancer))) {
          leadDancer = id;
          leadCount = count;
        }
      }
      let emerged = 0;
      for (let dancer = 1; dancer <= expectedPeople; dancer += 1) {
        if (dancer === leadDancer) continue;
        let nearLine = false;
        // 纵队开始前 2 秒内末次露面
        for (let index = run.start - 1; index >= 0; index -= 1) {
          if (startTime - sorted[index].timestamp > STACK_SINGLE_BOX_EMERGE_SECONDS + 1e-6) break;
          const person = sorted[index].persons.find((item) => item.targetDancerId === dancer);
          if (person) {
            if (Math.abs(person.footPoint.x - line.x) <= COLUMN_EMERGE_DISTANCE * line.height) nearLine = true;
            break;
          }
        }
        // 纵队结束后 2 秒内首次露面
        if (!nearLine) {
          for (let index = run.end + 1; index < sorted.length; index += 1) {
            if (sorted[index].timestamp - endTime > STACK_SINGLE_BOX_EMERGE_SECONDS + 1e-6) break;
            const person = sorted[index].persons.find((item) => item.targetDancerId === dancer);
            if (person) {
              if (Math.abs(person.footPoint.x - line.x) <= COLUMN_EMERGE_DISTANCE * line.height) nearLine = true;
              break;
            }
          }
        }
        if (nearLine) emerged += 1;
      }
      return emerged >= STACK_SINGLE_BOX_MIN_EMERGED;
    };

    for (const run of merged) {
      const duration = sorted[run.end].timestamp - sorted[run.start].timestamp;
      if (highFps && duration + 1e-9 < STACK_MIN_SECONDS) {
        // 单框叠站的原始检测可能长于能标出编号的区间，用连续原始单框补足时长证据。
        let left = run.start;
        let right = run.end;
        while (left > 0 && sorted[left - 1].rawDetectionCount === 1 && sorted[left].rawDetectionCount === 1) left--;
        while (right + 1 < sorted.length && sorted[right + 1].rawDetectionCount === 1 && sorted[right].rawDetectionCount === 1) right++;
        if (sorted[right].timestamp - sorted[left].timestamp + 1e-9 < STACK_MIN_SECONDS) continue;
      }
      // 基础修复派活单 B-4：贴着画面左右边（排队下场 / 进场）或整簇在横扫（走位穿插）的不是纵队。
      if (stackRunLeavingOrSweeping(sorted.slice(run.start, run.end + 1), highFps)) continue;
      const runCounts = boxCounts.slice(run.start, run.end + 1).filter((count) => count > 0);
      const isSingleBox = runCounts.length > 0 && median(runCounts) < 2;
      if (isSingleBox) {
        if (!singleBoxHasMidlineEmergence(run)) continue;
      } else {
        // 视频一开头（或到结尾）就是多框纵队、之前（之后）画面里一个人都没有时，那一侧不要求见过整组人：
        // studio-08 开场 4–12 秒四个人排成一路纵队站在中间，以前因为「之前没见过整组人」被当成了过渡。
        const line = lineOf(run);
        if (hiddenOnBothWings(run.start, -1, line) || hiddenOnBothWings(run.end, 1, line)) continue;
        const emptyBefore = sorted.slice(0, run.start).every((frame) => labelledCount(frame) === 0);
        const emptyAfter = sorted.slice(run.end + 1).every((frame) => labelledCount(frame) === 0);
        if (!(emptyBefore || everyoneNear(run.start, -1)) || !(emptyAfter || everyoneNear(run.end, 1))) continue;
      }
      for (let index = run.start; index <= run.end; index += 1) {
        const entry = out.get(sorted[index].timestamp)!;
        entry.hold = nextHold;
        entry.stack = true;
        entry.loose = false;
      }
      nextHold += 1;
    }
  }

  // 原地跳动的队形：位置差超过了「站定」门槛，但谁在谁的左边、谁在谁的前面一直没变，彼此的间距也没怎么变。
  // 2026-11-29（设计稿 2.3 + R-08）：
  // - sameArrangement 增加整组平均平移上限（0.35）与前后离散度上限（LOOSE_DEPTH_SPREAD）；
  // - 独立成段（不挂在任何 core 段上）须同时满足「前 1/3 与后 1/3 中位站位差 ≤ SAME_FORMATION_DISTANCE」
  //   与「段内中位净位移速度 ≤ NET_SPEED_LIMIT」，拦下所有高速移动的伪 loose 段、保住原地律动。
  const coreFrames = new Map<number, NativePoseFrameDetection[]>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.stack || entry.hold === null || entry.loose || !isCore(entry.hold)) continue;
    coreFrames.set(entry.hold, [...(coreFrames.get(entry.hold) ?? []), frame]);
  }
  type ArrangementGroup = { id: number; frames: NativePoseFrameDetection[]; core: boolean };
  const standaloneLooseGroups: ArrangementGroup[] = [];
  let group = null as ArrangementGroup | null;
  let pending: NativePoseFrameDetection[] = [];
  const loosePeople = expectedPeople === undefined ? LOOSE_MIN_PEOPLE
    : Math.max(LOOSE_MIN_PEOPLE, expectedPeople - maxHeldDancersFor(expectedPeople));
  const adopt = (frame: NativePoseFrameDetection, id: number) => {
    const entry = out.get(frame.timestamp)!;
    entry.hold = id;
    entry.loose = true;
  };
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.stack) {
      group = null;
      pending = [];
      continue;
    }
    if (entry.hold !== null && !entry.loose && coreFrames.has(entry.hold)) {
      const id = entry.hold;
      if (!group || group.id !== id) {
        const members: NativePoseFrameDetection[] = coreFrames.get(id) ?? [];
        const before: ArrangementGroup | null = group;
        if (before && !before.core && pending.length <= maxGapFrames &&
            (!highFps || before.frames.every((item) => fullNetSpeeds[indexOf.get(item.timestamp)!] <= NET_SPEED_LIMIT)) &&
            before.frames.every((item) => members.every((member) => sameArrangement(item, member, tall)))) {
          [...before.frames, ...pending].forEach((item) => adopt(item, id));
          before.core = true;
          group = { id, frames: [...before.frames, ...members], core: true };
        } else {
          group = { id, frames: [...members], core: true };
        }
      }
      pending = [];
      continue;
    }
    if (entry.hold !== null && entry.loose && coreFrames.has(entry.hold)) {
      // core-merge 桥接的短暂晃动帧：已在核心段内，不打断也不再被 loose 抢走。
      pending = [];
      continue;
    }
    if (labelledCount(frame) < loosePeople) {
      // 看不清几个人的帧（本来也进不了队形）不参与判断，也不打断；隔得太久就不再接。
      pending.push(frame);
      continue;
    }
    // C-01：高采样率下贴合 core 段时用 1 秒净速阻止走位帧粘连；
    // 独立 loose 段不被 1 秒弦长打断（避免 0.5/0.75/1.5 Hz 原地律动反相混叠），改用 2 秒宽窗净速拦下走位斜坡。
    const frameIdx = indexOf.get(frame.timestamp)!;
    const speedBlocked = group?.core
      ? fullNetSpeeds[frameIdx] > NET_SPEED_LIMIT
      : wideNetSpeeds[frameIdx] > LOOSE_WIDE_NET_SPEED_LIMIT;
    if (highFps && speedBlocked) {
      group = null;
      pending = [];
      continue;
    }
    const current: ArrangementGroup | null = group;
    if (current && pending.length <= maxGapFrames && current.frames.every((member) => sameArrangement(frame, member, tall))) {
      [...pending, frame].forEach((item) => adopt(item, current.id));
      current.frames.push(frame);
    } else {
      // 接不上时另起一段。前一段还不够成队形的话，它末尾那几帧只要和这一帧排法相同，就一起带过来：
      // 免得开头一帧还没站好的画面把后面站好的一整段拆散。
      const tooShort = current && !current.core && pending.length <= maxGapFrames &&
        current.frames[current.frames.length - 1].timestamp - current.frames[0].timestamp + 1e-9 < MERGE_MIN_SECONDS;
      const carried: NativePoseFrameDetection[] = [];
      if (current && tooShort) {
        for (let index = current.frames.length - 1; index >= 0 && sameArrangement(frame, current.frames[index], tall); index -= 1) {
          carried.unshift(current.frames[index]);
        }
      }
      group = { id: nextHold, frames: [...carried, frame], core: false };
      standaloneLooseGroups.push(group);
      [...carried, ...(carried.length > 0 ? pending : []), frame].forEach((item) => adopt(item, nextHold));
      nextHold += 1;
    }
    pending = [];
  }

  // 校验所有独立宽松段（未附着到 core 段上）：不符合「原地律动」条件的整段清回过渡（hold = null）。
  const thirdDrift = (groupFrames: NativePoseFrameDetection[]): { layout: number; worst: number; netSpeed: number } | null => {
    const sliceLen = Math.max(1, Math.ceil(groupFrames.length / 3));
    const firstSlice = groupFrames.slice(0, sliceLen);
    const lastSlice = groupFrames.slice(groupFrames.length - sliceLen);
    const firstPos = medianLayoutOf(firstSlice);
    const lastPos = medianLayoutOf(lastSlice);
    const dists: number[] = [];
    for (const [id, p1] of firstPos) {
      const p2 = lastPos.get(id);
      if (!p2) continue;
      const h = (p1.h + p2.h) / 2;
      if (!(h > 0)) continue;
      dists.push(Math.hypot((p1.x - p2.x) / h, DEPTH_WEIGHT * ((p1.y - p2.y) / h)));
    }
    if (dists.length < LOOSE_MIN_PEOPLE) return null;
    const layout = dists.reduce((s, v) => s + v, 0) / dists.length;
    const span = median(lastSlice.map((f) => f.timestamp)) - median(firstSlice.map((f) => f.timestamp));
    const netSpeed = span > 0 ? layout / span : layout === 0 ? 0 : Infinity;
    return {
      layout,
      worst: robustWorstOf(dists),
      netSpeed,
    };
  };

  for (const looseGroup of standaloneLooseGroups) {
    if (looseGroup.core) continue;
    const members = sorted.filter((frame) => {
      const entry = out.get(frame.timestamp)!;
      return entry.hold === looseGroup.id && entry.loose;
    });
    if (members.length === 0) continue;
    const drift = thirdDrift(members);
    // C-01：独立 loose 段净速改用已抵消周期相位的首末 1/3 中位站位差 ÷ 首末 1/3 中心时间跨度。
    const validStandalone = drift !== null &&
      drift.layout <= SAME_FORMATION_DISTANCE &&
      drift.worst <= ONE_DANCER_DISTANCE &&
      drift.netSpeed <= NET_SPEED_LIMIT;
    if (!validStandalone) {
      for (const frame of members) {
        const entry = out.get(frame.timestamp)!;
        entry.hold = null;
        entry.loose = false;
      }
    }
  }

  collapseDrift(sorted, out, smoothed, tall);

  // 排法站定（2026-12-01，ITZY 问题 1）：整组一起来回摆、左右顺序不变的时段补成站定段；只填还没进任何够格段的帧。
  // 放在 collapseDrift 之后：先放进去的话，新补的段会和原有的两段凑成「一串漂移」，把原有的中间段（含 core 段）改成过渡
  // （Contemporary Piece 137.6 秒、未命名编舞(1) 61.8 秒就是这样丢的）。补完再跑一次 collapseDrift，只收掉新补段之间的漂移。
  if (highFps) {
    addSwayHolds(sorted, out, tall, step, expectedPeople, adjacentUntil, recheck);
    collapseDrift(sorted, out, smoothed, tall, true);
  }
  return out;
}

// ── 排法站定通道（2026-12-01，ITZY 问题 1，主人拍板「全组一起左右摆、顺序不变、没朝一个方向挪 → 算站着一个队形」） ──
//
// 成因（itzy.dance，副方案 11-plan-vice.md 问题 1）：人眼站定的时段里，每人 1 秒中位脚点的位移主要是全组一起平移
// （左右 ±0.2–0.45 个人高），去掉全组平移后每人只剩 0.05–0.2，左右顺序整段不变；真换位（124、129.5、145.5 秒）去平移后仍有 0.5–0.7。
// 上面的进段门限（NET_SPEED_LIMIT、RAW_SPEED_LIMIT）和宽松段门限（LOOSE_WIDE_NET_SPEED_LIMIT）都用绝对位移，所以整段判成了换位。
//
// 2026-11-14 的教训（见 frameMotionOf 里的注释）：只放宽「整组平移」会把单向走位（第二段视频 125 秒）算成队形。所以这里同时要求：
// 1. 逐帧：去掉全组平移后残差小、没有两人明确互换左右；
// 2. 整段：至少 SWAY_MIN_SECONDS，首 1/3 与末 1/3 去平移后同一站位，且全组净平移 ≤ SWAY_MAX_NET_SHIFT —— 只放来回摆，单向挪动不算站定；
// 3. 不覆盖已经够格的 core / loose 段（≥ MERGE_MIN_SECONDS）和纵队段。

/** 逐帧比较的左右两个半窗长度（秒）：[t − 1, t] 与 [t, t + 1] 各取每人中位脚点。 */
const SWAY_HALF_WINDOW_SECONDS = 1;
/** 半窗里每人至少这么多个样本才算进比较。 */
const SWAY_MIN_SAMPLES = 3;
/**
 * 逐帧合格：去掉全组平移（各人位移中位数）后，每人残差 √(dx² + (5·dy)²)（按人高）均值 ≤ SWAY_FRAME_RESIDUAL_MEAN、
 * 单人 ≤ SWAY_FRAME_RESIDUAL_MAX。itzy 人眼站定时段残差均值 0.05–0.20。单人 0.55 正好落在「两人慢慢对走」的单人残差范围里
 * （审查 M2）。试过逐帧再加「两人朝相反方向各挪 > 0.2 / 0.3 人高就不合格」：会拦掉 Fable 确认是真队形的 itzy 66.2–70.0 秒，
 * 而审查的两例靠「按顺序变化切开时剔掉换位过程」已经拦住，所以没加。
 */
const SWAY_FRAME_RESIDUAL_MEAN = 0.25;
const SWAY_FRAME_RESIDUAL_MAX = 0.55;
/**
 * 段里样子变了就切开（返工 1，看图：itzy 130.5–144.6 秒挤成一团 → 展开 → 趴地）：
 * - 全组宽度（1 秒中位脚点左右跨度 ÷ 人高）相对这一截开头变化超过 SWAY_MAX_WIDTH_RATIO 倍；
 * - 全员中位姿态（框高 ÷ 参考身高）在站着（≥ CROUCH_RATIO）和蹲 / 趴之间换了；
 * 变化保持 ≥ SWAY_SHAPE_STABLE_SECONDS 秒才切。
 */
export const SWAY_MAX_WIDTH_RATIO = 1.3;
/**
 * 返工 2（审查 N1：5–8 秒的慢换位）：左右相邻两人的间距（1 秒中位脚点，按人高）朝一个方向变了超过 SWAY_PAIR_DRIFT，
 * 且净变化占这一对间距走过路程的比例 > SWAY_MAX_DRIFT_SHARE，就是这两人在走位。整段不收；从间距开始离开起点值
 * （偏离超过 SWAY_PAIR_DRIFT / 2）往前、到间距贴近终点值往后，各剔掉 1 个半窗，两边再各自试。
 * 比的是相邻两人之间的间距，不受全组中位平移的干扰（审查建议；返工 1 试过的「单人相对全组单向挪」会误伤真队形）。
 */
const SWAY_PAIR_DRIFT = 0.2;
const SWAY_PAIR_NOISE = 0.03;
/** 段首 1 秒与段尾 1 秒之间算「两人左右反过来」的门槛（人高）。 */
const SWAY_EDGE_ORDER_MARGIN = 0.08;
/** 往段外看多少秒找「这两人换了左右」。 */
const SWAY_PAIR_CONTEXT_SECONDS = 4;
/** 剔掉走位后两边再试，最多再切几层。 */
const SWAY_MAX_SPLIT_DEPTH = 3;
const SWAY_SHAPE_STABLE_SECONDS = 1;
/** 合格帧之间允许的不合格空档（秒）：0.5 秒会把 147–156 秒拆成两段，0.8 秒能连上。 */
const SWAY_MAX_GAP_SECONDS = 0.8;
/** 基础修复派活单 B-3：第二轮逐帧比较（只补第一轮没收的帧）用的半窗长度（秒）。 */
const SWAY_SHORT_HALF_WINDOW_SECONDS = 0.5;
/**
 * 第二轮补出的段，整段首 1/3 与末 1/3 去全组平移后的残差上限（均值 / 单人），是第一轮（SAME_FORMATION_DISTANCE、ONE_DANCER_DISTANCE）的一半：
 * 半窗只比前后 0.5 秒，慢慢收拢 / 慢走在逐帧比较里看着也像站着（formationQualityOrderA「收拢过程 3.0–4.0 秒」首末 1/3 残差约 0.18），
 * 只能靠整段首尾拦；真站着的段首尾几乎不变。
 */
const SWAY_SHORT_SEGMENT_RESIDUAL_MEAN = 0.11;
const SWAY_SHORT_SEGMENT_RESIDUAL_MAX = 0.3;
/** 第二轮只补离已有段（core / loose / 纵队 / 第一轮排法站定）至少这么远（秒）的帧。 */
const SWAY_SHORT_KEEP_OFF_SECONDS = 1;
/** 排法站定段的最短时长（秒），比 core 段的 1.5 秒严。 */
const SWAY_MIN_SECONDS = 2;
/** 整段首 1/3 与末 1/3 之间全组净平移上限（按人高，前后乘 5）：超过就是朝一个方向挪，不算站定。 */
const SWAY_MAX_NET_SHIFT = 0.5;
/**
 * 单向挪动检查：首尾净平移超过 SWAY_DRIFT_CHECK_SHIFT（人高）时，看全组平移走过的路程里净平移占比，
 * 超过 SWAY_MAX_DRIFT_SHARE 就是朝一个方向挪（整组慢走），不算站定；路程按每 SWAY_PATH_STEP_SECONDS 取一次 1 秒中位站位累加。
 * 单测：8 秒内整组匀速平移 1 人高（每段净平移 < 0.5）占比 ≈ 1，被拦；±0.3 人高来回摆占比 < 0.3。
 */
const SWAY_DRIFT_CHECK_SHIFT = 0.2;
/**
 * 返工 2（看图：studio-10 5.0 秒「整组横移」）：左右、前后单个方向的净挪超过 SWAY_AXIS_DRIFT_CHECK 就查占比。
 * 实测：studio-10 3.6–6.1 左右净挪 0.17、占比 > 1（拦）；Fable 确认站定的 studio-08 85.3–87.7 左右 0.13（不查）。
 * 前后方向另用 SWAY_DEPTH_DRIFT_CHECK。
 */
const SWAY_AXIS_DRIFT_CHECK = 0.15;
/**
 * 前后方向（×5 之后）用更高的起查门槛：脚点前后差乘 5 后检测抖动也放大 5 倍。0.3 约合单向前后挪 0.06 人高。
 * 返工 2：前后也用 0.15 时，Contemporary Piece 71.2–74.0 秒（前后净挪 0.27、占比 0.84）被拦，
 * 74.1–75.7 秒那段就并不进这一截，名字从 Fable 确认的「前 2 后 3」退回「2-1-2」；studio-10 50.4–52.5（前后 0.20）也被拦。
 */
const SWAY_DEPTH_DRIFT_CHECK = 0.3;
const SWAY_MAX_DRIFT_SHARE = 0.8;
const SWAY_PATH_STEP_SECONDS = 0.5;
/** 整段不过时，在 1 秒中位左右顺序变化并保持至少这么久（秒）的地方切开再各自校验（只切一层）。 */
const SWAY_ORDER_STABLE_SECONDS = 1;

type SwayLayout = Map<number, { x: number; y: number; h: number }>;

/**
 * 排法站定通道判「i、j 两人换了左右」（派活单 A1）：比较两人时用两人平均身高去除 x 差，
 * before = (x_i − x_j) / ((h_i + h_j) / 2)，after 同理；两边都超过 margin 且符号相反才算换。
 * 不再各除各的身高（x_i / h_i − x_j / h_j）：两人参考身高差得多时，各除各的会把全组平移算成两人相对位置变了。
 * 实测（未命名编舞(5)）：6.8 秒 1、2 号（参考身高 190 / 233 像素）真交叉，各除各的算漏了，卡 2 被补成站定段；
 * 179.6–180.1 秒 1、4 号（242 / 301 像素）没有换，各除各的判成换位，把 179.1–186.1 秒切碎。
 */
export function pairSwappedLeftRight(
  iBefore: { x: number; h: number },
  jBefore: { x: number; h: number },
  iAfter: { x: number; h: number },
  jAfter: { x: number; h: number },
  margin = ORDER_MARGIN,
): boolean {
  // 身高和不是正数（缺身高、坏数据）：除出来是 ±Infinity / NaN，不算换（审查第 1 轮建议 5）。
  if (!(iBefore.h + jBefore.h > 0) || !(iAfter.h + jAfter.h > 0)) return false;
  const before = (iBefore.x - jBefore.x) / ((iBefore.h + jBefore.h) / 2);
  const after = (iAfter.x - jAfter.x) / ((iAfter.h + jAfter.h) / 2);
  return Math.abs(before) > margin && Math.abs(after) > margin && before * after < 0;
}

/**
 * 两只脚一样低时（踝高差 ≤ 这么多个参考身高），分不出哪只是支撑脚（派活单 A 返工 1）。
 * 实测未命名编舞(4) 27 秒宽站时两踝高差 0–3 像素（参考身高约 240）；单脚点地、另一只抬起时高差远大于 12 像素。
 */
export const SWAY_FEET_LEVEL_RATIO = 0.05;

/**
 * 排法站定通道量「宽度变了」「两人间距单向变了」「首尾站位变了」时，每个人的左右位置（派活单 A 返工 1）。
 * 脚点是支撑脚那只踝（画面里更靠下的那只，见 bodyPoints.ts groundPointOf）。宽弓步、开腿站时两只脚一样低，
 * 脚点就在两只脚之间来回跳，一跳就是一个站距（未命名编舞(4) 27 秒 3 号 669 ↔ 765 像素，约 0.4 人高）；
 * 1 秒中位数取到哪只脚全看比例，于是原地弓步被看成「两人间距从 +0.56 变到 −0.13 人高」「首尾有人左右反过来」，
 * 26.5–31.0、66.5–70.0 秒的真站定被当成慢换位拆掉（Fable 看图：踝移只有 1–2%）。
 * 所以两踝都可信、而且一样低（高差 ≤ SWAY_FEET_LEVEL_RATIO × 参考身高）时取两踝中点；其余情况仍用脚点（支撑脚分得清，不会来回跳）。
 * 只用在排法站定通道的整段校验、宽度、间距这几处；逐帧合格、左右顺序、core 段速度门限和队形站位都不动
 * （设计稿 B2：全局换脚点会把认可的卡 8 变成自由队形、卡 13 消失）。
 */
export function swayLateralX(person: Pick<NativePosePerson, "keypoints" | "footPoint">, referenceHeight: number): number {
  const pick = (name: string) => {
    let best: { x: number; y: number; score: number } | null = null;
    for (const kp of person.keypoints ?? []) {
      if (kp.name !== name || !Number.isFinite(kp.x) || !Number.isFinite(kp.y) || !Number.isFinite(kp.score) ||
          kp.score < KEYPOINT_MIN_SCORE) continue;
      if (!best || kp.score > best.score) best = kp;
    }
    return best;
  };
  const left = pick("left_ankle");
  const right = pick("right_ankle");
  if (left && right && referenceHeight > 0 && Math.abs(left.y - right.y) <= SWAY_FEET_LEVEL_RATIO * referenceHeight) {
    return (left.x + right.x) / 2;
  }
  return person.footPoint.x;
}

interface SwayComparison {
  /** 全组平移（按人高，前后乘 5）。 */
  shift: number;
  /** 全组平移的左右 / 前后分量（按人高，未乘 5）。 */
  sx: number;
  sy: number;
  residualMean: number;
  residualMax: number;
  /** 是否有两人明确互换了左右（各自相差超过 ORDER_MARGIN 个人高）。 */
  swap: boolean;
}

/**
 * 排法站定：整组同步摆动 / 原地律动但排法不变的时段（去整组平移后残差小、左右顺序不变、首尾没朝一个方向挪），补成站定段（loose + sway）。
 * 只处理还没进任何够格段的帧；补上的帧之后照常走 collapseDrift、groupToSegment（代表帧离边规则见 autoFormationAnalysis.ts）。
 */
function addSwayHolds(
  sorted: NativePoseFrameDetection[],
  out: Map<number, FrameMotion>,
  tall: ReferenceHeights,
  step: number,
  expectedPeople: number | undefined,
  adjacentUntil: number,
  recheck?: readonly AutoFormationSegment[],
): void {
  if (sorted.length === 0) return;
  const need = expectedPeople === undefined ? LOOSE_MIN_PEOPLE
    // 基础修复派活单 B-5：大组按 maxFreshHeldDancersFor 少看 1 人也比（是否真能出卡由 buildTrackedFrames 按「缺的人 3 秒内露过面」把关）。
    // 宽松段（frameMotionOf 里的 loosePeople）试过同样放宽：studio-11 161.8–164.5 秒那张卡被并没了，没改。
    : Math.max(LOOSE_MIN_PEOPLE, expectedPeople - maxFreshHeldDancersFor(expectedPeople));
  const times = sorted.map((frame) => frame.timestamp);
  const firstAtOrAfter = (t: number) => {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < t - 1e-6) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // lateral：每人左右位置怎么取。逐帧合格、左右顺序仍用脚点；整段校验、宽度、相邻两人间距用 swayLateralX（返工 1）。
  const footX = (person: NativePosePerson) => person.footPoint.x;
  const layoutOf = (
    t0: number, t1: number, lateral: (person: NativePosePerson, referenceHeight: number) => number = footX,
  ): SwayLayout => {
    const acc = new Map<number, { x: number[]; y: number[]; h: number[] }>();
    for (let k = firstAtOrAfter(t0); k < sorted.length && times[k] <= t1 + 1e-6; k += 1) {
      const frame = sorted[k];
      for (const person of frame.persons) {
        const id = person.targetDancerId;
        if (id === undefined) continue;
        const h = tall.get(frame)?.get(id);
        if (!(h !== undefined && h > 0)) continue;
        const item = acc.get(id) ?? { x: [], y: [], h: [] };
        item.x.push(lateral(person, h));
        item.y.push(person.footPoint.y);
        item.h.push(h);
        acc.set(id, item);
      }
    }
    const layout: SwayLayout = new Map();
    for (const [id, item] of acc) {
      if (item.x.length >= SWAY_MIN_SAMPLES) layout.set(id, { x: median(item.x), y: median(item.y), h: median(item.h) });
    }
    return layout;
  };
  const compare = (a: SwayLayout, b: SwayLayout): SwayComparison | null => {
    const moves: Array<{ dx: number; dy: number; p: { x: number; h: number }; q: { x: number; h: number } }> = [];
    for (const [id, p] of a) {
      const q = b.get(id);
      if (!q) continue;
      const h = (p.h + q.h) / 2;
      moves.push({ dx: (q.x - p.x) / h, dy: (q.y - p.y) / h, p, q });
    }
    if (moves.length < need) return null;
    const sx = median(moves.map((move) => move.dx));
    const sy = median(moves.map((move) => move.dy));
    const residuals = moves.map((move) => Math.hypot(move.dx - sx, DEPTH_WEIGHT * (move.dy - sy)));
    let swap = false;
    for (let i = 0; i < moves.length && !swap; i += 1) {
      for (let j = i + 1; j < moves.length; j += 1) {
        // A1：两人平均身高去除 x 差（见 pairSwappedLeftRight）。
        if (pairSwappedLeftRight(moves[i].p, moves[j].p, moves[i].q, moves[j].q)) {
          swap = true;
          break;
        }
      }
    }
    return {
      shift: Math.hypot(sx, DEPTH_WEIGHT * sy),
      sx,
      sy,
      residualMean: residuals.reduce((sum, value) => sum + value, 0) / residuals.length,
      residualMax: robustWorstOf(residuals),
      swap,
    };
  };
  const orderKeyOf = (layout: SwayLayout) =>
    [...layout].sort((a, b) => a[1].x - b[1].x || a[0] - b[0]).map(([id]) => id).join(",");

  // 1. 逐帧：前 1 秒与后 1 秒的中位站位去全组平移后残差小、没换左右。
  const orderKey: string[] = [];
  const widthOf: number[] = [];
  const passes = sorted.map((frame) => {
    const t = frame.timestamp;
    const before = layoutOf(t - SWAY_HALF_WINDOW_SECONDS, t);
    orderKey.push(orderKeyOf(before));
    const steady = layoutOf(t - SWAY_HALF_WINDOW_SECONDS, t, swayLateralX);
    const xs = [...steady.values()].map((p) => p.x);
    const h = steady.size > 0 ? median([...steady.values()].map((p) => p.h)) : 0;
    widthOf.push(xs.length >= 2 && h > 0 ? (Math.max(...xs) - Math.min(...xs)) / h : NaN);
    const c = compare(before, layoutOf(t, t + SWAY_HALF_WINDOW_SECONDS));
    return c !== null && !c.swap &&
      c.residualMean <= SWAY_FRAME_RESIDUAL_MEAN && c.residualMax <= SWAY_FRAME_RESIDUAL_MAX;
  });
  // 每帧全员中位姿态比，再取前后 0.5 秒中位数判「站着」还是「蹲 / 趴」。
  const framePosture = sorted.map((frame) => {
    const ratios: number[] = [];
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const refH = tall.get(frame)?.get(person.targetDancerId);
      const hh = estimatedHeightOf(person);
      if (refH && refH > 0 && hh > 0) ratios.push(hh / refH);
    }
    return ratios.length > 0 ? median(ratios) : NaN;
  });
  const upright = sorted.map((frame) => {
    const values: number[] = [];
    for (let k = firstAtOrAfter(frame.timestamp - 0.5); k < sorted.length && times[k] <= frame.timestamp + 0.5 + 1e-6; k += 1) {
      if (Number.isFinite(framePosture[k])) values.push(framePosture[k]);
    }
    return values.length === 0 || median(values) >= CROUCH_RATIO;
  });

  // 2. 已经够格的段（core / loose ≥ MERGE_MIN_SECONDS、纵队）不动；更短的碎片可以被吸收。
  let nextId = 0;
  const span = new Map<number, { first: number; last: number }>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.hold === null) continue;
    if (entry.hold >= nextId) nextId = entry.hold + 1;
    const item = span.get(entry.hold);
    if (item) item.last = frame.timestamp;
    else span.set(entry.hold, { first: frame.timestamp, last: frame.timestamp });
  }
  const locked = sorted.map((frame) => {
    const entry = out.get(frame.timestamp)!;
    if (entry.hold === null) return false;
    if (entry.stack) return true;
    const item = span.get(entry.hold)!;
    return item.last - item.first + 1e-9 >= MERGE_MIN_SECONDS;
  });

  // 3. 合格帧连成段，允许 ≤ SWAY_MAX_GAP_SECONDS 的不合格空档；碰到已够格的段就断开。
  const runsOf = (ok: boolean[], taken: boolean[]): Array<[number, number]> => {
    const found: Array<[number, number]> = [];
    for (let i = 0; i < sorted.length;) {
      if (!ok[i] || taken[i]) {
        i += 1;
        continue;
      }
      let j = i;
      for (;;) {
        let k = j + 1;
        while (k < sorted.length && !ok[k] && !taken[k] && times[k] - times[j] <= SWAY_MAX_GAP_SECONDS + 1e-6) k += 1;
        if (k < sorted.length && ok[k] && !taken[k] && times[k] - times[j] <= SWAY_MAX_GAP_SECONDS + 1e-6) {
          j = k;
          continue;
        }
        break;
      }
      found.push([i, j]);
      i = j + 1;
    }
    return found;
  };
  const runs = runsOf(passes, locked);

  // 4. 整段校验：够长、首尾 1/3 同一站位、没换左右、全组净平移小（只放来回摆）；不过时按左右顺序变化切开再试一层。
  const crossesInside = (first: SwayLayout, last: SwayLayout): boolean => {
    const ids = [...first.keys()].filter((id) => last.has(id));
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const p0 = first.get(ids[i])!;
        const q0 = first.get(ids[j])!;
        const p1 = last.get(ids[i])!;
        const q1 = last.get(ids[j])!;
        const before = (p0.x - q0.x) / ((p0.h + q0.h) / 2);
        const after = (p1.x - q1.x) / ((p1.h + q1.h) / 2);
        if (Math.abs(before) > SWAY_EDGE_ORDER_MARGIN && Math.abs(after) > SWAY_EDGE_ORDER_MARGIN && before * after < 0) return true;
      }
    }
    return false;
  };
  // 第二轮（半窗补检，见第 5 步）时整段首尾 1/3 的校验收严（SWAY_SHORT_SEGMENT_RESIDUAL_*）。
  let halfWindowPass: boolean[] | null = null;
  const accept = (a: number, b: number, minimum = SWAY_MIN_SECONDS): boolean => {
    const t0 = times[a];
    const t1 = times[b];
    if (t1 - t0 + 1e-9 < minimum) return false;
    const third = (t1 - t0) / 3;
    const first = layoutOf(t0, t0 + third, swayLateralX);
    const last = layoutOf(t1 - third, t1, swayLateralX);
    const c = compare(first, last);
    // 将段分成三截，以中位站位判断单人是否持续单向逼近邻居。
    if ((expectedPeople ?? first.size) > LARGE_GROUP_MIN_PEOPLE && c) {
      const middle = layoutOf(t0 + third, t1 - third, swayLateralX);
      for (const [id, p] of first) {
        const mid = middle.get(id);
        const q = last.get(id);
        if (!mid || !q) continue;
        const dx = (q.x - p.x) / p.h - c.sx;
        if (Math.abs(dx) < SWAY_PAIR_DRIFT || (mid.x - p.x) * (q.x - mid.x) < 0) continue;
        for (const [other, neighbour] of first) {
          const end = last.get(other);
          if (other === id || !end) continue;
          const gap = Math.abs(p.x - neighbour.x) / p.h;
          const endGap = Math.abs(q.x - end.x) / q.h;
          if (endGap < 2 * SWAY_PAIR_DRIFT && gap - endGap > SWAY_PAIR_DRIFT) return false;
        }
      }
    }
    // 段首 1 秒和段尾 1 秒之间有两人左右反过来（各自相差 > SWAY_EDGE_ORDER_MARGIN 人高，比 ORDER_MARGIN 松）：
    // 短段里两人正好在中间交叉时，首 / 末 1/3 的中位站位都还挨着，过不了 ORDER_MARGIN（返工 2，慢换位扫参）。
    if (crossesInside(layoutOf(t0, t0 + SWAY_HALF_WINDOW_SECONDS, swayLateralX), layoutOf(t1 - SWAY_HALF_WINDOW_SECONDS, t1, swayLateralX))) return false;
    if (c === null || c.swap ||
        c.residualMean > (halfWindowPass ? SWAY_SHORT_SEGMENT_RESIDUAL_MEAN : SAME_FORMATION_DISTANCE) ||
        c.residualMax > (halfWindowPass ? SWAY_SHORT_SEGMENT_RESIDUAL_MAX : ONE_DANCER_DISTANCE) ||
        c.shift > SWAY_MAX_NET_SHIFT) return false;
    const series = (): SwayComparison[] => {
      const start = layoutOf(t0, t0 + SWAY_HALF_WINDOW_SECONDS, swayLateralX);
      const out: SwayComparison[] = [];
      for (let t = t0 + SWAY_HALF_WINDOW_SECONDS / 2; t <= t1 - SWAY_HALF_WINDOW_SECONDS / 2 + 1e-6; t += SWAY_PATH_STEP_SECONDS) {
        const step = compare(start, layoutOf(t - SWAY_HALF_WINDOW_SECONDS / 2, t + SWAY_HALF_WINDOW_SECONDS / 2, swayLateralX));
        if (step) out.push(step);
      }
      return out;
    };
    if (c.shift <= SWAY_AXIS_DRIFT_CHECK) return true;
    const steps = series();
    // 来回摆还是单向挪：每 SWAY_PATH_STEP_SECONDS 取 1 秒中位站位相对段首的全组平移，连起来的路程里净平移占多大比例。
    // 来回摆路程远大于净平移；单向慢慢挪（如 0.125 人高 / 秒，每段净平移都在 0.5 以内）路程 ≈ 净平移，不算站定。
    const offsets = steps.map((step) => ({ sx: step.sx, sy: step.sy }));
    let path = 0;
    let pathX = 0;
    let pathY = 0;
    for (let i = 1; i < offsets.length; i += 1) {
      path += Math.hypot(offsets[i].sx - offsets[i - 1].sx, DEPTH_WEIGHT * (offsets[i].sy - offsets[i - 1].sy));
      pathX += Math.abs(offsets[i].sx - offsets[i - 1].sx);
      pathY += DEPTH_WEIGHT * Math.abs(offsets[i].sy - offsets[i - 1].sy);
    }
    // 左右、前后各管各的（返工 1，看图：整组朝镜头推进）：任一方向净挪超过 SWAY_AXIS_DRIFT_CHECK、
    // 且占这个方向走过路程的比例 > SWAY_MAX_DRIFT_SHARE，就是朝一个方向挪，不算站定。
    const oneWay = (net: number, axisPath: number, threshold: number) =>
      net > threshold && (axisPath <= 0 || net / axisPath > SWAY_MAX_DRIFT_SHARE);
    if (oneWay(Math.abs(c.sx), pathX, SWAY_AXIS_DRIFT_CHECK) ||
        oneWay(DEPTH_WEIGHT * Math.abs(c.sy), pathY, SWAY_DEPTH_DRIFT_CHECK)) return false;
    if (c.shift <= SWAY_DRIFT_CHECK_SHIFT) return true;
    return path > 0 && c.shift / path <= SWAY_MAX_DRIFT_SHARE;
  };
  const adopt = (a: number, b: number) => {
    for (let k = a; k <= b; k += 1) {
      const entry = out.get(times[k])!;
      entry.hold = nextId;
      entry.loose = true;
      entry.stack = false;
      entry.sway = true;
    }
    nextId += 1;
  };
  // 按样子（全组宽度、站 / 蹲）切开：变化保持 ≥ SWAY_SHAPE_STABLE_SECONDS 才切。
  const shapePieces = (a: number, b: number): Array<[number, number]> => {
    const pieces: Array<[number, number]> = [];
    let start = a;
    // 参考宽度取这一截开头 1 秒的中位数（开头那一帧的 [t − 1, t] 窗口还带着进场的走位）。
    const widthNear = (k: number) => {
      const values: number[] = [];
      for (let m = k; m <= b && times[m] <= times[k] + SWAY_SHAPE_STABLE_SECONDS + 1e-6; m += 1) {
        if (Number.isFinite(widthOf[m])) values.push(widthOf[m]);
      }
      return values.length > 0 ? median(values) : NaN;
    };
    let refWidth = widthNear(a);
    let refUp = upright[a];
    const differs = (k: number) =>
      upright[k] !== refUp ||
      (Number.isFinite(widthOf[k]) && Number.isFinite(refWidth) && refWidth > 0 && widthOf[k] > 0 &&
        (widthOf[k] / refWidth > SWAY_MAX_WIDTH_RATIO || refWidth / widthOf[k] > SWAY_MAX_WIDTH_RATIO));
    for (let k = a + 1; k <= b; k += 1) {
      if (!Number.isFinite(refWidth)) refWidth = widthNear(k);
      if (!differs(k)) continue;
      let stable = k;
      while (stable + 1 <= b && differs(stable + 1)) stable += 1;
      if (times[stable] - times[k] < SWAY_SHAPE_STABLE_SECONDS - 1e-6) continue;
      // 返工 1：变化前那一截自己不到 SWAY_SHAPE_STABLE_SECONDS 时，它还算不上一个「样子」（多半是刚换完位、还没站稳），不切：
      // 参考改成变化后的样子接着往后看。和「变化要保持 1 秒才切」同一个口径。未命名编舞(4) 66.8–67.4 秒深弓步只有 0.6 秒，
      // 原来在 67.5 切开、前一截太短被丢，后一截又被别的检查拒掉，66.5–70.0 秒的前 2 后 3 整段没了（Fable 看图判误伤）。
      if (times[k - 1] - times[start] < SWAY_SHAPE_STABLE_SECONDS - 1e-6) {
        refWidth = widthNear(k);
        refUp = upright[k];
        continue;
      }
      // 宽度是慢慢变的：往回找到宽度开始偏离（超过门限的一半，按比例）的地方，中间这一截算变化过程，两边都不要。
      let end = k - 1;
      const half = Math.sqrt(SWAY_MAX_WIDTH_RATIO);
      while (end > start && upright[end] === refUp && Number.isFinite(widthOf[end]) && refWidth > 0 && widthOf[end] > 0 &&
          (widthOf[end] / refWidth > half || refWidth / widthOf[end] > half)) end -= 1;
      pieces.push([start, end]);
      // 右边对称处理（审查第 2 轮建议 5）：宽度还在变的那一截也不要，往后跳到接下来 1 秒的宽度都在 √1.3 倍以内再开始。
      start = k;
      const settled = (m: number) => {
        const values: number[] = [];
        for (let n = m; n <= b && times[n] <= times[m] + SWAY_SHAPE_STABLE_SECONDS + 1e-6; n += 1) {
          if (Number.isFinite(widthOf[n]) && widthOf[n] > 0) values.push(widthOf[n]);
        }
        return values.length === 0 || Math.max(...values) / Math.min(...values) <= half;
      };
      while (start < b && upright[start] === upright[k] && !settled(start)) start += 1;
      k = start;
      refWidth = widthNear(start);
      refUp = upright[start];
    }
    pieces.push([start, b]);
    return pieces;
  };
  // 左右相邻两人间距的单向变化（SWAY_PAIR_DRIFT）：返回变化最明显那一对的间距序列（每秒一个点）。
  // 返回变化最明显那一对：间距序列和这两人的编号（左、右）。
  const driftingPair = (a: number, b: number): { series: Array<{ t: number; s: number }>; left: number; right: number } | null => {
    const t0 = times[a];
    const t1 = times[b];
    const half = SWAY_HALF_WINDOW_SECONDS / 2;
    const samples: Array<{ t: number; layout: SwayLayout }> = [];
    // 用互不重叠的 1 秒窗口取点：0.5 秒步长时相邻点共用一半帧，检测抖动会在长段里累积成「路程」，把单向变化的占比压低。
    for (let t = t0 + half; t <= t1 - half + 1e-6; t += SWAY_HALF_WINDOW_SECONDS) samples.push({ t, layout: layoutOf(t - half, t + half, swayLateralX) });
    // 返工 3（审查第 3 轮 R1）：短段（不到 3 秒）取不满 3 个点时改用 0.5 秒步长（可重叠）；只有 2 个点时只看首尾净变化，
    // 不看占比（两点之间路程就等于净变化），但仍要求这两人在段外真的换了左右。
    const shortSegment = samples.length < 3;
    if (shortSegment) {
      samples.length = 0;
      for (let t = t0 + half; t <= t1 - half + 1e-6; t += SWAY_PATH_STEP_SECONDS) samples.push({ t, layout: layoutOf(t - half, t + half, swayLateralX) });
    }
    if (samples.length < 2) return null;
    const first = [...samples[0].layout].sort((p, q) => p[1].x - q[1].x);
    // 整组一起拉开 / 收拢（itzy 60–63 秒「拉开的一排」）不算换位：每个点的间距先按全组宽度缩放回第一个点的宽度。
    const ids = first.map(([id]) => id);
    const widthAt = (layout: SwayLayout) => {
      const xs = ids.flatMap((id) => (layout.has(id) ? [layout.get(id)!.x] : []));
      return xs.length === ids.length && xs.length >= 2 ? Math.max(...xs) - Math.min(...xs) : NaN;
    };
    const width0 = widthAt(samples[0].layout);
    let worst: { series: Array<{ t: number; s: number }>; left: number; right: number } | null = null;
    let worstNet = 0;
    for (let i = 0; i + 1 < first.length; i += 1) {
      const left = first[i][0];
      const right = first[i + 1][0];
      const series: Array<{ t: number; s: number }> = [];
      for (const sample of samples) {
        const p = sample.layout.get(left);
        const q = sample.layout.get(right);
        if (!p || !q) continue;
        const w = widthAt(sample.layout);
        const scale = Number.isFinite(w) && Number.isFinite(width0) && w > 0 ? width0 / w : 1;
        series.push({ t: sample.t, s: (scale * (q.x - p.x)) / ((p.h + q.h) / 2) });
      }
      if (series.length < 2) continue;
      const net = Math.abs(series[series.length - 1].s - series[0].s);
      let path = 0;
      // 每步先扣掉 SWAY_PAIR_NOISE（1 秒中位脚点的检测抖动），免得长段里抖动累积成路程。
      for (let k = 1; k < series.length; k += 1) path += Math.max(0, Math.abs(series[k].s - series[k - 1].s) - SWAY_PAIR_NOISE);
      // 只认「段外不远处这两人真的换了左右」的那种单向变化（慢换位）：间距在哪头变小，就往那头的段外看
      // SWAY_PAIR_CONTEXT_SECONDS 秒，两人左右顺序反过来了才算。真队形里有人慢慢挪近 / 挪开但没和邻居换位的（itzy 116–119 秒 V 字），不算。
      const shrinkingAtEnd = Math.abs(series[series.length - 1].s) < Math.abs(series[0].s);
      const sign = Math.sign(shrinkingAtEnd ? series[0].s : series[series.length - 1].s);
      const crossedOutside = () => {
        for (let k = 0; k < SWAY_PAIR_CONTEXT_SECONDS; k += 1) {
          const lo = shrinkingAtEnd ? t1 + k : t0 - k - 1;
          const layout = layoutOf(lo, lo + 1, swayLateralX);
          const p = layout.get(left);
          const q = layout.get(right);
          if (p && q && Math.sign(q.x - p.x) === -sign) return true;
        }
        return false;
      };
      const oneWayEnough = shortSegment || (path > 0 && net / path > SWAY_MAX_DRIFT_SHARE);
      if (net > SWAY_PAIR_DRIFT && oneWayEnough && net > worstNet && crossedOutside()) {
        worst = { series, left, right };
        worstNet = net;
      }
    }
    return worst;
  };
  const indexRange = (from: number, to: number, a: number, b: number): [number, number] | null => {
    let lo = Math.max(a, firstAtOrAfter(from));
    let hi = lo - 1;
    while (hi + 1 <= b && times[hi + 1] <= to + 1e-6) hi += 1;
    return hi > lo ? [lo, hi] : null;
  };
  // 整段校验；不过时：
  // 1. 有相邻两人间距在单向变（慢换位）→ 剔掉变化过程，两边再试；
  // 2. 否则按左右顺序变化切开再各自试。审查 M2：orderKey 用 [t − 1, t] 的中位站位，顺序在 t 处变了，换位大致发生在
  //    [t − 1, t] 前后；变化点前 2 个半窗到后 1 个半窗之间的帧就是换位过程，剔掉，只试两边。
  // 返工 1：慢换位拆开后剩下的一截不到 SWAY_MIN_SECONDS、但紧贴着一个本来就够格的段（中间不隔帧）时，可以并进那一段，
  // 只延长它的起止（loose 帧不参与算站位）。三个条件都要：
  // 1. 换位那两人在这一截里的间距，和紧挨着那一段相邻 1 秒里的间距差不到 SWAY_PAIR_DRIFT（driftingPair 里「这两人在挪」的量），
  //    即已经走到位、不是还在走（未命名编舞(4) 166.3–167.6 对 167.7–168.7：−0.87 / −1.01，差 0.14）；
  // 2. 连上那一段过整段校验（accept）；
  // 3. 调用方另外要求两人在拆开的这一截里真的换完了左右（间距正负号变了）。
  // 未命名编舞(4) 161.8–167.6：164.6–165.3 秒 3 号往左穿，拆开后后一截 166.3–167.6 只有 1.3 秒，原来被丢，
  // 紧接着的 167.7 秒起已经是够格的段，Fable 看图判真正站定从 165.7–166.0 秒开始。
  // 条件 1 拦的是换位还没走完、段就到头的（formationSwayHolds 慢换位扫参：8–12 秒换位里 10.8–11.2 那一截，−0.35 / −0.61，差 0.26）。
  const pairSpacing = (t0: number, t1: number, left: number, right: number): number | null => {
    const layout = layoutOf(t0, t1, swayLateralX);
    const p = layout.get(left);
    const q = layout.get(right);
    return p && q ? (q.x - p.x) / ((p.h + q.h) / 2) : null;
  };
  const extendNeighbour = (a: number, b: number, pair: { left: number; right: number }): boolean => {
    if (times[b] - times[a] + 1e-9 >= SWAY_MIN_SECONDS) return false;
    const here = pairSpacing(times[a], times[b], pair.left, pair.right);
    if (here === null) return false;
    const settledNextTo = (t0: number, t1: number) => {
      const there = pairSpacing(t0, t1, pair.left, pair.right);
      return there !== null && Math.abs(there - here) < SWAY_PAIR_DRIFT;
    };
    const neighbourAt = (k: number): number | null => {
      if (k < 0 || k >= sorted.length || !locked[k]) return null;
      const entry = out.get(times[k])!;
      return entry.stack || entry.hold === null ? null : entry.hold;
    };
    const join = (id: number, lo: number, hi: number): boolean => {
      if (!accept(lo, hi)) return false;
      for (let k = a; k <= b; k += 1) {
        const entry = out.get(times[k])!;
        entry.hold = id;
        entry.loose = true;
        entry.stack = false;
        entry.sway = true;
      }
      return true;
    };
    const next = neighbourAt(b + 1);
    if (next !== null && settledNextTo(times[b + 1], times[b + 1] + SWAY_HALF_WINDOW_SECONDS) &&
        join(next, a, firstAtOrAfter(span.get(next)!.last))) return true;
    const prev = neighbourAt(a - 1);
    return prev !== null && settledNextTo(times[a - 1] - SWAY_HALF_WINDOW_SECONDS, times[a - 1]) &&
      join(prev, firstAtOrAfter(span.get(prev)!.first), b);
  };
  // 半窗补检允许跨空档连接，换位后刚站稳的几帧可能被接回旧段，末 1/3 的中位数仍是旧排法。
  // 只在尾端和段外都能确认同一对换了左右、且空档前仍独立够格时，把换位过程留给走位。
  const settledEnd = (a: number, b: number): number => {
    if (!halfWindowPass?.[b] || b + 1 >= times.length) return b;
    const half = SWAY_SHORT_HALF_WINDOW_SECONDS;
    let tail = b;
    while (tail > a && halfWindowPass[tail - 1]) {
      tail -= 1;
      if (times[b] - times[tail] > half + 1e-6) return b;
    }
    let end = tail - 1;
    while (end > a && !halfWindowPass[end]) end -= 1;
    if (end <= a || tail - end - 1 < SWAY_MIN_SAMPLES || !accept(a, end) || driftingPair(a, end)) return b;
    const before = layoutOf(times[end] - half, times[end], swayLateralX);
    const edge = layoutOf(times[b] - half / 2, times[b], swayLateralX);
    const after = layoutOf(times[b + 1], times[b] + half, swayLateralX);
    const ids = [...before.keys()].filter(id => edge.has(id) && after.has(id));
    if (ids.length < need) return b;
    for (const i of ids) {
      for (const j of ids) {
        if (i < j && pairSwappedLeftRight(before.get(i)!, before.get(j)!, edge.get(i)!, edge.get(j)!) &&
            pairSwappedLeftRight(before.get(i)!, before.get(j)!, after.get(i)!, after.get(j)!)) return end;
      }
    }
    return b;
  };
  const tryRun = (a: number, b: number, depth = 0): void => {
    if (b <= a || times[b] - times[a] + 1e-9 < SWAY_MIN_SECONDS) return;
    const drift = driftingPair(a, b);
    if (drift) {
      if (depth >= SWAY_MAX_SPLIT_DEPTH) return;
      const series = drift.series;
      const start = series[0].s;
      const end = series[series.length - 1].s;
      const leave = series.find((point) => Math.abs(point.s - start) > SWAY_PAIR_DRIFT / 2)?.t ?? times[b];
      const arrive = [...series].reverse().find((point) => Math.abs(point.s - end) > SWAY_PAIR_DRIFT / 2)?.t ?? times[a];
      const before = indexRange(times[a], leave - SWAY_HALF_WINDOW_SECONDS, a, b);
      const after = indexRange(arrive + SWAY_HALF_WINDOW_SECONDS, times[b], a, b);
      // 两人在这一截里真的换完了左右（间距正负号变了），换位前、换位后剩下的那一截才算站好了，才可能并进紧挨着的段；
      // 只是两人越走越近、要到段外才交叉的（未命名编舞(5) 110.3–114.9 秒 0.44 → 0.14），剩下的那一截还在走，不并。
      const crossedHere = start * end < 0;
      if (before && !(crossedHere && extendNeighbour(before[0], before[1], drift))) tryRun(before[0], before[1], depth + 1);
      if (after && (!before || after[0] > before[1]) && !(crossedHere && extendNeighbour(after[0], after[1], drift))) {
        tryRun(after[0], after[1], depth + 1);
      }
      return;
    }
    if (accept(a, b)) {
      adopt(a, settledEnd(a, b));
      return;
    }
    // 按左右顺序切只切一层（第 1 轮起的规则）。
    if (depth > 0) return;
    const cuts: number[] = [];
    for (let k = a + 1; k <= b; k += 1) {
      if (orderKey[k] === orderKey[k - 1]) continue;
      let stable = k;
      while (stable + 1 <= b && orderKey[stable + 1] === orderKey[k]) stable += 1;
      if (times[stable] - times[k] < SWAY_ORDER_STABLE_SECONDS - 1e-6) continue;
      cuts.push(times[k]);
    }
    // 返工 2：左右顺序没变、整段又不过时，再看全组宽度：相对段首 1 秒偏离超过 √SWAY_MAX_WIDTH_RATIO（「样子变了就切」里
    // 「宽度开始偏离」的那个量）并保持 ≥ SWAY_SHAPE_STABLE_SECONDS 的第一处，当作一个切点，和左右顺序切点一样剔掉前后的变化过程。
    // studio-04：2.8–8.9 秒前段一横排、4.0–4.8 秒收拢成菱形，左右顺序没变；宽度 1.65 → 1.34 人高（1.23 倍）不到
    // 「样子变了就切」的 1.3 倍，整段又因为前后不是一个队形而不过，菱形 4.9–8.9 秒整段丢掉（Fable 看图判误伤）。
    // 返工 1 之前靠脚点来回跳把宽度变化放大到 1.34 倍、碰巧切开；修正 A 去掉噪声后要明说这一步。
    if (cuts.length === 0) {
      const values: number[] = [];
      for (let m = a; m <= b && times[m] <= times[a] + SWAY_SHAPE_STABLE_SECONDS + 1e-6; m += 1) {
        if (Number.isFinite(widthOf[m]) && widthOf[m] > 0) values.push(widthOf[m]);
      }
      const refWidth = values.length > 0 ? median(values) : NaN;
      const half = Math.sqrt(SWAY_MAX_WIDTH_RATIO);
      const departed = (m: number) => Number.isFinite(refWidth) && Number.isFinite(widthOf[m]) && widthOf[m] > 0 &&
        (widthOf[m] / refWidth > half || refWidth / widthOf[m] > half);
      for (let k = a + 1; k <= b; k += 1) {
        if (!departed(k)) continue;
        let stable = k;
        while (stable + 1 <= b && departed(stable + 1)) stable += 1;
        if (times[stable] - times[k] < SWAY_SHAPE_STABLE_SECONDS - 1e-6) {
          k = stable;
          continue;
        }
        cuts.push(times[k]);
        break;
      }
    }
    if (cuts.length === 0) return;
    let from = times[a];
    for (const cut of [...cuts, Infinity]) {
      const range = indexRange(from, Math.min(times[b], cut - 2 * SWAY_HALF_WINDOW_SECONDS), a, b);
      if (range) tryRun(range[0], range[1], depth + 1);
      from = cut + SWAY_HALF_WINDOW_SECONDS;
    }
  };
  for (const [a, b] of runs) {
    for (const [pieceA, pieceB] of shapePieces(a, b)) tryRun(pieceA, pieceB);
  }

  // 5. 基础修复派活单 B-3：半窗补检。上面逐帧比的是前后各 1 秒，一个 2.5–4 秒的真站定两头各被走位混进去约 1 秒，剩下不到 2 秒就丢了；
  //    片头 / 片尾也只有一侧有画面。只在还没进任何够格段（含上面刚补的）的帧上，改比前后各 SWAY_SHORT_HALF_WINDOW_SECONDS 秒；
  //    片头 / 片尾那一侧不够半窗时，改比这一帧往里的两个相邻半窗。连成段后走同一套整段校验（tryRun：≥ 2 秒、慢换位、样子变了就切）。
  const first = times[0];
  const last = times[times.length - 1];
  const half = SWAY_SHORT_HALF_WINDOW_SECONDS;
  const framePasses = (a: SwayLayout, b: SwayLayout) => {
    const c = compare(a, b);
    return c !== null && !c.swap && c.residualMean <= SWAY_FRAME_RESIDUAL_MEAN && c.residualMax <= SWAY_FRAME_RESIDUAL_MAX;
  };
  // 离已有段不到 SWAY_SHORT_KEEP_OFF_SECONDS 的帧也不补：贴着已有段补出来的一截多半是那一段两头的换位过程，
  // 补上就把已有段的起止往换位里拉（未命名编舞(5) 认可卡 8、15+16、18 的起止都会被拉长 0.6–0.7 秒）。
  const covered = (i: number) => {
    const entry = out.get(times[i])!;
    return locked[i] || (entry.hold !== null && entry.sway === true);
  };
  const nearExistingHold = (i: number) => {
    for (let k = firstAtOrAfter(times[i] - SWAY_SHORT_KEEP_OFF_SECONDS); k < sorted.length && times[k] <= times[i] + SWAY_SHORT_KEEP_OFF_SECONDS + 1e-6; k += 1) {
      if (covered(k)) return true;
    }
    return false;
  };
  const taken = sorted.map((_, i) => nearExistingHold(i));
  const shortPasses = sorted.map((frame, i) => {
    if (taken[i]) return false;
    const t = frame.timestamp;
    if (t - first < half - 1e-6) return framePasses(layoutOf(t, t + half), layoutOf(t + half, t + 2 * half));
    if (last - t < half - 1e-6) return framePasses(layoutOf(t - 2 * half, t - half), layoutOf(t - half, t));
    return framePasses(layoutOf(t - half, t), layoutOf(t, t + half));
  });
  halfWindowPass = shortPasses;
  for (const [a, b] of runsOf(shortPasses, taken)) {
    for (const [pieceA, pieceB] of shapePieces(a, b)) tryRun(pieceA, pieceB);
  }

  // 两次换位之间的短暂停稳：长窗吃掉两头，短窗又可能把旁边的换位接进来，整段校验因此不过。
  // 只补两头都确有换位、这一截每帧全员左右次序都没变的空白。沿用原门限，不改动已有站定段。
  if (expectedPeople === undefined || expectedPeople < LOOSE_MIN_PEOPLE) return;
  const observations = sorted.map((frame, i) => {
    if (taken[i] || frame.rawDetectionCount === 0 || frame.persons.length !== expectedPeople || covered(i)) return null;
    const layout: SwayLayout = new Map();
    let borrowed = 0;
    for (const p of frame.persons) {
      const id = p.targetDancerId;
      if (id === undefined || p.trackingState !== "tracked" || p.needsReview || layout.has(id) ||
          !(p.confidence >= IDENTITY_MIN_DETECTION_SCORE) || !(p.identityConfidence > 0)) return null;
      const h = tall.get(frame)?.get(id);
      if (!h || h <= 0) return null;
      layout.set(id, { x: swayLateralX(p, h), y: p.footPoint.y, h });
      if (isBorrowedBox(p, frame)) borrowed++;
    }
    return borrowed > maxHeldDancersFor(expectedPeople) ? null : { order: orderKeyOf(layout), layout, borrowed };
  });
  const swappedOutside = (layout: SwayLayout, edge: number, before: boolean) => {
    for (let i = 0; i < SWAY_PAIR_CONTEXT_SECONDS; i++) {
      const t = before ? edge - i - 1 : edge + i;
      if (t < times[0] - 1e-6 || t + 1 > times[times.length - 1] + 1e-6) break;
      if (compare(layout, layoutOf(t, t + 1, swayLateralX))?.swap) return true;
    }
    return false;
  };
  // 只用最近一段向内的排法证明换边。不能跳过同排法的邻段，借更远的换位把它的尾巴也算成一张卡。
  const adjacentSwap = (layout: SwayLayout, edge: number, direction: -1 | 1) => {
    for (let i = edge + direction; i >= 0 && i < times.length; i += direction) {
      if (Math.abs(times[i] - times[edge]) > SWAY_SHORT_KEEP_OFF_SECONDS + 1e-6) break;
      if (!covered(i)) continue;
      const start = direction < 0 ? times[i] - SWAY_HALF_WINDOW_SECONDS : times[i];
      const neighbour = layoutOf(start, start + SWAY_HALF_WINDOW_SECONDS, swayLateralX);
      return neighbour.size === expectedPeople && compare(layout, neighbour)?.swap === true;
    }
    return null;
  };
  const settled = (fixed: typeof observations, a: number, b: number, adjacent: boolean) => {
    if (b >= times.length) return false;
    const t0 = times[a];
    const t1 = times[b];
    let fullWindows = 0;
    let standing = false;
    for (let i = a; i <= b; i++) {
      const item = fixed[i];
      if (!item || item.order !== fixed[a]!.order || (i > a && times[i] - times[i - 1] > 1.5 * step + 1e-6)) return false;
      // 两端半窗会看进换位；段内必须连续通过短窗，且不能靠从邻帧借来的框证明站定。
      if (Math.min(times[i] - t0, t1 - times[i]) < half / 2 - 1e-6) continue;
      if (item.borrowed || !shortPasses[i]) return false;
      if (passes[i]) fullWindows++;
      if (out.get(times[i])!.standing) standing = true;
    }
    // 不到排法站定时长时，必须另有站定速度门的证据，才允许用普通站定的最短时长。
    if (fullWindows < SWAY_MIN_SAMPLES || (!standing && t1 - t0 < SWAY_MIN_SECONDS - 1e-6)) return false;
    if (!accept(a, b, MERGE_MIN_SECONDS)) return false;
    const third = (t1 - t0) / 3;
    const left = layoutOf(t0, t0 + third, swayLateralX);
    const right = layoutOf(t1 - third, t1, swayLateralX);
    const c = compare(left, right);
    if (!c || c.shift > SWAY_AXIS_DRIFT_CHECK || left.size !== expectedPeople || right.size !== expectedPeople) return false;
    // 短暂停稳不能像大组排法站定那样略掉一个离群者，也不能只靠全组摆回原位。
    for (const [id, p] of left) {
      const q = right.get(id);
      if (!q) return false;
      const h = (p.h + q.h) / 2;
      if (Math.hypot((q.x - p.x) / h - c.sx, DEPTH_WEIGHT * ((q.y - p.y) / h - c.sy)) > SWAY_SHORT_SEGMENT_RESIDUAL_MAX) return false;
    }
    const centre = layoutOf(t0, t1, swayLateralX);
    for (let i = a; i <= b; i++) {
      const dx = [...fixed[i]!.layout].map(([id, p]) => (p.x - centre.get(id)!.x) / p.h);
      if (Math.abs(median(dx)) > SWAY_AXIS_DRIFT_CHECK) return false;
    }
    if (adjacent) {
      const before = adjacentSwap(left, a, -1);
      const after = adjacentSwap(right, b, 1);
      if (before === false || after === false || (before === null && after === null)) return false;
    }
    return swappedOutside(left, t0, true) && swappedOutside(right, t1, false) && !driftingPair(a, b) && shapePieces(a, b).length === 1;
  };
  // 先保留普通补段的优先权。再检查它们之间的余隙，早先长窗站定段的保护范围 taken 始终不放开。
  for (const adjacent of [false, true]) {
    if (adjacent && adjacentUntil < times[0]) break;
    const fixed = observations.map((item, i) => !item || (adjacent ? covered(i) : nearExistingHold(i)) ? null : item);
    for (let a = 0; a < times.length; a++) {
      if (adjacent && times[a] > adjacentUntil) break;
      if (!fixed[a]) continue;
      let b = firstAtOrAfter(times[a] + SWAY_MIN_SECONDS);
      if (!settled(fixed, a, b, adjacent)) {
        b = firstAtOrAfter(times[a] + MERGE_MIN_SECONDS);
        if (!settled(fixed, a, b, adjacent)) continue;
      }
      while (settled(fixed, a, b + 1, adjacent)) b++;
      // 不足长窗的站位若用到了多框中的推断身份，完整窗口可供取位，
      // 播放时和紧邻换位的补段一样只锁站稳的部分，也只占剩余名额。
      const inferred = times[b] - times[a] < SWAY_MIN_SECONDS - 1e-6 && sorted.slice(a,b+1).some(f =>
        (f.detectionCandidates?.length ?? 0) > expectedPeople &&
        f.persons.some(p => p.identityConfidence === INFERRED_IDENTITY_CONFIDENCE));
      if (inferred && times[a] > adjacentUntil) continue;
      adopt(a, b);
      if (adjacent || inferred) {
        for (let i = a; i <= b; i++) out.get(times[i])!.adjacentHold = true;
      }
      a = b;
      while (a + 1 < times.length && times[a + 1] <= times[b] + SWAY_SHORT_KEEP_OFF_SECONDS + 1e-6) a++;
    }
  }
  // 改号边界会改变跨界半窗。只在所有正常切段都没找到这一站时，原样复验旧自动段的完整取样范围。
  // 取位帧必须仍有支持，短窗须连成一个足长的段。拒绝缩短、分裂、漂移或靠近已占用段的范围。
  for (const segment of recheck ?? []) {
    const pose = segment.positionFrameTimestamps;
    if (!pose?.length || !segment.sourceFrameTimestamps.length) continue;
    const a = firstAtOrAfter(segment.startTime);
    const b = a + segment.sourceFrameTimestamps.length - 1;
    if (segment.sourceFrameTimestamps.some((t,i) => times[a+i] !== t || nearExistingHold(a+i)) ||
      pose.some(t => !shortPasses[firstAtOrAfter(t)])) continue;
    const support = runsOf(shortPasses.map((pass,i) => pass && i >= a && i <= b), taken);
    if (support.length !== 1 || times[support[0][1]] - times[support[0][0]] < SWAY_MIN_SECONDS - 1e-9) continue;
    const pieces = shapePieces(a, b);
    if (pieces.length !== 1 || pieces[0][0] !== a || pieces[0][1] !== b ||
      driftingPair(a, b) || !accept(a, b) || settledEnd(a, b) !== b) continue;
    adopt(a, b);
    for (let i = a; i <= b; i++) out.get(times[i])!.rechecked = true;
  }
}

/** 相邻两个站定段之间最多隔多久（秒）还算「一路慢慢挪过去」；超过就是站定、走位、再站定。 */
const DRIFT_GAP_SECONDS = 0.5;

/**
 * 整组人保持同一个队形慢慢平移（studio-10 第 155–164 秒一排人边跳边往后退），会被切成好几个一模一样的队形。
 * Winter（2026-11-18）：只保留起点和终点。做法：相邻站定段之间几乎没有空档、去掉整组平移后每个人的相对站位没变，
 * 而且每一步整组只挪了一小段（不超过 0.6 个人高），就算同一次漂移；一串漂移里有三段以上时，中间的段改成过渡，只留第一段和最后一段（两端也要是同一个队形）。
 */
function collapseDrift(
  sorted: NativePoseFrameDetection[], out: Map<number, FrameMotion>,
  smoothed: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>, tall: ReferenceHeights,
  /** 只把排法站定通道补上的段（sway）改成过渡，原有的段不动（2026-12-01）。 */
  onlySway = false,
): void {
  type Hold = { id: number; first: number; last: number; cx: number; cy: number; height: number; place: Map<number, { x: number; y: number }>; sway: boolean };
  const byId = new Map<number, NativePoseFrameDetection[]>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.hold === null || entry.stack) continue;
    byId.set(entry.hold, [...(byId.get(entry.hold) ?? []), frame]);
  }
  const holds: Hold[] = [];
  for (const [id, frames] of byId) {
    const first = frames[0].timestamp;
    const last = frames[frames.length - 1].timestamp;
    if (last - first + 1e-9 < MERGE_MIN_SECONDS) continue;
    // 每个人脚点（像素）取中位数，减去整组的平均位置，再除以这一段的人高：整组往后退时人和间距一起变小，除以人高后可比。
    const samples = new Map<number, NativePosePoint[]>();
    const heights: number[] = [];
    for (const frame of frames) {
      for (const person of frame.persons) {
        const dancer = person.targetDancerId;
        if (dancer === undefined) continue;
        heights.push(tall.get(frame)?.get(dancer) ?? person.bbox.y2 - person.bbox.y1);
        samples.set(dancer, [...(samples.get(dancer) ?? []), smoothed.get(frame)?.get(dancer) ?? person.footPoint]);
      }
    }
    const height = median(heights);
    if (samples.size < LOOSE_MIN_PEOPLE || !(height > 0)) continue;
    const raw = new Map([...samples].map(([dancer, list]) => [dancer, { x: median(list.map((p) => p.x)), y: median(list.map((p) => p.y)) }]));
    const cx = [...raw.values()].reduce((sum, p) => sum + p.x, 0) / raw.size;
    const cy = [...raw.values()].reduce((sum, p) => sum + p.y, 0) / raw.size;
    holds.push({
      id, first, last, cx, cy, height,
      place: new Map([...raw].map(([dancer, p]) => [dancer, { x: (p.x - cx) / height, y: (p.y - cy) / height }])),
      sway: frames.every((frame) => out.get(frame.timestamp)?.sway === true),
    });
  }
  holds.sort((a, b) => a.first - b.first);
  const sameShape = (a: Hold, b: Hold) => {
    const gaps = [...a.place].flatMap(([id, p]) => {
      const q = b.place.get(id);
      return q ? [Math.hypot(p.x - q.x, DEPTH_WEIGHT * (p.y - q.y))] : [];
    });
    return gaps.length >= LOOSE_MIN_PEOPLE && gaps.length === a.place.size && gaps.length === b.place.size &&
      gaps.reduce((sum, value) => sum + value, 0) / gaps.length <= SAME_FORMATION_DISTANCE && Math.max(...gaps) <= ONE_DANCER_DISTANCE;
  };
  // 每一步本身要小：整组挪动不超过「一个人换到新位置」的门槛，只是一步步累积起来才变成了另一个位置。
  // 一步就挪了一大段的，是「站定、走位、再站定」，中间那段要留着。
  const smallStep = (a: Hold, b: Hold) => {
    const height = (a.height + b.height) / 2;
    return Math.hypot((b.cx - a.cx) / height, DEPTH_WEIGHT * (b.cy - a.cy) / height) <= ONE_DANCER_DISTANCE;
  };
  let start = 0;
  while (start < holds.length) {
    let end = start;
    while (end + 1 < holds.length && holds[end + 1].first - holds[end].last <= DRIFT_GAP_SECONDS + 1e-9 && smallStep(holds[end], holds[end + 1]) &&
      sameShape(holds[end], holds[end + 1]) && sameShape(holds[start], holds[end + 1])) end += 1;
    if (end - start >= 2) {
      const middle = new Set(holds.slice(start + 1, end).filter((item) => !onlySway || item.sway).map((item) => item.id));
      for (const entry of out.values()) {
        if (entry.hold !== null && middle.has(entry.hold)) {
          entry.hold = null;
          entry.loose = false;
          entry.sway = false;
        }
      }
    }
    start = end + 1;
  }
}

/**
 * 一帧的动静：所属站定段、稳不稳；loose = 靠「排法没变」并进来的帧；stack = 一路纵队的帧；standing = 通过站定速度门限；
 * heightChangeRate = ±0.5s 框高变化率；sway = 由排法站定通道（整组来回摆、排法不变）补上的帧（同时也是 loose）。
 */
export interface FrameMotion {
  hold: number | null;
  /** 原自动段经本次改号重验通过，只在本次装配中使用。 */
  rechecked?: true;
  calmness: number;
  loose?: boolean;
  stack?: boolean;
  sway?: boolean;
  /** 紧邻换位补出的短段，查找窗口两侧仍可能在移动。 */
  adjacentHold?: boolean;
  standing?: boolean;
  heightChangeRate?: number;
}

/** 至少要有这么多个编号相同的人，才比较两帧的排法。 */
const LOOSE_MIN_PEOPLE = 3;

/** 两个人左右相差超过这么多（按人高）才算「谁在谁左边」是确定的；前后同理。 */
export const ORDER_MARGIN = 0.15;

export const DEPTH_MARGIN = 0.06;

/** 去掉整组平移之后，每个人左右位置变化的平均值上限（按人高）。 */
const LOOSE_SPREAD = 0.25;

/** 同上，单独一个人的上限。 */
const LOOSE_ONE_DANCER_SPREAD = 0.6;

/** 一路纵队：至少几个人才判；所有人框并起来不超过多少个人高宽；前后多少秒内要见过整组人。 */
const STACK_MIN_PEOPLE = 4;

const STACK_WIDTH = 0.75;

const STACK_CONTEXT_SECONDS = 3;

/**
 * 两帧之间是否有任意两人明确互换了左右（超过 ORDER_MARGIN）或前后（超过 DEPTH_MARGIN）顺序。
 * 供 sameArrangement 与相邻队形合并（R-04）共用。
 */
export function hasOrderSwap(
  a: NativePoseFrameDetection,
  b: NativePoseFrameDetection,
  tall?: ReferenceHeights,
): boolean {
  const pairs = a.persons.flatMap((person) => {
    const other = person.targetDancerId === undefined ? undefined
      : b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    return other ? [{ a: person, b: other }] : [];
  });
  if (pairs.length < 2) return false;
  const heightOf = (frame: NativePoseFrameDetection, person: NativePosePerson) =>
    tall?.get(frame)?.get(person.targetDancerId!) ?? person.bbox.y2 - person.bbox.y1;
  const heightA = median(pairs.map((pair) => heightOf(a, pair.a)));
  const heightB = median(pairs.map((pair) => heightOf(b, pair.b)));
  if (!(heightA > 0) || !(heightB > 0)) return false;
  for (let i = 0; i < pairs.length; i += 1) {
    for (let j = i + 1; j < pairs.length; j += 1) {
      const sideA = (pairs[i].a.footPoint.x - pairs[j].a.footPoint.x) / heightA;
      const sideB = (pairs[i].b.footPoint.x - pairs[j].b.footPoint.x) / heightB;
      if (Math.abs(sideA) > ORDER_MARGIN && Math.abs(sideB) > ORDER_MARGIN && sideA * sideB < 0) return true;
      const depthA = (pairs[i].a.bbox.y2 - pairs[j].a.bbox.y2) / heightA;
      const depthB = (pairs[i].b.bbox.y2 - pairs[j].b.bbox.y2) / heightB;
      if (Math.abs(depthA) > DEPTH_MARGIN && Math.abs(depthB) > DEPTH_MARGIN && depthA * depthB < 0) return true;
    }
  }
  return false;
}

/** 两帧的排法是否相同：没有哪两个人明确地换了左右或换了前后，整组平移、左右间距和前后间距都在门槛内。 */
function sameArrangement(a: NativePoseFrameDetection, b: NativePoseFrameDetection, tall?: ReferenceHeights): boolean {
  const pairs = a.persons.flatMap((person) => {
    const other = person.targetDancerId === undefined ? undefined
      : b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    return other ? [{ a: person, b: other }] : [];
  });
  if (pairs.length < LOOSE_MIN_PEOPLE) return false;
  const heightOf = (frame: NativePoseFrameDetection, person: NativePosePerson) =>
    tall?.get(frame)?.get(person.targetDancerId!) ?? person.bbox.y2 - person.bbox.y1;
  const heightA = median(pairs.map((pair) => heightOf(a, pair.a)));
  const heightB = median(pairs.map((pair) => heightOf(b, pair.b)));
  if (!(heightA > 0) || !(heightB > 0)) return false;
  if (hasOrderSwap(a, b, tall)) return false;
  const shiftsX = pairs.map((pair) => pair.a.footPoint.x / heightA - pair.b.footPoint.x / heightB);
  const meanX = shiftsX.reduce((sum, value) => sum + value, 0) / shiftsX.length;
  if (Math.abs(meanX) > LOOSE_MEAN_SHIFT_LIMIT) return false;
  const spreadX = shiftsX.map((value) => Math.abs(value - meanX));
  if (spreadX.reduce((sum, value) => sum + value, 0) / spreadX.length > LOOSE_SPREAD ||
      Math.max(...spreadX) > LOOSE_ONE_DANCER_SPREAD) return false;

  // R-08：前后方向（y）同样检查整组平移和乘 DEPTH_WEIGHT 后的离散度，拦下跨排移动的高速 loose 段。
  const shiftsY = pairs.map((pair) => pair.a.bbox.y2 / heightA - pair.b.bbox.y2 / heightB);
  const meanY = shiftsY.reduce((sum, value) => sum + value, 0) / shiftsY.length;
  if (Math.abs(meanY) * DEPTH_WEIGHT > LOOSE_MEAN_SHIFT_LIMIT) return false;
  const spreadY = shiftsY.map((value) => Math.abs(value - meanY) * DEPTH_WEIGHT);
  return spreadY.reduce((sum, value) => sum + value, 0) / spreadY.length <= LOOSE_DEPTH_SPREAD &&
    Math.max(...spreadY) <= LOOSE_ONE_DANCER_SPREAD;
}

/**
 * 这一帧是不是一路纵队的候选帧：有人没被看见，看得见的人框（含没编号的）全挤在一个身位宽里。
 * 返回这一帧可见的有效框数（0 表示不是纵队候选帧；1 表示单框候选，须在整段级别验证前后 2 秒沿中线露面）。
 */
function stackedBoxCount(frame: NativePoseFrameDetection, expectedPeople: number): number {
  const persons = frame.persons.filter((person) => person.targetDancerId !== undefined);
  if (persons.length === 0 || persons.length >= expectedPeople) return 0;
  const strongCandidates = (frame.detectionCandidates ?? []).filter(
    (candidate) => candidate.bbox && candidate.confidence >= IDENTITY_MIN_DETECTION_SCORE,
  );
  const boxes = [
    ...persons.map((person) => person.bbox),
    ...strongCandidates.map((candidate) => candidate.bbox),
  ];
  const height = median(persons.map((person) => person.bbox.y2 - person.bbox.y1));
  if (!(height > 0)) return 0;
  const width = Math.max(...boxes.map((box) => box.x2)) - Math.min(...boxes.map((box) => box.x1));
  if (width > STACK_WIDTH * height) return 0;
  return Math.max(persons.length, strongCandidates.length);
}

/**
 * 基础修复派活单 B-4：一路纵队候选段贴画面左右边、或在横扫时不算纵队。
 * 实测（A 后 14 + 5 + ITZY 全部纵队候选段）：真纵队 edgeGap ≥ 0.86、每人横移中位 ≤ 0.22、整簇横移 ≤ 0.08 人高 / 秒；
 * tippytoes 194.5 秒全员往左下场 edgeGap 0.0004、每人 0.35；aespa 48.8 秒四人穿插整簇 0.28；illit 7.0 秒整簇 0.33。
 */
export const STACK_EDGE_GAP_HEIGHTS = 0.25;
export const STACK_MAX_DANCER_SWEEP = 0.3;
export const STACK_MAX_CLUSTER_SWEEP = 0.2;

/** 见 STACK_EDGE_GAP_HEIGHTS；横扫只在高采样率（一段有好几帧）时看。 */
export function stackRunLeavingOrSweeping(runFrames: NativePoseFrameDetection[], highFps: boolean): boolean {
  const evidence = stackRunEvidence(runFrames);
  if (evidence.edgeGap < STACK_EDGE_GAP_HEIGHTS) return true;
  return highFps && (evidence.sweep > STACK_MAX_DANCER_SWEEP || evidence.clusterSweep > STACK_MAX_CLUSTER_SWEEP);
}

/**
 * 一路纵队候选段（连续帧）的「是不是在离场 / 横穿」证据（基础修复派活单 B-4）：
 * - edgeGap：可见框（已编号 + 强候选框）并起来离画面左右边最近的距离，按框高中位数归一，取各帧中位数；
 * - sweep：已编号的人在这一段里首末框中心左右净挪（按框高）÷ 时长，取各人中位数（人高 / 秒）；
 * - clusterSweep：全部可见框中心中位数首末净挪 ÷ 时长（人高 / 秒）。
 */
export function stackRunEvidence(runFrames: NativePoseFrameDetection[]): { edgeGap: number; sweep: number; clusterSweep: number } {
  const boxesOf = (frame: NativePoseFrameDetection) => [
    ...frame.persons.filter((person) => person.targetDancerId !== undefined && person.bbox).map((person) => person.bbox),
    ...(frame.detectionCandidates ?? [])
      .filter((candidate) => candidate.bbox && candidate.confidence >= IDENTITY_MIN_DETECTION_SCORE)
      .map((candidate) => candidate.bbox),
  ];
  const heights = runFrames.flatMap((frame) => boxesOf(frame).map((box) => box.y2 - box.y1)).filter((h) => h > 0);
  const height = heights.length > 0 ? median(heights) : 0;
  if (!(height > 0)) return { edgeGap: Infinity, sweep: 0, clusterSweep: 0 };
  const gaps: number[] = [];
  const centres: Array<{ t: number; x: number }> = [];
  for (const frame of runFrames) {
    const boxes = boxesOf(frame);
    if (boxes.length === 0 || !(frame.imageSize.width > 0)) continue;
    const left = Math.min(...boxes.map((box) => box.x1));
    const right = Math.max(...boxes.map((box) => box.x2));
    gaps.push(Math.min(left, frame.imageSize.width - right) / height);
    centres.push({ t: frame.timestamp, x: median(boxes.map((box) => (box.x1 + box.x2) / 2)) });
  }
  const span = runFrames.length > 1 ? runFrames[runFrames.length - 1].timestamp - runFrames[0].timestamp : 0;
  const clusterSweep = centres.length >= 2 && centres[centres.length - 1].t > centres[0].t
    ? Math.abs(centres[centres.length - 1].x - centres[0].x) / height / (centres[centres.length - 1].t - centres[0].t)
    : 0;
  const tracks = new Map<number, Array<{ t: number; x: number }>>();
  for (const frame of runFrames) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined || !person.bbox) continue;
      const list = tracks.get(person.targetDancerId) ?? [];
      list.push({ t: frame.timestamp, x: (person.bbox.x1 + person.bbox.x2) / 2 });
      tracks.set(person.targetDancerId, list);
    }
  }
  const sweeps: number[] = [];
  for (const list of tracks.values()) {
    const dt = list[list.length - 1].t - list[0].t;
    if (list.length >= 2 && dt >= Math.min(0.3, span) - 1e-6 && dt > 0) {
      sweeps.push(Math.abs(list[list.length - 1].x - list[0].x) / height / dt);
    }
  }
  return {
    edgeGap: gaps.length > 0 ? median(gaps) : Infinity,
    sweep: sweeps.length > 0 ? median(sweeps) : 0,
    clusterSweep,
  };
}

/** 两个站定段之间最多隔几秒的抽样帧还可以并成一段（每秒 1 帧时是 2 帧，每秒 10 帧时是 20 帧）。 */
const MERGE_GAP_SECONDS = 2;

const MERGE_MIN_SECONDS = 1.5;
