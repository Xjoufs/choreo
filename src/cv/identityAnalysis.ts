/**
 * 身份结果 → 队形分析结果（预览）的总入口 buildAnchoredAnalysisRun。
 * 各步在旁边的文件里：identityFrames.ts（拼帧、补号）→ holdSegmentation.ts（切队形）→
 * autoFormationAnalysis.ts（换算舞台坐标、出队形）→ 本文件的 withRegularShapes（归整形状）。
 * 预览出来以后的改错在 runCorrections.ts，预检分档在 precheckVerdict.ts。
 */
import {
  analyzeSegmentDepths,
  buildAutoFormationAnalysisRun,
  mergeSimilarNeighbours,
  unclampedStagePositionsForSegment,
  type StageLateral,
} from "./autoFormationAnalysis";
import { addUnidentifiedHolds, ENABLE_UNIDENTIFIED_HOLDS } from "./unidentifiedHolds";
import { withRecognisedSize } from "./recognisedSize";
import { UNCERTAIN_WEIGHT, regularizeFormation } from "./formationShape";
import { generateTemplate } from "./formationTemplates";
import { estimateGroundPlane } from "./groundPlane";
import { round2 } from "../utils/collections";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import type { IdentityLabel, IdentityPrecheck } from "./identity";
import type { VideoDetectionResult } from "../types/videoDetection";
import type { StageCalibration } from "../types";
import type { Formation, FormationReviewReason } from "../types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, IdentityRunMeta, NativePoseAnalysisDiagnostics, NativePoseFrameDetection, NativePosePoint } from "../types/nativePose";
import { type IdentityPrecheckTier } from "./precheckVerdict";
import { IDENTITY_MIN_DETECTION_SCORE, buildIdentityPoseFrames, countLabelsBySource, fillUnlabelledByElimination } from "./identityFrames";
import { columnOrderOf, estimateFootDepthError, frameMotionOf, maxHeldDancersFor, referenceHeights, type FrameMotion } from "./holdSegmentation";

/** 识别设计的名称；颜色描述子替代了研究里的 OSNet，见 docs/video-identity-import.md。 */
export const IDENTITY_METHOD = "anchored-offline-colour-v1" as const;

/** 队形数量上限。按时间顺序截断，取小了会丢掉后半段（真机 209 秒的视频正好撞到旧的 16）。 */
export const MAX_FORMATIONS = 80;

/**
 * 队形分析的抽样率：每 0.1 秒一帧，与原生检测（10 Hz）相同，所以不增加手机上的检测量。
 * 以前每秒 1 帧，加上「至少站定 1.5 秒」，一个队形实际要站满 2–3 秒才认得出，短的队形都被当成了过渡。
 */
export const ANALYSIS_SAMPLE_FPS = 10;

/** 被挡 / 蹲下（同段有干净帧补好的）、中度前景交叠、框高与脚点前后矛盾的人，配准时的权重。 */
export const SHAKY_WEIGHT = 0.6;

/**
 * 派活单 B4：被旧位置顶上（lost）超过这么多秒的人不参与模板配对：先用其余人配出最好的模板，再把他放进离他旧位置最近的空槽位，
 * 队形标待确认（原因 occluded）。未命名编舞(5) 卡 5：4 号 27.5–43.2 秒一直没编号，沿用 27.3 秒的旧位置 10 秒，
 * 旧点占了前排中间，把 3 号挤到右边，前 3 后 2 被顺序约束拒掉。
 */
export const LOST_EXCLUDE_SECONDS = 1;

export interface WithRegularShapesOptions {
  /**
   * 严格口径（派活单 A）：站位左右用脚点（rawDancers 必须来自 stageLateral = "foot" 的 run）、判像不像不放宽、不排除缺人。
   * 只给合并时挑代表段认形状用（segmentShapeOf）。
   */
  strict?: boolean;
}

/** 这位舞者在 time（含）之前最后一次被认出来（有框、没丢）的时刻；从没出现过返回 -Infinity。 */
function lastSeenBefore(sortedFrames: NativePoseFrameDetection[], dancerId: number, time: number): number {
  let lo = 0;
  let hi = sortedFrames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedFrames[mid].timestamp <= time + 1e-6) lo = mid + 1;
    else hi = mid;
  }
  for (let k = lo - 1; k >= 0; k -= 1) {
    if (sortedFrames[k].persons.some((person) => person.targetDancerId === dancerId && person.trackingState !== "lost")) {
      return sortedFrames[k].timestamp;
    }
  }
  return -Infinity;
}

/**
 * reviewReasons 里 occluded 那一条加上这些人（没有就新加一条），shape 那一条仍排最后。
 * wholeIds：其中一直看不见、站位只能估的人（记进 whole / wholeDancerIds，复核页说「一直被挡住」）。
 * 这些人显示的这一刻就有问题，从 nearby（合并进来的相邻几段里被挡 / 蹲下过，收尾 F4）里拿掉，那一条空了就去掉。
 */
export function withOccludedReason(reasons: FormationReviewReason[] | undefined, ids: number[], wholeIds: number[] = []): FormationReviewReason[] {
  const now = new Set(ids);
  const list = (reasons ?? []).flatMap((reason) => {
    if (reason.kind !== "nearby") return [reason];
    const rest = reason.dancerIds.filter((id) => !now.has(id));
    return rest.length > 0 ? [{ ...reason, dancerIds: rest }] : [];
  });
  const sorted = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
  const at = list.findIndex((reason) => reason.kind === "occluded");
  if (at >= 0) {
    const previous = list[at];
    list[at] = { ...previous, dancerIds: sorted([...previous.dancerIds, ...ids]) };
    if (wholeIds.length > 0) {
      const previousWhole = Array.isArray(previous.wholeDancerIds) ? previous.wholeDancerIds : previous.whole ? previous.dancerIds : [];
      list[at] = { ...list[at], whole: true, wholeDancerIds: sorted([...previousWhole, ...wholeIds]) };
    }
    return list;
  }
  const reason: FormationReviewReason = {
    kind: "occluded",
    dancerIds: sorted(ids),
    ...(wholeIds.length > 0 ? { whole: true, wholeDancerIds: sorted(wholeIds) } : {}),
  };
  const shapeAt = list.findIndex((item) => item.kind === "shape" || item.kind === "nearby");
  if (shapeAt >= 0) list.splice(shapeAt, 0, reason);
  else list.push(reason);
  return list;
}

/** 原画框中心的横向跨度，按同帧中位框高归一，避开舞台深度估计和模板缩放的影响。 */
function hasWideObservedFormation(frames: NativePoseFrameDetection[], segment: AutoFormationSegment): boolean {
  let wide = 0, observed = 0;
  for (const frame of frames) {
    if (frame.timestamp < segment.startTime - 0.005 || frame.timestamp > segment.endTime + 0.005) continue;
    const people = frame.persons.filter((p) => p.targetDancerId !== undefined && p.bbox.y2 > p.bbox.y1);
    if (people.length < 2) continue;
    const heights = people.map((p) => p.bbox.y2 - p.bbox.y1).sort((a, b) => a - b);
    const mid = Math.floor(heights.length / 2);
    const height = (heights[mid] + heights[Math.floor((heights.length - 1) / 2)]) / 2;
    const xs = people.map((p) => (p.bbox.x1 + p.bbox.x2) / 2);
    if (Math.max(...xs) - Math.min(...xs) > 1.5 * height) wide++;
    observed++;
  }
  return wide > observed / 2;
}

/**
 * 把每个队形吸附到标准队形模板上（formationTemplates.ts，居中到舞台正中）并写上形状名；只动位置，不动编号。
 * 这一步出来的是模板的固定大小，宽和深照识别到的画在 recognisedSize.ts（装配的最后一步）。
 * 先把原始站位存进 rawDancers，再写吸附后的 dancers。最好的模板也不像的：dancers 保持原样，记作自由队形，
 * 标「形状待确认」（reviewReasons 里 kind = "shape"，排在其它原因后面）。
 * 位置不可靠的人（丢失、整段兜底）只降权（0.25），被挡 / 蹲下的降权（0.6），不再因为有把握的人少就整段不归整。
 * B4：靠旧位置顶上超过 LOST_EXCLUDE_SECONDS 秒的人不参与配对，最后放进离他旧位置最近的空槽位，队形标待确认（occluded）。
 */
export function withRegularShapes(
  run: AutoFormationAnalysisRun,
  /** 估计地面透视用的帧；缺省就是 run.frames（只拿一小段帧重算时传整段识别的帧）。 */
  groundFrames: NativePoseFrameDetection[] | undefined,
  /**
   * 舞台校准，必须和生成 run 时用的是同一份（没有就传 null）：有手动标定时，模板配准使用不夹边的单应舞台坐标，
   * 不把标定区外的人压成贴边一条线。必填：漏传会让贴边的人改用地面估计坐标、和其余人的标定坐标混在一起（审查 45 必须改 3）。
   */
  calibration: StageCalibration | null,
  options: WithRegularShapesOptions = {},
): AutoFormationAnalysisRun {
  const strict = options.strict === true;
  const snapped = new Map<string, Formation["dancers"]>();
  const columnReview = new Map<string, { review: boolean; reasons: FormationReviewReason[] }>();
  const shapeReview = new Map<string, FormationReviewReason[]>();
  const segmentOf = new Map(run.segments.map((segment) => [segment.linkedFormationId, segment]));
  const sortedFrames = [...run.frames].sort((a, b) => a.timestamp - b.timestamp);
  const tall = referenceHeights(sortedFrames);
  const ground = estimateGroundPlane(groundFrames ?? sortedFrames);
  const videoDepthError = estimateFootDepthError(sortedFrames, run.segments, tall);
  const formations = run.formations.map((formation, index) => {
    if (formation.rawDancers?.some(dancer => dancer.unidentified)) {
      // 匿名卡按代表帧的整组实测站位吸附，不能按占位号查询编号轨迹。
      return formation;
    }
    const segment = segmentOf.get(formation.formationId);
    const analyzed = segment
      ? analyzeSegmentDepths(sortedFrames, segment, tall, ground, videoDepthError)
      : null;
    const depth = analyzed ? analyzed.relDepths : new Map<number, number>();
    const far = analyzed ? analyzed.groundDepths : new Map<number, number>();
    const heightDisagreeIds = analyzed ? analyzed.heightDisagreeIds : new Set<number>();
    // 原始识别站位（已经归整过的结果再跑一次时用它，不在吸附后的站位上再吸附）。
    const raw = (formation.rawDancers ?? formation.dancers).map((dancer) => ({ ...dancer }));
    if (segment?.stacked) {
      // 一路纵队：所有人排成标准一列（居中），按离镜头远近排（columnOrderOf，派活单 D1）。看得见的人用纵队里的脚点；
      // 被挡住的人用纵队散开后（或排成纵队前）几秒内第一次露面、而且就站在这条线附近时的脚点倒推（不收借来的框、
      // 不收和别人重叠的框）；一直看得见的领头人前面不排推出来的人。推不出来的人排在最后；有人是推出来的或推不出来，
      // 整个队形标待确认。纵队窗口按 ±半个采样间隔对齐帧（审查第 2 轮 S9）。
      const column = columnOrderOf(run.frames, segment.startTime, segment.endTime, formation.dancers.map((dancer) => dancer.id), run.sampleFps);
      const order = column.order.map((id) => formation.dancers.find((dancer) => dancer.id === id)!).filter(Boolean);
      // 标准一列（居中 x = 50），从前到后按 order 占槽位。
      const slots = generateTemplate(`column-${order.length}`, order.length) ?? [];
      const dancers = formation.dancers.map((dancer) => {
        const slot = slots[order.findIndex((item) => item.id === dancer.id)] ?? { x: 50, y: 50 };
        return { ...dancer, x: slot.x, y: slot.y, depthLayer: getDepthLayerForStageY(slot.y) };
      });
      // 一列的待确认（审查第 2 轮 S7）：有人是推出来的或推不出来，或者段上记着一列以外的原因（排除法补号、挤成一团后
      // 推断的编号——groupToSegment 记成 identity；审查第 1 轮必须改 3：这些不能被「纵队里都看得见」洗掉）。
      // 不和 formation.needsReview 取或：纵队段因为 stacked、纵队里有人看不见（heldDancers > 0）恒为待确认，取或就成了恒真。
      // 推出来 / 推不出来的人记一条 occluded（推不出来的记 whole：站位是估的），复核页显示「X 号当时被挡住」。
      const hidden = [...column.inferred, ...column.unknown];
      const reasons = hidden.length > 0
        ? withOccludedReason(formation.reviewReasons, hidden, column.unknown)
        : [...(formation.reviewReasons ?? [])];
      const review = reasons.length > 0;
      snapped.set(formation.formationId, dancers);
      columnReview.set(formation.formationId, { review, reasons });
      const { reviewReasons: _previous, ...rest } = formation;
      return {
        ...rest, rawDancers: raw, dancers, shape: "column" as const, shapeRows: order.map(() => 1),
        templateId: `column-${order.length}`,
        needsReview: review, ...(reasons.length > 0 ? { reviewReasons: reasons } : {}), name: `队形 ${index + 1} · 一列`,
      };
    }
    // 位置不可靠：没检测到（lost）或全段无干净帧兜底（whole / wholeDancerIds）→ 0.25；
    // 被挡 / 蹲下但同段干净帧补好了、中度前景交叠（> 0.25）、框高与脚点前后矛盾 → 0.6。
    // 合并后的段上 occluded / posture 只有胜者（站位取自它）自己的；并进来的段里被挡 / 蹲下的记成 nearby，不降权（收尾 F4）。
    const flaggedIds = new Set<number>();
    const shakyIds = new Set<number>([...heightDisagreeIds, ...(analyzed?.overlappedIds ?? [])]);
    for (const reason of segment?.reviewReasons ?? []) {
      if (reason.kind !== "occluded" && reason.kind !== "posture") continue;
      for (const id of reason.dancerIds) shakyIds.add(id);
      if (Array.isArray(reason.wholeDancerIds)) {
        for (const id of reason.wholeDancerIds) flaggedIds.add(id);
      } else if (reason.whole) {
        for (const id of reason.dancerIds) flaggedIds.add(id);
      }
    }
    const isUncertain = (dancer: Formation["dancers"][number]) =>
      dancer.trackingState === "lost" || flaggedIds.has(dancer.id);
    // B4：靠旧位置顶上太久的人（站位窗口里一直没被认出来，最后一次认出来离代表时刻超过 LOST_EXCLUDE_SECONDS）。
    const staleIds = new Set<number>(strict || !segment ? [] : raw
      .filter((dancer) => dancer.trackingState === "lost" &&
        segment.representativeTime - lastSeenBefore(sortedFrames, dancer.id, segment.representativeTime) > LOST_EXCLUDE_SECONDS + 1e-6)
      .map((dancer) => dancer.id));
    const matchPoints = segment
      ? unclampedStagePositionsForSegment(sortedFrames, segment, calibration, ground, raw, tall, strict ? "foot" : "body")
      : undefined;
    const { shape, rows, label, points, templateId, confident } = regularizeFormation(
      raw, isUncertain, (dancer) => depth.get(dancer.id),
      (dancer) => far.get(dancer.id), {
        ...(analyzed?.rowOptions ?? {}),
        rejectColumn: !!segment && hasWideObservedFormation(sortedFrames, segment),
        ...(matchPoints ? { matchPoints } : {}),
        ...(calibration?.calibrated ? { calibratedStageFallback: true } : {}),
        weight: (dancer) => isUncertain(dancer as Formation["dancers"][number]) ? UNCERTAIN_WEIGHT
          : shakyIds.has(dancer.id) ? SHAKY_WEIGHT : 1,
        ...(staleIds.size > 0 ? { excludeFromMatch: (dancer) => staleIds.has(dancer.id) } : {}),
        ...(strict ? { strictJudgment: true } : {}),
      });
    const dancers = points.map((dancer) => ({
      ...dancer,
      depthLayer: getDepthLayerForStageY(dancer.y),
      ...(heightDisagreeIds.has(dancer.id) ? { depthUncertain: true } : {}),
    }));
    snapped.set(formation.formationId, dancers);
    // B4：排除了人的队形标待确认，原因写 occluded。
    const baseReasons = staleIds.size > 0 ? withOccludedReason(formation.reviewReasons, [...staleIds]) : formation.reviewReasons;
    if (!confident && raw.length >= 2) {
      const shapeReason: FormationReviewReason = { kind: "shape", dancerIds: raw.map((dancer) => dancer.id).sort((a, b) => a - b) };
      const reasons = [...(baseReasons ?? []).filter((reason) => reason.kind !== "shape"), shapeReason];
      shapeReview.set(formation.formationId, reasons);
      return {
        ...formation, rawDancers: raw, dancers, shape, shapeRows: rows, templateId,
        needsReview: true, reviewReasons: reasons, name: `队形 ${index + 1} · ${label}`,
      };
    }
    if (staleIds.size > 0) {
      shapeReview.set(formation.formationId, baseReasons!);
      return {
        ...formation, rawDancers: raw, dancers, shape, shapeRows: rows, templateId,
        needsReview: true, reviewReasons: baseReasons, name: `队形 ${index + 1} · ${label}`,
      };
    }
    return { ...formation, rawDancers: raw, dancers, shape, shapeRows: rows, templateId, name: `队形 ${index + 1} · ${label}` };
  });
  return {
    ...run,
    formations,
    segments: run.segments.map((segment) => {
      const dancers = snapped.get(segment.linkedFormationId);
      const column = columnReview.get(segment.linkedFormationId);
      const shapeReasons = shapeReview.get(segment.linkedFormationId);
      if (!dancers) return segment;
      if (column) {
        // 一列：段和队形同一个待确认、同一份原因（不和段上恒真的 needsReview 取或，审查第 2 轮 S7）。
        const { reviewReasons: _previous, ...rest } = segment;
        return { ...rest, dancers, needsReview: column.review, ...(column.reasons.length > 0 ? { reviewReasons: column.reasons } : {}) };
      }
      return {
        ...segment, dancers,
        ...(shapeReasons ? { needsReview: true, reviewReasons: shapeReasons } : {}),
      };
    }),
  };
}

export interface AnchoredRunInput {
  unidentifiedHolds?: boolean;
  detection: VideoDetectionResult;
  inputUri: string;
  expectedPeople: number;
  labels: IdentityLabel[];
  excludedDetections?: Array<{ pos: number; det: number }>;
  anchorTimes: number[];
  referenceTime?: number;
  mirrorExclusion?: import("../types").MirrorExclusion | null;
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
  /** 每次点名的点（存进结果，复核时补点名用）。 */
  clicks?: Array<{ pts: number; points: Array<{ dancer: number; x: number; y: number }> }>;
  calibration: StageCalibration | null;
  sampleFps?: number;
  maxFormations?: number;
  minStableSeconds?: number;
}

export interface AssembleFormationRunOptions {
  unidentifiedHolds?: boolean;
  frames: NativePoseFrameDetection[];
  expectedPeople: number;
  sampleFps: number;
  maxFormations?: number;
  minStableSeconds?: number;
  calibration: StageCalibration | null;
  platform: string;
  model: string;
  engine: AutoFormationAnalysisRun["engine"];
  processingTimeSeconds?: number;
  nativeDiagnostics?: NativePoseAnalysisDiagnostics;
  targetPoints: NativePosePoint[];
  identity?: IdentityRunMeta;
}

/**
 * 返工 1：合并选胜者用的「这一段单独认形状」——在原始（合并前）结果上只对这一段跑 withRegularShapes，返回模板编号（认不出为 "free"）。
 * 合并后的队形站位、名字、代表时刻都取胜者段本身；这里只决定谁当胜者。
 * 派活单 B：这里用严格口径（withRegularShapes strict：脚点站位、判像不像不放宽、不排除缺人），rawRun 要用 stageLateral = "foot" 生成。
 * B 单放宽了「像不像」、站位改用髋中点之后，原来认不出的原地律动段也认得出了，「认得出的优先」就挑不出站得更好的那一段
 * （实测未命名编舞(5) 认可卡 8 的代表时刻 89.5 → 86.7、未命名编舞(3) 40.1–49.4 的 2-1-2 被 42.2 秒的前 2 后 3 顶掉）。
 */
export function segmentShapeOf(
  rawRun: AutoFormationAnalysisRun,
  calibration?: StageCalibration | null,
): (segment: AutoFormationSegment) => string | undefined {
  // withRegularShapes 对每个队形是各自独立 map 的（全局量只有排序后的帧、参考身高、地面估计和全片测量误差，与队形无关），
  // 所以对整份原始结果算一次、按编号查表，和逐段单独算结果相同（审查第 2 轮 S1：逐段算每次都重做全局计算）。第一次要用时才算。
  let table: Map<string, string | undefined> | undefined;
  return (segment) => {
    if (!table) {
      table = new Map(withRegularShapes(rawRun, undefined, calibration ?? null, { strict: true }).formations.map((formation) =>
        [formation.formationId, formation.templateId ?? formation.shape ?? undefined]));
    }
    return table.get(segment.linkedFormationId);
  };
}

/** 段的「身份」：代表时刻 + 站位帧。同一份帧、同一个切段结果下，两种 stageLateral 生成的段一一对得上。 */
const segmentKey = (segment: Pick<AutoFormationSegment, "representativeTime" | "positionFrameTimestamps">) =>
  `${segment.representativeTime}|${(segment.positionFrameTimestamps ?? []).join(",")}`;

/**
 * 派活单 B2：合并后的每一段，站位换成 stageLateral = "body"（髋中点）那份原始结果里同一段的站位。
 * 切段、合并（站位锁、挑代表段）都按脚点做完，只有最后的队形站位用髋中点。
 */
export function withBodyLateralPositions(
  mergedRun: AutoFormationAnalysisRun,
  bodyRawRun: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  const byKey = new Map(bodyRawRun.segments.map((segment) => [segmentKey(segment), segment.dancers]));
  const replaced = new Map<string, Formation["dancers"]>();
  const segments = mergedRun.segments.map((segment) => {
    const dancers = byKey.get(segmentKey(segment));
    if (!dancers) return segment;
    replaced.set(segment.linkedFormationId, dancers);
    return { ...segment, dancers };
  });
  return {
    ...mergedRun,
    segments,
    formations: mergedRun.formations.map((formation) => {
      const dancers = replaced.get(formation.formationId);
      return dancers ? { ...formation, dancers } : formation;
    }),
  };
}

export interface AssembledFormationStages {
  motion: Map<number, FrameMotion>;
  /** 合并前（脚点站位）。 */
  rawRun: AutoFormationAnalysisRun;
  /** 合并后（站位已换成髋中点那份）。 */
  mergedRun: AutoFormationAnalysisRun;
  /** 吸附标准队形以后的最终结果。 */
  run: AutoFormationAnalysisRun;
}

/**
 * 仅当每一帧按队形时间精度看都正好落在连续的采样点上，才用这些采样点算窗口。
 * 否则毫秒抖动会把恰好落在平滑窗或速度窗边界的帧时而算入、时而排除。
 * 有漏采、变速、不对齐或非整数采样率时保留实际间隔。
 */
function holdWindowFrames(frames: NativePoseFrameDetection[], sampleFps: number): NativePoseFrameDetection[] {
  if (!frames.length || !Number.isInteger(sampleFps) || sampleFps <= 0) return frames;
  const start = Math.round(frames[0].timestamp * sampleFps);
  let adjusted = false;
  for (let i = 0; i < frames.length; i++) {
    const t = (start + i) / sampleFps;
    if (round2(frames[i].timestamp) !== t) return frames;
    if (frames[i].timestamp !== t) adjusted = true;
  }
  return adjusted ? frames.map(frame => ({ ...frame, timestamp: round2(frame.timestamp) })) : frames;
}

/** assembleFormationRunFromFrames 的各步中间结果（回放工具要合并后的结果算指标）。 */
export function assembleFormationRunStages(options: AssembleFormationRunOptions): AssembledFormationStages {
  const frames = holdWindowFrames(options.frames, options.sampleFps);
  const motion = frameMotionOf(frames, options.expectedPeople);
  const maxFormations = options.maxFormations ?? MAX_FORMATIONS;
  const buildRun = (stageLateral: StageLateral) => buildAutoFormationAnalysisRun({
    frames,
    expectedPeople: options.expectedPeople,
    sampleFps: options.sampleFps,
    // 合并相邻几乎相同队形在 maxFormations 截断与生成过渡之前进行（R-04 / R-11）。
    maxFormations: Number.MAX_SAFE_INTEGER,
    minStableSeconds: options.minStableSeconds ?? 1.5,
    calibration: options.calibration,
    platform: options.platform,
    model: options.model,
    engine: options.engine,
    ...(options.processingTimeSeconds !== undefined
      ? { processingTimeSeconds: options.processingTimeSeconds } : {}),
    ...(options.nativeDiagnostics ? { nativeDiagnostics: options.nativeDiagnostics } : {}),
    targetPoints: options.targetPoints,
    targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(options.expectedPeople),
    clampToStage: true,
    frameMotion: (timestamp) => motion.get(timestamp),
    ...(options.identity ? { identity: options.identity } : {}),
    stageLateral,
  });
  // B2：切段、合并按脚点（和派活单 A 一样），最后的队形站位换成髋中点那一份。
  const rawRun = buildRun("foot");
  const footMerged = mergeSimilarNeighbours(rawRun, frames, {
    maxFormations,
    motion,
    calibration: options.calibration,
    shapeOf: segmentShapeOf(rawRun, options.calibration),
  });
  const mergedRun = withBodyLateralPositions(footMerged, buildRun("body"));
  const shaped = withRegularShapes(mergedRun, undefined, options.calibration ?? null);
  // 切段、归整和缺号卡共用一套窗口。回放、改错和匿名编号仍以原始视频时间戳为准。
  const sourceTimes = frames === options.frames ? undefined
    : new Map(frames.map((frame, i) => [frame.timestamp, options.frames[i].timestamp]));
  const sourceTime = (t: number) => sourceTimes?.get(t) ?? t;
  const run = (options.unidentifiedHolds ?? ENABLE_UNIDENTIFIED_HOLDS)
    ? addUnidentifiedHolds(shaped, options.calibration, maxFormations, options.minStableSeconds ?? 1.5, motion, sourceTime) : shaped;
  const result = withRecognisedSize(run);
  if (!sourceTimes) return { motion, rawRun, mergedRun, run: result };
  const original = (stage: AutoFormationAnalysisRun) => {
    const coverage = stage.targetCoverage;
    return {
      ...stage, frames: [...options.frames],
      ...(coverage?.firstRejectedTime !== undefined
        ? { targetCoverage: { ...coverage, firstRejectedTime: sourceTime(coverage.firstRejectedTime) } } : {}),
    };
  };
  const sourceMotion = new Map([...motion].map(([t, entry]) => [sourceTime(t), entry]));
  return { motion: sourceMotion, rawRun: original(rawRun), mergedRun: original(mergedRun), run: original(result) };
}

/**
 * 第 4–5 步统一装配函数（R-06）：buildAnchoredAnalysisRun 与 rebuildWithSwap 共用，
 * 保证首次识别与对调编号重建采用完全一致的切分、站位与归整口径。
 */
export function assembleFormationRunFromFrames(
  options: AssembleFormationRunOptions,
): AutoFormationAnalysisRun {
  return assembleFormationRunStages(options).run;
}

/** 身份结果 → 队形分析结果（预览）。 */
export function buildAnchoredAnalysisRun(input: AnchoredRunInput): AutoFormationAnalysisRun {
  const sampleFps = input.sampleFps ?? ANALYSIS_SAMPLE_FPS;
  const frames = fillUnlabelledByElimination(
    buildIdentityPoseFrames(input.detection, input.labels, input.expectedPeople, sampleFps, input.excludedDetections), input.expectedPeople, sampleFps);
  const identity: IdentityRunMeta = {
    method: IDENTITY_METHOD,
    detectionSource: input.detection.source,
    detectionFps: input.detection.detectionFps,
    colourCues: input.colourCues !== false,
    ...(input.tracking ? { tracking: input.tracking } : {}),
    anchorTimes: [...input.anchorTimes],
    ...(input.referenceTime != null ? {referenceTime:input.referenceTime} : {}),
    ...(input.mirrorExclusion ? { mirrorExclusion: input.mirrorExclusion } : {}),
    usableClicks: [...input.usableClicks],
    ...(input.clicks ? { clicks: input.clicks.map((click) => ({ pts: click.pts, points: click.points.map((point) => ({ ...point })) })) } : {}),
    precheck: {
      S: input.precheck.S, C: input.precheck.C, U: input.precheck.U, X: input.precheck.X,
      comparablePairs: input.precheck.comparablePairs, tier: input.tier,
    },
    labelsBySource: countLabelsBySource(input.labels),
    consistencyCuts: input.consistencyCuts,
    corrections: [],
  };
  return assembleFormationRunFromFrames({
    frames,
    unidentifiedHolds: input.unidentifiedHolds,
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
    identity,
  });
}
