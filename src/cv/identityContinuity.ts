import type { AutoFormationAnalysisRun, NativePoseDetectionCandidate as Box,
  NativePoseFrameDetection as Frame, NativePosePerson as Person } from "../types/nativePose";
import { resolveRemovedSpans } from "./slotOccupancy";
import { boxIou, eliminationMinFrames, ELIMINATION_TRACK_HEIGHT_RANGE, ELIMINATION_TRACK_LINK_IOU,
  ELIMINATION_TRACK_MAX_GAP_SECONDS, ELIMINATION_TRACK_MAX_IOU, ELIMINATION_TRACK_MAX_SPEED_HEIGHTS,
  ELIMINATION_TRACK_MIN_SCORE, GUESSED_IDENTITY_CONFIDENCE, IDENTITY_MIN_DETECTION_SCORE,
  INFERRED_IDENTITY_CONFIDENCE, OCCLUDED_OVERLAP } from "./identityFrames";
import { NEIGHBOUR_SECONDS } from "./identity/preparedFrames";
import { groundPointOf } from "./bodyPoints";
import { DEPTH_MARGIN, HEIGHT_WINDOW_SECONDS, referenceHeights, type ReferenceHeights } from "./holdSegmentation";
import { numberAfterSwaps, numberBeforeSwaps, validEndTime } from "./swapRecords";
import { round2 } from "../utils/collections";

type Run = Pick<AutoFormationAnalysisRun, "frames" | "sampleFps"> &
  Partial<Pick<AutoFormationAnalysisRun, "expectedPeople" | "identity">>;
type View = { frames: Frame[]; proposals: ReadonlyMap<Box, Person> };

/**
 * D11a（R3d）：每个建议号依据了哪些已有实名记录（帧 + 人）。建议能不能出给某处播放由 slotOccupancy.observationFor
 * 按那一处的口径逐条判断（形状卡与涉及形状卡的过渡严格），这里只如实记下证据，不自己读来源。
 */
type ProposalEvidence = ReadonlyArray<{ frame: Frame; person: Person }>;
const evidenceOf = new WeakMap<Person, ProposalEvidence>();
export function proposalEvidence(proposal: Person): ProposalEvidence {
  return evidenceOf.get(proposal) ?? [];
}
function owned(points: Iterable<{ frame: Frame; owner?: Person }>): ProposalEvidence {
  const out: Array<{ frame: Frame; person: Person }> = [];
  for (const p of points) if (p.owner) out.push({ frame: p.frame, person: p.owner });
  return out;
}
function setProposal(result: Map<Box, Person>, box: Box, proposal: Person, evidence: ProposalEvidence) {
  evidenceOf.set(proposal, evidence);
  result.set(box, proposal);
}
type Point = { box: Box; frame: Frame; owner?: Person; x: number; y: number; cx: number; h: number;
  hipWidth?: number; strong: boolean };

export function sameObservation(a: Box, b: Box) {
  return !!a.bbox && !!b.bbox && a.confidence === b.confidence && a.bbox.x1 === b.bbox.x1 && a.bbox.x2 === b.bbox.x2 &&
    a.bbox.y1 === b.bbox.y1 && a.bbox.y2 === b.bbox.y2 && a.keypoints?.length === b.keypoints?.length &&
    a.keypoints?.every((p,i) => p.name === b.keypoints[i].name && p.x === b.keypoints[i].x &&
      p.y === b.keypoints[i].y && p.score === b.keypoints[i].score);
}

// 髋部主导。抬脚、弯腰时不能只按框中心或某一只脚接人。弱框也必须参与竞争。
function points(frame: Frame): Point[] {
  const row: Point[] = [];
  for (const box of frame.detectionCandidates ?? []) {
    const l = box.keypoints?.find(p => p.name === "left_hip"), r = box.keypoints?.find(p => p.name === "right_hip");
    if (!l || !r || !box.bbox || !box.footPoint || !frame.imageSize) return [];
    const { x1, x2, y1, y2 } = box.bbox;
    if (!(x1 >= 0 && x2 <= frame.imageSize.width && x2 > x1 && y1 >= 0 && y2 <= frame.imageSize.height && y2 > y1) ||
        ![l.x,l.y,r.x,r.y].every(Number.isFinite)) return [];
    const owners = frame.persons.filter(p => sameObservation(box,p));
    const owner = owners[0];
    const reliableHips = Math.min(l.score, r.score) >= ELIMINATION_TRACK_MIN_SCORE &&
      [l,r].every(p => p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2);
    const strong = reliableHips && box.confidence >= ELIMINATION_TRACK_MIN_SCORE &&
      (!owner || (owners.length === 1 && owner.trackingState === "tracked" && !owner.needsReview &&
        owner.targetDancerId && owner.trackId === "dancer-" + owner.targetDancerId));
    row.push({ box, frame, owner, x: (l.x+r.x)/2, y: (l.y+r.y)/2, cx: (x1+x2)/2, h: y2-y1,
      hipWidth: reliableHips ? Math.abs(l.x-r.x) : undefined, strong: !!strong });
  }
  return row;
}

function nearest(a: Point, row: Point[]) {
  let best = Infinity, second = Infinity, match: Point | undefined;
  for (const b of row) {
    const d = Math.hypot(a.x-b.x, a.y-b.y, .5*(a.box.bbox.y2-b.box.bbox.y2),
      .5*(a.cx-b.cx), .5*(a.h-b.h)) / Math.min(a.h,b.h);
    if (d < best) { second = best; best = d; match = b; }
    else if (d < second) second = d;
  }
  if (match?.strong && best <= .15 && second > best + .05 && boxIou(a.box.bbox,match.box.bbox) >= .5 &&
      !row.some(b => b !== match && boxIou(a.box.bbox,b.box.bbox) >= OCCLUDED_OVERLAP)) return match;
}

/** 只修正借框者的取位，不给空框发号。借来的原框须能从当前唯一空框沿互选轨迹找回。
 * 两侧各要有至少两步连续实测；任何一侧出现另一个人或弱标签就不取代原位。 */
export function borrowedPosition(frames: Frame[], at: number, count: number, fps: number) {
  const frame = frames[at], boxes = frame?.detectionCandidates;
  const radius = Math.floor(NEIGHBOUR_SECONDS * fps + 1e-6);
  // 人数在取证窗口内变化时，镜像入画或遮挡并框也可能构成连续互选。
  const complete = (f: Frame) => f.rawDetectionCount === count && f.detectionCount === count && f.detectionCandidates?.length === count;
  if (!frame || !Number.isFinite(radius) || radius < 2 || at < radius || at + radius >= frames.length ||
      frame.persons.length !== count || !boxes || !complete(frame)) return;
  const missing = frame.persons.filter(p => !boxes.some(b => sameObservation(p, b)));
  const person = missing[0], id = person?.targetDancerId;
  if (missing.length !== 1 || !id || person.trackId !== "dancer-" + id || person.identityConfidence !== 1 ||
      person.trackingState !== "tracked" || person.needsReview ||
      frame.persons.some(({targetDancerId: n}) => n === undefined || !Number.isInteger(n) || n < 1 || n > count) ||
      new Set(frame.persons.map(p => p.targetDancerId)).size !== count) return;
  const row = points(frame);
  const free = row.filter(p => !p.owner);
  if (free.length !== 1 || row.some(p => !p.strong || (p.owner && !(p.owner.identityConfidence >= INFERRED_IDENTITY_CONFIDENCE)) ||
      (p !== free[0] && boxIou(p.box.bbox, free[0].box.bbox) > ELIMINATION_TRACK_MAX_IOU))) return;
  let found = false;
  for (const direction of [-1, 1]) {
    let prev = row, point = free[0];
    for (let j = 1; j <= radius; j++) {
      const next = frames[at + j * direction];
      const dt = direction * (next.timestamp - point.frame.timestamp);
      if (!(dt > 0 && Math.abs(dt * fps - 1) < 0.5) || !complete(next) ||
          next.imageSize?.width !== frame.imageSize.width ||
          next.imageSize.height !== frame.imageSize.height) return;
      const other = points(next);
      const match = nearest(point, other);
      if (!match || nearest(match, prev) !== point) return;
      // 互选的框无人认领时，同号可能在别处。沿途只允许同源借框，不能从另一条轨迹借人。
      if (next.persons.some(p => p !== match.owner && (p.targetDancerId === id || p.trackId === person.trackId) &&
          (p.targetDancerId !== id || p.trackId !== person.trackId || p.trackingState !== "tracked" ||
           p.needsReview || p.identityConfidence !== 1 || !sameObservation(p, person) || other.some(q => q.owner === p)))) return;
      if (match.owner) {
        if (match.owner.targetDancerId !== id || match.owner.identityConfidence !== 1) return;
        if (sameObservation(match.box, person) && Math.abs(next.timestamp - frame.timestamp) <= NEIGHBOUR_SECONDS + 1e-6) found = true;
      }
      prev = other;
      point = match;
    }
  }
  if (found) {
    const { box } = free[0];
    return { person, current: { ...person, bbox: box.bbox, keypoints: box.keypoints, footPoint: groundPointOf(box) } };
  }
}

// 同一编号只在一帧落到偏离或截断的弱框。两侧独立实测都指向唯一的空框时，
// 只换这一帧使用的检测，不改检测列表，也不让修复结果给下一帧作证。
export function repairIsolatedBindings(run: Run, borrowed?: ReadonlySet<Person>, previous?: readonly Frame[]): Frame[] {
  const { frames, expectedPeople: k, sampleFps: fps, identity } = run;
  const radius = Math.floor(NEIGHBOUR_SECONDS * fps + 1e-6);
  // 抽稀过的时钟可能漏掉两次采样之间经过的另一人。
  if (!k || !Number.isFinite(radius) || radius < 2 || identity?.tracking !== "auto" || identity.detectionFps !== fps ||
      identity.method !== "anchored-offline-colour-v1" || identity.colourCues === false ||
      identity.mirrorExclusion || (!previous && identity.corrections?.length) || identity.scopedSwaps?.length ||
      resolveRemovedSpans(run).length) return frames;
  const clicks = [...identity.anchorTimes ?? [], ...identity.clicks?.map(c => c.pts) ?? []];
  if (identity.referenceTime !== undefined) clicks.push(identity.referenceTime);
  // 旧档缺少标签来源。完全相同的邻帧框不能当成两份独立证据。
  const direct = (p: Person, at: number) => borrowed ? !borrowed.has(p) :
    !frames.slice(Math.max(0, at-radius), at+radius+1).some(f =>
      f !== frames[at] && f.detectionCandidates?.some(b => sameObservation(b,p)));
  const [low, high] = ELIMINATION_TRACK_HEIGHT_RANGE;
  let output: Frame[] | undefined;
  for (let i = radius; i + radius < frames.length; i++) {
    const f = frames[i], boxes = f.detectionCandidates;
    if (!boxes || boxes.length <= k || f.rawDetectionCount !== boxes.length || f.detectionCount !== boxes.length ||
        f.persons.length !== k || f.needsReview || !f.persons.some(p => p.confidence < ELIMINATION_TRACK_MIN_SCORE) ||
        clicks.some(t => t >= frames[i-radius].timestamp - .5/fps && t <= frames[i+radius].timestamp + .5/fps)) continue;
    const row = points(f);
    const free = row.filter(p => !p.owner && p.box.confidence >= ELIMINATION_TRACK_MIN_SCORE);
    const candidate = free[0];
    if (free.length !== 1 || !candidate.strong || new Set(f.persons.map(p => p.targetDancerId)).size !== k ||
        f.persons.some(p => !p.targetDancerId || !Number.isInteger(p.targetDancerId) ||
          p.targetDancerId < 1 || p.targetDancerId > k || !row.some(q => q.owner === p))) continue;
    // 不从本帧弱框猜编号。沿完整框双向互选，要求两侧每一次都直接认出同一人。
    let owner: Person | undefined;
    const supports = (direction: number) => {
      let previous = row, point = candidate;
      for (let j = 1; j <= radius; j++) {
        const side = frames[i + j * direction];
        const dt = direction * (side.timestamp - point.frame.timestamp);
        if (!(Math.abs(dt * fps - 1) < .5) || side.imageSize?.width !== f.imageSize.width ||
            side.imageSize.height !== f.imageSize.height || !side.detectionCandidates ||
            side.detectionCount !== side.detectionCandidates.length ||
            side.rawDetectionCount !== side.detectionCandidates.length) return false;
        const next = points(side), match = nearest(point, next), p = match?.owner;
        // 邻帧里的路人即使检测很弱，仍可能正好经过这个位置。
        if (!match || !p || !direct(p, i + j * direction) || p.identityConfidence !== 1 || nearest(match, previous) !== point ||
            next.some(q => !q.owner && (q.box.confidence >= ELIMINATION_TRACK_MIN_SCORE ||
              boxIou(q.box.bbox, point.box.bbox) > ELIMINATION_TRACK_MAX_IOU ||
              Math.hypot(q.x - point.x, q.y - point.y) <= ELIMINATION_TRACK_MAX_SPEED_HEIGHTS * point.h * dt)) ||
            side.persons.some(q => q !== p && (q.targetDancerId === p.targetDancerId || q.trackId === p.trackId))) return false;
        owner ??= f.persons.find(q => q.targetDancerId === p.targetDancerId);
        if (!owner || owner.trackId !== p.trackId || owner.targetDancerId !== p.targetDancerId) return false;
        if (j === 1) {
          // 框顶收缩、伸手或路人经过不足以改绑。原髋横坐标或落脚高度也要超出连续运动范围。
          const current = row.find(q => q.owner === owner)!;
          if (current.hipWidth === undefined || candidate.hipWidth === undefined) return false;
          const limit = ELIMINATION_TRACK_MAX_SPEED_HEIGHTS * match.h * dt;
          if (Math.abs(current.x - match.x) <= limit) {
            // 只有脚点异常时，截断框与全身框的髋中点还须各自落在对方的双髋间。
            if (!(Math.abs(owner.footPoint.y - p.footPoint.y) > limit) ||
                Math.abs(current.x - candidate.x) * 2 > Math.min(current.hipWidth, candidate.hipWidth)) return false;
          }
          const ratio = (owner.bbox.y2 - owner.bbox.y1) / match.h;
          if (ratio >= low && ratio <= high && boxIou(owner.bbox, p.bbox) >= ELIMINATION_TRACK_LINK_IOU) return false;
        }
        previous = next;
        point = match;
      }
      return true;
    };
    if (!supports(-1) || !supports(1) || !owner || !direct(owner,i) || owner.trackingState !== "tracked" ||
        owner.needsReview || owner.identityConfidence !== 1 || !(owner.confidence < ELIMINATION_TRACK_MIN_SCORE) ||
        f.persons.some(p => p !== owner && boxIou(p.bbox, candidate.box.bbox) > ELIMINATION_TRACK_MAX_IOU)) continue;
    const { box } = candidate;
    if (previous) {
      // 本次查到的是认人时的号，旧帧里是当时显示的号。只复用两边都能核实的同人、同时刻、同一检测框。
      const old = previous[i];
      const shown = numberAfterSwaps(identity.corrections.slice(identity.numberingBasis?.labels ?? 0),f.timestamp,owner.targetDancerId!);
      if (!old || old.timestamp !== f.timestamp || old.imageSize.width !== f.imageSize.width ||
          old.imageSize.height !== f.imageSize.height || old.detectionCandidates?.filter(b => sameObservation(b,box)).length !== 1)
        continue;
      const matches = old.persons.filter(p => p.targetDancerId === shown || p.trackId === "dancer-"+shown || sameObservation(p,box));
      const prior = matches[0];
      if (matches.length !== 1 || prior.targetDancerId !== shown || prior.trackId !== "dancer-"+shown ||
          prior.identityConfidence !== INFERRED_IDENTITY_CONFIDENCE || prior.needsReview ||
          prior.trackingState !== "tracked" || !sameObservation(prior,box)) continue;
    }
    const corrected: Person = { ...owner, confidence: box.confidence, identityConfidence: INFERRED_IDENTITY_CONFIDENCE,
      bbox: { ...box.bbox }, keypoints: box.keypoints.map(p => ({ ...p })), footPoint: groundPointOf(box) };
    output ??= frames.slice();
    output[i] = { ...f, persons: f.persons.map(p => p === owner ? corrected : p) };
  }
  return output ?? frames;
}

// 外观未被采纳为标签。还要在当前实框中逐一排除所有已占位置，不能拿借框或旧猜号佐证。
function openRouteBox(row: Point[], f: Frame, det: number, id: number, k: number) {
  const p = row[det];
  if (!p?.strong || p.owner || f.rawDetectionCount !== k || f.detectionCount !== k || row.length !== k ||
      f.persons.length !== k-1 || new Set(f.persons.map(q => q.targetDancerId)).size !== k-1) return;
  for (const q of row) {
    if (q === p) continue;
    const person = q.owner, n = person?.targetDancerId;
    if (!person || !n || n === id || !Number.isInteger(n) || n < 1 || n > k || person.trackId !== "dancer-"+n ||
        person.needsReview || person.trackingState !== "tracked" || !(person.confidence >= IDENTITY_MIN_DETECTION_SCORE) ||
        !(person.identityConfidence >= INFERRED_IDENTITY_CONFIDENCE) ||
        boxIou(p.box.bbox,q.box.bbox) > ELIMINATION_TRACK_MAX_IOU) return;
  }
  return p;
}

function numberingLayers(meta: NonNullable<Run["identity"]>, k: number) {
  const basis = meta.numberingBasis;
  if (!basis) return;
  const all = meta.corrections ?? [], scoped = meta.scopedSwaps ?? [];
  if (!Number.isInteger(basis.labels) || !Number.isInteger(basis.clicks) ||
      basis.labels < 0 || basis.labels > basis.clicks || basis.clicks > all.length) return;
  const global = all.slice(basis.labels), swaps = global.concat(scoped);
  if (swaps.some(s => [s.a,s.b].some(id => !Number.isInteger(id) || id < 1 || id > k))) return;
  const named = all.slice(basis.labels,basis.clicks);
  return { global, scoped, swaps, named, afterNaming:all.slice(basis.clicks).concat(scoped) };
}

// 走位提示使用上次重认后的编号，合框事件只随全局对调更新。两者都要与本次显示的同一人对应。
// 整条过渡（含舍入到端点的实帧）必须能还原到同一个人，不能跨改号边界拼接两条路线。
export function routeOwner(meta: Run["identity"], k: number|undefined, id: number, from: number, to: number) {
  if (!meta || (!meta.corrections?.length && !meta.scopedSwaps?.length)) return { hint:id, merge:id };
  const layers = k && numberingLayers(meta,k);
  if (!layers) {
    // 旧档不猜改号前的归属。只对涉及这个人、这个时段的记录停止估位。
    const touched = [...meta.corrections ?? [], ...meta.scopedSwaps ?? []].some(s =>
      (s.a === id || s.b === id) && s.time <= to+1e-6 && (validEndTime(s.time,s.endTime) ?? Infinity) > from+1e-6);
    return touched ? undefined : { hint:id, merge:id };
  }
  const { swaps, scoped, afterNaming } = layers;
  const read = (t:number) => ({
    original:numberBeforeSwaps(swaps,t,id),
    hint:numberBeforeSwaps(afterNaming,t,id),
    merge:numberBeforeSwaps(scoped,t,id),
  });
  const first = read(from);
  const boundaries = new Set<number>();
  for (const s of swaps) {
    boundaries.add(s.time);
    const end = validEndTime(s.time,s.endTime);
    if (end !== undefined) boundaries.add(end);
  }
  for (const t of boundaries) {
    if (t <= from+1e-6 || t > to+1e-6) continue;
    const at = read(t);
    if (first.original !== at.original || first.hint !== at.hint || first.merge !== at.merge) return;
  }
  return first;
}

/** 走位专用。不把新估位当作实测，不改变站定、本人编号或其他人的轨迹。 */
export function routeObservations(run: Run, frames: Frame[], id: number, start: number, end: number) {
  const { identity, expectedPeople: k, sampleFps } = run;
  if (!identity || !Array.isArray(identity.routeEvidence) || identity.tracking !== "auto" || identity.colourCues !== true ||
      identity.method !== "anchored-offline-colour-v1" ||
      !k || k < 3 || !Number.isInteger(k) || !(sampleFps >= 8 && Number.isFinite(sampleFps))) return;
  const step = 1/sampleFps, min = eliminationMinFrames(step);
  const owner = routeOwner(identity,k,id,start-step/2,end+step/2);
  if (!owner) return;
  const inside = (t: number) => t >= start-step/2 && t <= end+step/2;
  if (identity.anchorTimes.some(inside) || identity.clicks?.some(c => inside(c.pts)) ||
      identity.mergeEvents?.some(m => inside(m.time) && m.dancers.includes(owner.merge))) return;
  const byTime = new Map<number,number>();
  for (const hint of identity.routeEvidence) {
    if (!hint || !Number.isFinite(hint.time)) return;
    if (hint.time <= start || hint.time >= end || hint.dancer !== owner.hint) continue;
    if (byTime.has(hint.time) || !Number.isInteger(hint.det)) return;
    byTime.set(hint.time, hint.det);
  }
  if (byTime.size < min) return;
  const additions = new Map<Frame,Person>();
  let streak: Point[] = [], previous: Point[] = [], last: Point | undefined;
  // 证据分成几截时，中间至少要看得到同一条双向互选的实框轨迹。中断后不能拼接另一人。
  let interrupted = false;
  for (const [i,f] of frames.entries()) {
    if (i && (!(Math.abs((f.timestamp-frames[i-1].timestamp)*sampleFps-1) < .5) ||
        f.imageSize.width !== frames[0].imageSize.width || f.imageSize.height !== frames[0].imageSize.height)) return;
    const det = byTime.get(f.timestamp);
    if (det === undefined && !last) continue;
    const row = points(f);
    const p = det === undefined || identity.mergeEvents?.some(m => Math.abs(m.time-f.timestamp) <= step/2)
      ? undefined : openRouteBox(row,f,det,id,k);
    const matched: Point | undefined = last && nearest(last,row);
    if (last && (!matched || nearest(matched,previous) !== last || (p && matched !== p) ||
        (matched.owner && matched.owner.targetDancerId !== id) ||
        f.persons.some(q => q.targetDancerId === id && q !== matched.owner))) {
      if (additions.size) interrupted = true;
      streak = [];
      last = undefined;
    }
    previous = row;
    last = p ?? (last && matched);
    if (!p) { streak = []; continue; }
    streak.push(p);
    if (streak.length < min) continue;
    if (interrupted) return;
    // 两端只参与确认，不向间断处延长路线。
    for (let j = streak.length === min ? 1 : streak.length-2; j < streak.length-1; j++) {
      const {box,frame} = streak[j];
      additions.set(frame,{...box,footPoint:groundPointOf(box),targetDancerId:id,trackId:"dancer-"+id,
        trackingState:"tracked",identityConfidence:GUESSED_IDENTITY_CONFIDENCE,needsReview:true});
    }
  }
  const first = additions.keys().next().value;
  if (!first) return;
  return { time:first.timestamp, frames:frames.map((f,i) => {
    const extra = additions.get(f);
    if (extra) return {...f,persons:[...f.persons,extra]};
    // 邻帧借来的框不能重复计成到位观测，否则会把穿越提前。
    const persons = f.persons.filter(p => p.targetDancerId !== id ||
      f.detectionCandidates?.some(b => sameObservation(p,b)));
    // 队形起止按百分秒保存，帧保留原始时间。只在计算副本接回被舍入到区间外的唯一端点。
    const t = f.timestamp, edge = t < start ? start : t > end ? end : undefined;
    if (edge !== undefined && round2(t) === edge && Math.abs(t-edge) < step/2 &&
        ![frames[i-1],frames[i+1]].some(q => q && round2(q.timestamp) === edge) &&
        persons.some(p => p.targetDancerId === id)) return {...f,persons,timestamp:edge};
    return persons.length === f.persons.length ? f : {...f,persons};
  }) };
}

// 互选轨迹上的两种独立证据。连续强实名、连续同帧其余人各有独占的强实名。
// 旧的排除推断不能给自己投票。不得接过并框、空帧、点名冲突或人工对调。
function propose(chain: Point[], run: Run, min: number, result: Map<Box, Person>) {
  if (chain.length < 2 * min) return;
  const ids = new Set(chain.filter(o => o.owner?.identityConfidence === 1).map(o => o.owner!.targetDancerId));
  const [id] = ids, k = run.expectedPeople!, identity = run.identity!;
  if (ids.size !== 1 || !id || id > k || id < 1 || !Number.isInteger(id)) return;
  const start = chain[0].frame.timestamp, end = chain[chain.length-1].frame.timestamp;
  const affected = new Set([id, ...chain.flatMap(p => p.owner?.targetDancerId ? [p.owner.targetDancerId] : [])]);
  if (resolveRemovedSpans(run).some(p => p.start <= end && p.end >= start) ||
      identity.mergeEvents?.some(e => e.time >= start && e.time <= end && e.dancers.some(d => affected.has(d))) ||
      [...identity.corrections ?? [], ...identity.scopedSwaps ?? []].some(p =>
        (affected.has(p.a) || affected.has(p.b)) && p.time <= end && (p.endTime ?? Infinity) >= start)) return;
  const samples = [...identity.anchorTimes ?? [], ...identity.clicks?.map(c => c.pts) ?? []];
  let direct = 0, rest = 0;
  const anchors: number[] = [], votes: number[] = [], shortVotes: number[] = [];
  const gaps: Point[] = [], conflicts: Point[] = [];
  for (const p of chain) {
    const { frame, owner, box } = p;
    const same = owner?.targetDancerId === id;
    const tick = frame.timestamp;
    if (samples.some(t => Math.abs(tick-t) <= .5/run.sampleFps) &&
        (!same || owner?.identityConfidence !== 1 || identity.clicks?.some(c => Math.abs(c.pts-tick) <= .5/run.sampleFps &&
          c.points.some(q => {
            const x = q.x * frame.imageSize.width, y = q.y * frame.imageSize.height;
            const inside = x >= box.bbox.x1 && x <= box.bbox.x2 && y >= box.bbox.y1 && y <= box.bbox.y2;
            return inside !== (q.dancer === id);
          })))) return;
    if (frame.persons.some(q => q !== owner && (q.targetDancerId === id || q.trackId === "dancer-" + id))) {
      // 开头或结尾短暂沿用的同号借框不算同帧证据，也不要覆盖它。
      if (frame.persons.some(q => q !== owner && q.targetDancerId === id &&
          frame.detectionCandidates?.some(b => sameObservation(b,q)))) return;
      direct = rest = 0;
      continue;
    }
    if (owner && !same) {
      if (owner.identityConfidence !== INFERRED_IDENTITY_CONFIDENCE || conflicts.length) return;
      conflicts.push(p);
    }
    if (!same || owner?.identityConfidence === GUESSED_IDENTITY_CONFIDENCE) gaps.push(p);
    direct = same && owner?.identityConfidence === 1 ? direct+1 : 0;
    if (direct >= min) anchors.push(tick);
    const others = frame.persons.filter(q => q !== owner);
    const boxes = frame.detectionCandidates!;
    const complete = !direct && (!owner || same) && boxes.length === k && others.length === k-1 &&
      (frame.rawDetectionCount ?? k) === k && (frame.detectionCount ?? k) === k &&
      new Set(others.map(q => q.targetDancerId)).size === k-1 &&
      others.every(q => q.targetDancerId && q.targetDancerId >= 1 && q.targetDancerId <= k &&
        Number.isInteger(q.targetDancerId) && q.trackId === "dancer-" + q.targetDancerId &&
        q.identityConfidence === 1 && q.trackingState === "tracked" && !q.needsReview &&
        q.confidence >= ELIMINATION_TRACK_MIN_SCORE && boxes.filter(b => b !== box && sameObservation(b,q)).length === 1 &&
        boxIou(q.bbox,box.bbox) <= ELIMINATION_TRACK_MAX_IOU) &&
      boxes.every(b => b === box || others.some(q => sameObservation(b,q)));
    rest = complete ? rest+1 : 0;
    if (rest >= min) votes.push(tick);
    if (rest >= 3) shortVotes.push(tick);
  }
  if (!anchors.length || !gaps.length || !votes.some(t =>
    Math.max(Math.abs(t-anchors[0]),Math.abs(t-anchors[anchors.length-1])) >= .9-1e-6)) return;
  // 同一强框的前后邻居都高度重合，整队只少一个框，且两侧都有连续的独立排除证据。
  for (const point of conflicts) {
    const i = chain.indexOf(point), f = point.frame;
    if (f.detectionCandidates!.length !== k-1 || !votes.some(t => t < f.timestamp) || !shortVotes.some(t => t > f.timestamp) ||
        ![i-1,i+1].every(j => chain[j] && boxIou(point.box.bbox,chain[j].box.bbox) >= .8)) return;
  }
  for (const {frame,box,owner} of gaps) {
    if (frame.persons.some(p => !sameObservation(box,p) && p.bbox && boxIou(p.bbox,box.bbox) >= OCCLUDED_OVERLAP)) continue;
    setProposal(result,box,owner?.targetDancerId === id ? { ...owner, needsReview: true } : {
      ...box, targetDancerId: id, trackId: "dancer-"+id, trackingState: "tracked",
      identityConfidence: GUESSED_IDENTITY_CONFIDENCE, needsReview: true }, owned(chain));
  }
}

// 短遮挡后恢复的实框。先分别在两侧作相邻帧互选，再独立外推两次，
// 所有竞争框都参加比较。不给遮住的时刻补框，不用推断的号再接下一段。
type MotionPoint = Point & { i: number; prev?: MotionPoint; next?: MotionPoint };
type Location = Pick<Point,"x" | "y" | "h" | "box">;
const separation = (a: Location, b: Location) => Math.hypot(a.x-b.x, a.y-b.y,
  a.box.bbox.y2-b.box.bbox.y2, .35*(a.h-b.h)) / Math.min(a.h,b.h);

function closest(to: Location, row: MotionPoint[], limit: number, margin: number) {
  let best = Infinity, second = Infinity, match: MotionPoint | undefined;
  for (const b of row) {
    const d = separation(to,b);
    if (d < best) { second = best; best = d; match = b; }
    else if (d < second) second = d;
  }
  if (best <= limit && second-best >= margin) return match;
}

// 停止传播编号之后，实框可能仍连续。只沿相邻帧双向互选的实框算速度。
// 若还有同号，必须能证明它是从最后一帧实名借来的，不能把借框当成独立证据。
function freeAfterSeed(frame: Frame, seed: MotionPoint) {
  const owner = seed.owner!;
  const held = frame.persons.filter(p => p.targetDancerId === owner.targetDancerId || p.trackId === owner.trackId);
  if (!held.length) return true;
  const p = held[0];
  return held.length === 1 && frame.timestamp - seed.frame.timestamp <= NEIGHBOUR_SECONDS + 1e-6 &&
    p.trackId === owner.trackId && p.targetDancerId === owner.targetDancerId && p.identityConfidence === 1 &&
    p.trackingState === "tracked" && !p.needsReview && sameObservation(p, seed.box) &&
    !!p.footPoint && !!owner.footPoint && p.footPoint.x === owner.footPoint.x && p.footPoint.y === owner.footPoint.y &&
    !frame.detectionCandidates?.some(box => sameObservation(p,box));
}

// 刚露出时框分数可能偏低。双髋清晰、无重叠竞争且与下一强框互选时，
// 只用这一帧查运动方向。真正的建议始终从后面的连续强框开始。
function firstStrong(b: MotionPoint, rows: MotionPoint[][], k: number) {
  if (b.strong) return b;
  if (!(b.box.confidence >= IDENTITY_MIN_DETECTION_SCORE && b.box.confidence < ELIMINATION_TRACK_MIN_SCORE) ||
      rows[b.i].length !== k || b.frame.rawDetectionCount !== k || b.frame.detectionCount !== k ||
      rows[b.i].some(p => p !== b && boxIou(p.box.bbox,b.box.bbox) > ELIMINATION_TRACK_MAX_IOU)) return;
  const { x1, y1, x2, y2 } = b.box.bbox;
  for (const name of ["left_hip","right_hip"]) {
    const hip = b.box.keypoints.find(q => q.name === name);
    if (!hip || !(hip.score >= ELIMINATION_TRACK_MIN_SCORE && hip.x >= x1 && hip.x <= x2 && hip.y >= y1 && hip.y <= y2)) return;
  }
  const next = closest(b,rows[b.i+1] ?? [],.22,.05);
  if (next?.strong && !next.prev && next.frame.timestamp-b.frame.timestamp <= .15+1e-6 &&
      closest(next,rows[b.i],.22,.05) === b) return next;
}

function across(seed: MotionPoint, a: MotionPoint, b: MotionPoint, rows: MotionPoint[][], k: number) {
  const dt = b.frame.timestamp-a.frame.timestamp;
  if (dt < .15 || dt > .4+1e-6 || b.prev || b.owner || !freeAfterSeed(b.frame,seed)) return;
  const first = firstStrong(b,rows,k);
  if (!first) return;
  const left = [a,a.prev,a.prev?.prev,a.prev?.prev?.prev];
  const visible = [first,first.next,first.next?.next,first.next?.next?.next];
  if (visible.some(p => !p || p.owner)) return;
  const right = b === first ? visible : [b,...visible];
  // 遮挡后还持续缺人时，可能有另一个未出框的舞者沿同方向行进。
  if (!visible.slice(0,2).some(p => rows[p!.i].length === k && (p!.frame.rawDetectionCount ?? k) === k &&
      (p!.frame.detectionCount ?? k) === k)) return;
  const dx = b.x-a.x;
  if (a.frame.timestamp-left[3]!.frame.timestamp < .2 || right[3]!.frame.timestamp-b.frame.timestamp < .2 ||
      dx*(a.x-left[3]!.x) <= 0 || dx*(right[3]!.x-b.x) <= 0) return;
  for (let i = a.i+1; i < b.i; i++) {
    const row = rows[i];
    if (!row.length || !freeAfterSeed(row[0].frame,seed)) return;
    const w = (row[0].frame.timestamp-a.frame.timestamp)/dt;
    const x = a.x+w*dx, y = a.y+w*(b.y-a.y), h = a.h+w*(b.h-a.h);
    const floor = a.box.bbox.y2+w*(b.box.bbox.y2-a.box.bbox.y2);
    if (row.some(q =>
      Math.hypot(x-q.x,y-q.y,floor-q.box.bbox.y2,.35*(h-q.h)) <= .08*Math.min(h,q.h) ||
      (!q.strong && x >= q.box.bbox.x1 && x <= q.box.bbox.x2 && y >= q.box.bbox.y1 && y <= q.box.bbox.y2))) return;
  }
  for (const n of [2,3]) {
    for (const [p,q,prior] of [[a,b,left[n]!],[b,a,right[n]!]]) {
      const x = p.x+(p.x-prior.x)*(q.frame.timestamp-p.frame.timestamp)/(p.frame.timestamp-prior.frame.timestamp);
      if (closest({ ...p,x },rows[q.i],.15,.08) !== q) return;
    }
  }
  return first;
}

function suggestAfterGap(rows: MotionPoint[][], run: Run, result: Map<Box, Person>) {
  const k = run.expectedPeople!, identity = run.identity!;
  const proposals: Array<{ chain: MotionPoint[]; id: number; history: MotionPoint[] }> = [];
  for (let i = 1; i < rows.length; i++) {
    for (const p of rows[i]) {
      if (!p.strong) continue;
      const a = closest(p,rows[i-1],.22,.05);
      if (!a?.strong || p.frame.timestamp-a.frame.timestamp > .15+1e-6 ||
          closest(a,rows[i],.22,.05) !== p) continue;
      a.next = p;
      p.prev = a;
    }
  }
  for (const row of rows) for (const seed of row) {
    const id = seed.owner?.targetDancerId;
    if (seed.next?.owner || !seed.strong || !id || id < 1 || id > k || !Number.isInteger(id) ||
        seed.owner?.identityConfidence !== 1 || !seed.prev?.prev?.prev) continue;
    const history = [seed,seed.prev,seed.prev.prev,seed.prev.prev.prev];
    if (history.some(p => p.owner?.identityConfidence !== 1 || p.owner.trackId !== seed.owner!.trackId ||
        p.frame.persons.some(q => q !== p.owner && (q.trackId === seed.owner!.trackId || q.targetDancerId === id)))) continue;
    let a = seed;
    while (a.next && !a.next.owner && !result.has(a.next.box) &&
        a.next.frame.timestamp-seed.frame.timestamp <= ELIMINATION_TRACK_MAX_GAP_SECONDS+1e-6 &&
        freeAfterSeed(a.next.frame,seed)) a = a.next;
    if (a.next) continue;
    const hits: MotionPoint[] = [];
    for (let i = a.i+2; i < rows.length && run.frames[i].timestamp-a.frame.timestamp <= .4+1e-6; i++) {
      for (const b of rows[i]) {
        const first = across(seed,a,b,rows,k);
        if (first) hits.push(first);
      }
    }
    if (hits.length !== 1) continue;
    const chain: MotionPoint[] = [];
    for (let b: MotionPoint | undefined = hits[0]; b && b.frame.timestamp-hits[0].frame.timestamp <= 1.2+1e-6; b = b.next) {
      // 两个原框并成一个时，髋位置更近的那侧未必还在前面。保留合框之前的独立证据。
      if (b.prev && rows[b.i-1].some(q => !q.next &&
          boxIou(q.box.bbox,b!.box.bbox) > ELIMINATION_TRACK_MAX_IOU)) break;
      if (b.owner || b.frame.persons.some(p => p.targetDancerId === id || p.trackId === seed.owner!.trackId) ||
          rows[b.i].some(c => c.box !== b!.box && result.get(c.box)?.targetDancerId === id) || result.has(b.box)) {
        if (b.owner?.identityConfidence !== 1 || b.owner.targetDancerId !== id) chain.length = 0;
        break;
      }
      chain.push(b);
    }
    if (chain.length < 4) continue;
    const start = history[3].frame.timestamp, end = chain[chain.length-1].frame.timestamp;
    if (resolveRemovedSpans(run).some(p => p.start <= end && p.end >= start) ||
        identity.mergeEvents?.some(e => e.time >= start && e.time <= end && e.dancers.includes(id)) ||
        [...identity.corrections ?? [], ...identity.scopedSwaps ?? []].some(p =>
          (p.a === id || p.b === id) && p.time <= end && (p.endTime ?? Infinity) >= start) ||
        [...identity.anchorTimes ?? [], ...identity.clicks?.map(c => c.pts) ?? []].some(t =>
          t >= start-.5/run.sampleFps && t <= end+.5/run.sampleFps)) continue;
    proposals.push({ chain,id,history });
  }
  for (const proposal of proposals) {
    const { chain,id,history } = proposal;
    if (proposals.some(q => q !== proposal && chain.some(p =>
      q.chain.some(b => p === b || (id === q.id && b.i === p.i))))) continue;
    const evidence = owned([...history,...chain]);
    for (const { box } of chain) setProposal(result,box,{ ...box, targetDancerId: id, trackId: "dancer-"+id,
      trackingState: "tracked", identityConfidence: GUESSED_IDENTITY_CONFIDENCE, needsReview: true },evidence);
  }
}

// 遮挡时两个人一起缺号，不能拿刚补出的名字继续排除。只看原始帧里其余人的独占强观测。
function remainingId(point: MotionPoint, row: MotionPoint[], k: number) {
  const { frame, owner } = point;
  if (row.length !== k || frame.detectionCount !== k || frame.rawDetectionCount !== k ||
      frame.persons.length !== k - (owner ? 0 : 1) ||
      (owner && owner.identityConfidence !== GUESSED_IDENTITY_CONFIDENCE)) return;
  const present = new Set<number>();
  for (const p of row) {
    if (p === point) continue;
    const id = p.owner?.targetDancerId;
    if (!p.strong || !id || !Number.isInteger(id) || id < 1 || id > k || p.owner?.identityConfidence !== 1 ||
        boxIou(point.box.bbox,p.box.bbox) > ELIMINATION_TRACK_MAX_IOU) return;
    present.add(id);
  }
  if (present.size !== k-1) return;
  for (let id = 1; id <= k; id++) if (!present.has(id)) return id;
}

// 两侧各有一段完整名单还不够。队友拿错号时，排除法可能连续几秒都指向同一个错误答案。
// 另找一段未靠排除补出、确实占据这条轨迹的同号观测。只核对，不把它的坐标或置信度借给缺口。
function suggestBetweenGroups(chains: MotionPoint[][], rows: MotionPoint[][], run: Run, min: number, result: Map<Box, Person>) {
  const k = run.expectedPeople!, identity = run.identity!;
  if (!identity.clicks?.length || identity.colourCues !== true || !Number.isInteger(k) ||
      (identity.detectionFps !== undefined && identity.detectionFps !== run.sampleFps)) return;
  const marks = [...identity.anchorTimes ?? [], ...identity.clicks.map(c => c.pts)];
  if (identity.referenceTime !== undefined) marks.push(identity.referenceTime);
  // 换回原号后历史仍在。按逐帧改号的顺序，算出每个编号实际受影响的区间。
  const swaps = [...identity.corrections ?? [], ...identity.scopedSwaps ?? []];
  const cuts = new Set<number>();
  for (const s of swaps) {
    cuts.add(s.time);
    const end = validEndTime(s.time,s.endTime);
    if (end !== undefined) cuts.add(end);
  }
  const times = [...cuts].sort((a,b) => a-b);
  const intervals = times.map((start,i) => ({ start, end: times[i+1] ?? Infinity }));
  const affected = new Map<number, typeof intervals>();
  const conflict = (p: MotionPoint, id: number) =>
    (p.owner && p.owner.targetDancerId !== id) ||
    p.frame.persons.some(o => o !== p.owner && (o.targetDancerId === id || o.trackId === "dancer-"+id)) ||
    rows[p.i].some(q => result.has(q.box) && (result.get(q.box)!.targetDancerId === id) !== (q === p));
  const isolated = (p: MotionPoint) => rows[p.i].every(q =>
    p === q || boxIou(q.box.bbox,p.box.bbox) <= ELIMINATION_TRACK_MAX_IOU);
  // 同一段轨迹只扫描一次。先按人的合框和人工边界断开，再核对整段，远端争号也要否决。
  // 记录最早一段证据的终点和最晚一段证据的起点，检查它是否确实在两次排除之外。
  const hints = new Set<number>();
  if (Array.isArray(identity.routeEvidence)) for (const e of identity.routeEvidence) hints.add(e.time);
  const reviewed = new Map<number, { det: number; dancer: number }>();
  if (Array.isArray(identity.reviewedExclusions)) {
    for (const e of identity.reviewedExclusions) {
      if (!e || reviewed.has(e.time)) return;
      reviewed.set(e.time,e);
    }
  }
  function portions(chain: MotionPoint[], id: number) {
    const edits = affected.get(id) ?? intervals.filter(e => numberAfterSwaps(swaps,e.start,id) !== id);
    affected.set(id,edits);
    const fresh = () => ({ firstEnd: Infinity, lastStart: -Infinity, conflict: false });
    let span = fresh(), streak = 0;
    return chain.map((p,i) => {
      const { frame, owner } = p, t = frame.timestamp;
      const prev = chain[i-1]?.frame, t0 = prev?.timestamp ?? t;
      if (marks.some(m => (m >= t0 && m <= t) || Math.abs(m-t) <= .5/run.sampleFps+1e-6) ||
          edits.some(e => e.start <= t+1e-6 && e.end > t0+1e-6) ||
          resolveRemovedSpans(run).some(e => e.start <= t && e.end >= t0) ||
          identity.mergeEvents?.some(e => e.time >= t0 && e.time <= t &&
            (e.dancers.includes(id) || (owner?.targetDancerId !== undefined && e.dancers.includes(owner.targetDancerId))))) {
        span = fresh();
        streak = 0;
        return;
      }
      if (conflict(p,id) || (prev && (prev.imageSize.width !== frame.imageSize.width ||
          prev.imageSize.height !== frame.imageSize.height))) span.conflict = true;
      // 同为 0.8 也可能只是别处借来的推断。要求上游明确复核这个号和实框，且非同源走位提示。
      const certain = owner?.identityConfidence === 1;
      const proof = reviewed.get(t);
      const independent = owner?.identityConfidence === INFERRED_IDENTITY_CONFIDENCE &&
        proof?.dancer === id && !hints.has(t) && frame.detectionCandidates?.[proof.det] === p.box &&
        frame.rawDetectionCount === rows[p.i].length &&
        rows[p.i].filter(q => q !== p && q.strong && q.owner?.identityConfidence === 1).length < k-1;
      streak = (certain || independent) && isolated(p) ? streak+1 : 0;
      if (streak >= min) {
        span.firstEnd = Math.min(span.firstEnd,i);
        span.lastStart = i-min+1;
      }
      return span;
    });
  }
  type Group = { id: number; a: number; b: number };
  const additions: Array<{ id: number; gap: MotionPoint[]; evidence: ProposalEvidence }> = [];
  for (const chain of chains) {
    if (chain.length < min+4 || !chain.some(p => !p.owner && !result.has(p.box)) ||
        !chain.some(p => p.owner && p.owner.identityConfidence >= INFERRED_IDENTITY_CONFIDENCE)) continue;
    const groups: Group[] = [];
    for (const [i,p] of chain.entries()) {
      const id = remainingId(p,rows[p.i],k);
      if (!id) continue;
      const last = groups[groups.length-1];
      if (last?.id === id && last.b === i-1) last.b = i;
      else groups.push({ id, a: i, b: i });
    }
    const byId = new Map<number, ReturnType<typeof portions>>();
    let previous: Group | undefined;
    for (const group of groups) {
      const left = previous, { id, a, b } = group;
      if (left && left.id !== id) previous = undefined;
      if (b-a+1 < 3) continue;
      previous = group;
      if (!left || left.id !== id || Math.max(left.b-left.a+1,b-a+1) < min) continue;
      const gap = chain.slice(left.b+1,a).filter(p => !p.owner && !result.has(p.box));
      if (!gap.length) continue;
      let parts = byId.get(id);
      if (!parts) byId.set(id,parts = portions(chain,id));
      const span = parts[left.a];
      if (!span || span !== parts[b] || span.conflict || !(span.firstEnd < left.a || span.lastStart > b)) continue;
      if (chain.slice(left.a,b+1).some(p => rows[p.i].length > k || p.frame.rawDetectionCount !== rows[p.i].length ||
          p.frame.detectionCount !== rows[p.i].length ||
          rows[p.i].some(q => q !== p && boxIou(q.box.bbox,p.box.bbox) >= OCCLUDED_OVERLAP))) continue;
      additions.push({ id, gap, evidence: owned(chain.slice(left.a,b+1)) });
    }
  }
  // 先收齐再应用。同一帧争同一号时两边都退回，结果不随遍历顺序变化。
  const claims = new Map<Frame, Set<number>>(), clashes = new Set<Frame>();
  for (const { id, gap } of additions) for (const {frame} of gap) {
    const ids = claims.get(frame) ?? new Set<number>();
    if (ids.has(id)) clashes.add(frame);
    claims.set(frame,ids.add(id));
  }
  for (const { id, gap, evidence } of additions) {
    if (gap.some(p => clashes.has(p.frame))) continue;
    for (const { box } of gap) setProposal(result,box,{ ...box, targetDancerId: id, trackId: "dancer-"+id,
      trackingState: "tracked", identityConfidence: GUESSED_IDENTITY_CONFIDENCE, needsReview: true },evidence);
  }
}

// 认人、点名与显示可能用了三套编号。只还原有来历的置换，按同一原框核实整条链，最后才换成显示号。
// 对调期间两人可能都没有原始实名。不能从某个时间片恰好有几个人来决定改号是否有效。
export function recognitionView(run: Run) {
  const meta = run.identity;
  const layers = meta && numberingLayers(meta,run.expectedPeople!);
  if (!meta || !layers) return;
  const { global, swaps, named } = layers;
  const frames = run.frames.map(frame => {
    let touched = false;
    const persons = frame.persons.map(person => {
      const old = person.targetDancerId;
      if (old === undefined || person.trackId !== "dancer-"+old) return person;
      const id = numberBeforeSwaps(swaps,frame.timestamp,old);
      if (id === old) return person;
      touched = true;
      return { ...person, targetDancerId:id, trackId:"dancer-"+id };
    });
    return touched ? { ...frame, persons } : frame;
  });
  // 单卡对调不改点名与合框记录。复核框则和逐帧名单一起换过号。
  const identity = { ...meta, corrections:[], scopedSwaps:undefined, numberingBasis:undefined,
    reviewedExclusions:meta.reviewedExclusions?.map(p => ({ ...p, dancer:numberBeforeSwaps(swaps,p.time,p.dancer) })),
    mergeEvents:meta.mergeEvents?.map(e => ({ ...e, dancers:e.dancers.map(id => numberBeforeSwaps(global,e.time,id)) })),
    clicks:named.length ? meta.clicks?.map(c => ({ ...c, points:c.points.map(p =>
      ({ ...p, dancer:numberBeforeSwaps(named,c.pts,p.dancer) })) })) : meta.clicks,
  };
  return { source:{ ...run, frames, identity }, swaps };
}

type Gap={left:Point;right:Point;from:number;to:number};
type GapEvidence={
  span:Point[][];
  origin:(p:Point)=>number|undefined;
  possible:(p:Point,q:Point)=>boolean;
  adjacent:(p:Point,q:Point)=>boolean;
  window:number;
};

// 两人短时被挡，左右换边而前后排明确。分别从遮挡外各走一步推到同一时刻，
// 仅用来区分接法，不把推算点写入路线。两种接法都要检验，避免接到同侧的另一人。
function crossing(x:Gap,y:Gap,mid:number,{span,origin,possible,adjacent,window}:GapEvidence) {
  const t=(p:Point)=>p.frame.timestamp;
  const {left:p,right:q}=x,{left:u,right:v}=y;
  if (Math.max(t(q)-t(p),t(v)-t(u))>window+1e-6) return;
  const side=(p.x-u.x)*(q.x-v.x);
  if (!side) return;
  const direct=side<0;
  const layer=Math.sign(p.box.bbox.y2-u.box.bbox.y2);
  if (!layer) return;
  const project=(z:Point,i:number,step:number)=>{
    const row=span[i+step];
    if (!row) return;
    const others=row.filter(r=>origin(r)===origin(z));
    if (others.length!==1) return;
    const outer=others[0],a=nearest(z,row),b=nearest(outer,span[i]);
    if ((a && a!==outer && nearest(a,span[i])===z) || (b && b!==z && nearest(b,row)===outer)) return;
    const [l,r]=step<0 ? [outer,z] : [z,outer];
    if (!adjacent(l,r) || !possible(l,r)) return;
    const mutual=a===outer && b===z;
    if (!mutual) {
      // 贴在一起时外侧一帧也可能有歧义。再往外找一帧，要求独立实框互选。
      const far=span[i+2*step];
      const extra=far && nearest(outer,far);
      if (!extra || origin(extra)!==origin(z) || nearest(extra,row)!==outer ||
          !(step<0 ? adjacent(extra,outer) : adjacent(outer,extra))) return;
    }
    const vx=(r.x-l.x)/(t(r)-t(l));
    const at=(time:number)=>z.x+vx*(time-t(z));
    return {z,at,vx,mutual};
  };
  const a=project(p,x.from,-1),b=project(u,y.from,-1);
  const c=direct ? project(q,x.to,1) : project(v,y.to,1);
  const d=direct ? project(v,y.to,1) : project(q,x.to,1);
  if (!a || !b || !c || !d) return;
  // 同步到共同缺口的边缘，两人应先靠近，再从相反两侧分开。
  const start=Math.max(t(p),t(u)),end=Math.min(t(q),t(v));
  const left=a.at(start)-b.at(start),right=c.at(end)-d.at(end);
  if (!(left*right<0 && left*(a.vx-b.vx)<0 && right*(c.vx-d.vx)>0)) return;
  // 每个人、每一侧至少一对同号实框互选，且横移方向支持穿过。
  const dx=c.z.x-p.x,du=d.z.x-u.x;
  if (!(a.mutual && a.vx*dx>0 && d.mutual && d.vx*du>0) &&
      !(b.mutual && b.vx*du>0 && c.mutual && c.vx*dx>0)) return;
  type Edge=NonNullable<ReturnType<typeof project>>;
  for (const depth of [(r:Point)=>r.box.footPoint.y,(r:Point)=>r.box.bbox.y2]) {
    const before=depth(p)-depth(u),after=depth(c.z)-depth(d.z);
    if (!(layer*before>DEPTH_MARGIN*Math.max(p.h,u.h) &&
        layer*after>DEPTH_MARGIN*Math.max(q.h,v.h))) return;
    const dist=(l:Edge,r:Edge)=>Math.hypot(l.at(mid)-r.at(mid),depth(l.z)-depth(r.z))/Math.min(l.z.h,r.z.h);
    if (!(Math.max(dist(a,c),dist(b,d))<Math.min(dist(a,d),dist(b,c)))) return;
  }
  return direct;
}

// 两人都曾失去独立的观测。切点附近需证明反接两条路都走不到，不能把
// 遮挡当成连续跟踪。远处也要检查两种走法，若原轨迹既未互选也没有穿过的
// 证据，仅否决自动连线，不据此改号。按时间合并两组空档，无需逐帧两两比较。
function clearGaps(x:Gap[],y:Gap[],unproven:Set<number>,evidence:GapEvidence) {
  const {possible}=evidence;
  const distance=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y)/Math.min(p.h,q.h);
  for (let i=0,j=0;i<x.length && j<y.length;) {
    const {left:p,right:q}=x[i],{left:u,right:v}=y[j];
    const start=Math.max(p.frame.timestamp,u.frame.timestamp);
    const end=Math.min(q.frame.timestamp,v.frame.timestamp);
    if (start<end) {
      const a=possible(p,v),b=possible(u,q);
      if (!a && !b) for (const t of unproven) if (t>start && t<=end) unproven.delete(t);
      if (a && b) {
        const crossed=crossing(x[i],y[j],(start+end)/2,evidence);
        const nearer=Math.max(distance(p,q),distance(u,v))<Math.min(distance(p,v),distance(u,q));
        if (!(crossed??nearer)) return false;
      }
    }
    if (q.frame.timestamp<=v.frame.timestamp) i++;
    else j++;
  }
  return !unproven.size;
}

// 在人工过渡里，核实换号切点两侧是否仍是原来的两个人。至少一条轨迹
// 每帧都有独立框、双向唯一互选，另一条允许短挡，但两边都要有实框。
// 按新号直连也能走到时无法排除真实纠错，不替用户判定。
export function reviewCut(run:Run & Partial<Pick<AutoFormationAnalysisRun,"segments">>,start:number,end:number,speed:number,window:number) {
  const meta=run.identity;
  if (!meta || meta.scopedSwaps?.length || !(run.sampleFps>0) || !run.expectedPeople) return;
  const layers=numberingLayers(meta,run.expectedPeople);
  if (!layers || layers.global.length!==1) return;
  const swap=layers.global[0],{a,b}=swap,until=validEndTime(swap.time,swap.endTime);
  if (swap.placed!==false || a===b || !(swap.time>=0) || swap.endTime!==until) return;
  const cuts=[swap.time,...(until==null?[]:[until])].filter(t=>t>start && t<=end);
  if (cuts.length!==1) return;
  const time=cuts[0],frames=run.frames.filter(f=>Math.abs(f.timestamp-time)<=window+1e-6);
  const split=frames.findIndex(f=>f.timestamp+1e-6>=time);
  if (split<1 || frames.some((f,i)=>!f.imageSize || f.imageSize.width!==frames[0].imageSize.width ||
      f.imageSize.height!==frames[0].imageSize.height ||
      (i>0 && Math.abs((f.timestamp-frames[i-1].timestamp)*run.sampleFps-1)>=.5))) return;
  const rows=frames.map(points);
  const observed=(i:number,id:number)=>{
    const n=i<split ? id : id===a ? b : a;
    if (frames[i].persons.filter(p=>p.targetDancerId===n).length!==1) return;
    const found=rows[i].filter(p=>p.owner?.targetDancerId===n);
    const p=found[0];
    return found.length===1 && p.strong && (p.owner?.identityConfidence??0)>=INFERRED_IDENTITY_CONFIDENCE ? p : undefined;
  };
  const pair=(i:number)=>[observed(i,a),observed(i,b)];
  let l=split-1,r=split;
  while (l>=0 && !pair(l).every(Boolean)) l--;
  while (r<rows.length && !pair(r).every(Boolean)) r++;
  if (l<0 || r>=rows.length || frames[r].timestamp-frames[l].timestamp>window+1e-6) return;
  const left=pair(l),right=pair(r);
  const possible=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y)<=speed*Math.min(p.h,q.h)*(q.frame.timestamp-p.frame.timestamp);
  for (let j=0;j<2;j++) {
    if (!possible(left[j]!,right[j]!) || possible(left[j]!,right[1-j]!)) return;
  }
  const continuous=(id:number)=>{
    for (let i=l;i<r;i++) {
      const p=observed(i,id),q=observed(i+1,id);
      if (!p || !q || nearest(p,rows[i+1])!==q || nearest(q,rows[i])!==p) return false;
    }
    return true;
  };
  if (!continuous(a) && !continuous(b)) return;
  const unproven=new Set<number>();
  for (let i=1;i<rows.length;i++) {
    if (![a,b].some(id=>observed(i-1,id) && observed(i,id))) unproven.add(frames[i].timestamp);
  }
  // 原始跳号和用户点下的切点可能相隔若干采样。在两张卡的代表帧之间
  // 追溯两条原始轨迹。若接回旧号反而会在别处瞬移，就不能认作单纯换号。
  const first=run.segments?.find(s=>s.endTime===start)?.representativeTime??start;
  const last=run.segments?.find(s=>s.startTime===end)?.representativeTime??end;
  const span=run.frames.filter(f=>f.timestamp>=Math.min(first,time-window)-1e-6 &&
    f.timestamp<=Math.max(last,time+window)+1e-6).map(points);
  const origin=(p:Point)=>{
    const id=p.owner?.targetDancerId;
    if (p.strong && (id===a || id===b) && p.owner!.identityConfidence>=INFERRED_IDENTITY_CONFIDENCE)
      return numberBeforeSwaps([swap],p.frame.timestamp,id);
  };
  // 下蹲、起身会让髋高单帧突变。仅当脚点、髋横移及跨两帧的速度都正常，
  // 还有两侧实框互选和独占的重叠框，才认作同一人。不能用它放宽切点本身。
  const adjacent=(p:Point,q:Point)=>Math.abs((q.frame.timestamp-p.frame.timestamp)*run.sampleFps-1)<.5;
  const posture=(i:number,p:Point,q:Point,id:number)=>{
    if (i<2 || i+1>=span.length || !span[i-1].includes(p) || !adjacent(p,q)) return false;
    const step=speed*Math.min(p.h,q.h)*(q.frame.timestamp-p.frame.timestamp);
    const u=p.box.footPoint,v=q.box.footPoint;
    if (!u || !v || !(Math.abs(p.x-q.x)<=step && Math.hypot(u.x-v.x,u.y-v.y)<=step) ||
        boxIou(p.box.bbox,q.box.bbox)<.5 ||
        span[i-1].some(x=>x!==p && boxIou(x.box.bbox,q.box.bbox)>=OCCLUDED_OVERLAP) ||
        span[i].some(x=>x!==q && boxIou(x.box.bbox,p.box.bbox)>=OCCLUDED_OVERLAP)) return false;
    const l=nearest(p,span[i-2]),r=nearest(q,span[i+1]);
    return l && r && adjacent(l,p) && adjacent(q,r) && origin(l)===id && origin(r)===id &&
      nearest(l,span[i-1])===p && nearest(r,span[i])===q && possible(l,q) && possible(p,r);
  };
  const gaps=new Map<number,Gap[]>([[a,[]],[b,[]]]);
  const previous=new Map<number,{point:Point;i:number}>();
  for (const [i,row] of span.entries()) {
    for (const p of row) {
      const id=origin(p);
      if (id===undefined) continue;
      const last=previous.get(id),before=last?.point;
      if (before && !possible(before,p) && !posture(i,before,p,id)) return;
      // 两人靠近时，两种接法都可能低于速度上限。实框连续互选却换了人，同样否决。
      const q=i>0 ? nearest(p,span[i-1]) : undefined;
      if (q && origin(q)!==undefined && origin(q)!==id && nearest(q,row)===p) return;
      if (last && last.i<i-1) gaps.get(id)!.push({left:last.point,right:p,from:last.i,to:i});
      previous.set(id,{point:p,i});
    }
  }
  if (!clearGaps(gaps.get(a)!,gaps.get(b)!,unproven,{span,origin,possible,adjacent,window})) return;
  return {time,a,b,entering:time===swap.time};
}

/** 只对边界两侧实框连续的同一人，按改号前的身体量参考身高。改正原来的错号时仍按改后的号量。
 * 用原视频时刻判断改号，用与切段相同的帧时钟量窗口。不改名单、运动、遮挡或分数。 */
export function positionHeights(run: Run, frames: Frame[]): ReferenceHeights | undefined {
  if (run.identity?.tracking !== "auto" || !run.expectedPeople || run.frames.length !== frames.length) return;
  const basis = recognitionView(run);
  if (!basis?.swaps.length || basis.swaps.some(s => !Number.isFinite(s.time) || s.time < 0 ||
    s.a === s.b || s.endTime !== validEndTime(s.time, s.endTime))) return;
  if (run.frames.some((f,i) => frames[i].persons !== f.persons || !Number.isFinite(f.timestamp) ||
    (i > 0 && f.timestamp <= run.frames[i-1].timestamp))) return;
  const times = new Set(basis.swaps.flatMap(s => s.endTime === undefined ? [s.time] : [s.time, s.endTime]));
  const ids = new Set(basis.swaps.flatMap(s => [s.a, s.b]));
  const supported = new Set<number>(), blocked = new Map<number, number[]>();
  const rows: Point[][] = [];
  const row = (i: number) => rows[i] ??= points(basis.source.frames[i]);
  const actual = (p: Point | undefined) => p?.strong && (p.owner?.identityConfidence ?? 0) >= INFERRED_IDENTITY_CONFIDENCE
    ? p.owner?.targetDancerId : undefined;
  // 改号可能比真正跳号早晚几帧。原始轨迹若在同一窗口内确实跳号，不能用旧号跨过这次改号。
  // 由两侧实框各自外推再做双向互选，交叠处单次最近邻换人不作证据。
  function continues(i: number, j: number, p: Point, q: Point) {
    const k = 2*i-j;
    if (!run.frames[k]) return false;
    const prior = nearest(p, row(k));
    if (!prior || actual(prior) !== actual(p) || nearest(prior, row(i)) !== p) return false;
    const dt = (q.frame.timestamp-p.frame.timestamp)/(p.frame.timestamp-prior.frame.timestamp);
    return nearest({ ...p, x:p.x+(p.x-prior.x)*dt, y:p.y+(p.y-prior.y)*dt }, row(j)) === q;
  }
  function uncertain(i: number, id: number, peer: number) {
    let start = i;
    while (start && run.frames[i].timestamp-run.frames[start-1].timestamp <= HEIGHT_WINDOW_SECONDS+1e-6) --start;
    for (let j=start; j<run.frames.length && run.frames[j].timestamp-run.frames[i].timestamp <= HEIGHT_WINDOW_SECONDS+1e-6; j++) {
      // 两人同时没有本帧实测，窗口内是否跳号已无法判断，不跨缺口恢复旧号。
      if (!row(j).some(p => actual(p) === id || actual(p) === peer)) return true;
      if (j === start) continue;
      if (!(Math.abs((run.frames[j].timestamp-run.frames[j-1].timestamp)*run.sampleFps-1) < .5)) return true;
      for (const p of row(j-1)) {
        const a = actual(p), q = a && nearest(p, row(j));
        if (!a || !q || nearest(q,row(j-1)) !== p) continue;
        const b = actual(q);
        if (b && a !== b && (a === id || b === id) && continues(j-1,j,p,q) && continues(j,j-1,q,p)) return true;
      }
    }
    return false;
  }
  for (const time of times) {
    const i = run.frames.findIndex(f => f.timestamp + 1e-6 >= time);
    if (i < 1) continue;
    const left = run.frames[i-1], right = run.frames[i];
    const before = row(i-1), after = row(i);
    for (const id of ids) {
      const a = numberAfterSwaps(basis.swaps, left.timestamp, id);
      const b = numberAfterSwaps(basis.swaps, right.timestamp, id);
      if (a === b) continue;
      const p = before.find(v => actual(v) === id);
      const q = after.find(v => actual(v) === id);
      const peer = numberBeforeSwaps(basis.swaps, left.timestamp, b);
      if (left.imageSize?.width === right.imageSize?.width && left.imageSize?.height === right.imageSize?.height &&
          left.persons.filter(o => o.targetDancerId === a).length === 1 && right.persons.filter(o => o.targetDancerId === b).length === 1 &&
          p && q && nearest(p, after) === q && nearest(q, before) === p && !uncertain(i,id,peer)) supported.add(id);
      else blocked.set(id, [...blocked.get(id) ?? [], i]);
    }
  }
  if (!supported.size) return;
  const source = basis.source.frames.map((f,i) => f.timestamp === frames[i].timestamp ? f : { ...f, timestamp: frames[i].timestamp });
  const old = referenceHeights(source), current = referenceHeights(frames);
  for (const [i,frame] of frames.entries()) {
    for (const id of supported) {
      // 只在这次量身高会跨过的改号边界上要求证据，不能因远处一次纠错让旧队形重算漂移。
      if (blocked.get(id)?.some(j => frames[j-1].timestamp >= frame.timestamp-HEIGHT_WINDOW_SECONDS-1e-6 &&
          frames[j].timestamp <= frame.timestamp+HEIGHT_WINDOW_SECONDS+1e-6)) continue;
      const value = old.get(source[i])?.get(id);
      const display = numberAfterSwaps(basis.swaps, run.frames[i].timestamp, id);
      const row = current.get(frame);
      if (value !== undefined && row?.has(display)) row.set(display, value);
    }
  }
  return current;
}

const cache = new WeakMap<Run, View>();

/** 只给判完站定段之后的队形候选与视频复核使用。不回写逐帧编号，避免猜号改变代表帧。 */
export function continuityView(run: Run): View {
  const prior = cache.get(run);
  if (prior) return prior;
  const { frames, identity, sampleFps } = run;
  const step = 1/sampleFps;
  const proposals = new Map<Box, Person>();
  const view: View = { frames, proposals };
  if (!frames?.length || !(step > 0 && step <= .125) || !(run.expectedPeople && run.expectedPeople >= 3) ||
      identity?.tracking !== "auto" || identity.method !== "anchored-offline-colour-v1") return view;
  const basis = recognitionView(run), source = basis?.source ?? run;
  const min = eliminationMinFrames(step);
  const chains: MotionPoint[][] = [], rows: MotionPoint[][] = [];
  const seen = new Set<Box>(), shared = new Set<Box>();
  let prev: Point[] = [];
  let active = new Map<Point, MotionPoint[]>();
  for (const [i,frame] of source.frames.entries()) {
    if (!Number.isFinite(frame.timestamp) || (i && frame.timestamp <= frames[i-1].timestamp)) return view;
    for (const b of frame.detectionCandidates ?? []) {
      if (seen.has(b)) shared.add(b);
      seen.add(b);
    }
    const row = points(frame).map(p => ({ ...p, i })), next = new Map<Point,MotionPoint[]>();
    rows.push(row);
    const linked = prev.length && Math.abs(frame.timestamp-prev[0].frame.timestamp-step) < .5*step;
    for (const p of row) {
      if (!p.strong) continue;
      const b = linked ? nearest(p,prev) : undefined;
      let chain = b && nearest(b,row) === p ? active.get(b) : undefined;
      if (!chain) { chain = []; chains.push(chain); }
      chain.push(p);
      next.set(p,chain);
    }
    prev = row;
    active = next;
  }
  for (const chain of chains) propose(chain,source,min,proposals);
  suggestAfterGap(rows,source,proposals);
  suggestBetweenGroups(chains,rows,source,min,proposals);
  // 同一个对象若用于多帧，按对象查建议会覆盖另一时刻的实名。
  for (const box of shared) proposals.delete(box);
  if (basis && proposals.size) for (const frame of frames) {
    for (const box of frame.detectionCandidates ?? []) {
      const p = proposals.get(box);
      if (!p?.targetDancerId) continue;
      const id = numberAfterSwaps(basis.swaps,frame.timestamp,p.targetDancerId);
      if (id !== p.targetDancerId) setProposal(proposals,box,{ ...p, targetDancerId:id, trackId:"dancer-"+id },proposalEvidence(p));
    }
  }
  if (proposals.size) view.frames = frames.map(frame => {
    const boxes = frame.detectionCandidates ?? [];
    const offered = boxes.filter(b => proposals.has(b));
    if (!offered.length) return frame;
    const added = offered.map(b => proposals.get(b)!);
    if (new Set(added.map(p => p.trackId)).size !== added.length) {
      for (const b of offered) proposals.delete(b);
      return frame;
    }
    const persons = frame.persons.filter(p => !offered.some(b => sameObservation(b,p)));
    return { ...frame, persons: [...persons,...added].sort((a,b) => a.targetDancerId! - b.targetDancerId!) };
  });
  cache.set(run,view);
  return view;
}
