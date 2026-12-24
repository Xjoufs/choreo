import type { NativePoseBBox } from "../types/nativePose";
import { hitBoxes } from "./mirrorExclusion";
import {
  anchorBoxesAt,
  anchorCandidateTimes,
  type IdentityLabel,
  type IdentityVideo,
} from "./identity";

/** 点名总次数上限（含初始点名与复核补点名，设计稿 2.2 / R-1 / R-2）。 */
export const MAX_ANCHORS = 8;
export function maxNamingsFor(expectedPeople: number): number { return expectedPeople >= 9 ? 12 : MAX_ANCHORS; }

/**
 * 相邻点名最小间隔（秒）。
 *
 * 冻结设计 `ANCHOR_MIN_GAP_S` 为 20 秒（对应只点 3 次的场景）。
 * 第 1 步放宽到 10 秒：
 * 1) 点名上限提到 8 次，长视频（如 208s）里连续换位 / 交叉常间隔 10–15 秒；
 * 2) 20 秒门槛会把一段刚交叉结束、画面非常清楚的时刻硬生生挡掉；
 * 3) 10 秒仍能避免在同一次换位里重复点名。
 */
export const ANCHOR_CHOICE_MIN_GAP_S = 10;

/** 可点门槛：画面内任意两框最大 IoU 不超过此值（保证框分离、容易点准）。 */
export const CLICKABLE_MAX_OVERLAP = 0.25;

/** 可疑帧合并成一段时允许的最大间隔（秒）。 */
const SUSPICIOUS_MERGE_GAP_S = 2.0;

/** 单个可疑段拆分上限（秒），避免长段持续丢号时直接跳到段尾贴近已有锚点。 */
const MAX_SUSPICIOUS_WINDOW_S = 20.0;

/** 同一可疑段结束后向后寻找最近可点时刻的窗口（秒）。 */
const AFTER_SEGMENT_SEARCH_S = 15.0;

/** 判定交叉时的最大回看时间（秒）与最小横向间距（按中位人高）。 */
const CROSSING_LOOKBACK_S = 1.0;
const CROSSING_MIN_SEP_HEIGHT = 0.05;

/** 框重叠记入可疑度的下限 IoU。 */
const SUSPICIOUS_OVERLAP_IOU = 0.25;

export type AnchorReason =
  | { kind: "first" }
  | { kind: "after-crossing"; from: number; to: number; dancers: number[] }
  | { kind: "after-missing"; from: number; to: number }
  /**
   * 一次挑好一批时（还没有认人结果）：画面里有人挤在一起、被挡住、框数不对的一段刚结束。
   * 有认人结果时（2026-11-30）：三人及以上挤成一团（并框事件）或第一遍出现同号矛盾之后、大家刚分开的时刻；
   * dancers 是事件涉及的有号的人，conflict = 候选来自同号矛盾而不是挤在一起。
   */
  | { kind: "after-crowding"; from: number; to: number; dancers?: number[]; conflict?: true }
  | { kind: "gap"; from: number; to: number };

export interface AnchorChoice {
  time: number;
  reason: AnchorReason;
}

export interface PickNextAnchorOptions {
  /** 相邻点名最小间隔（秒），默认 ANCHOR_CHOICE_MIN_GAP_S (10s)。 */
  minGapS?: number;
  /** 可选：每帧被排除法猜号的人数（key = 帧下标 pos），用于把猜号密集段也纳入可疑度。 */
  guessedByPos?: ReadonlyMap<number, number>;
  /** 兼容开关：传 true 时 pickNextAnchorTime 返回 AnchorChoice | null。 */
  withReason?: boolean;
  /**
   * 第一遍出现同号矛盾、被切开重跑的并框事件（runIdentity 结果的 conflictEvents）：也作为补点名候选。
   * 三人及以上的并框事件直接从 video.mergeEvents 取，不用传。
   */
  conflictEvents?: ReadonlyArray<{ time: number; dancers?: number[] }>;
}

/** 补点名候选里，挤成一团的事件至少涉及这么多条轨迹（三人及以上）。 */
export const CROWDING_MIN_PEOPLE = 3;
/** 事件后人已分开的第一帧之后再等这么久（秒）才点名。 */
export const CROWDING_SETTLE_S = 0.5;
/** 事件后最多往后找这么久（秒）看大家有没有分开。 */
const CROWDING_SEPARATE_SEARCH_S = 10;

/**
 * 初始计划点名次数：按视频时长取 clamp(ceil(durationS / 45), 3, 5)（设计稿 R-1）。
 */
export function initialAnchorCount(durationS: number): number {
  if (!Number.isFinite(durationS) || durationS <= 0) return 3;
  return Math.max(3, Math.min(5, Math.ceil(durationS / 45)));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function boxIouTuple(a: [number, number, number, number], b: [number, number, number, number]): number {
  const inter = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}

function maxOverlap(boxes: Array<[number, number, number, number]>): number {
  let best = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const v = boxIouTuple(boxes[i], boxes[j]);
      if (v > best) best = v;
    }
  }
  return best;
}

/** 框两两不相叠：「挤在一起之后人已分开」的口径。 */
function apart(boxes: Array<[number, number, number, number]>): boolean {
  return maxOverlap(boxes) <= 1e-6;
}

/**
 * 点名页能不能说「这一刻大家分开了」（盲测第 2 轮 4.7）：该到的人都有框，而且框两两不相叠。
 * 挑时刻用的「可点」（assessBoxes.clickable）保证不了这一点：交并比不超过 CLICKABLE_MAX_OVERLAP、谁的中心都不在别人框里就算可点，
 * 一前一后叠着小半个身子的两个人也过得了；全片没有可点时刻时还会退到不可点的候选。
 * 这里只管那半句话说不说，不参与挑时刻。只比相叠与否，框用归一化还是像素都行；镜子里的框由调用方先去掉。
 */
export function everyoneApart(boxes: ReadonlyArray<NativePoseBBox>, expectedPeople: number): boolean {
  return boxes.length >= expectedPeople && apart(boxes.map((box) => [box.x1, box.y1, box.x2, box.y2]));
}

/** 统计有多少个框的中心落在另一个框内部（纵队 / 强遮挡特征）。 */
function centerInsideCount(boxes: Array<[number, number, number, number]>): number {
  let count = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    const cx = (boxes[i][0] + boxes[i][2]) / 2;
    const cy = (boxes[i][1] + boxes[i][3]) / 2;
    for (let j = 0; j < boxes.length; j += 1) {
      if (i === j) continue;
      if (boxes[j][0] <= cx && cx <= boxes[j][2] && boxes[j][1] <= cy && cy <= boxes[j][3]) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

interface Clickability {
  clickable: boolean;
  boxCount: number;
  countDiff: number;
  maxIou: number;
  insideCount: number;
}

function assessBoxes(boxes: Array<[number, number, number, number]>, expectedPeople: number): Clickability {
  const maxIou = maxOverlap(boxes);
  const insideCount = centerInsideCount(boxes);
  const countDiff = Math.abs(boxes.length - expectedPeople);
  const clickable = boxes.length === expectedPeople && maxIou <= CLICKABLE_MAX_OVERLAP && insideCount === 0;
  return { clickable, boxCount: boxes.length, countDiff, maxIou, insideCount };
}

function boxesAtPos(video: IdentityVideo, pos: number): Array<[number, number, number, number]> {
  const lo = video.frameStart[pos];
  const hi = video.frameStart[pos + 1];
  const out: Array<[number, number, number, number]> = [];
  for (let g = lo; g < hi; g += 1) {
    out.push([video.bbox[g * 4], video.bbox[g * 4 + 1], video.bbox[g * 4 + 2], video.bbox[g * 4 + 3]]);
  }
  return out;
}

function hasFullFrameData(video: IdentityVideo): boolean {
  return Boolean(video && video.pts && video.frameStart && video.bbox && video.frameCount > 0);
}

/**
 * 在 [time - windowS, time + windowS] 内找离 `time` 最近的可点时刻（框数 = 人数、重叠小、无纵队）。
 * 复核页「此处补点名」在当前画面不可点时调用（设计稿 R-2）；窗口内没有可点帧返回 null。
 */
export function nearestClickableTime(
  video: IdentityVideo,
  expectedPeople: number,
  time: number,
  windowS = 3,
): number | null {
  if (expectedPeople < 1 || !Number.isFinite(time) || windowS < 0) return null;
  if (!hasFullFrameData(video)) {
    const at = anchorBoxesAt(video, time);
    if (!at || at.boxes.length === 0) return null;
    return assessBoxes(at.boxes.map((b) => b.bbox), expectedPeople).clickable ? at.pts : null;
  }
  let bestTime: number | null = null;
  let bestDelta = Infinity;
  let bestIou = Infinity;
  for (let pos = 0; pos < video.frameCount; pos += 1) {
    const pts = video.pts[pos];
    const delta = Math.abs(pts - time);
    if (delta > windowS + 1e-6) continue;
    const boxes = boxesAtPos(video, pos);
    if (boxes.length === 0) continue;
    const check = assessBoxes(boxes, expectedPeople);
    if (!check.clickable) continue;
    if (
      delta < bestDelta - 1e-6 ||
      (Math.abs(delta - bestDelta) <= 1e-6 && check.maxIou < bestIou - 1e-6) ||
      (Math.abs(delta - bestDelta) <= 1e-6 && Math.abs(check.maxIou - bestIou) <= 1e-6 && pts < (bestTime ?? Infinity))
    ) {
      bestTime = pts;
      bestDelta = delta;
      bestIou = check.maxIou;
    }
  }
  return bestTime;
}

interface FrameSuspiciousness {
  pos: number;
  pts: number;
  score: number;
  missing: boolean;
  guessed: boolean;
  overlap: boolean;
  crossing: boolean;
  crossingDancers: number[];
  overlapDancers: number[];
}

interface SuspiciousSegment {
  from: number;
  to: number;
  avgScore: number;
  hasCrossing: boolean;
  hasMissing: boolean;
  dancers: number[];
}

function buildSuspiciousSegments(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  labels: IdentityLabel[],
  guessedByPos?: ReadonlyMap<number, number>,
): SuspiciousSegment[] {
  if (!hasFullFrameData(video) || expectedPeople < 1) return [];
  const labelMap = new Map<number, Map<number, number>>();
  for (const label of labels) {
    if (label.dancer < 1 || label.dancer > expectedPeople) continue;
    let frameMap = labelMap.get(label.pos);
    if (!frameMap) labelMap.set(label.pos, (frameMap = new Map()));
    frameMap.set(label.det, label.dancer);
  }

  const lastPosOfDancer = new Map<number, { pts: number; cx: number }>();
  const minSep = Math.max(video.medianHeight || 1, 1) * CROSSING_MIN_SEP_HEIGHT;
  const suspiciousFrames: FrameSuspiciousness[] = [];

  for (let pos = 0; pos < video.frameCount; pos += 1) {
    const pts = video.pts[pos];
    const lo = video.frameStart[pos];
    const hi = video.frameStart[pos + 1];
    const frameMap = labelMap.get(pos);
    const dancerBoxes: Array<{ dancer: number; cx: number; bbox: [number, number, number, number] }> = [];
    const seenDancers = new Set<number>();
    const allBoxes: Array<[number, number, number, number]> = [];

    for (let g = lo; g < hi; g += 1) {
      const box: [number, number, number, number] = [
        video.bbox[g * 4],
        video.bbox[g * 4 + 1],
        video.bbox[g * 4 + 2],
        video.bbox[g * 4 + 3],
      ];
      allBoxes.push(box);
      const dancer = frameMap?.get(video.detRawIndex[g]);
      if (dancer !== undefined && !seenDancers.has(dancer)) {
        seenDancers.add(dancer);
        dancerBoxes.push({ dancer, cx: (box[0] + box[2]) / 2, bbox: box });
      }
    }

    const missingCount = Math.max(0, expectedPeople - seenDancers.size);
    const guessedCount = Math.min(expectedPeople, guessedByPos?.get(pos) ?? 0);
    const maxIou = maxOverlap(allBoxes);
    const overlap = maxIou > SUSPICIOUS_OVERLAP_IOU;

    const overlapDancers = new Set<number>();
    if (overlap) {
      for (let i = 0; i < dancerBoxes.length; i += 1) {
        for (let j = i + 1; j < dancerBoxes.length; j += 1) {
          if (boxIouTuple(dancerBoxes[i].bbox, dancerBoxes[j].bbox) > SUSPICIOUS_OVERLAP_IOU) {
            overlapDancers.add(dancerBoxes[i].dancer);
            overlapDancers.add(dancerBoxes[j].dancer);
          }
        }
      }
    }

    // 检测左右顺序刚刚互换的舞者对
    const crossingDancers = new Set<number>();
    for (let i = 0; i < dancerBoxes.length; i += 1) {
      const a = dancerBoxes[i];
      const prevA = lastPosOfDancer.get(a.dancer);
      if (!prevA || pts - prevA.pts > CROSSING_LOOKBACK_S + 1e-6) continue;
      for (let j = i + 1; j < dancerBoxes.length; j += 1) {
        const b = dancerBoxes[j];
        const prevB = lastPosOfDancer.get(b.dancer);
        if (!prevB || pts - prevB.pts > CROSSING_LOOKBACK_S + 1e-6) continue;
        const prevDiff = prevA.cx - prevB.cx;
        const curDiff = a.cx - b.cx;
        if (
          prevDiff * curDiff < 0 &&
          (Math.abs(prevDiff) >= minSep || Math.abs(curDiff) >= minSep)
        ) {
          crossingDancers.add(a.dancer);
          crossingDancers.add(b.dancer);
        }
      }
    }

    for (const item of dancerBoxes) {
      lastPosOfDancer.set(item.dancer, { pts, cx: item.cx });
    }

    const crossing = crossingDancers.size > 0;
    const missing = missingCount > 0;
    const guessed = guessedCount > 0;
    let score = 0;
    if (missing) score += 0.3 + 2.0 * (missingCount / expectedPeople);
    if (guessed) score += 0.25 + 1.5 * (guessedCount / expectedPeople);
    if (overlap) score += 1.5 * maxIou;
    if (crossing) score += 1.5;

    if (score > 0) {
      suspiciousFrames.push({
        pos,
        pts,
        score,
        missing,
        guessed,
        overlap,
        crossing,
        crossingDancers: Array.from(crossingDancers).sort((a, b) => a - b),
        overlapDancers: Array.from(overlapDancers).sort((a, b) => a - b),
      });
    }
  }

  if (suspiciousFrames.length === 0) return [];
  const sortedChosen = [...chosen].sort((a, b) => a - b);
  const crossesAnchor = (aPts: number, bPts: number): boolean =>
    sortedChosen.some((c) => c > aPts + 1e-6 && c < bPts - 1e-6);

  // 将邻近可疑帧合并为段（不跨过已有锚点；过长的段按 MAX_SUSPICIOUS_WINDOW_S 切块，避免直接跳到段尾贴着已有锚点）
  const segments: SuspiciousSegment[] = [];
  let bucket: FrameSuspiciousness[] = [];
  const flush = () => {
    if (bucket.length === 0) return;
    const from = bucket[0].pts;
    const to = bucket[bucket.length - 1].pts;
    const avgScore = bucket.reduce((sum, item) => sum + item.score, 0) / bucket.length;
    const crossCounts = new Map<number, number>();
    const ovlCounts = new Map<number, number>();
    let hasCrossing = false;
    let hasMissing = false;
    for (const item of bucket) {
      if (item.crossing) {
        hasCrossing = true;
        for (const d of item.crossingDancers) crossCounts.set(d, (crossCounts.get(d) ?? 0) + 1);
      }
      if (item.missing || item.guessed) hasMissing = true;
      for (const d of item.overlapDancers) ovlCounts.set(d, (ovlCounts.get(d) ?? 0) + 1);
    }
    const rankDancers = (counts: Map<number, number>) =>
      Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, 2)
        .map(([d]) => d)
        .sort((a, b) => a - b);
    const dancers = crossCounts.size > 0 ? rankDancers(crossCounts) : rankDancers(ovlCounts);
    segments.push({ from, to, avgScore, hasCrossing, hasMissing, dancers });
    bucket = [];
  };

  for (const frame of suspiciousFrames) {
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1];
      const first = bucket[0];
      if (
        frame.pts - prev.pts > SUSPICIOUS_MERGE_GAP_S + 1e-6 ||
        frame.pts - first.pts > MAX_SUSPICIOUS_WINDOW_S + 1e-6 ||
        crossesAnchor(prev.pts, frame.pts)
      ) {
        flush();
      }
    }
    bucket.push(frame);
  }
  flush();
  return segments;
}

interface CrowdingCandidate {
  /** 事件时刻 */
  from: number;
  /** 人已分开的第一帧 */
  to: number;
  dancers: number[];
  conflict: boolean;
  /** 涉及人数 */
  size: number;
  /** 点名时刻（分开后约 0.5 秒、可点） */
  time: number;
}

/**
 * 挤成一团之后补点名的候选（设计稿 1.5）：三人及以上并框（video.mergeEvents）、或第一遍出现同号矛盾的事件，
 * 取事件后人已分开（事件附近的框互不重叠；矛盾事件看整帧可点）的第一帧之后约 0.5 秒的可点时刻；
 * 那一刻不能点（被换掉过、离已有点名太近）时退到之后 15 秒内的 5 秒网格可点时刻。
 */
function crowdingCandidates(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[],
  gridPool: CandidateInfo[],
  minGapS: number,
  conflictEvents: ReadonlyArray<{ time: number; dancers?: number[] }>,
): CrowdingCandidate[] {
  if (!hasFullFrameData(video)) return [];
  const labelOf = new Map<number, number>();
  for (const label of labels) labelOf.set(label.pos * 65536 + label.det, label.dancer);
  const events: Array<{ time: number; pos: number; dancers: number[]; conflict: boolean; size: number; near: { cx: number; cy: number; h: number } | null }> = [];
  for (const e of video.mergeEvents ?? []) {
    if (e.tracks.length < CROWDING_MIN_PEOPLE) continue;
    const dancers = new Set<number>();
    for (const g of e.dets) {
      if (g < 0) continue;
      const d = labelOf.get(video.detPos[g] * 65536 + video.detRawIndex[g]);
      if (d !== undefined) dancers.add(d);
    }
    events.push({ time: e.time, pos: e.pos, dancers: Array.from(dancers).sort((a, b) => a - b), conflict: false, size: e.tracks.length,
      near: { cx: e.cx, cy: e.cy, h: Math.max(e.h, video.medianHeight || 1) } });
  }
  for (const e of conflictEvents) {
    if (!Number.isFinite(e.time)) continue;
    let pos = 0;
    while (pos < video.frameCount && video.pts[pos] < e.time - 1e-6) pos += 1;
    const dancers = Array.isArray(e.dancers) ? [...e.dancers].sort((a, b) => a - b) : [];
    events.push({ time: e.time, pos, dancers, conflict: true, size: Math.max(2, dancers.length), near: null });
  }
  const usable = (time: number) =>
    !rejected.some((other) => Math.abs(other - time) < 1e-6) && !chosen.some((other) => Math.abs(other - time) < minGapS - 1e-9);
  const out: CrowdingCandidate[] = [];
  for (const e of events) {
    // 人已分开的第一帧
    let sep = -1;
    for (let pos = e.pos; pos < video.frameCount && video.pts[pos] - e.time <= CROWDING_SEPARATE_SEARCH_S + 1e-6; pos += 1) {
      const boxes = boxesAtPos(video, pos);
      if (e.near) {
        const { cx, cy, h } = e.near;
        const local = boxes.filter((b) => Math.hypot((b[0] + b[2]) / 2 - cx, (b[1] + b[3]) / 2 - cy) <= 1.5 * h);
        if (local.length >= e.size && apart(local)) { sep = pos; break; }
      } else if (assessBoxes(boxes, expectedPeople).clickable) {
        sep = pos;
        break;
      }
    }
    if (sep < 0) continue;
    const to = video.pts[sep];
    // 这次挤在一起之后已经有点名（分开后 15 秒内），算照顾到了
    if (chosen.some((c) => c >= e.time - 1e-6 && c <= to + AFTER_SEGMENT_SEARCH_S + 1e-6)) continue;
    let time: number | null = null;
    for (let pos = sep; pos < video.frameCount && video.pts[pos] - to <= 3 + 1e-6; pos += 1) {
      if (video.pts[pos] < to + CROWDING_SETTLE_S - 1e-6) continue;
      if (!assessBoxes(boxesAtPos(video, pos), expectedPeople).clickable) continue;
      if (!usable(video.pts[pos])) continue;
      time = video.pts[pos];
      break;
    }
    if (time === null) {
      const grid = gridPool
        .filter((c) => c.time >= to - 1e-6 && c.time <= to + AFTER_SEGMENT_SEARCH_S + 1e-6)
        .sort((a, b) => a.time - b.time)[0];
      if (grid) time = grid.time;
    }
    if (time === null) continue;
    out.push({ from: e.time, to, dancers: e.dancers, conflict: e.conflict, size: e.size, time });
  }
  return out;
}

interface CandidateInfo {
  time: number;
  pos: number;
  check: Clickability;
  missing: number;
}

function compareTuples(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * 逐次挑点名时刻，返回 `{ time, reason } | null`（设计稿 2.1）：
 * - 第一次点名：按画面可点门槛（框数 = 人数、无纵队、重叠小、时间早）选最清楚的时刻，reason = `{ kind: "first" }`。
 * - 第 2 次起：用已有点名的认人结果按帧算可疑度（缺号 / 排除法猜号 / 重叠 / 刚交叉），
 *   找离已有点名远且可疑最密的一段，挑**该段结束后最近的可点时刻**；
 *   没有可疑段时挑离已有点名最远的可点时刻（`gap`）。
 * - 画面有伴舞导致整段都没有“框数 = 人数”的严格可点帧时，退回到缺号最少、框数最接近的候选，避免挑到纵队。
 */
export function pickNextAnchorChoice(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[] | null,
  options?: PickNextAnchorOptions,
): AnchorChoice | null {
  const minGapS = options?.minGapS ?? ANCHOR_CHOICE_MIN_GAP_S;
  const labelledByPos = new Map<number, Set<number>>();
  for (const label of labels ?? []) {
    if (label.dancer < 1 || label.dancer > expectedPeople) continue;
    let dancers = labelledByPos.get(label.pos);
    if (!dancers) labelledByPos.set(label.pos, (dancers = new Set()));
    dancers.add(label.dancer);
  }

  const candidates: CandidateInfo[] = [];
  for (const time of anchorCandidateTimes(video)) {
    if (rejected.some((other) => Math.abs(other - time) < 1e-6)) continue;
    if (chosen.some((other) => Math.abs(other - time) < minGapS - 1e-9)) continue;
    const at = anchorBoxesAt(video, time);
    if (!at || at.boxes.length === 0) continue;
    const check = assessBoxes(at.boxes.map((b) => b.bbox), expectedPeople);
    const missing = labels ? Math.max(0, expectedPeople - (labelledByPos.get(at.pos)?.size ?? 0)) : 0;
    candidates.push({ time, pos: at.pos, check, missing });
  }
  // 网格上没有能点的时刻了也还要看「挤成一团之后」的候选（它不在网格上），所以有认人结果时不在这里提前返回。
  if (candidates.length === 0 && (chosen.length === 0 || !labels)) return null;

  const clickable = candidates.filter((c) => c.check.clickable);
  const pool = clickable.length > 0 ? clickable : candidates;

  // 1) 第一次点名（尚未有任何锚点）：仍挑最清楚、不重叠的时刻
  if (chosen.length === 0) {
    let best: { cand: CandidateInfo; key: number[] } | null = null;
    for (const cand of candidates) {
      // 有伴舞且已知 labels 时避免挑到缺号纵队；未知 labels 时按冻结规则（|框数-K|、中心重叠、最大 IoU、时间）
      const key = [
        labels ? cand.missing : 0,
        cand.check.countDiff,
        cand.check.insideCount,
        cand.check.maxIou,
        cand.time,
      ];
      if (!best || compareTuples(key, best.key) < 0) best = { cand, key };
    }
    return best ? { time: best.cand.time, reason: { kind: "first" } } : null;
  }

  const minDistToChosen = (t: number): number => {
    let best = Infinity;
    for (const c of chosen) best = Math.min(best, Math.abs(t - c));
    return best;
  };

  // 若池子是降级候选（整段存在伴舞，无严格可点帧），优先保证不挑到缺号纵队帧
  const effectivePool = clickable.length > 0
    ? pool
    : (() => {
      const minMissing = Math.min(...pool.map((c) => c.missing));
      return pool.filter((c) => c.missing === minMissing);
    })();

  // 2) 第 2 次起：有认人结果且有完整帧数据时，按可疑度挑“最需要确认的段结束后最近的可点时刻”
  if (labels && hasFullFrameData(video)) {
    const sortedChosenForSeg = [...chosen].sort((a, b) => a - b);
    const segments = buildSuspiciousSegments(video, expectedPeople, chosen, labels, options?.guessedByPos);
    let bestPick: { cand: CandidateInfo; seg: SuspiciousSegment; priority: number } | null = null;
    for (const seg of segments) {
      // 若段尾之后紧接着已经有一次点名（在搜索窗内），说明该可疑段已经被那次点名确认过，不再重复触发
      const alreadyAnchoredAfter = sortedChosenForSeg.some(
        (c) => c >= seg.to - 1e-6 && c <= seg.to + AFTER_SEGMENT_SEARCH_S + 1e-6,
      );
      if (alreadyAnchoredAfter) continue;
      // 优先挑段结束后最近的可点时刻（且不跨过已有锚点）；若段尾接近片尾或被挡住，则退回段内离已有锚点最远的可点时刻
      const after = effectivePool
        .filter((c) =>
          c.time >= seg.to - 1.0 - 1e-6 &&
          c.time <= seg.to + AFTER_SEGMENT_SEARCH_S + 1e-6 &&
          !sortedChosenForSeg.some((a) => a > seg.to + 1e-6 && a < c.time - 1e-6),
        )
        .sort((a, b) => a.time - b.time || a.check.maxIou - b.check.maxIou);
      let chosenCand: CandidateInfo | undefined = after[0];
      if (!chosenCand) {
        const inside = effectivePool
          .filter((c) => c.time >= seg.from - 1e-6 && c.time <= seg.to + 1e-6)
          .sort((a, b) => minDistToChosen(b.time) - minDistToChosen(a.time) || a.check.maxIou - b.check.maxIou);
        chosenCand = inside[0];
      }
      if (!chosenCand) continue;
      const dist = minDistToChosen(chosenCand.time);
      const priority = dist * (0.6 + 0.5 * Math.min(seg.avgScore, 3.0));
      if (
        !bestPick ||
        priority > bestPick.priority + 1e-6 ||
        (Math.abs(priority - bestPick.priority) <= 1e-6 && chosenCand.check.maxIou < bestPick.cand.check.maxIou)
      ) {
        bestPick = { cand: chosenCand, seg, priority };
      }
    }
    // 挤成一团 / 同号矛盾之后（2026-11-30）：涉及人数越多、离已有点名越远越先挑，和上面的可疑段一起排
    let bestCrowd: { cand: CrowdingCandidate; priority: number } | null = null;
    for (const cand of crowdingCandidates(video, expectedPeople, chosen, rejected, labels, effectivePool, minGapS, options?.conflictEvents ?? [])) {
      const score = Math.min(3, 0.75 * cand.size + (cand.conflict ? 0.5 : 0));
      const priority = minDistToChosen(cand.time) * (0.6 + 0.5 * score);
      if (!bestCrowd || priority > bestCrowd.priority + 1e-6) bestCrowd = { cand, priority };
    }
    if (bestCrowd && (!bestPick || bestCrowd.priority > bestPick.priority + 1e-6)) {
      const { cand } = bestCrowd;
      return {
        time: cand.time,
        reason: {
          kind: "after-crowding", from: round1(cand.from), to: round1(Math.max(cand.to, cand.from)),
          ...(cand.dancers.length ? { dancers: cand.dancers } : {}),
          ...(cand.conflict ? { conflict: true as const } : {}),
        },
      };
    }
    if (bestPick) {
      const { cand, seg } = bestPick;
      const from = round1(seg.from);
      const to = round1(Math.max(seg.to, seg.from));
      const reason: AnchorReason = seg.hasCrossing
        ? { kind: "after-crossing", from, to, dancers: seg.dancers }
        : seg.hasMissing
          ? { kind: "after-missing", from, to }
          : { kind: "after-crossing", from, to, dancers: seg.dancers };
      return { time: cand.time, reason };
    }
  }

  // 3) 没有可疑段（或无 labels / 轻量 stub）：挑离已有点名最远的可点时刻
  const sortedChosen = [...chosen].sort((a, b) => a - b);
  const startPts = hasFullFrameData(video) ? video.pts[0] : Math.min(...candidates.map((c) => c.time), sortedChosen[0]);
  const endPts = hasFullFrameData(video)
    ? video.pts[video.frameCount - 1]
    : Math.max(...candidates.map((c) => c.time), sortedChosen[sortedChosen.length - 1]);

  let bestGap: CandidateInfo | null = null;
  let bestDist = -1;
  for (const cand of effectivePool) {
    const dist = minDistToChosen(cand.time);
    if (
      dist > bestDist + 1e-6 ||
      (Math.abs(dist - bestDist) <= 1e-6 && bestGap && (
        cand.check.countDiff < bestGap.check.countDiff ||
        (cand.check.countDiff === bestGap.check.countDiff && cand.check.maxIou < bestGap.check.maxIou) ||
        (cand.check.countDiff === bestGap.check.countDiff && cand.check.maxIou === bestGap.check.maxIou && cand.time < bestGap.time)
      ))
    ) {
      bestGap = cand;
      bestDist = dist;
    }
  }
  if (!bestGap) return null;
  let from = startPts;
  let to = endPts;
  for (const c of sortedChosen) {
    if (c < bestGap.time) from = c;
    else if (c > bestGap.time) {
      to = c;
      break;
    }
  }
  return { time: bestGap.time, reason: { kind: "gap", from: round1(from), to: round1(to) } };
}

/**
 * 一次挑好一批点名时刻（主人 2026-11-30 拍板：开头一次挑好几个时刻连续点，点完统一推断，不够再补一轮）。
 * 这时还没有认人结果，只看检测框：人挤在一起 / 互相挡住 / 框数不对的连续一段，算一段"容易认错"的地方，
 * 挑这一段结束后最近的可点时刻（大家分得开）；段越长、离已挑的越远越先挑。不够就挑离已挑最远的时刻。
 * 第一个照旧是全片最清楚的时刻（reason first）。返回按挑选顺序。
 */
export function pickAnchorBatch(
  video: IdentityVideo,
  expectedPeople: number,
  count: number,
  chosen: number[] = [],
  rejected: number[] = [],
  minGapS = ANCHOR_CHOICE_MIN_GAP_S,
): AnchorChoice[] {
  const picked: AnchorChoice[] = [];
  const taken = [...chosen];
  const next = (): AnchorChoice | null => {
    if (taken.length === 0 || !hasFullFrameData(video)) return pickNextAnchorChoice(video, expectedPeople, taken, rejected, null, { minGapS });
    // 挤在一起的连续段（间隔不超过 1 秒的合成一段）
    const runs: Array<{ from: number; to: number }> = [];
    for (let pos = 0; pos < video.frameCount; pos += 1) {
      const boxes = boxesAtPos(video, pos);
      if (boxes.length === 0) continue;
      const check = assessBoxes(boxes, expectedPeople);
      const crowded = check.boxCount !== expectedPeople || check.maxIou > 0.15 || check.insideCount > 0;
      if (!crowded) continue;
      const pts = video.pts[pos];
      const last = runs[runs.length - 1];
      if (last && pts - last.to <= 1.0 + 1e-6) last.to = pts;
      else runs.push({ from: pts, to: pts });
    }
    const candidates = anchorCandidateTimes(video).filter((time) =>
      !rejected.some((other) => Math.abs(other - time) < 1e-6) &&
      !taken.some((other) => Math.abs(other - time) < minGapS - 1e-9)).flatMap((time) => {
      const at = anchorBoxesAt(video, time);
      return at && at.boxes.length > 0 && assessBoxes(at.boxes.map((b) => b.bbox), expectedPeople).clickable ? [time] : [];
    });
    const distTo = (time: number) => taken.reduce((best, other) => Math.min(best, Math.abs(time - other)), Infinity);
    let best: { time: number; run: { from: number; to: number }; priority: number } | null = null;
    for (const run of runs) {
      const duration = run.to - run.from;
      if (duration < 0.5) continue;
      // 这一段之后紧接着已经挑了一个，就算照顾到了。
      if (taken.some((other) => other >= run.to - 1e-6 && other <= run.to + AFTER_SEGMENT_SEARCH_S + 1e-6)) continue;
      const after = candidates.filter((time) => time >= run.to - 1e-6 && time <= run.to + AFTER_SEGMENT_SEARCH_S + 1e-6).sort((p, q) => p - q)[0];
      if (after === undefined) continue;
      const priority = Math.min(distTo(after), 60) * (0.5 + Math.min(duration, 5) / 5);
      if (!best || priority > best.priority + 1e-6) best = { time: after, run, priority };
    }
    if (best) return { time: best.time, reason: { kind: "after-crowding", from: round1(best.run.from), to: round1(best.run.to) } };
    return pickNextAnchorChoice(video, expectedPeople, taken, rejected, null, { minGapS });
  };
  while (picked.length < count) {
    const choice = next();
    if (!choice) break;
    picked.push(choice);
    taken.push(choice.time);
  }
  return picked;
}

/**
 * 兼容重载：
 * - 传 `{ withReason: true }` 时返回 `AnchorChoice | null`（等同 `pickNextAnchorChoice`）；
 * - 沿用旧 5 参签名时返回 `number | null`（供尚未改动 `useAutoFormationAnalysis.ts` 时通过类型检查）。
 */
export function pickNextAnchorTime(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[] | null,
  options: PickNextAnchorOptions & { withReason: true },
): AnchorChoice | null;
export function pickNextAnchorTime(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[] | null,
  options?: PickNextAnchorOptions & { withReason?: false },
): number | null;
export function pickNextAnchorTime(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[] | null,
  options?: PickNextAnchorOptions,
): AnchorChoice | number | null {
  const choice = pickNextAnchorChoice(video, expectedPeople, chosen, rejected, labels, options);
  if (!choice) return null;
  return options?.withReason ? choice : choice.time;
}

/** 旧签名显式别名（只返回时刻 number | null）。 */
export function pickNextAnchorTimeLegacy(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[] | null,
): number | null {
  return pickNextAnchorTime(video, expectedPeople, chosen, rejected, labels);
}

/** 一个点会在识别时被丢掉的原因；dancer 是点在同一个人身上的另一个编号（从 1 起）。 */
export type ClickProblem = { kind: "no-person" } | { kind: "overlap" } | { kind: "same-person"; dancer: number };

/**
 * 点名时每个点有没有问题（按编号排列，没问题为 null）。规则和识别用的 labelAnchor 一致：
 * 一个点必须正好落在一个人框里，而且这个框不能同时被另一个编号点中；否则这次点击在识别时会被丢掉。
 * 坐标都是归一化的。
 */
export function clickProblems(
  boxes: Array<{ x1: number; y1: number; x2: number; y2: number }>,
  points: Array<{ x: number; y: number } | null | undefined>,
): Array<ClickProblem | null> {
  const hits = points.map((point) => point
    ? boxes.flatMap((box, index) => box.x1 <= point.x && point.x <= box.x2 && box.y1 <= point.y && point.y <= box.y2 ? [index] : [])
    : null);
  return hits.map((hit, index) => {
    if (!hit) return null;
    if (hit.length === 0) return { kind: "no-person" };
    if (hit.length > 1) return { kind: "overlap" };
    const other = hits.findIndex((item, at) => at !== index && item?.length === 1 && item[0] === hit[0]);
    return other >= 0 ? { kind: "same-person", dancer: other + 1 } : null;
  });
}

/**
 * 选了一个编号再点一个「已经有别的编号」的人：两个人对调编号，而不是让两个编号挤在同一个人身上。
 * 返回要对调的那个编号（从 1 起）；不是这种情形（点在空处、点在重叠处、那个人还没有编号、
 * 当前编号自己还没有点过所以没有位置可换）时返回 null，照旧只改当前编号。
 */
export function swapPartnerFor(
  boxes: Array<{ x1: number; y1: number; x2: number; y2: number }>,
  points: Array<{ x: number; y: number } | null | undefined>,
  activeDancer: number,
  tapped: { x: number; y: number },
): number | null {
  if (!points[activeDancer - 1]) return null;
  const inside = (point: { x: number; y: number }) => boxes.flatMap((box, index) =>
    box.x1 <= point.x && point.x <= box.x2 && box.y1 <= point.y && point.y <= box.y2 ? [index] : []);
  const hit = inside(tapped);
  if (hit.length !== 1) return null;
  const owner = points.findIndex((point, index) => {
    if (index === activeDancer - 1 || !point) return false;
    const own = inside(point);
    return own.length === 1 && own[0] === hit[0];
  });
  return owner >= 0 ? owner + 1 : null;
}

/**
 * 第一次点名自动编号：编号只是角色代号（不用对应真人），所以画面里正好有 K 个人框时，
 * 按从左到右（并排时从后到前）给 1…K 号，每个点放在只属于这个人的框里。
 * 人框数不等于 K、或有人框被别的框完全盖住找不到专属的点时返回 null，让用户自己点。
 */
export function tooCrowdedToPrefill(frames: ReadonlyArray<{ detections: readonly unknown[] }>, expectedPeople: number) {
  return frames.filter(frame=>frame.detections.length > expectedPeople).length > frames.length * 0.15;
}

export function autoNumberBoxes(
  boxes: Array<{ x1: number; y1: number; x2: number; y2: number }>,
  expectedPeople: number,
  frames: ReadonlyArray<{ detections: readonly unknown[] }> = [],
): Array<{ x: number; y: number }> | null {
  if (tooCrowdedToPrefill(frames, expectedPeople)) return null;
  if (expectedPeople < 1 || boxes.length !== expectedPeople) return null;
  const order = [...boxes].sort((a, b) => (a.x1 + a.x2) - (b.x1 + b.x2) || a.y2 - b.y2);
  // 先试身体中间，再试偏上、偏下、偏左右：挑第一个只落在这一个框里的点。
  const tries: Array<[number, number]> = [[0.5, 0.45], [0.5, 0.3], [0.5, 0.6], [0.3, 0.45], [0.7, 0.45], [0.5, 0.15], [0.5, 0.8], [0.2, 0.3], [0.8, 0.3]];
  const points: Array<{ x: number; y: number }> = [];
  for (const box of order) {
    const point = tries.map(([fx, fy]) => ({ x: box.x1 + fx * (box.x2 - box.x1), y: box.y1 + fy * (box.y2 - box.y1) }))
      .find((candidate) => hitBoxes(candidate,boxes).length === 1);
    if (!point) return null;
    points.push(point);
  }
  return points;
}

/** 逐帧编号的覆盖：每帧有编号的人数（最多 K）之和 ÷（K × 帧数）。 */
export function labelCoverage(labels: Array<{ pos: number; dancer: number }>, frameCount: number, expectedPeople: number): number {
  if (frameCount <= 0 || expectedPeople <= 0) return 0;
  const perFrame = new Map<number, Set<number>>();
  for (const label of labels) {
    let set = perFrame.get(label.pos);
    if (!set) perFrame.set(label.pos, (set = new Set()));
    set.add(label.dancer);
  }
  let total = 0;
  for (const set of perFrame.values()) total += Math.min(set.size, expectedPeople);
  return total / (expectedPeople * frameCount);
}

/** 片头或片尾连续无锚空窗超过这么多秒（且该区段存在可点画面）时，即使覆盖率达 85% 也建议再补点。 */
export const EXTRA_NAMING_EDGE_GAP_S = 40;

export interface ExtraNamingDecision {
  suggest: boolean;
  reason: "coverage" | "conflict" | "edge-gap" | null;
  unanchoredHeadS: number;
  unanchoredTailS: number;
  unresolvedConflicts: number;
}

/**
 * 决定一轮点名后是否建议用户再补点（2026-12-15 派活单 A）：
 * 不再只看 85% 覆盖率——满足以下任一条即建议补点（调用方负责不超 MAX_ANCHORS）：
 * 1. coverage < minCoverage（默认 0.85）；
 * 2. 存在尚未被后续 15 秒内锚点确认过的同号矛盾事件（conflictEvents）；
 * 3. 片头或片尾连续无锚空窗超过 edgeGapS（默认 40 秒）且该空窗内存在可点帧（非黑屏/离画）。
 */
export function shouldSuggestExtraNaming(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  coverage: number,
  options?: {
    minCoverage?: number;
    conflictEvents?: ReadonlyArray<{ time: number }>;
    edgeGapS?: number;
    rejected?: number[];
    minGapS?: number;
  },
): ExtraNamingDecision {
  const minCoverage = options?.minCoverage ?? 0.85;
  const edgeGapS = options?.edgeGapS ?? EXTRA_NAMING_EDGE_GAP_S;
  const minGapS = options?.minGapS ?? ANCHOR_CHOICE_MIN_GAP_S;
  const rejected = options?.rejected ?? [];
  const conflicts = options?.conflictEvents ?? [];

  const sortedChosen = [...chosen].sort((a, b) => a - b);
  const startPts = video.frameCount > 0 ? video.pts[0] : 0;
  const endPts = video.frameCount > 0 ? video.pts[video.frameCount - 1] : 0;
  const unanchoredHeadS = sortedChosen.length > 0 ? Math.max(0, sortedChosen[0] - startPts) : Math.max(0, endPts - startPts);
  const unanchoredTailS = sortedChosen.length > 0 ? Math.max(0, endPts - sortedChosen[sortedChosen.length - 1]) : 0;

  let unresolvedConflicts = 0;
  for (const event of conflicts) {
    const covered = sortedChosen.some(
      (c) => c >= event.time - 1e-6 && c <= event.time + AFTER_SEGMENT_SEARCH_S + 1e-6,
    );
    if (!covered) unresolvedConflicts += 1;
  }

  if (coverage < minCoverage) {
    return { suggest: true, reason: "coverage", unanchoredHeadS, unanchoredTailS, unresolvedConflicts };
  }
  if (unresolvedConflicts > 0) {
    return { suggest: true, reason: "conflict", unanchoredHeadS, unanchoredTailS, unresolvedConflicts };
  }
  if (sortedChosen.length > 0 && hasFullFrameData(video) && (unanchoredHeadS > edgeGapS + 1e-6 || unanchoredTailS > edgeGapS + 1e-6)) {
    const first = sortedChosen[0];
    const last = sortedChosen[sortedChosen.length - 1];
    const hasClickableInEdge = anchorCandidateTimes(video).some((time) => {
      const inHead = unanchoredHeadS > edgeGapS + 1e-6 && time <= first - minGapS + 1e-9;
      const inTail = unanchoredTailS > edgeGapS + 1e-6 && time >= last + minGapS - 1e-9;
      if (!inHead && !inTail) return false;
      if (rejected.some((other) => Math.abs(other - time) < 1e-6)) return false;
      const at = anchorBoxesAt(video, time);
      return Boolean(at && at.boxes.length > 0 && assessBoxes(at.boxes.map((b) => b.bbox), expectedPeople).clickable);
    });
    if (hasClickableInEdge) {
      return { suggest: true, reason: "edge-gap", unanchoredHeadS, unanchoredTailS, unresolvedConflicts };
    }
  }
  return { suggest: false, reason: null, unanchoredHeadS, unanchoredTailS, unresolvedConflicts };
}
