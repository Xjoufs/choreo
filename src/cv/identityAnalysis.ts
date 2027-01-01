/**
 * 身份结果 → 队形分析结果（预览）的总入口 buildAnchoredAnalysisRun。
 * 各步在旁边的文件里：identityFrames.ts（拼帧、补号）→ holdSegmentation.ts（切队形）→
 * autoFormationAnalysis.ts（换算舞台坐标、出队形）→ 本文件的 withRegularShapes（归整形状）。
 * 预览出来以后的改错在 runCorrections.ts，预检分档在 precheckVerdict.ts。
 */
import {
  analyzeSegmentDepths,
  buildAutoFormationAnalysisRun,
  buildFormationTransitions,
  mergeSimilarNeighbours,
  stagePositionX,
  unclampedStagePositionsForSegment,
  type StageLateral,
} from "./autoFormationAnalysis";
import { addUnidentifiedHolds, ENABLE_UNIDENTIFIED_HOLDS } from "./unidentifiedHolds";
import { withRecognisedSize } from "./recognisedSize";
import { UNCERTAIN_WEIGHT, regularizeFormation } from "./formationShape";
import { generateTemplate, ORDER_DX } from "./formationTemplates";
import { estimateGroundPlane, type GroundPlane } from "./groundPlane";
import { sameObservation } from "./identityContinuity";
import { observedBoxes } from "./anonymousTransition";
import { observationScope, resolveRemovedSpans, withoutRemovedSpanRecords, type ObservationScope } from "./slotOccupancy";
import { median, round2 } from "../utils/collections";
import { MAX_SPEED_BODY_PER_SECOND, routeGroundPointOf } from "./realTrajectories";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import type { IdentityLabel, IdentityPrecheck, IdentityResult } from "./identity";
import type { VideoDetectionResult } from "../types/videoDetection";
import type { StageCalibration } from "../types";
import type { Formation, FormationReviewReason } from "../types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, IdentityMergeEventRecord, IdentityRunMeta, NativePoseAnalysisDiagnostics, NativePoseFrameDetection, NativePosePerson, NativePosePoint } from "../types/nativePose";
import { IDENTITY_MERGE_EVENT_LIMIT } from "../types/nativePose";
import { type IdentityPrecheckTier } from "./precheckVerdict";
import { positionHeights, repairIsolatedBindings } from "./identityContinuity";
import { sameNaming, type RepeatedNaming } from "./repeatedNaming";
import { withMotionStops } from "./motion/stops";
import { numberAfterSwaps, standingSwaps, swapCovers, validEndTime } from "./swapRecords";
import type { IdentityCorrection } from "../types/nativePose";
import { ELIMINATION_TRACK_MIN_SCORE, IDENTITY_MIN_DETECTION_SCORE, INFERRED_IDENTITY_CONFIDENCE, boxIou, buildIdentityPoseFrames, countLabelsBySource, fillUnlabelledByElimination } from "./identityFrames";
import { CALM_WINDOW_SECONDS, ORDER_MARGIN, columnOrderOf, estimateFootDepthError, frameMotionOf, maxHeldDancersFor, referenceHeights, type FrameMotion, type ReferenceHeights } from "./holdSegmentation";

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
  /** 存此刻时只借原站定段的真实采样核实透视，不从原段取位置。 */
  momentSegment?: AutoFormationSegment;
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

/** 按人高换算的深度有时把斜线拉成一列。只在正面机位的地面模型下核对，
 * 不把偏离画面中心的真纵队、遮挡时的借框、单帧跨步当作横向展开的依据。 */
function contradictsColumn(
  frames: NativePoseFrameDetection[], segment: AutoFormationSegment, fps: number,
  raw: Formation["dancers"], ground: GroundPlane, scope: ObservationScope,
): boolean {
  const n = raw.length, times = segment.sourceFrameTimestamps;
  if (n < 3 || !(fps > 0) || !times?.length || ground.source !== "fitted" ||
      raw.some(p => p.unidentified || !p.trackId || p.trackingState !== "tracked" ||
        (p.identityConfidence ?? 0) < INFERRED_IDENTITY_CONFIDENCE)) return false;
  const order = [...raw].sort((a,b) => b.y - a.y);
  const sign = Math.sign(order[n-1].x - order[0].x);
  if (order[0].identityConfidence !== 1 || order[n-1].identityConfidence !== 1 ||
      !order.slice(1).every((p,i) => p.y < order[i].y && sign * (p.x - order[i].x) >= ORDER_DX)) return false;
  const cast = new Map(order.map(p => [p.id, p]));
  const supports = (frame: NativePoseFrameDetection) => {
    if (frame.rawDetectionCount !== n || frame.detectionCount !== n || frame.persons.length !== n ||
        frame.detectionCandidates?.length !== n || frame.imageSize.width !== 2 * ground.centreX ||
        frame.detectionCandidates.some(b => !b?.footPoint || !b.keypoints?.length)) return false;
    const row = observedBoxes(frame, cast, b => b.footPoint, scope)
      .sort((a,b) => sign * (a.foot.x - b.foot.x));
    if (row.length !== n || row[0].dancer !== order[0] || row[n-1].dancer !== order[n-1]) return false;
    const xs = row.map(p => stagePositionX(p.box) ?? NaN);
    for (const [i, { box, foot }] of row.entries()) {
      const owner = frame.persons.find(p => p.targetDancerId === order[i].id);
      if (!owner || owner.trackId !== order[i].trackId || owner.trackingState !== "tracked" || owner.needsReview ||
          !(owner.identityConfidence >= INFERRED_IDENTITY_CONFIDENCE && box.confidence >= ELIMINATION_TRACK_MIN_SCORE) ||
          !sameObservation(owner, box) || !(xs[i] >= box.bbox.x1 && xs[i] <= box.bbox.x2)) return false;
      if (i && !(sign * (xs[i] - xs[i-1]) > 0 && sign * (foot.x - row[i-1].foot.x) > 0 &&
          foot.y < row[i-1].foot.y && box.bbox.y2 < row[i-1].box.bbox.y2)) return false;
    }
    const front = row[0].box.bbox, back = row[n-1].box.bbox;
    if (sign > 0 ? back.x1 <= Math.max(front.x2, ground.centreX) : back.x2 >= Math.min(front.x1, ground.centreX)) return false;
    // 同列时，首尾连线和地平线的交点应在镜头中轴。即使中轴偏移，也要求交点落到画面外。
    const near = row[0].foot.y - ground.horizonY, far = row[n-1].foot.y - ground.horizonY;
    // 在两端各留半个像素的测量误差。比较交点到外侧边缘的方向，避免除以很小的纵差。
    const edge = (x: number) => ground.centreX - sign * (x - ground.centreX);
    if (!(near > far + 1 && far > .5 &&
        (far - .5) * (edge(xs[0]) - .5) > (near + .5) * (edge(xs[n-1]) + .5))) return false;
    const heightRatio = (back.y2 - back.y1) / (front.y2 - front.y1);
    // 框高变化须更接近地面透视预测，而不是等高横排（相机歪斜也会造成脚点高低差）。
    return Math.abs(heightRatio - far / near) < Math.abs(heightRatio - 1);
  };
  const wanted = new Set(times);
  const samples = frames.filter(f => wanted.has(round2(f.timestamp)));
  const mid = samples.findIndex(f => round2(f.timestamp) === segment.representativeTime);
  if (mid < 1 || mid + 1 >= samples.length || samples.length !== times.length ||
      samples.some((f,i) => i && round2(f.timestamp) <= round2(samples[i-1].timestamp))) return false;
  if (samples[mid].timestamp - samples[mid-1].timestamp > 1.5 / fps ||
      samples[mid+1].timestamp - samples[mid].timestamp > 1.5 / fps) return false;
  const votes = samples.map(supports);
  return votes[mid-1] && votes[mid] && votes[mid+1] && votes.filter(Boolean).length > times.length / 2;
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
    const fit = (useStageDepth = false) => regularizeFormation(
      raw, isUncertain, (dancer) => depth.get(dancer.id),
      (dancer) => far.get(dancer.id), {
        ...(analyzed?.rowOptions ?? {}),
        ...(useStageDepth ? { useStageDepth: true, strictJudgment: true } : {}),
        rejectColumn: !!segment && hasWideObservedFormation(sortedFrames, segment),
        ...(matchPoints ? { matchPoints } : {}),
        ...(calibration?.calibrated ? { calibratedStageFallback: true } : {}),
        weight: (dancer) => isUncertain(dancer as Formation["dancers"][number]) ? UNCERTAIN_WEIGHT
          : shakyIds.has(dancer.id) ? SHAKY_WEIGHT : 1,
        ...(staleIds.size > 0 ? { excludeFromMatch: (dancer) => staleIds.has(dancer.id) } : {}),
        ...(strict ? { strictJudgment: true } : {}),
      });
    let match = fit();
    const evidence = options.momentSegment;
    if (match.shape === "column" && !strict && !calibration?.calibrated && ground && segment &&
        formation.isAIGenerated && !formation.isManuallyEdited && segment.representativeTime === formation.videoTime &&
        !raw.some(isUncertain) && contradictsColumn(
          evidence && groundFrames ? groundFrames : sortedFrames,
          evidence ? { ...evidence, representativeTime: formation.videoTime } : segment,
          run.sampleFps, raw, ground, observationScope(run))) {
      const stage = fit(true);
      if (stage.confident && stage.shape === "diagonal" && regularizeFormation(raw).templateId === stage.templateId) match = stage;
    }
    const { shape, rows, label, points, templateId, confident } = match;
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
  /** 只给原作品重新点名的调用。新识别、改镜像和撤回对调不带。 */
  repeatedNaming?: RepeatedNaming;
  /** 点名时已生效的对调。原号认完再换显示号时，按原号组帧后才把置换套到每帧。 */
  corrections?: IdentityRunMeta["corrections"];
  sourceLabels?: IdentityLabel[];
  /** 有编辑时只允许保留上次已独立校正且本次再次确认的实框。仅作本轮比对。 */
  previousFrames?: readonly NativePoseFrameDetection[];
  /** 有过人工编辑时保留逐帧绑定。 */
  preserveBindings?: boolean;
  unidentifiedHolds?: boolean;
  detection: VideoDetectionResult;
  inputUri: string;
  expectedPeople: number;
  labels: IdentityLabel[];
  excludedDetections?: Array<{ pos: number; det: number }>;
  routeEvidence?: IdentityResult["routeEvidence"];
  mergeEvents?: Array<{ time: number; dancers?: number[] }>;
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
  /** 只在区间改号或同点重算时比较原观测。既不写入作品，也不参与新识别。 */
  recheck?: { source: AutoFormationAnalysisRun; shown: Formation[]; swap: IdentityCorrection } | RepeatedNaming;
  /** 仅在本次装配持有借框来源，不写入作品。 */
  borrowed?: ReadonlySet<NativePosePerson>;
  preserveBindings?: boolean;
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

/** 0 秒可能是空的起始帧。点名阶段借来的编号须能逐一对应到下一帧的同号实框。 */
function emptyLeadingSample(first: NativePoseFrameDetection, next: NativePoseFrameDetection): boolean {
  if (round2(first.timestamp) !== 0 || first.rawDetectionCount !== 0 || first.detectionCount !== 0 ||
      first.detectionCandidates?.length !== 0) return false;
  return first.persons.every(p => p.targetDancerId !== undefined && p.bbox &&
    next.persons.some(q => q.targetDancerId === p.targetDancerId && q.bbox && boxIou(p.bbox, q.bbox) === 1) &&
    next.detectionCandidates?.some(box => box.bbox && boxIou(p.bbox, box.bbox) === 1));
}

/**
 * 仅当每一帧按队形时间精度看都正好落在连续的采样点上，才用这些采样点算窗口。
 * 否则毫秒抖动会把恰好落在平滑窗或速度窗边界的帧时而算入、时而排除。
 * 有漏采、变速、不对齐或非整数采样率时保留实际间隔。
 */
function holdWindowFrames(frames: NativePoseFrameDetection[], sampleFps: number): NativePoseFrameDetection[] {
  if (!frames.length || !Number.isInteger(sampleFps) || sampleFps <= 0 || 100 % sampleFps !== 0) return frames;
  // 抽帧可能从 0.11、0.21… 开始。保留固定偏移，只消除百分之一秒以内的舍入误差。
  const offset = frames.length > 1 && emptyLeadingSample(frames[0], frames[1]) ? 1 : 0;
  const start = Math.round(frames[offset].timestamp * 100);
  const step = 100 / sampleFps;
  let adjusted = false;
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const t = i < offset ? 0 : (start + (i - offset) * step) / 100;
    if (!Number.isFinite(frame.timestamp) || frame.timestamp < 0 || round2(frame.timestamp) !== t) return frames;
    if (i > 0) {
      const previous = frames[i - 1];
      if (previous.frameIndex !== undefined && frame.frameIndex !== undefined && frame.frameIndex !== previous.frameIndex + 1) return frames;
      if (i === offset && Math.abs((frame.timestamp - previous.timestamp) * sampleFps - 1) >= 0.5) return frames;
      // 归整后的时刻不能跨过相邻实际帧的中点，也不把半帧加到站定时长里。
      const middle = (previous.timestamp + frame.timestamp) / 2;
      if (round2(previous.timestamp) >= middle || t <= middle) return frames;
    }
    if (frame.timestamp !== t) adjusted = true;
  }
  return adjusted ? frames.map(frame => ({ ...frame, timestamp: round2(frame.timestamp) })) : frames;
}

function adjacentFrames(motion: Map<number, FrameMotion>) {
  const adjacent = new Map<number, FrameMotion>();
  for (const [t, frame] of motion) {
    if (frame.adjacentHold && frame.sway && frame.hold !== null) adjacent.set(round2(t), frame);
  }
  return adjacent;
}

/** 站位采样断开时，段尾可能已经在换边。用同一对人的髋距找连续收近的半窗，
 * 另用脚点核实段尾、段后都已反序。只让出走动时间，保留取位、合并和原始时戳。 */
function crossingExit(run: AutoFormationAnalysisRun, segment: AutoFormationSegment, tall: ReferenceHeights) {
  const { startTime, endTime, positionFrameTimestamps: pose } = segment;
  const step = 1 / run.sampleFps;
  const half = CALM_WINDOW_SECONDS;
  if (!pose?.length || !(step > 0) || step >= half) return;
  const cast = new Map(segment.dancers.filter(d => !d.unidentified && d.trackingState === "tracked" &&
    d.identityConfidence === 1).map(d => [d.id, d]));
  // D11a：识别侧按整次运行的口径（slotOccupancy.observationScope）。
  const scope = observationScope(run);
  const frames = run.frames.filter(f => f.timestamp >= startTime - .005 && f.timestamp <= endTime + half + .005)
    .map(frame => {
      const points = new Map<number, { x:number; foot:number; h:number }>();
      for (const {dancer,box,foot} of observedBoxes(frame, cast, routeGroundPointOf, scope)) {
        if (!dancer) continue;
        const h = tall.get(frame)?.get(dancer.id);
        const x = stagePositionX(box);
        if (h && h > 0 && x !== undefined) points.set(dancer.id, {x, foot:foot.x, h});
      }
      return {t: frame.timestamp, points};
    });
  const exits: number[] = [];
  const side = (x: number) => Math.abs(x) > ORDER_MARGIN ? Math.sign(x) : 0;
  for (const i of cast.keys()) for (const j of cast.keys()) {
    if (i >= j) continue;
    const samples = frames.flatMap(({t,points}) => {
      const a = points.get(i), b = points.get(j);
      if (!a || !b) return [];
      const h = (a.h + b.h) / 2;
      return [{ t, x: (a.x - b.x)/h, foot: (a.foot - b.foot)/h }];
    });
    const part = (lo:number, hi:number) => samples.filter(p => p.t >= lo - .005 && p.t <= hi + .005);
    const continuous = (row: typeof samples) => row.length >= 3 && row.every((p,k) => !k ||
      (p.t > row[k-1].t && p.t - row[k-1].t <= 1.5 * step + 1e-6));
    const before = samples.filter(p => pose.includes(round2(p.t)));
    const late = part(endTime - 2*step, endTime);
    const after = part(endTime + step, endTime + half);
    if (![before, late, after].every(continuous)) continue;
    const dir = side(median(before.map(p => p.x)));
    if (!dir || side(median(before.map(p => p.foot))) !== dir || ![late,after].every(row =>
      side(median(row.map(p => p.x))) === -dir && side(median(row.map(p => p.foot))) === -dir)) continue;
    for (const [k,p] of samples.entries()) {
      const next = samples[k+1];
      if (p.t < pose[pose.length-1] + half - .005 || p.t > endTime - half || !next ||
          side(p.x) || side(next.x) || side((p.foot + next.foot)/2) || next.t - p.t > 1.5 * step ||
          samples.slice(k+1).some(q => side(q.x) === dir)) continue;
      const closing = part(p.t - half, p.t);
      const first = closing[0];
      if (!continuous(closing) || p.t - first.t < half - step/2 || (first.x - p.x)*dir < ORDER_MARGIN ||
          closing.some((q,l) => l > 0 && (q.x - closing[l-1].x)*dir > 0)) continue;
      // 两人都消失后重新出现，旧编号不能证明换边。至少一人要有连续、速度合理的实框。
      const tail = frames.filter(f => f.t >= first.t);
      const continuousTrack = (id:number) => tail.every(({t,points},l) => {
        const here = points.get(id);
        if (!here) return false;
        if (!l) return true;
        const previous = tail[l-1].points.get(id);
        const dt = t - tail[l-1].t;
        return previous && dt > 0 && dt <= 1.5 * step + 1e-6 &&
          Math.abs(previous.x - here.x) <= MAX_SPEED_BODY_PER_SECOND * dt * Math.min(previous.h, here.h);
      });
      if (!continuousTrack(i) && !continuousTrack(j)) continue;
      exits.push(round2(first.t));
      break;
    }
  }
  return exits.length ? Math.min(...exits) : undefined;
}

/** 紧邻换位的短段用完整窗口取站位，但不能把准备步也锁在卡上。保留取样时戳和已有的断开。 */
export function withAdjacentHoldTimes(run: AutoFormationAnalysisRun, adjacent: Map<number, FrameMotion>, minStableSeconds = 1.5): AutoFormationAnalysisRun {
  let tall: ReferenceHeights | undefined;
  const segments = run.segments.map(segment => {
    const { representativeTime: rep, sourceFrameTimestamps: times } = segment;
    const at = times.indexOf(rep);
    if (at >= 0 && !segment.stacked && segment.holdSource === "loose" &&
        segment.startTime === times[0] && segment.endTime === times[times.length - 1] &&
        times.some((t,i) => i > at && t - times[i-1] > 2 * CALM_WINDOW_SECONDS)) {
      const exit = crossingExit(run, segment, tall ??= referenceHeights(run.frames));
      if (exit !== undefined && exit >= rep && exit - segment.startTime + 1e-6 >= minStableSeconds) return { ...segment, endTime: exit };
    }
    const hold = adjacent.get(rep)?.hold;
    // 与原有卡合并过的段不能缩短。
    if (at < 0 || hold == null || segment.startTime !== times[0] || segment.endTime !== times[times.length - 1]
        || times.some(t => adjacent.get(t)?.hold !== hold)) return segment;
    let left = at;
    let right = at;
    if (adjacent.get(rep)?.standing) {
      while (left > 0 && adjacent.get(times[left - 1])?.standing) left--;
      while (right + 1 < times.length && adjacent.get(times[right + 1])?.standing) right++;
    }
    // 速度门只需单侧半窗通过。离开时让出可能已经起步的半窗，支持不足时只留代表帧和相邻采样。
    const inner = times.filter(t => t - times[left] >= CALM_WINDOW_SECONDS - 1e-6 && times[right] - t >= CALM_WINDOW_SECONDS - 1e-6);
    const sustained = inner.some(t => t !== rep);
    const endTime = sustained ? Math.max(rep, inner[inner.length - 1]) : times[Math.min(at + 1, times.length - 1)];
    // 窗内已是新顺序。只有代表帧前也连续站稳了一个半窗，才从该窗中点开始，避免左右换位被拖到站定之后。
    const startTime = rep - times[left] >= CALM_WINDOW_SECONDS - 1e-6
      ? times.find(t => t - times[left] >= CALM_WINDOW_SECONDS / 2 - 1e-6)!
      : sustained ? Math.min(rep, inner[0]) : times[Math.max(0, at - 1)];
    return { ...segment, startTime, endTime };
  });
  if (segments.every((s,i) => s === run.segments[i])) return run;
  const byId = new Map(buildFormationTransitions(segments).map(t => [t.transitionId, t]));
  const formationTransitions = run.formationTransitions.map(t => {
    const bounds = byId.get(t.transitionId);
    if (!bounds) return t;
    const { startTime, endTime, duration } = bounds;
    return { ...t, startTime, endTime, duration };
  });
  return { ...run, segments, formationTransitions };
}

interface SwapWindow { first: number; last: number; ids: Set<number> }

/** 重算会影响后续所有队形。按仍在生效的改号分窗，不能因这次只改了别处而忘记上一次改号。
 * 单卡改号和编辑页的手摆不作为凭据。旧档无法判明改号来源时只认本次明确的操作。 */
function swapWindows(options: AssembleFormationRunOptions) {
  if (!options.recheck) return;
  const { source, swap } = options.recheck;
  if (!swap && !sameNaming(source, options.frames, options.identity, options.sampleFps, options.expectedPeople)) return;
  const edits = standingSwaps([...(source.identity?.corrections ?? []), ...(swap ? [{ ...swap, placed: false }] : [])]);
  if (edits.some(x => !Number.isFinite(x.time) || x.time < 0 || x.endTime !== validEndTime(x.time,x.endTime))) return;
  const cuts = [...new Set(edits.flatMap(x => x.endTime === undefined ? [x.time] : [x.time,x.endTime]))].sort((a,b) => a-b);
  let next = 0, window: SwapWindow | undefined;
  return options.frames.map((f,i) => {
    if (f.timestamp + 1e-6 >= cuts[next]) {
      while (f.timestamp + 1e-6 >= cuts[next]) ++next;
      const ids = new Set(edits.filter(x => x.placed === false && swapCovers(x, f.timestamp)).flatMap(x => [x.a,x.b]));
      window = ids.size ? { first:i, last:i, ids } : undefined;
    }
    if (window) window.last = i;
    return window;
  });
}

// 只认由同一次改号直接生成的观测，旧档同刻的相似框不能证明等价。
export function sameSwapFrame(old:NativePoseFrameDetection,now:NativePoseFrameDetection,swap:IdentityCorrection,changed:boolean) {
  if (!old.detectionCandidates?.length || old.timestamp!==now.timestamp || old.frameIndex!==now.frameIndex ||
      old.persons.length!==now.persons.length || swapCovers(swap,now.timestamp)!==changed ||
      old.detectionCandidates!==now.detectionCandidates) return false;
  return old.persons.every((p,j)=>{
    const id=p.targetDancerId,q=now.persons[j];
    return q.targetDancerId===(!changed ? id : id===swap.a ? swap.b : id===swap.b ? swap.a : id) &&
      q.bbox===p.bbox && q.keypoints===p.keypoints && q.footPoint===p.footPoint && q.confidence===p.confidence &&
      q.identityConfidence===p.identityConfidence && q.trackingState===p.trackingState && q.needsReview===p.needsReview;
  });
}

// 改号会微调参考身高，连同一批站定帧的最平稳时刻也可能改选。只提示同一
// 核心的旧候选，仍须过当前代表帧筛选；所有人的原始位置均由新观测重新计算。
function coreAnchors(options:AssembleFormationRunOptions) {
  const swap=options.recheck?.swap,edits=options.identity?.corrections;
  if (!swap || !options.recheck || swap.endTime===undefined || !edits || edits[edits.length-1]?.placed!==false) return;
  const {source,shown}=options.recheck;
  if (source.identity?.tracking!=="auto" || source.identity.scopedSwaps?.length ||
      source.frames.length!==options.frames.length || source.sampleFps!==options.sampleFps) return;
  const index=new Map(options.frames.map((f,i)=>[round2(f.timestamp),i]));
  const anchors=new Map<string,number>();
  for (const s of source.segments) {
    const times=s.sourceFrameTimestamps,t=s.representativeTime;
    if (s.holdSource!=="core" || s.needsReview || s.lowConfidence || !times?.includes(t) ||
        !swapCovers(swap,s.startTime) || !swapCovers(swap,s.endTime) ||
        resolveRemovedSpans(source).some(d=>d.start<s.endTime && d.end>s.startTime)) continue;
    const f=shown.find(c=>c.formationId===s.linkedFormationId);
    if (!f?.isAIGenerated || f.isManuallyEdited || f.videoTime!==t || f.startTime!=null || f.endTime!=null ||
        f.positionEdited || f.rebuildOrigin || f.dancers.some(d=>d.unidentified)) continue;
    if (times.every(time=>{
      const i=index.get(time);
      return i!==undefined && sameSwapFrame(source.frames[i],options.frames[i],swap,true);
    })) anchors.set(times.join(","),t);
  }
  return anchors.size ? anchors : undefined;
}

/** 旧自动段全部实测必须属于同一改号窗。只借旧时间，人员和站位一律按当前实测重算。 */
function swapIntervals(options: AssembleFormationRunOptions, windows?: (SwapWindow | undefined)[]): AutoFormationSegment[] | undefined {
  if (!options.recheck || !windows) return;
  const { source, shown, swap } = options.recheck;
  const { frames, sampleFps } = options;
  if (source.identity?.tracking !== "auto" || source.frames.length !== frames.length || source.sampleFps !== sampleFps ||
    frames.some((f,i) => f.timestamp !== source.frames[i].timestamp || (swap && f.frameIndex !== source.frames[i].frameIndex) ||
      !Number.isFinite(f.timestamp) || (i && f.timestamp <= frames[i-1].timestamp))) return;
  const index = new Map(frames.map((f,i) => [round2(f.timestamp),i]));
  if (index.size !== frames.length) return;
  return source.segments.filter(s => {
    const times = s.sourceFrameTimestamps, pose = s.positionFrameTimestamps;
    if (s.holdSource !== "loose" || s.stacked || !times?.length || times[0] !== s.startTime || times[times.length-1] !== s.endTime ||
      !pose?.includes(s.representativeTime) || !pose.every(t => times.includes(t))) return false;
    const same = (f: Formation) => f.formationId === s.linkedFormationId;
    const clean = (f?: Formation) => f?.isAIGenerated && !f.isManuallyEdited && f.videoTime === s.representativeTime &&
      f.startTime == null && f.endTime == null && !f.rebuildOrigin && !f.scopedAutoOrigin && !f.dancers.some(d => d.unidentified || d.id <= 0);
    const card = shown.find(same), origin = source.formations.find(same);
    if (!card || !origin || !clean(card) || !clean(origin) || card.dancers.length !== origin.dancers.length ||
      card.dancers.some(d => !origin.dancers.some(p => p.id === d.id && p.x === d.x && p.y === d.y)) ||
      shown.some(f => !same(f) && (f.startTime ?? f.videoTime) <= s.endTime && (f.endTime ?? f.videoTime) >= s.startTime) ||
      source.identity?.scopedSwaps?.some(x => x.time <= s.endTime && (x.endTime ?? Infinity) > s.startTime) ||
      resolveRemovedSpans(source).some(x => x.start <= s.endTime && x.end >= s.startTime)) return false;
    const first = index.get(times[0]);
    if (first === undefined || !windows[first]) return false;
    const changed = swap && swapCovers(swap, frames[first].timestamp);
    return times.every((t,k) => {
      const i = first + k, old = source.frames[i], now = frames[i];
      if (index.get(t) !== i || windows[i] !== windows[first] || !old.detectionCandidates?.length ||
        now.rawDetectionCount === 0 || old.persons.length !== now.persons.length ||
        (k && Math.abs((now.timestamp - frames[i-1].timestamp) * sampleFps - 1) >= 0.5)) return false;
      // 再点名已由 sameNaming 比过所有实测值。直接对调仍须是同一批对象、同一次置换。
      if (!swap) return true;
      return sameSwapFrame(old,now,swap,!!changed);
    });
  });
}

/** assembleFormationRunFromFrames 的各步中间结果（回放工具要合并后的结果算指标）。 */
export function assembleFormationRunStages(options: AssembleFormationRunOptions): AssembledFormationStages {
  if (!options.preserveBindings) options = { ...options, frames: repairIsolatedBindings(options, options.borrowed) };
  const frames = holdWindowFrames(options.frames, options.sampleFps);
  const maxFormations = options.maxFormations ?? MAX_FORMATIONS;
  const windows = swapWindows(options);
  const intervals = swapIntervals(options, windows);
  const motion = frameMotionOf(frames, options.expectedPeople, Infinity, intervals);
  // 暂给每个紧邻候选留一个位置，让合并和缺号卡先走完。只有超额时才按剩余名额重算。
  const adjacent = adjacentFrames(motion);
  const extra = new Set([...adjacent.values()].map(m => m.hold)).size;
  const rechecked = options.recheck ? new Set([...motion.values()].filter(m => m.rechecked && m.hold !== null).map(m => m.hold)).size : 0;
  const finish = (stage: AssembledFormationStages) => {
    const run=stage.run;
    if (run.formations.length<2 || run.formations.length>=maxFormations || options.calibration?.calibrated ||
        !run.identity?.clicks?.length || run.sampleFps<8 || run.identity.tracking!=="auto" ||
        (resolveRemovedSpans(run).length && !options.recheck?.swap) || run.identity.mirrorExclusion) return stage;
    const ground=estimateGroundPlane(run.frames);
    if (!ground || ground.source!=="fitted") return stage;
    // 对调先在完整影片上重切，再由 carryReviewState 按原删段和改号区间扣卡。
    // 此时删过的段仍在重切候选中，不能提前当成播放缺口，否则整曲都测不到短停。
    const full=withoutRemovedSpanRecords(run);
    const result=withMotionStops(full,ground,maxFormations,options.minStableSeconds??1.5);
    return result===full ? stage : {...stage,run:{...result,identity:run.identity}};
  };
  const full = assembleWithMotion(options, frames, motion, maxFormations + extra + rechecked, adjacent, rechecked ? windows : undefined);
  // 复验不能占掉其他合格卡的名额。超额时沿用普通重算，并避免再次执行身份修复。
  if (rechecked && full.run.formations.length > maxFormations) {
    return assembleFormationRunStages({ ...options, preserveBindings: true, recheck: undefined });
  }
  if (rechecked && options.recheck && "intervals" in options.recheck) {
    for (const s of intervals ?? []) {
      options.recheck.intervals.set(s, s.sourceFrameTimestamps.every(t => motion.get(t)?.rechecked));
    }
  }
  if (!extra || full.run.formations.length <= maxFormations) return finish(full);
  // 按已成卡的时刻截断补段，不能让未达最小时长的候选占掉后面合格段的名额。
  const added = full.run.segments.filter(s => adjacent.has(s.representativeTime));
  const room = maxFormations - (full.run.formations.length - added.length);
  const until = added[room - 1]?.representativeTime ?? -Infinity;
  const limited = frameMotionOf(frames, options.expectedPeople, until);
  return finish(assembleWithMotion(options, frames, limited, maxFormations, adjacentFrames(limited)));
}

function assembleWithMotion(
  options: AssembleFormationRunOptions, frames: NativePoseFrameDetection[], motion: Map<number, FrameMotion>, maxFormations: number,
  adjacent: Map<number, FrameMotion>,
  windows?: (SwapWindow | undefined)[],
): AssembledFormationStages {
  let heights = positionHeights(options, frames);
  // 改号范围外的同一个号可能是另一人。按完整改号窗量参考身高，只用于复验通过的旧段和涉改的人。
  if (windows) {
    heights ??= referenceHeights(frames);
    let previous: SwapWindow | undefined, local: ReferenceHeights | undefined;
    for (const [i,f] of frames.entries()) {
      const window = windows[i];
      if (!window || !motion.get(f.timestamp)?.rechecked) continue;
      if (!local || previous !== window) local = referenceHeights(frames.slice(window.first, window.last + 1));
      previous = window;
      const bucket = heights.get(f);
      for (const id of window.ids) {
        const height = local.get(f)?.get(id);
        if (height !== undefined && bucket?.has(id)) bucket.set(id, height);
      }
    }
  }
  const anchors=coreAnchors(options);
  const buildRun = (stageLateral: StageLateral) => buildAutoFormationAnalysisRun({
    coreAnchors:anchors,
    frames,
    heights,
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
  const result = withAdjacentHoldTimes(withRecognisedSize(run), adjacent, options.minStableSeconds);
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

export function cleanMergeEvents(events: Array<{ time: number; dancers?: number[] }> | undefined): IdentityMergeEventRecord[] {
  if (!Array.isArray(events)) return [];
  return events
    .flatMap((event) => {
      if (!event || !Number.isFinite(event.time) || !Array.isArray(event.dancers)) return [];
      const dancers = [...new Set(event.dancers.filter((d) => Number.isInteger(d) && d >= 1))].sort((x, y) => x - y);
      return dancers.length >= 2 ? [{ time: event.time, dancers }] : [];
    })
    .sort((x, y) => x.time - y.time)
    .filter(evenlyKept);
}

/** 超过上限时在全片均匀保留，不只留最早的那些（审查 2026-11-30 建议 3）。用法：list.filter(evenlyKept)。 */
function evenlyKept<T>(_item: T, index: number, list: T[]): boolean {
  const n = list.length;
  if (n <= IDENTITY_MERGE_EVENT_LIMIT) return true;
  const slot = Math.floor(index * IDENTITY_MERGE_EVENT_LIMIT / n);
  return index === 0 || Math.floor((index - 1) * IDENTITY_MERGE_EVENT_LIMIT / n) !== slot;
}

/** 身份结果 → 队形分析结果（预览）。 */
export function buildAnchoredAnalysisRun(input: AnchoredRunInput): AutoFormationAnalysisRun {
  input.repeatedNaming?.intervals.clear();
  const sampleFps = input.sampleFps ?? ANALYSIS_SAMPLE_FPS;
  const borrowed = new Set<NativePosePerson>();
  const corrections = input.corrections ?? [];
  const original = corrections.length ? input.sourceLabels : undefined;
  let frames = fillUnlabelledByElimination(
    buildIdentityPoseFrames(input.detection, original ?? input.labels, input.expectedPeople, sampleFps, input.excludedDetections, borrowed),
    input.expectedPeople, sampleFps);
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
    corrections: corrections.slice(),
    ...(corrections.length ? { numberingBasis:{ labels:original ? 0 : corrections.length, clicks:corrections.length } } : {}),
  };
  if (input.routeEvidence?.length && input.tracking === "auto" && input.colourCues !== false) {
    const sampled = new Set(frames.map(f => f.timestamp));
    const evidence = input.routeEvidence.flatMap(({pos,det,dancer}) => {
      const time = input.detection.frames[pos]?.timestamp;
      return sampled.has(time) ? [{time,det,dancer}] : [];
    });
    if (evidence.length) identity.routeEvidence = evidence;
  }
  if (input.tracking === "auto" && input.colourCues !== false && input.labels.some(l => l.exclusionCore)) {
    // 留下同一时间唯一的复核记录。候选被过滤后下标可能变化，原框对不上时不采用。
    const byTime = new Map(frames.map(f => [f.timestamp,f]));
    const reviewed = new Map<number,{time:number;det:number;dancer:number} | null>();
    for (const {pos,det,dancer,exclusionCore,source,frameOnly,mergeTime} of input.labels) {
      if (!exclusionCore || !frameOnly || source !== "appearance" || !Number.isFinite(mergeTime)) continue;
      const time = input.detection.frames[pos]?.timestamp;
      const f = byTime.get(time);
      if (!f?.detectionCandidates?.[det] || det >= input.expectedPeople ||
          f.rawDetectionCount !== f.detectionCandidates.length) continue;
      reviewed.set(time,reviewed.has(time) ? null : {time,det,dancer});
    }
    const evidence = [...reviewed.values()].flatMap(p => p ? [p] : []);
    if (evidence.length) identity.reviewedExclusions = evidence;
  }
  // 缺号复核须遇并框停止。首次出卡、补点名和从帧重建用同样的边界。
  const mergeEvents = cleanMergeEvents(input.mergeEvents);
  if (mergeEvents.length) identity.mergeEvents = mergeEvents;
  const preserve = input.preserveBindings || corrections.length > 0;
  if (preserve && input.previousFrames?.length === frames.length) {
    // 有编辑的作品不重新决定绑定。只在新、旧分析独立指向同一个实框时保留原校正。
    frames = repairIsolatedBindings({ frames, sampleFps, expectedPeople:input.expectedPeople, identity },borrowed,input.previousFrames);
  }
  // 先在同一人的轨迹内做短借框和排除。否则短改号会从区间外再借一次同一人，挤掉另一个实框。
  if (original) for (const frame of frames) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const id = numberAfterSwaps(corrections,frame.timestamp,person.targetDancerId);
      person.targetDancerId = id;
      person.trackId = "dancer-"+id;
    }
  }
  return assembleFormationRunFromFrames({
    frames,
    borrowed,
    preserveBindings: preserve,
    recheck: original && input.preserveBindings && input.repeatedNaming?.source.frames === input.previousFrames
      ? input.repeatedNaming : undefined,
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
