// Fixed-camera dancer identity ("frozen design", colour mode, grid
// colour-t60-ax-l60): pure-TS port of the research pipeline, verified against
// reference fixtures by tests/identityPort.test.ts.
//
// Flow: prepareIdentityVideo -> selectAnchorTimes -> (user clicks every dancer
// at each anchor) -> runIdentity. No React / RN / Node imports.

import { gridPts, nearestFramePos, selectAnchorTimesFrom } from "./anchors";
import { clothingSeparability, precheckProxies } from "./precheck";
import { prepareVideo, runFrozen, runFrozenSteps } from "./pipeline";
import type { FrozenResult } from "./pipeline";
import type { AssignmentOptions } from "./ilp";
import type { IdentityRawFrame, IdentityVideo } from "./prepare";

export { HIST_BINS, HIST_REGIONS, IDENTITY_DEFAULTS } from "./prepare";
export type { IdentityCalibration, IdentityParams, IdentityRawDetection, IdentityRawFrame, IdentityVideo } from "./prepare";
export { PRECHECK_MIN_PAIRS } from "./precheck";
export { RECLAIM_DEFAULTS } from "./secondClaim";
export { CUT_DEFAULTS } from "./combo";
export { ANCHOR_COUNT, ANCHOR_MIN_GAP_S } from "./anchors";
export type { FrozenResult } from "./pipeline";

/** Prepare detections (score >= 0.3, NMS 0.7), build tracklets and calibrate colour similarity. */
export function prepareIdentityVideo(
  frames: IdentityRawFrame[],
  imageSize: { width: number; height: number },
  options?: { hz?: number },
): IdentityVideo {
  return prepareVideo(frames, imageSize, options?.hz ?? 10);
}

/** 5 s candidate grid (sparse_annotate.grid_pts) from the first frame's pts to the last frame's pts. */
export function anchorCandidateTimes(video: IdentityVideo): number[] {
  if (!video.frameCount) return [];
  return gridPts(video.pts[0], video.pts[video.frameCount - 1]);
}

/** Up to `count` (default 3) anchor times, at least 20 s apart, where the boxes look cleanest. */
export function selectAnchorTimes(video: IdentityVideo, K: number, candidates?: number[], count?: number): number[] {
  return selectAnchorTimesFrom(video, K, candidates ?? anchorCandidateTimes(video), count);
}

export interface AnchorBoxes {
  pts: number;
  pos: number;
  boxes: { det: number /* raw detection index */; bbox: [number, number, number, number] }[];
}

/** Boxes of the prepared frame nearest to `pts` (within 1 / (2 hz), frames without boxes are skipped). */
export function anchorBoxesAt(video: IdentityVideo, pts: number): AnchorBoxes | null {
  const pos = nearestFramePos(video, pts);
  if (pos < 0) return null;
  const boxes: AnchorBoxes["boxes"] = [];
  for (let g = video.frameStart[pos]; g < video.frameStart[pos + 1]; g += 1) {
    boxes.push({
      det: video.detRawIndex[g],
      bbox: [video.bbox[g * 4], video.bbox[g * 4 + 1], video.bbox[g * 4 + 2], video.bbox[g * 4 + 3]],
    });
  }
  return { pts: video.pts[pos], pos, boxes };
}

export interface AnchorClicks {
  pts: number;
  /** x, y normalised 0..1 */
  points: { dancer: number; x: number; y: number }[];
}

export interface IdentityLabel {
  pos: number;
  /** raw detection index in that frame */
  det: number;
  dancer: number;
  source: "hard" | "appearance" | "rule1" | "rule2" | "rule3";
}

export interface IdentityResult {
  labels: IdentityLabel[];
  /** pts of the frame used for each click set (ascending) */
  anchorFrameTimes: number[];
  /** per click set: clicks that landed in exactly one box not shared with another click */
  usableClicks: number[];
  cuts: number;
  stats: Record<string, number>;
  debug?: unknown;
}

export interface RunIdentityOptions {
  debug?: boolean;
  /** branch-and-bound node budget of the assignment solver */
  ilp?: AssignmentOptions;
}

/** Run the frozen pipeline; dancers are numbered 1..K and `clicks[].points[].dancer` uses the same numbers. */
/**
 * runIdentity 的异步版本：结果完全相同，但每个大步骤之间调用一次 pause()，把线程让给界面；
 * pause 之后 isCurrent() 为 false（用户取消了、换了视频）时停下并返回 null。
 * 身份推断在手机上要十几秒，同步跑会让界面整段没有反应。
 */
export async function runIdentityAsync(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClicks[],
  control: { pause: () => Promise<void>; isCurrent?: () => boolean; onStep?: (done: number) => void },
  options?: RunIdentityOptions,
): Promise<IdentityResult | null> {
  const steps = runFrozenSteps(video, K, clicks, { ilp: options?.ilp });
  let done = 0;
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return toIdentityResult(video, step.value, options?.debug === true);
    done += 1;
    control.onStep?.(done);
    await control.pause();
    if (control.isCurrent && !control.isCurrent()) return null;
  }
}

export function runIdentity(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClicks[],
  options?: RunIdentityOptions,
): IdentityResult {
  const result = runFrozen(video, K, clicks, { ilp: options?.ilp });
  return toIdentityResult(video, result, options?.debug === true);
}

export function toIdentityResult(video: IdentityVideo, result: FrozenResult, debug = false): IdentityResult {
  const { final } = result;
  const labels: IdentityLabel[] = [];
  const bySource: Record<string, number> = { hard: 0, appearance: 0, rule1: 0, rule2: 0, rule3: 0 };
  for (let g = 0; g < video.detectionCount; g += 1) {
    const pid = final.pieces.pidOfDet[g];
    const dancer = pid >= 0 ? final.labels.get(pid) : undefined;
    if (dancer === undefined) continue;
    const raw = final.source.get(pid);
    // "propagation" cannot occur with the frozen NO_CONT gate (every propagated label has hop 0)
    const source = (raw === "propagation" ? "hard" : raw) as IdentityLabel["source"];
    bySource[source] += 1;
    labels.push({ pos: video.detPos[g], det: video.detRawIndex[g], dancer, source });
  }
  const runs = result.final === result.base ? [result.base] : [result.base, result.final];
  let ilpNodes = 0;
  let ilpFallback = 0;
  let ilpVariables = 0;
  let ilpLargestComponent = 0;
  for (const run of runs) {
    for (const s of run.ilp) {
      ilpNodes += s.nodes;
      if (s.fallback) ilpFallback += 1;
      ilpVariables = Math.max(ilpVariables, s.variables);
      ilpLargestComponent = Math.max(ilpLargestComponent, s.largestComponent);
    }
  }
  const stats: Record<string, number> = {
    frames: video.frameCount,
    detections: video.detectionCount,
    tracklets: video.tracklets.length,
    chains: result.chainSet.tracks.length,
    seededTracklets: result.seeds.size,
    stitchCandidates: result.stitch.candidates,
    appearanceLinks: result.stitch.appearanceLinks,
    motionLinks: result.stitch.motionLinks,
    pieces: final.extents.size,
    candidates: final.candIds.length,
    conflicts: final.conflicts.size,
    cuts: result.cuts.length,
    cutChecksSkipped: result.cutSkipped.length,
    ilpVariables,
    ilpNodes,
    ilpLargestComponent,
    ilpFallback,
    labelledDetections: labels.length,
    labelledHard: bySource.hard,
    labelledAppearance: bySource.appearance,
    labelledRule1: bySource.rule1,
    labelledRule2: bySource.rule2,
    labelledRule3: bySource.rule3,
    calibrationPos: video.calibration.pos,
    calibrationNeg: video.calibration.neg,
    calibrationFallback: video.calibration.source === "fallback" ? 1 : 0,
  };
  return {
    labels,
    anchorFrameTimes: result.anchors.map((a) => a.time),
    usableClicks: result.anchors.map((a) => a.counts.usable),
    cuts: result.cuts.length,
    stats,
    debug: debug ? result : undefined,
  };
}

export interface IdentityPrecheck {
  /** share of boxes whose centre lies inside another box, mean over frames with boxes */
  C: number;
  /** mean of max(0, K - boxes) / K over all frames */
  U: number;
  /** mean of max(0, boxes - K) / K over all frames */
  X: number;
  /**
   * clothing separability (10th percentile of leave-one-anchor-out margins); null without
   * clicks or without any comparable pair. Treat as "not computable" when
   * comparablePairs < PRECHECK_MIN_PAIRS.
   */
  S: number | null;
  comparablePairs: number;
}

export function identityPrecheck(video: IdentityVideo, K: number, clicks?: AnchorClicks[]): IdentityPrecheck {
  const proxies = precheckProxies(video, K);
  if (!clicks || !clicks.length) return { ...proxies, S: null, comparablePairs: 0 };
  const { S, margins } = clothingSeparability(video, K, clicks);
  return { ...proxies, S, comparablePairs: margins.length };
}
