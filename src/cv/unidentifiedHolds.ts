import type { StageCalibration } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, NativePoseDetectionCandidate as Box, NativePoseFrameDetection as Frame } from "../types/nativePose";
import { calibratedStageProjection, videoToStagePoint } from "../utils/stageCoords";
import { estimateGroundPlane, groundToStage } from "./groundPlane";
import { maxFreshHeldDancersFor, FRESH_HELD_SECONDS, type FrameMotion } from "./holdSegmentation";
import { hungarian } from "./formationTemplates";
import { regularizeFormation, renumberAutoNames } from "./formationShape";
import { buildFormationTransitions } from "./autoFormationAnalysis";
import { continuityView, sameObservation } from "./identityContinuity";
import { shortBindingView } from "./motion/shortBindings";
import { sameCard } from "./anonymousTransition";
import { resolveRemovedSpans } from "./slotOccupancy";
import { boxIou, ELIMINATION_TRACK_MAX_IOU, ELIMINATION_TRACK_MIN_SCORE, GUESSED_IDENTITY_CONFIDENCE,
  IDENTITY_MIN_DETECTION_SCORE, reviewFrameAt, foregroundOverlapOf, OCCLUDED_OVERLAP } from "./identityFrames";

/** 全仓缺省开关；单次重放可用 unidentifiedHolds 覆盖。 */
export const ENABLE_UNIDENTIFIED_HOLDS = true;

function visibleBoxes(frame: Frame, count: number, calibration: StageCalibration | null) {
  const boxes = frame.detectionCandidates;
  const width = frame.imageSize?.width, height = frame.imageSize?.height;
  if (!boxes?.length || boxes.length > count || (frame.rawDetectionCount ?? frame.detectionCount ?? boxes.length) > count ||
    !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (boxes.some(box => {
    if (!box?.bbox || !box.footPoint) return true;
    const { confidence, bbox, footPoint } = box;
    if (![bbox.x1, bbox.y1, bbox.x2, bbox.y2, confidence, footPoint.x, footPoint.y].every(Number.isFinite)) return true;
    if (confidence < IDENTITY_MIN_DETECTION_SCORE || bbox.y2 <= bbox.y1 || bbox.x2 <= bbox.x1 ||
      bbox.x1 < 0 || bbox.y1 < 0 || bbox.x2 > width || bbox.y2 > height) return true;
    // 旧档里脚点可能串到另一人的位置。横向须属于本框，纵向的实测脚踝可略低于框底。
    if (footPoint.x < bbox.x1 || footPoint.x > bbox.x2 || footPoint.y < 0 || footPoint.y > height) return true;
    if (!calibration?.calibrated) return false;
    const p = calibratedStageProjection(footPoint.x, footPoint.y, calibration);
    return !p || p.x < 0 || p.y < 0 || p.x > 100 || p.y > 100;
  })) return null;
  return boxes;
}

// 匹配窗口首帧的几何槽，仅验证站位，没有跨帧编号含义。
function matchPlaces(first: Box[], current: Box[]): Box[] | null {
  const distances = first.map(anchor => current.map(box => {
    const h = anchor.bbox.y2 - anchor.bbox.y1;
    const dx = (box.bbox.x1 + box.bbox.x2 - anchor.bbox.x1 - anchor.bbox.x2) / 2;
    const dy = box.footPoint.y - anchor.footPoint.y;
    return Math.hypot(dx, 3 * dy) / h;
  }));
  const assignment = hungarian(distances);
  return assignment.every((j,i) => distances[i][j] <= 0.35) ? assignment.map(j => current[j]) : null;
}

function center(box: Box) { return (box.bbox.x1 + box.bbox.x2) / 2; }

function median(values: number[]) {
  values.sort((a,b) => a-b);
  const mid = Math.floor(values.length / 2);
  return (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

function stationaryThirds(slots: Box[][], times: number[]): boolean {
  const thirds: Box[][][] = [[], [], []];
  times.forEach((t,i) => thirds[Math.min(2, Math.floor(3 * (t-times[0]) / (times[times.length-1]-times[0])))].push(slots[i]));
  if (thirds.some(part => !part.length)) return false;
  const positions = thirds.map(part => slots[0].map((_,j) => ({
    x: median(part.map(row => center(row[j]))),
    y: median(part.map(row => row[j].footPoint.y)),
  })));
  for (let a = 0; a < 2; a++) for (let b = a+1; b < 3; b++) {
    const shifts = positions[a].map((p,j) => {
      const h = slots[0][j].bbox.y2 - slots[0][j].bbox.y1;
      return { x: (positions[b][j].x-p.x)/h, y: (positions[b][j].y-p.y)/h };
    });
    if (shifts.some(p => Math.abs(p.x) > 0.24 || Math.abs(p.y) > 0.105)) return false;
    // 相反方向的持续横移可先于单人位移越界。
    const lateral = shifts.map(p => p.x);
    if (Math.max(...lateral) - Math.min(...lateral) > 0.25) return false;
  }
  return true;
}

function labelFor(box: Box, frame: Frame) {
  return frame.persons.find(p => p.targetDancerId !== undefined && p.trackingState !== "lost" && p.bbox.x1 === box.bbox.x1 &&
    p.bbox.x2 === box.bbox.x2 && p.bbox.y1 === box.bbox.y1 && p.bbox.y2 === box.bbox.y2);
}

// 同一个框坐标可能沿用了邻帧的号。连号证据要求检测分和关节也来自这个采样点。
// 只接受双向都独占的相邻实测框。强框和弱框都参加竞争，重叠、近似并列或脚点更像另一个人时不接。
function nearestBox(from: Box, frame: Frame) {
  const distance = (b: Box) => Math.hypot(from.footPoint.x-b.footPoint.x, from.footPoint.y-b.footPoint.y);
  const ranked = (frame.detectionCandidates ?? []).map(b => ({ b, overlap: boxIou(from.bbox,b.bbox) }))
    .sort((a,b) => b.overlap-a.overlap);
  const best = ranked[0];
  if (!best || best.overlap <= 0.5 || best.overlap-(ranked[1]?.overlap ?? 0) < 0.08) return;
  const step = distance(best.b);
  if (step <= 0.22 * Math.min(from.bbox.y2-from.bbox.y1, best.b.bbox.y2-best.b.bbox.y1) &&
    ranked.every(({ b }) => b === best.b || distance(b) > step)) return best.b;
}

function linkedBox(box: Box, from: Frame, to: Frame, fps: number) {
  const dt = Math.abs(to.timestamp-from.timestamp);
  if (!(dt > 0 && dt <= 1.5/fps) || from.imageSize.width !== to.imageSize.width || from.imageSize.height !== to.imageSize.height) return;
  const next = nearestBox(box,to);
  if (next && nearestBox(next,from) === box) return next;
}

// 固定假框也可能整框轻微平移。最近半秒内，至少两个关节相对髋部必须有过可测变化。
function poseChanged(box: Box, other: Box) {
  const hip = (d: Box) => d.keypoints.find(p => p.name === "left_hip" && p.score >= ELIMINATION_TRACK_MIN_SCORE);
  const a = hip(box), b = hip(other);
  if (!a || !b) return false;
  return box.keypoints.filter(p => {
    const q = other.keypoints.find(k => k.name === p.name);
    return q && p.score >= ELIMINATION_TRACK_MIN_SCORE && q.score >= ELIMINATION_TRACK_MIN_SCORE &&
      Math.hypot(p.x-a.x-q.x+b.x, p.y-a.y-q.y+b.y) > 0.001*(box.bbox.y2-box.bbox.y1);
  }).length >= 2;
}

// 从最近一次本人点名出发，只允许连续真框的末尾缺号。只给这张卡一个待确认候选，不写回视频帧。
function clickedPlaces(run: AutoFormationAnalysisRun, frame: Frame, vacant: number[], verified = new Map<Frame,Set<number>>()) {
  const { identity, frames, sampleFps: fps, expectedPeople } = run;
  const result = new Map<Box, Frame["persons"][number]>();
  const allClicks = identity?.clicks ?? [];
  const click = allClicks.filter(c => c.pts <= frame.timestamp && frame.timestamp-c.pts <= 5)
    .sort((a,b) => b.pts-a.pts)[0];
  const strong = (b: Box) => b.confidence >= ELIMINATION_TRACK_MIN_SCORE;
  const sure = (p: Frame["persons"][number]) => p.identityConfidence === 1 && !p.needsReview && p.trackingState === "tracked";
  if (!identity || !click || !frame.detectionCandidates?.every(strong) ||
    frame.persons.some(p => !sure(p) || !frame.detectionCandidates!.some(d => sameObservation(d,p)))) return result;
  const start = reviewFrameAt(frames,click.pts,fps);
  if (!start?.detectionCandidates) return result;
  const first = frames.indexOf(start), end = frames.indexOf(frame);
  if (end-first < 3 || resolveRemovedSpans(run).some(s => s.start <= frame.timestamp && s.end >= start.timestamp)) return result;
  const { width, height } = start.imageSize;
  const inside = (d: Box, x: number, y: number) =>
    x*width >= d.bbox.x1 && x*width <= d.bbox.x2 && y*height >= d.bbox.y1 && y*height <= d.bbox.y2;
  dancer: for (const { dancer: id, x, y } of click.points) {
    if (!vacant.includes(id) || click.points.filter(p => p.dancer === id).length !== 1) continue;
    if ([...(identity.corrections ?? []), ...(identity.scopedSwaps ?? [])].some(s => (s.a === id || s.b === id) &&
      s.time <= frame.timestamp && (s.endTime === undefined || s.endTime > start.timestamp))) continue;
    const here = start.detectionCandidates.filter(d => inside(d,x,y));
    if (here.length !== 1 || click.points.some(p => p.dancer !== id && inside(here[0],p.x,p.y))) continue;
    let box = here[0], last = first;
    let owner = labelFor(box,start);
    if (owner?.targetDancerId !== id || !sure(owner) || !sameObservation(box,owner)) continue;
    const recent: Box[] = [];
    for (let k = first; k <= end; k++) {
      const f = frames[k];
      const d = k === first ? box : linkedBox(box,frames[k-1],f,fps);
      if (!d || !strong(d) || !["left_ankle","right_ankle"].every(name =>
        d.keypoints?.some(p => p.name === name && p.score >= ELIMINATION_TRACK_MIN_SCORE))) continue dancer;
      box = d;
      const p = labelFor(d,f);
      const sameId = f.persons.filter(q => q.targetDancerId === id);
      if (p && p.targetDancerId !== id) continue dancer;
      if (p && sameObservation(d,p)) {
        if (sameId.length !== 1 || !sure(p) || p.trackId !== owner.trackId || last < k-1) continue dancer;
        last = k;
        owner = p;
      } else {
        if (f.detectionCandidates!.length !== expectedPeople ||
          Math.max(f.rawDetectionCount ?? 0, f.detectionCount ?? 0) > expectedPeople) continue dancer;
        // 编号最多借邻帧 0.25 秒，借来的框不能冒充新实测，也不能挤占别人的位置。
        if (sameId.length && (sameId.length > 1 || f.timestamp-frames[last].timestamp > 0.25 ||
          !sameObservation(sameId[0],owner) || f.detectionCandidates!.some(b => b !== d && labelFor(b,f) === sameId[0]))) continue dancer;
        if (!sameId.length && f.detectionCandidates!.some(b => b !== d && boxIou(d.bbox,b.bbox) > ELIMINATION_TRACK_MAX_IOU)) continue dancer;
        if (frame.timestamp-f.timestamp <= 0.5 + 1e-6) recent.push(d);
      }
    }
    const lastTime = frames[last].timestamp;
    if (last-first < 2 || frame.timestamp-lastTime > 3 || recent.length < 3 || !recent.some(d => poseChanged(d,box)) ||
      identity.mergeEvents?.some(e => e.dancers.includes(id) && e.time >= lastTime && e.time <= frame.timestamp)) continue;
    // 双向核查同一条独占轨迹。别人在本框、本人在别框，两种矛盾都要挡住。
    // 从点名帧接到当前帧的连线已逐步核实，同一次预览只需对这条链全程检查一次。
    if (!verified.get(start)?.has(id)) {
      const clicks = allClicks.map(c => ({ at:reviewFrameAt(frames,c.pts,fps),points:c.points }));
      for (const step of [-1,1]) {
        let current = here[0];
        for (let j = first; j >= 0 && j < frames.length; j += step) {
          const f = frames[j];
          if (j !== first) {
            const next = linkedBox(current,frames[j-step],f,fps);
            if (!next || !strong(next)) break;
            current = next;
          }
          const known = labelFor(current,f);
          if ((known && known.targetDancerId !== id) || f.persons.some(p => p.targetDancerId === id &&
              f.detectionCandidates?.some(b => b !== current && sameObservation(b,p))) ||
              clicks.some(c => c.at === f && c.points.some(p => inside(current,p.x,p.y) !== (p.dancer === id)))) continue dancer;
        }
      }
      verified.set(start,(verified.get(start) ?? new Set<number>()).add(id));
    }
    result.set(box, { ...owner, ...box, needsReview: true, identityConfidence: GUESSED_IDENTITY_CONFIDENCE });
  }
  return result;
}

// 站定卡上的点名候选也要在视频里能找到。只读原帧重新验证每个时刻，不能把代表帧的框留在屏幕上。
export function reviewIdentityFrames(run: AutoFormationAnalysisRun, shown = run.formations) {
  const view = continuityView(run);
  if (!run.identity?.clicks?.length || run.identity.tracking !== "auto" ||
      run.identity.method !== "anchored-offline-colour-v1") return shortBindingView(run,view.frames);
  let result = view.frames;
  const verified = new Map<Frame,Set<number>>();
  for (const card of shown) {
    const hints = card.dancers.filter(p => !p.unidentified && p.trackId && p.identityConfidence === GUESSED_IDENTITY_CONFIDENCE);
    if (!hints.length || !card.needsReview) continue;
    const span = run.segments.find(s => s.linkedFormationId === card.formationId);
    const source = run.formations.find(f => f.formationId === card.formationId);
    if (!span || !sameCard(card,source,span) ||
        resolveRemovedSpans(run).some(s => s.start <= span.endTime && s.end >= span.startTime)) continue;
    const rep = reviewFrameAt(run.frames,card.videoTime,run.sampleFps);
    if (!rep || rep.timestamp !== card.videoTime) continue;
    const anchors = clickedPlaces(run,rep,hints.map(p => p.id),verified);
    const ids = hints.filter(q => [...anchors.values()].some(p =>
      q.id === p.targetDancerId && q.trackId === p.trackId)).map(q => q.id);
    if (!ids.length) continue;
    let first = run.frames.indexOf(rep);
    while (first > 0 && run.frames[first-1].timestamp >= span.startTime) first--;
    for (let i = first; i < run.frames.length && run.frames[i].timestamp <= span.endTime; i++) {
      const frame = run.frames[i];
      for (const [box,p] of clickedPlaces(run,frame,ids,verified)) {
        const existing = result[i].persons;
        if (existing.some(q => q.trackId === p.trackId || q.targetDancerId === p.targetDancerId || sameObservation(box,q))) continue;
        if (result === view.frames) result = view.frames.slice();
        result[i] = { ...result[i], persons: [...existing,p] };
      }
    }
  }
  return shortBindingView(run,result);
}

// 排法已站定，但同一前景会间歇挡住一个无编号的后排框。全员实测帧才可做代表，
// 缺框时只核实其余人的站位，不制造脚点，不把前一次看到的身份带过遮挡。
function intermittentHold(frames: Frame[], count: number, calibration: StageCalibration | null, minSeconds: number) {
  if (frames.length < 6 || frames[frames.length - 1].timestamp - frames[0].timestamp < minSeconds - 1e-6) return;
  const samples: Box[][] = [];
  for (const frame of frames) {
    const boxes = visibleBoxes(frame, count, calibration);
    if (!boxes || boxes.length < count - 1 || frame.detectionCount !== boxes.length || frame.rawDetectionCount !== boxes.length) return;
    samples.push(boxes);
  }
  if (samples.every(row => row.length === count)) return;
  // 每段只考察一个内部帧。优先让最弱的真框也尽可能清楚。
  let best = -1, score = -1;
  for (let i = 0; i < samples.length;) {
    if (samples[i].length !== count) { i++; continue; }
    const start = i;
    while (i < samples.length && samples[i].length === count) i++;
    if (frames[i-1].timestamp - frames[start].timestamp < minSeconds / 3 - 1e-6) continue;
    for (let k = start + 1; k < i - 1; k++) {
      const weakest = Math.min(...samples[k].map(b => b.confidence));
      if (weakest > score) { best = k; score = weakest; }
    }
  }
  if (best < 0) return;
  const anchor = frames[best], reference = samples[best];
  const owners = reference.map(b => labelFor(b,anchor));
  const labels = owners.map(p => p?.targetDancerId);
  const ids = labels.filter(id => id !== undefined);
  const tracks = owners.flatMap(p => p?.trackId ? [p.trackId] : []);
  if (new Set(ids).size !== ids.length || new Set(tracks).size !== ids.length ||
      ids.length < count - maxFreshHeldDancersFor(count)) return;
  const hidden = reference.filter((b,i) => !labels[i] && foregroundOverlapOf(b,anchor) >= OCCLUDED_OVERLAP);
  if (hidden.length !== 1) return;
  const back = hidden[0], slot = reference.indexOf(back);
  const front = reference.findIndex((b,i) => labels[i] && foregroundOverlapOf(back,anchor,[b.bbox]) >= OCCLUDED_OVERLAP);
  if (front < 0) return;
  const omit = (row: Box[]) => row.filter((_,i) => i !== slot);
  const remaining = omit(reference);
  const matched = samples.map((boxes,i) => {
    const full = boxes.length === count;
    const row = matchPlaces(full ? reference : remaining, boxes);
    if (!row) return null;
    // 缺框时只把参考框用作遮挡区域，不作为观测返回。
    if (!full) row.splice(slot,0,back);
    if (foregroundOverlapOf(row[slot],frames[i],[row[front].bbox]) < OCCLUDED_OVERLAP) return null;
    for (let j = 0; j < count; j++) {
      const p = labelFor(row[j],frames[i]);
      if (j === slot) {
        if (full && p && labels.includes(p.targetDancerId)) return null;
      } else if (p?.targetDancerId !== labels[j] || p?.trackId !== owners[j]?.trackId ||
          (p && (p.trackingState !== "tracked" || p.identityConfidence !== 1 || p.needsReview || !(p.confidence >= IDENTITY_MIN_DETECTION_SCORE))) ||
          (full && boxIou(row[slot].bbox,row[j].bbox) >= OCCLUDED_OVERLAP)) return null;
    }
    return row;
  });
  // 代表帧本身也必须通过轨迹核实，不能从它的两侧拼接出一个跨过冲突的窗口。
  if (!matched[best]) return;
  const complete = (i: number) => matched[i] && samples[i].length === count;
  // 另一次相隔足够远的三连实测，排除孤立误检和换人。
  const distant = frames.map((f,i) => complete(i) && Math.abs(f.timestamp - anchor.timestamp) >= minSeconds - 1e-6);
  if (!distant.some((ok,i) => ok && distant[i-1] && distant[i+1])) return;
  let a = best, b = best, left = best, right = best;
  while (matched[a-1]) a--;
  while (matched[b+1]) b++;
  while (complete(left-1)) left--;
  while (complete(right+1)) right++;
  if (left === best || right === best || (left === a && right === b) ||
    frames[b].timestamp - frames[a].timestamp < minSeconds - 1e-6 ||
    frames[right].timestamp - frames[left].timestamp < minSeconds / 3 - 1e-6) return;
  const times = frames.map(f => f.timestamp);
  if (!stationaryThirds(matched.slice(a,b+1).map(row => omit(row!)),times.slice(a,b+1)) ||
      !stationaryThirds(matched.slice(left,right+1).map(row => row!),times.slice(left,right+1))) return;
  return { anchor, frames: frames.slice(a,b+1), back };
}

export function addUnidentifiedHolds(run: AutoFormationAnalysisRun, calibration: StageCalibration | null,
  maxFormations: number, minSeconds: number, motion?: ReadonlyMap<number, FrameMotion>,
  sourceTime: (time: number) => number = time => time): AutoFormationAnalysisRun {
  const additions: Formation[] = [];
  const segments: AutoFormationSegment[] = [];
  let ground: ReturnType<typeof estimateGroundPlane> | undefined;
  const count = run.expectedPeople;

  type ObservedFrame = Frame & { heldIds?: number[] };
  const recent = new Map<number, { person: Frame["persons"][number]; timestamp: number }>();
  let window: ObservedFrame[] = [];
  let ordered: Box[][] = [];
  const sameCore = (a: number, b: number) => {
    const first = motion?.get(a), last = motion?.get(b);
    return first?.standing && last?.standing && first.hold !== null && first.hold === last.hold;
  };
  const finish = () => {
    const frames = window;
    const slots = ordered;
    window = [];
    ordered = [];
    if (frames.length < 2 || additions.length + run.formations.length >= maxFormations) return;
    const start = frames[0].timestamp, end = frames[frames.length - 1].timestamp;
    if (end - start + 1e-6 < minSeconds || frames.length < (end - start) * run.sampleFps * (sameCore(start, end) ? 0.5 : 0.7)) return;
    const middle = (start + end) / 2;
    if (!stationaryThirds(slots, frames.map(f => f.timestamp))) return;
    const candidates = frames.flatMap((f,i) => {
      if (!i || i+1 === frames.length || !f.detectionCandidates!.some(b => !labelFor(b, f)?.targetDancerId)) return [];
      const speed = Math.max(...[i-1,i+1].flatMap(k => slots[i].map((box,j) => {
        const other = slots[k][j];
        return Math.hypot(center(other)-center(box), 3*(other.footPoint.y-box.footPoint.y)) /
          ((box.bbox.y2-box.bbox.y1) * Math.abs(frames[k].timestamp-f.timestamp));
      })));
      return [{ frame: f, speed }];
    });
    const frame = candidates.sort((a,b) => a.speed-b.speed ||
      Math.abs(a.frame.timestamp-middle)-Math.abs(b.frame.timestamp-middle))[0]?.frame;
    if (!frame) return;
    add(frame, frames);
  };
  const add = (frame: ObservedFrame, frames: Frame[], behind?: Box) => {
    const start = frames[0].timestamp, end = frames[frames.length - 1].timestamp;
    // 取窗用队形时间，缺号卡和匿名编号仍指向真实视频帧。
    const videoTime = sourceTime(frame.timestamp);
    const boxes = frame.detectionCandidates!;
    const labels = boxes.map(box => labelFor(box, frame));
    const ids = labels.flatMap(p => p?.targetDancerId !== undefined ? [p.targetDancerId] : []);
    if (ids.length === count || new Set(ids).size !== ids.length || ids.some(id => !Number.isInteger(id) || id < 1 || id > count)) return;
    const vacant = Array.from({ length: count }, (_, i) => i + 1).filter(id => !ids.includes(id));
    const proposed = new Map<Box, Frame["persons"][number]>();
    if (!frame.heldIds && !resolveRemovedSpans(run).some(s => s.start <= sourceTime(end) && s.end >= sourceTime(start))) {
      for (const [b,p] of clickedPlaces(run,frame,vacant) ?? []) proposed.set(b,p);
      const { proposals } = continuityView(run);
      for (const box of boxes) {
        const p = proposals.get(box);
        if (p?.targetDancerId && vacant.includes(p.targetDancerId) && !proposed.has(box) &&
            ![...proposed.values()].some(q => q.targetDancerId === p.targetDancerId)) proposed.set(box,p);
      }
    }
    if (ground === undefined) ground = calibration?.calibrated ? null : estimateGroundPlane(run.frames);
    const places = boxes.filter((_,i) => !labels[i]?.targetDancerId).sort((a,b) =>
      center(a)-center(b) || a.footPoint.y-b.footPoint.y || a.bbox.y1-b.bbox.y1);
    const rawDancers: FormationDancer[] = boxes.map((box, i) => {
      const p = labels[i] ?? proposed?.get(box), id = p?.targetDancerId ?? -(Math.round(videoTime * 1000000) * 64 + places.indexOf(box) + 1);
      const { x, y } = box.footPoint;
      const point = ground ? groundToStage(ground, x, y, frame.imageSize.height)
        : videoToStagePoint(x, y, frame.imageSize.width, frame.imageSize.height, calibration);
      return { ...point, id, ...(frame.heldIds?.includes(id) ? { trackingState: "lost" as const } : {}), name: p?.targetDancerId ? String(id) : "?", identityConfidence: p?.targetDancerId && !frame.heldIds?.includes(id) ? p.identityConfidence : 0,
        ...(box === behind ? { depthUncertain: true } : {}),
        ...(p?.targetDancerId ? { trackId: p.trackId } : { unidentified: true }) };
    });
    const shape = regularizeFormation(rawDancers);
    const formationId = "auto-unidentified-" + videoTime;
    const unidentifiedCount = rawDancers.filter(d => d.unidentified).length;
    const reviewReasons = [{ kind: "identity" as const, dancerIds: vacant, ...(unidentifiedCount ? { unidentifiedCount } : {}) }];
    additions.push({ formationId, videoTime, name: shape.label, dancers: shape.points, rawDancers,
      shape: shape.shape, shapeRows: shape.rows, templateId: shape.templateId, needsReview: true, reviewReasons,
      isAIGenerated: true, isManuallyEdited: false });
    segments.push({ segmentId: "segment-" + formationId, linkedFormationId: formationId, startTime: sourceTime(start), endTime: sourceTime(end),
      representativeTime: videoTime, confidence: Math.min(...boxes.map(b => b.confidence)), lowConfidence: true, needsReview: true,
      reviewReasons, expectedPeople: count, detectedPeople: count - (frame.heldIds?.length ?? 0), sourceFrameTimestamps: frames.map(f => sourceTime(f.timestamp)),
      positionFrameTimestamps: [videoTime], dancers: shape.points });
  };
  for (const observed of run.frames) {
    if (Math.max(observed.rawDetectionCount ?? 0, observed.detectionCount ?? 0, observed.detectionCandidates?.length ?? 0) > count) {
      finish();
      continue;
    }
    let frame: ObservedFrame = observed;
    let boxes = visibleBoxes(frame, count, calibration);
    const observedIds = new Set<number>();
    for (const box of boxes ?? []) {
      const person = labelFor(box, observed);
      if (person?.targetDancerId) {
        recent.set(person.targetDancerId, { person, timestamp: observed.timestamp });
        observedIds.add(person.targetDancerId);
      }
    }
    if (boxes && count - boxes.length > 0 && count - boxes.length <= maxFreshHeldDancersFor(count)) {
      const actual = boxes;
      const hidden = [...recent].filter(([id, last]) => !observedIds.has(id) &&
        observed.timestamp - last.timestamp <= FRESH_HELD_SECONDS &&
        actual.every(box => Math.hypot(box.footPoint.x - last.person.footPoint.x, box.footPoint.y - last.person.footPoint.y) >
          0.35 * (last.person.bbox.y2 - last.person.bbox.y1)));
      if (hidden.length + actual.length === count) {
        const held = hidden.map(([, last]) => last.person);
        boxes = [...actual, ...held];
        frame = { ...observed, detectionCandidates: boxes, persons: [...observed.persons, ...held], heldIds: hidden.map(([id]) => id) };
      }
    }
    if (run.segments.some(s => frame.timestamp >= s.startTime && frame.timestamp <= s.endTime)) {
      finish();
      continue;
    }
    if (!boxes || boxes.length < count) continue;
    let aligned = boxes;
    if (window.length) {
      const anchor = window[0], first = anchor.detectionCandidates!;
      const matches = matchPlaces(first, boxes);
      const maxGap = sameCore(anchor.timestamp, frame.timestamp) ? 1 : 0.35;
      if (!matches || frame.timestamp - window[window.length - 1].timestamp > Math.max(1.5 / run.sampleFps, maxGap)) finish();
      else aligned = matches;
    }
    if (!window.length) {
      if (boxes.every(b => labelFor(b, frame)?.targetDancerId)) continue;
    }
    window.push(frame);
    ordered.push(aligned);
  }
  finish();
  if (motion && count >= 6 && run.sampleFps > 0 && minSeconds >= 1.5) {
    for (let i = 0; i < run.frames.length && run.formations.length + additions.length < maxFormations;) {
      const start = i, mark = motion.get(run.frames[i++].timestamp);
      if (!mark?.sway || mark.hold === null) continue;
      while (i < run.frames.length) {
        const next = motion.get(run.frames[i].timestamp);
        const gap = run.frames[i].timestamp - run.frames[i-1].timestamp;
        if (!next?.sway || next.hold !== mark.hold || !(gap > 0 && gap <= 1.5 / run.sampleFps)) break;
        i++;
      }
      const from = run.frames[start].timestamp, to = run.frames[i-1].timestamp;
      if ([...run.segments,...segments].some(s => s.startTime <= to && s.endTime >= from) ||
          resolveRemovedSpans(run).some(s => s.start <= to && s.end >= from)) continue;
      const hold = intermittentHold(run.frames.slice(start,i),count,calibration,minSeconds);
      if (hold) add(hold.anchor,hold.frames,hold.back);
    }
  }
  if (!additions.length) return run;
  const addedIds = new Set(additions.map(f => f.formationId));
  // 自动名都是「队形 N · 形状」：只写形状的话，标题上没有第几个，英文界面也认不出这是自动名，照原样显示成「方阵」（盲审第九轮 4.7）。
  const formations = renumberAutoNames([...run.formations, ...additions].sort((a, b) => a.videoTime - b.videoTime)
    .map((f, i) => addedIds.has(f.formationId) ? { ...f, name: `队形 ${i + 1} · ${f.name}` } : f));
  const sortedSegments = [...run.segments, ...segments].sort((a,b) => a.startTime - b.startTime);
  const formationTransitions = sortedSegments.slice(1).flatMap((to,i) => {
    const from = sortedSegments[i];
    if (!addedIds.has(from.linkedFormationId) && !addedIds.has(to.linkedFormationId)) {
      return run.formationTransitions.filter(t => t.fromFormationId === from.linkedFormationId && t.toFormationId === to.linkedFormationId);
    }
    const [edge] = buildFormationTransitions([from,to]);
    const parent = run.formationTransitions.find(t => t.startTime <= edge.startTime && edge.endTime <= t.endTime);
    return [parent?.needsReview ? { ...edge, needsReview: true } : edge];
  });
  return { ...run, formations, segments: sortedSegments, formationTransitions };
}
