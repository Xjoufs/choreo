// Colour appearance: ports of t1_identity.py `Samples`, `_topq_mean`,
// `raw_score` (colour branch), `Appearance.z` and `calibrate`.
//
// numpy evaluates the colour score in float32 with pairwise summation; the
// arithmetic below reproduces that order bit for bit (zero bins are skipped,
// which does not change a float32 sum of non-negative terms).
//
// 2026-12-16 派活单 D：另有 osnet（特征向量余弦，raw_score 的 osnet 分支）和 fused（Appearance.z 的 fused 分支）。
// 模式由 prepareFrames 按输入定（frames.appearanceMode，没有特征时不设 = colour）；colour 走的仍是下面原来的代码，
// 一位不差。osnet / fused 没有 Python 基准可对拍，用 float64 累加。

import { linspaceIndices, median, pairwiseSumF32, roundHalfEven } from "./numeric";
import { HIST_BINS, HIST_REGIONS } from "../../types/videoDetection";
import { DEFAULT_FUSED_ALPHA } from "./prepare";
import type { IdentityCalibration, IdentityParams } from "./prepare";
import type { PreparedFrames } from "./preparedFrames";

const fround = Math.fround;

/** t1_colour.REGION_WEIGHTS (float32). */
export const REGION_WEIGHTS = new Float32Array([0.5, 0.3, 0.2]);
/** t1_identity.FALLBACK_CALIBRATION['colour'] */
export const FALLBACK_CALIBRATION = { pos: 0.8, neg: 0.57 } as const;
/** t1_identity.FALLBACK_CALIBRATION['osnet'] */
export const FALLBACK_CALIBRATION_OSNET = { pos: 0.89, neg: 0.78 } as const;

/** Sparse (CSR) view of the histograms of every clean detection with a descriptor. */
export interface SparseHistograms {
  /** start offsets, length detectionCount * 3 + 1 */
  start: Int32Array;
  bin: Uint8Array;
  /** accumulator lane of numpy's pairwise sum for that bin (0..15) */
  lane: Uint8Array;
  value: Float32Array;
}

export interface AppearanceContext extends PreparedFrames {
  params: IdentityParams;
  calibration: IdentityCalibration;
  sparse: unknown;
}

export function buildSparseHistograms(frames: PreparedFrames): SparseHistograms {
  const n = frames.detectionCount;
  const start = new Int32Array(n * HIST_REGIONS + 1);
  let total = 0;
  for (let g = 0; g < n; g += 1) {
    const h = frames.clean[g] && frames.hasColour[g] ? frames.hist[g] : null;
    for (let r = 0; r < HIST_REGIONS; r += 1) {
      start[g * HIST_REGIONS + r] = total;
      if (!h) continue;
      const base = r * HIST_BINS;
      for (let i = 0; i < HIST_BINS; i += 1) if (h[base + i] !== 0) total += 1;
    }
  }
  start[n * HIST_REGIONS] = total;
  const bin = new Uint8Array(total);
  const lane = new Uint8Array(total);
  const value = new Float32Array(total);
  let p = 0;
  for (let g = 0; g < n; g += 1) {
    const h = frames.clean[g] && frames.hasColour[g] ? frames.hist[g] : null;
    if (!h) continue;
    for (let r = 0; r < HIST_REGIONS; r += 1) {
      const base = r * HIST_BINS;
      for (let i = 0; i < HIST_BINS; i += 1) {
        const v = h[base + i];
        if (v !== 0) {
          bin[p] = i;
          // 136 bins: numpy splits at 64, each half uses 8 accumulators
          lane[p] = (i & 7) | (i >= 64 ? 8 : 0);
          value[p] = v;
          p += 1;
        }
      }
    }
  }
  return { start, bin, lane, value };
}

function sparseOf(ctx: AppearanceContext): SparseHistograms {
  if (!ctx.sparse) ctx.sparse = buildSparseHistograms(ctx);
  return ctx.sparse as SparseHistograms;
}

/**
 * `Samples(frames, refs, limit)` in colour mode: clean detections, subsampled
 * to `limit` with np.linspace, then those that carry a descriptor.
 */
export function makeSamples(ctx: PreparedFrames, refs: ArrayLike<number>, limit: number): Int32Array {
  // 派活单 E 返工：带截图质量档的 video（只有特征路径统一分段后的那份有）按质量规则取样，见 makeSamplesByQuality。
  if (ctx.shotGrade && featureFirst(ctx)) return makeSamplesByQuality(ctx, refs, limit, sampleMask(ctx));
  return makeSamplesWith(ctx, refs, limit, sampleMask(ctx), featureFirst(ctx));
}

/**
 * 截图质量规则（2026-12-17 派活单 E 返工，稳定性第 1 条）。一张截图的特征靠不靠得住，看三样：
 *   检测分、被挡比例（同帧别的框盖住自己面积的最大比例）、框的完整度（框高 / 所在原子段干净框的中位框高）。
 * 门槛来自调的一组 14 段、13,272 张「被点名点中的原子段」里的截图（身份可信；库 = 别的点名原子段）单张余量 < 0 的比例
 * （探针 work-e/fix/tools/probe_quality.cjs）：
 *   检测分 ≥ 0.95：6.4%；0.90–0.95：14.2%；0.85–0.90：32%；更低 38–70%；
 *   被挡 < 0.2：5.6–7.8%；0.2–0.5：11–14%；0.5–0.7：19–25%；≥ 0.7：29–36%；
 *   框高比 ≥ 0.95：6–8%；0.85–0.95：9–10%；0.75–0.85：17%；0.6–0.75：22%；< 0.6：43%。
 * 分三档：好（0）= 三样都在最好的一段；一般（1）；差（2）= 任何一样落在单张错得多（≥ 约两成）的一段。
 * 差的截图不拿来比外观（宁可这段没有外观证据）；取样时每格先取档位好的、同档取检测分高的。
 * 颜色路径和旧的两路特征路径不带这个档（shotGrade 不存在），行为不变。
 */
export interface ShotQualityParams {
  goodScore: number;
  fairScore: number;
  goodCover: number;
  fairCover: number;
  goodHeight: number;
  fairHeight: number;
}
export const SHOT_QUALITY: Readonly<ShotQualityParams> = Object.freeze({
  goodScore: 0.95,
  fairScore: 0.9,
  goodCover: 0.2,
  fairCover: 0.5,
  goodHeight: 0.85,
  fairHeight: 0.75,
});
/** 不干净的框（与别的框 IoU 太大或分数不到 cleanMinScore）的档位。 */
export const SHOT_GRADE_UNCLEAN = 3;
/** 这一档及更好的截图才拿来比外观。 */
export const SHOT_GRADE_USABLE = 1;
export const MIN_CALIBRATION_GAP = 0.02;

/** 同帧别的框盖住这个框面积的最大比例（0..1）。 */
export function coveredFraction(frames: PreparedFrames, g: number): number {
  const { bbox, frameStart, detPos } = frames;
  const pos = detPos[g];
  const area = Math.max(1e-9, (bbox[g * 4 + 2] - bbox[g * 4]) * (bbox[g * 4 + 3] - bbox[g * 4 + 1]));
  let cover = 0;
  for (let h = frameStart[pos]; h < frameStart[pos + 1]; h += 1) {
    if (h === g) continue;
    const w = Math.min(bbox[g * 4 + 2], bbox[h * 4 + 2]) - Math.max(bbox[g * 4], bbox[h * 4]);
    const t = Math.min(bbox[g * 4 + 3], bbox[h * 4 + 3]) - Math.max(bbox[g * 4 + 1], bbox[h * 4 + 1]);
    if (w > 0 && t > 0) cover = Math.max(cover, (w * t) / area);
  }
  return cover;
}

/**
 * 每个检测的截图质量档（0 好 / 1 一般 / 2 差 / 3 不干净）。segments = 可以当成同一个人的检测分组（原子段），
 * 框的完整度按组内干净框的中位框高算；不在任何组里的检测完整度不扣档。
 */
export function shotGrades(frames: PreparedFrames, segments: ArrayLike<ArrayLike<number>>, Q: ShotQualityParams = SHOT_QUALITY): Uint8Array {
  const { bbox, score, clean, detectionCount } = frames;
  const relHeight = new Float64Array(detectionCount).fill(1);
  for (let s = 0; s < segments.length; s += 1) {
    const refs = segments[s];
    const heights: number[] = [];
    for (let i = 0; i < refs.length; i += 1) if (clean[refs[i]]) heights.push(bbox[refs[i] * 4 + 3] - bbox[refs[i] * 4 + 1]);
    if (!heights.length) continue;
    const mid = median(Float64Array.from(heights));
    if (!(mid > 0)) continue;
    for (let i = 0; i < refs.length; i += 1) relHeight[refs[i]] = (bbox[refs[i] * 4 + 3] - bbox[refs[i] * 4 + 1]) / mid;
  }
  const grade = new Uint8Array(detectionCount);
  for (let g = 0; g < detectionCount; g += 1) {
    if (!clean[g]) {
      grade[g] = SHOT_GRADE_UNCLEAN;
      continue;
    }
    const cover = coveredFraction(frames, g);
    if (score[g] < Q.fairScore || cover >= Q.fairCover || relHeight[g] < Q.fairHeight) grade[g] = 2;
    else if (score[g] < Q.goodScore || cover >= Q.goodCover || relHeight[g] < Q.goodHeight) grade[g] = 1;
  }
  return grade;
}

export interface PickOptions {
  /** 分格用的时间范围；不给 = list 自己的首尾 */
  range?: [number, number];
  /** 格子起点错开多少格（评测用） */
  offset?: number;
  /** 空格子从别的格子补，补到 min(n, list.length)。默认 true。 */
  fill?: boolean;
  /** 一格里挑哪一个（评测的扰动用）；不给 = 取 better 最好的 */
  choose?: (bin: number[]) => number;
}

/**
 * 在 list（按时间升序的检测号）里挑 n 个：时间范围均分成 n 格，每格取最好的一个（better(a, b) = a 比 b 好）；
 * 空格子从别的格子补（每轮从剩得最多的格子里各取下一个最好的），直到 min(n, list.length) 个。返回按检测号升序。
 */
export function pickByBins(
  list: ArrayLike<number>,
  n: number,
  timeOf: (g: number) => number,
  better: (a: number, b: number) => boolean,
  options: PickOptions = {},
): number[] {
  const count = Math.min(n, list.length);
  if (count <= 0) return [];
  const t0 = options.range ? options.range[0] : timeOf(list[0]);
  const t1 = options.range ? options.range[1] : timeOf(list[list.length - 1]);
  const duration = Math.max(t1 - t0, 1e-6);
  const offset = options.offset ?? 0;
  const bins = new Map<number, number[]>();
  for (let i = 0; i < list.length; i += 1) {
    const g = list[i];
    const b = Math.min(count - 1, Math.max(0, Math.floor(((timeOf(g) - t0) / duration) * count + offset)));
    const bin = bins.get(b);
    if (bin) bin.push(g);
    else bins.set(b, [g]);
  }
  const best = (bin: number[]): number => {
    let top = bin[0];
    for (let i = 1; i < bin.length; i += 1) if (better(bin[i], top)) top = bin[i];
    return top;
  };
  const picked: number[] = [];
  const rest: number[][] = [];
  for (const bin of bins.values()) {
    const g = options.choose ? options.choose(bin) : best(bin);
    picked.push(g);
    if (bin.length > 1) rest.push(bin.filter((x) => x !== g));
  }
  if (options.fill !== false) {
    while (picked.length < count && rest.length) {
      rest.sort((a, b) => b.length - a.length || a[0] - b[0]);
      for (let i = 0; i < rest.length && picked.length < count; i += 1) {
        const g = options.choose ? options.choose(rest[i]) : best(rest[i]);
        picked.push(g);
        rest[i] = rest[i].filter((x) => x !== g);
      }
      for (let i = rest.length - 1; i >= 0; i -= 1) if (!rest[i].length) rest.splice(i, 1);
    }
  }
  return picked.sort((a, b) => a - b);
}

/** 截图谁更好：档位低的好；同档检测分高的好；再同取早的。 */
export function betterShot(frames: PreparedFrames, grade: Uint8Array, a: number, b: number): boolean {
  if (grade[a] !== grade[b]) return grade[a] < grade[b];
  if (frames.score[a] !== frames.score[b]) return frames.score[a] > frames.score[b];
  return a < b;
}

/**
 * 按质量规则取样：优先好 / 一般截图，只在不够交叉验证时退回较差但干净的框。
 * 超过 limit 后按时间分格，给全帧特征也走同一规则。
 */
function makeSamplesByQuality(ctx: PreparedFrames, refs: ArrayLike<number>, limit: number, has: Uint8Array): Int32Array {
  const grade = ctx.shotGrade as Uint8Array;
  const kept: number[] = [];
  for (let i = 0; i < refs.length; i += 1) if (has[refs[i]] && grade[refs[i]] < SHOT_GRADE_UNCLEAN) kept.push(refs[i]);
  const preferred = kept.filter((g) => grade[g] <= SHOT_GRADE_USABLE);
  const list = preferred.length >= Math.min(limit, 5) ? preferred : kept;
  if (list.length <= limit) return Int32Array.from(list);
  const { pts, detPos } = ctx;
  list.sort((a, b) => a - b);
  return Int32Array.from(pickByBins(list, limit, (g) => pts[detPos[g]], (a, b) => betterShot(ctx, grade, a, b)));
}

/**
 * 先筛后抽（2026-12-17 派活单 E）：特征路径（osnet / fused）取样时，先只留「干净且有外观」的框再等距抽 limit 个。
 * 原来是先在干净框里等距抽、再筛掉没有外观的——特征只算了一部分框（手机上按取样计划算）时，一段 40 个干净框、
 * 10 张截图会只剩 5 个样本甚至不足 minSamples。每个干净框都有特征时（电脑端全帧特征）两种做法逐位相同。
 * 颜色路径（没有特征向量）不受影响。false = 派活单 D 的做法。
 */
export const FEATURE_FIRST_SAMPLING = true;

function featureFirst(ctx: PreparedFrames): boolean {
  return FEATURE_FIRST_SAMPLING && (ctx.appearanceMode === "osnet" || ctx.appearanceMode === "fused");
}

/** 这种外观模式下"有外观"的检测：colour = hasColour（原样），osnet = 有特征，fused = 有特征或有颜色。 */
function sampleMask(ctx: PreparedFrames): Uint8Array {
  return ctx.appearanceMode && ctx.appearanceMode !== "colour" && ctx.hasAppearance ? ctx.hasAppearance : ctx.hasColour;
}

function makeSamplesWith(
  ctx: PreparedFrames,
  refs: ArrayLike<number>,
  limit: number,
  hasColour: Uint8Array,
  /** 先筛后抽：抽之前就去掉没有外观的框（见 FEATURE_FIRST_SAMPLING） */
  first = false,
): Int32Array {
  const { clean } = ctx;
  const kept: number[] = [];
  for (let i = 0; i < refs.length; i += 1) if (clean[refs[i]] && (!first || hasColour[refs[i]])) kept.push(refs[i]);
  let chosen = kept;
  if (kept.length > limit) {
    const idx = linspaceIndices(kept.length, limit);
    chosen = [];
    for (let i = 0; i < idx.length; i += 1) chosen.push(kept[idx[i]]);
  }
  const out: number[] = [];
  for (let i = 0; i < chosen.length; i += 1) if (hasColour[chosen[i]]) out.push(chosen[i]);
  return Int32Array.from(out);
}

/** Number of clean detections with a descriptor (`Samples(..., 10**9).count('colour')`). */
export function countSamples(ctx: PreparedFrames, refs: ArrayLike<number>): number {
  return countSamplesWith(ctx, refs, sampleMask(ctx), ctx.shotGrade && featureFirst(ctx) ? ctx.shotGrade : undefined);
}

function countSamplesWith(ctx: PreparedFrames, refs: ArrayLike<number>, has: Uint8Array, grade?: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < refs.length; i += 1) {
    if (ctx.clean[refs[i]] && has[refs[i]] && (!grade || grade[refs[i]] < SHOT_GRADE_UNCLEAN)) n += 1;
  }
  return n;
}

const acc = new Float32Array(16);
let rowBuffer = new Float32Array(256);
let flatBuffer = new Float32Array(1024);

/** Weighted histogram intersection of two detections, in float32 like numpy. */
export function pairSimilarity(ctx: AppearanceContext, a: number, b: number): number {
  const sp = sparseOf(ctx);
  return pairSimilarityInner(sp, ctx.validMask, ctx.hist, a, b);
}

function pairSimilarityInner(
  sp: SparseHistograms,
  validMask: Uint8Array,
  hist: (Float32Array | null)[],
  a: number,
  b: number,
): number {
  const mask = validMask[a] & validMask[b];
  if (mask === 0) return 0;
  const hb = hist[b] as Float32Array;
  const { start, lane, bin, value } = sp;
  let num = 0;
  let den = 0;
  for (let r = 0; r < HIST_REGIONS; r += 1) {
    if (!((mask >> r) & 1)) continue;
    const s = start[a * HIST_REGIONS + r];
    const e = start[a * HIST_REGIONS + r + 1];
    const base = r * HIST_BINS;
    // explicit stores: much cheaper than acc.fill(0) for 16 elements in this hot loop
    acc[0] = 0; acc[1] = 0; acc[2] = 0; acc[3] = 0; acc[4] = 0; acc[5] = 0; acc[6] = 0; acc[7] = 0;
    acc[8] = 0; acc[9] = 0; acc[10] = 0; acc[11] = 0; acc[12] = 0; acc[13] = 0; acc[14] = 0; acc[15] = 0;
    for (let p = s; p < e; p += 1) {
      const v = value[p];
      const w = hb[base + bin[p]];
      acc[lane[p]] += v < w ? v : w;
    }
    const first = fround(
      fround(fround(acc[0] + acc[1]) + fround(acc[2] + acc[3])) +
        fround(fround(acc[4] + acc[5]) + fround(acc[6] + acc[7])),
    );
    const second = fround(
      fround(fround(acc[8] + acc[9]) + fround(acc[10] + acc[11])) +
        fround(fround(acc[12] + acc[13]) + fround(acc[14] + acc[15])),
    );
    const inter = fround(first + second);
    const weight = REGION_WEIGHTS[r];
    num = fround(num + fround(inter * weight));
    den = fround(den + weight);
  }
  return den > 0 ? fround(num / den) : 0;
}

/** `raw_score(a, b, 'colour', topq)`; both sample sets must be non-empty. */
export function rawScore(ctx: AppearanceContext, a: Int32Array, b: Int32Array): number {
  const sp = sparseOf(ctx);
  const na = a.length;
  const nb = b.length;
  const k = Math.max(1, roundHalfEven(ctx.params.topq * nb));
  if (rowBuffer.length < nb) rowBuffer = new Float32Array(nb * 2);
  if (flatBuffer.length < na * k) flatBuffer = new Float32Array(na * k * 2);
  const row = rowBuffer.subarray(0, nb);
  const { validMask, hist } = ctx;
  for (let i = 0; i < na; i += 1) {
    const ai = a[i];
    for (let j = 0; j < nb; j += 1) row[j] = pairSimilarityInner(sp, validMask, hist, ai, b[j]);
    row.sort();
    flatBuffer.set(row.subarray(nb - k), i * k);
  }
  const total = pairwiseSumF32(flatBuffer, 0, na * k);
  return fround(total / (na * k));
}

/** `Appearance.z` in colour mode; null when either side has too few samples. */
export function zScore(ctx: AppearanceContext, a: Int32Array, b: Int32Array | null): number | null {
  const mode = ctx.appearanceMode;
  if (mode === "osnet" || mode === "fused") return zScoreEmbedding(ctx, a, b, mode);
  const min = ctx.params.minSamples;
  if (!b || a.length < min || b.length < min) return null;
  const { pos, neg } = ctx.calibration;
  return (rawScore(ctx, a, b) - neg) / Math.max(pos - neg, MIN_CALIBRATION_GAP);
}

/** 余弦（两边都已 L2 归一化）。 */
export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) s += a[i] * b[i];
  return s;
}

let cosRow = new Float64Array(256);

/** `raw_score(a, b, 'osnet', topq)` = _topq_mean(a.emb @ b.emb.T)；两组都必须非空且都有特征。 */
export function rawScoreEmbedding(emb: (Float32Array | null)[], a: ArrayLike<number>, b: ArrayLike<number>, topq: number): number {
  const na = a.length;
  const nb = b.length;
  const k = Math.max(1, roundHalfEven(topq * nb));
  if (cosRow.length < nb) cosRow = new Float64Array(nb * 2);
  const row = cosRow.subarray(0, nb);
  let total = 0;
  for (let i = 0; i < na; i += 1) {
    const ea = emb[a[i]] as Float32Array;
    for (let j = 0; j < nb; j += 1) row[j] = cosine(ea, emb[b[j]] as Float32Array);
    row.sort();
    let s = 0;
    for (let j = nb - k; j < nb; j += 1) s += row[j];
    total += s / k;
  }
  return total / na;
}

function only(ids: Int32Array, has: Uint8Array): Int32Array {
  let n = 0;
  for (let i = 0; i < ids.length; i += 1) if (has[ids[i]]) n += 1;
  if (n === ids.length) return ids;
  const out = new Int32Array(n);
  let p = 0;
  for (let i = 0; i < ids.length; i += 1) if (has[ids[i]]) out[p++] = ids[i];
  return out;
}

/** `Appearance.z_single(a, b, 'osnet')` 与 fused 的 `Appearance.z`。 */
function zScoreEmbedding(ctx: AppearanceContext, a: Int32Array, b: Int32Array | null, mode: "osnet" | "fused"): number | null {
  if (!b) return null;
  const min = ctx.params.minSamples;
  const hasEmb = ctx.hasEmbedding as Uint8Array;
  const emb = ctx.embedding as (Float32Array | null)[];
  const ae = mode === "osnet" ? a : only(a, hasEmb);
  const be = mode === "osnet" ? b : only(b, hasEmb);
  let zo: number | null = null;
  if (ae.length >= min && be.length >= min) {
    const { pos, neg } = ctx.calibration;
    zo = (rawScoreEmbedding(emb, ae, be, ctx.params.topq) - neg) / Math.max(pos - neg, 0.02);
  }
  if (mode === "osnet") return zo;
  const ac = only(a, ctx.hasColour);
  const bc = only(b, ctx.hasColour);
  let zc: number | null = null;
  const cal = ctx.calibration.colourPart;
  if (cal && ac.length >= min && bc.length >= min) {
    zc = (rawScore(ctx, ac, bc) - cal.neg) / Math.max(cal.pos - cal.neg, 0.02);
  }
  if (zo === null || zc === null) return zo === null ? zc : zo;
  const alpha = ctx.params.fusedAlpha ?? DEFAULT_FUSED_ALPHA;
  return alpha * zo + (1 - alpha) * zc;
}

/**
 * t1_identity.calibrate. colour 模式与以前完全相同；osnet 模式同一套正负例、换成余弦分数和 osnet 的备用标定；
 * fused 模式两路各标一遍（Python 也是对 ('osnet', 'colour') 各算一遍），顶层是 osnet 的，colourPart 是颜色的。
 */
export function calibrate(
  frames: PreparedFrames,
  tracklets: Int32Array[],
  P: IdentityParams,
): IdentityCalibration {
  const mode = frames.appearanceMode;
  if (mode !== "osnet" && mode !== "fused") return calibrateMode(frames, tracklets, P, "colour");
  const osnet = calibrateMode(frames, tracklets, P, "osnet");
  if (mode === "osnet") return osnet;
  return { ...osnet, colourPart: calibrateMode(frames, tracklets, P, "colour") };
}

function calibrateMode(
  frames: PreparedFrames,
  tracklets: Int32Array[],
  P: IdentityParams,
  which: "colour" | "osnet",
): IdentityCalibration {
  const ctx: AppearanceContext = {
    ...frames,
    params: P,
    calibration: { pos: 1, neg: 0, positive: 0, negative: 0, source: "fallback" },
    sparse: null,
  };
  const has = which === "colour" ? frames.hasColour : (frames.hasEmbedding as Uint8Array);
  const emb = frames.embedding as (Float32Array | null)[];
  const score = which === "colour"
    ? (a: Int32Array, b: Int32Array) => rawScore(ctx, a, b)
    : (a: Int32Array, b: Int32Array) => rawScoreEmbedding(emb, a, b, P.topq);
  // 派活单 E：特征那一路先筛后抽，正例的前后半也按同一批「干净且有特征」的框来分（颜色那一路原样）。
  const first = FEATURE_FIRST_SAMPLING && which === "osnet";
  // 返工：带截图质量档时，标定的样本也按质量规则取（标定必须和样本同口径）。
  const grade = first ? frames.shotGrade : undefined;
  const makeSamples = (c: PreparedFrames, refs: ArrayLike<number>, limit: number) =>
    (grade ? makeSamplesByQuality(c, refs, limit, has) : makeSamplesWith(c, refs, limit, has, first));
  const { pts, detPos, frameStart, frameCount } = frames;
  const counts = tracklets.map((t) => countSamplesWith(frames, t, has, grade));
  // pairs of tracklets that co-exist in at least one frame, sorted
  const trackletOf = new Int32Array(frames.detectionCount);
  tracklets.forEach((t, id) => {
    for (let i = 0; i < t.length; i += 1) trackletOf[t[i]] = id;
  });
  const pairKeys = new Set<number>();
  const nt = tracklets.length;
  for (let pos = 0; pos < frameCount; pos += 1) {
    for (let g = frameStart[pos]; g < frameStart[pos + 1]; g += 1) {
      for (let h = g + 1; h < frameStart[pos + 1]; h += 1) {
        const i = trackletOf[g];
        const j = trackletOf[h];
        pairKeys.add(i < j ? i * nt + j : j * nt + i);
      }
    }
  }
  const pairs = Float64Array.from(pairKeys).sort();
  const positives: number[] = [];
  for (let t = 0; t < nt; t += 1) {
    if (counts[t] < 8) continue;
    const refs = tracklets[t];
    const cleanRefs: number[] = [];
    for (let i = 0; i < refs.length; i += 1) {
      if (frames.clean[refs[i]] && (!first || has[refs[i]]) && (!grade || grade[refs[i]] < SHOT_GRADE_UNCLEAN)) cleanRefs.push(refs[i]);
    }
    const half = cleanRefs.length >> 1;
    const a = makeSamples(frames, cleanRefs.slice(0, half), P.sampleMax);
    const b = makeSamples(frames, cleanRefs.slice(half), P.sampleMax);
    if (
      a.length >= 3 &&
      b.length >= 3 &&
      pts[detPos[cleanRefs[cleanRefs.length - 1]]] - pts[detPos[cleanRefs[0]]] >= 1.0
    ) {
      positives.push(score(a, b));
    }
    if (positives.length >= 300) break;
  }
  let usable: number[] = [];
  for (let p = 0; p < pairs.length; p += 1) {
    const i = Math.floor(pairs[p] / nt);
    const j = pairs[p] - i * nt;
    if (counts[i] >= 3 && counts[j] >= 3) usable.push(pairs[p]);
  }
  if (usable.length > 600) {
    const idx = linspaceIndices(usable.length, 600, true);
    const picked: number[] = [];
    for (let i = 0; i < idx.length; i += 1) picked.push(usable[idx[i]]);
    usable = picked;
  }
  const negatives: number[] = [];
  const sampleCache = new Map<number, Int32Array>();
  const samplesOf = (t: number): Int32Array => {
    let s = sampleCache.get(t);
    if (!s) {
      s = makeSamples(frames, tracklets[t], P.sampleMax);
      sampleCache.set(t, s);
    }
    return s;
  };
  for (const key of usable) {
    const i = Math.floor(key / nt);
    const j = key - i * nt;
    negatives.push(score(samplesOf(i), samplesOf(j)));
  }
  const mp = median(positives);
  const mn = median(negatives);
  const tag = which === "osnet" ? { mode: "osnet" as const } : {};
  if (positives.length >= 3 && negatives.length >= 3 && mp > mn) {
    return { pos: mp, neg: mn, positive: positives.length, negative: negatives.length, source: "video", ...tag };
  }
  const fallback = which === "osnet" ? FALLBACK_CALIBRATION_OSNET : FALLBACK_CALIBRATION;
  return {
    pos: fallback.pos,
    neg: fallback.neg,
    positive: positives.length,
    negative: negatives.length,
    source: "fallback",
    ...tag,
  };
}
