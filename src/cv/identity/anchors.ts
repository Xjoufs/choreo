// Anchors and window pieces: ports of sparse_metrics.py `nearest_frame` /
// `point_in_bbox` / `convert_row_predictions` (box normalisation),
// sparse_annotate.py `grid_pts`, t1_anchor_combo_diag.py `alt_anchors`,
// t1_anchor_sim.py `label_anchor`, `make_windows`, `clip_units`, `propagate`,
// `merge`, `propagate_pieces`, `piece_rows`.

import { bisectLeft, round6 } from "./numeric";
import { iou } from "./prepare";
import type { IdentityVideo } from "./prepare";
import { secondClaim } from "./secondClaim";
import type { ClaimChain } from "./secondClaim";
import type { TrackSet } from "./stitch";

/** t1_anchor_sim.SLACK / AMBIGUITY */
export const SLACK = 0.5;
export const AMBIGUITY = 0.5;
export const CHECKPOINT_SECONDS = 5.0;
export const ANCHOR_COUNT = 3;
export const ANCHOR_MIN_GAP_S = 20.0;

export interface PropagationGate {
  gapT: number;
  gapD: number;
}
/** t1_anchor_combo_r3.NO_CONT: no end-point continuation while propagating. */
export const NO_CONT: Readonly<PropagationGate> = Object.freeze({ gapT: 0.0, gapD: 0.75 });
/** t1_anchor_sim.GATES['locked'] */
export const LOCKED_GATE: Readonly<PropagationGate> = Object.freeze({ gapT: 1.0, gapD: 0.75 });

/**
 * sparse_metrics.nearest_frame over the frames that have at least one
 * prepared detection: |delta pts| <= 1 / (2 hz), nearest wins, earliest on ties.
 * Returns the frame position or -1.
 */
export function nearestFramePos(video: IdentityVideo, pts: number): number {
  const tolerance = 1.0 / (2.0 * video.hz);
  const framePts = video.pts;
  let best = -1;
  let bestDelta = Infinity;
  for (let pos = Math.max(0, bisectLeft(framePts, pts - tolerance - 1e-6) - 1); pos < video.frameCount; pos += 1) {
    if (framePts[pos] > pts + tolerance + 1e-6) break;
    if (video.frameStart[pos + 1] === video.frameStart[pos]) continue;
    const delta = Math.abs(framePts[pos] - pts);
    if (delta <= tolerance && delta < bestDelta) {
      best = pos;
      bestDelta = delta;
    }
  }
  return best;
}

/** sparse_annotate.grid_pts: every `interval` seconds from `setupPts`, plus the end point. */
export function gridPts(setupPts: number, durationPts: number, interval = CHECKPOINT_SECONDS): number[] {
  if (!(durationPts >= setupPts) || !(interval > 0)) return [];
  const count = Math.floor((durationPts - setupPts) / interval) + 1;
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push(round6(setupPts + i * interval));
  if (out[out.length - 1] < durationPts) out.push(round6(durationPts));
  return out;
}

/**
 * t1_sealed_runner.select_anchor_times / alt_anchors: greedy by
 * (|boxes - K|, max pairwise IoU, time), at least 20 s apart, at most `count`.
 */
export function selectAnchorTimesFrom(
  video: IdentityVideo,
  K: number,
  candidates: number[],
  count = ANCHOR_COUNT,
  minGap = ANCHOR_MIN_GAP_S,
): number[] {
  const cand = candidates.slice().sort((a, b) => a - b);
  const keys: ([number, number, number] | null)[] = cand.map((pts) => {
    const pos = nearestFramePos(video, pts);
    if (pos < 0) return null;
    const lo = video.frameStart[pos];
    const hi = video.frameStart[pos + 1];
    let maxIou = 0;
    for (let a = lo; a < hi; a += 1) {
      for (let b = lo; b < hi; b += 1) {
        if (a === b) continue;
        const v = iou(video.bbox, a * 4, video.bbox, b * 4);
        if (v > maxIou) maxIou = v;
      }
    }
    return [Math.abs(hi - lo - K), maxIou, pts];
  });
  const order: number[] = [];
  keys.forEach((k, i) => {
    if (k) order.push(i);
  });
  order.sort((i, j) => {
    const a = keys[i] as [number, number, number];
    const b = keys[j] as [number, number, number];
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || i - j;
  });
  const chosen: number[] = [];
  for (const i of order) {
    if (chosen.length >= count) break;
    const t = (keys[i] as [number, number, number])[2];
    if (chosen.every((j) => Math.abs(t - (keys[j] as [number, number, number])[2]) >= minGap - 1e-9)) chosen.push(i);
  }
  return chosen.sort((a, b) => a - b).map((i) => cand[i]);
}

export interface AnchorPoint {
  dancer: number;
  x: number;
  y: number;
}

export interface AnchorCounts {
  usable: number;
  noBox: number;
  multiBox: number;
  sharedBox: number;
}

/**
 * t1_anchor_sim.label_anchor on the prepared boxes of frame `pos`: a click
 * counts only when it lies in exactly one box (edges inclusive, boxes
 * normalised and rounded to 6 decimals like convert_row_predictions) and that
 * box holds no other click. Returns [global detection id, dancer] sorted by dancer.
 */
export function labelAnchor(
  video: IdentityVideo,
  pos: number,
  points: AnchorPoint[],
): { labels: [number, number][]; counts: AnchorCounts } {
  const counts: AnchorCounts = { usable: 0, noBox: 0, multiBox: 0, sharedBox: 0 };
  const byDancer = new Map<number, AnchorPoint>();
  for (const p of points) byDancer.set(p.dancer, p);
  const dancers = Array.from(byDancer.keys()).sort((a, b) => a - b);
  const lo = pos < 0 ? 0 : video.frameStart[pos];
  const hi = pos < 0 ? 0 : video.frameStart[pos + 1];
  const { width, height } = video.imageSize;
  const norm = new Float64Array((hi - lo) * 4);
  for (let g = lo; g < hi; g += 1) {
    const o = (g - lo) * 4;
    norm[o] = round6(video.bbox[g * 4] / width);
    norm[o + 1] = round6(video.bbox[g * 4 + 1] / height);
    norm[o + 2] = round6(video.bbox[g * 4 + 2] / width);
    norm[o + 3] = round6(video.bbox[g * 4 + 3] / height);
  }
  const hit: [number, number][] = [];
  const perBox = new Map<number, number>();
  for (const d of dancers) {
    const p = byDancer.get(d) as AnchorPoint;
    let box = -1;
    let n = 0;
    for (let g = lo; g < hi; g += 1) {
      const o = (g - lo) * 4;
      if (norm[o] <= p.x && p.x <= norm[o + 2] && norm[o + 1] <= p.y && p.y <= norm[o + 3]) {
        n += 1;
        box = g;
      }
    }
    if (n === 0) counts.noBox += 1;
    else if (n > 1) counts.multiBox += 1;
    else {
      hit.push([box, d]);
      perBox.set(box, (perBox.get(box) || 0) + 1);
    }
  }
  const labels: [number, number][] = [];
  for (const [box, d] of hit) {
    if ((perBox.get(box) as number) > 1) counts.sharedBox += 1;
    else {
      labels.push([box, d]);
      counts.usable += 1;
    }
  }
  return { labels, counts };
}

export interface AnchorInfo {
  /** pts of the nearest frame, or the requested pts when there is none */
  time: number;
  /** frame position or -1 */
  pos: number;
  /** [global detection id, dancer] sorted by dancer */
  labels: [number, number][];
  counts: AnchorCounts;
}

export interface PieceWindow {
  lo: number;
  hi: number;
  /** index of the anchor propagating forward into this window, or -1 */
  kf: number;
  /** index of the anchor propagating backward into this window, or -1 */
  kb: number;
}

/** t1_anchor_sim.make_windows */
export function makeWindows(anchorTimes: number[]): PieceWindow[] {
  if (!anchorTimes.length) return [{ lo: -Infinity, hi: Infinity, kf: -1, kb: -1 }];
  const out: PieceWindow[] = [{ lo: -Infinity, hi: anchorTimes[0], kf: -1, kb: 0 }];
  for (let k = 0; k + 1 < anchorTimes.length; k += 1) {
    out.push({ lo: anchorTimes[k], hi: anchorTimes[k + 1], kf: k, kb: k + 1 });
  }
  out.push({ lo: anchorTimes[anchorTimes.length - 1], hi: Infinity, kf: anchorTimes.length - 1, kb: -1 });
  return out;
}

export interface Unit {
  track: number;
  start: number;
  end: number;
  firstDet: number;
  lastDet: number;
}

/** t1_anchor_sim.propagate: {track: [dancer, hop]} from the seeds, via second_claim rule 1. */
export function propagate(
  video: IdentityVideo,
  units: Unit[],
  seeds: Map<number, number>,
  gate: PropagationGate,
  medianH: number,
  numbers: number[],
): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  if (!seeds.size) return out;
  const sorted = units.slice().sort((a, b) => a.track - b.track);
  const bbox = video.bbox;
  const chains: ClaimChain[] = sorted.map((u, i) => ({
    id: i,
    start: u.start,
    end: u.end,
    dancer: seeds.has(u.track) ? (seeds.get(u.track) as number) : null,
    firstBox: bbox.subarray(u.firstDet * 4, u.firstDet * 4 + 4),
    lastBox: bbox.subarray(u.lastDet * 4, u.lastDet * 4 + 4),
    z: null,
  }));
  const { records } = secondClaim(
    chains,
    numbers,
    {
      gapT: gate.gapT,
      gapD: gate.gapD,
      overlapMax: SLACK,
      ambiguityS: AMBIGUITY,
      minLen: 3.0,
      exclusion: false,
      residual: null,
    },
    medianH,
  );
  for (const u of sorted) if (seeds.has(u.track)) out.set(u.track, [seeds.get(u.track) as number, 0]);
  for (const r of records) out.set(sorted[r.chain].track, [r.number, r.iteration]);
  return out;
}

/** t1_anchor_sim.merge */
export function mergePropagation(
  units: Unit[],
  fwd: Map<number, [number, number]>,
  bwd: Map<number, [number, number]>,
): { labels: Map<number, number>; conflicts: Set<number>; stopped: Set<number> } {
  const merged = new Map<number, [number, number]>();
  const conflicts = new Set<number>();
  const unitOf = new Map<number, Unit>();
  for (const u of units) {
    unitOf.set(u.track, u);
    const f = fwd.get(u.track);
    const b = bwd.get(u.track);
    if (f && b) {
      if (f[0] === b[0]) merged.set(u.track, [f[0], Math.min(f[1], b[1])]);
      else conflicts.add(u.track);
    } else if (f || b) {
      merged.set(u.track, (f || b) as [number, number]);
    }
  }
  const overlap = (a: number, b: number): number => {
    const A = unitOf.get(a) as Unit;
    const B = unitOf.get(b) as Unit;
    return Math.max(0.0, Math.min(A.end, B.end) - Math.max(A.start, B.start));
  };
  const stopped = new Set<number>();
  const accepted = new Map<number, number[]>();
  const hops = Array.from(new Set(Array.from(merged.values(), (v) => v[1]))).sort((a, b) => a - b);
  for (const hop of hops) {
    const group: number[] = [];
    for (const [t, v] of merged) if (v[1] === hop) group.push(t);
    group.sort((a, b) => a - b);
    const clash = new Set<number>();
    for (const t of group) {
      const d = (merged.get(t) as [number, number])[0];
      const list = accepted.get(d);
      if (list && list.some((a) => overlap(t, a) > SLACK + 1e-9)) clash.add(t);
    }
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const t = group[i];
        const u = group[j];
        if ((merged.get(t) as [number, number])[0] === (merged.get(u) as [number, number])[0] && overlap(t, u) > SLACK + 1e-9) {
          clash.add(t);
          clash.add(u);
        }
      }
    }
    clash.forEach((t) => stopped.add(t));
    for (const t of group) {
      if (clash.has(t)) continue;
      const d = (merged.get(t) as [number, number])[0];
      const list = accepted.get(d);
      if (list) list.push(t);
      else accepted.set(d, [t]);
    }
  }
  const labels = new Map<number, number>();
  for (const [t, v] of merged) if (!stopped.has(t)) labels.set(t, v[0]);
  return { labels, conflicts, stopped };
}

export interface Pieces {
  windows: PieceWindow[];
  anchorTimes: number[];
  /** per anchor: track -> dancer, inserted in dancer order */
  anchorLabels: Map<number, number>[];
  pieceCount: number;
  pidWindow: number[];
  pidTrack: number[];
  pidLabel: Map<number, number>;
  pidHop: Map<number, number>;
  conflictPids: Set<number>;
  stoppedPids: Set<number>;
  /** piece_rows: piece id of every prepared detection (half-open windows) */
  pidOfDet: Int32Array;
}

/** Window index of a pts under the half-open rule of piece_rows. */
export function windowOf(windows: PieceWindow[], pts: number): number {
  for (let w = 0; w < windows.length; w += 1) {
    if (windows[w].lo <= pts && (pts < windows[w].hi || w === windows.length - 1)) return w;
  }
  return -1;
}

/** t1_anchor_sim.propagate_pieces (+ piece_rows) for a given track partition. */
export function propagatePieces(
  video: IdentityVideo,
  trackSet: TrackSet,
  anchors: AnchorInfo[],
  gate: PropagationGate,
  medianH: number,
  numbers: number[],
): Pieces {
  const tol = 1.0 / (2.0 * video.hz);
  const { pts, detPos } = video;
  const { tracks, trackOf } = trackSet;
  const anchorTimes = anchors.map((a) => a.time);
  const anchorLabels = anchors.map((a) => {
    const m = new Map<number, number>();
    for (const [det, d] of a.labels) m.set(trackOf[det], d);
    return m;
  });
  const windows = makeWindows(anchorTimes);
  const pidWindow: number[] = [];
  const pidTrack: number[] = [];
  const pidLabel = new Map<number, number>();
  const pidHop = new Map<number, number>();
  const conflictPids = new Set<number>();
  const stoppedPids = new Set<number>();
  const pidKey = new Map<number, number>();
  const trackCount = tracks.length;
  for (let w = 0; w < windows.length; w += 1) {
    const { lo, hi, kf, kb } = windows[w];
    const units: Unit[] = [];
    for (let t = 0; t < trackCount; t += 1) {
      const rows = tracks[t];
      let first = -1;
      let last = -1;
      for (let i = 0; i < rows.length; i += 1) {
        const p = pts[detPos[rows[i]]];
        if (lo - tol <= p && p <= hi + tol) {
          if (first < 0) first = rows[i];
          last = rows[i];
        } else if (first >= 0) {
          break;
        }
      }
      if (first >= 0) {
        units.push({ track: t, start: pts[detPos[first]], end: pts[detPos[last]], firstDet: first, lastDet: last });
      }
    }
    const inUnits = new Set(units.map((u) => u.track));
    const seedsOf = (k: number): Map<number, number> => {
      const m = new Map<number, number>();
      if (k >= 0) for (const [t, d] of anchorLabels[k]) if (inUnits.has(t)) m.set(t, d);
      return m;
    };
    const fwd = propagate(video, units, seedsOf(kf), gate, medianH, numbers);
    const bwd = propagate(video, units, seedsOf(kb), gate, medianH, numbers);
    const { labels, conflicts, stopped } = mergePropagation(units, fwd, bwd);
    // python: sorted(units, key=str)
    const byString = units.map((u) => u.track).sort((a, b) => {
      const sa = String(a);
      const sb = String(b);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
    for (const t of byString) {
      const pid = pidWindow.length;
      pidWindow.push(w);
      pidTrack.push(t);
      pidKey.set(w * trackCount + t, pid);
      if (labels.has(t)) {
        const d = labels.get(t) as number;
        pidLabel.set(pid, d);
        let hop = Infinity;
        const f = fwd.get(t);
        const b = bwd.get(t);
        if (f && f[0] === d) hop = Math.min(hop, f[1]);
        if (b && b[0] === d) hop = Math.min(hop, b[1]);
        pidHop.set(pid, hop);
      }
      if (conflicts.has(t)) conflictPids.add(pid);
      if (stopped.has(t)) stoppedPids.add(pid);
    }
  }
  const pidOfDet = new Int32Array(video.detectionCount).fill(-1);
  for (let g = 0; g < video.detectionCount; g += 1) {
    if (trackOf[g] < 0) continue;
    const w = windowOf(windows, pts[detPos[g]]);
    const pid = pidKey.get(w * trackCount + trackOf[g]);
    pidOfDet[g] = pid === undefined ? -1 : pid;
  }
  return {
    windows,
    anchorTimes,
    anchorLabels,
    pieceCount: pidWindow.length,
    pidWindow,
    pidTrack,
    pidLabel,
    pidHop,
    conflictPids,
    stoppedPids,
    pidOfDet,
  };
}
