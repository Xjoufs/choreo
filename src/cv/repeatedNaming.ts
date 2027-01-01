import type { Formation } from "../types/formation";
import { resolveRemovedSpans } from "./slotOccupancy";
import type { AutoFormationAnalysisRun, AutoFormationSegment, IdentityRunMeta, NativePoseDetectionCandidate, NativePoseFrameDetection } from "../types/nativePose";
import { namingsAsShown, type NamingClicks } from "./namingAfterSwaps";
import { standingSwaps, swapCovers } from "./swapRecords";

/** 补点名的一次性上下文。只记录本轮复验过的时间段，绝不写回项目。 */
export interface RepeatedNaming {
  source: AutoFormationAnalysisRun;
  shown: Formation[];
  swap?: never;
  intervals: Map<AutoFormationSegment, boolean>;
}

// 都是经过解析的普通数据。数组保序，字段同值，不能因存盘调整了键的顺序而判成两套实测。
function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (Array.isArray(b)) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every(k => Object.prototype.hasOwnProperty.call(y, k) && equal(x[k], y[k]));
}

/** 只为比较补齐 projectStorage 和 normalizeKeypoints 派生的序号，不修改检测结果。 */
function observation(frame: NativePoseFrameDetection, fps: number) {
  const indexed = (p: NativePoseDetectionCandidate) =>
    ({ ...p, keypoints: p.keypoints.map((k, i) => ({ ...k, index: k.index ?? i })) });
  return { ...frame, frameIndex: frame.frameIndex ?? Math.round(frame.timestamp * fps),
    persons: frame.persons.map(indexed), detectionCandidates: frame.detectionCandidates?.map(indexed) };
}

const ordered = (clicks: NamingClicks[]) => clicks.map(c => ({
  pts: c.pts, points: [...c.points].sort((a, b) => a.dancer - b.dancer),
})).sort((a, b) => a.pts - b.pts);

/** 旧作品可能没写参考时刻。只认完整、逐人同点且唯一的那次点名。 */
function referenceOf(run: AutoFormationAnalysisRun) {
  const prior = run.identity, marks = run.targetPoints;
  if (prior?.referenceTime !== undefined || marks?.length !== run.expectedPeople) return prior?.referenceTime;
  const hits = prior?.clicks?.filter(c => c.points.length === marks.length && marks.every((m, i) =>
    c.points.some(p => p.dancer === i + 1 && p.x === m.x && p.y === m.y)));
  return hits?.length === 1 ? hits[0].pts : undefined;
}

/** 原号独立重认并重新应用改号之后，整支舞的实测、人号、点名、证据和有效改号要逐项一致。 */
export function sameNaming(source: AutoFormationAnalysisRun, frames: NativePoseFrameDetection[],
  identity: IdentityRunMeta | undefined, fps: number, people: number): boolean {
  const old = source.identity;
  if (!old?.clicks?.length || !identity?.clicks?.length || old.tracking !== "auto" ||
    resolveRemovedSpans(source).length || old.scopedSwaps?.length || !old.corrections?.length || old.corrections.some(s => s.placed !== false) ||
    // beforeEdit 在没有走位证据或补框时不会写编号基准。新结果必须由原号独立组帧。
    (old.numberingBasis ? old.numberingBasis.labels !== 0 : !!old.routeEvidence?.length) || identity.numberingBasis?.labels !== 0 ||
    source.sampleFps !== fps || source.expectedPeople !== people || source.frames.length !== frames.length ||
    referenceOf(source) !== identity.referenceTime) return false;
  const meta = (m: IdentityRunMeta) => ({ ...m, clicks: undefined, numberingBasis: undefined,
    referenceTime: undefined, mirrorExclusion: m.mirrorExclusion ?? null });
  return equal(meta(old), meta(identity)) && equal(ordered(namingsAsShown(source, old.clicks)), ordered(identity.clicks)) &&
    frames.every((f, i) => f.timestamp === source.frames[i].timestamp && equal(observation(f, fps), observation(source.frames[i], fps)));
}

/** 重建、编辑合并都结束后才处理提醒。只延续同一笔仍生效的改号，不接管人员、位置和用户确认。 */
export function keepPendingSwap(repeat: RepeatedNaming | undefined, run: AutoFormationAnalysisRun, cards: Formation[],
  remind: (f: Formation, ids: number[], time: number, updated: boolean, swaps?: number) => Formation): Formation[] {
  if (!repeat?.intervals.size || !run.identity || !equal(repeat.source.identity?.corrections, run.identity.corrections)) return cards;
  const history = run.identity.corrections;
  const ids = (f: Formation) => f.dancers.map(p => p.id).sort((a, b) => a - b);
  const matches = new Map<Formation, { prior: Formation; times: number[]; restored: boolean }>();
  for (const [old, restored] of repeat.intervals) {
    const id = old.linkedFormationId;
    const shown = repeat.shown.filter(f => f.formationId === id), fresh = cards.filter(f => f.formationId === id);
    const hits = run.segments.filter(s => s.linkedFormationId === id);
    if (hits.length !== 1 || shown.length !== 1 || fresh.length !== 1) continue;
    const s = hits[0], f = fresh[0];
    if (!f.isAIGenerated || f.isManuallyEdited || f.rebuildOrigin || f.scopedAutoOrigin || f.startTime != null || f.endTime != null ||
      f.dancers.some(p => p.unidentified || p.id <= 0) || !equal(ids(shown[0]), ids(f)) ||
      s.startTime !== old.startTime || s.endTime !== old.endTime || s.representativeTime !== old.representativeTime ||
      f.videoTime !== s.representativeTime || !equal(s.sourceFrameTimestamps, old.sourceFrameTimestamps) ||
      !equal(s.positionFrameTimestamps, old.positionFrameTimestamps)) continue;
    matches.set(f, { prior: shown[0], times: s.sourceFrameTimestamps, restored });
  }
  const recovered = [...matches.values()].filter(m => m.restored);
  const edits = standingSwaps(history).filter(e => e.placed === false && recovered.some(m => m.times.every(t => swapCovers(e, t))));
  if (!edits.length) return cards;
  return cards.map(card => {
    const pair = matches.get(card);
    if (!pair || card.confirmed || pair.prior.confirmed || !pair.prior.needsReview) return card;
    const reasons = pair.prior.reviewReasons?.filter(r => r.kind === "renumbered"), reason = reasons?.[0];
    if (reasons?.length !== 1 || !reason?.updated || !reason.dancerIds?.length || reason.time === undefined) return card;
    const active = edits.filter(e => pair.times.every(t => swapCovers(e, t)));
    if (!active.some(e => e.time === reason.time) || !reason.dancerIds.every(i =>
      ids(card).includes(i) && active.some(e => e.a === i || e.b === i))) return card;
    // 只有这笔对调此前既没待核、也没确认过，用户明确换回来时才可清除对应提醒。
    const from = reason.before?.swaps;
    const remaining = from !== undefined && Number.isInteger(from) && from >= 0 ? standingSwaps(history.slice(from)) : [];
    const change = remaining[0];
    const undoable = remaining.length === 1 && change.placed === false && change.time === reason.time &&
      equal([change.a, change.b].sort((a, b) => a - b), reason.dancerIds) && pair.times.every(t => swapCovers(change, t)) &&
      !reason.before?.confirmed && !card.needsReview && !card.reviewReasons?.length &&
      pair.prior.reviewReasons?.length === 1 && !pair.prior.nameEdited;
    return remind(card, reason.dancerIds, reason.time, true, undoable ? from : undefined);
  });
}
