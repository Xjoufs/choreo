import { anonymousIdRegistry } from "./anonymousIds";
/**
 * 识别结果出来以后用户做的改动：对调两个编号、删掉一个队形、把此刻存成队形、换掉一个队形的站位。
 * 都是「旧结果 → 新结果」的纯函数；需要重新切队形时调用 holdSegmentation / identityAnalysis。
 */
import { buildAutoFormationAnalysisRun } from "./autoFormationAnalysis";
import { withShapeOfDancers } from "./formationShape";
import type { StageCalibration } from "../types";
import type { Formation, FormationDancer, FormationReviewReason } from "../types/formation";
import type { AutoFormationAnalysisRun, FormationTransition, IdentityCorrection, NativePosePerson, IdentityMergeEventRecord, IdentityRunMeta, NativePoseFrameDetection } from "../types/nativePose";
import { IDENTITY_MERGE_EVENT_LIMIT } from "../types/nativePose";
import { withoutDepthDoubts } from "../utils/depthUncertainty";
import { GUESSED_IDENTITY_CONFIDENCE, IDENTITY_DOUBT_SHARE, IDENTITY_MIN_DETECTION_SCORE } from "./identityFrames";
import { maxHeldDancersFor } from "./holdSegmentation";
import { assembleFormationRunFromFrames, MAX_FORMATIONS, withRegularShapes } from "./identityAnalysis";
import { withRecognisedSize } from "./recognisedSize";
import { buildFormationTimeline, snapToTimelineBoundary } from "./formationTimeline";
import { numberAfterSwaps, standingSwaps, swapCovers, validEndTime } from "./swapRecords";

/**
 * 改错：从 time 起把 a 号和 b 号对调。其中一个编号在某帧没有人时，等于把另一个人改成这个编号。
 * 研究里的错认大多是交叉处互换，一次对调修一段。
 * endTime 给了只换 [time, endTime)（2026-11-30：默认换到这两人下一次被确认为止，见 nextConfirmationTime）；
 * 不给（或不是有限数、不晚于 time）= 换到结尾（以前的行为）。
 */
export function swapDancersFrom(
  frames: NativePoseFrameDetection[],
  time: number,
  a: number,
  b: number,
  endTime?: number,
): NativePoseFrameDetection[] {
  if (a === b) return frames;
  const end = validEndTime(time, endTime);
  return frames.map((frame) => {
    if (frame.timestamp + 1e-6 < time) return frame;
    if (end !== undefined && frame.timestamp + 1e-6 >= end) return frame;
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

/**
 * 整支舞的对调盖到「只在这个队形里对调」的那一段时，那条记录里的编号跟着换（被盖住的部分；只盖住一部分就把记录切开）。
 * 这样记录始终是「在整支舞的编号之上，这一段里又互换了谁」，还原时不用管两种对调的先后。
 */
function scopedSwapsAfter(
  scoped: IdentityCorrection[] | undefined, time: number, end: number | undefined, swapId: (id: number) => number,
): IdentityCorrection[] | undefined {
  if (!Array.isArray(scoped) || scoped.length === 0) return undefined;
  return scoped.flatMap((item) => {
    const itemEnd = item.endTime ?? Number.POSITIVE_INFINITY;
    const from = Math.max(item.time, time);
    const to = Math.min(itemEnd, end ?? Number.POSITIVE_INFINITY);
    if (!(to - from > 1e-6)) return [item];
    const piece = (start: number, stop: number, covered: boolean): IdentityCorrection[] => stop - start > 1e-6
      ? [{ time: start, a: covered ? swapId(item.a) : item.a, b: covered ? swapId(item.b) : item.b, ...(Number.isFinite(stop) ? { endTime: stop } : {}) }]
      : [];
    return [...piece(item.time, from, false), ...piece(from, to, true), ...piece(to, itemEnd, false)];
  });
}

export function withCorrection(meta: IdentityRunMeta, time: number, a: number, b: number, endTime?: number, placed?: boolean): IdentityRunMeta {
  const end = validEndTime(time, endTime);
  const correction: IdentityCorrection = { time, a, b, ...(end !== undefined ? { endTime: end } : {}), ...(placed !== undefined ? { placed } : {}) };
  // 这段时间里存下的并框事件也换号，免得原因里写旧编号、下一次对调找错终点（审查 2026-11-30 建议 4）。
  const swapId = (id: number) => id === a ? b : id === b ? a : id;
  const mergeEvents = Array.isArray(meta.mergeEvents)
    ? meta.mergeEvents.map((event) => event.time + 1e-6 >= time && (end === undefined || event.time < end - 1e-6)
      ? { ...event, dancers: event.dancers.map(swapId).sort((x, y) => x - y) } : event)
    : undefined;
  const scopedSwaps = scopedSwapsAfter(meta.scopedSwaps, time, end, swapId);
  return {
    ...meta,
    ...(scopedSwaps ? { scopedSwaps } : {}),
    corrections: [...(Array.isArray(meta.corrections) ? meta.corrections : []), correction],
    ...(mergeEvents ? { mergeEvents } : {}),
  };
}

/**
 * 认人得到的并框事件存进结果（设计稿 1.2）：只留涉及 ≥ 2 个有号的人的，按时间排序，最多 IDENTITY_MERGE_EVENT_LIMIT 条。
 * 认人结束、buildAnchoredAnalysisRun 之后调用：withMergeEvents(run, result.mergeEvents)。不是身份阶段的结果原样返回。
 */
export function withMergeEvents(
  run: AutoFormationAnalysisRun,
  events: Array<{ time: number; dancers?: number[] }> | undefined,
): AutoFormationAnalysisRun {
  if (!run.identity) return run;
  const clean = cleanMergeEvents(events);
  const { mergeEvents: _old, ...rest } = run.identity;
  return { ...run, identity: clean.length ? { ...rest, mergeEvents: clean } : rest };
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
export function evenlyKept<T>(_item: T, index: number, list: T[]): boolean {
  const n = list.length;
  if (n <= IDENTITY_MERGE_EVENT_LIMIT) return true;
  const slot = Math.floor(index * IDENTITY_MERGE_EVENT_LIMIT / n);
  return index === 0 || Math.floor((index - 1) * IDENTITY_MERGE_EVENT_LIMIT / n) !== slot;
}

/** 对调起点之后这么久以内的并框事件不当终点。 */
export const CROWDING_END_MIN_GAP_SECONDS = 1;

/** 对调的终点：下一次点名，或这两人中任一人的下一次并框事件。 */
export interface ConfirmationPoint {
  time: number;
  kind: "naming" | "crowding";
}

/**
 * a、b 两人在 time 之后下一次被确认的时刻（设计稿 1.6，对调的默认终点）：time 之后最近一次点名，
 * 与涉及 a 或 b 的下一次并框事件，取较早者（同一时刻算点名）。都没有返回 null（= 到结尾）。
 * 点名时刻取 identity.anchorTimes 和 identity.clicks 的并集；旧项目没有并框事件，只看点名。
 */
export function nextConfirmationTime(
  run: AutoFormationAnalysisRun | null | undefined,
  time: number,
  a: number,
  b: number,
  crowdingGap = CROWDING_END_MIN_GAP_SECONDS,
): ConfirmationPoint | null {
  const identity = run?.identity;
  if (!identity || !Number.isFinite(time)) return null;
  const after = (value: number) => Number.isFinite(value) && value > time + 1e-6;
  // 点名只看用户点过的 clicks：补点名重跑后 anchorTimes 里混着对调换算的时刻（审查 2026-11-30 建议 5）。旧项目没有 clicks 时用 anchorTimes。
  const namings = (Array.isArray(identity.clicks) && identity.clicks.length > 0
    ? identity.clicks.map((click) => click.pts)
    : Array.isArray(identity.anchorTimes) ? identity.anchorTimes : []).filter(after);
  const naming = namings.length ? Math.min(...namings) : Infinity;
  // 一团人挤在一起时相邻几帧会陆续记好几次：起点后 1 秒内的不当终点，免得只改零点几秒（审查建议 2）。
  const crowdings = crowdingTimes(identity, a, b).filter((at) => at > time + crowdingGap);
  const crowding = crowdings.length ? Math.min(...crowdings) : Infinity;
  if (!Number.isFinite(naming) && !Number.isFinite(crowding)) return null;
  return naming <= crowding + 1e-6 ? { time: naming, kind: "naming" } : { time: crowding, kind: "crowding" };
}

/** a 或 b 和别人挤到一起的时刻。 */
function crowdingTimes(identity: IdentityRunMeta, a: number, b: number): number[] {
  return (identity.mergeEvents ?? [])
    .filter((event) => Number.isFinite(event.time) && Array.isArray(event.dancers) && (event.dancers.includes(a) || event.dancers.includes(b)))
    .map((event) => event.time);
}

/** 对调从哪一刻起、到哪一刻止（不含；null = 到结尾）。 */
interface SwapRange { start: number; end: ConfirmationPoint | null }

/**
 * 停在 time 对调 a、b 时换哪一段：起点和终点都不落在队形中间，一个队形要么整个换、要么不换。
 * 站定的队形里没有人换位，编号不会在中途对调一次；从中间切开只会把一个队形切成两个、把它的开始往后推
 *（盲审第七轮 1.2 / 2.15：停在队形 4 的 0:22 对调，7 个队形变 8 个，斜线被点名那一刻切成两段）。
 * - 停在队形里：从这个队形开始之前换起；停在换位途中：就从这一刻换起。
 * - 终点是两人下一次被确认（nextConfirmationTime）。点名落在后面某个队形里：那个队形的编号是对的，换到它开始之前；
 *   落在眼下这个队形里的点名不算，用户正在说这个队形错了。两人在队形里又挤到一起：离队形开始更近就换到它开始之前，否则换到它结束之后。
 * - 停在视频放完以后：那里没有画面，只有人自己排的队形（cards 是现在每个队形占哪一段）。从眼下这个队形开始的时刻换起，一直到结尾。
 */
export function swapRangeAt(
  run: AutoFormationAnalysisRun, time: number, a: number, b: number,
  cards: ReadonlyArray<{ formationId: string; start: number; end: number }> = [],
): SwapRange {
  const holds = [...run.segments].sort((x, y) => x.startTime - y.startTime);
  if (time > lastFrameTime(run) + 1e-6 && cards.length > 0) {
    // 眼下的队形；停在两个队形中间就从这一刻换起，后面再没有队形时说的是最后那一个。
    const card = cards.find((item) => time >= item.start - 1e-6 && time <= item.end + 1e-6) ??
      (cards.some((item) => item.start > time) ? undefined : cards.reduce((last, item) => item.start > last.start ? item : last));
    const hold = holds.find((item) => item.linkedFormationId === card?.formationId);
    return hold && hold.endTime < time ? swapRangeAt(run, hold.endTime, a, b) : { start: card?.start ?? time, end: null };
  }
  const holdAt = (t: number) => holds.findIndex((hold) => t >= hold.startTime - 1e-6 && t <= hold.endTime + 1e-6);
  /** 第 index 个队形开始之前换：它和前一个队形之间、不早于 from，这两人离得最近的那一刻（在这里换，走的路线不会一下跳开）。 */
  const before = (index: number, from = 0): number => index === 0 ? 0
    : closestMoment(run.frames, Math.max(holds[index - 1].endTime, from), holds[index].startTime, a, b);
  const here = holdAt(time);
  const start = here < 0 ? time : before(here);
  /** 换到第 index 个队形开始之前；后面没有队形了就是到结尾。 */
  const until = (index: number, kind: ConfirmationPoint["kind"]): SwapRange =>
    ({ start, end: index < holds.length ? { time: before(index, start), kind } : null });
  if (here >= 0 && run.identity && crowdingTimes(run.identity, a, b)
    .some((at) => at > time + CROWDING_END_MIN_GAP_SECONDS && at <= holds[here].endTime)) return until(here + 1, "crowding");
  const next = here < 0 ? nextConfirmationTime(run, time, a, b) : nextConfirmationTime(run, holds[here].endTime, a, b, 0);
  const at = next ? holdAt(next.time) : -1;
  if (!next || at < 0) return { start, end: next };
  const early = next.kind === "naming" || next.time - holds[at].startTime < holds[at].endTime - next.time;
  return until(early ? at : at + 1, next.kind);
}

/** 逐帧编号到哪一刻为止；再往后没有画面，那里的队形都是人自己排的。没有逐帧结果时是负无穷。 */
function lastFrameTime(run: Pick<AutoFormationAnalysisRun, "frames">): number {
  return run.frames.reduce((last, frame) => Math.max(last, frame.timestamp), Number.NEGATIVE_INFINITY);
}

/** (after, until] 里 a、b 两人的框离得最近的那一帧的时刻；没有两人都看得见的帧时是 until。 */
function closestMoment(frames: NativePoseFrameDetection[], after: number, until: number, a: number, b: number): number {
  let best = until;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    if (frame.timestamp <= after + 1e-6 || frame.timestamp > until + 1e-6) continue;
    const [p, q] = [a, b].map((id) => frame.persons.find((person) => person.targetDancerId === id && person.trackingState !== "lost")?.bbox);
    if (!p || !q) continue;
    const distance = Math.hypot((p.x1 + p.x2 - q.x1 - q.x2) / 2, p.y2 - q.y2);
    // 一样近时取晚的：贴着后面那个队形。
    if (distance <= bestDistance) { best = frame.timestamp; bestDistance = distance; }
  }
  return best;
}

/** 能不能对调：是身份阶段产出的结果，两个编号有效且不同。重算很慢，界面先用它当场回答。 */
export function canSwapDancers(run: AutoFormationAnalysisRun, time: number, a: number, b: number): boolean {
  const valid = (id: number) => Number.isInteger(id) && id >= 1 && id <= run.expectedPeople;
  return Boolean(run.identity && run.targetPoints) && valid(a) && valid(b) && a !== b && Number.isFinite(time);
}

/** 在识别结果上做一次对调并重新生成队形，站位没变的队形照原来的画；不能对调（canSwapDancers）时原样返回。 */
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
    /** 只换到这个时刻之前（不含）；不给 = 换到结尾（以前的行为）。 */
    endTime?: number;
    /** 记进对调记录里的 IdentityCorrection.placed。 */
    placed?: boolean;
  } = {},
): AutoFormationAnalysisRun {
  if (!run.identity || !run.targetPoints || !canSwapDancers(run, time, a, b)) return run;
  const endTime = validEndTime(time, options.endTime);
  const swapped = swapDancersFrom(run.frames, time, a, b, endTime);
  const current = options.current ?? { formations: run.formations, transitions: run.formationTransitions };
  const renumbered = (at: number, dancers: FormationDancer[]) =>
    at >= time - 0.02 && (endTime === undefined || at < endTime - 0.02) ? swapDancerPlacement(dancers, a, b) : dancers;
  return drawnAsBefore(current.formations, renumbered, carryReviewState(
    run,
    current,
    time,
    endTime,
    assembleFormationRunFromFrames({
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
      identity: withCorrection(run.identity, time, a, b, endTime, options.placed),
    }),
  ));
}

/**
 * 对调只换号，没有人挪过地方：重建出来的队形，识别到的站位和原来一样的（换过号的按换过的比），照原来的画，
 * 大小、形状、名字都不变。以前识别的作品里标准队形画的是固定大小，不这样的话，换两个号圆形就缩小一半，
 * 没换到的几段还是老大小（盲审第八轮复查）。刚识别的作品两边本来就一样。站位真的变了的照重建的。
 * 代表画面也还是原来那一刻：同一段站定里挑哪一帧，编号换了会挑得不一样，视频就从 0:08 跳到 0:10。
 * renumbered：at 这一刻的队形，原来的站位换过号是什么样。
 */
function drawnAsBefore(
  shown: Formation[],
  renumbered: (at: number, dancers: FormationDancer[]) => FormationDancer[],
  rebuilt: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  /** 「站位不太像常见的标准队形」说的是画出来的形状，跟着画走；别的原因照重建的。 */
  const withShapeDoubtOf = <T extends { reviewReasons?: FormationReviewReason[]; needsReview?: boolean; confirmed?: boolean }>(item: T, old: Formation): T => {
    const doubtOf = (reasons: FormationReviewReason[] | undefined) => (reasons ?? []).filter((reason) => reason.kind === "shape");
    const doubt = doubtOf(old.reviewReasons);
    if (doubt.length === doubtOf(item.reviewReasons).length) return item;
    const reasons = [...(item.reviewReasons ?? []).filter((reason) => reason.kind !== "shape"), ...doubt];
    const asked = item.needsReview || doubt.length > 0;
    return { ...(asked ? withoutConfirmation(item) : item), needsReview: asked, reviewReasons: reasons.length > 0 ? reasons : undefined };
  };
  const kept = new Map<string, { old: Formation; dancers: FormationDancer[] }>();
  const segmentOf = new Map(rebuilt.segments.map((segment) => [segment.linkedFormationId, segment]));
  const formations = rebuilt.formations.map((formation) => {
    const segment = segmentOf.get(formation.formationId);
    const raw = formation.rawDancers;
    if (!segment || !raw) return formation;
    for (const old of shown) {
      if (old.isManuallyEdited || old.videoTime < segment.startTime - 0.02 || old.videoTime > segment.endTime + 0.02) continue;
      const before = renumbered(old.videoTime, old.rawDancers ?? old.dancers);
      const match = before.length === raw.length ? matchPlacements(before, raw) : null;
      if (!match) continue;
      const drawn = new Map(renumbered(old.videoTime, old.dancers).map((dancer) => [dancer.id, dancer]));
      const spots = new Map(raw.map((dancer, index) => [dancer.id, drawn.get(before[match.get(index)!].id)]));
      if (formation.dancers.some((dancer) => !spots.get(dancer.id))) continue;
      const dancers = formation.dancers.map((dancer) => {
        const { x, y, depthLayer } = spots.get(dancer.id)!;
        return { ...dancer, x, y, ...(depthLayer !== undefined ? { depthLayer } : {}) };
      });
      kept.set(formation.formationId, { old, dancers });
      const label = /^队形 \d+( · .+)?$/.exec(old.name);
      return withShapeDoubtOf({
        ...formation, videoTime: old.videoTime, dancers, shape: old.shape, shapeRows: old.shapeRows, templateId: old.templateId,
        name: label ? formation.name.replace(/^(队形 \d+)(?: · .+)?$/, `$1${label[1] ?? ""}`) : formation.name,
      }, old);
    }
    return formation;
  });
  return {
    ...rebuilt,
    formations,
    segments: rebuilt.segments.map((segment) => {
      const same = kept.get(segment.linkedFormationId);
      return same ? withShapeDoubtOf({ ...segment, representativeTime: same.old.videoTime, dancers: same.dancers }, same.old) : segment;
    }),
  };
}

/**
 * a 号与 b 号互换站位（位置、前后层、跟踪信息）；编号、名字、颜色不动。两人缺一个时原样返回。
 * trackId 是这个编号在逐帧结果里对应哪条轨迹（复核页靠它把编号贴到视频里的人身上）。只换队形、逐帧编号没动时它跟着站位走；
 * 这段时间的逐帧编号也一起换过（framesRenumbered）时，逐帧结果里的 trackId 已经跟着编号改了，这里就留在编号上，
 * 不然等于换了两次：这一段视频上的编号看起来没换，段外反而换了（盲审第五轮第 1 条）。
 */
export function swapDancerPlacement(dancers: FormationDancer[], a: number, b: number, framesRenumbered = false): FormationDancer[] {
  const da = dancers.find((d) => d.id === a);
  const db = dancers.find((d) => d.id === b);
  if (!da || !db || da.unidentified || db.unidentified) return dancers;
  const placement = (d: FormationDancer) => ({
    x: d.x, y: d.y, depthLayer: d.depthLayer, depthUncertain: d.depthUncertain,
    ...(framesRenumbered ? {} : { trackId: d.trackId }), trackingState: d.trackingState, identityConfidence: d.identityConfidence,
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
 * 队形里的人变了以后，待确认原因里只留还在队形里的人（盲审第六轮 3.3：去掉 1 号以后黄字还写「1、6 号当时在画面里明显变矮」）。
 * 点了名的原因，人都不在了就整条去掉；本来就不点名的（形状待确认等）不动。没有变化时返回原数组。
 */
export function reviewReasonsAmong(
  reasons: FormationReviewReason[] | undefined,
  members: ReadonlySet<number>,
): FormationReviewReason[] | undefined {
  if (!reasons || reasons.length === 0) return reasons;
  let changed = false;
  const next: FormationReviewReason[] = [];
  for (const reason of reasons) {
    const gone = (ids: number[] | undefined) => Boolean(ids?.some((id) => !members.has(id)));
    if (!gone(reason.dancerIds) && !gone(reason.wholeDancerIds)) { next.push(reason); continue; }
    changed = true;
    const dancerIds = reason.dancerIds.filter((id) => members.has(id));
    if (dancerIds.length === 0) continue;
    next.push({
      ...reason,
      dancerIds,
      ...(reason.wholeDancerIds ? { wholeDancerIds: reason.wholeDancerIds.filter((id) => members.has(id)) } : {}),
    });
  }
  return changed ? next : reasons;
}

/**
 * 把 reviewReasons 中的舞者编号 a 与 b 互换并从小到大排序（同步互换 wholeDancerIds，C-09）。
 * 编号改过那一条里「改号以前」不再作数：这是单独换了一个队形，对调记录里算不出它还差什么。
 */
export function swapReviewReasons(
  reasons: FormationReviewReason[] | undefined,
  a: number,
  b: number,
): FormationReviewReason[] | undefined {
  if (!reasons || reasons.length === 0 || a === b) return reasons;
  const swapIds = (ids: number[]) =>
    [...new Set(ids.map((id) => (id === a ? b : id === b ? a : id)))].sort((x, y) => x - y);
  let changed = false;
  const next = reasons.map((reason) => {
    const hitDancer = reason.dancerIds.includes(a) || reason.dancerIds.includes(b);
    const hitWhole = reason.wholeDancerIds?.includes(a) || reason.wholeDancerIds?.includes(b);
    if (!hitDancer && !hitWhole) return reason;
    changed = true;
    const { before: _dropped, ...rest } = reason;
    return {
      ...rest,
      dancerIds: swapIds(reason.dancerIds),
      ...(reason.wholeDancerIds ? { wholeDancerIds: swapIds(reason.wholeDancerIds) } : {}),
    };
  });
  return changed ? next : reasons;
}

/**
 * 只在一个队形里对调两人（用户说「这个队形里 3 号和 5 号反了」）：队形和站定段里的两人站位互换，
 * 这段站定时间内的逐帧编号也一起换，之后再「从此起对调」重建时不会把这次改动冲掉。其余队形不动。
 */
export function swapInFormation(run: AutoFormationAnalysisRun, formationId: string, a: number, b: number, current = run.formations): AutoFormationAnalysisRun {
  const formation = run.formations.find((item) => item.formationId === formationId);
  if (a === b || !formation || !formation.dancers.some((d) => d.id === a && !d.unidentified) || !formation.dancers.some((d) => d.id === b && !d.unidentified)) return run;
  const span = scopedSwapSpan(run, formationId, current);
  const renumbered = span !== null;
  return {
    ...run,
    frames: span ? swapDancersFrom(run.frames, span.time, a, b, span.endTime) : run.frames,
    ...(span && run.identity ? { identity: withScopedSwap(run.identity, { ...span, a, b }) } : {}),
    formations: run.formations.map((item) => item.formationId === formationId
      ? {
          ...item,
          dancers: swapDancerPlacement(item.dancers, a, b, renumbered),
          ...(item.rawDancers ? { rawDancers: swapDancerPlacement(item.rawDancers, a, b, renumbered) } : {}),
          ...(item.reviewReasons ? { reviewReasons: swapReviewReasons(item.reviewReasons, a, b) } : {}),
        }
      : item),
    segments: run.segments.map((item) => item.linkedFormationId === formationId
      ? {
          ...item,
          dancers: swapDancerPlacement(item.dancers, a, b, renumbered),
          ...(item.reviewReasons ? { reviewReasons: swapReviewReasons(item.reviewReasons, a, b) } : {}),
        }
      : item),
  };
}

/** 逐帧编号里 a、b 两号换过以后，队形里的人对应的轨迹名跟着换（视频里的人还是那个人）。 */
function withTracksRenamed(dancers: FormationDancer[], a: number, b: number): FormationDancer[] {
  const renamed = new Map([[`dancer-${a}`, `dancer-${b}`], [`dancer-${b}`, `dancer-${a}`]]);
  if (!dancers.some((dancer) => dancer.trackId !== undefined && renamed.has(dancer.trackId))) return dancers;
  return dancers.map((dancer) => dancer.trackId !== undefined && renamed.has(dancer.trackId) ? { ...dancer, trackId: renamed.get(dancer.trackId) } : dancer);
}

/** 队形里的 a、b 换号，逐帧编号也换过：站位连着轨迹一起换，轨迹名再跟着逐帧编号换。 */
const renumberedPlacement = (dancers: FormationDancer[], a: number, b: number) => withTracksRenamed(swapDancerPlacement(dancers, a, b), a, b);

/**
 * 编辑页的「从此起对调编号」：队形从这个起一个个换号，识别结果里的逐帧编号也从这里起换、一直到结尾，并记下这次对调。
 * 以前只换队形图，视频上的号靠队形图的对应关系翻译：把这个队形一删，这一段视频和「存此刻」就都变回对调以前的号
 *（盲审第九轮 1.1）。和检查页的对调（swapKeepingEdits）不同，这里不重新切队形：编辑页要当场看到结果。
 * 返回 null：没有逐帧编号可换（不是识别出来的、其中一个是后来加的人、从视频放完以后换起），只换队形图。
 */
export function runRenumberedFrom(
  run: AutoFormationAnalysisRun | null, formations: ReadonlyArray<Formation>, time: number, a: number, b: number,
): AutoFormationAnalysisRun | null {
  if (!run?.identity || !canSwapDancers(run, time, a, b)) return null;
  const from = formations.find((formation) => Math.abs(formation.videoTime - time) < 0.02);
  const hold = run.segments.find((segment) => segment.linkedFormationId === from?.formationId);
  const own = from?.startTime ?? time;
  const start = hold ? Math.min(own, swapRangeAt(run, hold.representativeTime, a, b).start) : own;
  // 从前一个队形结束以后换起：中间手动加的队形没有站定段，swapRangeAt 不知道它在那里。
  const previous = Math.max(...formations.filter((formation) => formation.videoTime < time - 0.02).map((formation) => formation.endTime ?? formation.videoTime), -1);
  const first = run.frames.find((frame) => frame.timestamp + 1e-6 >= start && frame.timestamp > previous + 1e-6)?.timestamp;
  if (first === undefined) return null;
  const renumbered = <T extends { dancers: FormationDancer[]; rawDancers?: FormationDancer[]; reviewReasons?: FormationReviewReason[] }>(item: T): T => ({
    ...item, dancers: renumberedPlacement(item.dancers, a, b),
    ...(item.rawDancers ? { rawDancers: renumberedPlacement(item.rawDancers, a, b) } : {}),
    ...(item.reviewReasons ? { reviewReasons: swapReviewReasons(item.reviewReasons, a, b) } : {}),
  });
  return {
    ...run,
    frames: swapDancersFrom(run.frames, first, a, b),
    identity: withCorrection(run.identity, first, a, b, undefined, true),
    formations: run.formations.map((formation) => formation.videoTime >= first - 0.02 ? renumbered(formation) : formation),
    segments: run.segments.map((segment) => segment.representativeTime >= first - 0.02 ? renumbered(segment) : segment),
  };
}

/** 编辑页对调 a、b 以后，一个队形是什么样。framesRenumbered：这个队形所在的逐帧编号也换过了。 */
export function formationWithSwap(formation: Formation, a: number, b: number, scope: "from-here" | "this-only", framesRenumbered: boolean): Formation {
  const dancers = scope === "from-here"
    ? framesRenumbered ? renumberedPlacement(formation.dancers, a, b) : swapDancerPlacement(formation.dancers, a, b)
    // 只换位置时，视频里的人对应哪个编号不变（trackId 留在编号上），不然视频画面上这两个人的号在这个队形里会贴反。
    // 例外：以前的「从此起对调」没有换逐帧编号，这两个人对应的轨迹是交叉的；这一下是把这个队形换回来，号也一起回来。
    : swapDancerPlacement(formation.dancers, a, b, !tracksCrossed(formation.dancers, a, b));
  if (dancers === formation.dancers) return formation;
  // 两个人不都在这个队形里：站位没动，只是视频里的人改了名。
  const placed = formation.dancers.some((dancer) => dancer.id === a) && formation.dancers.some((dancer) => dancer.id === b);
  return {
    // 「从此起」一下改了后面好几个队形，人只看着眼下这一个：点过的「正确」说的不是现在这几个号了。
    // 只换这一个队形和拖动一样，是人看着它改的，照旧算确认过。
    ...(scope === "from-here" ? withoutConfirmation(formation) : formation), dancers,
    // 「从此起对调编号」是说编号认错了：识别到的站位里这两人也对调（和复核页的对调一致），否则「恢复原始站位」会悄悄撤掉它
    //（审查 2026-11-30 必须改 1）。「交换位置（仅此队形）」是给两人换了位置，和拖动一样：视频里站的还是原来那样，原始站位不动
    //（盲审第七轮 3.8：换过位置的两个人，「原始站位」里也跟着换了，和视频对不上）。
    ...(formation.rawDancers && scope === "from-here"
      ? { rawDancers: framesRenumbered ? renumberedPlacement(formation.rawDancers, a, b) : swapDancerPlacement(formation.rawDancers, a, b) } : {}),
    ...(placed ? { isManuallyEdited: true } : {}),
    // 待确认原因里的编号跟着对调（审查 C-09）。
    ...(placed && formation.reviewReasons ? { reviewReasons: swapReviewReasons(formation.reviewReasons, a, b) } : {}),
  };
}

/**
 * 这两个编号现在认的视频里的人是对调过的（「从此起对调编号」带到了后面的队形），再换一次站位就正好各归各位：
 * 这时视频里谁是几号要跟着换回来，不然位置对了，视频上的号还反着。
 */
function tracksCrossed(dancers: FormationDancer[], a: number, b: number): boolean {
  const trackOf = (id: number) => dancers.find((dancer) => dancer.id === id)?.trackId;
  const own = (id: number, track: string | undefined) => Number(track === `dancer-${id}`);
  return own(a, trackOf(b)) + own(b, trackOf(a)) > own(a, trackOf(a)) + own(b, trackOf(b));
}

/**
 * 对调（整支舞的，或只在这个队形里的）正好把 a、b 换了过来：「交换位置（仅此队形）」就是单把这个队形换回来，号也一起回来。
 * 台上没有跟着那次对调换的（黄字正请人换过去，或者人自己把他们摆回去了）不算：号再跟着换，两边就还是反的（盲审第十轮 3.1）。
 */
export function swappedBackHere(run: AutoFormationAnalysisRun | null, formation: Formation, a: number, b: number): boolean {
  const asked = renumberedReason(formation);
  if ((asked && !asked.updated) || standCrossed(formation, a, b)) return false;
  const swaps = [...(run?.identity?.corrections ?? []), ...(run?.identity?.scopedSwaps ?? [])];
  return numberAfterSwaps(swaps, formation.videoTime, a) === b && numberAfterSwaps(swaps, formation.videoTime, b) === a;
}

/**
 * 「只在这个队形里对调」换哪一段逐帧编号：这个队形的站定段，从它开始到它结束后的第一帧之前（没有后面的帧就到结尾）。
 * 识别结果里没有这个队形的站定段（用户自己加的队形）时为 null：只换队形图，逐帧编号不动。
 */
type SwapSpan = Pick<IdentityCorrection, "time" | "endTime">;
function scopedSwapSpan(run: AutoFormationAnalysisRun, formationId: string, current: Formation[]): SwapSpan | null {
  // 改过时间后，排除让出的走位。两段确实共用一帧时，舞台还在显示前一张，这一帧只归前一张。
  const blocks = buildFormationTimeline(current, run.segments);
  const i = blocks.findIndex(block => block.formationId === formationId);
  if (i < 0 || blocks[i].byHand) return null;
  const { start, end } = blocks[i];
  const previousEnd = blocks[i - 1]?.end ?? -Infinity;
  const adjacent = blocks.slice(Math.max(0, i - 1), i + 1);
  const first = run.frames.find(frame => {
    const t = snapToTimelineBoundary(adjacent, frame.timestamp);
    return t >= start && t > previousEnd && t <= end;
  });
  if (!first) return null;
  const time = start <= previousEnd ? first.timestamp : Math.min(start, first.timestamp);
  const after = run.frames.find(frame => snapToTimelineBoundary(adjacent, frame.timestamp) > end)?.timestamp;
  return { time, ...(after !== undefined ? { endTime: after } : {}) };
}

function lastOverlapping(swaps: readonly IdentityCorrection[], span: SwapSpan): number {
  for (let i = swaps.length - 1; i >= 0; i--) {
    const stop = Math.min(swaps[i].endTime ?? Infinity, span.endTime ?? Infinity);
    if (stop - Math.max(swaps[i].time, span.time) > 1e-6) return i;
  }
  return -1;
}

const sameSpan = (a: SwapSpan, b: SwapSpan) => Math.abs(a.time - b.time) < 1e-6 && a.endTime === b.endTime;

/** 改过起止或被整段对调切开后，重新对调当前整卡不一定能撤回旧记录。 */
export function canReverseScopedSwap(run: AutoFormationAnalysisRun, formation: Formation, current: Formation[]): boolean {
  const swaps = run.identity?.scopedSwaps ?? [];
  if (!swaps.length) return false;
  const span = scopedSwapSpan(run, formation.formationId, current);
  if (!span) return false;
  const index = lastOverlapping(swaps, span);
  return index >= 0 && sameSpan(swaps[index], span);
}

/** 其他卡的独立对调不挡住本卡撤回。部分重叠的记录不可跳过。 */
function withScopedSwap(meta: IdentityRunMeta, swap: IdentityCorrection): IdentityRunMeta {
  const scoped = Array.isArray(meta.scopedSwaps) ? meta.scopedSwaps : [];
  const index = lastOverlapping(scoped, swap);
  const last = scoped[index];
  const undoes = last !== undefined && sameSpan(last, swap) &&
    Math.min(last.a, last.b) === Math.min(swap.a, swap.b) && Math.max(last.a, last.b) === Math.max(swap.a, swap.b);
  const next = undoes ? scoped.filter((_, i) => i !== index) : [...scoped, swap];
  const { scopedSwaps: _dropped, ...rest } = meta;
  return next.length > 0 ? { ...rest, scopedSwaps: next } : rest;
}

/** 舞者的名字和颜色是跟人走的（改一次全片生效）：重建出来的队形按编号从作品里带上（审查 41-5）；原始站位 rawDancers 一起带。 */
export function withDancerLooks(formations: Formation[], current: Formation[]): Formation[] {
  const looks = new Map<number, { name?: string; color?: string }>();
  for (const formation of current) {
    for (const dancer of formation.dancers) {
      if (!dancer.unidentified && !looks.has(dancer.id) && (dancer.name !== undefined || dancer.color !== undefined)) {
        looks.set(dancer.id, { name: dancer.name, color: dancer.color });
      }
    }
  }
  if (looks.size === 0) return formations;
  const withLook = (dancer: FormationDancer) => {
    if (dancer.unidentified) return dancer;
    const look = looks.get(dancer.id);
    if (!look) return dancer;
    return { ...dancer, ...(look.name !== undefined ? { name: look.name } : {}), ...(look.color !== undefined ? { color: look.color } : {}) };
  };
  return formations.map((formation) => ({
    ...formation,
    dancers: formation.dancers.map(withLook),
    ...(formation.rawDancers ? { rawDancers: formation.rawDancers.map(withLook) } : {}),
  }));
}

/** 重建后，落在用户删掉的时段里的队形去掉（补点名不能让删掉的队形回来，审查 41-3）。 */
export function withoutRemovedSpans(run: AutoFormationAnalysisRun, spans: Array<{ start: number; end: number }>): AutoFormationAnalysisRun {
  let out = run;
  for (const segment of run.segments) {
    if (spans.some((span) => segment.representativeTime >= span.start - 0.02 && segment.representativeTime <= span.end + 0.02)) {
      out = withoutFormation(out, segment.linkedFormationId);
    }
  }
  return out.identity ? { ...out, identity: { ...out.identity, ...(spans.length ? { removedSpans: spans } : {}) } } : out;
}

/** 把分析结果里队形的 id 换掉（队形、站定段、过渡一起；审查 41-6）。 */
function renameFormationIds(run: AutoFormationAnalysisRun, renamed: Map<string, string>): AutoFormationAnalysisRun {
  if (renamed.size === 0) return run;
  const id = (value: string) => renamed.get(value) ?? value;
  return {
    ...run,
    formations: run.formations.map((formation) => ({ ...formation, formationId: id(formation.formationId) })),
    segments: run.segments.map((segment) => ({ ...segment, linkedFormationId: id(segment.linkedFormationId) })),
    formationTransitions: run.formationTransitions.map((transition) => ({
      ...transition,
      fromFormationId: id(transition.fromFormationId),
      toFormationId: id(transition.toFormationId),
      transitionId: `transition-${id(transition.fromFormationId)}-${id(transition.toFormationId)}`,
    })),
  };
}

/** 改号以后作品里的结果：采用的分析（逐帧编号已改）+ 作品里的队形和过渡。 */
export interface IdentityCorrectionOutcome {
  analysis: AutoFormationAnalysisRun;
  formations: Formation[];
  transitions: FormationTransition[];
  /** 编号变了、已标待确认的队形数（手动改过的和原来不用确认的）。 */
  keptManual: number;
}

/** 改号的结果放回「新识别的」预览：队形和过渡就是预览自己的，「队形 N」按时间重排。 */
export function previewFromOutcome(outcome: IdentityCorrectionOutcome): AutoFormationAnalysisRun {
  return { ...outcome.analysis, formations: renumberAutoNames(outcome.formations),
    formationTransitions: outcome.transitions, applicationStatus: "preview" };
}

/** 自动名「队形 N · 形状」里的 N 按现在的次序重排；用户起的名字不动。 */
function renumberAutoNames(formations: Formation[]): Formation[] {
  return formations.map((formation, index) => ({
    ...formation,
    name: /^队形 \d+ · /.test(formation.name) ? formation.name.replace(/^队形 \d+/, `队形 ${index + 1}`) : formation.name,
  }));
}

/**
 * 给队形加上「编号改过」的待确认原因（同类合并，时刻取最早）。
 * updated：站位已经按新编号换过了（识别出来的队形重算过）；不给 = 手动改过的队形，原样留着没有跟着换。
 * swaps：这次对调以前已经有几次对调。给了就记下「改号以前不用确认」，之后换回来能照那时恢复（见 swappedBack）。
 */
export function withRenumberedReason(formation: Formation, dancerIds: number[], time: number, updated = false, swaps?: number): Formation {
  const others = (formation.reviewReasons ?? []).filter((reason) => reason.kind !== "renumbered");
  const previous = renumberedReason(formation);
  const ids = [...new Set([...(previous?.dancerIds ?? []), ...dancerIds])].filter(id => formation.dancers.some(d => !d.unidentified && d.id === id)).sort((x, y) => x - y);
  const asked = { ...withoutConfirmation(formation), needsReview: true };
  if (!ids.length) return { ...asked, reviewReasons: others };
  const at = previous?.time !== undefined ? Math.min(previous.time, time) : time;
  // 上一次站位跟着换了、这一次没有（或者反过来）：号换回去的时候站位还差一次，「改号以前」不再作数（盲审第十轮 3.1）。
  const before = previous ? (previous.updated === true) === updated ? previous.before : undefined
    : swaps !== undefined && formation.needsReview !== true ? { swaps, ...(formation.confirmed ? { confirmed: true } : {}) } : undefined;
  return { ...asked, reviewReasons: [{ kind: "renumbered", dancerIds: ids, time: at, ...(updated ? { updated: true } : {}), ...(before ? { before } : {}) }, ...others] };
}

const renumberedReason = (formation: Formation) => formation.reviewReasons?.find((reason) => reason.kind === "renumbered");

/** 「改号以前」不再作数：重新认过人，或者这次换号没有进对调记录。 */
function withoutBefore(formation: Formation): Formation {
  if (!renumberedReason(formation)?.before) return formation;
  return { ...formation, reviewReasons: formation.reviewReasons?.map(({ before: _dropped, ...reason }) => reason) };
}

/**
 * 站位要换成 dancers 了：改过号的那几个人被挪了地方（拖动、换摆法、用此刻替换），「改号以前」就不再作数。
 * 多半是照着黄字自己摆好的，之后把号换回来，站位又对不上了，不能照那时恢复成「已确认」（盲审第十轮 3.1）。
 */
export function withPeopleMoved(formation: Formation, dancers: FormationDancer[]): Formation {
  const spot = (list: FormationDancer[], id: number) => list.find((dancer) => dancer.id === id && !dancer.unidentified);
  const moved = renumberedReason(formation)?.dancerIds.some((id) => {
    const [from, to] = [spot(formation.dancers, id), spot(dancers, id)];
    return !from || !to || Math.hypot(from.x - to.x, from.y - to.y) > 0.05;
  });
  return moved ? withoutBefore(formation) : formation;
}

/**
 * 因为改号才变成待确认的队形，人又把号换回了那时的样子：照那时恢复，不用再核对一遍（盲审第十轮 4.6：换错了再换回来，
 * 第 2、3 个队形还留在待确认里）。swaps：现在的全部对调；last：最后一帧的时刻，之后的队形编号跟着它。
 * followed：这一次站位也跟着换了。站位以前跟着换过、之后手动改过的队形这一次没有跟着（换完号改过名、改过时间也算）：
 * 台上还是换过的样子，不能恢复，照实说没有更新（盲审第十轮 3.1）。
 */
function swappedBack(formation: Formation, swaps: ReadonlyArray<IdentityCorrection>, last: number, followed = false): Formation {
  const reason = renumberedReason(formation);
  const before = reason?.before;
  if (!before) return formation;
  const since = swaps.slice(before.swaps);
  const at = Math.min(formation.videoTime, last);
  if (formation.dancers.some(({ id, unidentified }) => !unidentified && numberAfterSwaps(since, at, id) !== id)) return formation;
  if (reason.updated && formation.isManuallyEdited && !followed) {
    const { before: _dropped, updated: _behind, ...left } = reason;
    return { ...formation, reviewReasons: formation.reviewReasons?.map((item) => item === reason ? left : item) };
  }
  return before.confirmed ? confirmedFormation(formation) : { ...formation, needsReview: false, reviewReasons: undefined };
}

/** 编辑页又「从此起对调」了一次（after），正好把最近一次对调换回来。 */
export function undoesLatestSwap(before: AutoFormationAnalysisRun, after: AutoFormationAnalysisRun): boolean {
  return standingSwaps(after.identity?.corrections ?? []).length < standingSwaps(before.identity?.corrections ?? []).length;
}

/**
 * 编辑页的「从此起对调编号」换回来：a、b 的站位也换回去，手动改过的队形一样换（那时就是一起换的）。
 * 那之后人又单独动过这两个人（把这个队形单独换回来过，或者自己把他们摆回去了），再换一次台上就反了：
 * 标出来请人看一眼，和视频对不上的说「没有自动更新」，不说「已经跟着换了」。
 */
export function placedBack(formation: Formation, run: AutoFormationAnalysisRun, time: number, a: number, b: number): Formation {
  const next = formationWithSwap(formation, a, b, "from-here", true);
  const alone = run.identity?.scopedSwaps?.some((swap) => swapCovers(swap, formation.videoTime) && [swap.a, swap.b].some((id) => id === a || id === b));
  const crossed = tracksCrossed(next.dancers, a, b) || standCrossed(next, a, b);
  return alone || crossed ? withRenumberedReason(next, [a, b], time, !crossed) : next;
}

/** 台上 a、b 两人站的是对方在视频里的位置。没有识别到的站位可比时是 false。 */
function standCrossed({ dancers, rawDancers }: Formation, a: number, b: number): boolean {
  const spots = [dancers, rawDancers ?? []].flatMap((list) => [a, b].map((id) => list.find((dancer) => dancer.id === id && !dancer.unidentified)));
  if (spots.some((spot) => !spot)) return false;
  const [hereA, hereB, seenA, seenB] = spots as FormationDancer[];
  const apart = (p: FormationDancer, q: FormationDancer) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
  return apart(hereA, seenB) + apart(hereB, seenA) < apart(hereA, seenA) + apart(hereB, seenB) - 1e-6;
}

/**
 * 对调两个编号，写回眼下看的那一份（作品，或还没采用的「新识别的」；主人 2026-11-30：「点两个人对调，但并没有对调」）：
 * - 逐帧编号照样从 time 起对调（视频上马上看得到），time 之后没手动改过的队形按新编号重算；
 * - 手动改过（或用户自己加的）队形不重算、原样保留；其中有这两个人的标「编号改过」待确认；
 * - time 之前的队形一律不动；
 * - 换到结尾时，视频放完以后的队形也跟着换两人的站位：那里没有画面可对，编号是照前面的队形排的（盲审第八轮 2.2：
 *   以前说「已对调」，台上一个没换）；其中已确认的退回待确认；
 * - 换回来的是编辑页「从此起对调编号」换的那一次：每个队形的站位照样一起换回去（placedBack，盲审第十轮 3.2）。
 * scope 给了队形 id 时只改这个队形的站定时段（「只改这个队形」），其余队形和逐帧编号不动。
 */
export function swapKeepingEdits(
  run: AutoFormationAnalysisRun,
  calibration: StageCalibration | null,
  current: { formations: Formation[]; transitions: FormationTransition[] },
  time: number,
  a: number,
  b: number,
  scope?: { formationId: string },
  /** 对调的终点（不含）；不给 = 换到结尾。只对「从此刻起」有用，scope 给了时不看。 */
  options: { endTime?: number } = {},
): IdentityCorrectionOutcome | null {
  if (a === b || !run.identity) return null;
  const autoIds = new Set(run.formations.map((formation) => formation.formationId));
  if (scope) {
    const target = current.formations.find((formation) => formation.formationId === scope.formationId);
    if (!target || !target.dancers.some((d) => d.id === a) || !target.dancers.some((d) => d.id === b)) return null;
    const analysis = autoIds.has(scope.formationId) ? swapInFormation(run, scope.formationId, a, b, current.formations) : run;
    // 这个队形站定时段的逐帧编号有没有跟着换（识别出来的队形有，用户自己加的没有）。
    const renumbered = analysis.frames !== run.frames;
    /** 是把「只改这个队形」换回来。这期间人自己把两个人摆回去过，再换就反了：标出来请人看一眼（同 placedBack）。 */
    const undone = (analysis.identity?.scopedSwaps?.length ?? 0) < (run.identity.scopedSwaps?.length ?? 0);
    const formations = current.formations.map((formation) => {
      if (formation.formationId !== scope.formationId) return formation;
      const next: Formation = {
        ...formation,
        dancers: swapDancerPlacement(formation.dancers, a, b, renumbered),
        ...(formation.rawDancers ? { rawDancers: swapDancerPlacement(formation.rawDancers, a, b, renumbered) } : {}),
        isManuallyEdited: true,
        ...(formation.reviewReasons ? { reviewReasons: swapReviewReasons(formation.reviewReasons, a, b) } : {}),
      };
      return undone && standCrossed(next, a, b) ? withRenumberedReason(next, [a, b], formation.videoTime, false) : next;
    });
    return { analysis, formations, transitions: current.transitions, keptManual: 0 };
  }
  const last = lastFrameTime(run);
  const swapCount = run.identity.corrections?.length ?? 0;
  const endTime = validEndTime(time, options.endTime);
  const latest = standingSwaps(run.identity.corrections ?? []).pop();
  /** 正好是把最近一次换回来，而那一次是编辑页连站位一起换的。 */
  const placed = latest?.placed === true && latest.time === time && latest.endTime === endTime &&
    [latest.a, latest.b].includes(a) && [latest.a, latest.b].includes(b);
  /** 这一次站位已经跟着换了的队形，不用重算、也不标「没有自动更新」。 */
  const followed = new Set<string>();
  const moved = current.formations.map((formation) => {
    if (formation.videoTime < time - 0.02) return formation;
    if (placed) {
      const next = endTime !== undefined && formation.videoTime >= endTime - 0.02 ? formation : placedBack(formation, run, time, a, b);
      if (next !== formation) followed.add(formation.formationId);
      return next;
    }
    if (endTime !== undefined || formation.videoTime <= last + 1e-6) return formation;
    const dancers = swapDancerPlacement(formation.dancers, a, b);
    if (dancers === formation.dancers) return formation;
    followed.add(formation.formationId);
    // 原来不用确认的退回待确认，和识别出来的队形同一条规矩（见 mergeRebuiltKeepingEdits）；本来就待确认的，原因跟着换号。
    if (formation.needsReview !== true || renumberedReason(formation)?.before) return withRenumberedReason({ ...formation, dancers }, [a, b], time, true, swapCount);
    return { ...formation, dancers, ...(formation.reviewReasons ? { reviewReasons: swapReviewReasons(formation.reviewReasons, a, b) } : {}) };
  });
  // 从视频放完以后换起：没有逐帧编号要改，也不用重算，对调记录里也没有这一次。
  if (time > last + 1e-6) {
    return followed.size > 0 ? { analysis: run, transitions: current.transitions, keptManual: 0,
      formations: moved.map((formation) => followed.has(formation.formationId) ? withoutBefore(formation) : formation) } : null;
  }
  const rebuilt = rebuildWithSwap(run, calibration, time, a, b, { current, endTime, placed });
  if (rebuilt === run) return null;
  const outcome = mergeRebuiltKeepingEdits(run, rebuilt, { ...current, formations: moved }, time, { settled: followed, swaps: swapCount });
  const swaps = outcome.analysis.identity?.corrections ?? [];
  return { ...outcome, formations: outcome.formations.map((formation) => swappedBack(formation, swaps, last, followed.has(formation.formationId))) };
}

/** 两次结果在 time 附近（±0.3 秒）逐帧编号变了的人（同一批检测框，按框对上）。 */
export function renumberedNear(before: AutoFormationAnalysisRun, after: AutoFormationAnalysisRun, time: number): number[] {
  const near = (frame: NativePoseFrameDetection) => Math.abs(frame.timestamp - time) <= 0.3 + 1e-6;
  const afterAt = new Map(after.frames.filter(near).map((frame) => [frame.timestamp, frame]));
  const changed = new Set<number>();
  for (const frame of before.frames.filter(near)) {
    const other = afterAt.get(frame.timestamp);
    if (!other) continue;
    for (const person of frame.persons) {
      const twin = other.persons.find((item) => Math.abs(item.bbox.x1 - person.bbox.x1) < 0.5 && Math.abs(item.bbox.y1 - person.bbox.y1) < 0.5 &&
        Math.abs(item.bbox.x2 - person.bbox.x2) < 0.5 && Math.abs(item.bbox.y2 - person.bbox.y2) < 0.5);
      if (person.targetDancerId === undefined) continue;
      if (!twin || twin.targetDancerId !== person.targetDancerId) {
        changed.add(person.targetDancerId);
        if (twin?.targetDancerId !== undefined) changed.add(twin.targetDancerId);
      }
    }
    for (const person of other.persons) {
      if (person.targetDancerId !== undefined && !frame.persons.some((item) => item.targetDancerId === person.targetDancerId)) changed.add(person.targetDancerId);
    }
  }
  return [...changed].sort((x, y) => x - y);
}

const sameSpot = (p: Formation, q: Formation) => Math.abs(p.videoTime - q.videoTime) < 0.05 && p.dancers.length === q.dancers.length &&
  matchPlacements(p.dancers, q.dancers) !== null;
/** 两份站位是不是同一批人站在同一处（差半格以内；没认出来的人互相可以对上）：是就返回 after 里第几个对应 before 里第几个。 */
function matchPlacements(before: FormationDancer[], after: FormationDancer[]): Map<number, number> | null {
  const candidates = before.map(d => after.flatMap((e,i) =>
    (d.unidentified ? e.unidentified : !e.unidentified && d.id === e.id) &&
    Math.abs(e.x-d.x)<0.5 && Math.abs(e.y-d.y)<0.5 ? [i] : []));
  const matched = new Map<number,number>();
  function assign(i: number, seen: Set<number>): boolean {
    for (const j of candidates[i]) {
      if (seen.has(j)) continue;
      seen.add(j);
      const previous = matched.get(j);
      if (previous === undefined || assign(previous,seen)) { matched.set(j,i); return true; }
    }
    return false;
  }
  return before.every((_,i)=>assign(i,new Set())) ? matched : null;
}

/**
 * 重建出来的队形按次序编号（auto-form-N），多切或少切一段，后面的编号就全部错开。
 * 留下来的卡片在 before 里有站定段的，重建后含它那一刻的段改用它的 id；其余和它们撞上的换一个没用过的，
 * 这样「只改这个队形」、删除、时间条按 id 找到的始终是这张卡自己的那一段。
 * ownHold：重建的这一段是不是要以自己的队形进作品（要就不让给留下来的卡片）。
 */
function idsForRebuilt(
  before: AutoFormationAnalysisRun,
  rebuilt: AutoFormationAnalysisRun,
  staying: Formation[],
  ownHold: (formationId: string) => boolean,
): Map<string, string> {
  const hadHold = new Set(before.segments.map((segment) => segment.linkedFormationId));
  const cards = staying.filter((formation) => hadHold.has(formation.formationId));
  const renamed = new Map<string, string>();
  const taken = new Set(staying.map((formation) => formation.formationId));
  const claimed = new Set<string>();
  for (const segment of rebuilt.segments) {
    if (ownHold(segment.linkedFormationId)) continue;
    const inside = cards.filter((card) => !claimed.has(card.formationId) &&
      card.videoTime >= segment.startTime - 0.02 && card.videoTime <= segment.endTime + 0.02);
    const card = inside.find((item) => item.formationId === segment.linkedFormationId) ??
      inside.sort((x, y) => Math.abs(x.videoTime - segment.representativeTime) - Math.abs(y.videoTime - segment.representativeTime))[0];
    if (!card) continue;
    claimed.add(card.formationId);
    renamed.set(segment.linkedFormationId, card.formationId);
  }
  for (const { formationId } of rebuilt.formations) {
    if (renamed.has(formationId)) continue;
    let id = formationId;
    for (let n = 2; taken.has(id); n += 1) id = `${formationId}-r${n}`;
    taken.add(id);
    renamed.set(formationId, id);
  }
  for (const [from, to] of renamed) if (from === to) renamed.delete(from);
  return renamed;
}

/** 一个队形又变成待确认，或者站位、编号不是人点「正确」时看的那一份了：不能再说「已确认」。 */
export function withoutConfirmation<T extends { confirmed?: boolean }>(formation: T): T {
  const { confirmed: _withdrawn, ...rest } = formation;
  return rest as T;
}

/** 有人对着视频点过「正确」的队形是什么样：不用再确认（见 settledFormation），并且记下有人确认过。 */
export function confirmedFormation(formation: Formation): Formation {
  return { ...settledFormation(formation), confirmed: true };
}

/**
 * 一个队形不用再确认以后的样子：不再待确认，不留待确认的原因，「前后位置没把握」的圈全部去掉
 *（主人 2026-12-25；标准队形和原始站位两份站位都去）。点「正确」和「重算以后和原来一样」都用它。
 */
function settledFormation(formation: Formation): Formation {
  return {
    ...formation,
    needsReview: false,
    reviewReasons: undefined,
    dancers: withoutDepthDoubts(formation.dancers),
    ...(formation.rawDancers ? { rawDancers: withoutDepthDoubts(formation.rawDancers) } : {}),
  };
}

/**
 * 改号后重建的结果（对调、补点名）合进作品：time 之前的队形原样；time 之后没手动改过的换成重建的
 * （和原来一模一样、原来不用确认的照旧，点过「正确」的照旧算确认过；编号却变了的退回待确认并说清是哪几号：点过「正确」的
 * 那一份已经不是现在这一份了，盲审第八轮 1.2）；手动改过或用户加的队形原样保留，附近编号变了的标「编号改过」。
 */
export function mergeRebuiltKeepingEdits(
  before: AutoFormationAnalysisRun,
  rebuilt: AutoFormationAnalysisRun,
  current: { formations: Formation[]; transitions: FormationTransition[] },
  time: number,
  options: {
    /** 补点名时为 true：退回待确认的队形也数进 keptManual（提示里一起报「编号有变的 N 个」），站位变了但看不出换了谁的也退回。 */
    countChangedConfirmed?: boolean;
    reviewAllManual?: boolean;
    /** 已经跟着换过编号的手动队形（视频放完以后的），不再标「没有自动更新」。 */
    settled?: ReadonlySet<string>;
    /** 对调时给：这次以前已经有几次对调（见 withRenumberedReason）。补点名是重新认人，对调记录会改写，不给，以前记的也作废。 */
    swaps?: number;
  } = {},
): IdentityCorrectionOutcome {
  const { countChangedConfirmed = false, reviewAllManual = false, settled, swaps } = options;
  const autoIds = new Set(before.formations.map((formation) => formation.formationId));
  // 用户手动改过的、自己加的（含预览里「存此刻」存下的）都不重算。
  const isManual = (formation: Formation) => formation.isManuallyEdited === true || !autoIds.has(formation.formationId) ||
    formation.formationId.startsWith(SAVED_MOMENT_ID);
  const at = time - 0.02;
  const last = lastFrameTime(before);
  const kept = current.formations.filter((formation) => formation.videoTime < at);
  let keptManual = 0;
  const manualAfter = current.formations.filter((formation) => formation.videoTime >= at && isManual(formation)).map((formation) => {
    // 视频放完以后的队形没有画面，编号跟着最后一帧。
    const changed = settled?.has(formation.formationId) ? []
      : renumberedNear(before, rebuilt, Math.min(formation.videoTime, last)).filter((id) => formation.dancers.some((d) => d.id === id));
    if (changed.length === 0) {
      if (!reviewAllManual) return formation;
      keptManual += 1;
      return { ...withoutConfirmation(formation), needsReview: true };
    }
    const asked = withRenumberedReason(formation, changed, time, false, swaps);
    // 正好换回去了的照原样恢复，不用再看：不算进「已标待确认」的数里（盲审第十轮 5.1）。
    const back = swaps === undefined ? asked : swappedBack(asked, rebuilt.identity?.corrections ?? [], last);
    if (back.needsReview) keptManual += 1;
    return back;
  });
  const autoAfter = current.formations.filter((formation) => formation.videoTime >= at && !isManual(formation));
  const settledAuto = autoAfter.filter((formation) => !formation.needsReview);
  /** 因为前面的对调才待确认的。 */
  const renumberedAuto = swaps === undefined ? [] : autoAfter.filter((formation) => renumberedReason(formation));
  const segmentOf = new Map(rebuilt.segments.map((segment) => [segment.linkedFormationId, segment]));
  const coveredByManual = (formation: Formation) => manualAfter.some((manual) => {
    const segment = segmentOf.get(formation.formationId);
    return segment
      ? manual.videoTime >= segment.startTime - 0.02 && manual.videoTime <= segment.endTime + 0.02
      : Math.abs(manual.videoTime - formation.videoTime) < 0.5;
  });
  const entering = rebuilt.formations.filter((formation) => formation.videoTime >= at && !coveredByManual(formation));
  const enteringIds = new Set(entering.map((formation) => formation.formationId));
  const renamed = idsForRebuilt(before, rebuilt, [...kept, ...manualAfter], (id) => enteringIds.has(id));
  const fresh = entering.map((formation) => {
    const looks = withDancerLooks([formation], current.formations)[0];
    const near = (old: Formation) => Math.abs(old.videoTime - formation.videoTime) < 0.5;
    const settledBefore = settledAuto.find(near);
    const renumberedBefore = renumberedAuto.find(near);
    let base: Formation = looks;
    if (settledBefore && sameSpot(settledBefore, formation)) {
      base = settledBefore.confirmed ? confirmedFormation(looks) : settledFormation(looks);
    } else if (settledBefore) {
      // 原来不用确认、这次编号变了：退回待确认，说清是哪几号（设计稿 R-2，审查 41-6）。
      const changed = renumberedNear(before, rebuilt, formation.videoTime);
      if (countChangedConfirmed) keptManual += 1;
      if (changed.length > 0 || countChangedConfirmed) {
        base = withRenumberedReason({ ...looks, needsReview: false, ...(settledBefore.confirmed ? { confirmed: true } : {}) },
          changed.length ? changed : looks.dancers.map((d) => d.id), time, true, swaps);
      }
    } else if (renumberedBefore) {
      // 还没核对，又对调了一次：编号改过这件事接着说；正好换回去的由 swappedBack 恢复。
      base = withRenumberedReason({ ...looks, reviewReasons: [renumberedReason(renumberedBefore)!, ...(looks.reviewReasons ?? [])] },
        renumberedNear(before, rebuilt, formation.videoTime), time, true);
    }
    const id = renamed.get(formation.formationId);
    return id === undefined ? base : { ...base, formationId: id };
  });
  const formations = [...kept, ...manualAfter, ...fresh].sort((x, y) => x.videoTime - y.videoTime)
    .map((formation) => swaps === undefined ? withoutBefore(formation) : formation);
  const known = [
    ...current.transitions,
    ...rebuilt.formationTransitions.map((transition) => ({
      ...transition,
      fromFormationId: renamed.get(transition.fromFormationId) ?? transition.fromFormationId,
      toFormationId: renamed.get(transition.toFormationId) ?? transition.toFormationId,
    })),
  ];
  const transitions: FormationTransition[] = [];
  for (let index = 1; index < formations.length; index += 1) {
    const from = formations[index - 1];
    const to = formations[index];
    const reuse = known.find((transition) => transition.fromFormationId === from.formationId && transition.toFormationId === to.formationId);
    if (reuse) { transitions.push({ ...reuse, transitionId: `transition-${from.formationId}-${to.formationId}` }); continue; }
    const startTime = Math.round(from.videoTime * 100) / 100;
    const endTime = Math.round(Math.max(from.videoTime, to.videoTime) * 100) / 100;
    transitions.push({
      transitionId: `transition-${from.formationId}-${to.formationId}`,
      fromFormationId: from.formationId,
      toFormationId: to.formationId,
      startTime,
      endTime,
      duration: Math.round((endTime - startTime) * 100) / 100,
      confidence: 0.5,
      needsReview: true,
    });
  }
  const ids = anonymousIdRegistry();
  const normalized = ids.formations(formations);
  return { analysis: ids.analysis(renameFormationIds(rebuilt, renamed)), formations: normalized, transitions, keptManual };
}

/** 一个人在队形站定时段里有直接编号（不是排除法补的、也不是没看见）的帧少于这个比例，就算这个人的编号没把握。 */
export { IDENTITY_DOUBT_SHARE };

/** 「经过并框事件后推断」的号（把握度 0.8 左右，低于 1、高于排除法的 0.6）。 */
const isInferred = (confidence: number | undefined) =>
  confidence !== undefined && confidence < 1 - 1e-6 && confidence > GUESSED_IDENTITY_CONFIDENCE + 1e-6;

/**
 * 每个队形里编号没把握的人（队形 id → 编号，从小到大）。复核时只请用户看这些，其余不打扰。
 * 判据（2026-11-30）：站定时段里这个人把握度为 1 的帧少于一半（缺号、排除法猜号多），
 * 或者这个人「经过并框事件后推断」的帧（把握度 0.8）超过站定时段的一半。
 * 开发集（studio-10 / studio-08）上约五分之一的队形会被标出来（改前口径）。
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
      let sure = 0;
      let inferred = 0;
      for (const frame of frames) {
        const person = frame.persons.find((item) => item.targetDancerId === dancer && item.trackingState !== "lost");
        if (!person) continue;
        if ((person.identityConfidence ?? 0) >= 1) sure += 1;
        else if (isInferred(person.identityConfidence)) inferred += 1;
      }
      if (sure < frames.length * IDENTITY_DOUBT_SHARE || inferred > frames.length * IDENTITY_DOUBT_SHARE) doubtful.push(dancer);
    }
    if (doubtful.length > 0) out.set(segment.linkedFormationId, doubtful);
  }
  return out;
}

/**
 * 这个队形没把握的人最近一次挤到一起的并框事件（给界面写原因：「1、2、4 号在 72 秒挤到一起，之后的编号是推断的」）。
 * 只看站定开始之前、上一次点名之后的事件；每个没把握的人取最近一次，去重后按时间排序。
 * 没有并框事件（旧项目、保守模式）或这个队形没有没把握的人时返回空数组。
 */
export function identityDoubtEvents(
  run: AutoFormationAnalysisRun | null | undefined,
  formationId: string,
): Array<{ time: number; dancers: number[] }> {
  const events = run?.identity?.mergeEvents ?? [];
  if (!run?.identity || events.length === 0) return [];
  const doubtful = identityDoubts(run).get(formationId);
  const segment = run.segments.find((item) => item.linkedFormationId === formationId);
  if (!doubtful?.length || !segment) return [];
  const start = segment.startTime;
  // 和 nextConfirmationTime 同一口径：有 clicks 时只看用户点过的名（anchorTimes 混着对调换算的时刻）。
  const namings = (Array.isArray(run.identity.clicks) && run.identity.clicks.length > 0
    ? run.identity.clicks.map((click) => click.pts)
    : Array.isArray(run.identity.anchorTimes) ? run.identity.anchorTimes : []
  ).filter((time) => Number.isFinite(time) && time <= start + 1e-6);
  const lastNaming = namings.length ? Math.max(...namings) : -Infinity;
  const picked = new Map<number, { time: number; dancers: number[] }>();
  for (const dancer of doubtful) {
    let latest: { time: number; dancers: number[] } | null = null;
    for (const event of events) {
      if (!(event.time > lastNaming + 1e-6 && event.time <= start + 1e-6)) continue;
      if (!event.dancers.includes(dancer)) continue;
      if (!latest || event.time > latest.time) latest = event;
    }
    if (latest) picked.set(latest.time, { time: latest.time, dancers: [...latest.dancers] });
  }
  return Array.from(picked.values()).sort((x, y) => x.time - y.time);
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
  endTime: number | undefined,
  rebuilt: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  // 对调只改 [time, endTime)：完全在这段之前或之后的站定段 / 过渡沿用原来的确认状态
  const untouched = (start: number, end: number) => end < time || (endTime !== undefined && start >= endTime - 0.02);
  const removed = before.identity?.removedSpans ?? [];
  let run = rebuilt;
  for (const segment of rebuilt.segments) {
    if (untouched(segment.startTime, segment.endTime) && removed.some((span) =>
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
    if (!segment || !untouched(segment.startTime, segment.endTime)) return formation;
    const old = oldFormations.find((item) =>
      sameTime(item.segment.startTime, segment.startTime) && sameTime(item.segment.endTime, segment.endTime));
    if (!old || old.formation.needsReview) return formation;
    const seen = old.formation.confirmed ? { confirmed: true } : {};
    if (!formation.needsReview) return { ...formation, ...seen };
    confirmed.add(formation.formationId);
    const { reviewReasons: _cleared, ...rest } = formation;
    return { ...rest, needsReview: false, ...seen };
  });
  return {
    ...run,
    formations,
    segments: run.segments.map((segment) => {
      if (!confirmed.has(segment.linkedFormationId)) return segment;
      const { reviewReasons: _cleared, ...rest } = segment;
      return { ...rest, needsReview: false };
    }),
    formationTransitions: run.formationTransitions.map((transition) => {
      if (!untouched(transition.startTime, transition.endTime) || !transition.needsReview) return transition;
      const old = current.transitions.find((item) =>
        sameTime(item.startTime, transition.startTime) && sameTime(item.endTime, transition.endTime));
      return old && !old.needsReview ? { ...transition, needsReview: false } : transition;
    }),
    ...(run.identity ? { identity: { ...run.identity, ...(removed.length ? { removedSpans: removed } : {}) } } : {}),
  };
}

/**
 * 从一次识别结果里去掉一个队形（用户说它不对）：连同它的站定段和进出它的过渡一起去掉，
 * 其余队形按顺序重新编号命名。逐帧数据不动。
 */
export function withoutFormation(run: AutoFormationAnalysisRun, formationId: string): AutoFormationAnalysisRun {
  if (!run.formations.some((formation) => formation.formationId === formationId)) return run;
  const formations = renumberAutoNames(run.formations.filter((formation) => formation.formationId !== formationId));
  const gone = run.segments.find((segment) => segment.linkedFormationId === formationId);
  return {
    ...run,
    ...(run.identity && gone ? { identity: {
      ...run.identity,
      removedSpans: [...(run.identity.removedSpans ?? []), { start: gone.startTime, end: gone.endTime }],
    } } : {}),
    formations,
    segments: run.segments.filter((segment) => segment.linkedFormationId !== formationId),
    formationTransitions: run.formationTransitions.filter((transition) =>
      transition.fromFormationId !== formationId && transition.toFormationId !== formationId),
  };
}

/**
 * 两个队形中间加进来一个以后，走到后一个的过渡改从新加的那个算起：人是从那里走过来的。
 * 不改的话，检查页还说「只差从队形 3 走到这里的这段过渡」，中间明明有队形 4（盲审第九轮 3.14）。要不要确认照旧。没有要改的返回原数组。
 */
export function transitionsFromNeighbours(transitions: FormationTransition[], formations: readonly Formation[]): FormationTransition[] {
  const ordered = [...formations].sort((a, b) => a.videoTime - b.videoTime);
  const next = transitions.map((transition) => {
    const to = ordered.findIndex((formation) => formation.formationId === transition.toFormationId);
    const from = ordered.findIndex((formation) => formation.formationId === transition.fromFormationId);
    if (from < 0 || to - from < 2) return transition;
    const { formationId, videoTime } = ordered[to - 1];
    return { ...transition, transitionId: `transition-${formationId}-${transition.toFormationId}`, fromFormationId: formationId,
      startTime: videoTime, duration: transition.endTime - videoTime };
  });
  return next.some((transition, index) => transition !== transitions[index]) ? next : transitions;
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

/** 预览里「存此刻」存下的队形，id 以它开头。 */
const SAVED_MOMENT_ID = "auto-form-snap-";

export type SnapshotFailure = "not-identity" | "not-everyone-visible";

type MomentFormation = {
  formation: Formation;
  segment: AutoFormationAnalysisRun["segments"][number];
};

type MomentSource = Pick<AutoFormationAnalysisRun, "sampleFps" | "frames">;

function sampledFrame(run: MomentSource, time: number) {
  const tolerance = (1 / run.sampleFps) * 0.6;
  return run.frames.reduce<NativePoseFrameDetection | null>((best, item) =>
    Math.abs(item.timestamp - time) <= tolerance && (!best || Math.abs(item.timestamp - time) < Math.abs(best.timestamp - time))
      ? item : best, null);
}

const savedTime = (frame: NativePoseFrameDetection) => Math.round(frame.timestamp * 100) / 100;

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
  const frame = sampledFrame(run, time);
  const seen = new Set(frame?.persons.map((person) => person.targetDancerId));
  if (!frame || Array.from({ length: run.expectedPeople }, (_, index) => index + 1).some((dancer) => !seen.has(dancer))) {
    return { failure: "not-everyone-visible" };
  }
  // 借用正常的生成流程：把这一帧当成站定两帧的一段，得到舞台位置、形状和名字。
  const mini = withRecognisedSize(withRegularShapes(buildAutoFormationAnalysisRun({
    frames: [frame, { ...frame, timestamp: frame.timestamp + step }],
    expectedPeople: run.expectedPeople, sampleFps: run.sampleFps, maxFormations: 1, minStableSeconds: 0,
    calibration, platform: run.platform, model: run.model, engine: run.engine,
    targetPoints: run.targetPoints, targetMinimumConfidence: IDENTITY_MIN_DETECTION_SCORE,
    maxHeldDancers: maxHeldDancersFor(run.expectedPeople), clampToStage: true,
    frameMotion: () => ({ hold: 0, calmness: 0 }),
    // 位置用整段识别的地面透视和比例尺，和已有的队形对得上。
    groundFrames: run.frames,
  }), run.frames, calibration ?? null));
  const made = mini.formations[0];
  if (!made || !mini.segments[0]) return { failure: "not-everyone-visible" };
  const key = Math.round(frame.timestamp * 100);
  const formationId = `${SAVED_MOMENT_ID}${key}`;
  const timestamp = savedTime(frame);
  return {
    formation: { ...made, formationId, videoTime: timestamp },
    segment: {
      ...mini.segments[0], segmentId: `auto-segment-snap-${key}`, linkedFormationId: formationId,
      startTime: timestamp, endTime: timestamp, representativeTime: timestamp,
      sourceFrameTimestamps: [timestamp], positionFrameTimestamps: [timestamp],
    },
  };
}

/** 把 planMomentSave 的 insert 结果按时间插进一次识别结果（预览）里，并重排「队形 N」。 */
export function withMomentInserted(run: AutoFormationAnalysisRun, snapshot: MomentFormation): { run: AutoFormationAnalysisRun; formationId: string } {
  const formations = renumberAutoNames([...run.formations, snapshot.formation].sort((a, b) => a.videoTime - b.videoTime));
  const formationTransitions = transitionsFromNeighbours(run.formationTransitions, formations);
  return {
    formationId: snapshot.formation.formationId,
    run: {
      ...run,
      formations,
      ...(formationTransitions !== run.formationTransitions ? { formationTransitions } : {}),
      segments: [...run.segments, snapshot.segment].sort((a, b) => a.startTime - b.startTime),
    },
  };
}

/**
 * 「存此刻」要做的事。复核页一选队形就把视频停在那个队形的时刻上，所以「存此刻」最常见的情形是
 * 这一刻已经属于某个队形：这时不能再新建（会和它撞在同一时刻），改成用这一刻的站位替换它。
 * - insert：这一刻还不属于任何队形，新建一个（formation 之外带上它的站定段，预览里要一起插）。
 * - replace：这一刻落在 target 的有效站定段里（前后各宽 0.5 秒），或离 target 的时刻不到 minGap 秒。
 *   dancers 是替换后的舞者：位置取这一刻识别到的；这一刻没有的人（手动加的）留在原位。
 * 两种情形里，舞者的名字、颜色都按编号沿用作品里已有的（withDancerLooks；替换时 target 里的优先）。
 * 用户已经去掉的人不替他加回来（见 dancersTakenOut）；omitted 是这一刻识别到、因此没放进来的编号，弹窗里要说。
 * 视频里没有、用户自己加进来的人（「整支舞都加」），新建时也照前后队形放进去；carried 是这些编号，存完要说一声
 *（盲审第九轮 1.4：给整支舞加了 7 号，新存的队形里没有他，也不说）。
 * 这一刻有人没认出来时仍然存不了（not-everyone-visible）。
 */
export type MomentSave =
  | ({ kind: "insert"; omitted: number[]; carried: number[] } & MomentFormation)
  | { kind: "replace"; target: Formation; dancers: FormationDancer[]; omitted: number[] }
  | { failure: SnapshotFailure };

/** 识别把哪些编了号的人放进了这个队形：原始站位里的人；老作品没存原始站位，就看识别结果里的同一个队形。 */
function recognisedMembers(formation: Formation, run: AutoFormationAnalysisRun): number[] {
  const source = formation.rawDancers
    ?? run.formations.find((item) => item !== formation && item.formationId === formation.formationId)?.dancers ?? [];
  return source.filter((dancer) => !dancer.unidentified).map((dancer) => dancer.id);
}

/**
 * 用户已经去掉、「存此刻」不该再带回来的人（盲审第六轮 3.2：「整支舞都去掉」3 号，「存此刻 → 替换」又把他带回来了）：
 * - 整支舞都去掉的：识别把他放进过现在的某个队形，可现在哪个队形里都没有他；
 * - 只从 target 里去掉的：识别把他放进过 target，现在 target 里没有他（别的队形、新存的一刻里他照常在）。
 * 手工建的队形没有识别名单可比，谁也不算被去掉。
 */
function dancersTakenOut(run: AutoFormationAnalysisRun, formations: Formation[], target: Formation | null): Set<number> {
  const present = new Set(formations.flatMap((formation) => formation.dancers.map((dancer) => dancer.id)));
  const out = new Set(formations.flatMap((formation) => recognisedMembers(formation, run)).filter((id) => !present.has(id)));
  if (target) {
    const here = new Set(target.dancers.map((dancer) => dancer.id));
    for (const id of recognisedMembers(target, run)) if (!here.has(id)) out.add(id);
  }
  return out;
}

/**
 * 这支舞里现在还有哪些编号（从小到大）：1…expectedPeople 里去掉用户「整支舞都去掉」的人。
 * 检查页「几号是谁」的小图只列这些人（盲审第六轮 3.3：去掉的人还列在小图里，点他对调只得到「这个队形里没有这两个人」）。
 */
export function dancersInDance(run: AutoFormationAnalysisRun, formations: Formation[]): number[] {
  const out = dancersTakenOut(run, formations, null);
  return Array.from({ length: run.expectedPeople }, (_, index) => index + 1).filter((id) => !out.has(id));
}

/**
 * 没把握的提示只对眼下这个队形里还在的人说（members）：被去掉的人不再提，挤到一起的记录里也去掉他；
 * 记录里的人都不在了，这条记录不要。
 */
export function doubtsAmong(
  members: Iterable<number>,
  doubtful: number[],
  events: Array<{ time: number; dancers: number[] }>,
): { doubtful: number[]; events: Array<{ time: number; dancers: number[] }> } {
  const here = new Set(members);
  if (doubtful.every((id) => here.has(id)) && events.every((event) => event.dancers.every((id) => here.has(id)))) return { doubtful, events };
  return {
    doubtful: doubtful.filter((id) => here.has(id)),
    events: events.map((event) => ({ ...event, dancers: event.dancers.filter((id) => here.has(id)) })).filter((event) => event.dancers.length > 0),
  };
}

/** 站得比这还近（舞台坐标）就算叠在一起。 */
const ON_TOP_DISTANCE = 6;

/**
 * 视频里没有、但 time 前后两个队形里都有的人（只有一边有队形时看那一边）。位置照前一个队形；那里现在站着别人，
 * 就照后一个，再不行取两处中间。
 */
function dancersNotInVideo(run: AutoFormationAnalysisRun, formations: Formation[], time: number, present: FormationDancer[]): FormationDancer[] {
  const ordered = [...formations].sort((p, q) => p.videoTime - q.videoTime);
  const next = ordered.findIndex((formation) => formation.videoTime > time);
  const after = next < 0 ? undefined : ordered[next];
  const before = ordered[(next < 0 ? ordered.length : next) - 1];
  const added = ((before ?? after)?.dancers ?? []).filter((dancer) => dancer.id > run.expectedPeople && !dancer.unidentified);
  const placed: FormationDancer[] = [];
  for (const dancer of added) {
    const later = (after ?? before)?.dancers.find((item) => item.id === dancer.id);
    if (!later) continue;
    const spots = [dancer, later, { x: (dancer.x + later.x) / 2, y: (dancer.y + later.y) / 2 }];
    const room = (spot: { x: number; y: number }) => Math.min(...[...present, ...placed].map((other) => Math.hypot(other.x - spot.x, other.y - spot.y)));
    const spot = spots.find((item) => room(item) >= ON_TOP_DISTANCE) ?? spots.reduce((best, item) => room(item) > room(best) ? item : best);
    placed.push({ ...dancer, x: spot.x, y: spot.y });
  }
  return placed;
}

export function planMomentSave(
  run: AutoFormationAnalysisRun,
  formations: Formation[],
  calibration: StageCalibration | null,
  time: number,
  minGap: number,
): MomentSave {
  if (!run.identity || !run.targetPoints || !Number.isFinite(time)) return { failure: "not-identity" };
  const target = formationOwningMoment(formations, run.segments, time, minGap, run);
  const made = formationFromMoment(run, calibration, time);
  if ("failure" in made) return made;
  // 这一刻识别出来的人只有编号。名字和颜色跟人走，新建和替换都按编号从作品里带上，先看被替换的那个队形；
  // 以前只有替换带，新建的队形里用户起的名字就没了（2026-12-23 盲审 2.4）。
  const looked = withDancerLooks([made.formation], target ? [target, ...formations] : formations)[0];
  const out = dancersTakenOut(run, formations, target);
  const staying = <T extends { id: number }>(dancers: T[]) => dancers.filter((dancer) => !out.has(dancer.id));
  const omitted = looked.dancers.filter((dancer) => out.has(dancer.id)).map((dancer) => dancer.id).sort((a, b) => a - b);
  if (!target) {
    // 这一刻在一个已经删掉的队形的站定段里：没有队形会被撞上，照常新建。
    const present = staying(looked.dancers);
    const carried = dancersNotInVideo(run, formations, time, present);
    if (omitted.length === 0 && carried.length === 0) return { kind: "insert", ...made, formation: looked, omitted, carried: [] };
    // 人变了：形状和自动名字按现在的人重算；它仍是一个刚存下来的队形，不算手动改过。
    const formation = {
      ...withShapeOfDancers(looked, [...present, ...carried]),
      isManuallyEdited: looked.isManuallyEdited,
      ...(looked.rawDancers ? { rawDancers: staying(looked.rawDancers) } : {}),
    };
    return { kind: "insert", formation, segment: { ...made.segment, dancers: staying(made.segment.dancers) }, omitted, carried: carried.map((dancer) => dancer.id) };
  }
  const dancers = staying(looked.dancers);
  const fresh = new Set(dancers.map((dancer) => dancer.id));
  // 这一帧每个人都认到了。旧的「?」只是在替当时缺号的人占位，手工加的舞者才要另外留下。
  const added = target.dancers.filter((dancer) => !dancer.unidentified && !fresh.has(dancer.id));
  return { kind: "replace", target, dancers: [...dancers, ...added], omitted };
}

/** 存此刻只看当前有效的站定段。推算出的时间不是用户定的，只按队形自己的时刻判断。 */
export function formationOwningMoment(
  formations: Formation[],
  segments: AutoFormationAnalysisRun["segments"],
  time: number,
  minGap: number,
  source?: MomentSource,
): Formation | null {
  const byId = new Map(formations.map((formation) => [formation.formationId, formation]));
  const nearest = (candidates: Formation[]) => candidates.reduce<Formation | null>((best, formation) =>
    !best || Math.abs(formation.videoTime - time) < Math.abs(best.videoTime - time) ? formation : best, null);
  // 改过起止、插入队形让出走位后，原识别段可能横跨另一张卡。旁边那半秒的容差不能抢走当前卡。
  const timeline = buildFormationTimeline(formations, segments);
  const held = timeline.filter(block => !block.estimated);
  const t = snapToTimelineBoundary(timeline, time);
  const current = held.find(block => t >= block.start && t <= block.end);
  if (current) return byId.get(current.formationId)!;
  const near = nearest(formations);
  if (near && Math.abs(near.videoTime - time) < minGap) return near;
  // 实际插入用采样帧的百分秒。只在可能撞到已有卡时查帧，避免每次播放头移动都遍历整段视频。
  if (source && near && Math.abs(near.videoTime - time) <= minGap + 0.6 / source.sampleFps + 0.005) {
    const frame = sampledFrame(source, time);
    if (frame) {
      const timestamp = savedTime(frame);
      const collision = nearest(formations.filter(formation => Math.abs(formation.videoTime - timestamp) < minGap));
      if (collision) return collision;
    }
  }
  return nearest(held.filter(block => time >= block.start - 0.5 && time <= block.end + 0.5)
    .map(block => byId.get(block.formationId)!));
}

/** 预览里把一个队形的舞者换掉（形状、自动名字跟着重算，点过的「正确」不再算）；没有这个队形时原样返回。 */
export function withFormationDancers(
  run: AutoFormationAnalysisRun,
  formationId: string,
  dancers: FormationDancer[],
): AutoFormationAnalysisRun {
  if (!run.formations.some((formation) => formation.formationId === formationId)) return run;
  return {
    ...run,
    formations: run.formations.map((formation) =>
      formation.formationId === formationId ? withShapeOfDancers(withPeopleMoved(withoutConfirmation(formation), dancers), dancers) : formation),
  };
}
