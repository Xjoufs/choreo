/**
 * 离线重放指标计算（纯函数）。
 * 用于量化第 4–5 步（切队形、站位、归整）在真实 .dance 样本上的改前 / 改后表现。
 */
import { IDENTITY_MIN_DETECTION_SCORE } from "../../src/cv/identityFrames";
import { referenceHeights } from "../../src/cv/holdSegmentation";
import type { Formation, FormationDancer, FormationReviewReason } from "../../src/types/formation";
import type { AutoFormationAnalysisRun, AutoFormationSegment, NativePoseFrameDetection } from "../../src/types/nativePose";
import { median, round2, round3 } from "../../src/utils/collections";

export type HoldSource = NonNullable<AutoFormationSegment["holdSource"]>;

export interface ReplaySegmentSummary {
  segmentId: string;
  linkedFormationId: string;
  startTime: number;
  endTime: number;
  representativeTime: number;
  holdSource: HoldSource;
  shape?: Formation["shape"];
  shapeRows?: number[];
  /** 命中的标准队形模板（2026-11-30）。 */
  templateId?: string;
  name?: string;
  needsReview: boolean;
  reviewReasons?: FormationReviewReason[];
  sourceFrameTimestamps: number[];
  positionFrameTimestamps?: number[];
  dancers: FormationDancer[];
}

export interface ReplayMetrics {
  formationCount: number;
  holdSourceCounts: { core: number; loose: number; stack: number; motion?: number; pose?: number; shape?: number };
  /** 主体覆盖率（片长 ≥ 190 秒时看 15–190 秒，否则看全片）。 */
  coverage: number;
  /** 全片帧覆盖率。 */
  overallCoverage: number;
  /** 相邻段间隔 ≤ 0.25 秒的个数。 */
  tightGaps: number;
  totalGaps: number;
  /** 代表时刻 ±0.5 秒窗口平均脚速 > 全片中位数的段数与比例。 */
  fastRepresentativeCount: number;
  fastRepresentativeRatio: number;
  medianAllFrameWindowSpeedPx: number;
  medianRepresentativeWindowSpeedPx: number;
  /** 站位所用帧的脚点与代表帧脚点的像素差。 */
  positionDrift: {
    meanSegmentPx: number;
    maxSegmentMeanPx: number;
    maxDancerPx: number;
  };
  /** 相邻段舞台均距 < 6.5 且单人最大 < 10 的对数。 */
  duplicateNeighbours: number;
  /** 只有 1 个框、且前后 2 秒没有至少 2 人沿中线露面的纵队段数。 */
  fakeStacks: number;
  /** 形状归整前后单人最大位移、自由队形占比。 */
  regularizeShift: {
    maxDancerShift: number;
    meanMaxShift: number;
    freeCount: number;
    freeRatio: number;
  };
  /** 代表时刻姿态健康度（非纵队代表帧全员中位 postureRatio ≥ 0.80 的占比）。 */
  representativePostureHealth: {
    healthyCount: number;
    totalCount: number;
    ratio: number;
  };
  /**
   * 代表时刻落在换位过程里的段数（2026-12-01，ITZY 第 0 步）：代表时刻离段首尾 < 0.5 秒（只在采样间隔 < 0.5 秒时检查），
   * 或代表时刻前 0.5 秒与后 0.5 秒的中位脚点之间有两人明确互换左右（各自相差 > ORDER_MARGIN 个人高）。纵队段不查左右。
   */
  repInTransition?: {
    count: number;
    times: number[];
  };
}

/** 人眼真值（.workflow/itzy-review/itzy-holds-truth.json 的格式）。 */
export interface HoldTruth {
  toleranceSeconds?: number;
  holds: Array<{
    id: string;
    start: number;
    end: number;
    order: string | null;
    confidence: "high" | "medium";
    section?: string;
  }>;
  duplicatePairs?: Array<{ id: string; times: number[] }>;
}

export interface TruthMetrics {
  /** 高把握站定时段里，有队形代表时刻落入（±容差）的比例。 */
  holdRecall: { hit: number; total: number; ratio: number; missed: string[] };
  /** 同上，只看改前漏切的 C 节时段。 */
  missedHoldRecall: { hit: number; total: number; ratio: number; missed: string[] };
  /** 代表时刻不落在任何人眼站定时段（±容差）里的队形数。 */
  spuriousHolds: { count: number; times: number[] };
  /** 代表时刻 ±0.5 秒中位脚点的左右顺序与真值一致的比例（只比两边都有的编号）。 */
  orderMatch: { matched: number; total: number; ratio: number; mismatches: Array<{ time: number; got: string; want: string }> };
  /** 已知重复对是否落进同一个队形段。 */
  duplicatePairsMerged: { merged: number; total: number; unmerged: string[] };
}

export interface ReplayReport {
  inputPath: string;
  expectedPeople: number;
  sampleFps: number;
  frameCount: number;
  durationSeconds: number;
  segments: ReplaySegmentSummary[];
  metrics: ReplayMetrics;
  /** 传了 --truth 时的人眼真值指标。 */
  truthMetrics?: TruthMetrics;
}

export interface ComputeMetricsInput {
  frames: NativePoseFrameDetection[];
  rawRun: AutoFormationAnalysisRun;
  regularizedRun: AutoFormationAnalysisRun;
  holdSources: Map<string, HoldSource>;
}

const TIGHT_GAP_SECONDS = 0.25;
const WINDOW_HALF_SECONDS = 0.5;
const DUPLICATE_STAGE_MEAN_LIMIT = 6.5;
const DUPLICATE_STAGE_MAX_LIMIT = 10;
const HEALTHY_POSTURE_RATIO = 0.8;
/** 单框纵队核验窗口（秒）、沿中线距离上限（按人高）与最少露面隐藏舞者数（与 holdSegmentation.ts 一致）。 */
const STACK_EMERGE_WINDOW_SECONDS = 2;
const STACK_EMERGE_LINE_DISTANCE = 0.6;
const STACK_EMERGE_MIN_DANCERS = 2;
/** repInTransition：代表时刻离段首尾的最小距离、左右顺序比较的半窗（秒）与明确互换左右的门槛（人高，同 holdSegmentation ORDER_MARGIN）。 */
const REP_EDGE_SECONDS = 0.5;
const REP_ORDER_HALF_WINDOW = 0.5;
const REP_ORDER_MARGIN = 0.15;

function sampleStepOf(sorted: NativePoseFrameDetection[]): number {
  const steps: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const dt = sorted[i].timestamp - sorted[i - 1].timestamp;
    if (dt > 0) steps.push(dt);
  }
  return steps.length > 0 ? median(steps) : 1;
}

function nearestFrame(sorted: NativePoseFrameDetection[], timestamp: number): NativePoseFrameDetection | undefined {
  let best: NativePoseFrameDetection | undefined;
  let bestDiff = Infinity;
  for (const frame of sorted) {
    const diff = Math.abs(frame.timestamp - timestamp);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = frame;
    }
  }
  return best;
}

/**
 * 为每一帧计算 ±0.5 秒窗口的平均帧间脚点像素位移（统一折算到 1 个典型采样步长 px/帧）。
 * 全片中位数按同一份输入 frames 固定计算（R-14）。
 */
export function computeFrameWindowSpeedsPx(sorted: NativePoseFrameDetection[]): Map<number, number> {
  const step = sampleStepOf(sorted);
  const pairSpeeds: Array<{ mid: number; speed: number }> = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const dt = curr.timestamp - prev.timestamp;
    if (!(dt > 0)) continue;
    const dists: number[] = [];
    for (const person of curr.persons) {
      if (person.targetDancerId === undefined) continue;
      const before = prev.persons.find((item) => item.targetDancerId === person.targetDancerId);
      if (!before) continue;
      const dist = Math.hypot(person.footPoint.x - before.footPoint.x, person.footPoint.y - before.footPoint.y);
      dists.push(dist * (step / dt));
    }
    if (dists.length > 0) {
      pairSpeeds.push({
        mid: (prev.timestamp + curr.timestamp) / 2,
        speed: dists.reduce((sum, v) => sum + v, 0) / dists.length,
      });
    }
  }

  const out = new Map<number, number>();
  const halfWindow = step >= 0.5 ? step * 1.05 : WINDOW_HALF_SECONDS;
  for (const frame of sorted) {
    const inWin = pairSpeeds.filter((item) => Math.abs(item.mid - frame.timestamp) <= halfWindow + 1e-6);
    if (inWin.length > 0) {
      out.set(frame.timestamp, inWin.reduce((sum, item) => sum + item.speed, 0) / inWin.length);
    }
  }
  return out;
}

/** 估计一帧里的有效人框数量（用于判断单框假纵队）。 */
function frameBoxCount(frame: NativePoseFrameDetection): number {
  const strongCandidates = (frame.detectionCandidates ?? []).filter(
    (candidate) => candidate.bbox && candidate.confidence >= IDENTITY_MIN_DETECTION_SCORE,
  );
  if (strongCandidates.length > 0) return strongCandidates.length;
  return frame.persons.filter((person) => person.targetDancerId !== undefined).length;
}

/** 时间窗 [t0, t1] 里每位舞者的中位脚点 x（按中位参考人高归一）；样本 < minSamples 的人不算。 */
export function medianFootXInWindow(
  sorted: NativePoseFrameDetection[],
  tall: ReturnType<typeof referenceHeights>,
  t0: number,
  t1: number,
  minSamples = 2,
): Map<number, number> {
  const xs = new Map<number, number[]>();
  const hs: number[] = [];
  for (const frame of sorted) {
    if (frame.timestamp < t0 - 1e-6 || frame.timestamp > t1 + 1e-6) continue;
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      xs.set(person.targetDancerId, [...(xs.get(person.targetDancerId) ?? []), person.footPoint.x]);
      const h = tall.get(frame)?.get(person.targetDancerId) ?? person.bbox.y2 - person.bbox.y1;
      if (h > 0) hs.push(h);
    }
  }
  const out = new Map<number, number>();
  const height = hs.length > 0 ? median(hs) : 0;
  if (!(height > 0)) return out;
  for (const [id, list] of xs) {
    if (list.length >= minSamples) out.set(id, median(list) / height);
  }
  return out;
}

function hasClearSideSwap(a: Map<number, number>, b: Map<number, number>, margin: number): boolean {
  const ids = [...a.keys()].filter((id) => b.has(id));
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const da = a.get(ids[i])! - a.get(ids[j])!;
      const db = b.get(ids[i])! - b.get(ids[j])!;
      if (Math.abs(da) > margin && Math.abs(db) > margin && da * db < 0) return true;
    }
  }
  return false;
}

function orderKeyOf(positions: Map<number, number>): string {
  return [...positions].sort((x, y) => x[1] - y[1]).map(([id]) => String(id)).join("");
}

/** 代表时刻落在换位过程里的段（见 ReplayMetrics.repInTransition）。 */
export function representativesInTransition(
  sortedFrames: NativePoseFrameDetection[],
  segments: ReadonlyArray<Pick<AutoFormationSegment, "startTime" | "endTime" | "representativeTime" | "stacked" | "holdSource">>,
): number[] {
  const tall = referenceHeights(sortedFrames);
  const step = sampleStepOf(sortedFrames);
  const out: number[] = [];
  for (const seg of segments) {
    const t = seg.representativeTime;
    const nearEdge = step < 0.5 &&
      (t - seg.startTime < REP_EDGE_SECONDS - 1e-6 || seg.endTime - t < REP_EDGE_SECONDS - 1e-6);
    let swapped = false;
    if (!seg.stacked && seg.holdSource !== "stack") {
      const minSamples = step < 0.5 ? 2 : 1;
      const before = medianFootXInWindow(sortedFrames, tall, t - REP_ORDER_HALF_WINDOW, t, minSamples);
      const after = medianFootXInWindow(sortedFrames, tall, t, t + REP_ORDER_HALF_WINDOW, minSamples);
      swapped = hasClearSideSwap(before, after, REP_ORDER_MARGIN);
    }
    if (nearEdge || swapped) out.push(round2(t));
  }
  return out;
}

/** 按人眼真值算 holdRecall / spuriousHolds / orderMatch / 重复对合并（2026-12-01，ITZY 第 0 步）。 */
export function computeTruthMetrics(
  frames: NativePoseFrameDetection[],
  segments: ReadonlyArray<Pick<AutoFormationSegment, "startTime" | "endTime" | "representativeTime" | "stacked">>,
  truth: HoldTruth,
): TruthMetrics {
  const sortedFrames = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const tall = referenceHeights(sortedFrames);
  const tol = truth.toleranceSeconds ?? 1.5;
  type Hold = HoldTruth["holds"][number];
  const inHold = (t: number, hold: Hold) => t >= hold.start - tol - 1e-6 && t <= hold.end + tol + 1e-6;
  const reps = segments.map((seg) => seg.representativeTime);

  const recallOf = (holds: Hold[]) => {
    const missed = holds.filter((hold) => !reps.some((t) => inHold(t, hold))).map((hold) => hold.id);
    const hit = holds.length - missed.length;
    return { hit, total: holds.length, ratio: holds.length > 0 ? round3(hit / holds.length) : 1, missed };
  };
  const high = truth.holds.filter((hold) => hold.confidence === "high");
  const holdRecall = recallOf(high);
  const missedHoldRecall = recallOf(high.filter((hold) => hold.section === "C"));

  const spuriousTimes = reps.filter((t) => !truth.holds.some((hold) => inHold(t, hold))).map(round2);

  let matched = 0;
  let total = 0;
  const mismatches: Array<{ time: number; got: string; want: string }> = [];
  for (const seg of segments) {
    if (seg.stacked) continue;
    const t = seg.representativeTime;
    // 落在多个时段的容差带里时，取离得最近的那个（时段内为 0）。
    const dist = (hold: Hold) => Math.max(0, hold.start - t, t - hold.end);
    const candidates = truth.holds.filter((hold) => inHold(t, hold)).sort((a, b) => dist(a) - dist(b));
    const hold = candidates[0];
    if (!hold || !hold.order) continue;
    const got = orderKeyOf(medianFootXInWindow(sortedFrames, tall, t - 0.5, t + 0.5, 1));
    const common = new Set(got.split("").filter((id) => hold.order!.includes(id)));
    const gotCommon = got.split("").filter((id) => common.has(id)).join("");
    const wantCommon = hold.order.split("").filter((id) => common.has(id)).join("");
    total += 1;
    if (common.size >= 2 && gotCommon === wantCommon) matched += 1;
    else mismatches.push({ time: round2(t), got, want: hold.order });
  }

  const pairs = truth.duplicatePairs ?? [];
  const unmerged = pairs.filter((pair) => !segments.some((seg) =>
    pair.times.every((t) => t >= seg.startTime - 0.05 && t <= seg.endTime + 0.05))).map((pair) => pair.id);

  return {
    holdRecall,
    missedHoldRecall,
    spuriousHolds: { count: spuriousTimes.length, times: spuriousTimes },
    orderMatch: { matched, total, ratio: total > 0 ? round3(matched / total) : 1, mismatches },
    duplicatePairsMerged: { merged: pairs.length - unmerged.length, total: pairs.length, unmerged },
  };
}

export function computeReplayMetrics(input: ComputeMetricsInput): ReplayMetrics {
  const sortedFrames = [...input.frames].sort((a, b) => a.timestamp - b.timestamp);
  const segments = [...input.regularizedRun.segments].sort((a, b) => a.startTime - b.startTime);
  const rawSegmentById = new Map(input.rawRun.segments.map((s) => [s.linkedFormationId, s]));
  const formationById = new Map(input.regularizedRun.formations.map((f) => [f.formationId, f]));

  const holdSourceCounts: ReplayMetrics["holdSourceCounts"] = { core: 0, loose: 0, stack: 0 };
  for (const seg of segments) {
    const src = input.holdSources.get(seg.linkedFormationId) ?? (seg.stacked ? "stack" : "core");
    holdSourceCounts[src] = (holdSourceCounts[src] ?? 0) + 1;
  }

  // 1. 覆盖率（全片 & 主体段 15–190s）
  const isCovered = (t: number) =>
    segments.some((seg) => t >= seg.startTime - 1e-6 && t <= seg.endTime + 1e-6);
  const duration = sortedFrames.length >= 2
    ? sortedFrames[sortedFrames.length - 1].timestamp - sortedFrames[0].timestamp
    : 0;
  const coveredAll = sortedFrames.filter((frame) => isCovered(frame.timestamp)).length;
  const overallCoverage = sortedFrames.length > 0 ? round3(coveredAll / sortedFrames.length) : 0;
  const bodyFrames = duration >= 190
    ? sortedFrames.filter((frame) => frame.timestamp >= 15 - 1e-6 && frame.timestamp <= 190 + 1e-6)
    : sortedFrames;
  const coveredBody = bodyFrames.filter((frame) => isCovered(frame.timestamp)).length;
  const coverage = bodyFrames.length > 0 ? round3(coveredBody / bodyFrames.length) : 0;

  // 2. 首尾紧贴空隙（gap <= 0.25s）
  let tightGaps = 0;
  const totalGaps = Math.max(0, segments.length - 1);
  for (let i = 1; i < segments.length; i += 1) {
    const gap = segments[i].startTime - segments[i - 1].endTime;
    if (gap <= TIGHT_GAP_SECONDS + 1e-6) tightGaps += 1;
  }

  // 3. 代表时刻高速占比（按同一份输入的全片窗口脚速中位数）
  const winSpeeds = computeFrameWindowSpeedsPx(sortedFrames);
  const allSpeedValues = [...winSpeeds.values()];
  const medianAllFrameWindowSpeedPx = allSpeedValues.length > 0 ? round2(median(allSpeedValues)) : 0;
  const repSpeedValues: number[] = [];
  let fastRepresentativeCount = 0;
  for (const seg of segments) {
    const repFrame = nearestFrame(sortedFrames, seg.representativeTime);
    const speed = repFrame ? winSpeeds.get(repFrame.timestamp) : undefined;
    if (speed !== undefined) {
      repSpeedValues.push(speed);
      if (allSpeedValues.length > 0 && speed > median(allSpeedValues)) {
        fastRepresentativeCount += 1;
      }
    }
  }
  const fastRepresentativeRatio = segments.length > 0 ? round3(fastRepresentativeCount / segments.length) : 0;
  const medianRepresentativeWindowSpeedPx = repSpeedValues.length > 0 ? round2(median(repSpeedValues)) : 0;

  // 4. 站位漂移（站位所用帧的脚点统计值与代表帧脚点的像素差）
  const segMeanDrifts: number[] = [];
  let maxDancerPx = 0;
  for (const seg of segments) {
    const repFrame = nearestFrame(sortedFrames, seg.representativeTime);
    if (!repFrame) continue;
    const posField = seg.positionFrameTimestamps;
    const posTimestamps = posField && posField.length > 0
      ? posField
      : seg.sourceFrameTimestamps;
    const usedFrames = sortedFrames.filter((frame) =>
      posTimestamps.some((ts) => Math.abs(ts - frame.timestamp) < 0.02));
    if (usedFrames.length === 0) continue;
    const useMedian = Boolean(posField && posField.length > 0);
    const dancerDrifts: number[] = [];
    for (const repPerson of repFrame.persons) {
      if (repPerson.targetDancerId === undefined) continue;
      const samples = usedFrames.flatMap((frame) =>
        frame.persons.filter((p) => p.targetDancerId === repPerson.targetDancerId));
      if (samples.length === 0) continue;
      const xs = samples.map((p) => p.footPoint.x);
      const ys = samples.map((p) => p.footPoint.y);
      const estX = useMedian ? median(xs) : xs.reduce((s, v) => s + v, 0) / xs.length;
      const estY = useMedian ? median(ys) : ys.reduce((s, v) => s + v, 0) / ys.length;
      const dist = Math.hypot(estX - repPerson.footPoint.x, estY - repPerson.footPoint.y);
      dancerDrifts.push(dist);
      if (dist > maxDancerPx) maxDancerPx = dist;
    }
    if (dancerDrifts.length > 0) {
      segMeanDrifts.push(dancerDrifts.reduce((s, v) => s + v, 0) / dancerDrifts.length);
    }
  }
  const positionDrift = {
    meanSegmentPx: segMeanDrifts.length > 0
      ? round2(segMeanDrifts.reduce((s, v) => s + v, 0) / segMeanDrifts.length)
      : 0,
    maxSegmentMeanPx: segMeanDrifts.length > 0 ? round2(Math.max(...segMeanDrifts)) : 0,
    maxDancerPx: round2(maxDancerPx),
  };

  // 5. 相邻重复队形（舞台均距 < 6.5 且单人最大 < 10）
  let duplicateNeighbours = 0;
  for (let i = 1; i < segments.length; i += 1) {
    const a = segments[i - 1].dancers;
    const b = segments[i].dancers;
    const dists: number[] = [];
    for (const da of a) {
      const db = b.find((item) => item.id === da.id);
      if (db) dists.push(Math.hypot(da.x - db.x, da.y - db.y));
    }
    if (dists.length > 0) {
      const meanDist = dists.reduce((s, v) => s + v, 0) / dists.length;
      const maxDist = Math.max(...dists);
      if (meanDist < DUPLICATE_STAGE_MEAN_LIMIT && maxDist < DUPLICATE_STAGE_MAX_LIMIT) {
        duplicateNeighbours += 1;
      }
    }
  }

  // 6. 单框假纵队（只有 ≤ 1 个框、且前后 2 秒没有至少 2 人沿中线露面的纵队段数）
  const hasMidlineEmergence = (seg: AutoFormationSegment, segFrames: NativePoseFrameDetection[]): boolean => {
    const visiblePeople = segFrames.flatMap((frame) =>
      frame.persons.filter((person) => person.targetDancerId !== undefined),
    );
    if (visiblePeople.length === 0) return false;
    const lineX = median(visiblePeople.map((person) => person.footPoint.x));
    const lineHeight = median(visiblePeople.map((person) => person.bbox.y2 - person.bbox.y1));
    if (!(lineHeight > 0)) return false;
    // C-03：只排除单框帧里出现频次最高的 1 位领头舞者（众数 ID），与 holdSegmentation.ts 一致。
    const singleFrameCounts = new Map<number, number>();
    for (const frame of segFrames) {
      if (frameBoxCount(frame) <= 1) {
        for (const person of frame.persons) {
          if (person.targetDancerId !== undefined) {
            singleFrameCounts.set(
              person.targetDancerId,
              (singleFrameCounts.get(person.targetDancerId) ?? 0) + 1,
            );
          }
        }
      }
    }
    let leadDancer: number | undefined;
    let leadCount = 0;
    for (const [id, count] of singleFrameCounts) {
      if (count > leadCount || (count === leadCount && (leadDancer === undefined || id < leadDancer))) {
        leadDancer = id;
        leadCount = count;
      }
    }
    const expectedPeople = seg.expectedPeople || input.regularizedRun.expectedPeople;
    let emerged = 0;
    for (let dancer = 1; dancer <= expectedPeople; dancer += 1) {
      if (dancer === leadDancer) continue;
      let nearLine = false;
      // 纵队开始前 2 秒内末次露面
      for (let i = sortedFrames.length - 1; i >= 0; i -= 1) {
        const frame = sortedFrames[i];
        if (frame.timestamp >= seg.startTime - 1e-6) continue;
        if (seg.startTime - frame.timestamp > STACK_EMERGE_WINDOW_SECONDS + 1e-6) break;
        const person = frame.persons.find((item) => item.targetDancerId === dancer);
        if (person) {
          if (Math.abs(person.footPoint.x - lineX) <= STACK_EMERGE_LINE_DISTANCE * lineHeight) nearLine = true;
          break;
        }
      }
      // 纵队结束后 2 秒内首次露面
      if (!nearLine) {
        for (let i = 0; i < sortedFrames.length; i += 1) {
          const frame = sortedFrames[i];
          if (frame.timestamp <= seg.endTime + 1e-6) continue;
          if (frame.timestamp - seg.endTime > STACK_EMERGE_WINDOW_SECONDS + 1e-6) break;
          const person = frame.persons.find((item) => item.targetDancerId === dancer);
          if (person) {
            if (Math.abs(person.footPoint.x - lineX) <= STACK_EMERGE_LINE_DISTANCE * lineHeight) nearLine = true;
            break;
          }
        }
      }
      if (nearLine) emerged += 1;
    }
    return emerged >= STACK_EMERGE_MIN_DANCERS;
  };

  let fakeStacks = 0;
  for (const seg of segments) {
    const src = input.holdSources.get(seg.linkedFormationId) ?? (seg.stacked ? "stack" : "core");
    if (src !== "stack" && !seg.stacked) continue;
    const segFrames = sortedFrames.filter(
      (frame) => frame.timestamp >= seg.startTime - 1e-6 && frame.timestamp <= seg.endTime + 1e-6,
    );
    const counts = segFrames.map(frameBoxCount);
    if (counts.length > 0 && median(counts) <= 1 && !hasMidlineEmergence(seg, segFrames)) {
      fakeStacks += 1;
    }
  }

  // 7. 归整位移与自由队形占比
  const maxShifts: number[] = [];
  let maxDancerShift = 0;
  let freeCount = 0;
  for (const seg of segments) {
    const formation = formationById.get(seg.linkedFormationId);
    if (formation?.shape === "free") freeCount += 1;
    if (seg.stacked) continue;
    const rawSeg = rawSegmentById.get(seg.linkedFormationId);
    if (!rawSeg) continue;
    let segMax = 0;
    for (const after of seg.dancers) {
      const before = rawSeg.dancers.find((d) => d.id === after.id);
      if (!before) continue;
      const shift = Math.hypot(after.x - before.x, after.y - before.y);
      if (shift > segMax) segMax = shift;
      if (shift > maxDancerShift) maxDancerShift = shift;
    }
    maxShifts.push(segMax);
  }
  const regularizeShift = {
    maxDancerShift: round2(maxDancerShift),
    meanMaxShift: maxShifts.length > 0
      ? round2(maxShifts.reduce((s, v) => s + v, 0) / maxShifts.length)
      : 0,
    freeCount,
    freeRatio: segments.length > 0 ? round3(freeCount / segments.length) : 0,
  };

  // 8. 代表时刻姿态健康度（R-14：非纵队代表帧全员中位 postureRatio ≥ 0.8 的占比）
  const tall = referenceHeights(sortedFrames);
  let healthyCount = 0;
  let postureTotal = 0;
  for (const seg of segments) {
    const src = input.holdSources.get(seg.linkedFormationId) ?? (seg.stacked ? "stack" : "core");
    if (src === "stack" || seg.stacked) continue;
    const repFrame = nearestFrame(sortedFrames, seg.representativeTime);
    if (!repFrame) continue;
    const ratios: number[] = [];
    for (const person of repFrame.persons) {
      if (person.targetDancerId === undefined) continue;
      const refH = tall.get(repFrame)?.get(person.targetDancerId);
      const h = person.bbox.y2 - person.bbox.y1;
      if (refH && refH > 0 && h > 0) ratios.push(h / refH);
    }
    if (ratios.length > 0) {
      postureTotal += 1;
      if (median(ratios) >= HEALTHY_POSTURE_RATIO) healthyCount += 1;
    }
  }
  const representativePostureHealth = {
    healthyCount,
    totalCount: postureTotal,
    ratio: postureTotal > 0 ? round3(healthyCount / postureTotal) : 1,
  };

  return {
    formationCount: segments.length,
    holdSourceCounts,
    coverage,
    overallCoverage,
    tightGaps,
    totalGaps,
    fastRepresentativeCount,
    fastRepresentativeRatio,
    medianAllFrameWindowSpeedPx,
    medianRepresentativeWindowSpeedPx,
    positionDrift,
    duplicateNeighbours,
    fakeStacks,
    regularizeShift,
    representativePostureHealth,
    repInTransition: (() => {
      const times = representativesInTransition(sortedFrames, segments);
      return { count: times.length, times };
    })(),
  };
}

export function buildReplaySegments(
  regularizedRun: AutoFormationAnalysisRun,
  holdSources: Map<string, HoldSource>,
): ReplaySegmentSummary[] {
  const formationById = new Map(regularizedRun.formations.map((f) => [f.formationId, f]));
  return regularizedRun.segments.map((seg: AutoFormationSegment) => {
    const formation = formationById.get(seg.linkedFormationId);
    const holdSource = seg.holdSource
      ?? holdSources.get(seg.linkedFormationId)
      ?? (seg.stacked ? "stack" : "core");
    const reviewReasons = seg.reviewReasons;
    const positionFrameTimestamps = seg.positionFrameTimestamps;
    return {
      segmentId: seg.segmentId,
      linkedFormationId: seg.linkedFormationId,
      startTime: seg.startTime,
      endTime: seg.endTime,
      representativeTime: seg.representativeTime,
      holdSource,
      shape: formation?.shape,
      shapeRows: formation?.shapeRows,
      ...(formation?.templateId ? { templateId: formation.templateId } : {}),
      name: formation?.name,
      needsReview: seg.needsReview,
      ...(reviewReasons && reviewReasons.length > 0 ? { reviewReasons } : {}),
      sourceFrameTimestamps: seg.sourceFrameTimestamps,
      ...(positionFrameTimestamps ? { positionFrameTimestamps } : {}),
      dancers: seg.dancers,
    };
  });
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function formatReplayComparisonTable(current: ReplayReport, baseline?: ReplayReport): string {
  const m = current.metrics;
  const b = baseline?.metrics;
  const rows: Array<[string, string, string]> = [
    [
      "队形数 (core/loose/stack/motion/pose)",
      b ? `${b.formationCount} (${b.holdSourceCounts.core}/${b.holdSourceCounts.loose}/${b.holdSourceCounts.stack}/${b.holdSourceCounts.motion ?? 0}/${b.holdSourceCounts.pose ?? 0})` : "-",
      `${m.formationCount} (${m.holdSourceCounts.core}/${m.holdSourceCounts.loose}/${m.holdSourceCounts.stack}/${m.holdSourceCounts.motion ?? 0}/${m.holdSourceCounts.pose ?? 0})`,
    ],
    [
      "主体覆盖率 / 全片覆盖率",
      b ? `${pct(b.coverage)} / ${pct(b.overallCoverage)}` : "-",
      `${pct(m.coverage)} / ${pct(m.overallCoverage)}`,
    ],
    [
      "tightGaps (≤0.25s)",
      b ? `${b.tightGaps} / ${b.totalGaps}` : "-",
      `${m.tightGaps} / ${m.totalGaps}`,
    ],
    [
      "fastRepresentativeRatio",
      b ? `${b.fastRepresentativeCount}/${b.formationCount} (${pct(b.fastRepresentativeRatio)})` : "-",
      `${m.fastRepresentativeCount}/${m.formationCount} (${pct(m.fastRepresentativeRatio)})`,
    ],
    [
      "代表时刻窗口均速中位数 (全片中位)",
      b ? `${b.medianRepresentativeWindowSpeedPx} px/帧 (${b.medianAllFrameWindowSpeedPx})` : "-",
      `${m.medianRepresentativeWindowSpeedPx} px/帧 (${m.medianAllFrameWindowSpeedPx})`,
    ],
    [
      "positionDrift (均/最大段均/最大单人)",
      b ? `${b.positionDrift.meanSegmentPx} / ${b.positionDrift.maxSegmentMeanPx} / ${b.positionDrift.maxDancerPx} px` : "-",
      `${m.positionDrift.meanSegmentPx} / ${m.positionDrift.maxSegmentMeanPx} / ${m.positionDrift.maxDancerPx} px`,
    ],
    [
      "representativePostureHealth (≥0.80)",
      b ? `${b.representativePostureHealth.healthyCount}/${b.representativePostureHealth.totalCount} (${pct(b.representativePostureHealth.ratio)})` : "-",
      `${m.representativePostureHealth.healthyCount}/${m.representativePostureHealth.totalCount} (${pct(m.representativePostureHealth.ratio)})`,
    ],
    [
      "fakeStacks (单框假纵队)",
      b ? String(b.fakeStacks) : "-",
      String(m.fakeStacks),
    ],
    [
      "duplicateNeighbours (<6.5 & <10)",
      b ? String(b.duplicateNeighbours) : "-",
      String(m.duplicateNeighbours),
    ],
    [
      "regularizeShift (最大单人 / 自由占比)",
      b ? `${b.regularizeShift.maxDancerShift} / ${b.regularizeShift.freeCount}/${b.formationCount} (${pct(b.regularizeShift.freeRatio)})` : "-",
      `${m.regularizeShift.maxDancerShift} / ${m.regularizeShift.freeCount}/${m.formationCount} (${pct(m.regularizeShift.freeRatio)})`,
    ],
    [
      "repInTransition (离边 <0.5s 或 ±0.5s 换左右)",
      b?.repInTransition ? `${b.repInTransition.count} [${b.repInTransition.times.join(", ")}]` : "-",
      m.repInTransition ? `${m.repInTransition.count} [${m.repInTransition.times.join(", ")}]` : "-",
    ],
  ];
  const t = current.truthMetrics;
  const bt = baseline?.truthMetrics;
  if (t) {
    const ratio = (x: { hit: number; total: number; ratio: number; missed: string[] }) =>
      `${x.hit}/${x.total} (${pct(x.ratio)})${x.missed.length ? ` 漏 ${x.missed.join(",")}` : ""}`;
    rows.push(
      ["holdRecall（高把握，全部）", bt ? ratio(bt.holdRecall) : "-", ratio(t.holdRecall)],
      ["holdRecall（高把握，改前漏切的 C 节）", bt ? ratio(bt.missedHoldRecall) : "-", ratio(t.missedHoldRecall)],
      ["spuriousHolds（不在任何人眼时段）", bt ? `${bt.spuriousHolds.count} [${bt.spuriousHolds.times.join(", ")}]` : "-",
        `${t.spuriousHolds.count} [${t.spuriousHolds.times.join(", ")}]`],
      ["orderMatch", bt ? `${bt.orderMatch.matched}/${bt.orderMatch.total} (${pct(bt.orderMatch.ratio)})` : "-",
        `${t.orderMatch.matched}/${t.orderMatch.total} (${pct(t.orderMatch.ratio)})` +
        (t.orderMatch.mismatches.length ? ` 不符 ${t.orderMatch.mismatches.map((x) => `${x.time}s:${x.got}≠${x.want}`).join(" ")}` : "")],
      ["重复对合并", bt ? `${bt.duplicatePairsMerged.merged}/${bt.duplicatePairsMerged.total}` : "-",
        `${t.duplicatePairsMerged.merged}/${t.duplicatePairsMerged.total}${t.duplicatePairsMerged.unmerged.length ? ` 未合并 ${t.duplicatePairsMerged.unmerged.join(",")}` : ""}`],
    );
  }

  const lines = [
    `| 指标 | 改前 (baseline) | 改后 (current) |`,
    `| --- | --- | --- |`,
    ...rows.map(([label, before, after]) => `| ${label} | ${before} | ${after} |`),
  ];
  return lines.join("\n");
}
