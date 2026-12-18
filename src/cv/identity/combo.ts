// The frozen combination: ports of t1_anchor_combo.py `seed_refs`,
// `exclusion_mask`, `masked_solve`, `combine`, `run_combo` (variant r3-on) and
// t1_anchor_combo_r3.py `trigger_runs`, `cut_times`, `apply_cuts`,
// `windows_for`, `leave_out_galleries`, `variant1` (truth-based reporting left out).

import { makeSamples, zScore } from "./appearance";
import type { AppearanceContext } from "./appearance";
import { NO_CONT, SLACK, propagatePieces } from "./anchors";
import type { AnchorInfo, Pieces, PropagationGate } from "./anchors";
import { solveAssignment } from "./ilp";
import type { AssignmentOptions, AssignmentProblem } from "./ilp";
import { bisectRight, round6 } from "./numeric";
import type { IdentityVideo } from "./prepare";
import { secondClaim } from "./secondClaim";
import type { ClaimChain, ClaimRecord, ReclaimParams } from "./secondClaim";
import type { TrackSet } from "./stitch";

export type LabelSource = "hard" | "propagation" | "appearance" | "rule1" | "rule2" | "rule3";

export interface PieceExtent {
  start: number;
  end: number;
  firstDet: number;
  lastDet: number;
}

export interface IlpStats {
  variables: number;
  constraintChains: number;
  nodes: number;
  fallback: boolean;
  components: number;
  largestComponent: number;
  objective: number;
}

export interface ComboResult {
  pieces: Pieces;
  /** pieces that own at least one detection */
  extents: Map<number, PieceExtent>;
  pidRefs: Map<number, Int32Array>;
  labeled: Map<number, number>;
  conflicts: Set<number>;
  seeds: Map<number, Int32Array[]>;
  candIds: number[];
  /** [candidate index, number index] pairs, as c * K + k */
  mask: Set<number>;
  /** last-iteration z, row-major candidates x numbers, NaN = none */
  Z: Float64Array;
  /** candidate piece id -> dancer from the appearance assignment */
  candAssignment: Map<number, number>;
  records: ClaimRecord[];
  labels: Map<number, number>;
  source: Map<number, LabelSource>;
  ilp: IlpStats[];
  /** problems of each iteration, kept only when `keepProblems` is set (tests) */
  problems?: { problem: AssignmentProblem; selected: Uint8Array; varCand: number[]; varNumber: number[] }[];
}

export interface ComboOptions {
  gate?: PropagationGate;
  ilp?: AssignmentOptions;
  keepProblems?: boolean;
  /**
   * 禁号（派活单 E 的原子段否决）：链号（trackSet 的下标）→ 这条链不许拿的号。
   * 外观分配（mask）、规则 1（h1Ok）、规则 2 / 3（poolOf）都不许把这些号给这条链的片段。不传 = 原样。
   */
  banned?: Map<number, readonly number[]>;
  rosterSupport?: Int32Array;
}

function concat(lists: Int32Array[]): Int32Array {
  let total = 0;
  for (const l of lists) total += l.length;
  const out = new Int32Array(total);
  let p = 0;
  for (const l of lists) {
    out.set(l, p);
    p += l.length;
  }
  return out;
}

/** t1_identity.merge_samples */
export function mergeSamples(ctx: AppearanceContext, lists: Int32Array[]): Int32Array {
  return makeSamples(ctx, concat(lists), ctx.params.galleryMax);
}

interface CandidateRecord {
  refs: Int32Array;
  length: number;
  samples: Int32Array;
  firstPos: number;
}

interface SolveResult {
  /** candidate index -> number (dancer) */
  assignment: Map<number, number>;
  Z: Float64Array;
  stats: IlpStats;
  problem: AssignmentProblem;
  selected: Uint8Array;
  varCand: number[];
  varNumber: number[];
}

/** t1_anchor_combo.masked_solve (no seeded records on the frozen path, assign_margin = None). */
export function maskedSolve(
  ctx: AppearanceContext,
  recs: CandidateRecord[],
  numbers: number[],
  galleries: (Int32Array | null)[],
  mask: Set<number>,
  coactive: number[][],
  options?: AssignmentOptions,
  previous?: { galleries: (Int32Array | null)[]; Z: Float64Array },
  excludeCompetitors?: (z: Float64Array) => ReadonlySet<number>,
): SolveResult {
  const K = numbers.length;
  const tau = ctx.params.tau;
  const Z = new Float64Array(recs.length * K).fill(Number.NaN);
  const varCand: number[] = [];
  const varNumber: number[] = [];
  const weight: number[] = [];
  // a gallery that did not change since the previous round gives the same z column
  const reuse = galleries.map((g, k) => {
    const old = previous ? previous.galleries[k] : null;
    if (!g || !old || g.length !== old.length) return false;
    for (let i = 0; i < g.length; i += 1) if (g[i] !== old[i]) return false;
    return true;
  });
  for (let c = 0; c < recs.length; c += 1) {
    const rec = recs[c];
    for (let k = 0; k < K; k += 1) {
      const gallery = galleries[k];
      if (!gallery) continue;
      if (reuse[k]) {
        Z[c * K + k] = (previous as { Z: Float64Array }).Z[c * K + k];
        continue;
      }
      const z = zScore(ctx, rec.samples, gallery);
      if (z !== null) Z[c * K + k] = z;
    }
  }
  const competitors = excludeCompetitors?.(Z);
  for (let c = 0; c < recs.length; c += 1) {
    const rec = recs[c];
    for (let k = 0; k < K; k += 1) {
      const z = Z[c * K + k];
      if (mask.has(c * K + k) || competitors?.has(c * K + k) || Number.isNaN(z) || z < tau) continue;
      varCand.push(c);
      varNumber.push(k);
      weight.push(rec.length * (z - tau));
    }
  }
  const problem: AssignmentProblem = {
    chainCount: recs.length,
    varChain: varCand,
    varNumber,
    weight,
    coactive,
    order: recs.map((r) => r.firstPos),
  };
  const solution = solveAssignment(problem, options);
  const assignment = new Map<number, number>();
  for (let v = 0; v < weight.length; v += 1) {
    if (solution.selected[v]) assignment.set(varCand[v], numbers[varNumber[v]]);
  }
  const chainsWithVars = new Set(varCand).size;
  return {
    assignment,
    Z,
    stats: {
      variables: weight.length,
      constraintChains: chainsWithVars,
      nodes: solution.nodes,
      fallback: solution.fallback,
      components: solution.components,
      largestComponent: solution.largestComponent,
      objective: solution.objective,
    },
    problem,
    selected: solution.selected,
    varCand,
    varNumber,
  };
}

/**
 * An appearance-only duplicate cannot outbid another candidate just by
 * lasting longer when that candidate also has a separate path to a click.
 */
export function competingAppearance(
  z: Float64Array, numbers: number[], coactive: number[][], support: number[],
  mask: ReadonlySet<number>, eligible: number,
): Set<number> {
  const out = new Set<number>();
  const K = numbers.length;
  const best = support.map((_, c) => {
    let id = -1;
    let score = eligible;
    for (let k = 0; k < K; k += 1) {
      const value = z[c * K + k];
      if (value > score && !mask.has(c * K + k)) { score = value; id = k; }
    }
    return id;
  });
  for (let c = 0; c < support.length; c += 1) {
    const k = best[c];
    if (k < 0 || support[c] === numbers[k]) continue;
    if (coactive[c].some((other) => best[other] === k && support[other] === numbers[k] &&
      z[other * K + k] >= z[c * K + k] - 0.2)) out.add(c * K + k);
  }
  return out;
}

/** t1_anchor_combo.run_combo, variant r3-on (scoring left out). */
/** 跑完一个分步的计算（不让出线程），返回它的结果。 */
export function drain<T>(steps: Generator<unknown, T, void>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export function runCombo(
  video: IdentityVideo,
  trackSet: TrackSet,
  anchors: AnchorInfo[],
  numbers: number[],
  reclaim: ReclaimParams,
  medianH: number,
  options: ComboOptions = {},
): ComboResult {
  return drain(runComboSteps(video, trackSet, anchors, numbers, reclaim, medianH, options));
}

/**
 * runCombo 的分步版本：计算完全相同，只是在几个大步骤之间 yield，
 * 让调用方有机会把线程让给界面（转圈、响应取消）。结果与 runCombo 逐位一致。
 */
export function* runComboSteps(
  video: IdentityVideo,
  trackSet: TrackSet,
  anchors: AnchorInfo[],
  numbers: number[],
  reclaim: ReclaimParams,
  medianH: number,
  options: ComboOptions = {},
): Generator<void, ComboResult, void> {
  const ctx = video as AppearanceContext;
  const P = video.params;
  const K = numbers.length;
  const { pts, detPos, bbox } = video;
  const pieces = propagatePieces(video, trackSet, anchors, options.gate || NO_CONT, medianH, numbers);
  yield;

  // piece_rows -> extents / refs of every piece that owns detections
  const counts = new Int32Array(pieces.pieceCount);
  for (let g = 0; g < video.detectionCount; g += 1) if (pieces.pidOfDet[g] >= 0) counts[pieces.pidOfDet[g]] += 1;
  const refsOf: (Int32Array | null)[] = [];
  for (let pid = 0; pid < pieces.pieceCount; pid += 1) refsOf.push(counts[pid] ? new Int32Array(counts[pid]) : null);
  counts.fill(0);
  for (let g = 0; g < video.detectionCount; g += 1) {
    const pid = pieces.pidOfDet[g];
    if (pid >= 0) {
      (refsOf[pid] as Int32Array)[counts[pid]] = g;
      counts[pid] += 1;
    }
  }
  const extents = new Map<number, PieceExtent>();
  const pidRefs = new Map<number, Int32Array>();
  for (let pid = 0; pid < pieces.pieceCount; pid += 1) {
    const refs = refsOf[pid];
    if (!refs) continue;
    pidRefs.set(pid, refs);
    extents.set(pid, {
      start: pts[detPos[refs[0]]],
      end: pts[detPos[refs[refs.length - 1]]],
      firstDet: refs[0],
      lastDet: refs[refs.length - 1],
    });
  }
  const labeled = new Map<number, number>();
  for (let pid = 0; pid < pieces.pieceCount; pid += 1) {
    if (pieces.pidLabel.has(pid) && extents.has(pid)) labeled.set(pid, pieces.pidLabel.get(pid) as number);
  }
  const conflicts = new Set<number>();
  pieces.conflictPids.forEach((p) => {
    if (extents.has(p)) conflicts.add(p);
  });
  // seed_refs: hard-anchor pieces (hop 0, not in conflict) per dancer, in piece order
  const seeds = new Map<number, Int32Array[]>();
  for (const [pid, d] of labeled) {
    if (pieces.pidHop.get(pid) !== 0 || conflicts.has(pid)) continue;
    const list = seeds.get(d);
    if (list) list.push(pidRefs.get(pid) as Int32Array);
    else seeds.set(d, [pidRefs.get(pid) as Int32Array]);
  }
  const candIds: number[] = [];
  for (let pid = 0; pid < pieces.pieceCount; pid += 1) {
    if (extents.has(pid) && !labeled.has(pid) && !conflicts.has(pid)) candIds.push(pid);
  }
  const recs: CandidateRecord[] = candIds.map((pid) => {
    const refs = pidRefs.get(pid) as Int32Array;
    return { refs, length: refs.length, samples: makeSamples(ctx, refs, P.sampleMax), firstPos: detPos[refs[0]] };
  });
  // exclusion_mask
  const mask = new Set<number>();
  const numberIndex = new Map<number, number>();
  numbers.forEach((d, k) => numberIndex.set(d, k));
  for (let c = 0; c < candIds.length; c += 1) {
    const ce = extents.get(candIds[c]) as PieceExtent;
    for (const [lp, d] of labeled) {
      const le = extents.get(lp) as PieceExtent;
      if (Math.max(0.0, Math.min(ce.end, le.end) - Math.max(ce.start, le.start)) > SLACK + 1e-9) {
        mask.add(c * K + (numberIndex.get(d) as number));
      }
    }
  }
  // 禁号：被否决的链的候选片段不许由外观分配拿回被否决的号
  if (options.banned) {
    for (let c = 0; c < candIds.length; c += 1) {
      const list = options.banned.get(pieces.pidTrack[candIds[c]]);
      if (!list) continue;
      for (const d of list) {
        const k = numberIndex.get(d);
        if (k !== undefined) mask.add(c * K + k);
      }
    }
  }
  // candidates co-active in a frame
  const candOfPid = new Int32Array(pieces.pieceCount).fill(-1);
  candIds.forEach((pid, c) => {
    candOfPid[pid] = c;
  });
  const coSets: Set<number>[] = candIds.map(() => new Set<number>());
  for (let pos = 0; pos < video.frameCount; pos += 1) {
    const lo = video.frameStart[pos];
    const hi = video.frameStart[pos + 1];
    for (let g = lo; g < hi; g += 1) {
      const a = pieces.pidOfDet[g] >= 0 ? candOfPid[pieces.pidOfDet[g]] : -1;
      if (a < 0) continue;
      for (let h = g + 1; h < hi; h += 1) {
        const b = pieces.pidOfDet[h] >= 0 ? candOfPid[pieces.pidOfDet[h]] : -1;
        if (b < 0 || b === a) continue;
        coSets[a].add(b);
        coSets[b].add(a);
      }
    }
  }
  const coactive = coSets.map((s) => Array.from(s).sort((x, y) => x - y));
  const roster = options.rosterSupport;
  const supported = roster ? recs.map(({ refs }) => {
    const votes = new Map<number, number>();
    for (const g of refs) if (roster[g]) votes.set(roster[g], (votes.get(roster[g]) ?? 0) + 1);
    for (const [id, n] of votes) if (n * 2 > refs.length) return id;
    return 0;
  }) : [];
  let competitors = new Set<number>();

  const galleryOf = (extra: Map<number, Int32Array[]> | null): (Int32Array | null)[] =>
    numbers.map((d) => {
      const base = seeds.get(d);
      if (!base || !base.length) return null;
      const more = extra ? extra.get(d) : undefined;
      return mergeSamples(ctx, more ? base.concat(more) : base);
    });
  let galleries = galleryOf(null);
  let previous: { galleries: (Int32Array | null)[]; Z: Float64Array } | undefined;
  let solved: SolveResult | null = null;
  const ilp: IlpStats[] = [];
  const problems: ComboResult["problems"] = options.keepProblems ? [] : undefined;
  for (let it = 0; it < P.iterations; it += 1) {
    yield;
    solved = maskedSolve(ctx, recs, numbers, galleries, mask, coactive, options.ilp, previous,
      roster ? (z) => (competitors = competingAppearance(z, numbers, coactive, supported, mask, Math.max(0.5, P.tau))) : undefined);
    previous = { galleries, Z: solved.Z };
    ilp.push(solved.stats);
    if (problems) {
      problems.push({ problem: solved.problem, selected: solved.selected, varCand: solved.varCand, varNumber: solved.varNumber });
    }
    if (it + 1 === P.iterations) break;
    // self-training: confident assignments join the galleries for the next round
    const extra = new Map<number, Int32Array[]>();
    const Z = solved.Z;
    const order = Array.from(solved.assignment.keys()).sort((a, b) => a - b);
    for (const c of order) {
      const d = solved.assignment.get(c) as number;
      if (recs[c].samples.length < P.selfTrainMinSamples) continue;
      const k = numberIndex.get(d) as number;
      let best = -Infinity;
      for (let o = 0; o < K; o += 1) {
        if (o !== k && !Number.isNaN(Z[c * K + o]) && Z[c * K + o] > best) best = Z[c * K + o];
      }
      if (best === -Infinity || Z[c * K + k] - best >= P.selfTrainMargin) {
        const list = extra.get(d);
        if (list) list.push(recs[c].refs);
        else extra.set(d, [recs[c].refs]);
      }
    }
    galleries = galleryOf(extra);
  }
  const Z = solved ? solved.Z : new Float64Array(0);
  const candAssignment = new Map<number, number>();
  if (solved) {
    Array.from(solved.assignment.keys())
      .sort((a, b) => a - b)
      .forEach((c) => candAssignment.set(candIds[c], (solved as SolveResult).assignment.get(c) as number));
  }

  // combine: hard anchors -> appearance assignment -> second claim
  const labels = new Map<number, number>(labeled);
  const source = new Map<number, LabelSource>();
  for (const pid of labeled.keys()) source.set(pid, pieces.pidHop.get(pid) === 0 ? "hard" : "propagation");
  for (const [pid, d] of candAssignment) {
    if (labels.has(pid) || conflicts.has(pid)) continue;
    labels.set(pid, d);
    source.set(pid, "appearance");
  }
  const chains: ClaimChain[] = [];
  const bannedOf = (pid: number, c: number): readonly number[] | undefined => {
    const banned = options.banned?.get(pieces.pidTrack[pid]);
    if (!competitors.size || c < 0) return banned;
    const both = numbers.filter((_, k) => competitors.has(c * K + k));
    return both.length ? [...(banned ?? []), ...both] : banned;
  };
  for (let pid = 0; pid < pieces.pieceCount; pid += 1) {
    const e = extents.get(pid);
    if (!e || conflicts.has(pid)) continue;
    const c = candOfPid[pid];
    let z: (number | null)[] | null = null;
    if (c >= 0 && solved) {
      z = [];
      for (let k = 0; k < K; k += 1) z.push(Number.isNaN(Z[c * K + k]) ? null : Z[c * K + k]);
    }
    const banned = bannedOf(pid, c);
    chains.push({
      id: pid,
      start: e.start,
      end: e.end,
      dancer: labels.has(pid) ? (labels.get(pid) as number) : null,
      firstBox: bbox.subarray(e.firstDet * 4, e.firstDet * 4 + 4),
      lastBox: bbox.subarray(e.lastDet * 4, e.lastDet * 4 + 4),
      z,
      ...(banned ? { banned } : {}),
    });
  }
  yield;
  const { records } = secondClaim(chains, numbers, reclaim, medianH);
  for (const rec of records) {
    labels.set(rec.chain, rec.number);
    source.set(rec.chain, `rule${rec.ruleNo}` as LabelSource);
  }
  return { pieces, extents, pidRefs, labeled, conflicts, seeds, candIds, mask, Z, candAssignment, records, labels, source, ilp, problems };
}

// ---------- consistency cuts (t1_anchor_combo_r3) ----------

export interface CutParams {
  windowS: number;
  zaMax: number;
  zoMin: number;
  minWindows: number;
  jump: number;
  radius: number;
}
/** t1_anchor_combo_r3: WINDOW_S, ZA_MAX, ZO_MIN, MIN_WINDOWS, JUMP, RADIUS */
export const CUT_DEFAULTS: Readonly<CutParams> = Object.freeze({
  windowS: 2.0,
  zaMax: 0.0,
  zoMin: 0.5,
  minWindows: 2,
  jump: 0.5,
  radius: 1.0,
});

export interface ZWindow {
  start: number;
  end: number;
  zAnchor: number | null;
  zOther: number | null;
}

/** t1_anchor_combo_r3.trigger_runs: [first window, last window] of each triggered run. */
export function triggerRuns(
  windows: ZWindow[],
  anchorTimes: number[] = [],
  zaMax = CUT_DEFAULTS.zaMax,
  zoMin = CUT_DEFAULTS.zoMin,
  minWindows = CUT_DEFAULTS.minWindows,
): [number, number][] {
  const hit = (w: ZWindow): boolean => {
    for (const t of anchorTimes) if (w.start - 1e-9 <= t && t <= w.end + 1e-9) return false;
    return w.zAnchor !== null && w.zOther !== null && w.zAnchor < zaMax && w.zOther >= zoMin - 1e-12;
  };
  const runs: [number, number][] = [];
  let cur: [number, number] | null = null;
  for (let i = 0; i < windows.length; i += 1) {
    if (hit(windows[i])) {
      cur = cur ? [cur[0], i] : [i, i];
    } else {
      if (cur && cur[1] - cur[0] + 1 >= minWindows) runs.push(cur);
      cur = null;
    }
  }
  if (cur && cur[1] - cur[0] + 1 >= minWindows) runs.push(cur);
  return runs;
}

export interface CutRow {
  pts: number;
  /** [x1, y1, x2, y2] */
  bbox: ArrayLike<number>;
}

/** t1_anchor_combo_r3.cut_times. `rows` must be sorted by pts. */
export function cutTimes(
  runs: [number, number][],
  windows: ZWindow[],
  anchorTime: number | null,
  rows: CutRow[],
  medianH: number,
  jump = CUT_DEFAULTS.jump,
  radius = CUT_DEFAULTS.radius,
): number[] {
  if (!rows.length) return [];
  const endOf = (j: number): number => (j + 1 < windows.length ? windows[j + 1].start : windows[j].end);
  const adjust = (b: number): number => {
    let best = 0.0;
    let at: number | null = null;
    for (let i = 1; i < rows.length; i += 1) {
      const a = rows[i - 1];
      const c = rows[i];
      if (b - radius - 1e-9 <= c.pts && c.pts <= b + radius + 1e-9) {
        const dx = (a.bbox[0] + a.bbox[2]) / 2.0 - (c.bbox[0] + c.bbox[2]) / 2.0;
        const dy = a.bbox[3] - c.bbox[3];
        const v = Math.sqrt(dx * dx + dy * dy) / Math.max(medianH, 1e-6);
        if (v > best + 1e-12) {
          best = v;
          at = c.pts;
        }
      }
    }
    return at !== null && best > jump + 1e-12 ? at : b;
  };
  const out: number[] = [];
  for (const [i, j] of runs) {
    let bounds: number[];
    if (anchorTime === null) bounds = [windows[i].start, endOf(j)];
    else if (windows[i].start >= anchorTime) bounds = [windows[i].start];
    else bounds = [endOf(j)];
    for (const b of bounds) out.push(adjust(b));
  }
  const first = rows[0].pts;
  const last = rows[rows.length - 1].pts;
  const kept = new Set<number>();
  for (const c of out) if (first + 1e-9 < c && c <= last + 1e-9) kept.add(round6(c));
  return Array.from(kept).sort((a, b) => a - b);
}

/**
 * t1_anchor_combo_r3.apply_cuts on one track given as row times: returns the
 * segment index of every row (the row at a cut belongs to the later segment)
 * and which segment keeps the original id.
 */
export function cutSegments(
  rowPts: ArrayLike<number>,
  cuts: number[],
  keepTime: number | null,
): { segmentOf: Int32Array; keep: number } {
  const sorted = cuts.slice().sort((a, b) => a - b);
  const segOf = (t: number): number => bisectRight(sorted, t + 1e-9);
  const segmentOf = new Int32Array(rowPts.length);
  for (let i = 0; i < rowPts.length; i += 1) segmentOf[i] = segOf(rowPts[i]);
  return { segmentOf, keep: keepTime !== null ? segOf(keepTime) : 0 };
}

/** apply_cuts on a TrackSet: non-kept, non-empty segments get new ids in time order. */
export function applyCuts(
  video: IdentityVideo,
  trackSet: TrackSet,
  track: number,
  cuts: number[],
  keepTime: number | null,
): { trackSet: TrackSet; newIds: number[] } {
  const rows = trackSet.tracks[track];
  const rowPts = Float64Array.from(rows, (g) => video.pts[video.detPos[g]]);
  const { segmentOf, keep } = cutSegments(rowPts, cuts, keepTime);
  const groups = new Map<number, number[]>();
  for (let i = 0; i < rows.length; i += 1) {
    const list = groups.get(segmentOf[i]);
    if (list) list.push(rows[i]);
    else groups.set(segmentOf[i], [rows[i]]);
  }
  const tracks = trackSet.tracks.slice();
  const trackOf = trackSet.trackOf.slice();
  const newIds: number[] = [];
  let kept: number[] = [];
  for (const s of Array.from(groups.keys()).sort((a, b) => a - b)) {
    const list = groups.get(s) as number[];
    if (s === keep) {
      kept = list;
    } else {
      const id = tracks.length;
      newIds.push(id);
      tracks.push(Int32Array.from(list));
      for (const g of list) trackOf[g] = id;
    }
  }
  tracks[track] = Int32Array.from(kept);
  return { trackSet: { tracks, trackOf }, newIds };
}

export interface ChainZWindow extends ZWindow {
  bestOther: number | null;
}

/** t1_anchor_combo_r3.windows_for: z of consecutive non-overlapping windows along a chain. */
export function windowsFor(
  ctx: AppearanceContext,
  rows: Int32Array,
  galleries: (Int32Array | null)[],
  numbers: number[],
  refDancer: number,
  windowS = CUT_DEFAULTS.windowS,
): ChainZWindow[] {
  if (!rows.length) return [];
  const { pts, detPos } = ctx;
  const t0 = pts[detPos[rows[0]]];
  const last = pts[detPos[rows[rows.length - 1]]];
  const out: ChainZWindow[] = [];
  for (let k = 0; t0 + k * windowS <= last + 1e-9; k += 1) {
    const lo = t0 + k * windowS;
    const hi = t0 + (k + 1) * windowS;
    const refs: number[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const p = pts[detPos[rows[i]]];
      if (lo - 1e-9 <= p && p < hi - 1e-9) refs.push(rows[i]);
    }
    const samples = makeSamples(ctx, refs, ctx.params.sampleMax);
    let zAnchor: number | null = null;
    let zOther: number | null = null;
    let bestOther: number | null = null;
    numbers.forEach((d, idx) => {
      const z = galleries[idx] ? zScore(ctx, samples, galleries[idx]) : null;
      if (d === refDancer) zAnchor = z;
      else if (z !== null && (zOther === null || z > zOther || (z === zOther && d > (bestOther as number)))) {
        zOther = z;
        bestOther = d;
      }
    });
    out.push({ start: lo, end: Math.min(hi, last), zAnchor, zOther, bestOther });
  }
  return out;
}

export interface CutRecord {
  chain: number;
  label: number;
  anchorS: number;
  cutS: number;
  side: "before" | "after";
  newTracks: number[];
}

export interface CutCheck {
  chain: number;
  anchorS: number;
  label: number;
  windows: ChainZWindow[];
  runs: [number, number][];
  cuts: number[];
}

/**
 * t1_anchor_combo_r3.variant1: for every anchored chain, compare 2 s windows
 * with galleries built from the other anchors and cut where the chain stops
 * looking like its own number while looking like somebody else's.
 */
export function consistencyCuts(
  video: IdentityVideo,
  trackSet: TrackSet,
  base: ComboResult,
  numbers: number[],
  medianH: number,
  params: CutParams = CUT_DEFAULTS,
): { trackSet: TrackSet; cuts: CutRecord[]; skipped: number[]; checked: CutCheck[] } {
  return drain(consistencyCutsSteps(video, trackSet, base, numbers, medianH, params));
}

/** consistencyCuts 的分步版本：计算完全相同，每检查一条轨迹 yield 一次。 */
export function* consistencyCutsSteps(
  video: IdentityVideo,
  trackSet: TrackSet,
  base: ComboResult,
  numbers: number[],
  medianH: number,
  params: CutParams = CUT_DEFAULTS,
): Generator<void, { trackSet: TrackSet; cuts: CutRecord[]; skipped: number[]; checked: CutCheck[] }, void> {
  const ctx = video as AppearanceContext;
  const { pieces, seeds } = base;
  const anchored = new Map<number, [number, number]>();
  pieces.anchorLabels.forEach((labels, i) => {
    for (const [t, d] of labels) if (!anchored.has(t)) anchored.set(t, [pieces.anchorTimes[i], d]);
  });
  let current = trackSet;
  const cuts: CutRecord[] = [];
  const skipped: number[] = [];
  const checked: CutCheck[] = [];
  const original = trackSet.tracks;
  for (const t of Array.from(anchored.keys()).sort((a, b) => a - b)) {
    yield;
    const [at, d] = anchored.get(t) as [number, number];
    const mine = original[t];
    const own = trackSet.trackOf;
    // leave_out_galleries: seed samples of every number without this chain's own detections
    const galleries = numbers.map((e) => {
      const lists: Int32Array[] = [];
      for (const refs of seeds.get(e) || []) {
        const rest = refs.filter((g) => own[g] !== t);
        if (rest.length) lists.push(rest);
      }
      return lists.length ? mergeSamples(ctx, lists) : null;
    });
    if (!galleries[numbers.indexOf(d)]) {
      skipped.push(t);
      continue;
    }
    const wins = windowsFor(ctx, mine, galleries, numbers, d, params.windowS);
    const runs = triggerRuns(wins, [at], params.zaMax, params.zoMin, params.minWindows);
    const rows: CutRow[] = Array.from(mine, (g) => ({
      pts: video.pts[video.detPos[g]],
      bbox: video.bbox.subarray(g * 4, g * 4 + 4),
    }));
    const cs = cutTimes(runs, wins, at, rows, medianH, params.jump, params.radius);
    checked.push({ chain: t, anchorS: at, label: d, windows: wins, runs, cuts: cs });
    if (cs.length) {
      const applied = applyCuts(video, current, t, cs, at);
      current = applied.trackSet;
      for (const c of cs) {
        cuts.push({ chain: t, label: d, anchorS: at, cutS: c, side: c > at ? "after" : "before", newTracks: applied.newIds });
      }
    }
  }
  return { trackSet: current, cuts, skipped, checked };
}
