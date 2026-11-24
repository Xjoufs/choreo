import { buildAutoFormationAnalysisRun } from "./autoFormationAnalysis";
import { regularizeFormation, withShapeOfDancers } from "./formationShape";
import { estimateGroundPlane, groundDepths } from "./groundPlane";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { PRECHECK_MIN_PAIRS, type IdentityLabel, type IdentityPrecheck } from "./identity";
import type { VideoDetectionResult } from "../native/videoDetection";
import type { StageCalibration } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type {
  AutoFormationAnalysisRun,
  IdentityRunMeta,
  NativePoseFrameDetection,
  NativePosePerson,
  NativePosePoint,
} from "../types/nativePose";
import { tx, txMark } from "../i18n/tx";

/** 识别设计的名称；颜色描述子替代了研究里的 OSNet，见 docs/video-identity-import.md。 */
export const IDENTITY_METHOD = "anchored-offline-colour-v1" as const;
/** 冻结设计：进入身份阶段的检测分数下限（t1_identity.DEFAULTS.min_score）。 */
export const IDENTITY_MIN_DETECTION_SCORE = 0.3;
/** 不到 20 秒只放得下 1 个点名时刻，一致性检查无法运行。 */
export const SHORT_VIDEO_SECONDS = 20;
/** 服装可分度阈值（2026-11-11 用 OSNet 标定；颜色描述子下未重新标定）。 */
export const SEPARABILITY_THRESHOLD = 0.2;
const OCCLUSION_HINT = 0.15;
const EXTRA_PEOPLE_HINT = 0.5;
/** 这么多人起提示「人数较多」、预检最好只给「一般」。人数上限 8 时用不到，2026-11-19 放到 15 后生效。 */
const LARGE_GROUP = 9;
/** 抽样帧上某位舞者没有编号时，向前后各找这么多秒内最近的一帧。 */
const NEIGHBOUR_SECONDS = 0.25;

/** 队形数量上限。按时间顺序截断，取小了会丢掉后半段（真机 209 秒的视频正好撞到旧的 16）。 */
export const MAX_FORMATIONS = 80;

/**
 * 队形分析的抽样率：每 0.1 秒一帧，与原生检测（10 Hz）相同，所以不增加手机上的检测量。
 * 以前每秒 1 帧，加上「至少站定 1.5 秒」，一个队形实际要站满 2–3 秒才认得出，短的队形都被当成了过渡。
 */
export const ANALYSIS_SAMPLE_FPS = 10;

/**
 * 一帧里最多几位舞者可以没有编号而仍然出队形（缺的人停在最后一次确定的位置、标成不确定）。
 * 3 人以上允许 1 位，8 人允许 2 位，12 人起允许 3 位；1–2 人不允许。这是产品侧的取舍，没有研究数据支持。
 */
export function maxHeldDancersFor(expectedPeople: number): number {
  return expectedPeople < 3 ? 0 : Math.max(1, Math.floor(expectedPeople / 4));
}

export type IdentityPrecheckTier = "good" | "fair" | "poor";

export const IDENTITY_HINT_TEXT = {
  occlusion: txMark("舞者经常互相遮挡"),
  extraPeople: txMark("画面里有不参与的人，点名时只点主舞"),
  largeGroup: txMark("人数较多"),
} as const;

export type IdentityHint = keyof typeof IDENTITY_HINT_TEXT;

export function isShortVideo(durationSeconds: number): boolean {
  return Number.isFinite(durationSeconds) && durationSeconds < SHORT_VIDEO_SECONDS;
}

/** 导入后只做提示、不拦（预检规则 3.3）。 */
export function deriveIdentityHints(
  expectedPeople: number,
  proxies: Pick<IdentityPrecheck, "C" | "U" | "X">,
): IdentityHint[] {
  const hints: IdentityHint[] = [];
  if (proxies.C >= OCCLUSION_HINT || proxies.U >= OCCLUSION_HINT) hints.push("occlusion");
  if (proxies.X >= EXTRA_PEOPLE_HINT) hints.push("extraPeople");
  if (expectedPeople >= LARGE_GROUP) hints.push("largeGroup");
  return hints;
}

export interface IdentityPrecheckVerdict {
  tier: IdentityPrecheckTier;
  /** 「一般」「差」两档要写的原因；「好」为空。 */
  reason: string | null;
}

/** 没开颜色、也没有别的问题时「一般」档写的原因。 */
export const COLOUR_OFF_REASON = txMark("未使用服装颜色，只按位置和动作推断编号；人被挡住或走散后接不回来，那些时段不会有编号");

/**
 * 队形图上的站位是怎么来的，给用户的一句说明（手动校准过就不用说）。
 * 没校准时站位由 groundPlane.ts 从舞者的远近大小估算；估算不出来才是按画面比例的投影。
 */
export function describeStagePositions(calibrated: boolean, frames: NativePoseFrameDetection[]): string {
  if (calibrated) return "";
  const ground = estimateGroundPlane(frames);
  if (!ground) return tx("尚未校准舞台，位置仅为视频画面投影，不是准确的俯视队形。");
  return tx("没有校准舞台：站位是按舞者在画面里的远近大小自动估算的俯视位置，前后间距可能整体偏大或偏小。") +
    (ground.source === "assumed" ? tx("这段视频里舞者前后移动很少，估算时假设镜头是水平的。") : "");
}

/** 3 次点名后有编号的时间低于这个比例（且没开颜色）就不够，要么再点名，要么让颜色补空。 */
export const EXTRA_NAMING_COVERAGE = 0.7;
/** 颜色补空至少要多补上这么多（占全部时间的比例）才值得提。 */
export const COLOUR_FILL_MIN_GAIN = 0.1;

export type ExtraNamingChoice = "enough" | "more-namings" | "colour-or-namings";

/**
 * 没开颜色、点完计划内的名之后该问用户什么。
 * coverage 是只按位置和动作推断时有编号的时间比例；colour 是「如果让服装颜色补空」的实测：
 * 这几次点名之间的服装可分度 S、可比的样本对数、补空后的比例（没测就传 null）。
 * 颜色只在服装确实分得开（与预检「好」档同一条线）而且真能补上一截时才作为另一条路提出来；
 * 服装相近时颜色会认错人（研究里 studio-06 认错 31 次），那时只建议再点名。
 */
export function extraNamingChoice(
  coverage: number,
  colour: { S: number | null; comparablePairs: number; coverage: number } | null,
): ExtraNamingChoice {
  if (!(coverage < EXTRA_NAMING_COVERAGE)) return "enough";
  if (!colour || colour.S === null || colour.comparablePairs < PRECHECK_MIN_PAIRS ||
    colour.S < SEPARABILITY_THRESHOLD || !(colour.coverage >= coverage + COLOUR_FILL_MIN_GAIN)) return "more-namings";
  return "colour-or-namings";
}

/** 点完名之后的三档（预检规则 3.3）。 */
export function deriveIdentityPrecheckTier(
  expectedPeople: number,
  precheck: IdentityPrecheck,
  options?: { colourCues?: boolean },
): IdentityPrecheckVerdict {
  const hints = deriveIdentityHints(expectedPeople, precheck);
  const occluded = hints.includes("occlusion");
  const large = expectedPeople >= LARGE_GROUP;
  // 没开颜色时服装可分度 S 与这次推断无关（也算不出来），只按遮挡 / 多人 / 人数分档。
  if (options?.colourCues === false) {
    if (occluded) return { tier: "poor", reason: tx("舞者大部分时间互相遮挡") };
    if (hints.length > 0) return { tier: "fair", reason: tx(IDENTITY_HINT_TEXT[hints[0]]) };
    return { tier: "fair", reason: tx(COLOUR_OFF_REASON) };
  }
  // 可比的（时刻, 舞者）对少于 4 时 S 视为算不出来（预检规则 3.5）。
  if (precheck.S === null || precheck.comparablePairs < PRECHECK_MIN_PAIRS) {
    return occluded
      ? { tier: "poor", reason: tx("舞者大部分时间互相遮挡") }
      : hints.length === 0
        ? { tier: "fair", reason: tx("可比较的样本太少，无法预估") }
        : { tier: "fair", reason: tx(IDENTITY_HINT_TEXT[hints[0]]) };
  }
  if (precheck.S < SEPARABILITY_THRESHOLD) {
    return { tier: "poor", reason: large ? tx("人数较多且服装相近") : tx("服装相近") };
  }
  if (large) return { tier: "fair", reason: tx(IDENTITY_HINT_TEXT.largeGroup) };
  return { tier: "good", reason: null };
}

function personOf(dancer: number, detection: VideoDetectionResult["frames"][number]["detections"][number]): NativePosePerson {
  return {
    targetDancerId: dancer,
    trackId: `dancer-${dancer}`,
    trackingState: "tracked",
    identityConfidence: 1,
    confidence: detection.score,
    keypoints: [],
    // 前后位置按人框底边（鞋底着地处）算，不按脚踝：脚踝在抬脚、被挡时会偏，
    // 2026-11-11 真机第二段 138 秒的 2-1-2 只有按框底才分得出中间那个人。左右仍取脚踝的平均。
    footPoint: { x: detection.footPoint.x, y: Math.max(detection.footPoint.y, detection.bbox.y2) },
    bbox: { ...detection.bbox },
    needsReview: false,
  };
}

/**
 * 把逐帧编号（10 Hz）变成队形分析用的抽样帧（sampleFps）。
 * 每个抽样帧：有编号的检测成为该编号的人；某位舞者在这一帧没有编号时，取前后 0.25 秒内最近一帧的那个框；
 * 仍然没有就留空（该帧记为需复核，不参与生成队形）。全部检测另记在 detectionCandidates 里。
 */
const GHOST_EDGE = 0.01;
const GHOST_IOU = 0.5;
const GHOST_MIN_SECONDS = 5;
const GHOST_MIN_SHARE = 0.6;
const GHOST_MAX_SCORE = 0.7;

/**
 * 贴着画面左右边缘、几乎不动、在大半段视频里一直被检测成「人」的框：通常是器材或布景（studio-08 左边缘的音箱架，
 * 全片 0.3–0.6 分，第 100–113 秒还被编成了 3 号，队形里 3 号就站到了舞台最左边）。
 * 真人站在边上（半个身子出画）也会贴边，所以还要求：出现在六成以上的帧里、检测分中位数低于 0.7。
 * 返回一个判断函数：这个框是不是这种「假人」。
 */
export function staticEdgeGhosts(detection: VideoDetectionResult): (bbox: VideoDetectionResult["frames"][number]["detections"][number]["bbox"]) => boolean {
  const width = detection.imageSize.width;
  type Box = { x1: number; y1: number; x2: number; y2: number };
  // 贴边的框宽度会随裁切变，所以只按「贴哪一边」和上下范围（纵向重叠比）归堆。
  const side = (box: Box) => box.x1 <= GHOST_EDGE * width ? -1 : box.x2 >= (1 - GHOST_EDGE) * width ? 1 : 0;
  const verticalIou = (a: Box, b: Box) => {
    const inter = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    return inter > 0 ? inter / (Math.max(a.y2, b.y2) - Math.min(a.y1, b.y1)) : 0;
  };
  const clusters: Array<{ side: number; box: Box; frames: Set<number>; scores: number[] }> = [];
  detection.frames.forEach((frame, pos) => {
    for (const item of frame.detections) {
      const edge = side(item.bbox);
      if (edge === 0) continue;
      const cluster = clusters.find((entry) => entry.side === edge && verticalIou(entry.box, item.bbox) >= GHOST_IOU);
      if (cluster) {
        // 用这一堆框的平均上下范围来比，不只比第一个框：检测出来的上沿会跳（studio-08 开头 4–10 秒在 53–133 之间）。
        const count = cluster.scores.length;
        cluster.box.y1 = (cluster.box.y1 * count + item.bbox.y1) / (count + 1);
        cluster.box.y2 = (cluster.box.y2 * count + item.bbox.y2) / (count + 1);
        cluster.frames.add(pos);
        cluster.scores.push(item.score);
      }
      else clusters.push({ side: edge, box: { ...item.bbox }, frames: new Set([pos]), scores: [item.score] });
    }
  });
  const minFrames = Math.max(GHOST_MIN_SECONDS * detection.detectionFps, GHOST_MIN_SHARE * detection.frames.length);
  const median = (values: number[]) => [...values].sort((p, q) => p - q)[Math.floor(values.length / 2)];
  const ghosts = clusters.filter((cluster) => cluster.frames.size >= minFrames && median(cluster.scores) < GHOST_MAX_SCORE);
  return (bbox) => {
    const edge = side(bbox);
    return edge !== 0 && ghosts.some((ghost) => ghost.side === edge && verticalIou(ghost.box, bbox) >= GHOST_IOU);
  };
}

export function buildIdentityPoseFrames(
  detection: VideoDetectionResult,
  labels: IdentityLabel[],
  expectedPeople: number,
  sampleFps: number,
): NativePoseFrameDetection[] {
  const byFrame = new Map<number, Map<number, number>>();
  for (const label of labels) {
    if (!Number.isInteger(label.dancer) || label.dancer < 1 || label.dancer > expectedPeople) continue;
    let dancers = byFrame.get(label.pos);
    if (!dancers) {
      dancers = new Map();
      byFrame.set(label.pos, dancers);
    }
    // 同一帧同一编号出现两次时都不用（不猜是哪一个）。
    dancers.set(label.dancer, dancers.has(label.dancer) ? -1 : label.det);
  }
  const frames = detection.frames;
  const ghost = staticEdgeGhosts(detection);
  const lookup = (pos: number, dancer: number) => {
    const det = byFrame.get(pos)?.get(dancer);
    const found = det !== undefined && det >= 0 ? frames[pos]?.detections[det] : undefined;
    return found && !ghost(found.bbox) ? found : undefined;
  };

  const output: NativePoseFrameDetection[] = [];
  let nextSampleTime = -Infinity;
  for (let pos = 0; pos < frames.length; pos += 1) {
    const frame = frames[pos];
    if (frame.timestamp + 1e-6 < nextSampleTime) continue;
    nextSampleTime = (Math.floor(frame.timestamp * sampleFps + 1e-6) + 1) / sampleFps;
    const persons: NativePosePerson[] = [];
    for (let dancer = 1; dancer <= expectedPeople; dancer += 1) {
      let found = lookup(pos, dancer);
      for (let offset = 1; !found; offset += 1) {
        const before = pos - offset;
        const after = pos + offset;
        const beforeOk = before >= 0 && frame.timestamp - frames[before].timestamp <= NEIGHBOUR_SECONDS + 1e-9;
        const afterOk = after < frames.length && frames[after].timestamp - frame.timestamp <= NEIGHBOUR_SECONDS + 1e-9;
        if (!beforeOk && !afterOk) break;
        found = (beforeOk ? lookup(before, dancer) : undefined) ?? (afterOk ? lookup(after, dancer) : undefined);
      }
      if (found) persons.push(personOf(dancer, found));
    }
    output.push({
      timestamp: frame.timestamp,
      imageSize: { ...detection.imageSize },
      detectionCount: frame.detections.length,
      rawDetectionCount: frame.detections.length,
      detectionCandidates: frame.detections.filter((item) => !ghost(item.bbox)).map((item) => ({
        confidence: item.score, keypoints: [], bbox: { ...item.bbox }, footPoint: { ...item.footPoint },
      })),
      persons,
      identityBreaks: [],
      needsReview: persons.length < expectedPeople,
    });
  }
  return output;
}

/** 靠排除法补上的编号用这个身份置信度标记（识别阶段给出的编号是 1）。 */
export const GUESSED_IDENTITY_CONFIDENCE = 0.6;
const FILL_MIN_SCORE = 0.5;
const FILL_SAME_BOX_IOU = 0.5;
const FILL_CONTINUITY_SECONDS = 1.5;

function boxIou(a: NativePosePerson["bbox"], b: NativePosePerson["bbox"]): number {
  const width = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const height = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  if (!(width > 0) || !(height > 0)) return 0;
  const inter = width * height;
  return inter / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter);
}

/**
 * 排除法补号：一帧里清楚的人框正好是 K 个、其中几个没有编号、缺的编号也正好是这么多个时，
 * 把缺的编号给没编号的框。缺一个时没有歧义；缺两个以上时先沿用上一帧补出来的位置（就近），
 * 上一帧也不知道的按画面从左到右给。补出来的人身份置信度记 0.6，所在队形一律标「待确认」。
 * 框数和人数对不上（有伴舞、有人被挡）时不补。只读每帧自带的检测框，不重新识别。
 */
export function fillUnlabelledByElimination(
  frames: NativePoseFrameDetection[],
  expectedPeople: number,
): NativePoseFrameDetection[] {
  let previous: { timestamp: number; feet: Map<number, NativePosePoint> } | null = null;
  return [...frames].sort((a, b) => a.timestamp - b.timestamp).map((frame) => {
    const present = new Set(frame.persons.map((person) => person.targetDancerId));
    const missing: number[] = [];
    for (let dancer = 1; dancer <= expectedPeople; dancer += 1) if (!present.has(dancer)) missing.push(dancer);
    const strong = (frame.detectionCandidates ?? []).filter((candidate) =>
      candidate.confidence >= FILL_MIN_SCORE && candidate.bbox && candidate.footPoint);
    const free = strong.filter((candidate) =>
      !frame.persons.some((person) => boxIou(person.bbox, candidate.bbox!) > FILL_SAME_BOX_IOU));
    let result = frame;
    if (missing.length > 0 && strong.length === expectedPeople && free.length === missing.length &&
        frame.persons.length + free.length === expectedPeople) {
      const remaining = [...free].sort((a, b) => a.footPoint!.x - b.footPoint!.x);
      const assigned = new Map<number, typeof remaining[number]>();
      const prior = previous && frame.timestamp - previous.timestamp <= FILL_CONTINUITY_SECONDS ? previous.feet : null;
      if (prior && missing.length > 1) {
        const pairs = missing.flatMap((dancer) => {
          const foot = prior.get(dancer);
          return foot ? remaining.map((candidate) => ({
            dancer, candidate, distance: Math.hypot(candidate.footPoint!.x - foot.x, candidate.footPoint!.y - foot.y),
          })) : [];
        }).sort((a, b) => a.distance - b.distance);
        for (const pair of pairs) {
          if (assigned.has(pair.dancer) || !remaining.includes(pair.candidate)) continue;
          assigned.set(pair.dancer, pair.candidate);
          remaining.splice(remaining.indexOf(pair.candidate), 1);
        }
      }
      for (const dancer of missing) if (!assigned.has(dancer)) assigned.set(dancer, remaining.shift()!);
      const filled: NativePosePerson[] = [...assigned].map(([dancer, candidate]) => ({
        targetDancerId: dancer,
        trackId: `dancer-${dancer}`,
        trackingState: "tracked",
        identityConfidence: GUESSED_IDENTITY_CONFIDENCE,
        confidence: candidate.confidence,
        keypoints: [],
        footPoint: { x: candidate.footPoint!.x, y: Math.max(candidate.footPoint!.y, candidate.bbox!.y2) },
        bbox: { ...candidate.bbox! },
        needsReview: false,
      }));
      result = {
        ...frame,
        persons: [...frame.persons, ...filled].sort((a, b) => (a.targetDancerId ?? 0) - (b.targetDancerId ?? 0)),
        needsReview: false,
      };
    }
    previous = {
      timestamp: result.timestamp,
      feet: new Map(result.persons.flatMap((person) =>
        person.targetDancerId === undefined ? [] : [[person.targetDancerId, person.footPoint] as const])),
    };
    return result;
  });
}

/**
 * 编号覆盖怎么跟用户说：只把「识别本身给每个人都编了号」的画面算作认出来了；
 * 靠排除法补号或沿用上一次位置的另算，留空的再另算。旧结果没有 completeFrameCount 时按 usable − held 估。
 */
export function describeIdentityCoverage(coverage: NonNullable<AutoFormationAnalysisRun["targetCoverage"]>): {
  complete: number; patched: number; blank: number; headline: string; detail: string;
} {
  const total = coverage.totalFrameCount;
  const complete = coverage.completeFrameCount ?? Math.max(0, coverage.usableFrameCount - (coverage.heldFrameCount ?? 0));
  const patched = Math.max(0, coverage.usableFrameCount - complete);
  const blank = Math.max(0, total - coverage.usableFrameCount);
  const parts = [
    patched > 0 ? tx("另有 {0} 个画面里有人没认出来，是按排除法补的编号或沿用了上一次的位置，这些队形标成了待确认", patched) : "",
    blank > 0 ? tx("{0} 个画面没有把握，留空了，没有生成队形", blank) : "",
  ].filter(Boolean);
  return {
    complete, patched, blank,
    headline: tx("{0}/{1} 个抽样画面里每个人都认出来了", complete, total),
    detail: parts.length ? `${parts.join("；")}。` : "",
  };
}

export function countLabelsBySource(labels: IdentityLabel[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const label of labels) counts[label.source] = (counts[label.source] ?? 0) + 1;
  return counts;
}

/**
 * 改错：从 time 起把 a 号和 b 号对调。其中一个编号在某帧没有人时，等于把另一个人改成这个编号。
 * 研究里的错认大多是交叉处互换，一次对调修一段。
 */
export function swapDancersFrom(
  frames: NativePoseFrameDetection[],
  time: number,
  a: number,
  b: number,
): NativePoseFrameDetection[] {
  if (a === b) return frames;
  return frames.map((frame) => {
    if (frame.timestamp + 1e-6 < time) return frame;
    if (!frame.persons.some((person) => person.targetDancerId === a || person.targetDancerId === b)) return frame;
    return {
      ...frame,
      persons: frame.persons.map((person) => {
        if (person.targetDancerId !== a && person.targetDancerId !== b) return person;
        const next = person.targetDancerId === a ? b : a;
        return { ...person, targetDancerId: next, trackId: `dancer-${next}` };
      }),
    };
  });
}

export function withCorrection(meta: IdentityRunMeta, time: number, a: number, b: number): IdentityRunMeta {
  return { ...meta, corrections: [...(Array.isArray(meta.corrections) ? meta.corrections : []), { time, a, b }] };
}

/**
 * 把每个队形吸附到规则形状上并写上形状名（一排就是一排，三角形就是三角形）；
 * 哪种都不像的保持原样，记作自由队形。只动位置，不动编号。
 */
export function withRegularShapes(
  run: AutoFormationAnalysisRun,
  /** 估计地面透视用的帧；缺省就是 run.frames（只拿一小段帧重算时传整段识别的帧）。 */
  groundFrames?: NativePoseFrameDetection[],
): AutoFormationAnalysisRun {
  const snapped = new Map<string, Formation["dancers"]>();
  const columnReview = new Map<string, boolean>();
  const segmentOf = new Map(run.segments.map((segment) => [segment.linkedFormationId, segment]));
  const ground = estimateGroundPlane(groundFrames ?? run.frames);
  const formations = run.formations.map((formation, index) => {
    const segment = segmentOf.get(formation.formationId);
    const depth = segment ? relativeDepths(run.frames, segment.sourceFrameTimestamps) : new Map<number, number>();
    const far = segment && ground ? groundDepths(ground, run.frames, segment.sourceFrameTimestamps) : new Map<number, number>();
    if (segment?.stacked) {
      // 一路纵队：所有人排在同一条前后线上，按离镜头远近排。看得见的人用纵队里的脚点；被挡住的人用纵队散开后
      // （或排成纵队前）几秒内第一次露面、而且就站在这条线附近时的脚点倒推（用户在纵队前后点过名，编号是可靠的）。
      // 推不出来的人排在最后，整个队形标待确认。
      const seen = formation.dancers.filter((dancer) => dancer.trackingState !== "lost");
      const line = seen.length > 0 ? seen.reduce((sum, dancer) => sum + dancer.x, 0) / seen.length : 50;
      const feet = columnFeet(run.frames, segment.startTime, segment.endTime, formation.dancers.map((dancer) => dancer.id));
      const known = formation.dancers.filter((dancer) => feet.has(dancer.id));
      const unknown = formation.dancers.filter((dancer) => !feet.has(dancer.id)).sort((a, b) => a.id - b.id);
      const order = [
        ...[...known].sort((a, b) => feet.get(b.id)! - feet.get(a.id)! || a.id - b.id),
        ...unknown,
      ];
      const step = Math.min(12, 60 / Math.max(1, order.length - 1));
      const front = 50 + (step * (order.length - 1)) / 2;
      const dancers = formation.dancers.map((dancer) => {
        const y = front - step * order.findIndex((item) => item.id === dancer.id);
        return { ...dancer, x: line, y, depthLayer: getDepthLayerForStageY(y) };
      });
      snapped.set(formation.formationId, dancers);
      columnReview.set(formation.formationId, unknown.length > 0);
      return {
        ...formation, dancers, shape: "column" as const, shapeRows: order.map(() => 1),
        needsReview: unknown.length > 0, name: `队形 ${index + 1} · 一列`,
      };
    }
    const { shape, rows, label, points } = regularizeFormation(
      formation.dancers, (dancer) => dancer.trackingState === "lost", (dancer) => depth.get(dancer.id),
      (dancer) => far.get(dancer.id));
    const dancers = points.map((dancer) => ({ ...dancer, depthLayer: getDepthLayerForStageY(dancer.y) }));
    snapped.set(formation.formationId, dancers);
    return { ...formation, dancers, shape, shapeRows: rows, name: `队形 ${index + 1} · ${label}` };
  });
  return {
    ...run,
    formations,
    segments: run.segments.map((segment) => {
      const dancers = snapped.get(segment.linkedFormationId);
      const review = columnReview.get(segment.linkedFormationId);
      return dancers ? { ...segment, dancers, ...(review !== undefined ? { needsReview: review } : {}) } : segment;
    }),
  };
}

/** 纵队前后多少秒内露面才算「从纵队里走出来的」；离纵队线多远（按人高）以内。 */
const COLUMN_EMERGE_SECONDS = 3;
const COLUMN_EMERGE_DISTANCE = 0.6;
const COLUMN_EMERGE_WINDOW = 0.5;

/**
 * 纵队里每个人的脚底像素纵坐标（越大越靠近镜头），固定机位下不同时刻可以直接比。
 * 纵队期间露过面（包括探身）的人：纵队期间的中位数。从头到尾没露面的人：纵队结束后（不行再看开始前）几秒内第一次露面起 0.5 秒的中位数，
 * 且露面时离纵队线不超过 0.6 个人高；否则不给（推不出来）。
 */
function columnFeet(frames: NativePoseFrameDetection[], start: number, end: number, ids: number[]): Map<number, number> {
  const out = new Map<number, number>();
  const inColumn = frames.filter((frame) => frame.timestamp >= start - 1e-6 && frame.timestamp <= end + 1e-6);
  const xs: number[] = [];
  const heights: number[] = [];
  const hidden: number[] = [];
  for (const id of ids) {
    const people = inColumn.flatMap((frame) => frame.persons.filter((person) => person.targetDancerId === id));
    if (people.length === 0) {
      hidden.push(id);
      continue;
    }
    out.set(id, median(people.map((person) => person.bbox.y2)));
    xs.push(...people.map((person) => person.footPoint.x));
    heights.push(...people.map((person) => person.bbox.y2 - person.bbox.y1));
  }
  if (xs.length === 0) return out;
  const line = median(xs);
  const height = median(heights);
  const emerge = (id: number, after: boolean) => {
    const near = frames.filter((frame) => after
      ? frame.timestamp > end && frame.timestamp <= end + COLUMN_EMERGE_SECONDS
      : frame.timestamp < start && frame.timestamp >= start - COLUMN_EMERGE_SECONDS);
    if (!after) near.reverse();
    const firstAt = near.findIndex((frame) => frame.persons.some((person) => person.targetDancerId === id));
    if (firstAt < 0) return undefined;
    const t0 = near[firstAt].timestamp;
    const people = near.filter((frame) => Math.abs(frame.timestamp - t0) <= COLUMN_EMERGE_WINDOW)
      .flatMap((frame) => frame.persons.filter((person) => person.targetDancerId === id));
    const x = median(people.map((person) => person.footPoint.x));
    if (Math.abs(x - line) > COLUMN_EMERGE_DISTANCE * height) return undefined;
    return median(people.map((person) => person.bbox.y2));
  };
  for (const id of hidden) {
    const y = emerge(id, true) ?? emerge(id, false);
    if (y !== undefined) out.set(id, y);
  }
  return out;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * 每位舞者在这些抽样帧上「按人高归一的前后位置」：人框底边的像素纵坐标（取各帧中位数）÷ 所有人框高的中位数。
 * 越大越靠近镜头。用几帧的中位数是为了压掉单帧的抖动。
 */
export function relativeDepths(frames: NativePoseFrameDetection[], timestamps: number[]): Map<number, number> {
  const bottoms = new Map<number, number[]>();
  const heights: number[] = [];
  for (const frame of frames) {
    if (!timestamps.some((time) => Math.abs(time - frame.timestamp) < 0.02)) continue;
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const list = bottoms.get(person.targetDancerId) ?? [];
      list.push(person.bbox.y2);
      bottoms.set(person.targetDancerId, list);
      heights.push(person.bbox.y2 - person.bbox.y1);
    }
  }
  const out = new Map<number, number>();
  const height = heights.length ? median(heights) : 0;
  if (!(height > 0)) return out;
  for (const [dancer, list] of bottoms) out.set(dancer, median(list) / height);
  return out;
}

/** 站位差里前后方向的权重：前后挪一点在画面里只有几个像素，但对队形的意义和左右挪一大步一样。 */
export const DEPTH_WEIGHT = 5;
/**
 * 两帧算同一个队形的站位差上限（按人高归一，前后加权，所有人取平均）。
 * 三段真机视频上：同一个队形内的帧互相之间 ≤ 0.18，换了队形的 ≥ 0.30。
 */
export const SAME_FORMATION_DISTANCE = 0.22;
/**
 * 单独一个人两帧之间的站位差上限（同样按人高归一、前后乘 5）。
 * 只看平均值时，一个人走到新位置、其余人不动，会被摊薄成很小的站位差而算成同一个队形；所以每个人也要各自在这个范围内。
 */
export const ONE_DANCER_DISTANCE = 0.6;
/** 两个站定段之间没有一帧换位时，合并用的平均站位差上限（比 SAME_FORMATION_DISTANCE 宽）。 */
export const ADJACENT_FORMATION_DISTANCE = 0.3;
/** 比较站位时每个人的脚点先取前后这么多秒内的中位数，压掉检测抖动和起跳（每秒 10 帧时是前后各 2 帧，每秒 1 帧时不起作用）。 */
const POSITION_SMOOTH_SECONDS = 0.2;

/** 每帧里每位舞者的脚点在前后 POSITION_SMOOTH_SECONDS 秒内的中位数。 */
function smoothFootPoints(sorted: NativePoseFrameDetection[]): Map<NativePoseFrameDetection, Map<number, NativePosePoint>> {
  const out = new Map<NativePoseFrameDetection, Map<number, NativePosePoint>>();
  let from = 0;
  let to = 0;
  sorted.forEach((frame, index) => {
    while (sorted[from].timestamp < frame.timestamp - POSITION_SMOOTH_SECONDS - 1e-6) from += 1;
    if (to < index) to = index;
    while (to + 1 < sorted.length && sorted[to + 1].timestamp <= frame.timestamp + POSITION_SMOOTH_SECONDS + 1e-6) to += 1;
    const points = new Map<number, NativePosePoint>();
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let j = from; j <= to; j += 1) {
        const other = sorted[j].persons.find((item) => item.targetDancerId === person.targetDancerId);
        if (!other) continue;
        xs.push(other.footPoint.x);
        ys.push(other.footPoint.y);
      }
      points.set(person.targetDancerId, { x: median(xs), y: median(ys) });
    }
    out.set(frame, points);
  });
  return out;
}

/**
 * 按人高归一时用的「人高」：这位舞者前后 HEIGHT_WINDOW_SECONDS 秒内人框高的 HEIGHT_PERCENTILE 分位。
 * 不用这一帧自己的框高：蹲下、躺地、大跨步时框高会缩到一半甚至更少，按它归一会把脚下没动的人算成走了一大步，
 * 把同一个队形切开（studio-10 第 23–30 秒有人蹲下、第 86–90 秒全体躺地，都被当成了过渡）。
 */
const HEIGHT_WINDOW_SECONDS = 5;
const HEIGHT_PERCENTILE = 0.9;
export type ReferenceHeights = Map<NativePoseFrameDetection, Map<number, number>>;
export function referenceHeights(sorted: NativePoseFrameDetection[]): ReferenceHeights {
  const series = new Map<number, Array<{ t: number; h: number }>>();
  for (const frame of sorted) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const h = person.bbox.y2 - person.bbox.y1;
      if (!(h > 0)) continue;
      const list = series.get(person.targetDancerId) ?? [];
      list.push({ t: frame.timestamp, h });
      series.set(person.targetDancerId, list);
    }
  }
  const lookup = new Map<number, Map<number, number>>();
  for (const [dancer, list] of series) {
    const byTime = new Map<number, number>();
    let from = 0;
    let to = 0;
    list.forEach((sample, index) => {
      while (list[from].t < sample.t - HEIGHT_WINDOW_SECONDS - 1e-6) from += 1;
      if (to < index) to = index;
      while (to + 1 < list.length && list[to + 1].t <= sample.t + HEIGHT_WINDOW_SECONDS + 1e-6) to += 1;
      const heights = list.slice(from, to + 1).map((item) => item.h).sort((a, b) => a - b);
      byTime.set(sample.t, heights[Math.min(heights.length - 1, Math.floor(HEIGHT_PERCENTILE * heights.length))]);
    });
    lookup.set(dancer, byTime);
  }
  const out: ReferenceHeights = new Map();
  for (const frame of sorted) {
    const heights = new Map<number, number>();
    for (const person of frame.persons) {
      const h = person.targetDancerId === undefined ? undefined : lookup.get(person.targetDancerId)?.get(frame.timestamp);
      if (h !== undefined) heights.set(person.targetDancerId!, h);
    }
    out.set(frame, heights);
  }
  return out;
}

/** 相邻抽样帧的典型间隔（秒）；算不出来时按每秒 1 帧。 */
function sampleStep(sorted: NativePoseFrameDetection[]): number {
  const steps = sorted.slice(1).map((frame, index) => frame.timestamp - sorted[index].timestamp).filter((step) => step > 0);
  return steps.length ? median(steps) : 1;
}

/** 均匀挑出至多 limit 个元素（保留首尾）。 */
function evenly<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  return Array.from({ length: limit }, (_, index) => items[Math.round((index * (items.length - 1)) / (limit - 1))]);
}

/**
 * 把抽样帧分成「站定段」，并给每帧一个稳不稳的分数。全部按人高归一，不依赖舞台校准。
 *
 * 站位差 = 每个人脚点（左右取脚踝、上下取框底，先取前后 0.2 秒的中位数）的位移，其中前后方向乘 5，再除以人框高。
 * 一帧与当前这一段里的每一帧比：所有人的平均站位差 ≤ 0.22，并且每个人各自的站位差 ≤ ONE_DANCER_DISTANCE，就接在这一段里；否则另起一段。
 * 换位过程中的帧会各自成为只有一两帧的段，随后被「至少站定 1.5 秒」筛掉。
 * calmness = 与前后帧的最大脚步位移 + 人框形状变化的中位数，越小越稳，用来挑队形的代表画面。
 */
export function frameMotionOf(
  frames: NativePoseFrameDetection[],
  expectedPeople?: number,
): Map<number, FrameMotion> {
  const sorted = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const smoothed = smoothFootPoints(sorted);
  const tall = referenceHeights(sorted);
  // 「隔几帧还能并」按秒算，换抽样率时含义不变（每秒 1 帧时就是 2 帧）。
  const maxGapFrames = Math.max(1, Math.round(MERGE_GAP_SECONDS / sampleStep(sorted)));
  const between = (a: NativePoseFrameDetection, b: NativePoseFrameDetection) => {
    const displacement: number[] = [];
    const moves: Array<{ dx: number; dy: number }> = [];
    const shape: number[] = [];
    for (const person of a.persons) {
      const other = b.persons.find((item) => item.targetDancerId === person.targetDancerId);
      if (!other || person.targetDancerId === undefined) continue;
      const heightA = person.bbox.y2 - person.bbox.y1;
      const heightB = other.bbox.y2 - other.bbox.y1;
      const height = ((tall.get(a)?.get(person.targetDancerId) ?? heightA) + (tall.get(b)?.get(person.targetDancerId) ?? heightB)) / 2;
      if (!(height > 0)) continue;
      const dx = person.footPoint.x - other.footPoint.x;
      const dy = person.footPoint.y - other.footPoint.y;
      displacement.push(Math.hypot(dx, dy) / height);
      const footA = smoothed.get(a)?.get(person.targetDancerId) ?? person.footPoint;
      const footB = smoothed.get(b)?.get(person.targetDancerId) ?? other.footPoint;
      moves.push({ dx: (footA.x - footB.x) / height, dy: (footA.y - footB.y) / height });
      shape.push((Math.abs((person.bbox.x2 - person.bbox.x1) - (other.bbox.x2 - other.bbox.x1)) + Math.abs(heightA - heightB)) / height);
    }
    // 试过「整组一起平移不算换队形」（2026-11-14）：能补上第三段视频 48–73 秒的空档，
    // 但会把用户指出是换位中的画面（第二段 125 秒）重新算成队形，加上限后结果随上限大幅摆动，所以没有采用。
    return displacement.length ? {
      displacement: Math.max(...displacement), shape: median(shape),
      layout: moves.reduce((sum, move) => sum + Math.hypot(move.dx, DEPTH_WEIGHT * move.dy), 0) / moves.length,
      worst: Math.max(...moves.map((move) => Math.hypot(move.dx, DEPTH_WEIGHT * move.dy))),
    } : null;
  };
  const out = new Map<number, FrameMotion>();
  let hold = -1;
  let members: NativePoseFrameDetection[] = [];
  sorted.forEach((frame, index) => {
    const same = members.length > 0 && members.every((member) => {
      const distance = between(frame, member);
      return distance !== null && distance.layout <= SAME_FORMATION_DISTANCE && distance.worst <= ONE_DANCER_DISTANCE;
    });
    if (!same) {
      hold += 1;
      members = [];
    }
    members.push(frame);
    const sides = [index > 0 ? between(frame, sorted[index - 1]) : null, index + 1 < sorted.length ? between(frame, sorted[index + 1]) : null]
      .filter((side): side is NonNullable<ReturnType<typeof between>> => side !== null);
    out.set(frame.timestamp, {
      hold: frame.persons.length === 0 ? null : hold,
      calmness: sides.length
        ? Math.max(...sides.map((side) => side.displacement)) + Math.max(...sides.map((side) => side.shape))
        : Infinity,
    });
  });

  // 同一个站位被一两帧的晃动切成前后两段时并回一段：两段之间最多隔 MERGE_GAP_SECONDS 秒的抽样帧，
  // 且两段的帧两两相比，站位差的中位数仍在「同一个队形」以内。
  const holds: Array<{ id: number; frames: NativePoseFrameDetection[] }> = [];
  for (const frame of sorted) {
    const id = out.get(frame.timestamp)?.hold;
    if (id === null || id === undefined) continue;
    const last = holds[holds.length - 1];
    if (last && last.id === id) last.frames.push(frame);
    else holds.push({ id, frames: [frame] });
  }
  const indexOf = new Map(sorted.map((frame, index) => [frame.timestamp, index]));
  let anchor = 0;
  for (let next = 1; next < holds.length; next += 1) {
    const a = holds[anchor];
    const b = holds[next];
    // 只并本身就够得上队形的两段（各自站满 MERGE_MIN_SECONDS）；一两帧的碎片不并，免得把换位过程吸进来。
    const spans = (hold: { frames: NativePoseFrameDetection[] }) =>
      hold.frames[hold.frames.length - 1].timestamp - hold.frames[0].timestamp + 1e-9 >= MERGE_MIN_SECONDS;
    if (!spans(b)) continue;
    const gap = indexOf.get(b.frames[0].timestamp)! - indexOf.get(a.frames[a.frames.length - 1].timestamp)! - 1;
    // 每秒 10 帧时两段各有几百帧，两两比太慢；各均匀挑至多 40 帧比，中位数不受影响。
    const pairs = evenly(a.frames, 40).flatMap((first) => evenly(b.frames, 40).map((second) => between(first, second)));
    // 试过再加一种「左右没挪、前后顺序没变就并」（2026-11-18）：studio-10 第 50–60 秒是同一排人从 V 字变成一字，
    // studio-08 第 86–88 秒 4 号从前排退回一排，这种只差前后的变化会被并掉，所以没有采用。
    // 两段紧挨着（中间一帧换位都没有）时放宽到 ADJACENT_FORMATION_DISTANCE：这种断点是慢慢挪出来的，
    // 不是走位。开发集上因此并上的有 studio-10 第 87–96 秒（趴地到跪起）、studio-08 第 26–34、99–114 秒
    // （同一排人原地动），对过截图都是同一个队形；studio-08 第 154–161、182–197 秒也会并，没对过截图。
    const layoutLimit = gap === 0 ? ADJACENT_FORMATION_DISTANCE : SAME_FORMATION_DISTANCE;
    if (spans(a) && gap <= maxGapFrames &&
        median(pairs.map((pair) => pair?.layout ?? Infinity)) <= layoutLimit &&
        median(pairs.map((pair) => pair?.worst ?? Infinity)) <= ONE_DANCER_DISTANCE) {
      for (let index = indexOf.get(a.frames[a.frames.length - 1].timestamp)! + 1; index <= indexOf.get(b.frames[b.frames.length - 1].timestamp)!; index += 1) {
        const entry = out.get(sorted[index].timestamp)!;
        if (entry.hold !== null) entry.hold = a.id;
        a.frames.push(sorted[index]);
      }
    } else {
      anchor = next;
    }
  }

  // —— 以下两步只补「没有进任何站定段」的帧，已经成段的站定段成员不变 ——
  let nextHold = hold + 1;
  const holdSpan = new Map<number, { first: number; last: number }>();
  for (const frame of sorted) {
    const id = out.get(frame.timestamp)!.hold;
    if (id === null) continue;
    const span = holdSpan.get(id);
    if (span) span.last = frame.timestamp;
    else holdSpan.set(id, { first: frame.timestamp, last: frame.timestamp });
  }
  const isCore = (id: number | null) => {
    const span = id === null ? undefined : holdSpan.get(id);
    return span !== undefined && span.last - span.first + 1e-9 >= MERGE_MIN_SECONDS;
  };
  const labelledCount = (frame: NativePoseFrameDetection) =>
    frame.persons.filter((person) => person.targetDancerId !== undefined).length;

  // 一路纵队：人都叠在一个身位宽里，镜头只看得见前面一两个。单独成段，哪怕只有一帧。
  if (expectedPeople !== undefined && expectedPeople >= STACK_MIN_PEOPLE) {
    const stacked = sorted.map((frame) => isStackedFrame(frame, expectedPeople));
    const runs: Array<{ start: number; end: number }> = [];
    for (let start = 0; start < sorted.length; start += 1) {
      if (!stacked[start] || (start > 0 && stacked[start - 1])) continue;
      let end = start;
      while (end + 1 < sorted.length && stacked[end + 1]) end += 1;
      // 前后几秒内整组人都还在画面里，才说明少掉的人是被挡住了，而不是还没上场或已经下场。
      const everyoneNear = (from: number, step: -1 | 1) => {
        for (let index = from + step; index >= 0 && index < sorted.length; index += step) {
          if (Math.abs(sorted[index].timestamp - sorted[from].timestamp) > STACK_CONTEXT_SECONDS) return false;
          if (labelledCount(sorted[index]) >= expectedPeople - 1) return true;
        }
        return false;
      };
      // 视频一开头（或到结尾）就是纵队、之前（之后）画面里一个人都没有时，那一侧不要求见过整组人：
      // studio-08 开场 4–12 秒四个人排成一路纵队站在中间，以前因为「之前没见过整组人」被当成了过渡。
      const emptyBefore = sorted.slice(0, start).every((frame) => labelledCount(frame) === 0);
      const emptyAfter = sorted.slice(end + 1).every((frame) => labelledCount(frame) === 0);
      if (!(emptyBefore || everyoneNear(start, -1)) || !(emptyAfter || everyoneNear(end, 1))) continue;
      runs.push({ start, end });
    }
    // 纵队里有人探出身来露个脸（studio-08 第 12–14、17–18 秒）会把一路纵队切成几截。前后两截隔得不到 2 秒、
    // 站在同一条线上（相差不到 0.6 个人高）的，连同中间探身的那几帧并成一个纵队；探身的帧正好用来认出被挡住的是谁。
    const lineOf = (run: { start: number; end: number }) => {
      const people = sorted.slice(run.start, run.end + 1).flatMap((frame) =>
        frame.persons.filter((person) => person.targetDancerId !== undefined));
      return { x: median(people.map((person) => person.footPoint.x)), height: median(people.map((person) => person.bbox.y2 - person.bbox.y1)) };
    };
    const merged: Array<{ start: number; end: number }> = [];
    for (const run of runs) {
      const last = merged[merged.length - 1];
      if (last && sorted[run.start].timestamp - sorted[last.end].timestamp <= MERGE_GAP_SECONDS + 1e-9) {
        const a = lineOf(last);
        const b = lineOf(run);
        if (Math.abs(a.x - b.x) <= ONE_DANCER_DISTANCE * Math.max(a.height, b.height)) {
          last.end = run.end;
          continue;
        }
      }
      merged.push({ ...run });
    }
    for (const run of merged) {
      for (let index = run.start; index <= run.end; index += 1) {
        const entry = out.get(sorted[index].timestamp)!;
        entry.hold = nextHold;
        entry.stack = true;
      }
      nextHold += 1;
    }
  }

  // 原地跳动的队形：位置差超过了「站定」门槛，但谁在谁的左边、谁在谁的前面一直没变，彼此的间距也没怎么变。
  // 这样的连续帧另成一段；紧挨着某个站定段、和它排法相同的，并进那个站定段（只延长时间，不参与算站位）。
  const coreFrames = new Map<number, NativePoseFrameDetection[]>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.stack || entry.hold === null || !isCore(entry.hold)) continue;
    coreFrames.set(entry.hold, [...(coreFrames.get(entry.hold) ?? []), frame]);
  }
  type ArrangementGroup = { id: number; frames: NativePoseFrameDetection[]; core: boolean };
  let group = null as ArrangementGroup | null;
  let pending: NativePoseFrameDetection[] = [];
  const loosePeople = expectedPeople === undefined ? LOOSE_MIN_PEOPLE
    : Math.max(LOOSE_MIN_PEOPLE, expectedPeople - maxHeldDancersFor(expectedPeople));
  const adopt = (frame: NativePoseFrameDetection, id: number) => {
    const entry = out.get(frame.timestamp)!;
    entry.hold = id;
    entry.loose = true;
  };
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.stack) {
      group = null;
      pending = [];
      continue;
    }
    if (entry.hold !== null && !entry.loose && coreFrames.has(entry.hold)) {
      const id = entry.hold;
      if (!group || group.id !== id) {
        const members: NativePoseFrameDetection[] = coreFrames.get(id) ?? [];
        const before: ArrangementGroup | null = group;
        if (before && !before.core && pending.length <= maxGapFrames &&
            before.frames.every((item) => members.every((member) => sameArrangement(item, member, tall)))) {
          [...before.frames, ...pending].forEach((item) => adopt(item, id));
          group = { id, frames: [...before.frames, ...members], core: true };
        } else {
          group = { id, frames: [...members], core: true };
        }
      }
      pending = [];
      continue;
    }
    if (labelledCount(frame) < loosePeople) {
      // 看不清几个人的帧（本来也进不了队形）不参与判断，也不打断；隔得太久就不再接。
      pending.push(frame);
      continue;
    }
    const current: ArrangementGroup | null = group;
    if (current && pending.length <= maxGapFrames && current.frames.every((member) => sameArrangement(frame, member, tall))) {
      [...pending, frame].forEach((item) => adopt(item, current.id));
      current.frames.push(frame);
    } else {
      // 接不上时另起一段。前一段还不够成队形的话，它末尾那几帧只要和这一帧排法相同，就一起带过来：
      // 免得开头一帧还没站好的画面把后面站好的一整段拆散。
      const tooShort = current && !current.core && pending.length <= maxGapFrames &&
        current.frames[current.frames.length - 1].timestamp - current.frames[0].timestamp + 1e-9 < MERGE_MIN_SECONDS;
      const carried: NativePoseFrameDetection[] = [];
      if (current && tooShort) {
        for (let index = current.frames.length - 1; index >= 0 && sameArrangement(frame, current.frames[index], tall); index -= 1) {
          carried.unshift(current.frames[index]);
        }
      }
      group = { id: nextHold, frames: [...carried, frame], core: false };
      [...carried, ...(carried.length > 0 ? pending : []), frame].forEach((item) => adopt(item, nextHold));
      nextHold += 1;
    }
    pending = [];
  }
  collapseDrift(sorted, out, smoothed, tall);
  return out;
}

/** 相邻两个站定段之间最多隔多久（秒）还算「一路慢慢挪过去」；超过就是站定、走位、再站定。 */
const DRIFT_GAP_SECONDS = 0.5;

/**
 * 整组人保持同一个队形慢慢平移（studio-10 第 155–164 秒一排人边跳边往后退），会被切成好几个一模一样的队形。
 * Winter（2026-11-18）：只保留起点和终点。做法：相邻站定段之间几乎没有空档、去掉整组平移后每个人的相对站位没变，
 * 而且每一步整组只挪了一小段（不超过 0.6 个人高），就算同一次漂移；一串漂移里有三段以上时，中间的段改成过渡，只留第一段和最后一段（两端也要是同一个队形）。
 */
function collapseDrift(
  sorted: NativePoseFrameDetection[], out: Map<number, FrameMotion>,
  smoothed: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>, tall: ReferenceHeights,
): void {
  type Hold = { id: number; first: number; last: number; cx: number; cy: number; height: number; place: Map<number, { x: number; y: number }> };
  const byId = new Map<number, NativePoseFrameDetection[]>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.hold === null || entry.stack) continue;
    byId.set(entry.hold, [...(byId.get(entry.hold) ?? []), frame]);
  }
  const holds: Hold[] = [];
  for (const [id, frames] of byId) {
    const first = frames[0].timestamp;
    const last = frames[frames.length - 1].timestamp;
    if (last - first + 1e-9 < MERGE_MIN_SECONDS) continue;
    // 每个人脚点（像素）取中位数，减去整组的平均位置，再除以这一段的人高：整组往后退时人和间距一起变小，除以人高后可比。
    const samples = new Map<number, NativePosePoint[]>();
    const heights: number[] = [];
    for (const frame of frames) {
      for (const person of frame.persons) {
        const dancer = person.targetDancerId;
        if (dancer === undefined) continue;
        heights.push(tall.get(frame)?.get(dancer) ?? person.bbox.y2 - person.bbox.y1);
        samples.set(dancer, [...(samples.get(dancer) ?? []), smoothed.get(frame)?.get(dancer) ?? person.footPoint]);
      }
    }
    const height = median(heights);
    if (samples.size < LOOSE_MIN_PEOPLE || !(height > 0)) continue;
    const raw = new Map([...samples].map(([dancer, list]) => [dancer, { x: median(list.map((p) => p.x)), y: median(list.map((p) => p.y)) }]));
    const cx = [...raw.values()].reduce((sum, p) => sum + p.x, 0) / raw.size;
    const cy = [...raw.values()].reduce((sum, p) => sum + p.y, 0) / raw.size;
    holds.push({ id, first, last, cx, cy, height, place: new Map([...raw].map(([dancer, p]) => [dancer, { x: (p.x - cx) / height, y: (p.y - cy) / height }])) });
  }
  holds.sort((a, b) => a.first - b.first);
  const sameShape = (a: Hold, b: Hold) => {
    const gaps = [...a.place].flatMap(([id, p]) => {
      const q = b.place.get(id);
      return q ? [Math.hypot(p.x - q.x, DEPTH_WEIGHT * (p.y - q.y))] : [];
    });
    return gaps.length >= LOOSE_MIN_PEOPLE && gaps.length === a.place.size && gaps.length === b.place.size &&
      gaps.reduce((sum, value) => sum + value, 0) / gaps.length <= SAME_FORMATION_DISTANCE && Math.max(...gaps) <= ONE_DANCER_DISTANCE;
  };
  // 每一步本身要小：整组挪动不超过「一个人换到新位置」的门槛，只是一步步累积起来才变成了另一个位置。
  // 一步就挪了一大段的，是「站定、走位、再站定」，中间那段要留着。
  const smallStep = (a: Hold, b: Hold) => {
    const height = (a.height + b.height) / 2;
    return Math.hypot((b.cx - a.cx) / height, DEPTH_WEIGHT * (b.cy - a.cy) / height) <= ONE_DANCER_DISTANCE;
  };
  let start = 0;
  while (start < holds.length) {
    let end = start;
    while (end + 1 < holds.length && holds[end + 1].first - holds[end].last <= DRIFT_GAP_SECONDS + 1e-9 && smallStep(holds[end], holds[end + 1]) &&
      sameShape(holds[end], holds[end + 1]) && sameShape(holds[start], holds[end + 1])) end += 1;
    if (end - start >= 2) {
      const middle = new Set(holds.slice(start + 1, end).map((item) => item.id));
      for (const entry of out.values()) {
        if (entry.hold !== null && middle.has(entry.hold)) {
          entry.hold = null;
          entry.loose = false;
        }
      }
    }
    start = end + 1;
  }
}

/** 一帧的动静：所属站定段、稳不稳；loose = 靠「排法没变」并进来的帧；stack = 一路纵队的帧。 */
export interface FrameMotion {
  hold: number | null;
  calmness: number;
  loose?: boolean;
  stack?: boolean;
}

/** 至少要有这么多个编号相同的人，才比较两帧的排法。 */
const LOOSE_MIN_PEOPLE = 3;
/** 两个人左右相差超过这么多（按人高）才算「谁在谁左边」是确定的；前后同理。 */
const ORDER_MARGIN = 0.15;
const DEPTH_MARGIN = 0.06;
/** 去掉整组平移之后，每个人左右位置变化的平均值上限（按人高）。 */
const LOOSE_SPREAD = 0.25;
/** 同上，单独一个人的上限。 */
const LOOSE_ONE_DANCER_SPREAD = 0.6;
/** 一路纵队：至少几个人才判；所有人框并起来不超过多少个人高宽；前后多少秒内要见过整组人。 */
const STACK_MIN_PEOPLE = 4;
const STACK_WIDTH = 0.75;
const STACK_CONTEXT_SECONDS = 3;

/** 两帧的排法是否相同：没有哪两个人明确地换了左右或换了前后，彼此间距也没有明显变化。 */
function sameArrangement(a: NativePoseFrameDetection, b: NativePoseFrameDetection, tall?: ReferenceHeights): boolean {
  const pairs = a.persons.flatMap((person) => {
    const other = person.targetDancerId === undefined ? undefined
      : b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    return other ? [{ a: person, b: other }] : [];
  });
  if (pairs.length < LOOSE_MIN_PEOPLE) return false;
  const heightOf = (frame: NativePoseFrameDetection, person: NativePosePerson) =>
    tall?.get(frame)?.get(person.targetDancerId!) ?? person.bbox.y2 - person.bbox.y1;
  const heightA = median(pairs.map((pair) => heightOf(a, pair.a)));
  const heightB = median(pairs.map((pair) => heightOf(b, pair.b)));
  if (!(heightA > 0) || !(heightB > 0)) return false;
  for (let i = 0; i < pairs.length; i += 1) {
    for (let j = i + 1; j < pairs.length; j += 1) {
      const sideA = (pairs[i].a.footPoint.x - pairs[j].a.footPoint.x) / heightA;
      const sideB = (pairs[i].b.footPoint.x - pairs[j].b.footPoint.x) / heightB;
      if (Math.abs(sideA) > ORDER_MARGIN && Math.abs(sideB) > ORDER_MARGIN && sideA * sideB < 0) return false;
      const depthA = (pairs[i].a.bbox.y2 - pairs[j].a.bbox.y2) / heightA;
      const depthB = (pairs[i].b.bbox.y2 - pairs[j].b.bbox.y2) / heightB;
      if (Math.abs(depthA) > DEPTH_MARGIN && Math.abs(depthB) > DEPTH_MARGIN && depthA * depthB < 0) return false;
    }
  }
  const shifts = pairs.map((pair) => pair.a.footPoint.x / heightA - pair.b.footPoint.x / heightB);
  const mean = shifts.reduce((sum, value) => sum + value, 0) / shifts.length;
  const spread = shifts.map((value) => Math.abs(value - mean));
  // 平均值之外，每个人也各自看：一个人离开整组走远了，平均摊下来可能还在范围内。
  return spread.reduce((sum, value) => sum + value, 0) / spread.length <= LOOSE_SPREAD &&
    Math.max(...spread) <= LOOSE_ONE_DANCER_SPREAD;
}

/** 这一帧是不是一路纵队：有人没被看见，看得见的人框（含没编号的）全挤在一个身位宽里。 */
function isStackedFrame(frame: NativePoseFrameDetection, expectedPeople: number): boolean {
  const persons = frame.persons.filter((person) => person.targetDancerId !== undefined);
  if (persons.length === 0 || persons.length >= expectedPeople) return false;
  const boxes = [
    ...persons.map((person) => person.bbox),
    ...(frame.detectionCandidates ?? []).flatMap((candidate) =>
      candidate.bbox && candidate.confidence >= IDENTITY_MIN_DETECTION_SCORE ? [candidate.bbox] : []),
  ];
  const height = median(persons.map((person) => person.bbox.y2 - person.bbox.y1));
  if (!(height > 0)) return false;
  const width = Math.max(...boxes.map((box) => box.x2)) - Math.min(...boxes.map((box) => box.x1));
  return width <= STACK_WIDTH * height;
}

/** 两个站定段之间最多隔几秒的抽样帧还可以并成一段（每秒 1 帧时是 2 帧，每秒 10 帧时是 20 帧）。 */
const MERGE_GAP_SECONDS = 2;
const MERGE_MIN_SECONDS = 1.5;

export interface AnchoredRunInput {
  detection: VideoDetectionResult;
  inputUri: string;
  expectedPeople: number;
  labels: IdentityLabel[];
  anchorTimes: number[];
  usableClicks: number[];
  consistencyCuts: number;
  precheck: IdentityPrecheck;
  tier: IdentityPrecheckTier;
  /** 这次推断有没有用服装颜色；不传视为用了（旧行为）。 */
  colourCues?: boolean;
  /** 主模型的跟踪方式；不传就不记。 */
  tracking?: "auto" | "tracker" | "conservative";
  /** 每位舞者第一次被点到的位置（归一化），按编号排列。 */
  targetPoints: NativePosePoint[];
  calibration: StageCalibration | null;
  sampleFps?: number;
  maxFormations?: number;
  minStableSeconds?: number;
}

/** 身份结果 → 队形分析结果（预览）。 */
export function buildAnchoredAnalysisRun(input: AnchoredRunInput): AutoFormationAnalysisRun {
  const sampleFps = input.sampleFps ?? ANALYSIS_SAMPLE_FPS;
  const frames = fillUnlabelledByElimination(
    buildIdentityPoseFrames(input.detection, input.labels, input.expectedPeople, sampleFps), input.expectedPeople);
  const motion = frameMotionOf(frames, input.expectedPeople);
  const identity: IdentityRunMeta = {
    method: IDENTITY_METHOD,
    detectionSource: input.detection.source,
    detectionFps: input.detection.detectionFps,
    colourCues: input.colourCues !== false,
    ...(input.tracking ? { tracking: input.tracking } : {}),
    anchorTimes: [...input.anchorTimes],
    usableClicks: [...input.usableClicks],
    precheck: {
      S: input.precheck.S, C: input.precheck.C, U: input.precheck.U, X: input.precheck.X,
      comparablePairs: input.precheck.comparablePairs, tier: input.tier,
    },
    labelsBySource: countLabelsBySource(input.labels),
    consistencyCuts: input.consistencyCuts,
    corrections: [],
  };
  return withRegularShapes(buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: input.expectedPeople,
    sampleFps,
    maxFormations: input.maxFormations ?? MAX_FORMATIONS,
    minStableSeconds: input.minStableSeconds ?? 1.5,
    calibration: input.calibration,
    platform: input.detection.platform,
    model: input.detection.model,
    engine: input.detection.engine,
    ...(input.detection.processingTimeSeconds !== undefined
      ? { processingTimeSeconds: input.detection.processingTimeSeconds } : {}),
    nativeDiagnostics: {
      source: input.detection.source,
      inputUri: input.inputUri,
      durationSeconds: input.detection.durationSeconds,
      attemptedFrameCount: Math.max(Math.ceil(input.detection.durationSeconds * sampleFps), frames.length),
      decodedFrameCount: frames.length,
      frameExtractionFailureCount: 0,
      imageSize: { ...input.detection.imageSize },
      frameExtractionFailures: [],
    },
    targetPoints: input.targetPoints,
    targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(input.expectedPeople),
    clampToStage: true,
    frameMotion: (timestamp) => motion.get(timestamp),
    identity,
    }));
}

/** 在预览结果上做一次对调并重新生成队形；不是身份阶段产出的结果或编号无效时原样返回。 */
export function rebuildWithSwap(
  run: AutoFormationAnalysisRun,
  calibration: StageCalibration | null,
  time: number,
  a: number,
  b: number,
  options: {
    maxFormations?: number; minStableSeconds?: number;
    /** 用户眼下看到的队形与过渡（采用后是作品里的那份）；不给时用 run 自己的。已确认的状态从这里带回。 */
    current?: { formations: Formation[]; transitions: AutoFormationAnalysisRun["formationTransitions"] };
  } = {},
): AutoFormationAnalysisRun {
  const valid = (id: number) => Number.isInteger(id) && id >= 1 && id <= run.expectedPeople;
  if (!run.identity || !run.targetPoints || !valid(a) || !valid(b) || a === b || !Number.isFinite(time)) return run;
  const swapped = swapDancersFrom(run.frames, time, a, b);
  const motion = frameMotionOf(swapped, run.expectedPeople);
  return carryReviewState(run, options.current ?? { formations: run.formations, transitions: run.formationTransitions }, time,
    withRegularShapes(buildAutoFormationAnalysisRun({
    frames: swapped,
    expectedPeople: run.expectedPeople,
    sampleFps: run.sampleFps,
    maxFormations: options.maxFormations ?? MAX_FORMATIONS,
    minStableSeconds: options.minStableSeconds ?? 1.5,
    calibration,
    platform: run.platform,
    model: run.model,
    engine: run.engine,
    ...(run.processingTimeSeconds !== undefined ? { processingTimeSeconds: run.processingTimeSeconds } : {}),
    ...(run.nativeDiagnostics ? { nativeDiagnostics: run.nativeDiagnostics } : {}),
    targetPoints: run.targetPoints,
    targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(run.expectedPeople),
    clampToStage: true,
    frameMotion: (timestamp) => motion.get(timestamp),
    identity: withCorrection(run.identity, time, a, b),
    })));
}

/** a 号与 b 号互换站位（位置、前后层、跟踪信息）；编号、名字、颜色不动。两人缺一个时原样返回。 */
export function swapDancerPlacement(dancers: FormationDancer[], a: number, b: number): FormationDancer[] {
  const da = dancers.find((d) => d.id === a);
  const db = dancers.find((d) => d.id === b);
  if (!da || !db) return dancers;
  const placement = (d: FormationDancer) => ({
    x: d.x, y: d.y, depthLayer: d.depthLayer, depthUncertain: d.depthUncertain,
    trackId: d.trackId, trackingState: d.trackingState, identityConfidence: d.identityConfidence,
  });
  const clean = (d: FormationDancer) => {
    const out = { ...d } as Record<string, unknown>;
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    return out as unknown as FormationDancer;
  };
  return dancers.map((d) => d.id === a ? clean({ ...d, ...placement(db) })
    : d.id === b ? clean({ ...d, ...placement(da) }) : d);
}

/**
 * 只在一个队形里对调两人（用户说「这个队形里 3 号和 5 号反了」）：队形和站定段里的两人站位互换，
 * 这段站定时间内的逐帧编号也一起换，之后再「从此起对调」重建时不会把这次改动冲掉。其余队形不动。
 */
export function swapInFormation(run: AutoFormationAnalysisRun, formationId: string, a: number, b: number): AutoFormationAnalysisRun {
  const formation = run.formations.find((item) => item.formationId === formationId);
  if (a === b || !formation || !formation.dancers.some((d) => d.id === a) || !formation.dancers.some((d) => d.id === b)) return run;
  const segment = run.segments.find((item) => item.linkedFormationId === formationId);
  const frames = segment
    ? swapDancersFrom(run.frames, segment.startTime, a, b).map((frame, index) =>
        frame.timestamp - 1e-6 > segment.endTime ? run.frames[index] : frame)
    : run.frames;
  return {
    ...run,
    frames,
    formations: run.formations.map((item) => item.formationId === formationId
      ? { ...item, dancers: swapDancerPlacement(item.dancers, a, b) } : item),
    segments: run.segments.map((item) => item.linkedFormationId === formationId
      ? { ...item, dancers: swapDancerPlacement(item.dancers, a, b) } : item),
  };
}

/** 一个人在队形站定时段里有直接编号（不是排除法补的、也不是没看见）的帧少于这个比例，就算这个人的编号没把握。 */
export const IDENTITY_DOUBT_SHARE = 0.5;

/**
 * 每个队形里编号没把握的人（队形 id → 编号，从小到大）。复核时只请用户看这些，其余不打扰。
 * 开发集（studio-10 / studio-08）上约五分之一的队形会被标出来。
 */
export function identityDoubts(run: AutoFormationAnalysisRun | null | undefined): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!run?.identity) return out;
  const byTime = new Map(run.frames.map((frame) => [frame.timestamp, frame]));
  for (const segment of run.segments) {
    const frames = segment.sourceFrameTimestamps.flatMap((time) => byTime.get(time) ?? []);
    if (frames.length === 0) continue;
    const doubtful: number[] = [];
    for (let dancer = 1; dancer <= run.expectedPeople; dancer += 1) {
      const sure = frames.filter((frame) => frame.persons.some((person) =>
        person.targetDancerId === dancer && person.trackingState !== "lost" && (person.identityConfidence ?? 0) >= 1)).length;
      if (sure < frames.length * IDENTITY_DOUBT_SHARE) doubtful.push(dancer);
    }
    if (doubtful.length > 0) out.set(segment.linkedFormationId, doubtful);
  }
  return out;
}

/**
 * 采用之后还能不能对调编号：采用的是身份识别的结果，作品里的队形还是它生成的那些、一个都没手动改过。
 * 手动改过以后再对调会把改动冲掉，所以不允许。
 */
export function canSwapAppliedAnalysis(state: {
  autoAnalysis: AutoFormationAnalysisRun | null;
  choreography: { formations: Formation[] };
}): boolean {
  const applied = state.autoAnalysis;
  if (!applied?.identity || !applied.targetPoints || applied.applicationStatus !== "applied") return false;
  const ids = new Set(applied.formations.map((formation) => formation.formationId));
  return state.choreography.formations.length > 0 && state.choreography.formations.length === ids.size &&
    state.choreography.formations.every((formation) => ids.has(formation.formationId) && !formation.isManuallyEdited);
}

const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.02;

/**
 * 对调只影响 time 之后的画面。重建后把 time 之前的状态带回来：
 * 用户删掉的队形不再回来；站定时段没变的队形沿用原来的确认状态；时段没变的过渡同理。
 * time 之后的队形是重新生成的，一律按新结果（需要重新确认）。
 */
function carryReviewState(
  before: AutoFormationAnalysisRun,
  current: { formations: Formation[]; transitions: AutoFormationAnalysisRun["formationTransitions"] },
  time: number,
  rebuilt: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  const removed = before.identity?.removedSpans ?? [];
  let run = rebuilt;
  for (const segment of rebuilt.segments) {
    if (segment.endTime < time && removed.some((span) =>
      segment.representativeTime >= span.start - 0.02 && segment.representativeTime <= span.end + 0.02)) {
      run = withoutFormation(run, segment.linkedFormationId);
    }
  }
  const oldSegmentOf = new Map(before.segments.map((segment) => [segment.linkedFormationId, segment]));
  const oldFormations = current.formations.flatMap((formation) => {
    const segment = oldSegmentOf.get(formation.formationId);
    return segment ? [{ formation, segment }] : [];
  });
  const segmentOf = new Map(run.segments.map((segment) => [segment.linkedFormationId, segment]));
  const confirmed = new Set<string>();
  const formations = run.formations.map((formation) => {
    const segment = segmentOf.get(formation.formationId);
    if (!segment || segment.endTime >= time || !formation.needsReview) return formation;
    const old = oldFormations.find((item) =>
      sameTime(item.segment.startTime, segment.startTime) && sameTime(item.segment.endTime, segment.endTime));
    if (!old || old.formation.needsReview) return formation;
    confirmed.add(formation.formationId);
    return { ...formation, needsReview: false };
  });
  return {
    ...run,
    formations,
    segments: run.segments.map((segment) => confirmed.has(segment.linkedFormationId) ? { ...segment, needsReview: false } : segment),
    formationTransitions: run.formationTransitions.map((transition) => {
      if (transition.endTime >= time || !transition.needsReview) return transition;
      const old = current.transitions.find((item) =>
        sameTime(item.startTime, transition.startTime) && sameTime(item.endTime, transition.endTime));
      return old && !old.needsReview ? { ...transition, needsReview: false } : transition;
    }),
    ...(run.identity ? { identity: { ...run.identity, ...(removed.length ? { removedSpans: removed } : {}) } } : {}),
  };
}

/**
 * 从一次识别结果里去掉一个队形（用户说它不对）：连同它的站定段、时间标记和进出它的过渡一起去掉，
 * 其余队形按顺序重新编号命名。逐帧数据不动。
 */
export function withoutFormation(run: AutoFormationAnalysisRun, formationId: string): AutoFormationAnalysisRun {
  if (!run.formations.some((formation) => formation.formationId === formationId)) return run;
  const formations = run.formations
    .filter((formation) => formation.formationId !== formationId)
    .map((formation, index) => ({
      ...formation,
      name: /^队形 \d+ · /.test(formation.name) ? formation.name.replace(/^队形 \d+/, `队形 ${index + 1}`) : formation.name,
    }));
  const gone = run.segments.find((segment) => segment.linkedFormationId === formationId);
  return {
    ...run,
    ...(run.identity && gone ? { identity: {
      ...run.identity,
      removedSpans: [...(run.identity.removedSpans ?? []), { start: gone.startTime, end: gone.endTime }],
    } } : {}),
    formations,
    segments: run.segments.filter((segment) => segment.linkedFormationId !== formationId),
    formationMarkers: run.formationMarkers.filter((marker) => marker.linkedFormationId !== formationId),
    formationTransitions: run.formationTransitions.filter((transition) =>
      transition.fromFormationId !== formationId && transition.toFormationId !== formationId),
  };
}

/** 两个队形之间没有队形的时段（含开头到第一个队形、最后一个队形到结尾），只列不短于 minSeconds 的。 */
export function formationGaps(
  run: Pick<AutoFormationAnalysisRun, "segments" | "nativeDiagnostics">,
  minSeconds = 8,
): Array<{ start: number; end: number }> {
  const segments = [...run.segments].sort((a, b) => a.startTime - b.startTime);
  const duration = run.nativeDiagnostics?.durationSeconds ?? segments[segments.length - 1]?.endTime ?? 0;
  const edges = [0, ...segments.flatMap((segment) => [segment.startTime, segment.endTime]), duration];
  const gaps: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < edges.length; index += 2) {
    if (edges[index + 1] - edges[index] >= minSeconds) gaps.push({ start: edges[index], end: edges[index + 1] });
  }
  return gaps;
}

export type SnapshotFailure = "not-identity" | "not-everyone-visible";

type MomentFormation = {
  formation: Formation;
  segment: AutoFormationAnalysisRun["segments"][number];
  marker: AutoFormationAnalysisRun["formationMarkers"][number];
};

/**
 * 视频这一刻每个人的位置做成一个队形：用这一刻识别到的每个人的位置（不要求站定）。
 * 自动分段只取站定满 1.5 秒的时段，一直在走位的片段（副歌等）不会出队形；用户可以自己挑一刻存下来。
 * 这一刻必须每个人都有编号（含排除法补上的）。这一刻是不是已经属于某个队形由 planMomentSave 判断。
 */
function formationFromMoment(
  run: AutoFormationAnalysisRun,
  calibration: StageCalibration | null,
  time: number,
): MomentFormation | { failure: SnapshotFailure } {
  if (!run.identity || !run.targetPoints || !Number.isFinite(time)) return { failure: "not-identity" };
  const step = 1 / run.sampleFps;
  const frame = run.frames.reduce<NativePoseFrameDetection | null>((best, item) =>
    Math.abs(item.timestamp - time) <= step * 0.6 && (!best || Math.abs(item.timestamp - time) < Math.abs(best.timestamp - time))
      ? item : best, null);
  const seen = new Set(frame?.persons.map((person) => person.targetDancerId));
  if (!frame || Array.from({ length: run.expectedPeople }, (_, index) => index + 1).some((dancer) => !seen.has(dancer))) {
    return { failure: "not-everyone-visible" };
  }
  // 借用正常的生成流程：把这一帧当成站定两帧的一段，得到舞台位置、形状和名字。
  const mini = withRegularShapes(buildAutoFormationAnalysisRun({
    frames: [frame, { ...frame, timestamp: frame.timestamp + step }],
    expectedPeople: run.expectedPeople, sampleFps: run.sampleFps, maxFormations: 1, minStableSeconds: 0,
    calibration, platform: run.platform, model: run.model, engine: run.engine,
    targetPoints: run.targetPoints, targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(run.expectedPeople), clampToStage: true,
    frameMotion: () => ({ hold: 0, calmness: 0 }),
    // 位置用整段识别的地面透视和比例尺，和已有的队形对得上。
    groundFrames: run.frames,
  }), run.frames);
  const made = mini.formations[0];
  if (!made || !mini.segments[0]) return { failure: "not-everyone-visible" };
  const key = Math.round(frame.timestamp * 100);
  const formationId = `auto-form-snap-${key}`;
  const timestamp = Math.round(frame.timestamp * 100) / 100;
  return {
    formation: { ...made, formationId, videoTime: timestamp },
    segment: {
      ...mini.segments[0], segmentId: `auto-segment-snap-${key}`, linkedFormationId: formationId,
      startTime: timestamp, endTime: timestamp, representativeTime: timestamp, sourceFrameTimestamps: [timestamp],
    },
    marker: { ...mini.formationMarkers[0], markerId: `auto-marker-snap-${key}`, time: timestamp, linkedFormationId: formationId },
  };
}

/** 把 planMomentSave 的 insert 结果按时间插进一次识别结果（预览）里，并重排「队形 N」。 */
export function withMomentInserted(run: AutoFormationAnalysisRun, snapshot: MomentFormation): { run: AutoFormationAnalysisRun; formationId: string } {
  const formations = [...run.formations, snapshot.formation].sort((a, b) => a.videoTime - b.videoTime)
    .map((formation, index) => ({
      ...formation,
      name: /^队形 \d+ · /.test(formation.name) ? formation.name.replace(/^队形 \d+/, `队形 ${index + 1}`) : formation.name,
    }));
  return {
    formationId: snapshot.formation.formationId,
    run: {
      ...run,
      formations,
      segments: [...run.segments, snapshot.segment].sort((a, b) => a.startTime - b.startTime),
      formationMarkers: [...run.formationMarkers, snapshot.marker].sort((a, b) => a.time - b.time),
    },
  };
}

/**
 * 「存此刻」要做的事。复核页一选队形就把视频停在那个队形的时刻上，所以「存此刻」最常见的情形是
 * 这一刻已经属于某个队形：这时不能再新建（会和它撞在同一时刻），改成用这一刻的站位替换它。
 * - insert：这一刻还不属于任何队形，新建一个（formation 之外带上它的站定段和时间条标记，预览里要一起插）。
 * - replace：这一刻落在 target 的站定段里（前后各宽 0.5 秒），或离 target 的时刻不到 minGap 秒。
 *   dancers 是替换后的舞者：位置取这一刻识别到的，名字、颜色沿用 target 里同号的人；
 *   这一刻没有的人（手动加的）留在原位。
 * 这一刻有人没认出来时仍然存不了（not-everyone-visible）。
 */
export type MomentSave =
  | ({ kind: "insert" } & MomentFormation)
  | { kind: "replace"; target: Formation; dancers: FormationDancer[] }
  | { failure: SnapshotFailure };

export function planMomentSave(
  run: AutoFormationAnalysisRun,
  formations: Formation[],
  calibration: StageCalibration | null,
  time: number,
  minGap: number,
): MomentSave {
  if (!run.identity || !run.targetPoints || !Number.isFinite(time)) return { failure: "not-identity" };
  const target = formationOwningMoment(formations, run.segments, time, minGap);
  const made = formationFromMoment(run, calibration, time);
  if ("failure" in made) return made;
  if (!target) {
    // 这一刻在一个已经删掉的队形的站定段里：没有队形会被撞上，照常新建。
    return { kind: "insert", ...made };
  }
  const previous = new Map(target.dancers.map((dancer) => [dancer.id, dancer]));
  const fresh = new Set(made.formation.dancers.map((dancer) => dancer.id));
  const dancers = [
    ...made.formation.dancers.map((dancer) => {
      const before = previous.get(dancer.id);
      return before ? { ...dancer, name: before.name, ...(before.color ? { color: before.color } : {}) } : dancer;
    }),
    ...target.dancers.filter((dancer) => !fresh.has(dancer.id)),
  ];
  return { kind: "replace", target, dancers };
}

/** time 属于哪个队形：先看识别出来的站定段（前后各宽 0.5 秒），再看离哪个队形的时刻不到 minGap 秒；都不是时 null。 */
export function formationOwningMoment(
  formations: Formation[],
  segments: AutoFormationAnalysisRun["segments"],
  time: number,
  minGap: number,
): Formation | null {
  const byId = new Map(formations.map((formation) => [formation.formationId, formation]));
  const nearest = (candidates: Formation[]) => candidates.reduce<Formation | null>((best, formation) =>
    !best || Math.abs(formation.videoTime - time) < Math.abs(best.videoTime - time) ? formation : best, null);
  const inside = (start: number, end: number, value: number) => value >= start - 0.5 && value <= end + 0.5;
  // 时间被手动改到站定段外面的队形不再认这一段（和时间条的画法一致）。
  const held = segments
    .filter((segment) => inside(segment.startTime, segment.endTime, time))
    .map((segment) => {
      const formation = byId.get(segment.linkedFormationId);
      return formation && inside(segment.startTime, segment.endTime, formation.videoTime) ? formation : undefined;
    })
    .filter((formation): formation is Formation => formation !== undefined);
  return nearest(held) ?? nearest(formations.filter((formation) => Math.abs(formation.videoTime - time) < minGap));
}

/** 预览里把一个队形的舞者换掉（形状、自动名字跟着重算）；没有这个队形时原样返回。 */
export function withFormationDancers(
  run: AutoFormationAnalysisRun,
  formationId: string,
  dancers: FormationDancer[],
): AutoFormationAnalysisRun {
  if (!run.formations.some((formation) => formation.formationId === formationId)) return run;
  return {
    ...run,
    formations: run.formations.map((formation) =>
      formation.formationId === formationId ? withShapeOfDancers(formation, dancers) : formation),
  };
}
