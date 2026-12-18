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

export interface StitchOptions {
  /**
   * false = 拼接不看外观：不取边缘样本，所有候选的 z 都是 null，于是全部走运动预测接续
   * （2026-12-17 派活单 E 的统一分段：链与不带外观的主模型完全相同，不随取到哪些截图而变）。
   * 不传 / true = 原样（有外观 z 的候选只按外观接）。
   */
  appearance?: boolean;
}

/** t1_identity.stitch. */
export function stitch(
  ctx: AppearanceContext,
  tracklets: Int32Array[],
  seeds: Map<number, number>,
  options?: StitchOptions,
): StitchResult {
  const useAppearance = options?.appearance !== false;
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
      let z: number | null = null;
      if (useAppearance) {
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
        z = zScore(ctx, a, b);
      }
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

function quantileOf(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

interface EdgeMotion {
  x: number;
  y: number;
  t: number;
  h: number;
  refH: number;
  bodyLen: number;
  vx: number;
  vy: number;
}

/**
 * 片段一头的干净锚点、速度（人框中心，像素 / 秒）与特征身高：
 * - ORU：优先跳过端点处至多 cleanEdgeLookback 帧重叠框，避免遮挡合并框拉偏外推起点与速度；
 * - 特征身高：优先取端点附近 10 帧的髋到踝长度中位数，无关键点时取干净帧的低分位（heightQuantile）框高。
 */
function edgeMotion(
  ctx: AppearanceContext,
  refs: Int32Array,
  atEnd: boolean,
  samples: number,
  cleanEdgeLookback: number,
  heightQuantile: number,
): EdgeMotion {
  const { bbox, pts, detPos, overlapped, bodyLength } = ctx;
  const centre = (g: number) => [(bbox[g * 4] + bbox[g * 4 + 2]) / 2, (bbox[g * 4 + 1] + bbox[g * 4 + 3]) / 2];

  // ORU：从端点向内寻找最近一帧非重叠检测作为外推锚点
  let anchorIdx = atEnd ? refs.length - 1 : 0;
  if (cleanEdgeLookback > 0) {
    const maxShift = Math.min(cleanEdgeLookback, refs.length - 1);
    for (let shift = 0; shift <= maxShift; shift += 1) {
      const idx = atEnd ? refs.length - 1 - shift : shift;
      if (!overlapped[refs[idx]]) {
        anchorIdx = idx;
        break;
      }
    }
  }
  const edge = refs[anchorIdx];
  const [x, y] = centre(edge);
  const t = pts[detPos[edge]];
  const h = bbox[edge * 4 + 3] - bbox[edge * 4 + 1];

  // 身高弱线索：端点附近至多 10 帧（优先干净帧）
  const heightSpan = Math.min(10, refs.length);
  const cleanBody: number[] = [];
  const allBody: number[] = [];
  const cleanH: number[] = [];
  const allH: number[] = [];
  for (let i = 0; i < heightSpan; i += 1) {
    const g = refs[atEnd ? refs.length - 1 - i : i];
    const gh = bbox[g * 4 + 3] - bbox[g * 4 + 1];
    allH.push(gh);
    if (!overlapped[g]) cleanH.push(gh);
    const bl = bodyLength[g];
    if (Number.isFinite(bl) && bl > 0) {
      allBody.push(bl);
      if (!overlapped[g]) cleanBody.push(bl);
    }
  }
  const bodyPool = cleanBody.length > 0 ? cleanBody : allBody;
  const hPool = cleanH.length > 0 ? cleanH : allH;
  const bodyLen = bodyPool.length > 0 ? quantileOf(bodyPool, 0.5) : NaN;
  const refH = hPool.length > 0 ? quantileOf(hPool, heightQuantile) : h;

  // 速度一律按时间正向（从早到晚）；从 anchorIdx 向段内取 samples 步（尽量避开重叠框）
  let vx = 0;
  let vy = 0;
  const available = atEnd ? anchorIdx + 1 : refs.length - anchorIdx;
  const n = Math.min(samples, available);
  if (n >= 2) {
    let otherIdx = atEnd ? anchorIdx - (n - 1) : anchorIdx + (n - 1);
    if (cleanEdgeLookback > 0 && overlapped[refs[otherIdx]]) {
      // 尽量找邻近非重叠帧
      for (let step = 1; step < n - 1; step += 1) {
        const cand = atEnd ? otherIdx + step : otherIdx - step;
        if (!overlapped[refs[cand]]) {
          otherIdx = cand;
          break;
        }
      }
    }
    const other = refs[otherIdx];
    const dt = Math.abs(t - pts[detPos[other]]);
    if (dt > 1e-6) {
      const [ox, oy] = centre(other);
      vx = atEnd ? (x - ox) / dt : (ox - x) / dt;
      vy = atEnd ? (y - oy) / dt : (oy - y) / dt;
    }
  }
  return { x, y, t, h, refH, bodyLen, vx, vy };
}

function speedFactor(speed: number, minSpeed: number): number {
  const lo = minSpeed * 0.3;
  if (speed <= lo) return 0;
  if (speed >= minSpeed) return 1;
  return (speed - lo) / (minSpeed - lo);
}

function vectorAngleNorm(ax: number, ay: number, bx: number, by: number): number {
  const ma = Math.hypot(ax, ay);
  const mb = Math.hypot(bx, by);
  if (!(ma > 1e-9) || !(mb > 1e-9)) return 0;
  const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (ma * mb)));
  return Math.acos(cos) / Math.PI;
}

/**
 * 主模型的运动预测接续（不用颜色）：
 * - ORU：按遮挡前/后干净锚点的速度往前/往回外推，取两个预测的平均误差（以人框高度计）；
 * - OCM：比较断开前速度 vA、跨段连线速度 vBridge、断开后速度 vB 的方向夹角，交叉处按原方向接续，拒绝反向折返；
 * - 身高弱线索：有关键点时用髋到踝长度，无关键点时用低分位框高，权重较小仅在位置相近时辅助消歧。
 * 从总代价最小的开始接，超过门限或与共用一头的次优候选差值不足 margin 则不接。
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
  const cleanLookback = M.cleanEdgeLookback ?? 0;
  const heightQ = M.heightQuantile ?? 0.25;
  const ocmWeight = M.ocmWeight ?? 0;
  const ocmMinSpeed = M.ocmMinSpeed ?? 0.25;
  const ocmMaxOppositeCos = M.ocmMaxOppositeCos ?? -1;
  const heightWeight = M.heightWeight ?? 0;

  const ends = new Map<number, EdgeMotion>();
  const starts = new Map<number, EdgeMotion>();
  const endOf = (t: number) => {
    let m = ends.get(t);
    if (!m) ends.set(t, (m = edgeMotion(ctx, tracklets[t], true, M.velocitySamples, cleanLookback, heightQ)));
    return m;
  };
  const startOf = (t: number) => {
    let m = starts.get(t);
    if (!m) starts.set(t, (m = edgeMotion(ctx, tracklets[t], false, M.velocitySamples, cleanLookback, heightQ)));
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
    const dt = b.t - a.t;
    if (!(dt > 1e-6)) continue;
    const h = Math.max(a.h, b.h, 1e-6);
    const clamp = (vx: number, vy: number): [number, number] => {
      const speed = Math.hypot(vx, vy) / h;
      const k = speed > M.maxSpeed ? M.maxSpeed / speed : 1;
      return [vx * k, vy * k];
    };
    const [avx, avy] = clamp(a.vx, a.vy);
    const [bvx, bvy] = clamp(b.vx, b.vy);
    const forward = Math.hypot(a.x + avx * dt - b.x, a.y + avy * dt - b.y);
    const backward = Math.hypot(b.x - bvx * dt - a.x, b.y - bvy * dt - a.y);
    let total = (forward + backward) / 2 / h;

    // OCM：方向一致性（vA、跨段方向 vBridge、vB），按速度平滑加权以覆盖中速交叉（0.10–0.25 人高/秒）
    if (ocmWeight > 0 || ocmMaxOppositeCos > -1) {
      const speedA = Math.hypot(avx, avy) / h;
      const speedB = Math.hypot(bvx, bvy) / h;
      const bdx = (b.x - a.x) / dt;
      const bdy = (b.y - a.y) / dt;
      const speedBridge = Math.hypot(bdx, bdy) / h;
      const wA = speedFactor(speedA, ocmMinSpeed);
      const wB = speedFactor(speedB, ocmMinSpeed);
      const wBr = speedFactor(speedBridge, ocmMinSpeed);
      if (wA >= 0.5 && wB >= 0.5 && ocmMaxOppositeCos > -1) {
        const cosAB = (avx * bvx + avy * bvy) / (Math.hypot(avx, avy) * Math.hypot(bvx, bvy));
        if (cosAB < ocmMaxOppositeCos) continue;
      }
      if (ocmWeight > 0) {
        let angleSum = 0;
        let weightSum = 0;
        if (wA > 0 && wBr > 0) {
          const w = Math.min(wA, wBr);
          angleSum += w * vectorAngleNorm(avx, avy, bdx, bdy);
          weightSum += w;
        }
        if (wB > 0 && wBr > 0) {
          const w = Math.min(wB, wBr);
          angleSum += w * vectorAngleNorm(bdx, bdy, bvx, bvy);
          weightSum += w;
        }
        if (wA > 0 && wB > 0) {
          const w = Math.min(wA, wB);
          angleSum += w * vectorAngleNorm(avx, avy, bvx, bvy);
          weightSum += w;
        }
        if (weightSum > 0) total += ocmWeight * (angleSum / weightSum);
      }
    }

    // 身高弱线索：优先髋到踝长度，无关键点时用低分位框高
    if (heightWeight > 0) {
      if (Number.isFinite(a.bodyLen) && Number.isFinite(b.bodyLen) && a.bodyLen > 0 && b.bodyLen > 0) {
        total += heightWeight * Math.abs(a.bodyLen - b.bodyLen) / Math.max(a.bodyLen, b.bodyLen, 1e-6);
      } else {
        total += heightWeight * Math.abs(a.refH - b.refH) / Math.max(a.refH, b.refH, 1e-6);
      }
    }

    cost[ci] = total;
  }
  const order: number[] = [];
  for (let ci = 0; ci < cands.length; ci += 1) if (Number.isFinite(cost[ci])) order.push(ci);
  order.sort((p, q) => cost[p] - cost[q] || p - q);
  let links = 0;
  // 先接长片段（两端均 ≥ 3 帧），单/双帧噪点不作为长片段的阻挡对手；再接剩余片段。
  const isSubstantial = (t: number) => tracklets[t].length >= 3;
  for (const pass of [0, 1]) {
    for (const ci of order) {
      const c = cands[ci];
      if (nxt[c.e] >= 0 || prv[c.s] >= 0) continue;
      const bothSubstantial = isSubstantial(c.e) && isSubstantial(c.s);
      if (pass === 0 && !bothSubstantial) continue;
      const gap = start[c.s] - end[c.e];
      if (cost[ci] > M.base + M.perSecond * gap + 1e-9) continue;
      let rival = Infinity;
      for (const oi of byE[c.e]) {
        if (oi === ci || prv[cands[oi].s] >= 0) continue;
        if (pass === 0 && !isSubstantial(cands[oi].s)) continue;
        rival = Math.min(rival, cost[oi]);
      }
      for (const oi of byS[c.s]) {
        if (oi === ci || nxt[cands[oi].e] >= 0) continue;
        if (pass === 0 && !isSubstantial(cands[oi].e)) continue;
        rival = Math.min(rival, cost[oi]);
      }
      if (rival - cost[ci] < M.margin) continue;
      if (accept(c)) links += 1;
    }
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
