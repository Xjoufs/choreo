/**
 * 切队形：从带编号的抽样帧里找出「大家都站定」的时段（hold），每个时段之后成为一个队形。
 * 入口是 frameMotionOf；同一文件里还有比较站位要用的前后深度估计。不看舞台坐标，只看画面里的人框。
 */
import type { AutoFormationSegment, NativePoseFrameDetection, NativePosePerson, NativePosePoint } from "../types/nativePose";
import { median } from "../utils/collections";
import { BODY_LENGTH_TO_HEIGHT_RATIO, bodyLengthOf, estimatedHeightOf } from "./bodyPoints";
import { IDENTITY_MIN_DETECTION_SCORE, OVERLAP_FOOT_THRESHOLD, foregroundOverlapOf } from "./identityFrames";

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
const STACK_MIN_SECONDS = 0.5;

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

/** 纵队前后多少秒内露面才算「从纵队里走出来的」；离纵队线多远（按人高）以内。 */
const COLUMN_EMERGE_SECONDS = 3;

const COLUMN_EMERGE_DISTANCE = 0.6;

const COLUMN_EMERGE_WINDOW = 0.5;

/**
 * 纵队里每个人的脚底像素纵坐标（越大越靠近镜头），固定机位下不同时刻可以直接比。
 * 纵队期间露过面（包括探身）的人：纵队期间的中位数。从头到尾没露面的人：纵队结束后（不行再看开始前）几秒内第一次露面起 0.5 秒的中位数，
 * 且露面时离纵队线不超过 0.6 个人高；否则不给（推不出来）。
 */
export function columnFeet(frames: NativePoseFrameDetection[], start: number, end: number, ids: number[]): Map<number, number> {
  const out = new Map<number, number>();
  const inColumn = frames.filter((frame) => frame.timestamp >= start - 1e-6 && frame.timestamp <= end + 1e-6);
  const xs: number[] = [];
  const heights: number[] = [];
  const hidden: number[] = [];
  for (const id of ids) {
    const people = inColumn.flatMap((frame) => frame.persons.filter((person) => person.targetDancerId === id));
    if (people.length === 0) {
      hidden.push(id);
      continue;
    }
    out.set(id, median(people.map((person) => person.bbox.y2)));
    xs.push(...people.map((person) => person.footPoint.x));
    heights.push(...people.map((person) => person.bbox.y2 - person.bbox.y1));
  }
  if (xs.length === 0) return out;
  const line = median(xs);
  const height = median(heights);
  const emerge = (id: number, after: boolean) => {
    const near = frames.filter((frame) => after
      ? frame.timestamp > end && frame.timestamp <= end + COLUMN_EMERGE_SECONDS
      : frame.timestamp < start && frame.timestamp >= start - COLUMN_EMERGE_SECONDS);
    if (!after) near.reverse();
    const firstAt = near.findIndex((frame) => frame.persons.some((person) => person.targetDancerId === id));
    if (firstAt < 0) return undefined;
    const t0 = near[firstAt].timestamp;
    const people = near.filter((frame) => Math.abs(frame.timestamp - t0) <= COLUMN_EMERGE_WINDOW)
      .flatMap((frame) => frame.persons.filter((person) => person.targetDancerId === id));
    const x = median(people.map((person) => person.footPoint.x));
    if (Math.abs(x - line) > COLUMN_EMERGE_DISTANCE * height) return undefined;
    return median(people.map((person) => person.bbox.y2));
  };
  for (const id of hidden) {
    const y = emerge(id, true) ?? emerge(id, false);
    if (y !== undefined) out.set(id, y);
  }
  return out;
}

/**
 * 每位舞者在这些抽样帧上「按人高归一的前后位置」：人框底边的像素纵坐标（取各帧中位数）÷ 所有人框高的中位数。
 * 越大越靠近镜头。用几帧的中位数是为了压掉单帧的抖动。
 */
export function relativeDepths(frames: NativePoseFrameDetection[], timestamps: number[]): Map<number, number> {
  const bottoms = new Map<number, number[]>();
  const heights: number[] = [];
  for (const frame of frames) {
    if (!timestamps.some((time) => Math.abs(time - frame.timestamp) < 0.02)) continue;
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const list = bottoms.get(person.targetDancerId) ?? [];
      list.push(person.bbox.y2);
      bottoms.set(person.targetDancerId, list);
      heights.push(person.bbox.y2 - person.bbox.y1);
    }
  }
  const out = new Map<number, number>();
  const height = heights.length ? median(heights) : 0;
  if (!(height > 0)) return out;
  for (const [dancer, list] of bottoms) out.set(dancer, median(list) / height);
  return out;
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
  segments: ReadonlyArray<Pick<AutoFormationSegment, "startTime" | "endTime" | "holdSource" | "stacked" | "dancers">>,
  tall?: ReferenceHeights,
): number {
  const sigmas: number[] = [];
  for (const seg of segments) {
    if (seg.stacked || (seg.holdSource && seg.holdSource !== "core")) continue;
    const innerStart = seg.startTime + 0.3 - 0.02;
    const innerEnd = seg.endTime - 0.3 + 0.02;
    const segFrames = sortedFrames.filter(
      (frame) => frame.timestamp >= innerStart && frame.timestamp <= innerEnd,
    );
    if (segFrames.length < 5) continue;
    const heights = segFrames.flatMap((frame) =>
      frame.persons
        .filter((person) => person.trackingState !== "lost" && person.bbox)
        .map((person) => person.bbox.y2 - person.bbox.y1)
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
  const segFrames = sortedFrames.filter(
    (frame) => frame.timestamp >= segment.startTime - 0.02 && frame.timestamp <= segment.endTime + 0.02,
  );
  const heights = (posFrames.length > 0 ? posFrames : segFrames).flatMap((frame) =>
    frame.persons
      .filter((person) => person.trackingState !== "lost" && person.bbox)
      .map((person) => person.bbox.y2 - person.bbox.y1)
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
    const winSig = posY2.length >= 3
      ? (1.4826 * median(posY2.map((v) => Math.abs(v - median(posY2))))) / medH
      : 0;
    const segSig = segY2.length >= 5
      ? (1.4826 * median(segY2.map((v) => Math.abs(v - median(segY2))))) / medH
      : 0;
    out.set(dancer.id, Math.max(videoFloor, winSig, segSig));
  }
  return out;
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
const HEIGHT_WINDOW_SECONDS = 5;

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

export interface FrameLayoutDistance {
  displacement: number;
  shape: number;
  layout: number;
  worst: number;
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
  return displacement.length ? {
    displacement: Math.max(...displacement), shape: median(shape),
    layout: moves.reduce((sum, move) => sum + Math.hypot(move.dx, DEPTH_WEIGHT * move.dy), 0) / moves.length,
    worst: Math.max(...moves.map((move) => Math.hypot(move.dx, DEPTH_WEIGHT * move.dy))),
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
      return distance !== null && distance.layout <= SAME_FORMATION_DISTANCE && distance.worst <= ONE_DANCER_DISTANCE;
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
        median(pairs.map((pair) => pair?.worst ?? Infinity)) <= ONE_DANCER_DISTANCE) {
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
      if (highFps && duration + 1e-9 < STACK_MIN_SECONDS) continue;
      const runCounts = boxCounts.slice(run.start, run.end + 1).filter((count) => count > 0);
      const isSingleBox = runCounts.length > 0 && median(runCounts) < 2;
      if (isSingleBox) {
        if (!singleBoxHasMidlineEmergence(run)) continue;
      } else {
        // 视频一开头（或到结尾）就是多框纵队、之前（之后）画面里一个人都没有时，那一侧不要求见过整组人：
        // studio-08 开场 4–12 秒四个人排成一路纵队站在中间，以前因为「之前没见过整组人」被当成了过渡。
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
      worst: Math.max(...dists),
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
  return out;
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
): void {
  type Hold = { id: number; first: number; last: number; cx: number; cy: number; height: number; place: Map<number, { x: number; y: number }> };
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
    holds.push({ id, first, last, cx, cy, height, place: new Map([...raw].map(([dancer, p]) => [dancer, { x: (p.x - cx) / height, y: (p.y - cy) / height }])) });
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
      const middle = new Set(holds.slice(start + 1, end).map((item) => item.id));
      for (const entry of out.values()) {
        if (entry.hold !== null && middle.has(entry.hold)) {
          entry.hold = null;
          entry.loose = false;
        }
      }
    }
    start = end + 1;
  }
}

/** 一帧的动静：所属站定段、稳不稳；loose = 靠「排法没变」并进来的帧；stack = 一路纵队的帧；standing = 通过站定速度门限；heightChangeRate = ±0.5s 框高变化率。 */
export interface FrameMotion {
  hold: number | null;
  calmness: number;
  loose?: boolean;
  stack?: boolean;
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

/** 两个站定段之间最多隔几秒的抽样帧还可以并成一段（每秒 1 帧时是 2 帧，每秒 10 帧时是 20 帧）。 */
const MERGE_GAP_SECONDS = 2;

const MERGE_MIN_SECONDS = 1.5;
