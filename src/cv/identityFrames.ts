/**
 * 逐帧编号 → 队形分析用的抽样帧：有编号的检测变成「几号舞者」，过滤画面边上的假人，
 * 一帧里只差一两个人没编号时用排除法补上。
 */
import type { IdentityLabel } from "./identity";
import type { VideoDetectionResult } from "../native/videoDetection";
import type { NativePoseFrameDetection, NativePosePerson, NativePosePoint } from "../types/nativePose";
import { median } from "../utils/collections";
import { groundPointOf } from "./bodyPoints";

/** 冻结设计：进入身份阶段的检测分数下限（t1_identity.DEFAULTS.min_score）。 */
export const IDENTITY_MIN_DETECTION_SCORE = 0.3;

/** 抽样帧上某位舞者没有编号时，向前后各找这么多秒内最近的一帧。 */
const NEIGHBOUR_SECONDS = 0.25;

/**
 * 经过并框事件后靠推断得来的号（单侧点名传播或规则 1、2，到下一次点名前没被另一侧点名证实）的把握度
 * （2026-11-30 修串号第 2 步）。点名直接传播、没经过并框事件的号是 1；排除法补的是 GUESSED_IDENTITY_CONFIDENCE。
 */
export const INFERRED_IDENTITY_CONFIDENCE = 0.8;

function personOf(
  dancer: number,
  detection: VideoDetectionResult["frames"][number]["detections"][number],
  identityConfidence = 1,
): NativePosePerson {
  return {
    targetDancerId: dancer,
    trackId: `dancer-${dancer}`,
    trackingState: "tracked",
    identityConfidence,
    confidence: detection.score,
    keypoints: detection.keypoints ? detection.keypoints.map((point) => ({ ...point })) : [],
    // 有可信踝点（≥ 0.3）时取更靠下的支撑脚；无关键点时退回现有框底规则（max(footPoint.y, bbox.y2)）。
    footPoint: groundPointOf(detection),
    bbox: { ...detection.bbox },
    needsReview: false,
  };
}

/**
 * 把逐帧编号（10 Hz）变成队形分析用的抽样帧（sampleFps）。
 * 每个抽样帧：有编号的检测成为该编号的人；某位舞者在这一帧没有编号时，取前后 0.25 秒内最近一帧的那个框；
 * 仍然没有就留空（该帧记为需复核，不参与生成队形）。全部检测另记在 detectionCandidates 里。
 */
const GHOST_EDGE = 0.01;

const GHOST_IOU = 0.5;

const GHOST_MIN_SECONDS = 5;

const GHOST_MIN_SHARE = 0.6;

const GHOST_MAX_SCORE = 0.7;

/**
 * 贴着画面左右边缘、几乎不动、在大半段视频里一直被检测成「人」的框：通常是器材或布景（studio-08 左边缘的音箱架，
 * 全片 0.3–0.6 分，第 100–113 秒还被编成了 3 号，队形里 3 号就站到了舞台最左边）。
 * 真人站在边上（半个身子出画）也会贴边，所以还要求：出现在六成以上的帧里、检测分中位数低于 0.7。
 * 返回一个判断函数：这个框是不是这种「假人」。
 */
export function staticEdgeGhosts(detection: VideoDetectionResult): (bbox: VideoDetectionResult["frames"][number]["detections"][number]["bbox"]) => boolean {
  const width = detection.imageSize.width;
  type Box = { x1: number; y1: number; x2: number; y2: number };
  // 贴边的框宽度会随裁切变，所以只按「贴哪一边」和上下范围（纵向重叠比）归堆。
  const side = (box: Box) => box.x1 <= GHOST_EDGE * width ? -1 : box.x2 >= (1 - GHOST_EDGE) * width ? 1 : 0;
  const verticalIou = (a: Box, b: Box) => {
    const inter = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    return inter > 0 ? inter / (Math.max(a.y2, b.y2) - Math.min(a.y1, b.y1)) : 0;
  };
  const clusters: Array<{ side: number; box: Box; frames: Set<number>; scores: number[] }> = [];
  detection.frames.forEach((frame, pos) => {
    for (const item of frame.detections) {
      const edge = side(item.bbox);
      if (edge === 0) continue;
      const cluster = clusters.find((entry) => entry.side === edge && verticalIou(entry.box, item.bbox) >= GHOST_IOU);
      if (cluster) {
        // 用这一堆框的平均上下范围来比，不只比第一个框：检测出来的上沿会跳（studio-08 开头 4–10 秒在 53–133 之间）。
        const count = cluster.scores.length;
        cluster.box.y1 = (cluster.box.y1 * count + item.bbox.y1) / (count + 1);
        cluster.box.y2 = (cluster.box.y2 * count + item.bbox.y2) / (count + 1);
        cluster.frames.add(pos);
        cluster.scores.push(item.score);
      }
      else clusters.push({ side: edge, box: { ...item.bbox }, frames: new Set([pos]), scores: [item.score] });
    }
  });
  const minFrames = Math.max(GHOST_MIN_SECONDS * detection.detectionFps, GHOST_MIN_SHARE * detection.frames.length);
  const median = (values: number[]) => [...values].sort((p, q) => p - q)[Math.floor(values.length / 2)];
  const ghosts = clusters.filter((cluster) => cluster.frames.size >= minFrames && median(cluster.scores) < GHOST_MAX_SCORE);
  return (bbox) => {
    const edge = side(bbox);
    return edge !== 0 && ghosts.some((ghost) => ghost.side === edge && verticalIou(ghost.box, bbox) >= GHOST_IOU);
  };
}

export function buildIdentityPoseFrames(
  detection: VideoDetectionResult,
  labels: IdentityLabel[],
  expectedPeople: number,
  sampleFps: number,
): NativePoseFrameDetection[] {
  const byFrame = new Map<number, Map<number, number>>();
  // 经过并框事件后推断得来的号（label.mergeTime 有值）：帧 → 这些号
  const inferred = new Map<number, Set<number>>();
  for (const label of labels) {
    if (!Number.isInteger(label.dancer) || label.dancer < 1 || label.dancer > expectedPeople) continue;
    let dancers = byFrame.get(label.pos);
    if (!dancers) {
      dancers = new Map();
      byFrame.set(label.pos, dancers);
    }
    // 同一帧同一编号出现两次时都不用（不猜是哪一个）。
    dancers.set(label.dancer, dancers.has(label.dancer) ? -1 : label.det);
    if (label.mergeTime !== undefined && Number.isFinite(label.mergeTime)) {
      let set = inferred.get(label.pos);
      if (!set) inferred.set(label.pos, (set = new Set()));
      set.add(label.dancer);
    }
  }
  const frames = detection.frames;
  const ghost = staticEdgeGhosts(detection);
  const lookup = (pos: number, dancer: number) => {
    const det = byFrame.get(pos)?.get(dancer);
    const found = det !== undefined && det >= 0 ? frames[pos]?.detections[det] : undefined;
    return found && !ghost(found.bbox) ? { found, pos } : undefined;
  };

  const output: NativePoseFrameDetection[] = [];
  let nextSampleTime = -Infinity;
  for (let pos = 0; pos < frames.length; pos += 1) {
    const frame = frames[pos];
    if (frame.timestamp + 1e-6 < nextSampleTime) continue;
    nextSampleTime = (Math.floor(frame.timestamp * sampleFps + 1e-6) + 1) / sampleFps;
    const persons: NativePosePerson[] = [];
    for (let dancer = 1; dancer <= expectedPeople; dancer += 1) {
      let found = lookup(pos, dancer);
      for (let offset = 1; !found; offset += 1) {
        const before = pos - offset;
        const after = pos + offset;
        const beforeOk = before >= 0 && frame.timestamp - frames[before].timestamp <= NEIGHBOUR_SECONDS + 1e-9;
        const afterOk = after < frames.length && frames[after].timestamp - frame.timestamp <= NEIGHBOUR_SECONDS + 1e-9;
        if (!beforeOk && !afterOk) break;
        found = (beforeOk ? lookup(before, dancer) : undefined) ?? (afterOk ? lookup(after, dancer) : undefined);
      }
      if (found) {
        const confidence = inferred.get(found.pos)?.has(dancer) ? INFERRED_IDENTITY_CONFIDENCE : 1;
        persons.push(personOf(dancer, found.found, confidence));
      }
    }
    output.push({
      timestamp: frame.timestamp,
      imageSize: { ...detection.imageSize },
      detectionCount: frame.detections.length,
      rawDetectionCount: frame.detections.length,
      detectionCandidates: frame.detections.filter((item) => !ghost(item.bbox)).map((item) => ({
        confidence: item.score, keypoints: item.keypoints ? item.keypoints.map((point) => ({ ...point })) : [],
        bbox: { ...item.bbox }, footPoint: { ...item.footPoint },
      })),
      persons,
      needsReview: persons.length < expectedPeople,
    });
  }
  return output;
}

/** 靠排除法补上的编号用这个身份置信度标记（识别阶段给出的编号是 1）。 */
export const GUESSED_IDENTITY_CONFIDENCE = 0.6;
/** 一个人在队形站定时段里没把握的帧超过这个比例，就算这个人的编号没把握（改错条和队形待确认同一口径）。 */
export const IDENTITY_DOUBT_SHARE = 0.5;

const FILL_MIN_SCORE = 0.5;

const FILL_SAME_BOX_IOU = 0.5;

/** 排除法参考已知位置的时间窗口半径（秒）：只在前后 1.0 秒内找已知位置。 */
export const ELIMINATION_WINDOW_SECONDS = 1.0;

/**
 * 排除法允许的步速上界（按人框高度）：maxDist = (ELIMINATION_BASE_HEIGHTS + ELIMINATION_MAX_SPEED_HEIGHTS * dt) * h。
 * 标定依据：
 * - 与 tracker.ts / prepare.ts 的运动接续尺度一致（MAIN_MODEL_MOTION: maxSpeed = 1.5 人高/秒；secondClaim: 1.0s 内 gapD = 0.75 人高）；
 * - 0.20 人高基础容差覆盖 0.1s 相邻帧的框边缘抖动，1.20 人高/秒覆盖正常快步换位（约 2 m/s），
 *   0.5s 允许 0.80 人高、1.0s 允许 1.40 人高，避免把舞台另一端的错框硬配给缺号舞者。
 */
export const ELIMINATION_BASE_HEIGHTS = 0.2;
export const ELIMINATION_MAX_SPEED_HEIGHTS = 1.2;

function boxIou(a: NativePosePerson["bbox"], b: NativePosePerson["bbox"]): number {
  const width = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const height = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  if (!(width > 0) || !(height > 0)) return 0;
  const inter = width * height;
  return inter / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter);
}

interface KnownAnchorObs {
  timestamp: number;
  x: number;
  y: number;
  height: number;
}

/**
 * 排除法补号（第 1 步收紧版）：
 * - 只在缺 1 人（框数 = 人数、清楚未编号框恰有 1 个）时才补；缺 2 人及以上一律不补。
 * - 补的位置必须在该舞者前后 1 秒内有**真实已知位置**（不含排除法补出的帧），
 *   且与最近的前/后已知位置的脚点距离均在合理步速内。
 * - 补出的结果不回写进已知位置表，不作为下一帧的“上一帧位置”，彻底阻断猜号级联。
 * - 补出来的人身份置信度记 0.6，所在队形一律标「待确认」。
 */
export function fillUnlabelledByElimination(
  frames: NativePoseFrameDetection[],
  expectedPeople: number,
): NativePoseFrameDetection[] {
  const sorted = [...frames].sort((a, b) => a.timestamp - b.timestamp);

  // 仅收集非排除法（原始认人阶段给出）的已知位置轨迹，按舞者分桶，绝不掺入本轮补出的结果
  const knownByDancer = new Map<number, KnownAnchorObs[]>();
  for (const frame of sorted) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      if (person.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6) continue;
      const height = Math.max(person.bbox.y2 - person.bbox.y1, 1);
      const gp = groundPointOf(person);
      const obs: KnownAnchorObs = {
        timestamp: frame.timestamp,
        x: gp.x,
        y: gp.y,
        height,
      };
      const list = knownByDancer.get(person.targetDancerId);
      if (list) list.push(obs);
      else knownByDancer.set(person.targetDancerId, [obs]);
    }
  }

  const withinPlausibleStep = (
    dancer: number,
    timestamp: number,
    footX: number,
    footY: number,
    candHeight: number,
  ): boolean => {
    const track = knownByDancer.get(dancer);
    if (!track || track.length === 0) return false;
    // 二分找第一个 timestamp >= 当前帧的位置
    let lo = 0;
    let hi = track.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (track[mid].timestamp < timestamp) lo = mid + 1;
      else hi = mid;
    }
    const before = lo > 0 && timestamp - track[lo - 1].timestamp <= ELIMINATION_WINDOW_SECONDS + 1e-6
      ? track[lo - 1]
      : null;
    const after = lo < track.length && track[lo].timestamp - timestamp <= ELIMINATION_WINDOW_SECONDS + 1e-6
      ? track[lo]
      : null;
    if (!before && !after) return false;

    const checkObs = (obs: KnownAnchorObs): boolean => {
      const dt = Math.abs(timestamp - obs.timestamp);
      const h = Math.max(candHeight, obs.height, 1);
      const dist = Math.hypot(footX - obs.x, footY - obs.y);
      const limit = (ELIMINATION_BASE_HEIGHTS + ELIMINATION_MAX_SPEED_HEIGHTS * dt) * h;
      return dist <= limit + 1e-6;
    };

    if (before && !checkObs(before)) return false;
    if (after && !checkObs(after)) return false;
    return true;
  };

  return sorted.map((frame) => {
    const present = new Set(frame.persons.map((person) => person.targetDancerId));
    const missing: number[] = [];
    for (let dancer = 1; dancer <= expectedPeople; dancer += 1) {
      if (!present.has(dancer)) missing.push(dancer);
    }
    // 只在缺 1 人时尝试补号；缺 2 人以上直接跳过
    if (missing.length !== 1) return frame;

    const strong = (frame.detectionCandidates ?? []).filter((candidate) =>
      candidate.confidence >= FILL_MIN_SCORE && candidate.bbox && candidate.footPoint);
    const free = strong.filter((candidate) =>
      !frame.persons.some((person) => boxIou(person.bbox, candidate.bbox!) > FILL_SAME_BOX_IOU));
    if (strong.length !== expectedPeople || free.length !== 1 || frame.persons.length + 1 !== expectedPeople) {
      return frame;
    }

    const dancer = missing[0];
    const candidate = free[0];
    const gp = groundPointOf(candidate);
    const footX = gp.x;
    const footY = gp.y;
    const candHeight = Math.max(candidate.bbox!.y2 - candidate.bbox!.y1, 1);
    if (!withinPlausibleStep(dancer, frame.timestamp, footX, footY, candHeight)) {
      return frame;
    }

    const filled: NativePosePerson = {
      targetDancerId: dancer,
      trackId: `dancer-${dancer}`,
      trackingState: "tracked",
      identityConfidence: GUESSED_IDENTITY_CONFIDENCE,
      confidence: candidate.confidence,
      keypoints: candidate.keypoints ? candidate.keypoints.map((point) => ({ ...point })) : [],
      footPoint: { x: footX, y: footY },
      bbox: { ...candidate.bbox! },
      needsReview: false,
    };
    return {
      ...frame,
      persons: [...frame.persons, filled].sort((a, b) => (a.targetDancerId ?? 0) - (b.targetDancerId ?? 0)),
      needsReview: false,
    };
  });
}

export function countLabelsBySource(labels: IdentityLabel[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const label of labels) counts[label.source] = (counts[label.source] ?? 0) + 1;
  return counts;
}

/** 遮挡判定：某人与前景框的交叠面积 ÷ 自己框面积超过此值视为被挡（设计稿第三节 + R-07；样本第 30 段 2 号被 3 号遮挡交叠 > 0.7）。 */
export const OCCLUDED_OVERLAP = 0.6;

/**
 * 框重叠脚点不可靠门槛（派活单 D1.3）：交叠面积 ÷ 自己框面积超过此值时框底容易被前景框截短或拉偏，
 * 虽未达强遮挡（0.6），但前后深度判断需用同段低交叠内部帧补位或降低权重。
 * 标定（contemporary-piece.dance）：f06 2/4 号交叠 0.29–0.48、f18 4 号交叠 0.32–0.64，框底偏 15–30 px。
 */
export const OVERLAP_FOOT_THRESHOLD = 0.25;

/** 遮挡前景框底必须比自己框底低超过此比例的人高（R-07；防并排微抖或与自身候选框误判）。 */
export const OCCLUDED_DEPTH_MARGIN = 0.01;

function frameAllValidBoxes(frame: NativePoseFrameDetection): NativePosePerson["bbox"][] {
  return [
    ...frame.persons
      .filter((person) => person.trackingState !== "lost" && person.bbox)
      .map((person) => person.bbox),
    ...(frame.detectionCandidates ?? []).flatMap((candidate) =>
      candidate.bbox && candidate.confidence >= IDENTITY_MIN_DETECTION_SCORE ? [candidate.bbox] : [],
    ),
  ];
}

/** 计算单人框在当前帧中被任一前景框（框底更低 > OCCLUDED_DEPTH_MARGIN × 自身框高）覆盖的最大面积占比（0..1）。 */
export function foregroundOverlapOf(
  person: NativePosePerson,
  frame: NativePoseFrameDetection,
  boxes: NativePosePerson["bbox"][] = frameAllValidBoxes(frame),
): number {
  if (person.trackingState === "lost" || !person.bbox) return 0;
  const self = person.bbox;
  const selfWidth = self.x2 - self.x1;
  const selfHeight = self.y2 - self.y1;
  const selfArea = selfWidth * selfHeight;
  if (!(selfArea > 0) || !(selfHeight > 0)) return 0;
  let maxOverlap = 0;
  for (const other of boxes) {
    if (other.y2 - self.y2 <= OCCLUDED_DEPTH_MARGIN * selfHeight) continue;
    const interW = Math.min(self.x2, other.x2) - Math.max(self.x1, other.x1);
    const interH = Math.min(self.y2, other.y2) - Math.max(self.y1, other.y1);
    if (!(interW > 0) || !(interH > 0)) continue;
    const ratio = (interW * interH) / selfArea;
    if (ratio > maxOverlap) maxOverlap = ratio;
  }
  return maxOverlap;
}

/** 找出这一帧里被前景框交叠超过 threshold 的舞者编号（默认 OVERLAP_FOOT_THRESHOLD = 0.25，派活单 D1.3）。 */
export function overlappedDancers(
  frame: NativePoseFrameDetection,
  threshold = OVERLAP_FOOT_THRESHOLD,
): Set<number> {
  const overlapped = new Set<number>();
  const boxes = frameAllValidBoxes(frame);
  for (const person of frame.persons) {
    if (person.targetDancerId === undefined || person.trackingState === "lost" || !person.bbox) continue;
    if (foregroundOverlapOf(person, frame, boxes) > threshold) {
      overlapped.add(person.targetDancerId);
    }
  }
  return overlapped;
}

/**
 * 找出这一帧里被前面的人框挡住的舞者编号（纯函数）。
 * 与全帧任一有效框（含未编号的 detectionCandidates，避免伴舞挡主舞漏判）交叠面积 ÷ 自己框 > OCCLUDED_OVERLAP，
 * 且对方框底比自己低 > OCCLUDED_DEPTH_MARGIN × 自己框高，算这一帧被挡住。
 */
export function occludedDancers(frame: NativePoseFrameDetection): Set<number> {
  return overlappedDancers(frame, OCCLUDED_OVERLAP);
}
