// Precheck quantities of docs/video-identity-import.md section 3, with the
// definitions of docs/research/fixed-camera/precheck-calibration/calib.py (tag research-archive-2026-11-19)
// (clothing separability S) and calib2.py (proxies C, U, X over all frames).

import { makeSamples, zScore } from "./appearance";
import type { AppearanceContext } from "./appearance";
import { mergeSamples } from "./combo";
import { percentile } from "./numeric";
import type { AnchorInfo } from "./anchors";
import type { AnchorClickSet } from "./pipeline";
import { resolveAnchors } from "./pipeline";
import type { IdentityVideo } from "./prepare";

/** S is not meaningful below this many comparable (anchor, dancer) pairs (spec 3.5). */
export const PRECHECK_MIN_PAIRS = 4;
/** half-width of the query window around an anchor, seconds */
export const PRECHECK_QUERY_RADIUS_S = 2.0;

export interface PrecheckProxies {
  C: number;
  U: number;
  X: number;
}

/** calib2.stats over every prepared frame. C is 0 when no frame has a box. */
export function precheckProxies(video: IdentityVideo, K: number): PrecheckProxies {
  const { frameStart, bbox, frameCount } = video;
  let cSum = 0;
  let cFrames = 0;
  let uSum = 0;
  let xSum = 0;
  for (let pos = 0; pos < frameCount; pos += 1) {
    const lo = frameStart[pos];
    const hi = frameStart[pos + 1];
    const k = hi - lo;
    if (k) {
      let inside = 0;
      for (let g = lo; g < hi; g += 1) {
        const cx = (bbox[g * 4] + bbox[g * 4 + 2]) / 2;
        const cy = (bbox[g * 4 + 1] + bbox[g * 4 + 3]) / 2;
        for (let o = lo; o < hi; o += 1) {
          if (o === g) continue;
          if (bbox[o * 4] <= cx && cx <= bbox[o * 4 + 2] && bbox[o * 4 + 1] <= cy && cy <= bbox[o * 4 + 3]) {
            inside += 1;
            break;
          }
        }
      }
      cSum += inside / k;
      cFrames += 1;
    }
    uSum += Math.max(0, K - k) / K;
    xSum += Math.max(0, k - K) / K;
  }
  return {
    C: cFrames ? cSum / cFrames : 0,
    U: frameCount ? uSum / frameCount : 0,
    X: frameCount ? xSum / frameCount : 0,
  };
}

export interface SeparabilityResult {
  /** 10th percentile of the leave-one-anchor-out margins; null without any comparable pair */
  S: number | null;
  margins: number[];
}

/**
 * Leave-one-anchor-out clothing separability computed directly from already-resolved anchors.
 * Shared by `clothingSeparability` (precheck) and `mergeColourFallback` (video-level S gate).
 */
export function separabilityFromAnchors(
  video: IdentityVideo,
  numbers: number[],
  anchors: AnchorInfo[],
): SeparabilityResult {
  const ctx = video as AppearanceContext;
  const entries: { anchor: number; dancer: number; refs: Int32Array }[] = [];
  anchors.forEach((anchor, i) => {
    for (const [det, dancer] of anchor.labels) {
      const tl = video.trackletOf[det];
      if (tl < 0) continue;
      const rows = video.tracklets[tl];
      const refs = rows.filter((g) => Math.abs(video.pts[video.detPos[g]] - anchor.time) <= PRECHECK_QUERY_RADIUS_S + 1e-9);
      entries.push({ anchor: i, dancer, refs });
    }
  });
  const margins: number[] = [];
  for (const entry of entries) {
    const query = makeSamples(ctx, entry.refs, video.params.sampleMax);
    const galleries = numbers.map((e) => {
      const lists = entries.filter((o) => o.dancer === e && o.anchor !== entry.anchor && o.refs.length).map((o) => o.refs);
      return lists.length ? mergeSamples(ctx, lists) : null;
    });
    const own = galleries[numbers.indexOf(entry.dancer)];
    if (!own) continue;
    const zSelf = zScore(ctx, query, own);
    let best: number | null = null;
    numbers.forEach((e, idx) => {
      if (e === entry.dancer || !galleries[idx]) return;
      const z = zScore(ctx, query, galleries[idx]);
      if (z !== null && (best === null || z > best)) best = z;
    });
    if (zSelf === null || best === null) continue;
    margins.push(zSelf - (best as number));
  }
  return { S: margins.length ? percentile(margins, 10) : null, margins };
}

/**
 * calib.py part 2: query = a dancer's clean samples within +-2 s of one anchor
 * (on the clicked tracklet), galleries = every dancer's samples at the other
 * anchors; margin = z(own gallery) - max z(other galleries).
 */
export function clothingSeparability(video: IdentityVideo, K: number, clicks: AnchorClickSet[]): SeparabilityResult {
  const anchors = resolveAnchors(video, clicks, K);
  const numbers: number[] = [];
  for (let d = 1; d <= K; d += 1) numbers.push(d);
  return separabilityFromAnchors(video, numbers, anchors);
}
