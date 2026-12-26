import type { StageCalibration } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, NativePoseDetectionCandidate as Box, NativePoseFrameDetection as Frame } from "../types/nativePose";
import { calibratedStageProjection, videoToStagePoint } from "../utils/stageCoords";
import { estimateGroundPlane, groundToStage } from "./groundPlane";
import { maxFreshHeldDancersFor, FRESH_HELD_SECONDS, type FrameMotion } from "./holdSegmentation";
import { hungarian } from "./formationTemplates";
import { regularizeFormation } from "./formationShape";
import { buildFormationTransitions } from "./autoFormationAnalysis";
import { IDENTITY_MIN_DETECTION_SCORE } from "./identityFrames";

/** 全仓缺省开关；单次重放可用 unidentifiedHolds 覆盖。 */
export const ENABLE_UNIDENTIFIED_HOLDS = true;

function visibleBoxes(frame: Frame, count: number, calibration: StageCalibration | null) {
  const boxes = frame.detectionCandidates;
  if (!boxes?.length || boxes.length > count || (frame.rawDetectionCount ?? frame.detectionCount ?? boxes.length) > count ||
    !(frame.imageSize.width > 0 && frame.imageSize.height > 0)) return null;
  if (boxes.some(({ confidence, bbox, footPoint }) => {
    if (![bbox.x1, bbox.y1, bbox.x2, bbox.y2, confidence].every(Number.isFinite)) return true;
    if (!(confidence >= IDENTITY_MIN_DETECTION_SCORE && bbox.y2 > bbox.y1 && bbox.x2 > bbox.x1 &&
      Number.isFinite(footPoint.x) && Number.isFinite(footPoint.y))) return true;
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
    // 取窗用队形时间，缺号卡和匿名编号仍指向真实视频帧。
    const videoTime = sourceTime(frame.timestamp);
    const boxes = frame.detectionCandidates!;
    const labels = boxes.map(box => labelFor(box, frame));
    const ids = labels.flatMap(p => p?.targetDancerId !== undefined ? [p.targetDancerId] : []);
    if (ids.length === count || new Set(ids).size !== ids.length || ids.some(id => !Number.isInteger(id) || id < 1 || id > count)) return;
    const vacant = Array.from({ length: count }, (_, i) => i + 1).filter(id => !ids.includes(id));
    if (ground === undefined) ground = calibration?.calibrated ? null : estimateGroundPlane(run.frames);
    const places = boxes.filter((_,i) => !labels[i]?.targetDancerId).sort((a,b) =>
      center(a)-center(b) || a.footPoint.y-b.footPoint.y || a.bbox.y1-b.bbox.y1);
    const rawDancers: FormationDancer[] = boxes.map((box, i) => {
      const p = labels[i], id = p?.targetDancerId ?? -(Math.round(videoTime * 1000000) * 64 + places.indexOf(box) + 1);
      const { x, y } = box.footPoint;
      const point = ground ? groundToStage(ground, x, y, frame.imageSize.height)
        : videoToStagePoint(x, y, frame.imageSize.width, frame.imageSize.height, calibration);
      return { ...point, id, ...(frame.heldIds?.includes(id) ? { trackingState: "lost" as const } : {}), name: p?.targetDancerId ? String(id) : "?", identityConfidence: p?.targetDancerId && !frame.heldIds?.includes(id) ? p.identityConfidence : 0,
        ...(p?.targetDancerId ? { trackId: p.trackId } : { unidentified: true }) };
    });
    const shape = regularizeFormation(rawDancers);
    const formationId = "auto-unidentified-" + videoTime;
    const reviewReasons = [{ kind: "identity" as const, dancerIds: vacant, unidentifiedCount: vacant.length }];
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
  if (!additions.length) return run;
  const addedIds = new Set(additions.map(f => f.formationId));
  // 自动名都是「队形 N · 形状」：只写形状的话，标题上没有第几个，英文界面也认不出这是自动名，照原样显示成「方阵」（盲审第九轮 4.7）。
  const formations = [...run.formations, ...additions].sort((a, b) => a.videoTime - b.videoTime)
    .map((f, i) => addedIds.has(f.formationId) ? { ...f, name: `队形 ${i + 1} · ${f.name}` } : f);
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
