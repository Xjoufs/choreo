import type { Formation, FormationDancer } from "../types/formation";
import { continuityView, proposalEvidence } from "./identityContinuity";
import { swapCovers } from "./swapRecords";
import type { AutoFormationAnalysisRun, AutoFormationSegment, NativePoseDetectionCandidate as Box,
  NativePoseFrameDetection as Frame, NativePosePoint as Point } from "../types/nativePose";
import { boxIou, ELIMINATION_TRACK_MAX_SPEED_HEIGHTS, ELIMINATION_TRACK_MIN_SCORE, foregroundOverlapOf, GUESSED_IDENTITY_CONFIDENCE,
  IDENTITY_MIN_DETECTION_SCORE, OCCLUDED_OVERLAP, OVERLAP_FOOT_THRESHOLD } from "./identityFrames";
import { isShapeCard, observationFor, observationScope, resolveRemovedSpans, type ObservationScope } from "./slotOccupancy";

type Observation = { box: Box; foot: Point; dancer?: FormationDancer };
type Sample = { t: number; dancers: FormationDancer[]; routeIds: number[] };
export type AnonymousTransition = { start: number; end: number; step: number; count: number; samples: Sample[] };

export function sameCard(shown: Formation, original: Formation | undefined, span: AutoFormationSegment) {
  if (!original?.isAIGenerated || original.isManuallyEdited || shown.isManuallyEdited || !shown.isAIGenerated ||
      shown.startTime !== undefined || shown.endTime !== undefined || original.formationId !== shown.formationId ||
      shown.videoTime !== original.videoTime || shown.videoTime !== span.representativeTime ||
      new Set(shown.dancers.map(d => d.id)).size !== shown.dancers.length) return false;
  return [original.dancers, original.rawDancers].some(list => list?.length === shown.dancers.length &&
    shown.dancers.every(d => list.some(p => p.id === d.id && p.trackId === d.trackId &&
      !!p.unidentified === !!d.unidentified && p.x === d.x && p.y === d.y)));
}

// 「从此起对调编号」为保留复核记录也会置手改标志。逐帧、识别卡和显示卡
// 同步改了号且站位仍逐点一致时，允许跟看及再次改号复用实测。旧档和真手摆保持锁定。
export function measuredCard(run: Pick<AutoFormationAnalysisRun,"segments"> & Partial<Pick<AutoFormationAnalysisRun,"formations"|"identity">>, card: Formation, index: number) {
  if (!card.isManuallyEdited || card.positionEdited || card.vacated || card.rebuildOrigin || card.scopedAutoOrigin) return card;
  const original=run.formations?.[index],span=run.segments[index];
  if (!original || original.positionEdited || !span || span.linkedFormationId!==card.formationId) return card;
  // 后续还可能换过单个在场号码。由新到旧还原当时的在场名单。
  const roster=new Set(card.dancers.filter(d=>!d.unidentified && d.id>0).map(d=>d.id));
  const swaps=run.identity?.corrections ?? [];
  let placed=false;
  for (let i=swaps.length-1;i>=0;i--) {
    const c=swaps[i],a=roster.has(c.a),b=roster.has(c.b);
    if (a && b && c.placed && c.a!==c.b && c.time<=span.endTime &&
        (c.endTime===undefined || card.videoTime<c.endTime)) { placed=true; break; }
    if (a!==b && swapCovers(c,card.videoTime)) {
      roster.delete(a ? c.a : c.b);
      roster.add(a ? c.b : c.a);
    }
  }
  if (!placed) return card;
  const auto={...card,isManuallyEdited:false};
  if (!sameCard(auto,original,span)) return card;
  if (card.rawDancers || original.rawDancers) {
    if (!card.rawDancers || !original.rawDancers ||
        !sameCard({...auto,dancers:card.rawDancers},{...original,dancers:original.rawDancers},span)) return card;
  }
  return auto;
}

// 只认本次采样的框。补点名时沿用的邻帧位置与当前框相同也不算本帧证据。
// D11a：能不能当实名证据只问 slotOccupancy.observationFor（口径由调用方按当前卡 / 过渡两边经 observationScope 取得）。
function measuredDancer(box: Box, frame: Frame, cast: Map<number, FormationDancer>, scope: ObservationScope) {
  if (box.confidence < ELIMINATION_TRACK_MIN_SCORE) return;
  const matches = frame.persons.filter(p => p.bbox && boxIou(p.bbox, box.bbox) === 1);
  const p = matches[0];
  if (matches.length !== 1 || !observationFor(scope, frame, p, box.footPoint).named || !p.targetDancerId || p.trackingState !== "tracked" || p.needsReview ||
      p.identityConfidence !== 1 || p.confidence !== box.confidence || p.keypoints?.length !== box.keypoints?.length ||
      !p.keypoints?.every((k, i) => k.name === box.keypoints[i].name && k.x === box.keypoints[i].x &&
        k.y === box.keypoints[i].y && k.score === box.keypoints[i].score) ||
      frame.persons.some(q => q !== p && (q.trackId === p.trackId || q.targetDancerId === p.targetDancerId)) ||
      frame.detectionCandidates?.filter(b => b.bbox && boxIou(b.bbox, box.bbox) === 1).length !== 1) return;
  const dancer = cast.get(p.targetDancerId);
  return dancer?.trackId === p.trackId ? dancer : undefined;
}

const height = (b: Box) => b.bbox.y2 - b.bbox.y1;
const distance = (a: Observation, b: Observation) => Math.hypot(a.foot.x - b.foot.x, a.foot.y - b.foot.y);

export function observedBoxes(frame: Frame, cast: Map<number, FormationDancer>, footOf: (box: Box) => Point,
  scope: ObservationScope) {
  const { width, height: h } = frame.imageSize;
  if (!(width > 0 && h > 0) || frame.rawDetectionCount === 0 || frame.detectionCount === 0) return [];
  const seen: Observation[] = [];
  for (const box of frame.detectionCandidates ?? []) {
    if (!box.bbox || !(box.confidence >= IDENTITY_MIN_DETECTION_SCORE)) continue;
    const { x1, y1, x2, y2 } = box.bbox;
    if (![x1, y1, x2, y2, box.confidence].every(Number.isFinite) || x1 < 0 || y1 < 0 ||
        x2 > width || y2 > h || x2 <= x1 || y2 <= y1) continue;
    const foot = footOf(box);
    const margin = .05 * height(box);
    if (![foot.x, foot.y].every(Number.isFinite) || foot.x < x1 - margin || foot.x > x2 + margin ||
        foot.y < y1 || foot.y > y2 + margin) continue;
    const dancer = measuredDancer(box, frame, cast, scope);
    // 舞室镜子在画面最边上露出的狭长残影，不能当成缺号的舞者。
    if (!dancer && (x1 < .005 * width || x2 > .995 * width) && x2 - x1 < .25 * height(box)) continue;
    seen.push({ box, foot, dancer });
  }
  return seen.sort((a, b) => b.box.confidence - a.box.confidence);
}

// 只有一张卡能确认身份时，交叉处的合框可能拿到了相邻人的编号。
// 要求本帧和两侧各两帧均有独占的同号实测。弱框也参加最近点竞争。
function continuous(groups: Observation[][], frames: Frame[], i: number, here: Observation, step: number) {
  const nearest = (p: Observation, others: Observation[], dt: number) => {
    const score = (q: Observation) => distance(p, q) / Math.min(height(p.box), height(q.box));
    const [a, b] = [...others].sort((x, y) => score(x) - score(y));
    if (a && score(a) <= ELIMINATION_TRACK_MAX_SPEED_HEIGHTS * dt && (!b || score(b) > score(a) + .05)) return a;
  };
  for (const dir of [-1, 1]) {
    let p = here;
    for (const j of [i, i + dir]) {
      const k = j + dir;
      if (!frames[k]) return false;
      const dt = Math.abs(frames[j].timestamp - frames[k].timestamp);
      if (dt > 1.5 * step) return false;
      const q = nearest(p, groups[k], dt);
      if (!q || q.dancer !== here.dancer || nearest(q, groups[j], dt) !== p) return false;
      p = q;
    }
  }
  return true;
}

// 单帧补卡上最后一个问号得到建议号，只能说明这一个框可能是谁。
// 不能因此让全组改按卡间插值，尤其不能在实际缺框时把下一张卡上的人提前画出来。
function needsObservations(card: Formation, segment: AutoFormationSegment) {
  if (card.dancers.some(d => d.unidentified)) return true;
  const times = segment.positionFrameTimestamps;
  return card.needsReview && segment.needsReview && times?.length === 1 && times[0] === card.videoTime &&
    card.dancers.some(d => d.identityConfidence === GUESSED_IDENTITY_CONFIDENCE);
}

/** 只有同步播放需要这张逐帧临时表。没有证据就少画一个并报缺，不在队形、身份或路径里补人。 */
export function anonymousTransition(
  run: Pick<AutoFormationAnalysisRun, "frames" | "sampleFps"> &
    Partial<Pick<AutoFormationAnalysisRun, "formations" | "identity" | "expectedPeople" | "removedSpans">>,
  from: Formation, to: Formation, a: AutoFormationSegment, b: AutoFormationSegment, frames: Frame[], step: number,
  footOf: (box: Box) => Point, toStage: (x: number, y: number, size: Frame["imageSize"]) => Point,
): AnonymousTransition | undefined {
  const count = from.dancers.length;
  const all = [...from.dancers, ...to.dancers];
  if ((!needsObservations(from,a) && !needsObservations(to,b)) || !run.formations || count !== to.dancers.length || count !== run.expectedPeople ||
      !(step > 0 && Number.isFinite(step)) ||
      resolveRemovedSpans(run).some(s => s.start < b.startTime && s.end > a.endTime)) return;
  const index = run.formations.findIndex(f => f.formationId === from.formationId);
  if (index < 0 || !sameCard(from, run.formations[index], a) || !sameCard(to, run.formations[index + 1], b) ||
      frames.some((f, i) => !Number.isFinite(f.timestamp) || (i > 0 && f.timestamp <= frames[i - 1].timestamp))) return;
  const named = all.filter(d => !d.unidentified);
  const cast = new Map(named.map(d => [d.id, d]));
  if (cast.size > count || new Set([...cast.values()].map(d => d.trackId)).size !== cast.size ||
      named.some(d => !d.trackId || cast.get(d.id)?.trackId !== d.trackId)) return;
  const shared = new Set(from.dancers.filter(p => !p.unidentified &&
    to.dancers.some(d => !d.unidentified && d.id === p.id)).map(p => p.id));
  // 涉及形状卡（段标记或卡 ID）的过渡按形状卡安全规则；其余按整次运行的来源口径。
  const scope = observationScope(run, from, to, a, b);
  const groups = frames.map(f => observedBoxes(f, cast, footOf, scope));
  // R3d：建议号也要问同一入口：覆盖这一框的已有记录和建议所依据的实名记录都得在本过渡口径下可信。
  const offered = (frame: Frame, box: Box, hint: Frame["persons"][number]) =>
    frame.persons.filter(p => p.bbox && boxIou(p.bbox, box.bbox) === 1).every(p => observationFor(scope, frame, p).proposal) &&
    proposalEvidence(hint).every(e => observationFor(scope, e.frame, e.person).proposal);
  const { proposals } = continuityView(run);
  const samples: Sample[] = [];
  for (const [i, frame] of frames.entries()) {
    const t = frame.timestamp;
    if (t < a.endTime - .55 * step || t > b.startTime + .55 * step) continue;
    const dancers: FormationDancer[] = [], routeIds: number[] = [], used: Observation[] = [];
    for (const item of groups[i]) {
      const { box, foot, dancer } = item;
      if (used.some(p => boxIou(p.box.bbox, box.bbox) > OCCLUDED_OVERLAP && distance(p, item) < .18 * height(box))) continue;
      const pos = toStage(foot.x, foot.y, frame.imageSize);
      if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
      const depthUncertain = box.confidence < ELIMINATION_TRACK_MIN_SCORE ||
        foregroundOverlapOf(box, frame) > OVERLAP_FOOT_THRESHOLD;
      const hint = proposals.get(box);
      const suggested = hint?.targetDancerId && shared.has(hint.targetDancerId) ? cast.get(hint.targetDancerId) : undefined;
      if (!dancer && hint && suggested && suggested.trackId === hint.trackId && offered(frame, box, hint)) {
        dancers.push({ ...suggested, ...pos, trackingState: "tracked", identityConfidence: hint.identityConfidence, depthUncertain });
      } else if (dancer && (shared.has(dancer.id) || continuous(groups, frames, i, item, step))) {
        dancers.push({ ...dancer, ...pos, trackingState: "tracked", identityConfidence: 1, depthUncertain });
        if (shared.has(dancer.id) && !depthUncertain) routeIds.push(dancer.id);
      } else {
        // 跨帧不复用问号的动画 key。检测分重排不代表两个没认出的人交换了位置。
        // D10x：仅涉及 shape 卡的过渡，把已知测量来源记为 fromDancerId，供 withBridges 精确顶掉（默认态零改动）。
        const id = -(Math.round(t * 1e6) * 64 + dancers.length + 1);
        const origin = isShapeCard(from, to, a, b) && dancer ? { fromDancerId: dancer.id } : {};
        dancers.push({ ...pos, id, name: "?", unidentified: true, identityConfidence: 0, depthUncertain, ...origin });
      }
      used.push(item);
      if (dancers.length === count) break;
    }
    samples.push({ t, dancers, routeIds });
  }
  // 没存原框的旧档仍按编排看。明确检测为零和未采集原框是两种情况。
  if (!samples.length || !frames.some(f => f.detectionCandidates?.length ||
      (f.detectionCandidates?.length === 0 && f.rawDetectionCount === 0 && f.detectionCount === 0))) return;
  return { start: a.endTime, end: b.startTime, count, step, samples };
}
