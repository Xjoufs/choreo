// Fixed-camera dancer identity ("frozen design", colour mode, grid
// colour-t60-ax-l60): pure-TS port of the research pipeline, verified against
// reference fixtures by tests/identityPort.test.ts.
//
// Flow: prepareIdentityVideo -> selectAnchorTimes -> (user clicks every dancer
// at each anchor) -> runIdentity. No React / RN / Node imports.

import { SLACK, gridPts, nearestFramePos, selectAnchorTimesFrom } from "./anchors";
import { coveredFraction, makeSamples, SHOT_QUALITY, zScore } from "./appearance";
import type { AppearanceContext } from "./appearance";
import { drain, mergeSamples } from "./combo";
import { resolveFeaturePath, runFeaturePathSteps } from "./featurePath";
import type { FeaturePathParams, FeaturePathRun } from "./featurePath";
import { PRECHECK_MIN_PAIRS, clothingSeparability, precheckProxies, separabilityFromAnchors } from "./precheck";
import { eventsWithDancers, inferredMergeTimes } from "./crowding";
import { labelsAcrossShortGaps } from "./shortGaps";
import { adjacentObservations, exclusionClaims } from "./exclusionReview";
import type { MotionEvidence } from "./exclusionReview";
import { reconcileFrameLabels, reviewColourOverrides, unassignedRouteEvidence, type IdentityLabel } from "./frameConflicts";
import { NEIGHBOUR_SECONDS, OCCLUDED_DEPTH_MARGIN } from "./preparedFrames";
import { prepareVideo, runFrozen, runFrozenSteps, unnamedChainIds, unifyVideo } from "./pipeline";
import type { FrozenResult } from "./pipeline";
import type { AssignmentOptions } from "./ilp";
import { IDENTITY_DEFAULTS, iou, mainModelParams } from "./prepare";
import type { AppearanceModeOption, IdentityParams, IdentityRawFrame, IdentityVideo, TrackingMode } from "./prepare";

export { DEFAULT_FUSED_ALPHA, DEFAULT_TRACKING_MODE, IDENTITY_DEFAULTS, MAIN_MODEL_DEFAULTS, MAIN_MODEL_MOTION, mainModelParams } from "./prepare";
export type { AppearanceModeOption, TrackingMode } from "./prepare";
export type { AppearanceMode } from "./preparedFrames";
export type { IdentityLabel } from "./frameConflicts";
export type { MotionLinkParams } from "./prepare";
export { TRACKER_DEFAULTS } from "./tracker";
export type { TrackMergeEvent, TrackerParams } from "./tracker";
export type { IdentityCalibration, IdentityParams, IdentityRawDetection, IdentityRawFrame, IdentityVideo } from "./prepare";
export { PRECHECK_MIN_PAIRS } from "./precheck";
export { RECLAIM_DEFAULTS } from "./secondClaim";
export { CUT_DEFAULTS } from "./combo";
export { ANCHOR_COUNT, ANCHOR_MIN_GAP_S } from "./anchors";
export type { FrozenResult } from "./pipeline";
export { FEATURE_PATH_DEFAULTS } from "./featurePath";
export type { FeaturePathParams } from "./featurePath";
export { SAMPLE_PLAN_DEFAULTS, planAppearanceSamples } from "./samplePlan";
export type { AppearanceSamplePlan, SamplePlanParams } from "./samplePlan";

/**
 * Prepare detections (score >= 0.3, NMS 0.7), build tracklets and calibrate colour similarity.
 *
 * `colourCues: false` drops every clothing-colour descriptor before preparation, so the rest of
 * the pipeline takes its existing "no descriptor" path: no appearance z-scores, stitching by
 * motion only, no appearance assignment / residual-appearance rule, calibration falls back and
 * the precheck's clothing separability S is not computable. Default true (the frozen design).
 *
 * 派活单 D：检测带外观特征向量（IdentityRawDetection.embedding）时，外观自动改用特征余弦（osnet 模式）；
 * `appearance` 可强制 "colour" / "fused"。`colourCues: false` 同时丢掉特征（主模型只看位置和动作）。
 * 不带特征、不传 `appearance` 时与以前完全一样。
 */
export function prepareIdentityVideo(
  frames: IdentityRawFrame[],
  imageSize: { width: number; height: number },
  options?: { hz?: number; colourCues?: boolean; tracking?: TrackingMode; params?: IdentityParams; appearance?: AppearanceModeOption },
): IdentityVideo {
  const mainModel = options?.colourCues === false;
  const input = mainModel ? withoutColour(frames) : frames;
  // 不用颜色时就是主模型，按 tracking 选跟踪方式（见 mainModelParams）；用颜色时保持冻结设计不变。
  let params = options?.params ?? (mainModel ? mainModelParams(options?.tracking) : IDENTITY_DEFAULTS);
  if (options?.appearance && !mainModel) params = { ...params, appearance: options.appearance };
  return prepareVideo(input, imageSize, options?.hz ?? 10, params);
}

/** Copy of the frames with every colour descriptor (and appearance embedding) removed (boxes and scores unchanged). */
export function withoutColour(frames: IdentityRawFrame[]): IdentityRawFrame[] {
  return frames.map((frame) => ({
    ...frame,
    detections: frame.detections.map((detection) => {
      if (detection.embedding === undefined) return { ...detection, hist: null, valid: null };
      const { embedding: _dropped, ...rest } = detection;
      return { ...rest, hist: null, valid: null };
    }),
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

/** 并框事件（编号层）：time 时刻这几个人挤到了一起（dancers 只列认人后有号的人，升序）。 */
export interface MergeEvent {
  time: number;
  dancers?: number[];
  /** 涉及的跟踪轨迹（tracklet 编号，字符串，调试用） */
  tracks: string[];
}

export interface IdentityResult {
  excludedDetections?: Array<{ pos: number; det: number }>;
  routeEvidence?: Array<{ pos: number; det: number; dancer: number }>;
  labels: IdentityLabel[];
  /** 跟踪时记下的并框事件，按时间排序；dancers 按认人结果对上编号 */
  mergeEvents?: MergeEvent[];
  /** 第一遍出现同号矛盾、被切开重跑的并框事件（补点名用：这里值得多点一次） */
  conflictEvents?: MergeEvent[];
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
   *
   * 派活单 E：这份 video 的外观是特征向量（appearanceMode === "osnet"）时改走特征路径（featurePath.ts）：
   * 外观直接跑在 `video` 的跟踪段上一遍解完，不再跑两遍、不调 mergeColourFallback。颜色 / fused 模式不变。
   */
  colourFallback?: IdentityVideo;
  /** 特征路径的开关和门槛（测试和评测工具用；App 不传，用 FEATURE_PATH_DEFAULTS）。 */
  featurePath?: Partial<FeaturePathParams>;
}

export interface ColourCorrectionParams {
  /** 矛盾子段至少要有这么多干净颜色样本才允许切开主模型纠错（与 IDENTITY_DEFAULTS.minSamples 对齐）。 */
  minSamples: number;
  /** 矛盾子段与颜色方锚点库的 z 分下限。 */
  minZ: number;
  /** 矛盾子段对颜色方相对主模型方的 z 分领先余量（zColour - zMain >= minMargin）。 */
  minMargin: number;
  /** 颜色补空片段（非 hard 来源）自身的最低次优余量 z(assigned) - max z(other)，低于此值说明外观更像别人、拒绝补空。 */
  minFallbackMargin: number;
  /**
   * 视频级服装可分度 S 门禁（仅当可比对数 ≥ PRECHECK_MIN_PAIRS 且 S 可算时生效）：
   * S < minSeparabilityForCorrection 时服装整体不可分，禁止颜色切开主模型；
   * 补空余量门槛按视频级混淆幅度 (-S) 连续抬高：min(lowSeparabilityFallbackMarginCap, -S * lowSeparabilityMarginScale)。
   */
  minSeparabilityForCorrection: number;
  /** 低可分度视频（S < 0）上，补空余量门槛随 -S 缩放的比例（与 S 同属 z 分余量量纲）。 */
  lowSeparabilityMarginScale: number;
  /** 低可分度视频上补空余量门槛上限。 */
  lowSeparabilityFallbackMarginCap: number;
}

/**
 * 颜色纠错的保守标定参数（2026-12-15 派活单 A 收紧）：
 * - minSamples = 3、minZ = 0.45、minMargin = 0.50；
 * - minFallbackMargin = -0.05：非 hard 的颜色补空片段（含 appearance、rule1/2/3）同样校验余量，
 *   保留可分视频（如 studio-08 S=0.23）的合理补空，同时挡住明显更像他人的误补；
 * - minSeparabilityForCorrection = 0.05：视频级 S < 0.05 时禁止颜色切开主模型；
 * - lowSeparabilityMarginScale = 0.5、lowSeparabilityFallbackMarginCap = 0.35：
 *   当 S < 0 时按同量纲的混淆幅度 (-S × 0.5) 连续抬高补空余量门槛（如 S=-0.12→0.06 保留大部分可分舞者，
 *   S=-0.35→0.175、S=-0.81→0.35 挡住同款/倒挂错补）。
 */
export const COLOUR_CORRECTION_DEFAULTS: Readonly<ColourCorrectionParams> = Object.freeze({
  minSamples: 3,
  minZ: 0.45,
  minMargin: 0.50,
  minFallbackMargin: -0.05,
  minSeparabilityForCorrection: 0.05,
  lowSeparabilityMarginScale: 0.5,
  lowSeparabilityFallbackMarginCap: 0.35,
});

export interface MergeColourResult {
  labels: IdentityLabel[];
  /** 给主模型原本无编号的检测补上的数量 */
  added: number;
  /** 颜色切开主模型矛盾段后重新分配的检测数量 */
  corrected: number;
  /** 被颜色切开的主模型矛盾子段数 */
  cutMainSegments: number;
  acceptedPieces: number;
  rejectedPieces: number;
}

/**
 * 主模型优先 + 颜色补空与纠错（替代旧版“矛盾就整段丢弃”）：
 * 1. 点名硬约束：用户点中的检测锁定为所点编号，绝不改写。
 * 2. 颜色片段与主模型不矛盾时：照常给主模型漏标的位置补号（受一帧一号约束）。
 * 3. 颜色片段与主模型矛盾时：按主模型编号切出矛盾子段，若颜色库已完成视频级标定、
 *    矛盾子段有足够干净样本且颜色证据显著指向颜色方（zColour >= minZ 且 zColour - zMain >= minMargin），
 *    在矛盾处切开主模型的那一段（保留未矛盾的其余部分），先释放全部通过检验的矛盾子段以支持双方互换解死锁，
 *    再按颜色证据强弱重新分配并补齐该颜色片段的未标检测；全程严格遵守“一帧一个编号只给一个人”与点名硬约束。
 *    证据不足的矛盾片段保持不覆盖主模型。
 */
export function mergeColourFallback(
  main: IdentityResult,
  colourVideo: IdentityVideo,
  colour: FrozenResult,
  params: ColourCorrectionParams = COLOUR_CORRECTION_DEFAULTS,
  motion?: MotionEvidence,
): MergeColourResult {
  const key = (pos: number, det: number) => pos * 65536 + det;
  const ctx = colourVideo as AppearanceContext;

  // 1) 点名硬约束：锚点直接点中的检测锁定
  const anchorLocked = new Map<number, number>();
  for (const anchor of colour.anchors) {
    for (const [g, dancer] of anchor.labels) {
      anchorLocked.set(key(colourVideo.detPos[g], colourVideo.detRawIndex[g]), dancer);
    }
  }

  // 2) 从颜色模型的锚点种子构建每位舞者的颜色参考库，并按视频级服装可分度 S 设门禁
  const galleries = new Map<number, Int32Array>();
  for (const [dancer, lists] of colour.final.seeds) {
    if (lists.length > 0) galleries.set(dancer, mergeSamples(ctx, lists));
  }
  const sep = separabilityFromAnchors(colourVideo, colour.numbers, colour.anchors);
  const lowSeparability = sep.margins.length >= PRECHECK_MIN_PAIRS &&
    sep.S !== null &&
    sep.S < params.minSeparabilityForCorrection;
  const canCorrect = galleries.size >= 2 && !lowSeparability;
  // 若视频级颜色标定因片段过少退回默认标定，抬高余量门槛到至少 1.0（相同服装余量为 0，不会误改）
  const effectiveMinMargin = colourVideo.calibration.source === "video"
    ? params.minMargin
    : Math.max(params.minMargin, 1.0);
  const effectiveFallbackMargin = lowSeparability && sep.S !== null && sep.S < 0
    ? Math.max(
      params.minFallbackMargin,
      Math.min(params.lowSeparabilityFallbackMarginCap, -sep.S * params.lowSeparabilityMarginScale),
    )
    : params.minFallbackMargin;

  // 3) 索引主模型当前结果与颜色帧里的全局检测下标（用于同帧一号矛盾时比较两框颜色）
  const mainOf = new Map<number, IdentityLabel>();
  for (const label of main.labels) {
    mainOf.set(key(label.pos, label.det), label);
  }
  const detGOfKey = new Map<number, number>();
  for (let g = 0; g < colourVideo.detectionCount; g += 1) {
    detGOfKey.set(key(colourVideo.detPos[g], colourVideo.detRawIndex[g]), g);
  }

  const { pieces, labels: pieceLabels } = colour.final;
  const candIndexOfPid = new Map<number, number>();
  colour.final.candIds.forEach((pid, idx) => candIndexOfPid.set(pid, idx));
  const numCount = colour.numbers.length;
  const numberIndexOf = new Map<number, number>();
  colour.numbers.forEach((d, idx) => numberIndexOf.set(d, idx));
  const fallbackPieceMargin = (pid: number, dancer: number, gs: number[]): number | null => {
    const src = colour.final.source.get(pid);
    // 点名直接硬传播（hard / propagation）直接放行；非 hard 来源（appearance / rule1 / rule2 / rule3）一律校验外观余量
    if (src === "hard" || src === "propagation") return null;
    if (src === "appearance") {
      const c = candIndexOfPid.get(pid);
      const k = numberIndexOf.get(dancer);
      if (c !== undefined && k !== undefined && numCount >= 2) {
        const zSelf = colour.final.Z[c * numCount + k];
        if (!Number.isNaN(zSelf)) {
          let bestOther = -Infinity;
          for (let o = 0; o < numCount; o += 1) {
            if (o === k) continue;
            const z = colour.final.Z[c * numCount + o];
            if (!Number.isNaN(z) && z > bestOther) bestOther = z;
          }
          if (Number.isFinite(bestOther)) return zSelf - bestOther;
        }
      }
    }
    // 非 appearance 来源（如颜色支路 rule1/rule2/rule3 或低 S 下的 hard）不再跳过余量检查：直接按该片段样本查各舞者库 z 分
    if (galleries.size < 2) return null;
    const ownGal = galleries.get(dancer);
    if (!ownGal) return null;
    const samples = makeSamples(ctx, gs, colourVideo.params.sampleMax);
    if (samples.length < params.minSamples) return null;
    const zSelf = zScore(ctx, samples, ownGal);
    if (zSelf === null) return null;
    let bestOther = -Infinity;
    for (const [other, gal] of galleries) {
      if (other === dancer) continue;
      const z = zScore(ctx, samples, gal);
      if (z !== null && z > bestOther) bestOther = z;
    }
    return Number.isFinite(bestOther) ? zSelf - bestOther : null;
  };
  const detsOf = new Map<number, number[]>();
  for (let g = 0; g < colourVideo.detectionCount; g += 1) {
    const pid = pieces.pidOfDet[g];
    if (pid < 0 || !pieceLabels.has(pid)) continue;
    const list = detsOf.get(pid);
    if (list) list.push(g);
    else detsOf.set(pid, [g]);
  }

  interface OverrideProposal {
    pid: number;
    dancer: number;
    overrideGs: number[];
    /** 同帧一号冲突中被颜色否决的主模型检测键（需先切掉再分配） */
    evictKeys: number[];
    fillGs: number[];
    strength: number;
    zCol: number;
    subSegments: number;
  }

  const overrideProposals: OverrideProposal[] = [];
  const plainPieces: Array<{ pid: number; dancer: number; gs: number[] }> = [];
  let rejectedPieces = 0;

  for (const pid of Array.from(detsOf.keys()).sort((a, b) => a - b)) {
    const dancer = pieceLabels.get(pid) as number;
    const gs = detsOf.get(pid) as number[];
    const conflictsByMain = new Map<number, number[]>();
    const unlabelled: number[] = [];
    let hasAnchorConflict = false;
    let conflictTotal = 0;

    for (const g of gs) {
      const pos = colourVideo.detPos[g];
      const det = colourVideo.detRawIndex[g];
      const k = key(pos, det);
      const locked = anchorLocked.get(k);
      if (locked !== undefined && locked !== dancer) {
        hasAnchorConflict = true;
        continue;
      }
      const own = mainOf.get(k);
      if (!own) {
        unlabelled.push(g);
      } else if (own.dancer !== dancer) {
        conflictTotal += 1;
        const list = conflictsByMain.get(own.dancer);
        if (list) list.push(g);
        else conflictsByMain.set(own.dancer, [g]);
      }
    }

    if (conflictTotal === 0 && !hasAnchorConflict) {
      plainPieces.push({ pid, dancer, gs });
      continue;
    }

    if (!canCorrect || conflictTotal === 0) {
      rejectedPieces += 1;
      continue;
    }

    const colGallery = galleries.get(dancer) ?? null;
    if (!colGallery) {
      rejectedPieces += 1;
      continue;
    }

    const overrideGs: number[] = [];
    let minMargin = Infinity;
    let minZCol = Infinity;
    let passedGroups = 0;
    let failedGroups = 0;

    for (const [mainDancer, subGs] of conflictsByMain) {
      const mainGallery = galleries.get(mainDancer) ?? null;
      if (!mainGallery) {
        failedGroups += 1;
        continue;
      }
      const samples = makeSamples(ctx, subGs, colourVideo.params.sampleMax);
      if (samples.length < params.minSamples) {
        failedGroups += 1;
        continue;
      }
      const zCol = zScore(ctx, samples, colGallery);
      const zMain = zScore(ctx, samples, mainGallery);
      if (zCol === null || zMain === null) {
        failedGroups += 1;
        continue;
      }
      const margin = zCol - zMain;
      if (zCol >= params.minZ && margin >= effectiveMinMargin) {
        overrideGs.push(...subGs);
        if (margin < minMargin) minMargin = margin;
        if (zCol < minZCol) minZCol = zCol;
        passedGroups += 1;
      } else {
        failedGroups += 1;
      }
    }

    if (passedGroups === 0) {
      rejectedPieces += 1;
      continue;
    }

    overrideProposals.push({
      pid,
      dancer,
      overrideGs,
      evictKeys: [],
      // 仅当整段没有未通过检验的矛盾时才连带补这段的未标检测，避免半真半假段顺手乱补
      fillGs: failedGroups === 0 && !hasAnchorConflict ? unlabelled : [],
      strength: minMargin,
      zCol: minZCol,
      subSegments: passedGroups,
    });
  }

  // 4) 先切开所有通过检验的主模型直接矛盾子段（支持双方互换同时释放、避免一帧一号死锁）
  const working = new Map<number, IdentityLabel>(mainOf);
  // 两个片段争同一号时，切掉一部分弱标签不应把原本够用的对照样本也截短。
  const released = new Map<number, number[]>();
  let cutMainSegments = 0;
  overrideProposals.sort((a, b) => b.strength - a.strength || b.zCol - a.zCol || a.pid - b.pid);
  for (const prop of overrideProposals) {
    let anyCut = false;
    for (const g of prop.overrideGs) {
      const k = key(colourVideo.detPos[g], colourVideo.detRawIndex[g]);
      if (anchorLocked.has(k)) continue;
      const old = working.get(k);
      if (!old) continue;
      if (old.source !== "hard") {
        const seat = key(old.pos, old.dancer);
        const keys = released.get(seat) ?? [];
        keys.push(k);
        released.set(seat, keys);
      }
      working.delete(k);
      anyCut = true;
    }
    if (anyCut) cutMainSegments += prop.subSegments;
  }

  const usedInFrame = new Map<number, Map<number, Set<number>>>();
  const markUsed = (pos: number, dancer: number, detKey: number) => {
    let frameMap = usedInFrame.get(pos);
    if (!frameMap) usedInFrame.set(pos, (frameMap = new Map()));
    let keys = frameMap.get(dancer);
    if (!keys) frameMap.set(dancer, (keys = new Set()));
    keys.add(detKey);
  };
  const unmarkUsed = (pos: number, dancer: number, detKey: number) => {
    const frameMap = usedInFrame.get(pos);
    const keys = frameMap?.get(dancer);
    if (!keys) return;
    keys.delete(detKey);
    if (keys.size === 0) frameMap!.delete(dancer);
  };
  const holdersAt = (pos: number, dancer: number): number[] => {
    const keys = usedInFrame.get(pos)?.get(dancer);
    return keys ? Array.from(keys) : [];
  };
  const isDancerUsed = (pos: number, dancer: number): boolean => (usedInFrame.get(pos)?.get(dancer)?.size ?? 0) > 0;
  for (const [k, label] of working) {
    markUsed(label.pos, label.dancer, k);
  }

  // 4.5) 检验「同帧一号矛盾」：颜色方在帧 pos 把编号 d 给框 g，但主模型把 d 给了同帧另一框 h（如边缘音箱假人或错连轨迹）。
  //      若 h 未被点名锁定，且颜色证据支持 g 并满足下方的原号保护条件，
  //      切开主模型在冲突帧上的 h，让 g 接管编号 d。
  const direct = (label: IdentityLabel | undefined) => label?.source === "hard" && !Number.isFinite(label.mergeTime);
  const directHolder = (k: number) => direct(working.get(k));

  // 同帧两条轨迹互换编号时，两支应在同一对实框上给出相反的配对。
  const swapped = (dancer: number, g: number) => {
    const pos = colourVideo.detPos[g], current = holdersAt(pos, dancer);
    if (current.length !== 1) return false;
    const old = detGOfKey.get(current[0]);
    const other = mainOf.get(key(pos, colourVideo.detRawIndex[g]));
    if (old === undefined || !other || direct(other)) return false;
    return other.dancer !== dancer && pieceLabels.get(pieces.pidOfDet[old]) === other.dancer;
  };

  // 主支中途接错时，冲突段的两头应接回同一个人。只比较紧邻实框，不从空帧或重复号借证据。
  const adjacentTime = (dt: number) => dt > 0 && dt <= 1.5 / colourVideo.hz;
  const followsBothEnds = (dancer: number, gs: number[]): boolean => {
    const { bbox, detPos, params: limits, pts } = colourVideo;
    if (gs.some((g, i) => detPos[g] !== detPos[gs[0]] + i || holdersAt(detPos[g], dancer).length !== 1 ||
      (i > 0 && !adjacentTime(pts[detPos[g]] - pts[detPos[g] - 1])))) return false;
    const follows = (g: number, direction: number) => {
      const pos = detPos[g], next = pos + direction;
      const current = holdersAt(pos, dancer), adjacent = holdersAt(next, dancer);
      if (current.length !== 1 || adjacent.length !== 1 || !directHolder(adjacent[0])) return false;
      const old = detGOfKey.get(current[0]), neighbour = detGOfKey.get(adjacent[0]);
      const dt = (pts[next] - pts[pos]) * direction;
      if (old === undefined || neighbour === undefined || !adjacentTime(dt)) return false;
      const match = iou(bbox, g * 4, bbox, neighbour * 4);
      return match >= limits.linkIou && match - iou(bbox, old * 4, bbox, neighbour * 4) >= limits.linkMarginIou;
    };
    return follows(gs[0], -1) && follows(gs[gs.length - 1], 1);
  };
  const canEvictSameFrameHolders = (piece: { pid: number; dancer: number }, colGs: number[], holderKeys: number[]): boolean => {
    const { pid, dancer } = piece;
    if (!canCorrect || colGs.length === 0 || holderKeys.length === 0) return false;
    if (holderKeys.some((hk) => anchorLocked.has(hk))) return false;
    const colGallery = galleries.get(dancer) ?? null;
    if (!colGallery) return false;
    const colSamples = makeSamples(ctx, colGs, colourVideo.params.sampleMax);
    if (colSamples.length < params.minSamples) return false;
    const zCol = zScore(ctx, colSamples, colGallery);
    if (zCol === null || zCol < params.minZ) return false;
    const holderGs: number[] = [];
    for (const hk of holderKeys) {
      const hg = detGOfKey.get(hk);
      if (hg !== undefined) holderGs.push(hg);
    }
    const holderSamples = makeSamples(ctx, holderGs, colourVideo.params.sampleMax);
    if (holderSamples.length < params.minSamples) {
      // 遮挡会让原框缺样本，单侧颜色不能推翻未经过并框的点名轨迹。
      // 两支都能追溯到点名时，同色旁人也可能在交叉后接上。还要有两框互换编号的证据，
      // 或冲突段前后两侧的实框都支持新轨迹。弱推断和已并框的原号沿用原有颜色检验。
      if (!holderKeys.some(directHolder)) return true;
      const source = colour.final.source.get(pid);
      if (source !== "hard" && source !== "propagation") return false;
      return colGs.every(g => swapped(dancer, g)) || followsBothEnds(dancer, colGs);
    }
    const zHolder = zScore(ctx, holderSamples, colGallery);
    return zHolder !== null && zCol - zHolder >= effectiveMinMargin;
  };

  // 5) 按颜色证据强弱重新分配被切开的矛盾子段，并补齐其未标部分
  let corrected = 0;
  let added = 0;
  let acceptedPieces = 0;
  for (const prop of overrideProposals) {
    // 若重分配时遇到同帧另一框仍占着 prop.dancer，按同帧颜色证据决定是否切开占号方
    const clashColGs: number[] = [];
    const clashHolderKeys: number[] = [];
    for (const g of prop.overrideGs) {
      const pos = colourVideo.detPos[g];
      const holders = holdersAt(pos, prop.dancer);
      if (holders.length > 0) {
        clashColGs.push(g);
        for (const hk of holders) clashHolderKeys.push(hk);
      }
    }
    if (clashHolderKeys.length > 0 && canEvictSameFrameHolders(prop, clashColGs, clashHolderKeys)) {
      let evictedAny = false;
      for (const hk of clashHolderKeys) {
        const old = working.get(hk);
        if (!old || anchorLocked.has(hk)) continue;
        working.delete(hk);
        unmarkUsed(old.pos, old.dancer, hk);
        evictedAny = true;
      }
      if (evictedAny) cutMainSegments += 1;
    }

    let changed = false;
    for (const g of prop.overrideGs) {
      const pos = colourVideo.detPos[g];
      const det = colourVideo.detRawIndex[g];
      const k = key(pos, det);
      if (working.has(k)) continue;
      if (isDancerUsed(pos, prop.dancer)) {
        // 步骤 4 为互换临时释放了原号。若两边都从点名直接跟到、互换未成立，不能只删掉一边。
        const original = mainOf.get(k);
        if (original && direct(original) && holdersAt(pos, prop.dancer).some(directHolder)
          && !isDancerUsed(pos, original.dancer)) {
          working.set(k, original);
          markUsed(pos, original.dancer, k);
        }
        continue;
      }
      working.set(k, { pos, det, dancer: prop.dancer, source: "appearance" });
      markUsed(pos, prop.dancer, k);
      corrected += 1;
      changed = true;
    }
    for (const g of prop.fillGs) {
      const pos = colourVideo.detPos[g];
      const det = colourVideo.detRawIndex[g];
      const k = key(pos, det);
      if (working.has(k)) continue;
      if (isDancerUsed(pos, prop.dancer)) continue;
      working.set(k, { pos, det, dancer: prop.dancer, source: "appearance" });
      markUsed(pos, prop.dancer, k);
      added += 1;
      changed = true;
    }
    if (changed) acceptedPieces += 1;
  }

  // 6) 再处理无直接框矛盾的普通颜色片段：
  //    - 无同帧占号冲突：整段补空；
  //    - 有同帧占号冲突：若颜色证据明确胜过占号方，则切开占号方并补上；
  //      否则若冲突仅发生在边界短重叠（≤ SLACK = 0.5s），只跳过冲突帧、补齐干净部分；
  //      其余整段拒绝，维持保守边界。
  const reviews = canCorrect && motion ? exclusionClaims(motion, colourVideo, colour) : [];
  const deferred = new Map<number, { supported: boolean; label?: IdentityLabel }>();
  for (const piece of plainPieces) {
    const src = colour.final.source.get(piece.pid);
    const fbMargin = fallbackPieceMargin(piece.pid, piece.dancer, piece.gs);
    if (fbMargin !== null && fbMargin < effectiveFallbackMargin - 1e-9) {
      rejectedPieces += 1;
      continue;
    }
    // 低可分度视频上，非 hard 颜色片段若连足够干净颜色样本都凑不齐，也不盲补
    if (lowSeparability && src !== "hard" && src !== "propagation" && fbMargin === null) {
      rejectedPieces += 1;
      continue;
    }
    let directBoxConflict = false;
    const cleanFill: Array<{ g: number; k: number; label: IdentityLabel }> = [];
    const clashFill: Array<{ g: number; k: number; label: IdentityLabel; holderKeys: number[] }> = [];
    for (const g of piece.gs) {
      const pos = colourVideo.detPos[g];
      const det = colourVideo.detRawIndex[g];
      const k = key(pos, det);
      const own = working.get(k);
      if (own !== undefined) {
        if (own.dancer !== piece.dancer) { directBoxConflict = true; break; }
        continue;
      }
      const holderKeys = holdersAt(pos, piece.dancer);
      const label: IdentityLabel = { pos, det, dancer: piece.dancer, source: "appearance" };
      if (holderKeys.length > 0) {
        clashFill.push({ g, k, label, holderKeys });
      } else {
        cleanFill.push({ g, k, label });
      }
    }
    if (directBoxConflict) {
      rejectedPieces += 1;
      continue;
    }
    if (clashFill.length === 0) {
      if (cleanFill.length > 0) {
        acceptedPieces += 1;
        for (const item of cleanFill) {
          working.set(item.k, item.label);
          markUsed(item.label.pos, item.label.dancer, item.k);
        }
        added += cleanFill.length;
      }
      continue;
    }

    // 有同帧占号冲突：先看是否满足同帧颜色纠错门槛
    let evidence = clashFill;
    if (src === "hard" && clashFill.length < params.minSamples && released.size &&
      clashFill.every(item => item.holderKeys.every(k => working.get(k)?.source !== "hard"))) {
      // 只还原原有冲突中连续的弱号。断帧、跨人、重复号都不能拼起来凑足样本数。
      const original = cleanFill.flatMap(item => {
        const holderKeys = released.get(key(item.label.pos, piece.dancer));
        return holderKeys ? [{ ...item, holderKeys }] : [];
      }).concat(clashFill).sort((a, b) => a.label.pos - b.label.pos);
      const { bbox, pts, params: limits } = colourVideo;
      const continuous = original.every(({ label, holderKeys }, i) => {
        if (holderKeys.length !== 1) return false;
        if (i === 0) return true;
        const prev = original[i - 1];
        const a = detGOfKey.get(prev.holderKeys[0]), b = detGOfKey.get(holderKeys[0]);
        return label.pos === prev.label.pos + 1 && adjacentTime(pts[label.pos] - pts[prev.label.pos]) &&
          a !== undefined && b !== undefined && iou(bbox, a * 4, bbox, b * 4) >= limits.linkIou;
      });
      if (continuous) evidence = original;
    }
    const evictAllowed = canEvictSameFrameHolders(piece, evidence.map(x => x.g), evidence.flatMap(x => x.holderKeys));
    if (evictAllowed) {
      let evictedAny = false;
      for (const item of clashFill) {
        for (const hk of item.holderKeys) {
          const old = working.get(hk);
          if (!old || anchorLocked.has(hk)) continue;
          working.delete(hk);
          unmarkUsed(old.pos, old.dancer, hk);
          evictedAny = true;
        }
      }
      if (evictedAny) cutMainSegments += 1;
      let changed = false;
      for (const item of clashFill) {
        if (working.has(item.k) || isDancerUsed(item.label.pos, piece.dancer)) continue;
        working.set(item.k, item.label);
        markUsed(item.label.pos, piece.dancer, item.k);
        corrected += 1;
        changed = true;
      }
      for (const item of cleanFill) {
        if (working.has(item.k) || isDancerUsed(item.label.pos, piece.dancer)) continue;
        working.set(item.k, item.label);
        markUsed(item.label.pos, piece.dancer, item.k);
        added += 1;
        changed = true;
      }
      if (changed) acceptedPieces += 1;
      continue;
    }

    // 冲突未达纠错门槛：若仅是 ≤ SLACK (0.5s) 的边界重叠，保留不冲突的其余帧；否则整段拒绝
    // 只保留已通过普通补号检验、仅被排除法占号挡住的候选。优先实测证据，同级竞争时不依赖遍历顺序。
    if (reviews.length) for (const item of clashFill) {
      if (item.holderKeys.length !== 1 || working.get(item.holderKeys[0])?.source !== "rule2") continue;
      const old = item.holderKeys[0], prev = deferred.get(old);
      const supported = src === "hard" || src === "propagation" || fbMargin !== null;
      if (!prev || (supported && !prev.supported)) deferred.set(old, { supported, label: item.label });
      else if (prev.supported === supported) deferred.set(old, { supported });
    }
    const clashSpanS = clashFill.length > 1
      ? colourVideo.pts[clashFill[clashFill.length - 1].label.pos] - colourVideo.pts[clashFill[0].label.pos]
      : 0;
    const clashRatio = clashFill.length / Math.max(piece.gs.length, 1);
    if (cleanFill.length > 0 && clashSpanS <= SLACK + 1e-6 && clashRatio <= 0.25) {
      acceptedPieces += 1;
      for (const item of cleanFill) {
        if (working.has(item.k) || isDancerUsed(item.label.pos, piece.dancer)) continue;
        working.set(item.k, item.label);
        markUsed(item.label.pos, piece.dancer, item.k);
        added += 1;
      }
    } else {
      rejectedPieces += 1;
    }
  }

  // 7) 不重解整条轨迹。只纠正仍未解决、且通过两套点名参照检验的排除法片段。
  const keyOf = (g: number) => key(colourVideo.detPos[g], colourVideo.detRawIndex[g]);
  const duplicateOfNamed = (g: number) => {
    const { bbox, detPos, frameStart } = colourVideo;
    const pos = detPos[g], offset = g * 4;
    const tolerance = OCCLUDED_DEPTH_MARGIN * (bbox[offset + 3] - bbox[offset + 1]);
    for (let h = frameStart[pos]; h < frameStart[pos + 1]; h++) {
      if (h === g || !working.has(keyOf(h))) continue;
      const j = h * 4;
      // 同一个人可能被检测出一宽一窄两个框。单看交叠会误删在后排被遮住的人。
      if (Math.abs(bbox[offset + 1] - bbox[j + 1]) <= tolerance &&
          Math.abs(bbox[offset + 3] - bbox[j + 3]) <= tolerance &&
          Math.abs(bbox[offset] + bbox[offset + 2] - bbox[j] - bbox[j + 2]) <= 2 * tolerance &&
          iou(bbox, offset, bbox, j) > colourVideo.params.overlapIou) return true;
    }
    return false;
  };
  for (const { held, dancer, refs: proposed, core } of reviews) {
    const supports = (samples: Int32Array) => {
      if (samples.length < params.minSamples) return false;
      const z = zScore(ctx, samples, galleries.get(dancer) ?? null);
      if (z === null || !(z >= params.minZ)) return false;
      // 否定旧号不代表已经确认新号。还要能把新号与其余可比较的舞者区分开。
      let compared = false;
      for (const [id, gallery] of galleries) {
        if (id === dancer) continue;
        const rival = zScore(ctx, samples, gallery);
        if (rival === null) continue;
        if (!(z - rival >= effectiveMinMargin)) return false;
        if (id === held) compared = true;
      }
      return compared;
    };
    if (!supports(makeSamples(ctx, core, colourVideo.params.sampleMax))) continue;
    // 短段的局部反证不能被长段平均掉。靠边取够最少样本，延伸部分自身也须贡献样本。
    const extend = (edge: number[], direction: -1 | 1, interior: ArrayLike<number>) => {
      if (!edge.length) return [];
      const inner = Array.from(interior);
      const near = edge.concat(direction === -1 ? inner : inner.reverse());
      const samples = makeSamples(ctx, near, near.length).slice(0, params.minSamples);
      return edge.includes(samples[0]) && supports(samples) ? edge : [];
    };
    const startOfCore = proposed.indexOf(core[0]);
    const left = extend(proposed.slice(0, startOfCore), -1, core);
    const right = extend(proposed.slice(startOfCore + core.length).reverse(), 1, core);
    const refs = [...left, ...core, ...right.reverse()];
    if (refs.some(g => {
      const k = keyOf(g), original = mainOf.get(k), now = working.get(k);
      return original?.source !== "rule2" || original.dancer !== held || anchorLocked.has(k) ||
        (now && (now.dancer !== held || now.source !== "rule2")) || isDancerUsed(colourVideo.detPos[g], dancer);
    })) continue;
    if (refs.length > core.length && !supports(makeSamples(ctx, refs, colourVideo.params.sampleMax))) continue;
    const start = colourVideo.pts[colourVideo.detPos[refs[0]]];
    const end = colourVideo.pts[colourVideo.detPos[refs[refs.length - 1]]];
    const verified = new Set(core);
    const assign = (pos: number, det: number, id: number, inCore = false) => {
      const k = key(pos, det);
      const old = working.get(k);
      if (old) {
        unmarkUsed(pos, old.dancer, k);
        corrected++;
      } else added++;
      working.set(k, { pos, det, dancer: id, source: "appearance", frameOnly: true, mergeTime: start,
        ...(inCore ? { exclusionCore: true } : {}) });
      markUsed(pos, id, k);
    };
    for (const g of refs) {
      const candidate = deferred.get(keyOf(g))?.label;
      assign(colourVideo.detPos[g], colourVideo.detRawIndex[g], dancer, verified.has(g));
      const target = candidate && detGOfKey.get(key(candidate.pos, candidate.det));
      if (candidate?.dancer === held && target !== undefined && !working.has(keyOf(target)) &&
        !isDancerUsed(candidate.pos, held) && !duplicateOfNamed(target)) {
        assign(candidate.pos, candidate.det, held);
      }
    }
    for (const direction of [-1, 1] as const) {
      const edge = adjacentObservations(colourVideo, refs, direction);
      for (const g of extend(edge.reverse(), direction, refs).reverse()) {
        const pos = colourVideo.detPos[g], k = keyOf(g);
        if (working.has(k) || mainOf.has(k) || anchorLocked.has(k) || isDancerUsed(pos, dancer) || duplicateOfNamed(g) ||
          pieceLabels.has(pieces.pidOfDet[g])) break;
        assign(pos, colourVideo.detRawIndex[g], dancer);
      }
    }
    // 原号也不能从交叉的另一边借回来，造成两个人用同一个实框。
    for (const [k, p] of working) {
      if (p.source !== "rule2" || p.dancer !== held) continue;
      const t = colourVideo.pts[p.pos];
      if (Math.min(Math.abs(t - start), Math.abs(t - end)) <= NEIGHBOUR_SECONDS + 1e-9) {
        working.set(k, { ...p, frameOnly: true });
      }
    }
    acceptedPieces++;
    cutMainSegments++;
  }

  if (motion && canCorrect && corrected > 0) {
    corrected -= reviewColourOverrides(motion, { video: colourVideo, run: colour }, mainOf, working, galleries,
      { ...params, minMargin: effectiveMinMargin });
  }
  const labels = Array.from(working.values()).sort((a, b) => a.pos - b.pos || a.det - b.det);
  return { labels, added, corrected, cutMainSegments, acceptedPieces, rejectedPieces };
}

// 先完成分配，再否决具体框。提前删掉竞争轨迹会改变未被点名否决的其它候选的编号。
function negativeDetections(video: IdentityVideo, run: FrozenResult, K: number) {
  const chains = unnamedChainIds(video, run.finalSet, run.anchors, K, (g) =>
    video.score[g] >= SHOT_QUALITY.goodScore && coveredFraction(video, g) < SHOT_QUALITY.goodCover);
  const blocked = new Map<string, { pos: number; det: number }>();
  const mergeBoundaries = new Set(run.mergeEvents.flatMap(event => event.dets.map(g => event.pos + "/" + video.trackletOf[g])));
  const anchorPositions = new Set(run.anchors.filter(a=>a.labels.length===K).map(a=>a.pos));
  for (const chain of chains) {
    const track = run.finalSet.tracks[chain];
    let start = 0;
    while (start < track.length) {
      let end = start+1;
      while (end < track.length) {
        const g = track[end], pos = video.detPos[g], prev = video.detPos[track[end-1]];
        if (mergeBoundaries.has(pos + "/" + video.trackletOf[g]) || !video.clean[g] || !video.clean[track[end-1]] || pos !== prev+1 ||
          video.pts[pos]-video.pts[prev] > 1.5/video.hz || run.trackletOf[g] !== run.trackletOf[track[start]] ||
          (video.frameStart[pos+1]-video.frameStart[pos] > K) !== (video.frameStart[prev+1]-video.frameStart[prev] > K)) break;
        end++;
      }
      const piece = track.slice(start,end);
      start = end;
      if (!piece.some(g=>anchorPositions.has(video.detPos[g]) && video.clean[g] &&
        video.score[g]>=SHOT_QUALITY.goodScore && coveredFraction(video,g)<SHOT_QUALITY.goodCover)) continue;
      for (const g of piece) {
        const pos = video.detPos[g], det = video.detRawIndex[g];
        blocked.set(pos + "/" + det, { pos, det });
      }
    }
  }
  return blocked;
}

function applyRosterVeto(result: IdentityResult, video: IdentityVideo, main: FrozenResult, K: number,
  colourVideo?: IdentityVideo, colour?: FrozenResult): IdentityResult {
  const blocked = negativeDetections(video, main, K);
  if (colourVideo && colour && blocked.size) {
    // 编号和颜色采用不同连框方式，只否决两条支路都能追溯到负证据的框。
    const corroborated = negativeDetections(colourVideo, colour, K);
    for (const key of blocked.keys()) if (!corroborated.has(key)) blocked.delete(key);
  }
  let vetted = result;
  if (blocked.size) {
    const labels = result.labels.filter((label) => !blocked.has(label.pos + "/" + label.det));
    vetted = { ...result, labels, excludedDetections: [...blocked.values()],
      stats: { ...result.stats, labelledDetections: labels.length, rosterVetoedLabels: result.labels.length - labels.length } };
  }
  // 只对自动跟踪和颜色合并的结果补短缺口。保守、积极、纯运动和研究用特征路径保持原规则。
  if (video.params.tracker?.crowdMinIou === undefined || !colourVideo ||
      (colourVideo.appearanceMode && colourVideo.appearanceMode !== "colour")) return vetted;
  const added = labelsAcrossShortGaps(video, K, vetted);
  if (added.length) {
    const labels = [...vetted.labels, ...added].sort((a, b) => a.pos - b.pos || a.det - b.det);
    vetted = { ...vetted, labels, stats: { ...vetted.stats, labelledDetections: labels.length,
      labelledRule1: vetted.stats.labelledRule1 + added.length, shortGapLabels: added.length } };
  }
  if (!colour) return vetted;
  const labels = reconcileFrameLabels(vetted, { video, run: main }, { video: colourVideo, run: colour }, COLOUR_CORRECTION_DEFAULTS);
  const routeEvidence = unassignedRouteEvidence({...vetted,labels}, {video,run:main}, {video:colourVideo,run:colour}, K);
  if (routeEvidence.length) vetted = { ...vetted, routeEvidence };
  if (labels === vetted.labels) return vetted;
  return { ...vetted, labels, stats: { ...vetted.stats, labelledDetections: labels.length,
    labelledHard: labels.filter(l => l.source === "hard").length,
    labelledRule1: labels.filter(l => l.source === "rule1").length,
    labelledRule2: labels.filter(l => l.source === "rule2").length } };
}

function withColourFallback(main: IdentityResult, colourVideo: IdentityVideo, colour: FrozenResult, motion: MotionEvidence): IdentityResult {
  const merged = mergeColourFallback(main, colourVideo, colour, undefined, motion);
  return {
    ...main,
    labels: merged.labels,
    stats: {
      ...main.stats,
      labelledDetections: merged.labels.length,
      labelledAppearance: merged.added + merged.corrected,
      colourFallbackAdded: merged.added,
      colourCorrections: merged.corrected,
      colourCutSegments: merged.cutMainSegments,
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
  // 写成函数声明而不是带泛型的箭头函数：测试里有按 TSX 转译这个文件的（`<T>(` 会被当成 JSX）。
  async function drainStepsAsync<T>(steps: Generator<void, T, void>): Promise<T | null> {
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      done += 1;
      control.onStep?.(done);
      await control.pause();
      if (control.isCurrent && !control.isCurrent()) return null;
    }
  }
  const drainAsync = (target: IdentityVideo): Promise<FrozenResult | null> =>
    drainStepsAsync(runFrozenSteps(target, K, clicks, { ilp: options?.ilp }));
  const fp = resolveFeaturePath(options?.featurePath);
  const feature = featurePathVideo(video, options, fp);
  if (feature.unified) {
    const run = await drainStepsAsync(runFeaturePathSteps(feature.unified, K, clicks, fp, { ilp: options?.ilp }));
    if (!run) return null;
    return finishFeaturePath(feature.unified, run, options?.debug === true);
  }
  const mainFrozen = await drainAsync(video);
  if (!mainFrozen) return null;
  const main = toIdentityResult(video, mainFrozen, options?.debug === true);
  if (!options?.colourFallback) return applyRosterVeto(main, video, mainFrozen, K);
  const colourRun = await drainAsync(options.colourFallback);
  if (!colourRun) return null;
  const merged = withFeatureFallbackStat(withColourFallback(main, options.colourFallback, colourRun, { video, run: mainFrozen }), feature.fallback);
  return applyRosterVeto(merged, video, mainFrozen, K, options.colourFallback, colourRun);
}

export function runIdentity(
  video: IdentityVideo,
  K: number,
  clicks: AnchorClicks[],
  options?: RunIdentityOptions,
): IdentityResult {
  const fp = resolveFeaturePath(options?.featurePath);
  const feature = featurePathVideo(video, options, fp);
  if (feature.unified) {
    const run = drain(runFeaturePathSteps(feature.unified, K, clicks, fp, { ilp: options?.ilp }));
    return finishFeaturePath(feature.unified, run, options?.debug === true);
  }
  const mainFrozen = runFrozen(video, K, clicks, { ilp: options?.ilp });
  const main = toIdentityResult(video, mainFrozen, options?.debug === true);
  if (!options?.colourFallback) return applyRosterVeto(main, video, mainFrozen, K);
  const colourRun = runFrozen(options.colourFallback, K, clicks, { ilp: options?.ilp });
  const merged = withFeatureFallbackStat(withColourFallback(main, options.colourFallback, colourRun, { video, run: mainFrozen }), feature.fallback);
  return applyRosterVeto(merged, video, mainFrozen, K, options.colourFallback, colourRun);
}

/**
 * 特征路径用哪份 video（派活单 E）。只有外观 video 是 osnet 模式且开关开着才统一分段；
 * 统一不了时退回旧路径，fallback 记原因：1 = 两份 video 的检测对不上，2 = 外观标定退回了备用值（样本太少）。
 * 不传外观 video、颜色 / fused 模式：unified = null、fallback = 0，后面走的就是原来的代码。
 */
function featurePathVideo(
  video: IdentityVideo,
  options: RunIdentityOptions | undefined,
  fp: FeaturePathParams,
): { unified: IdentityVideo | null; fallback: number } {
  const appearance = options?.colourFallback;
  if (!appearance || !fp.unified || appearance.appearanceMode !== "osnet") return { unified: null, fallback: 0 };
  const unified = unifyVideo(video, appearance);
  if (!unified) return { unified: null, fallback: 1 };
  if (unified.calibration.source !== "video") return { unified: null, fallback: 2 };
  return { unified, fallback: 0 };
}

function withFeatureFallbackStat(result: IdentityResult, fallback: number): IdentityResult {
  return fallback ? { ...result, stats: { ...result.stats, featurePathFallback: fallback } } : result;
}

/** 特征路径的结果 → IdentityResult：余量门去掉的片段不出标签，补上这条路径自己的统计。 */
function finishFeaturePath(video: IdentityVideo, run: FeaturePathRun, debug: boolean): IdentityResult {
  const result = toIdentityResult(video, run, debug, true);
  const stats = result.stats;
  stats.featurePath = 1;
  const veto = run.veto;
  if (veto) {
    stats.vetoTested = veto.checks.filter((c) => c.verdict === "veto" || c.verdict === "doubt" || c.verdict === "ok").length;
    stats.vetoCuts = veto.cut;
    stats.vetoDoubts = veto.doubt;
    stats.vetoReverted = veto.reverted;
    stats.vetoUnresolved = veto.unresolved;
  }
  const dropped = run.marginDropped;
  if (dropped) {
    let removed = 0;
    if (dropped.size) {
      const key = (pos: number, det: number) => pos * 65536 + det;
      const gone = new Set<number>();
      const { pidOfDet } = run.final.pieces;
      for (let g = 0; g < video.detectionCount; g += 1) {
        if (pidOfDet[g] >= 0 && dropped.has(pidOfDet[g])) gone.add(key(video.detPos[g], video.detRawIndex[g]));
      }
      result.labels = result.labels.filter((label) => {
        if (!gone.has(key(label.pos, label.det))) return true;
        removed += 1;
        if (label.source === "appearance") stats.labelledAppearance -= 1;
        else if (label.source === "rule3") stats.labelledRule3 -= 1;
        return false;
      });
      stats.labelledDetections = result.labels.length;
    }
    stats.assignMarginDropped = removed;
  }
  return result;
}

export function toIdentityResult(video: IdentityVideo, result: FeaturePathRun, debug = false, feature = false): IdentityResult {
  const { final } = result;
  const labels: IdentityLabel[] = [];
  const bySource: Record<string, number> = { hard: 0, appearance: 0, rule1: 0, rule2: 0, rule3: 0 };
  const dancerOfDet = new Int32Array(video.detectionCount);
  for (let g = 0; g < video.detectionCount; g += 1) {
    const pid = final.pieces.pidOfDet[g];
    const dancer = pid >= 0 ? final.labels.get(pid) : undefined;
    if (dancer !== undefined) dancerOfDet[g] = dancer;
  }
  // 并框事件对上编号；经过并框事件后靠推断得来的号记下事件时刻（把握度 0.8）
  const tracklets = result.tracklets ?? video.tracklets;
  const trackletOf = result.trackletOf ?? video.trackletOf;
  const dancerEvents = eventsWithDancers(video, result.mergeEvents ?? [], dancerOfDet, tracklets, trackletOf);
  const mergeTimes = inferredMergeTimes(video, result, dancerEvents, dancerOfDet, undefined, feature);
  let labelledAfterMerge = 0;
  // 派活单 E（只有特征路径的结果带 veto）：存疑的原子段上仍是原号的硬标签、以及被否决后没人接手的原子段所在帧里
  // 拿着「它更像的那个号」的标签，都标成没把握（mergeTime = 原子段开始时刻）：把握度 0.8，所在卡待确认，
  // 这些帧里排除法不会把被否决的号补回去（identityFrames 的 peersConfident）。
  const doubtOf = new Map<number, { label: number; start: number }>();
  const hanging: { other: number; p0: number; p1: number; start: number }[] = [];
  if (result.veto) {
    for (const c of result.veto.checks) {
      const refs = result.veto.atoms[c.atom];
      if (c.verdict === "doubt") for (let i = 0; i < refs.length; i += 1) doubtOf.set(refs[i], c);
      else if (c.verdict === "veto" && c.after === null && c.other) {
        hanging.push({ other: c.other, p0: video.detPos[refs[0]], p1: video.detPos[refs[refs.length - 1]], start: c.start });
      }
    }
  }
  let labelledDoubt = 0;
  for (let g = 0; g < video.detectionCount; g += 1) {
    const dancer = dancerOfDet[g];
    if (!dancer) continue;
    const pid = final.pieces.pidOfDet[g];
    const raw = final.source.get(pid);
    // "propagation" cannot occur with the frozen NO_CONT gate (every propagated label has hop 0)
    const source = (raw === "propagation" ? "hard" : raw) as IdentityLabel["source"];
    bySource[source] += 1;
    const label: IdentityLabel = { pos: video.detPos[g], det: video.detRawIndex[g], dancer, source };
    if (!Number.isNaN(mergeTimes[g])) {
      label.mergeTime = mergeTimes[g];
      labelledAfterMerge += 1;
    } else if (result.veto) {
      const doubt = doubtOf.get(g);
      if (doubt && doubt.label === dancer && source === "hard") label.mergeTime = doubt.start;
      else {
        for (const h of hanging) {
          if (dancer === h.other && label.pos >= h.p0 && label.pos <= h.p1) {
            label.mergeTime = h.start;
            break;
          }
        }
      }
      if (label.mergeTime !== undefined) labelledDoubt += 1;
    }
    labels.push(label);
  }
  const toPublic = (e: { time: number; dancers: number[]; tracks: string[] }): MergeEvent =>
    ({ time: e.time, ...(e.dancers.length ? { dancers: e.dancers } : {}), tracks: e.tracks });
  const splitSet = new Set(result.splitEvents ?? []);
  const mergeEvents = dancerEvents.map(toPublic);
  const conflictEvents = dancerEvents.filter((e) => splitSet.has(e.source)).map(toPublic);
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
    tracklets: tracklets.length,
    mergeEvents: mergeEvents.length,
    splitEvents: conflictEvents.length,
    passes: result.passes ?? 1,
    labelledAfterMerge,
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
  if (result.veto) stats.labelledDoubt = labelledDoubt;
  return {
    labels,
    mergeEvents,
    conflictEvents,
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
