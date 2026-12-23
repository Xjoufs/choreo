/**
 * 一段站定里每个人的前后深度：先挑干净帧、补被挡的人，再给出相对深度、地面深度、稳态框高和测量误差，供分排和相邻队形合并用。
 * 入口是 analyzeSegmentDepths；测量误差的全片底线由 estimateFootDepthError 先算好传进来。
 */
import type { FormationDancer } from "../types/formation";
import type { AutoFormationSegment, NativePoseFrameDetection, NativePosePerson } from "../types/nativePose";
import { median, quantile } from "../utils/collections";
import { BODY_LENGTH_TO_HEIGHT_RATIO, bodyLengthOf } from "./bodyPoints";
import type { RegularizeRowOptions } from "./formationShape";
import { groundDepths, groundPosition, type GroundPlane } from "./groundPlane";
import { CROUCH_RATIO, crouchedDancers, type ReferenceHeights } from "./groupLayout";
import { OVERLAP_FOOT_THRESHOLD, foregroundOverlapOf, occludedDancers } from "./identityFrames";

/** 代表帧离段首尾的最小距离（秒，派活单 D2）：避免踩在刚到位或即将离开的边缘帧。 */
export const REP_EDGE_MARGIN_SECONDS = 0.3;
/** 站位窗口里的帧不够或不干净时，按稳度或离代表时刻的远近至多取这么多帧顶上。 */
export const POSITION_FALLBACK_MAX_FRAMES = 5;

/**
 * 框高辅助深度筛选门限（派活单 D1.1）：防举手、甩发、张开手臂、蹲下或被挡把框高撑大/截短。
 * - 相邻帧框高变化 < 5% 才视为"稳"帧；
 * - 框高不超过参考身高的 1.08 倍（举手、甩发时往往跳到 1.10–1.30 倍）；
 * - 宽高比 w/h ≤ 0.65（张开手臂大跨步时 > 0.65）；
 * - 取窗口内稳帧框高的 25% 分位数（低分位去向上撑大）。
 */
const BOX_HEIGHT_STABLE_STEP = 0.05;
const BOX_HEIGHT_MAX_REF_RATIO = 1.08;
const BOX_HEIGHT_MAX_ASPECT = 0.65;
const BOX_HEIGHT_QUANTILE = 0.25;
/** 脚点深度与稳态框高换算深度不一致的判定门槛（按人高归一，容忍舞者间约 ±6–8% 自然身高差）。 */
const HEIGHT_DEPTH_DISAGREE_LIMIT = 0.08;

/** 段的站位帧时刻：站位子窗口（positionFrameTimestamps），没有时用来源帧。 */
function positionTimestampsOf(segment: Pick<AutoFormationSegment, "positionFrameTimestamps" | "sourceFrameTimestamps">): number[] {
  return Array.isArray(segment.positionFrameTimestamps) && segment.positionFrameTimestamps.length > 0
    ? segment.positionFrameTimestamps
    : segment.sourceFrameTimestamps;
}

/** 这个时刻是不是其中一帧（段里存的时间戳是 round2 过的，差 0.02 秒以内算同一帧）。 */
function isAmong(timestamps: number[], timestamp: number): boolean {
  return timestamps.some((time) => Math.abs(time - timestamp) < 0.02);
}

/**
 * 前后深度归一用的「人高」：人框高。relativeDepths、段内补位（analyzeSegmentDepths）和测量误差
 * （estimateFootDepthError / segmentDancerDepthErrors）都用这一个口径，深度和误差才是同一把尺。
 * 不用髋到踝 × 2.1（bodyPoints.ts estimatedHeightOf），虽然它不会被甩头发、举手撑大：实测（.workflow/formation-quality/31-backend-result-b.md「B1」）
 * 它在手机文件上比框高小 5–21%（未命名编舞(5) 各段中位 0.97–1.21 倍），深度整体被放大，前后反而更敏感；主人认可的卡 4（19.4–24.8 前 2 后 3）
 * 在前 2 后 3 和 2-1-2 之间只差 0.002 的代价，翻成 2-1-2；卡 15 并进 16 的合并也被拆开（146.6–153.8 / 154.3–156.6）。
 */
function depthNormHeightOf(person: Pick<NativePosePerson, "bbox">): number {
  return person.bbox.y2 - person.bbox.y1;
}

/** 这些帧里没跟丢的人的「人高」中位数；一个都没有时为 0。 */
function medianBodyHeight(frames: NativePoseFrameDetection[]): number {
  const heights = frames.flatMap((frame) =>
    frame.persons
      .filter((person) => person.trackingState !== "lost" && person.bbox)
      .map((person) => depthNormHeightOf(person))
      .filter((h) => h > 0),
  );
  return heights.length > 0 ? median(heights) : 0;
}

/**
 * 每位舞者在这些抽样帧上「按人高归一的前后位置」：人框底边的像素纵坐标（取各帧中位数）÷ 所有人「人高」的中位数
 * （depthNormHeightOf：人框高）。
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
    if (!isAmong(timestamps, frame.timestamp)) continue;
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
 * 全员中位「人高 ÷ 站立身高」（人高 = depthNormHeightOf，即框高）< CROUCH_RATIO 时，返回站立身高的中位数；
 * 否则 undefined（照旧用人高中位数）。蹲下后框高缩到一半左右，同样几像素的前后差被放大一倍（tippytoes 175.4 秒全员趴地一横排
 * 被吸成深 V）。比的是框高不是髋到踝：趴地、坐地时腿伸着，髋到踝几乎不短（那一段 0.6–0.75，crouchedDancers 有时认不出），
 * 框高只剩 0.55–0.6；站着时框高 ÷ 站立身高 ≈ 1.0–1.2，远离门槛。
 * relativeDepths 和段内补位（analyzeSegmentDepths）共用，深度才是同一把尺。
 * 站立身高是髋到踝 × 2.1 的口径，比框高小 5–21%（见 depthNormHeightOf），蹲地段的深度因此比站着时略大一点，远小于原来的一倍。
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
    if (!isAmong(timestamps, frame.timestamp)) continue;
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
    .filter((frame) => isAmong(timestamps, frame.timestamp))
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
      out.set(id, quantile(stable, BOX_HEIGHT_QUANTILE));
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
    const medH = medianBodyHeight(segFrames);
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
function segmentDancerDepthErrors(
  sortedFrames: NativePoseFrameDetection[],
  segment: Pick<AutoFormationSegment, "startTime" | "endTime" | "positionFrameTimestamps" | "sourceFrameTimestamps" | "dancers">,
  tall: ReferenceHeights | undefined,
  videoFloor: number,
): Map<number, number> {
  const out = new Map<number, number>();
  const primaryTs = positionTimestampsOf(segment);
  const posFrames = sortedFrames.filter((frame) => isAmong(primaryTs, frame.timestamp));
  // 只用段的来源帧（同 estimateFootDepthError，2026-12-01）：合并进来的宽松段 / 排法站定段只延长了起止，来回摆的帧不算测量误差。
  const sources = segment.sourceFrameTimestamps;
  const isSource = sourceMatcher(sources);
  const segFrames = sortedFrames.filter(
    (frame) => frame.timestamp >= segment.startTime - 0.02 && frame.timestamp <= segment.endTime + 0.02 &&
      isSource(frame.timestamp),
  );
  const medH = medianBodyHeight(posFrames.length > 0 ? posFrames : segFrames);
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

/**
 * 算分排深度（relativeDepths / groundDepths）用的帧筛选（C-07）：
 * 1. 在 positionFrameTimestamps（回退 sourceFrameTimestamps）内按舞者剔除被挡 / 蹲下 / lost 的样本；
 * 2. 若某舞者在窗口内全部样本被剔除，先尝试用同段 sourceFrameTimestamps 里离代表时刻最近的干净帧补位，
 *    全段仍无干净帧则回退保留该舞者在窗口内的原始检测样本。
 */
export function cleanDepthFramesForSegment(
  sortedFrames: NativePoseFrameDetection[],
  segment: Pick<AutoFormationSegment, "positionFrameTimestamps" | "sourceFrameTimestamps" | "representativeTime"> & {
    dancers?: ReadonlyArray<Pick<FormationDancer, "id">>;
  },
  tall: ReferenceHeights,
): { frames: NativePoseFrameDetection[]; timestamps: number[] } {
  const primaryTs = positionTimestampsOf(segment);
  const windowFrames = sortedFrames.filter((frame) => isAmong(primaryTs, frame.timestamp));
  if (windowFrames.length === 0) return { frames: [], timestamps: primaryTs };

  const windowMeta = windowFrames.map((frame) => ({
    frame,
    occluded: occludedDancers(frame),
    crouched: crouchedDancers(frame, tall.get(frame)),
  }));

  // D-04：先把 segment.dancers 的全部编号加入 allIds，避免子窗口内完全缺框的舞者漏走同段补帧。
  const allIds = new Set<number>();
  for (const dancer of segment.dancers ?? []) {
    allIds.add(dancer.id);
  }
  const cleanIdsInWindow = new Set<number>();
  const nonLostIdsInWindow = new Set<number>();
  for (const { frame, occluded, crouched } of windowMeta) {
    for (const person of frame.persons) {
      const id = person.targetDancerId;
      if (id === undefined) continue;
      allIds.add(id);
      if (person.trackingState !== "lost") {
        nonLostIdsInWindow.add(id);
        if (!occluded.has(id) && !crouched.has(id)) cleanIdsInWindow.add(id);
      }
    }
  }

  const missingCleanIds = [...allIds].filter((id) => !cleanIdsInWindow.has(id));
  const fallbackPersonByFrame = new Map<NativePoseFrameDetection, Set<number>>();
  const repairedFromSegment = new Set<number>();
  if (missingCleanIds.length > 0 && Array.isArray(segment.sourceFrameTimestamps) && segment.sourceFrameTimestamps.length > 0) {
    const sourceFrames = sortedFrames.filter(
      (frame) => isAmong(segment.sourceFrameTimestamps, frame.timestamp) && !windowFrames.includes(frame),
    );
    if (sourceFrames.length > 0) {
      const sourceMeta = sourceFrames.map((frame) => ({
        frame,
        occluded: occludedDancers(frame),
        crouched: crouchedDancers(frame, tall.get(frame)),
      }));
      for (const id of missingCleanIds) {
        const cleanElsewhere = sourceMeta
          .filter(({ frame, occluded, crouched }) =>
            !occluded.has(id) && !crouched.has(id) &&
            frame.persons.some((person) => person.targetDancerId === id && person.trackingState !== "lost"))
          .sort((a, b) =>
            Math.abs(a.frame.timestamp - segment.representativeTime) -
            Math.abs(b.frame.timestamp - segment.representativeTime))
          .slice(0, POSITION_FALLBACK_MAX_FRAMES);
        if (cleanElsewhere.length > 0) {
          repairedFromSegment.add(id);
          for (const { frame } of cleanElsewhere) {
            const set = fallbackPersonByFrame.get(frame) ?? new Set<number>();
            set.add(id);
            fallbackPersonByFrame.set(frame, set);
          }
        }
      }
    }
  }

  const outFrames: NativePoseFrameDetection[] = [];
  const outTimestamps: number[] = [];
  for (const { frame, occluded, crouched } of windowMeta) {
    const persons = frame.persons.filter((person) => {
      const id = person.targetDancerId;
      if (id === undefined) return false;
      if (cleanIdsInWindow.has(id)) {
        return person.trackingState !== "lost" && !occluded.has(id) && !crouched.has(id);
      }
      if (repairedFromSegment.has(id)) return false;
      return nonLostIdsInWindow.has(id) ? person.trackingState !== "lost" : true;
    });
    if (persons.length > 0) {
      outFrames.push({ ...frame, persons });
      outTimestamps.push(frame.timestamp);
    }
  }
  for (const [frame, ids] of fallbackPersonByFrame) {
    const persons = frame.persons.filter(
      (person) => person.targetDancerId !== undefined && ids.has(person.targetDancerId) && person.trackingState !== "lost",
    );
    if (persons.length > 0) {
      outFrames.push({ ...frame, persons });
      outTimestamps.push(frame.timestamp);
    }
  }
  return { frames: outFrames, timestamps: outTimestamps };
}

interface SegmentDepthAnalysis {
  relDepths: Map<number, number>;
  groundDepths: Map<number, number>;
  boxHeights: Map<number, number>;
  dancerErrors: Map<number, number>;
  overlappedIds: Set<number>;
  heightDisagreeIds: Set<number>;
  rowOptions: RegularizeRowOptions;
}

/**
 * 派活单 D1.1–D1.3 统一的段级前后深度分析（供 withRegularShapes 与 mergeSimilarNeighbours 第 5 道锁共用）：
 * 1. 先按 cleanDepthFramesForSegment 清洗强遮挡 / 蹲下 / 缺框；
 * 2. 对站位窗口内前景交叠 > OVERLAP_FOOT_THRESHOLD (0.25) 的舞者，优先用同段内部（距段首尾 ≥ 0.3s）
 *    低交叠站直帧做“相对清洁锚点对齐”的脚点修补，并记入 overlappedIds（分排降权）；
 * 3. 提取稳态 25% 分位框高（stableBoxHeightDepths），与脚点深度比对：不一致者标入 heightDisagreeIds（depthUncertain），
 *    框高仅作辅助不单独分排；
 * 4. 计算每位舞者的站定脚点测量误差 dancerErrors，构造 RegularizeRowOptions。
 */
export function analyzeSegmentDepths(
  sortedFrames: NativePoseFrameDetection[],
  segment: Pick<
    AutoFormationSegment,
    "startTime" | "endTime" | "representativeTime" | "positionFrameTimestamps" | "sourceFrameTimestamps" | "dancers"
  >,
  tall: ReferenceHeights,
  ground: GroundPlane | null,
  videoDepthError = 0,
): SegmentDepthAnalysis {
  const { frames: cleanFrames, timestamps: cleanTs } = cleanDepthFramesForSegment(sortedFrames, segment, tall);
  // 派活单 C 第 1 条：全员蹲地时分母用站立身高（crouchedStandingHeight），段内补位的 medH 同一把尺。
  const relDepths = relativeDepths(cleanFrames, cleanTs, tall);
  const gDepths = ground ? groundDepths(ground, cleanFrames, cleanTs) : new Map<number, number>();

  const primaryTs = positionTimestampsOf(segment);
  const posFrames = sortedFrames.filter((frame) => isAmong(primaryTs, frame.timestamp));
  const segFrames = sortedFrames.filter(
    (frame) => frame.timestamp >= segment.startTime - 0.02 && frame.timestamp <= segment.endTime + 0.02,
  );
  // B1：和 relativeDepths 同一个「人高」口径，补位算出来的深度才和其余人同一把尺。
  const medH = crouchedStandingHeight(cleanFrames, cleanTs, tall) ??
    medianBodyHeight(cleanFrames.length > 0 ? cleanFrames : posFrames);

  const overlappedIds = new Set<number>();
  if (medH > 0 && posFrames.length > 0) {
    // 先找出站位窗口内干净、低交叠的锚点舞者，用于把同段其他时刻补来的 y2 对齐到当前窗口（避免混入整组前后微移）。
    const cleanAnchorY2 = new Map<number, number>();
    const cleanAnchorGd = new Map<number, number>();
    for (const dancer of segment.dancers) {
      const id = dancer.id;
      const obs = posFrames.flatMap((frame) => {
        const person = frame.persons.find((p) => p.targetDancerId === id && p.trackingState !== "lost" && p.bbox);
        if (!person) return [];
        const h = person.bbox.y2 - person.bbox.y1;
        const refH = tall.get(frame)?.get(id) ?? h;
        const ov = foregroundOverlapOf(person, frame);
        return h > 0 && refH > 0 ? [{ frame, person, ov, ratio: h / refH }] : [];
      });
      const clean = obs.filter((o) => o.ov <= OVERLAP_FOOT_THRESHOLD && o.ratio >= CROUCH_RATIO);
      if (clean.length >= 2 || (clean.length > 0 && obs.length <= 2)) {
        cleanAnchorY2.set(id, median(clean.map((o) => o.person.bbox.y2)));
        if (ground) {
          cleanAnchorGd.set(
            id,
            median(
              clean.map((o) => {
                const y = Math.max(o.person.footPoint?.y ?? o.person.bbox.y2, o.person.bbox.y2);
                const x = o.person.footPoint?.x ?? (o.person.bbox.x1 + o.person.bbox.x2) / 2;
                return -groundPosition(ground, x, y, o.frame.imageSize.height).z;
              }),
            ),
          );
        }
      }
    }

    for (const dancer of segment.dancers) {
      const id = dancer.id;
      if (cleanAnchorY2.has(id)) continue;
      const posObs = posFrames.flatMap((frame) => {
        const person = frame.persons.find((p) => p.targetDancerId === id && p.trackingState !== "lost" && p.bbox);
        if (!person) return [];
        const h = person.bbox.y2 - person.bbox.y1;
        const refH = tall.get(frame)?.get(id) ?? h;
        const ov = foregroundOverlapOf(person, frame);
        return h > 0 && refH > 0 ? [{ frame, person, ov, ratio: h / refH }] : [];
      });
      if (!posObs.some((o) => o.ov > OVERLAP_FOOT_THRESHOLD)) continue;
      overlappedIds.add(id);

      const interiorClean = segFrames.flatMap((frame) => {
        if (
          frame.timestamp < segment.startTime + REP_EDGE_MARGIN_SECONDS - 1e-6 ||
          frame.timestamp > segment.endTime - REP_EDGE_MARGIN_SECONDS + 1e-6
        ) {
          return [];
        }
        const person = frame.persons.find((p) => p.targetDancerId === id && p.trackingState !== "lost" && p.bbox);
        if (!person) return [];
        const h = person.bbox.y2 - person.bbox.y1;
        const refH = tall.get(frame)?.get(id) ?? h;
        const ov = foregroundOverlapOf(person, frame);
        return h > 0 && refH > 0 && ov <= OVERLAP_FOOT_THRESHOLD && h / refH >= CROUCH_RATIO
          ? [{ frame, person, ov, ratio: h / refH }]
          : [];
      });

      if (interiorClean.length >= 3) {
        const upright = interiorClean.filter((o) => o.ratio >= 0.85);
        const pool = upright.length >= 3 ? upright : interiorClean;
        const picked = [...pool]
          .sort(
            (a, b) =>
              a.ov - b.ov ||
              Math.abs(a.frame.timestamp - segment.representativeTime) -
                Math.abs(b.frame.timestamp - segment.representativeTime),
          )
          .slice(0, POSITION_FALLBACK_MAX_FRAMES);
        const anchoredY2 = picked.map((o) => {
          const shifts: number[] = [];
          for (const [aid, anchorY] of cleanAnchorY2) {
            const ap = o.frame.persons.find((p) => p.targetDancerId === aid && p.trackingState !== "lost" && p.bbox);
            if (ap) shifts.push(anchorY - ap.bbox.y2);
          }
          return o.person.bbox.y2 + (shifts.length > 0 ? median(shifts) : 0);
        });
        relDepths.set(id, median(anchoredY2) / medH);
        if (ground) {
          const anchoredGd = picked.map((o) => {
            const y = Math.max(o.person.footPoint?.y ?? o.person.bbox.y2, o.person.bbox.y2);
            const x = o.person.footPoint?.x ?? (o.person.bbox.x1 + o.person.bbox.x2) / 2;
            const gVal = -groundPosition(ground, x, y, o.frame.imageSize.height).z;
            const shifts: number[] = [];
            for (const [aid, anchorG] of cleanAnchorGd) {
              const ap = o.frame.persons.find((p) => p.targetDancerId === aid && p.trackingState !== "lost" && p.bbox);
              if (!ap) continue;
              const ay = Math.max(ap.footPoint?.y ?? ap.bbox.y2, ap.bbox.y2);
              const ax = ap.footPoint?.x ?? (ap.bbox.x1 + ap.bbox.x2) / 2;
              shifts.push(anchorG - -groundPosition(ground, ax, ay, o.frame.imageSize.height).z);
            }
            return gVal + (shifts.length > 0 ? median(shifts) : 0);
          });
          gDepths.set(id, median(anchoredGd));
        }
      }
    }
  }

  const boxHeights = stableBoxHeightDepths(sortedFrames, primaryTs, tall);
  const heightDisagreeIds = new Set<number>();
  // 只在同时具备稳态框高与脚点深度的公共舞者子集上取中位数，避免把「仅前排两人有稳态框高」与「全员 5 人脚点中位数」错配比较；
  // 且只在稳态框高与脚点深度方向确实矛盾（df * dh <= 0）时标为框高矛盾，防止手臂/头发或地面坡度误差误伤同向站位。
  const commonHeightIds = [...boxHeights.keys()].filter((id) => relDepths.has(id));
  if (commonHeightIds.length >= 2) {
    const medRel = median(commonHeightIds.map((id) => relDepths.get(id)!));
    const medBoxH = median(commonHeightIds.map((id) => boxHeights.get(id)!));
    const slope = ground && ground.slope > 0 ? ground.slope : 1;
    if (medBoxH > 0) {
      for (const id of commonHeightIds) {
        const rd = relDepths.get(id)!;
        const hQ25 = boxHeights.get(id)!;
        const df = rd - medRel;
        const dh = (hQ25 - medBoxH) / (slope * medBoxH);
        if (Math.abs(df - dh) > HEIGHT_DEPTH_DISAGREE_LIMIT && df * dh <= 0) {
          heightDisagreeIds.add(id);
        }
      }
    }
  }

  const dancerErrors = segmentDancerDepthErrors(sortedFrames, segment, tall, videoDepthError);
  const rowOptions: RegularizeRowOptions = {
    depthError: (point) => dancerErrors.get(point.id),
    videoDepthError,
    boxHeight: (point) => boxHeights.get(point.id),
    isOverlapped: (point) => overlappedIds.has(point.id),
  };

  return {
    relDepths,
    groundDepths: gDepths,
    boxHeights,
    dancerErrors,
    overlappedIds,
    heightDisagreeIds,
    rowOptions,
  };
}
