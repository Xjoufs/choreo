// Colour appearance: ports of t1_identity.py `Samples`, `_topq_mean`,
// `raw_score` (colour branch), `Appearance.z` and `calibrate`.
//
// numpy evaluates the colour score in float32 with pairwise summation; the
// arithmetic below reproduces that order bit for bit (zero bins are skipped,
// which does not change a float32 sum of non-negative terms).

import { linspaceIndices, median, pairwiseSumF32, roundHalfEven } from "./numeric";
import { HIST_BINS, HIST_REGIONS } from "./prepare";
import type { IdentityCalibration, IdentityParams, PreparedFrames } from "./prepare";

const fround = Math.fround;

/** t1_colour.REGION_WEIGHTS (float32). */
export const REGION_WEIGHTS = new Float32Array([0.5, 0.3, 0.2]);
/** t1_identity.FALLBACK_CALIBRATION['colour'] */
export const FALLBACK_CALIBRATION = { pos: 0.8, neg: 0.57 } as const;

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
  const { clean, hasColour } = ctx;
  const kept: number[] = [];
  for (let i = 0; i < refs.length; i += 1) if (clean[refs[i]]) kept.push(refs[i]);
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
  let n = 0;
  for (let i = 0; i < refs.length; i += 1) if (ctx.clean[refs[i]] && ctx.hasColour[refs[i]]) n += 1;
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
  const min = ctx.params.minSamples;
  if (!b || a.length < min || b.length < min) return null;
  const { pos, neg } = ctx.calibration;
  return (rawScore(ctx, a, b) - neg) / Math.max(pos - neg, 0.02);
}

/** t1_identity.calibrate, colour mode only. */
export function calibrate(
  frames: PreparedFrames,
  tracklets: Int32Array[],
  P: IdentityParams,
): IdentityCalibration {
  const ctx: AppearanceContext = {
    ...frames,
    params: P,
    calibration: { pos: 1, neg: 0, positive: 0, negative: 0, source: "fallback" },
    sparse: null,
  };
  const { pts, detPos, frameStart, frameCount } = frames;
  const counts = tracklets.map((t) => countSamples(frames, t));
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
    for (let i = 0; i < refs.length; i += 1) if (frames.clean[refs[i]]) cleanRefs.push(refs[i]);
    const half = cleanRefs.length >> 1;
    const a = makeSamples(frames, cleanRefs.slice(0, half), P.sampleMax);
    const b = makeSamples(frames, cleanRefs.slice(half), P.sampleMax);
    if (
      a.length >= 3 &&
      b.length >= 3 &&
      pts[detPos[cleanRefs[cleanRefs.length - 1]]] - pts[detPos[cleanRefs[0]]] >= 1.0
    ) {
      positives.push(rawScore(ctx, a, b));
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
    negatives.push(rawScore(ctx, samplesOf(i), samplesOf(j)));
  }
  const mp = median(positives);
  const mn = median(negatives);
  if (positives.length >= 3 && negatives.length >= 3 && mp > mn) {
    return { pos: mp, neg: mn, positive: positives.length, negative: negatives.length, source: "video" };
  }
  return {
    pos: FALLBACK_CALIBRATION.pos,
    neg: FALLBACK_CALIBRATION.neg,
    positive: positives.length,
    negative: negatives.length,
    source: "fallback",
  };
}
