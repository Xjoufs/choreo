// The frozen flow of t1_sealed_runner.run_asset (colour mode): anchors ->
// click labels -> seeded stitching -> run_combo -> consistency cuts -> rerun
// (+ 2026-11-30: split at crowding events and run once more when the first pass has same-number clashes).

import { buildSparseHistograms, calibrate } from "./appearance";
import type { AppearanceContext } from "./appearance";
import { labelAnchor, nearestFramePos } from "./anchors";
import type { AnchorInfo, AnchorPoint, PropagationGate } from "./anchors";
import { CUT_DEFAULTS, consistencyCutsSteps, drain, runComboSteps } from "./combo";
import type { ComboResult, CutCheck, CutParams, CutRecord } from "./combo";
import type { AssignmentOptions } from "./ilp";
import { median } from "./numeric";
import { IDENTITY_DEFAULTS, buildTracklets, prepareFrames } from "./prepare";
import type { IdentityParams, IdentityRawFrame, IdentityVideo } from "./prepare";
import { RECLAIM_DEFAULTS } from "./secondClaim";
import type { ReclaimParams } from "./secondClaim";
import { trackDetections } from "./tracker";
import type { TrackMergeEvent } from "./tracker";
import { chainTrackSet, mapSeeds, stitch } from "./stitch";
import type { SeedSelection, StitchResult, TrackSet } from "./stitch";

export function prepareVideo(
  frames: IdentityRawFrame[],
  imageSize: { width: number; height: number },
  hz = 10,
  params: IdentityParams = IDENTITY_DEFAULTS,
): IdentityVideo {
  const prepared = prepareFrames(frames, params);
  // 主模型（不用颜色）用带运动预测的跟踪器；用颜色时保持冻结设计的逐帧连框。
  const tracked = params.tracker ? trackDetections(prepared, params.tracker) : { ...buildTracklets(prepared, params), mergeEvents: [] };
  const { tracklets, trackletOf, mergeEvents } = tracked;
  const calibration = calibrate(prepared, tracklets, params);
  const heights = new Float64Array(prepared.detectionCount);
  for (let g = 0; g < prepared.detectionCount; g += 1) heights[g] = prepared.bbox[g * 4 + 3] - prepared.bbox[g * 4 + 1];
  const video: IdentityVideo = {
    ...prepared,
    hz,
    imageSize: { width: imageSize.width, height: imageSize.height },
    params,
    tracklets,
    trackletOf,
    calibration,
    medianHeight: heights.length ? median(heights) : 1.0,
    sparse: null,
    mergeEvents,
  };
  video.sparse = buildSparseHistograms(video);
  return video;
}

export interface AnchorClickSet {
  pts: number;
  points: AnchorPoint[];
}

/**
 * Clicks -> per-anchor labels on the prepared boxes (anchors in ascending time).
 * Points whose dancer is not an integer in 1..K are ignored.
 */
export function resolveAnchors(video: IdentityVideo, clicks: AnchorClickSet[], K: number): AnchorInfo[] {
  return clicks
    .slice()
    .sort((a, b) => a.pts - b.pts)
    .map((click) => {
      const pos = nearestFramePos(video, click.pts);
      const points = click.points.filter((p) => Number.isInteger(p.dancer) && p.dancer >= 1 && p.dancer <= K);
      const { labels, counts } = labelAnchor(video, pos, points);
      return { time: pos >= 0 ? video.pts[pos] : click.pts, pos, labels, counts };
    });
}

export interface FrozenOptions {
  reclaim?: ReclaimParams;
  cut?: CutParams;
  gate?: PropagationGate;
  ilp?: AssignmentOptions;
  keepProblems?: boolean;
  /**
   * 第一遍出现同号重叠（stopped）或前后点名矛盾（conflict）时，把涉事轨迹在并框事件点切开再跑一遍（默认开）。
   * false = 只跑一遍（与 2026-11-30 之前相同）。没有并框事件（保守 / 颜色模式）时本来就只跑一遍。
   */
  splitOnConflict?: boolean;
}

export interface FrozenResult {
  numbers: number[];
  anchors: AnchorInfo[];
  selections: SeedSelection[];
  seeds: Map<number, number>;
  missingDancers: number[];
  stitch: StitchResult;
  chainSet: TrackSet;
  base: ComboResult;
  cuts: CutRecord[];
  cutSkipped: number[];
  cutChecked: CutCheck[];
  finalSet: TrackSet;
  final: ComboResult;
  /** 这次结果用的轨迹（切开重跑时是切开后的，否则就是 video.tracklets） */
  tracklets: Int32Array[];
  trackletOf: Int32Array;
  /** 跟踪器记下的并框事件（tracks 指 video.tracklets；用 dets 对回检测，切开后仍然有效） */
  mergeEvents: TrackMergeEvent[];
  /** 第一遍出了矛盾、被拿来切开重跑的并框事件；没有切开时为空 */
  splitEvents: TrackMergeEvent[];
  /** 跑了几遍（1 或 2） */
  passes: number;
}

export function runFrozen(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClickSet[],
  options: FrozenOptions = {},
): FrozenResult {
  return drain(runFrozenSteps(video, K, clicks, options));
}

type PassResult = Omit<FrozenResult, "tracklets" | "trackletOf" | "mergeEvents" | "splitEvents" | "passes">;

function* runPass(
  video: IdentityVideo,
  tracklets: Int32Array[],
  trackletOf: Int32Array,
  K: number,
  clicks: AnchorClickSet[],
  options: FrozenOptions,
): Generator<void, PassResult, void> {
  const ctx = video as AppearanceContext;
  const numbers: number[] = [];
  for (let d = 1; d <= K; d += 1) numbers.push(d);
  const reclaim = options.reclaim || RECLAIM_DEFAULTS;
  const anchors = resolveAnchors(video, clicks, K);
  // r3s.anchor_selections: the clicked boxes become seeds (per anchor, by dancer)
  const selections: SeedSelection[] = [];
  for (const anchor of anchors) for (const [det, dancer] of anchor.labels) selections.push({ dancer, det });
  const { seeds, missing } = mapSeeds(ctx, trackletOf, selections);
  yield;
  const stitched = stitch(ctx, tracklets, seeds);
  yield;
  const chainSet = chainTrackSet(tracklets, stitched.chains, video.detectionCount);
  const comboOptions = { gate: options.gate, ilp: options.ilp, keepProblems: options.keepProblems };
  const base = yield* runComboSteps(video, chainSet, anchors, numbers, reclaim, video.medianHeight, comboOptions);
  yield;
  const cut = yield* consistencyCutsSteps(video, chainSet, base, numbers, video.medianHeight, options.cut || CUT_DEFAULTS);
  yield;
  const final = cut.cuts.length
    ? yield* runComboSteps(video, cut.trackSet, anchors, numbers, reclaim, video.medianHeight, comboOptions)
    : base;
  return {
    numbers,
    anchors,
    selections,
    seeds,
    missingDancers: missing,
    stitch: stitched,
    chainSet,
    base,
    cuts: cut.cuts,
    cutSkipped: cut.skipped,
    cutChecked: cut.checked,
    finalSet: cut.cuts.length ? cut.trackSet : chainSet,
    final,
  };
}

/**
 * 第一遍里出矛盾的地方（同号重叠被停掉的片段、前后点名给了不同号的片段）经过了哪些并框事件：
 * 片段所在的链在这个点名窗口里经过的事件里，继续存在的那条轨迹（kept）就是可能接错人的地方。
 * 返回要切的事件（去重、按时间）。
 */
export function conflictMergeEvents(pass: PassResult, mergeEvents: TrackMergeEvent[], video: IdentityVideo): TrackMergeEvent[] {
  const { pieces, extents } = pass.final;
  const trackOf = pass.finalSet.trackOf;
  const tol = 1.0 / (2.0 * video.hz);
  const problem: Array<{ track: number; lo: number; hi: number }> = [];
  for (const pid of new Set([...pieces.stoppedPids, ...pieces.conflictPids])) {
    if (!extents.has(pid)) continue;
    const w = pieces.windows[pieces.pidWindow[pid]];
    problem.push({ track: pieces.pidTrack[pid], lo: w.lo - tol, hi: w.hi + tol });
  }
  if (!problem.length) return [];
  const out: TrackMergeEvent[] = [];
  for (const e of mergeEvents) {
    const hit = problem.some((p) => e.time >= p.lo && e.time <= p.hi &&
      e.kept.some((_, i) => {
        const det = e.dets[e.lost.length + i];
        return det >= 0 && trackOf[det] === p.track;
      }));
    if (hit) out.push(e);
  }
  return out;
}

/** 把事件里继续存在的轨迹在事件那一帧切开（那一帧起是新轨迹），返回新的轨迹划分（按第一条检测排序）。 */
export function splitTrackletsAt(
  video: IdentityVideo,
  tracklets: Int32Array[],
  events: TrackMergeEvent[],
): { tracklets: Int32Array[]; trackletOf: Int32Array } {
  const cutsOf = new Map<number, number[]>();
  for (const e of events) {
    for (let i = 0; i < e.kept.length; i += 1) {
      const det = e.dets[e.lost.length + i];
      if (det < 0) continue;
      const t = video.trackletOf[det];
      if (t < 0) continue;
      const list = cutsOf.get(t);
      if (list) list.push(e.pos);
      else cutsOf.set(t, [e.pos]);
    }
  }
  const parts: Int32Array[] = [];
  tracklets.forEach((refs, t) => {
    const cuts = cutsOf.get(t);
    if (!cuts) {
      parts.push(refs);
      return;
    }
    const sorted = Array.from(new Set(cuts)).sort((a, b) => a - b);
    let current: number[] = [];
    let k = 0;
    for (let i = 0; i < refs.length; i += 1) {
      const pos = video.detPos[refs[i]];
      while (k < sorted.length && pos >= sorted[k]) {
        if (current.length) parts.push(Int32Array.from(current));
        current = [];
        k += 1;
      }
      current.push(refs[i]);
    }
    if (current.length) parts.push(Int32Array.from(current));
  });
  parts.sort((a, b) => a[0] - b[0]);
  const trackletOf = new Int32Array(video.detectionCount).fill(-1);
  parts.forEach((refs, id) => {
    for (let i = 0; i < refs.length; i += 1) trackletOf[refs[i]] = id;
  });
  return { tracklets: parts, trackletOf };
}

/**
 * runFrozen 的分步版本：计算完全相同，在大步骤之间 yield（见 runComboSteps）。
 * 2026-11-30 修串号第 5 步：第一遍出现同号重叠（stopped）或前后点名矛盾（conflict）时，只把涉事轨迹在它们的
 * 并框事件点切开，再跑一遍；第二遍不再切（最多两遍）。不出矛盾时只跑一遍。
 */
export function* runFrozenSteps(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClickSet[],
  options: FrozenOptions = {},
): Generator<void, FrozenResult, void> {
  const mergeEvents = video.mergeEvents ?? [];
  const first = yield* runPass(video, video.tracklets, video.trackletOf, K, clicks, options);
  const splitEvents = options.splitOnConflict === false || !mergeEvents.length
    ? []
    : conflictMergeEvents(first, mergeEvents, video);
  if (!splitEvents.length) {
    return { ...first, tracklets: video.tracklets, trackletOf: video.trackletOf, mergeEvents, splitEvents, passes: 1 };
  }
  yield;
  const split = splitTrackletsAt(video, video.tracklets, splitEvents);
  const second = yield* runPass(video, split.tracklets, split.trackletOf, K, clicks, options);
  return { ...second, tracklets: split.tracklets, trackletOf: split.trackletOf, mergeEvents, splitEvents, passes: 2 };
}
