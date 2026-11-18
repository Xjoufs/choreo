// The frozen flow of t1_sealed_runner.run_asset (colour mode): anchors ->
// click labels -> seeded stitching -> run_combo -> consistency cuts -> rerun.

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
  const { tracklets, trackletOf } = params.tracker ? trackDetections(prepared, params.tracker) : buildTracklets(prepared, params);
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
}

export function runFrozen(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClickSet[],
  options: FrozenOptions = {},
): FrozenResult {
  return drain(runFrozenSteps(video, K, clicks, options));
}

/** runFrozen 的分步版本：计算完全相同，在大步骤之间 yield（见 runComboSteps）。 */
export function* runFrozenSteps(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClickSet[],
  options: FrozenOptions = {},
): Generator<void, FrozenResult, void> {
  const ctx = video as AppearanceContext;
  const numbers: number[] = [];
  for (let d = 1; d <= K; d += 1) numbers.push(d);
  const reclaim = options.reclaim || RECLAIM_DEFAULTS;
  const anchors = resolveAnchors(video, clicks, K);
  // r3s.anchor_selections: the clicked boxes become seeds (per anchor, by dancer)
  const selections: SeedSelection[] = [];
  for (const anchor of anchors) for (const [det, dancer] of anchor.labels) selections.push({ dancer, det });
  const { seeds, missing } = mapSeeds(ctx, video.trackletOf, selections);
  yield;
  const stitched = stitch(ctx, video.tracklets, seeds);
  yield;
  const chainSet = chainTrackSet(video.tracklets, stitched.chains, video.detectionCount);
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
