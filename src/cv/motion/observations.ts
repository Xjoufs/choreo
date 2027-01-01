import type { AutoFormationAnalysisRun, NativePoseDetectionCandidate as Box,
  NativePoseFrameDetection as Frame, NativePosePerson as Person } from "../../types/nativePose";
import { observationFor, observationScopeAt, resolveRemovedSpans } from "../slotOccupancy";
import { sameObservation } from "../identityContinuity";
import { MAX_EXPECTED_PEOPLE } from "../stableDancerSlots";
import { ELIMINATION_TRACK_MIN_SCORE, IDENTITY_MIN_DETECTION_SCORE, INFERRED_IDENTITY_CONFIDENCE } from "../identityFrames";

export type ObservationRun = Pick<AutoFormationAnalysisRun, "frames" | "sampleFps"> &
  Partial<Pick<AutoFormationAnalysisRun,"expectedPeople" | "identity">>;

type Joint = { x: number; y: number; score: number };
export type Observation = {
  i: number; j: number; t: number; box: Box;
  id: number | undefined; owner: Person | undefined;
  hip: Joint | undefined; x: number; h: number; bottom: number;
};

export type Measurements = {
  run: ObservationRun; frames: Frame[]; rows: Observation[][]; direct: Observation[][];
};

export function middleOf(box: Box, part: string): Joint | undefined {
  const { x1, y1, x2, y2 } = box.bbox;
  const valid = (side: string) => box.keypoints.find(p =>
    p.name === side + "_" + part && p.score >= .5 && p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2);
  const left = valid("left"), right = valid("right");
  if (left && right) return {
    x:(left.x+right.x)/2, y:(left.y+right.y)/2, score:Math.min(left.score,right.score),
  };
}

// 一帧一个原始候选。邻帧借来的标签没有本帧实框，不能进入 direct，更不能给下一次猜号作证。
export function measurementsOf(run: ObservationRun, frames: Frame[]): Measurements | undefined {
  const { sampleFps:fps, identity:meta, expectedPeople:k } = run;
  if (!k || !Number.isInteger(k) || k < 2 || !Number.isFinite(fps) || fps < 8 || frames.length < 3 ||
      meta?.method !== "anchored-offline-colour-v1" || meta.tracking !== "auto" ||
      meta.detectionFps !== fps || meta.mirrorExclusion || meta.colourCues === false ||
      meta.corrections?.length || meta.scopedSwaps?.length || resolveRemovedSpans(run).length ||
      !meta.anchorTimes?.length || !meta.anchorTimes.every(Number.isFinite)) return;
  const size = frames[0].imageSize;
  if (!size || !(size.width > 0 && size.height > 0) || k > MAX_EXPECTED_PEOPLE) return;
  const direct: Observation[][] = Array.from({ length:k+1 },()=>[]);
  const rows: Observation[][] = [];
  // D11a：逐帧编号能不能用，只问 slotOccupancy.observationFor（形状段严格，其余按整次运行口径）。
  // 原始逐帧记录上的编号是实名证据（named）；连续性建议、短绑定等派生出的记录只作轨迹实测点（seen），按各自规则另行核对。
  const scopeAt = observationScopeAt(run);
  const recorded = new Set(run.frames.flatMap(f => f.persons));
  const usable = (owner: Frame["persons"][number], frame: Frame, t: number) => {
    const verdict = observationFor(scopeAt(t), frame, owner);
    return recorded.has(owner) ? verdict.named : verdict.seen;
  };
  for (const [i,frame] of frames.entries()) {
    const { timestamp:t, detectionCandidates:boxes, persons } = frame;
    if (!Number.isFinite(t) || (i && Math.abs((t-frames[i-1].timestamp)*fps-1) >= .5) ||
        !boxes || frame.imageSize?.width !== size.width || frame.imageSize.height !== size.height) return;
    const row: Observation[] = [];
    for (const [j,box] of boxes.entries()) {
      if (!box?.bbox || !box.keypoints || !box.footPoint || !(box.confidence >= IDENTITY_MIN_DETECTION_SCORE)) continue;
      const { x1, y1, x2, y2 } = box.bbox;
      if (!(x1 >= 0 && y1 >= 0 && x2 <= size.width && y2 <= size.height && x2 > x1 && y2 > y1)) continue;
      const hip = middleOf(box,"hip");
      const owners = persons.filter(p=>sameObservation(p,box));
      const owner = owners.length === 1 ? owners[0] : undefined;
      let id = owner?.targetDancerId;
      if (!id || id < 1 || id > k || !Number.isInteger(id) || owner?.trackId !== "dancer-"+id ||
          owner.trackingState !== "tracked" || persons.some(p=>p!==owner && p.targetDancerId===id) ||
          !usable(owner, frame, t)) id = undefined;
      const point = { i,j,t,box,id,owner,hip,x:hip?.x ?? (x1+x2)/2,h:y2-y1,bottom:y2 };
      row.push(point);
      if (id && owner && !owner.needsReview && owner.identityConfidence >= INFERRED_IDENTITY_CONFIDENCE &&
          hip && hip.score >= ELIMINATION_TRACK_MIN_SCORE) {
        if (direct[id][direct[id].length-1]?.i === i) return;
        direct[id].push(point);
      }
    }
    rows.push(row);
  }
  return { run, frames, rows, direct };
}
