// Seeds and stitching: ports of t1_identity.py `map_seeds`, `stitch` and the
// chain partition of `chain_records`.

import { makeSamples, zScore } from "./appearance";
import type { AppearanceContext } from "./appearance";
import { bisectRight } from "./numeric";
import { iou } from "./prepare";
import type { MotionLinkParams } from "./prepare";

/** A partition of the prepared detections into tracks (tracklets, chains or cut chains). */
export interface TrackSet {
  /** tracks[id] = ascending global detection ids */
  tracks: Int32Array[];
  trackOf: Int32Array;
}

export interface SeedSelection {
  dancer: number;
  /** global detection id of the clicked box */
  det: number;
}

/**
 * t1_identity.map_seeds. The selection box is the clicked detection's own box;
 * it seeds its tracklet unless another box in that frame also overlaps it by
 * IoU >= 0.5, and a tracklet claimed by two dancers is dropped.
 */
export function mapSeeds(
  ctx: AppearanceContext,
  trackletOf: Int32Array,
  selections: SeedSelection[],
): { seeds: Map<number, number>; missing: number[] } {
  const { bbox, detPos, frameStart } = ctx;
  const claimed = new Map<number, Set<number>>();
  const missing = new Set<number>();
  for (const sel of selections) {
    const pos = detPos[sel.det];
    // argsort(-ious): first maximum, then the largest of the rest
    let best = -1;
    let bestIou = -Infinity;
    for (let g = frameStart[pos]; g < frameStart[pos + 1]; g += 1) {
      const v = iou(bbox, sel.det * 4, bbox, g * 4);
      if (v > bestIou) {
        bestIou = v;
        best = g;
      }
    }
    let second = 0;
    if (frameStart[pos + 1] - frameStart[pos] > 1) {
      second = -Infinity;
      for (let g = frameStart[pos]; g < frameStart[pos + 1]; g += 1) {
        if (g === best) continue;
        const v = iou(bbox, sel.det * 4, bbox, g * 4);
        if (v > second) second = v;
      }
    }
    if (best >= 0 && bestIou >= 0.5 && second < 0.5) {
      const t = trackletOf[best];
      let set = claimed.get(t);
      if (!set) {
        set = new Set();
        claimed.set(t, set);
      }
      set.add(sel.dancer);
    } else {
      missing.add(sel.dancer);
    }
  }
  const seeds = new Map<number, number>();
  for (const [t, set] of claimed) {
    if (set.size > 1) set.forEach((d) => missing.add(d));
    else seeds.set(t, set.values().next().value as number);
  }
  return { seeds, missing: Array.from(missing).sort((a, b) => a - b) };
}

interface StitchCandidate {
  e: number;
  s: number;
  z: number | null;
  score: number;
  gap: number;
  dist: number;
}

export interface StitchResult {
  /** each chain = member tracklet ids in time order */
  chains: number[][];
  candidates: number;
  appearanceLinks: number;
  motionLinks: number;
}

/** t1_identity.stitch. */
export function stitch(
  ctx: AppearanceContext,
  tracklets: Int32Array[],
  seeds: Map<number, number>,
): StitchResult {
  const P = ctx.params;
  const { pts, detPos, bbox } = ctx;
  const n = tracklets.length;
  const start = new Float64Array(n);
  const end = new Float64Array(n);
  for (let t = 0; t < n; t += 1) {
    const refs = tracklets[t];
    start[t] = pts[detPos[refs[0]]];
    end[t] = pts[detPos[refs[refs.length - 1]]];
  }
  const order: number[] = [];
  for (let t = 0; t < n; t += 1) order.push(t);
  order.sort((a, b) => start[a] - start[b] || a - b);
  const starts = Float64Array.from(order, (t) => start[t]);

  const edgeSamples = (t: number, atEnd: boolean): Int32Array => {
    const refs = tracklets[t];
    const max = P.stitchSamples * 3;
    const chosen: number[] = [];
    if (atEnd) {
      const limit = end[t] - P.stitchWindow;
      for (let i = 0; i < refs.length; i += 1) if (pts[detPos[refs[i]]] >= limit) chosen.push(refs[i]);
      return makeSamples(ctx, chosen.length > max ? chosen.slice(chosen.length - max) : chosen, P.stitchSamples);
    }
    const limit = start[t] + P.stitchWindow;
    for (let i = 0; i < refs.length && chosen.length < max; i += 1) {
      if (pts[detPos[refs[i]]] <= limit) chosen.push(refs[i]);
    }
    return makeSamples(ctx, chosen, P.stitchSamples);
  };

  const endCache = new Map<number, Int32Array>();
  const startCache = new Map<number, Int32Array>();
  const cands: StitchCandidate[] = [];
  const byE: number[][] = Array.from({ length: n }, () => []);
  const byS: number[][] = Array.from({ length: n }, () => []);
  for (let e = 0; e < n; e += 1) {
    const lo = bisectRight(starts, end[e] + 1e-9);
    const hi = bisectRight(starts, end[e] + P.stitchGap + 1e-9);
    const be = tracklets[e][tracklets[e].length - 1] * 4;
    for (let k = lo; k < hi; k += 1) {
      const s = order[k];
      const gap = start[s] - end[e];
      const bs = tracklets[s][0] * 4;
      const height = Math.max(bbox[be + 3] - bbox[be + 1], bbox[bs + 3] - bbox[bs + 1], 1e-6);
      const dx = (bbox[be] + bbox[be + 2]) / 2.0 - (bbox[bs] + bbox[bs + 2]) / 2.0;
      const dy = (bbox[be + 1] + bbox[be + 3]) / 2.0 - (bbox[bs + 1] + bbox[bs + 3]) / 2.0;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > (0.5 + 1.5 * gap) * height) continue;
      let a = endCache.get(e);
      if (!a) {
        a = edgeSamples(e, true);
        endCache.set(e, a);
      }
      let b = startCache.get(s);
      if (!b) {
        b = edgeSamples(s, false);
        startCache.set(s, b);
      }
      const z = zScore(ctx, a, b);
      const score = (z !== null ? z : 0.0) - (0.1 * dist) / height;
      byE[e].push(cands.length);
      byS[s].push(cands.length);
      cands.push({ e, s, z, score, gap, dist: dist / height });
    }
  }

  const parent = new Int32Array(n);
  for (let t = 0; t < n; t += 1) parent[t] = t;
  const label = new Map<number, number>(seeds);
  const root = (t: number): number => {
    let cur = t;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const nxt = new Int32Array(n).fill(-1);
  const prv = new Int32Array(n).fill(-1);
  const accept = (c: StitchCandidate): boolean => {
    const re = root(c.e);
    const rs = root(c.s);
    const le = label.get(re);
    const ls = label.get(rs);
    if (le !== undefined && ls !== undefined && le !== ls) return false;
    parent[rs] = re;
    if (ls !== undefined) {
      label.delete(rs);
      label.set(re, ls);
    }
    nxt[c.e] = c.s;
    prv[c.s] = c.e;
    return true;
  };

  const appearance: number[] = [];
  for (let i = 0; i < cands.length; i += 1) if (cands[i].z !== null) appearance.push(i);
  appearance.sort((a, b) => cands[b].score - cands[a].score || a - b);
  let appearanceLinks = 0;
  let motionLinks = 0;
  for (const ci of appearance) {
    const c = cands[ci];
    if (nxt[c.e] >= 0 || prv[c.s] >= 0 || (c.z as number) < P.linkMin) continue;
    let best = -Infinity;
    for (const oi of byE[c.e]) {
      const o = cands[oi];
      if (oi !== ci && prv[o.s] < 0 && o.z !== null && o.score > best) best = o.score;
    }
    for (const oi of byS[c.s]) {
      const o = cands[oi];
      if (oi !== ci && nxt[o.e] < 0 && o.z !== null && o.score > best) best = o.score;
    }
    const margin = c.score - best;
    if (margin >= P.linkMargin && accept(c)) appearanceLinks += 1;
  }
  if (P.motion) {
    motionLinks = predictedMotionLinks(ctx, tracklets, start, end, cands, byE, byS, nxt, prv, accept, P.motion);
  }
  for (let ci = 0; ci < cands.length && !P.motion; ci += 1) {
    const c = cands[ci];
    if (c.z !== null || nxt[c.e] >= 0 || prv[c.s] >= 0) continue;
    if (
      c.gap <= P.motionOnlyGap + 1e-9 &&
      c.dist <= 0.5 &&
      byE[c.e].length === 1 &&
      byS[c.s].length === 1 &&
      accept(c)
    ) {
      motionLinks += 1;
    }
  }
  const chains: number[][] = [];
  for (let t = 0; t < n; t += 1) {
    if (prv[t] >= 0) continue;
    const members: number[] = [];
    for (let cur = t; cur >= 0; cur = nxt[cur]) members.push(cur);
    chains.push(members);
  }
  return { chains, candidates: cands.length, appearanceLinks, motionLinks };
}

/** 片段一头的中心与速度（人框中心，像素 / 秒）；检测太少时速度为 0。 */
function edgeMotion(
  ctx: AppearanceContext,
  refs: Int32Array,
  atEnd: boolean,
  samples: number,
): { x: number; y: number; h: number; vx: number; vy: number } {
  const { bbox, pts, detPos } = ctx;
  const centre = (g: number) => [(bbox[g * 4] + bbox[g * 4 + 2]) / 2, (bbox[g * 4 + 1] + bbox[g * 4 + 3]) / 2];
  const edge = atEnd ? refs[refs.length - 1] : refs[0];
  const [x, y] = centre(edge);
  const h = bbox[edge * 4 + 3] - bbox[edge * 4 + 1];
  const n = Math.min(samples, refs.length);
  if (n < 2) return { x, y, h, vx: 0, vy: 0 };
  const other = atEnd ? refs[refs.length - n] : refs[n - 1];
  const dt = Math.abs(pts[detPos[edge]] - pts[detPos[other]]);
  if (dt <= 1e-6) return { x, y, h, vx: 0, vy: 0 };
  const [ox, oy] = centre(other);
  // 速度一律按时间正向（从早到晚）
  const vx = atEnd ? (x - ox) / dt : (ox - x) / dt;
  const vy = atEnd ? (y - oy) / dt : (oy - y) / dt;
  return { x, y, h, vx, vy };
}

/**
 * 主模型的运动预测接续（不用颜色）：按片段末尾的速度往前推、按下一段开头的速度往回推，
 * 两个预测与实际位置的平均误差（以人框高度计）就是这条候选的代价。从代价最小的开始接，
 * 只有在误差不超过 base + perSecond × 断开秒数、并且比共用一头的其他候选都近 margin 以上时才接；
 * 有歧义（两个人都可能）就不接，留给后面的规则或颜色补号。
 */
function predictedMotionLinks(
  ctx: AppearanceContext,
  tracklets: Int32Array[],
  start: Float64Array,
  end: Float64Array,
  cands: StitchCandidate[],
  byE: number[][],
  byS: number[][],
  nxt: Int32Array,
  prv: Int32Array,
  accept: (c: StitchCandidate) => boolean,
  M: MotionLinkParams,
): number {
  const ends = new Map<number, ReturnType<typeof edgeMotion>>();
  const starts = new Map<number, ReturnType<typeof edgeMotion>>();
  const endOf = (t: number) => {
    let m = ends.get(t);
    if (!m) ends.set(t, (m = edgeMotion(ctx, tracklets[t], true, M.velocitySamples)));
    return m;
  };
  const startOf = (t: number) => {
    let m = starts.get(t);
    if (!m) starts.set(t, (m = edgeMotion(ctx, tracklets[t], false, M.velocitySamples)));
    return m;
  };
  const cost = new Float64Array(cands.length).fill(Infinity);
  for (let ci = 0; ci < cands.length; ci += 1) {
    const c = cands[ci];
    if (c.z !== null) continue;
    const gap = start[c.s] - end[c.e];
    if (gap > M.maxGap + 1e-9) continue;
    const a = endOf(c.e);
    const b = startOf(c.s);
    const h = Math.max(a.h, b.h, 1e-6);
    const clamp = (vx: number, vy: number) => {
      const speed = Math.hypot(vx, vy) / h;
      const k = speed > M.maxSpeed ? M.maxSpeed / speed : 1;
      return [vx * k, vy * k];
    };
    const [avx, avy] = clamp(a.vx, a.vy);
    const [bvx, bvy] = clamp(b.vx, b.vy);
    const forward = Math.hypot(a.x + avx * gap - b.x, a.y + avy * gap - b.y);
    const backward = Math.hypot(b.x - bvx * gap - a.x, b.y - bvy * gap - a.y);
    cost[ci] = (forward + backward) / 2 / h;
  }
  const order: number[] = [];
  for (let ci = 0; ci < cands.length; ci += 1) if (Number.isFinite(cost[ci])) order.push(ci);
  order.sort((p, q) => cost[p] - cost[q] || p - q);
  let links = 0;
  for (const ci of order) {
    const c = cands[ci];
    if (nxt[c.e] >= 0 || prv[c.s] >= 0) continue;
    const gap = start[c.s] - end[c.e];
    if (cost[ci] > M.base + M.perSecond * gap + 1e-9) continue;
    let rival = Infinity;
    for (const oi of byE[c.e]) if (oi !== ci && prv[cands[oi].s] < 0) rival = Math.min(rival, cost[oi]);
    for (const oi of byS[c.s]) if (oi !== ci && nxt[cands[oi].e] < 0) rival = Math.min(rival, cost[oi]);
    if (rival - cost[ci] < M.margin) continue;
    if (accept(c)) links += 1;
  }
  return links;
}

/** Rows of `chain_records`: the chain partition as a TrackSet. */
export function chainTrackSet(tracklets: Int32Array[], chains: number[][], detectionCount: number): TrackSet {
  const trackOf = new Int32Array(detectionCount).fill(-1);
  const tracks = chains.map((members, c) => {
    let total = 0;
    for (const t of members) total += tracklets[t].length;
    const refs = new Int32Array(total);
    let p = 0;
    for (const t of members) {
      refs.set(tracklets[t], p);
      p += tracklets[t].length;
    }
    for (let i = 0; i < refs.length; i += 1) trackOf[refs[i]] = c;
    return refs;
  });
  return { tracks, trackOf };
}
