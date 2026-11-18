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
import { IDENTITY_DEFAULTS, mainModelParams } from "./prepare";
import type { IdentityParams, IdentityRawFrame, IdentityVideo, TrackingMode } from "./prepare";

export { DEFAULT_TRACKING_MODE, HIST_BINS, HIST_REGIONS, IDENTITY_DEFAULTS, MAIN_MODEL_DEFAULTS, MAIN_MODEL_MOTION, mainModelParams } from "./prepare";
export type { TrackingMode } from "./prepare";
export type { MotionLinkParams } from "./prepare";
export { TRACKER_DEFAULTS } from "./tracker";
export type { TrackerParams } from "./tracker";
export type { IdentityCalibration, IdentityParams, IdentityRawDetection, IdentityRawFrame, IdentityVideo } from "./prepare";
export { PRECHECK_MIN_PAIRS } from "./precheck";
export { RECLAIM_DEFAULTS } from "./secondClaim";
export { CUT_DEFAULTS } from "./combo";
export { ANCHOR_COUNT, ANCHOR_MIN_GAP_S } from "./anchors";
export type { FrozenResult } from "./pipeline";

/**
 * Prepare detections (score >= 0.3, NMS 0.7), build tracklets and calibrate colour similarity.
 *
 * `colourCues: false` drops every clothing-colour descriptor before preparation, so the rest of
 * the pipeline takes its existing "no descriptor" path: no appearance z-scores, stitching by
 * motion only, no appearance assignment / residual-appearance rule, calibration falls back and
 * the precheck's clothing separability S is not computable. Default true (the frozen design).
 */
export function prepareIdentityVideo(
  frames: IdentityRawFrame[],
  imageSize: { width: number; height: number },
  options?: { hz?: number; colourCues?: boolean; tracking?: TrackingMode; params?: IdentityParams },
): IdentityVideo {
  const mainModel = options?.colourCues === false;
  const input = mainModel ? withoutColour(frames) : frames;
  // 不用颜色时就是主模型，按 tracking 选跟踪方式（见 mainModelParams）；用颜色时保持冻结设计不变。
  const params = options?.params ?? (mainModel ? mainModelParams(options?.tracking) : IDENTITY_DEFAULTS);
  return prepareVideo(input, imageSize, options?.hz ?? 10, params);
}

/** Copy of the frames with every colour descriptor removed (boxes and scores unchanged). */
export function withoutColour(frames: IdentityRawFrame[]): IdentityRawFrame[] {
  return frames.map((frame) => ({
    ...frame,
    detections: frame.detections.map((detection) => ({ ...detection, hist: null, valid: null })),
  }));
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
  /**
   * Colour as a fallback only (the analysis entry's test toggle). `video` is then expected to be
   * prepared with `colourCues: false` (the main model: position / motion only), and this is the
   * same detections prepared with colour. The colour run is used only for detections the main
   * model left without a number, see mergeColourFallback.
   */
  colourFallback?: IdentityVideo;
}

/**
 * Main model first, colour only as a fallback. Every label of `main` is kept as is. A labelled
 * piece of the colour run may only fill detections `main` left unlabelled, and is dropped as a
 * whole when it contradicts the main model anywhere: a detection of the piece that `main` gave a
 * different number, or a frame where `main` already uses the piece's number on another box.
 * Both runs must come from the same detections (same boxes, same order).
 */
export function mergeColourFallback(
  main: IdentityResult,
  colourVideo: IdentityVideo,
  colour: FrozenResult,
): { labels: IdentityLabel[]; added: number; acceptedPieces: number; rejectedPieces: number } {
  const key = (pos: number, det: number) => pos * 65536 + det;
  const mainOf = new Map<number, number>();
  const usedInFrame = new Map<number, Set<number>>();
  for (const label of main.labels) {
    mainOf.set(key(label.pos, label.det), label.dancer);
    let used = usedInFrame.get(label.pos);
    if (!used) usedInFrame.set(label.pos, (used = new Set()));
    used.add(label.dancer);
  }
  const { pieces, labels: pieceLabels } = colour.final;
  const detsOf = new Map<number, number[]>();
  for (let g = 0; g < colourVideo.detectionCount; g += 1) {
    const pid = pieces.pidOfDet[g];
    if (pid < 0 || !pieceLabels.has(pid)) continue;
    const list = detsOf.get(pid);
    if (list) list.push(g);
    else detsOf.set(pid, [g]);
  }
  const added: IdentityLabel[] = [];
  let acceptedPieces = 0;
  let rejectedPieces = 0;
  for (const pid of Array.from(detsOf.keys()).sort((a, b) => a - b)) {
    const dancer = pieceLabels.get(pid) as number;
    const fill: IdentityLabel[] = [];
    let ok = true;
    for (const g of detsOf.get(pid) as number[]) {
      const pos = colourVideo.detPos[g];
      const det = colourVideo.detRawIndex[g];
      const own = mainOf.get(key(pos, det));
      if (own !== undefined) {
        if (own !== dancer) { ok = false; break; }
        continue;
      }
      if (usedInFrame.get(pos)?.has(dancer)) { ok = false; break; }
      fill.push({ pos, det, dancer, source: "appearance" });
    }
    if (!ok) { rejectedPieces += 1; continue; }
    if (fill.length) acceptedPieces += 1;
    added.push(...fill);
  }
  const labels = main.labels.concat(added).sort((a, b) => a.pos - b.pos || a.det - b.det);
  return { labels, added: added.length, acceptedPieces, rejectedPieces };
}

function withColourFallback(main: IdentityResult, colourVideo: IdentityVideo, colour: FrozenResult): IdentityResult {
  const merged = mergeColourFallback(main, colourVideo, colour);
  return {
    ...main,
    labels: merged.labels,
    stats: {
      ...main.stats,
      labelledDetections: merged.labels.length,
      labelledAppearance: merged.added,
      colourFallbackPieces: merged.acceptedPieces,
      colourFallbackRejected: merged.rejectedPieces,
    },
  };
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
  let done = 0;
  const drainAsync = async (target: IdentityVideo): Promise<FrozenResult | null> => {
    const steps = runFrozenSteps(target, K, clicks, { ilp: options?.ilp });
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      done += 1;
      control.onStep?.(done);
      await control.pause();
      if (control.isCurrent && !control.isCurrent()) return null;
    }
  };
  const mainRun = await drainAsync(video);
  if (!mainRun) return null;
  const main = toIdentityResult(video, mainRun, options?.debug === true);
  if (!options?.colourFallback) return main;
  const colourRun = await drainAsync(options.colourFallback);
  if (!colourRun) return null;
  return withColourFallback(main, options.colourFallback, colourRun);
}

export function runIdentity(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClicks[],
  options?: RunIdentityOptions,
): IdentityResult {
  const result = runFrozen(video, K, clicks, { ilp: options?.ilp });
  const main = toIdentityResult(video, result, options?.debug === true);
  if (!options?.colourFallback) return main;
  const colourRun = runFrozen(options.colourFallback, K, clicks, { ilp: options?.ilp });
  return withColourFallback(main, options.colourFallback, colourRun);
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
