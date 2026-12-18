// Detection preparation and tracklets: ports of t1_identity.py `iou_matrix`,
// `nms`, `prepare_frames` and `build_tracklets`.
//
// Detections are stored flat ("global detection id" g); a Python ref (pos, n)
// is g = frameStart[pos] + n.

import type { NativePoseKeypoint } from "../../types/nativePose";
import { bodyLengthOf } from "../bodyPoints";
import { TRACKER_DEFAULTS } from "./tracker";
import type { TrackMergeEvent, TrackerParams } from "./tracker";

export const HIST_REGIONS = 3;
export const HIST_BINS = 136;
export const HIST_LENGTH = HIST_REGIONS * HIST_BINS;

export interface IdentityParams {
  minScore: number;
  nmsIou: number;
  overlapIou: number;
  cleanMinScore: number;
  linkIou: number;
  linkIouOverlapped: number;
  linkMarginIou: number;
  stitchGap: number;
  stitchWindow: number;
  stitchSamples: number;
  motionOnlyGap: number;
  linkMin: number;
  minSamples: number;
  galleryMax: number;
  sampleMax: number;
  topq: number;
  selfTrainMargin: number;
  selfTrainMinSamples: number;
  iterations: number;
  /** grid colour-t60-ax-l60 */
  tau: number;
  linkMargin: number;
  /**
   * 主模型（不用颜色）的运动预测接续，2026-11-18 Winter 决定加的产品参数（不属于冻结设计，
   * 只在开发集上看过，没有留出数据验证）。不设 = 冻结设计原样：只接 motionOnlyGap 以内、且两头都唯一的断开。
   */
  motion?: MotionLinkParams;
  /** 设了就用 tracker.ts 的逐帧多人跟踪器代替 buildTracklets（主模型用）。 */
  tracker?: TrackerParams;
  /**
   * 外观模式（2026-12-16 派活单 D，电脑端对比用）。不设 / "auto" = 按输入自动选：检测带外观特征向量
   * （IdentityRawDetection.embedding）就用 "osnet"（余弦相似度），没有就是 "colour"（颜色直方图，冻结设计原样）。
   * "fused" = 两者 z 分按 fusedAlpha 加权（t1_identity Appearance.z 的 fused 模式）。没有特征时一律退回 "colour"。
   */
  appearance?: AppearanceModeOption;
  /** fused 模式里 OSNet z 的权重（t1_identity 网格 alpha，锁定值 0.5）。 */
  fusedAlpha?: number;
}

/** 外观模式：colour = 关键点分区颜色直方图；osnet = 外观特征向量余弦；fused = 两者 z 分加权。 */
export type AppearanceMode = "colour" | "osnet" | "fused";
export type AppearanceModeOption = AppearanceMode | "auto";

/** fused 模式默认的 OSNet 权重（t1_identity 网格 alpha，T1_LOCK 里 0.5）。 */
export const DEFAULT_FUSED_ALPHA = 0.5;

export interface MotionLinkParams {
  /** 最长能接上的断开（秒） */
  maxGap: number;
  /** 允许的预测误差（以人框高度计）= base + perSecond × 断开秒数 */
  base: number;
  perSecond: number;
  /** 最好的候选必须比第二好的（共用一头的其他候选）近这么多（人框高度），否则当作有歧义、不接 */
  margin: number;
  /** 估计速度用的检测数（片段末尾 / 开头），以及速度上限（人框高度 / 秒） */
  velocitySamples: number;
  maxSpeed: number;
  /** OCM 运动方向一致性惩罚权重（夹角 / π 的系数）；0 或不设 = 关闭 */
  ocmWeight?: number;
  /** 触发 OCM 方向比较的最小速度（人框高度 / 秒），低于此值视为原地微抖不判方向 */
  ocmMinSpeed?: number;
  /** 两端都在快速移动时，若速度夹角余弦低于此值（反向折返）直接拒绝拼接 */
  ocmMaxOppositeCos?: number;
  /** 身高弱线索权重（优先髋到踝长度，无关键点时用低分位框高） */
  heightWeight?: number;
  /** 低分位框高分位数（默认 0.25，抗举手/甩发撑大） */
  heightQuantile?: number;
  /** ORU 遮挡边界回退帧数：估算断开前/后速度与外推起点时跳过末尾/开头至多这么多重叠帧 */
  cleanEdgeLookback?: number;
}

/** t1_identity.DEFAULTS + grid `colour-t60-ax-l60` (assign_margin = None). */
export const IDENTITY_DEFAULTS: Readonly<IdentityParams> = Object.freeze({
  minScore: 0.3,
  nmsIou: 0.7,
  overlapIou: 0.3,
  cleanMinScore: 0.5,
  linkIou: 0.4,
  linkIouOverlapped: 0.7,
  linkMarginIou: 0.15,
  stitchGap: 1.5,
  stitchWindow: 3.0,
  stitchSamples: 10,
  motionOnlyGap: 0.3,
  linkMin: 0.5,
  minSamples: 3,
  galleryMax: 150,
  sampleMax: 20,
  topq: 0.25,
  selfTrainMargin: 0.5,
  selfTrainMinSamples: 5,
  iterations: 2,
  tau: 0.6,
  linkMargin: 0.6,
});

/**
 * 主模型（只按位置和动作）的短轨迹拼接参数（在开发集 6 段与 test2/test2-b 上标定）：
 * - maxGap = 1.2：允许跨越 1.2 秒的遮挡断口（OCM + ORU 约束下 1.2s 比 1.0s 进一步减少 studio-06 错认）；
 * - OCM（ocmWeight = 0.50、ocmMinSpeed = 0.25 平滑斜坡、ocmMaxOppositeCos = -0.3）：交叉处按原方向接续并拒绝反向折返；
 * - ORU（cleanEdgeLookback = 3）：跳过端点重叠合并框，用遮挡前/后干净观测与速度双向外推；
 * - 身高弱线索（heightWeight = 0.25、heightQuantile = 0.25）：有关键点用髋到踝，否则低分位框高；
 * - margin = 0.45：加入 OCM 与身高代价后同步从 0.35 抬高至 0.45（0.45–0.50 平台稳态），防止 11 人密集场景误连。
 */
export const MAIN_MODEL_MOTION: Readonly<MotionLinkParams> = Object.freeze({
  maxGap: 1.2,
  base: 0.35,
  perSecond: 0.6,
  margin: 0.45,
  velocitySamples: 5,
  maxSpeed: 1.5,
  ocmWeight: 0.5,
  ocmMinSpeed: 0.25,
  ocmMaxOppositeCos: -0.3,
  heightWeight: 0.25,
  heightQuantile: 0.25,
  cleanEdgeLookback: 3,
});

/**
 * 主模型（不用颜色）的跟踪方式，分析入口让用户选（2026-11-18 Winter：折中，让用户选）。
 * - conservative 保守：冻结设计的逐帧连框，人一交叉或重叠就断开，认错最少、没编号的最多。
 * - auto 自动：人分得开时用带速度预测的跟踪器接得更远；周围 0.8 个人高以内有别人、或框互相重叠时，
 *   退回保守（只接紧挨着的下一帧、预测框 IoU ≥ 0.4）。
 * - tracker 积极：一律用跟踪器接，覆盖最多，人挤在一起时认错明显变多。
 * 参数只在开发集（studio-06/08/10）上看过，没有留出数据验证。
 */
export type TrackingMode = "auto" | "tracker" | "conservative";
export const DEFAULT_TRACKING_MODE: TrackingMode = "auto";

export function mainModelParams(mode: TrackingMode = DEFAULT_TRACKING_MODE): IdentityParams {
  if (mode === "conservative") return IDENTITY_DEFAULTS;
  const tracker: TrackerParams = mode === "auto"
    ? { ...TRACKER_DEFAULTS, crowdMinIou: 0.4, crowdRadius: 0.8 }
    : { ...TRACKER_DEFAULTS };
  return { ...IDENTITY_DEFAULTS, motion: MAIN_MODEL_MOTION, tracker };
}

/** 默认跟踪方式下主模型的参数。 */
export const MAIN_MODEL_DEFAULTS: Readonly<IdentityParams> = Object.freeze(mainModelParams());

export interface IdentityRawDetection {
  bbox: [number, number, number, number];
  score: number;
  /** length 408 (region-major), L1-normalised per region; null = no descriptor */
  hist: Float32Array | null;
  valid: [boolean, boolean, boolean] | null;
  /** 髋、膝、踝关键点（可选）；缺失时退回低分位框高 */
  keypoints?: NativePoseKeypoint[];
  /**
   * 外观特征向量（可选，派活单 D：电脑端 OSNet 旁路文件）。长度不限（OSNet x0.25 为 512），
   * 进 prepareFrames 时再做一次 L2 归一化；零向量 / 长度不一致的当作没有。没有这个字段时行为与以前完全一样。
   */
  embedding?: Float32Array | null;
}

export interface IdentityRawFrame {
  frameIndex: number;
  pts: number;
  detections: IdentityRawDetection[];
}

export interface IdentityCalibration {
  /** median same-person raw score */
  pos: number;
  /** median different-person raw score */
  neg: number;
  positive: number;
  negative: number;
  source: "video" | "fallback";
  /** 这份标定属于哪种外观（不设 = colour）。fused 时顶层是 osnet 的，colour 的在 colourPart。 */
  mode?: "colour" | "osnet";
  /** fused 模式下颜色那一路的标定。 */
  colourPart?: IdentityCalibration;
}

export interface IdentityVideo {
  /** Quality grades are only present on the unified feature path. */
  shotGrade?: Uint8Array;
  hz: number;
  imageSize: { width: number; height: number };
  params: IdentityParams;
  frameCount: number;
  detectionCount: number;
  frameIndex: Int32Array;
  pts: Float64Array;
  /** length frameCount + 1 */
  frameStart: Int32Array;
  /** per prepared detection */
  detPos: Int32Array;
  /** index of the detection in the raw frame it came from */
  detRawIndex: Int32Array;
  bbox: Float64Array;
  score: Float64Array;
  overlapped: Uint8Array;
  clean: Uint8Array;
  /** 1 when the detection has a usable colour descriptor (python `col is not None`) */
  hasColour: Uint8Array;
  /** bit r set = region r valid */
  validMask: Uint8Array;
  hist: (Float32Array | null)[];
  /** 每条检测的髋到踝像素长度（bodyLengthOf）；无关键点或不可信时为 NaN */
  bodyLength: Float64Array;
  /** 外观模式；不设 = colour（没有特征向量时 prepareFrames 不设这几项，对象与以前相同） */
  appearanceMode?: AppearanceMode;
  /** 1 = 这条检测有外观特征向量 */
  hasEmbedding?: Uint8Array;
  /** L2 归一化后的特征向量；没有为 null */
  embedding?: (Float32Array | null)[];
  /** fused：有特征或有颜色；osnet：同 hasEmbedding（makeSamples 用它筛样本） */
  hasAppearance?: Uint8Array;
  /** tracklets as ascending global detection ids */
  tracklets: Int32Array[];
  trackletOf: Int32Array;
  calibration: IdentityCalibration;
  /** median box height over all prepared detections (1 when there are none) */
  medianHeight: number;
  /** lazily built sparse view of the histograms, see appearance.ts */
  sparse: unknown;
  /**
   * 跟踪时记下的并框事件（只有主模型的跟踪器会记；保守模式 / 颜色模式的逐帧连框没有，为空）。
   * tracks 是 tracklets 的下标。见 tracker.ts 的 TrackMergeEvent。
   */
  mergeEvents?: TrackMergeEvent[];
}

export function iou(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number {
  const x1 = Math.max(a[ao], b[bo]);
  const y1 = Math.max(a[ao + 1], b[bo + 1]);
  const x2 = Math.min(a[ao + 2], b[bo + 2]);
  const y2 = Math.min(a[ao + 3], b[bo + 3]);
  const inter = Math.max(x2 - x1, 0) * Math.max(y2 - y1, 0);
  const areaA = (a[ao + 2] - a[ao]) * (a[ao + 3] - a[ao + 1]);
  const areaB = (b[bo + 2] - b[bo]) * (b[bo + 3] - b[bo + 1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / Math.max(union, 1e-9) : 0;
}

/** t1_identity.nms: returns kept indices (ascending). Score ties keep input order. */
export function nms(boxes: ArrayLike<number>, scores: ArrayLike<number>, threshold: number): number[] {
  const n = scores.length;
  let order: number[] = [];
  for (let i = 0; i < n; i += 1) order.push(i);
  order.sort((p, q) => scores[q] - scores[p] || p - q);
  const keep: number[] = [];
  while (order.length) {
    const i = order[0];
    keep.push(i);
    const rest: number[] = [];
    for (let k = 1; k < order.length; k += 1) {
      const j = order[k];
      if (iou(boxes, i * 4, boxes, j * 4) <= threshold) rest.push(j);
    }
    order = rest;
  }
  return keep.sort((p, q) => p - q);
}

export interface PreparedFrames {
  frameCount: number;
  detectionCount: number;
  frameIndex: Int32Array;
  pts: Float64Array;
  frameStart: Int32Array;
  detPos: Int32Array;
  detRawIndex: Int32Array;
  bbox: Float64Array;
  score: Float64Array;
  overlapped: Uint8Array;
  clean: Uint8Array;
  hasColour: Uint8Array;
  validMask: Uint8Array;
  hist: (Float32Array | null)[];
  /** 每条检测的髋到踝像素长度（bodyLengthOf）；无关键点或不可信时为 NaN */
  bodyLength: Float64Array;
  appearanceMode?: AppearanceMode;
  hasEmbedding?: Uint8Array;
  embedding?: (Float32Array | null)[];
  hasAppearance?: Uint8Array;
  /**
   * 截图质量档（派活单 E 返工）：0 好 / 1 一般 / 2 差 / 3 不干净，见 appearance.shotGrades。
   * 只有特征路径统一分段后的 video 带（pipeline.unifyVideo）；有足够好图时，取样与标定优先使用好图。
   */
  shotGrade?: Uint8Array;
}

/** 特征向量 L2 归一化（t1_identity.prepare_frames 的 emb 处理）；零向量 / 长度不对 / 非有限值返回 null。 */
export function normalizedEmbedding(v: ArrayLike<number> | null | undefined, dim: number): Float32Array | null {
  if (!v || v.length === 0 || (dim > 0 && v.length !== dim)) return null;
  let s = 0;
  for (let i = 0; i < v.length; i += 1) {
    const x = v[i];
    if (!Number.isFinite(x)) return null;
    s += x * x;
  }
  const n = Math.sqrt(s);
  if (!(n > 0)) return null;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 1) out[i] = v[i] / n;
  return out;
}

/** 外观模式：显式的 osnet / fused 只在至少一条检测有特征时生效；auto 有特征就 osnet。 */
export function resolveAppearanceMode(option: AppearanceModeOption | undefined, anyEmbedding: boolean): AppearanceMode {
  if (!anyEmbedding || option === "colour") return "colour";
  return option === "fused" ? "fused" : "osnet";
}

/** t1_identity.prepare_frames. Frames must be in strictly ascending pts order. */
export function prepareFrames(frames: IdentityRawFrame[], P: IdentityParams): PreparedFrames {
  const frameCount = frames.length;
  const frameIndex = new Int32Array(frameCount);
  const pts = new Float64Array(frameCount);
  const frameStart = new Int32Array(frameCount + 1);
  const rawIndex: number[] = [];
  const posOf: number[] = [];
  const bbox: number[] = [];
  const score: number[] = [];
  const overlapped: number[] = [];
  const clean: number[] = [];
  const hasColour: number[] = [];
  const validMask: number[] = [];
  const hist: (Float32Array | null)[] = [];
  const bodyLength: number[] = [];
  const embedding: (Float32Array | null)[] = [];
  const dimensionCounts = new Map<number, number>();
  for (let pos = 0; pos < frameCount; pos += 1) {
    const raw = frames[pos];
    if (pos > 0 && !(raw.pts > frames[pos - 1].pts)) {
      throw new Error("identity: frames must be in strictly ascending pts order");
    }
    frameIndex[pos] = raw.frameIndex;
    pts[pos] = raw.pts;
    frameStart[pos] = rawIndex.length;
    const dets = raw.detections;
    let keepIdx: number[] = [];
    for (let j = 0; j < dets.length; j += 1) {
      if (dets[j].score >= P.minScore) keepIdx.push(j);
    }
    if (keepIdx.length > 1) {
      const boxes = new Float64Array(keepIdx.length * 4);
      const scores = new Float64Array(keepIdx.length);
      keepIdx.forEach((j, k) => {
        boxes.set(dets[j].bbox, k * 4);
        scores[k] = dets[j].score;
      });
      keepIdx = nms(boxes, scores, P.nmsIou).map((k) => keepIdx[k]);
    }
    const count = keepIdx.length;
    for (let n = 0; n < count; n += 1) {
      const d = dets[keepIdx[n]];
      let maxIou = 0;
      if (count > 1) {
        for (let m = 0; m < count; m += 1) {
          if (m === n) continue;
          const v = iou(d.bbox, 0, dets[keepIdx[m]].bbox, 0);
          if (v > maxIou) maxIou = v;
        }
      }
      const isOverlapped = count > 1 && maxIou > P.overlapIou;
      let mask = 0;
      if (d.hist && d.valid) {
        for (let r = 0; r < HIST_REGIONS; r += 1) if (d.valid[r]) mask |= 1 << r;
      }
      rawIndex.push(keepIdx[n]);
      posOf.push(pos);
      bbox.push(d.bbox[0], d.bbox[1], d.bbox[2], d.bbox[3]);
      score.push(d.score);
      overlapped.push(isOverlapped ? 1 : 0);
      clean.push(!isOverlapped && d.score >= P.cleanMinScore ? 1 : 0);
      hasColour.push(d.hist && mask !== 0 ? 1 : 0);
      validMask.push(mask);
      hist.push(d.hist && mask !== 0 ? d.hist : null);
      const bl = d.keypoints && d.keypoints.length > 0 ? bodyLengthOf({ keypoints: d.keypoints }) : null;
      bodyLength.push(bl !== null ? bl : NaN);
      const vector = normalizedEmbedding(d.embedding, 0);
      embedding.push(vector);
      if (vector) dimensionCounts.set(vector.length, (dimensionCounts.get(vector.length) ?? 0) + 1);
    }
  }
  let embDim = 0;
  let most = 0;
  for (const [dim, count] of dimensionCounts) {
    if (count > most) { embDim = dim; most = count; }
  }
  if (dimensionCounts.size > 1) {
    for (let g = 0; g < embedding.length; g += 1) {
      if (embedding[g]?.length !== embDim) embedding[g] = null;
    }
  }
  const anyEmbedding = most > 0;
  const mode = resolveAppearanceMode(P.appearance, anyEmbedding);
  let appearanceFields: Pick<PreparedFrames, "appearanceMode" | "hasEmbedding" | "embedding" | "hasAppearance"> = {};
  if (mode !== "colour") {
    const hasEmbedding = Uint8Array.from(embedding, (e) => (e ? 1 : 0));
    const hasAppearance = mode === "fused"
      ? Uint8Array.from(hasEmbedding, (v, g) => (v || hasColour[g] ? 1 : 0))
      : hasEmbedding;
    appearanceFields = { appearanceMode: mode, hasEmbedding, embedding, hasAppearance };
  }
  frameStart[frameCount] = rawIndex.length;
  return {
    frameCount,
    detectionCount: rawIndex.length,
    frameIndex,
    pts,
    frameStart,
    detPos: Int32Array.from(posOf),
    detRawIndex: Int32Array.from(rawIndex),
    bbox: Float64Array.from(bbox),
    score: Float64Array.from(score),
    overlapped: Uint8Array.from(overlapped),
    clean: Uint8Array.from(clean),
    hasColour: Uint8Array.from(hasColour),
    validMask: Uint8Array.from(validMask),
    hist,
    bodyLength: Float64Array.from(bodyLength),
    ...appearanceFields,
  };
}

/** t1_identity.build_tracklets. */
export function buildTracklets(
  frames: PreparedFrames,
  P: IdentityParams,
): { tracklets: Int32Array[]; trackletOf: Int32Array } {
  const { frameCount, frameStart, bbox, overlapped, detectionCount } = frames;
  const parent = new Int32Array(detectionCount).fill(-1);
  let M = new Float64Array(64);
  for (let pos = 1; pos < frameCount; pos += 1) {
    const p0 = frameStart[pos - 1];
    const c0 = frameStart[pos];
    const np = c0 - p0;
    const nc = frameStart[pos + 1] - c0;
    if (!np || !nc) continue;
    if (M.length < np * nc) M = new Float64Array(np * nc);
    for (let i = 0; i < np; i += 1) {
      for (let j = 0; j < nc; j += 1) M[i * nc + j] = iou(bbox, (p0 + i) * 4, bbox, (c0 + j) * 4);
    }
    for (let i = 0; i < np; i += 1) {
      // argmax over the row (first maximum) and the second largest value
      let j = 0;
      let best = M[i * nc];
      for (let c = 1; c < nc; c += 1) {
        if (M[i * nc + c] > best) {
          best = M[i * nc + c];
          j = c;
        }
      }
      let colArg = 0;
      let colBest = M[j];
      for (let r = 1; r < np; r += 1) {
        if (M[r * nc + j] > colBest) {
          colBest = M[r * nc + j];
          colArg = r;
        }
      }
      if (colArg !== i) continue;
      let rowSecond = 0;
      if (nc > 1) {
        rowSecond = -Infinity;
        for (let c = 0; c < nc; c += 1) {
          if (c !== j && M[i * nc + c] > rowSecond) rowSecond = M[i * nc + c];
        }
      }
      let colSecond = 0;
      if (np > 1) {
        colSecond = -Infinity;
        for (let r = 0; r < np; r += 1) {
          if (r !== i && M[r * nc + j] > colSecond) colSecond = M[r * nc + j];
        }
      }
      const need = overlapped[p0 + i] || overlapped[c0 + j] ? P.linkIouOverlapped : P.linkIou;
      if (best >= need && best - rowSecond >= P.linkMarginIou && best - colSecond >= P.linkMarginIou) {
        parent[c0 + j] = p0 + i;
      }
    }
  }
  const trackletOf = new Int32Array(detectionCount).fill(-1);
  const lists: number[][] = [];
  for (let g = 0; g < detectionCount; g += 1) {
    const p = parent[g];
    if (p >= 0) {
      trackletOf[g] = trackletOf[p];
      lists[trackletOf[g]].push(g);
    } else {
      trackletOf[g] = lists.length;
      lists.push([g]);
    }
  }
  return { tracklets: lists.map((l) => Int32Array.from(l)), trackletOf };
}
