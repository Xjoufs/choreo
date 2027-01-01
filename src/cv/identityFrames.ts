/**
 * 检测结果与认人管线之间的转换：检测 → 认人的输入帧（toIdentityFrames）；
 * 逐帧编号 → 队形分析用的抽样帧：有编号的检测变成「几号舞者」，过滤画面边上的假人，
 * 一帧里只差一两个人没编号时用排除法补上。
 */
import type { IdentityLabel, IdentityRawFrame } from "./identity";
import { NEIGHBOUR_SECONDS, OCCLUDED_DEPTH_MARGIN } from "./identity/preparedFrames";
import type { VideoDetectionResult } from "../types/videoDetection";
import type { NativePoseBoxSource, NativePoseFrameDetection, NativePosePerson, NativePosePoint } from "../types/nativePose";
import { median } from "../utils/collections";
import { groundPointOf } from "./bodyPoints";

/** 冻结设计：进入身份阶段的检测分数下限（t1_identity.DEFAULTS.min_score）。 */
export const IDENTITY_MIN_DETECTION_SCORE = 0.3;

/**
 * 经过并框事件后靠推断得来的号（单侧点名传播或规则 1、2，到下一次点名前没被另一侧点名证实）的把握度
 * （2026-11-30 修串号第 2 步）。点名直接传播、没经过并框事件的号是 1；排除法补的是 GUESSED_IDENTITY_CONFIDENCE。
 */
export const INFERRED_IDENTITY_CONFIDENCE = 0.8;

/** 检测结果 → 认人管线的输入帧；关键点和外观特征有才带。 */
export function toIdentityFrames(result: VideoDetectionResult): IdentityRawFrame[] {
  return result.frames.map((frame, frameIndex) => ({
    frameIndex,
    pts: frame.timestamp,
    detections: frame.detections.map((detection) => ({
      bbox: [detection.bbox.x1, detection.bbox.y1, detection.bbox.x2, detection.bbox.y2],
      score: detection.score,
      hist: detection.hist,
      valid: detection.valid,
      ...(detection.keypoints && detection.keypoints.length > 0 ? { keypoints: detection.keypoints } : {}),
      ...(detection.embedding && detection.embedding.length > 0 ? { embedding: detection.embedding } : {}),
    })),
  }));
}

function personOf(
  dancer: number,
  detection: VideoDetectionResult["frames"][number]["detections"][number],
  identityConfidence = 1,
  boxSource: NativePoseBoxSource = "own",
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
    boxSource,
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
  excludedDetections: ReadonlyArray<{ pos: number; det: number }> = [],
  borrowed?: Set<NativePosePerson>,
): NativePoseFrameDetection[] {
  const blocked = new Map<number, Set<number>>();
  for (const { pos, det } of excludedDetections) {
    const indices = blocked.get(pos) ?? new Set<number>();
    indices.add(det);
    blocked.set(pos, indices);
  }
  const byFrame = new Map<number, Map<number, IdentityLabel | null>>();
  const displaced = new Map<number, Set<number>>();
  for (const label of labels) {
    if (blocked.get(label.pos)?.has(label.det)) continue;
    if (!Number.isInteger(label.dancer) || label.dancer < 1 || label.dancer > expectedPeople) continue;
    let dancers = byFrame.get(label.pos);
    if (!dancers) {
      dancers = new Map();
      byFrame.set(label.pos, dancers);
    }
    // 同一帧同一编号出现两次时都不用（不猜是哪一个）。
    dancers.set(label.dancer, dancers.has(label.dancer) ? null : label);
    if (label.frameOnly && label.displacedDancer !== undefined) {
      const ids = displaced.get(label.pos) ?? new Set<number>();
      ids.add(label.displacedDancer);
      displaced.set(label.pos, ids);
    }
  }
  const frames = detection.frames;
  const ghost = staticEdgeGhosts(detection);
  const lookup = (pos: number, dancer: number, borrowing = false) => {
    const label = byFrame.get(pos)?.get(dancer);
    if (!label || (borrowing && label.frameOnly)) return undefined;
    const found = frames[pos]?.detections[label.det];
    return found && !ghost(found.bbox) ? { found, pos, label } : undefined;
  };

  const output: NativePoseFrameDetection[] = [];
  let nextSampleTime = -Infinity;
  for (let pos = 0; pos < frames.length; pos += 1) {
    const frame = frames[pos];
    if (frame.timestamp + 1e-6 < nextSampleTime) continue;
    nextSampleTime = (Math.floor(frame.timestamp * sampleFps + 1e-6) + 1) / sampleFps;
    const denied = [...(blocked.get(pos) ?? [])].flatMap((det) => frame.detections[det] ?? []);
    const persons: NativePosePerson[] = [];
    for (let dancer = 1; dancer <= expectedPeople; dancer += 1) {
      let found = lookup(pos, dancer);
      if (!found && displaced.get(pos)?.has(dancer)) continue;
      for (let offset = 1; !found; offset += 1) {
        const before = pos - offset;
        const after = pos + offset;
        const beforeOk = before >= 0 && frame.timestamp - frames[before].timestamp <= NEIGHBOUR_SECONDS + 1e-9;
        const afterOk = after < frames.length && frames[after].timestamp - frame.timestamp <= NEIGHBOUR_SECONDS + 1e-9;
        if (!beforeOk && !afterOk) break;
        found = (beforeOk ? lookup(before, dancer, true) : undefined) ?? (afterOk ? lookup(after, dancer, true) : undefined);
      }
      if (found && (found.pos === pos || !denied.some((d) => boxIou(d.bbox, found.found.bbox) > FILL_SAME_BOX_IOU))) {
        const confidence = Number.isFinite(found.label.mergeTime) ? INFERRED_IDENTITY_CONFIDENCE : 1;
        const person = personOf(dancer, found.found, confidence, found.pos === pos ? "own" : "borrowed");
        if (found.pos !== pos) borrowed?.add(person);
        persons.push(person);
      }
    }
    output.push({
      timestamp: frame.timestamp,
      imageSize: { ...detection.imageSize },
      detectionCount: frame.detections.length,
      rawDetectionCount: frame.detections.length,
      detectionCandidates: frame.detections.filter((item, det) => !blocked.get(pos)?.has(det) && !ghost(item.bbox)).map((item) => ({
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

/** 检查页这一刻能显示的采样帧。两帧同样近时留第一帧，漏采时不借远处的编号牌。 */
export function reviewFrameAt(
  frames: readonly NativePoseFrameDetection[], time: number, sampleFps: number,
): NativePoseFrameDetection | null {
  if (!Number.isFinite(time) || !Number.isFinite(sampleFps) || sampleFps <= 0) return null;
  let nearest: NativePoseFrameDetection | null = null;
  let distance = Infinity;
  for (const frame of frames) {
    const delta = Math.abs(frame.timestamp - time);
    if (delta < distance) {
      nearest = frame;
      distance = delta;
    }
  }
  return distance <= 0.55 / sampleFps ? nearest : null;
}

const FILL_MIN_SCORE = 0.5;

const FILL_SAME_BOX_IOU = 0.5;

/** 站定段外借来的编号不能单独证明本段见过这个人。旧档没存候选框时维持原判断。 */
export function supportsFallbackPosition(frame: NativePoseFrameDetection, dancerId: number): boolean {
  const boxes = frame.detectionCandidates;
  if (!boxes?.length) return true;
  const owner = frame.persons.find(p => p.targetDancerId === dancerId);
  if (!owner?.bbox) return true;
  // 真框可能被遮挡或得分低。只在借框时要求附近另有独立、足够清晰的候选。
  const occupied = (bbox: NativePosePerson["bbox"], exact: boolean) => frame.persons.some(p =>
    p !== owner && p.bbox && (exact ? boxIou(p.bbox, bbox) === 1 : boxIou(p.bbox, bbox) > FILL_SAME_BOX_IOU));
  const exact = boxes.filter(b => b.bbox && boxIou(owner.bbox, b.bbox) === 1);
  if (exact.length) return exact.length === 1 && !occupied(owner.bbox, true);
  const nearby = boxes.filter(b => b.bbox && b.confidence >= ELIMINATION_TRACK_MIN_SCORE &&
    boxIou(owner.bbox, b.bbox) > FILL_SAME_BOX_IOU && !occupied(b.bbox, false));
  return nearby.length === 1;
}

/**
 * 排除法首尾矛盾检查（审查第 1 轮必须改 2，不再只看前后 1 秒）：补号链的第一个框和这个人此前最后一次真实编号、
 * 最后一个框和此后第一次真实编号比，脚点距离超过 (ELIMINATION_CONTRADICTION_BASE_HEIGHTS +
 * ELIMINATION_CONTRADICTION_SPEED_HEIGHTS × 间隔秒数) 个人高就算走不过去，整条不补。
 * 2.5 人高 / 秒和补号链逐帧接续（ELIMINATION_TRACK_MAX_SPEED_HEIGHTS）同一口径；0.5 人高容纳框边缘抖动和脚点换脚。
 */
export const ELIMINATION_CONTRADICTION_BASE_HEIGHTS = 0.5;
export const ELIMINATION_CONTRADICTION_SPEED_HEIGHTS = 2.5;
/**
 * 一条补号链至少这么多帧（App 采样 10 帧 / 秒，约 0.5 秒）才补：单帧镜面反光、场边误检成不了链。
 * 口径按时长（审查第 2 轮 S3、S19）：链要占满 ELIMINATION_TRACK_MIN_SPAN_SECONDS 秒的采样格，
 * 即 round(0.4 × 采样率) + 1 帧，至少 2 帧、不封顶：10 帧 / 秒 5 帧，5 帧 / 秒 3 帧，每秒 1 帧 2 帧，30 帧 / 秒 13 帧。
 * 帧数按采样率（sampleFps）折算、按帧计数，不看实际时间戳差：25 / 24 / 15 帧 / 秒的源视频按 10 Hz 抽出来，
 * 相邻间隔是 0.12 / 0.08 这样交替的，按帧数算不受影响。中断上限也放宽到 1.5 个采样间隔，见 fillUnlabelledByElimination。
 */
export const ELIMINATION_TRACK_MIN_FRAMES = 5;
/** ELIMINATION_TRACK_MIN_FRAMES 帧在 10 帧 / 秒下首尾跨的时长（秒）：别的采样率按它折算帧数。 */
export const ELIMINATION_TRACK_MIN_SPAN_SECONDS = 0.4;

/**
 * 抽样帧的采样间隔（秒）：知道采样率就是 1 / sampleFps；不知道时用总时长 ÷ (帧数 − 1)。
 * 不取相邻帧时间差的中位数（审查第 2 轮 S3）：25 或 15 帧 / 秒的源视频按 10 Hz 抽出来，间隔 0.12 / 0.08（0.133 / 0.067）
 * 各占一半，中位数随帧数奇偶在两种值之间翻；总时长 ÷ (帧数 − 1) 正好是 0.1。帧不到 2 个或时长不是正数时按 0.1。
 */
export function samplingStepOf(frames: ReadonlyArray<{ timestamp: number }>, sampleFps?: number): number {
  if (sampleFps !== undefined && Number.isFinite(sampleFps) && sampleFps > 0) return 1 / sampleFps;
  if (frames.length < 2) return 0.1;
  let first = Infinity;
  let last = -Infinity;
  for (const frame of frames) {
    if (!Number.isFinite(frame.timestamp)) continue;
    first = Math.min(first, frame.timestamp);
    last = Math.max(last, frame.timestamp);
  }
  const span = last - first;
  return span > 1e-6 ? span / (frames.length - 1) : 0.1;
}

/** 按采样间隔 step 折算的补号链最少帧数（见 ELIMINATION_TRACK_MIN_FRAMES）。 */
export function eliminationMinFrames(step: number): number {
  return Math.max(2, Math.round(ELIMINATION_TRACK_MIN_SPAN_SECONDS / step + 1e-9) + 1);
}

/**
 * 审查第 2 轮 S6：已编号的人能不能一一配上这一帧不同的强框（IoU > FILL_SAME_BOX_IOU）。
 * 配不上的人用的是从邻帧借来的旧框（buildIdentityPoseFrames 借前后 0.25 秒内的框），或者自己的框太弱。
 * 这时「框数 = 人数、已编号少 1 个」可能是凑巧对上的：他自己的真框没编号，会被当成缺的那个人。
 * 二分图匹配（增广路），人数 ≤ 15，开销可以忽略。
 */
function labelledPairOneToOne(persons: NativePosePerson[], boxes: Array<{ bbox?: NativePosePerson["bbox"] }>): boolean {
  const edges = persons.map((person) => person.bbox
    ? boxes.flatMap((box, j) => (box.bbox && boxIou(person.bbox, box.bbox) > FILL_SAME_BOX_IOU ? [j] : []))
    : []);
  const owner = new Array<number>(boxes.length).fill(-1);
  const assign = (i: number, seen: boolean[]): boolean => {
    for (const j of edges[i]) {
      if (seen[j]) continue;
      seen[j] = true;
      if (owner[j] < 0 || assign(owner[j], seen)) {
        owner[j] = i;
        return true;
      }
    }
    return false;
  };
  return persons.every((_, i) => assign(i, new Array<boolean>(boxes.length).fill(false)));
}

export function boxIou(a: NativePosePerson["bbox"], b: NativePosePerson["bbox"]): number {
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
 * 派活单 C1：整段排除法的门限。
 * - 补号的框分数每帧都要 ≥ ELIMINATION_TRACK_MIN_SCORE；
 * - 和每个已编号的框 IoU ≤ ELIMINATION_TRACK_MAX_IOU（不和别人叠在一起）；
 * - 框高在同帧中位框高的 ELIMINATION_TRACK_HEIGHT_RANGE 以内（不是半个身子、不是叠成一团的大框）；
 * - 逐帧接得上：和上一次补的框 IoU ≥ ELIMINATION_TRACK_LINK_IOU，或脚点步速 ≤ ELIMINATION_TRACK_MAX_SPEED_HEIGHTS 人高 / 秒；
 * - 中断（这一帧还是只缺这一个人，但没有合格的框）超过 ELIMINATION_TRACK_MAX_GAP_SECONDS 就截断。
 */
export const ELIMINATION_TRACK_MIN_SCORE = 0.8;
export const ELIMINATION_TRACK_MAX_IOU = 0.3;
export const ELIMINATION_TRACK_HEIGHT_RANGE: readonly [number, number] = [0.7, 1.4];
export const ELIMINATION_TRACK_LINK_IOU = 0.3;
export const ELIMINATION_TRACK_MAX_SPEED_HEIGHTS = 2.5;
export const ELIMINATION_TRACK_MAX_GAP_SECONDS = 0.3;

type FillCandidate = NonNullable<NativePoseFrameDetection["detectionCandidates"]>[number];

/**
 * 排除法补号（派活单 C1：整段版）。
 * 一段连续时间里恰好缺 1 个编号、恰好有 1 个没编号的框时，这个框就是缺的那个人。条件（每帧都要满足）：
 * - 恰好缺 1 个编号；没编号的框（分数 ≥ 0.5、和已编号的框不是同一个框）恰好 1 个；
 * - 这个框分数 ≥ 0.8，和所有已编号的框 IoU ≤ 0.3，框高在同帧中位框高的 0.7–1.4 倍；
 * - 和上一帧补的框接得上：IoU ≥ 0.3，或脚点步速 ≤ 2.5 人高 / 秒。
 * - 这一帧分数 ≥ 0.5 的框正好等于人数、已编号的人正好少 1 个（审查第 1 轮必须改 2：4 个框的帧里，没编号的那个框
 *   可能是别人的真框——他的号借的是邻帧的旧框——不能硬补成第 5 个人）；
 * - 而且每个已编号的人的框都一一配得上这一帧一个不同的强框（IoU > 0.5，审查第 2 轮 S6）：框数凑巧对上、但有人的号借的是
 *   旧框时，他自己的真框没编号，会被当成缺的那个人。配不上的帧和上一条一样算中断。
 * 遇到缺 2 人、多出第二个没编号的框、中断超过 0.3 秒，补号在那里截断；接不上就另起一条。
 * 一条至少 ELIMINATION_TRACK_MIN_FRAMES 帧（约 0.5 秒）才补，单帧误检成不了链。
 * 采样间隔按 sampleFps 折算（不传时用总时长 ÷ (帧数 − 1)，见 samplingStepOf）：中断上限 max(0.3 秒, 1.5 个间隔)，
 * 最少帧数 round(0.4 秒 ÷ 间隔) + 1、至少 2 帧（eliminationMinFrames）。
 * 满足就整条补上，不再只补 1 秒（未命名编舞(5) 卡 5：4 号 27.5–43.2 秒每帧都有一个没编号的强框，原来只补到最后一个真实编号后 1 秒）。
 * 首尾矛盾整条不补：这一条第一个框和这个人此前最后一次真实编号（识别阶段给的，不含排除法补的）、最后一个框和此后第一次
 * 真实编号比，不论隔多久，远到走不过去（超过 (ELIMINATION_CONTRADICTION_BASE_HEIGHTS +
 * ELIMINATION_CONTRADICTION_SPEED_HEIGHTS × 间隔) 个人高）就不是他。
 * 补出来的人身份置信度记 GUESSED_IDENTITY_CONFIDENCE，所在队形一律标「待确认」（autoFormationAnalysis guessedDancers）。
 * 补出来的结果不当已知位置，不会再拿去接别的一条（不级联）。
 */
export function fillUnlabelledByElimination(
  frames: NativePoseFrameDetection[],
  expectedPeople: number,
  /** 抽样帧的采样率（App 是 ANALYSIS_SAMPLE_FPS，回放是 .dance 里存的 sampleFps）；不传时按总时长 ÷ (帧数 − 1) 估。 */
  sampleFps?: number,
): NativePoseFrameDetection[] {
  const sorted = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  // 采样间隔：10 帧 / 秒时中断上限 0.3 秒、至少 5 帧；别的采样率按间隔折算（至少 2 帧）。
  const step = samplingStepOf(sorted, sampleFps);
  const maxGap = Math.max(ELIMINATION_TRACK_MAX_GAP_SECONDS, 1.5 * step);
  const minFrames = eliminationMinFrames(step);

  // 仅收集非排除法（原始认人阶段给出）的已知位置轨迹，按舞者分桶，绝不掺入本轮补出的结果
  const knownByDancer = new Map<number, KnownAnchorObs[]>();
  for (const frame of sorted) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      if (person.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6) continue;
      const height = Math.max(person.bbox.y2 - person.bbox.y1, 1);
      const gp = groundPointOf(person);
      const obs: KnownAnchorObs = { timestamp: frame.timestamp, x: gp.x, y: gp.y, height };
      const list = knownByDancer.get(person.targetDancerId);
      if (list) list.push(obs);
      else knownByDancer.set(person.targetDancerId, [obs]);
    }
  }

  const plausibleStep = (obs: KnownAnchorObs, timestamp: number, candidate: FillCandidate): boolean => {
    const gp = groundPointOf(candidate as Parameters<typeof groundPointOf>[0]);
    const dt = Math.abs(timestamp - obs.timestamp);
    const h = Math.max(candidate.bbox!.y2 - candidate.bbox!.y1, obs.height, 1);
    return Math.hypot(gp.x - obs.x, gp.y - obs.y) <=
      (ELIMINATION_CONTRADICTION_BASE_HEIGHTS + ELIMINATION_CONTRADICTION_SPEED_HEIGHTS * dt) * h + 1e-6;
  };
  /**
   * 防固化对调护栏（2026-12-15 派活单 A）：检查补号链首前 / 链尾后紧邻帧（<= maxGap）里，
   * 是否有“另一位高把握度舞者”刚占着这个空框（IoU > 0.5），而在链边界帧上该舞者已跳到别处
   * （与空框脱离且自身两帧间发生非连续跳变）——这说明上游刚发生过串号/对调，不能把该舞者原来的框硬补给缺号的人；
   * 若对方只是在链结束后平滑走近空框（如 ITZY 33.2→33.4s），则不误拦。
   */
  const claimedByOtherAtBoundary = (
    dancer: number,
    boundaryIndex: number,
    candidate: FillCandidate,
    before: boolean,
  ): boolean => {
    const boundaryFrame = sorted[boundaryIndex];
    const candBox = candidate.bbox!;
    const dir = before ? -1 : 1;
    for (let j = boundaryIndex + dir; j >= 0 && j < sorted.length; j += dir) {
      const dt = Math.abs(boundaryFrame.timestamp - sorted[j].timestamp);
      if (dt > maxGap + 1e-6) break;
      for (const other of sorted[j].persons) {
        if (other.targetDancerId === undefined || other.targetDancerId === dancer) continue;
        if (other.identityConfidence < 1 - 1e-6) continue;
        if (boxIou(other.bbox, candBox) <= FILL_SAME_BOX_IOU) continue;
        const otherAtBoundary = boundaryFrame.persons.find((p) => p.targetDancerId === other.targetDancerId);
        if (!otherAtBoundary) continue;
        const h = Math.max(other.bbox.y2 - other.bbox.y1, otherAtBoundary.bbox.y2 - otherAtBoundary.bbox.y1, 1);
        const gpA = groundPointOf(other);
        const gpB = groundPointOf(otherAtBoundary);
        const jumped = boxIou(other.bbox, otherAtBoundary.bbox) < 0.2 &&
          Math.hypot(gpB.x - gpA.x, gpB.y - gpA.y) > ELIMINATION_CONTRADICTION_BASE_HEIGHTS * h;
        if (jumped) return true;
      }
    }
    return false;
  };
  /** 这一条开头（before = true）前最后一次 / 结尾后第一次这个人的真实编号，离这一条的框远到走不过去：这一条不是他。 */
  const contradicted = (dancer: number, timestamp: number, candidate: FillCandidate, before: boolean): boolean => {
    const track = knownByDancer.get(dancer);
    if (!track) return false;
    // track 按时间升序：二分找第一个晚于 timestamp 的（不复制、不反转整曲轨迹）。
    let lo = 0;
    let hi = track.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (track[mid].timestamp <= timestamp + 1e-6) lo = mid + 1; else hi = mid;
    }
    let near: KnownAnchorObs | undefined;
    if (before) {
      for (let i = lo - 1; i >= 0 && !near; i -= 1) if (track[i].timestamp < timestamp - 1e-6) near = track[i];
    } else {
      near = track[lo];
    }
    return near !== undefined && !plausibleStep(near, timestamp, candidate);
  };

  type Item = { index: number; candidate: FillCandidate };
  type Chain = { dancer: number; items: Item[] };
  const chains: Chain[] = [];
  let open: Chain | null = null;
  const close = () => {
    if (open) chains.push(open);
    open = null;
  };
  const linked = (prev: Item, next: Item): boolean => {
    const a = prev.candidate.bbox!;
    const b = next.candidate.bbox!;
    if (boxIou(a, b) >= ELIMINATION_TRACK_LINK_IOU) return true;
    const dt = sorted[next.index].timestamp - sorted[prev.index].timestamp;
    if (!(dt > 0)) return false;
    const pa = groundPointOf(prev.candidate as Parameters<typeof groundPointOf>[0]);
    const pb = groundPointOf(next.candidate as Parameters<typeof groundPointOf>[0]);
    const h = Math.max(a.y2 - a.y1, b.y2 - b.y1, 1);
    return Math.hypot(pb.x - pa.x, pb.y - pa.y) / dt / h <= ELIMINATION_TRACK_MAX_SPEED_HEIGHTS + 1e-9;
  };

  sorted.forEach((frame, index) => {
    const present = new Set(frame.persons.map((person) => person.targetDancerId));
    const missing: number[] = [];
    for (let dancer = 1; dancer <= expectedPeople; dancer += 1) {
      if (!present.has(dancer)) missing.push(dancer);
    }
    const lastTime = open ? sorted[open.items[open.items.length - 1].index].timestamp : NaN;
    // 全员到齐：这个人回来了，这一条结束。缺 2 人以上：截断。
    if (missing.length !== 1) {
      close();
      return;
    }
    const strong = (frame.detectionCandidates ?? []).filter((candidate) =>
      candidate.confidence >= FILL_MIN_SCORE && candidate.bbox && candidate.footPoint);
    const free = strong.filter((candidate) =>
      !frame.persons.some((person) => boxIou(person.bbox, candidate.bbox!) > FILL_SAME_BOX_IOU));
    // 多出第二个没编号的框：分不清哪个是他，截断。
    if (free.length >= 2) {
      close();
      return;
    }
    const dancer = missing[0];
    if (open && open.dancer !== dancer) close();
    // 框数正好等于人数、已编号的正好少 1 个、已编号的人把握度都为 1（不含并框后推断 0.8 或已猜号）且一一配得上自己的强框，
    // 这个没编号的框才可能是缺的那个人；否则这一帧算中断。
    const peersConfident = frame.persons.every((person) => person.identityConfidence >= 1 - 1e-6);
    const countsAddUp = peersConfident && strong.length === expectedPeople && frame.persons.length + 1 === expectedPeople &&
      labelledPairOneToOne(frame.persons, strong);
    const candidate = countsAddUp ? free[0] : undefined;
    const heights = [...strong.map((item) => item.bbox!.y2 - item.bbox!.y1), ...frame.persons.map((person) => person.bbox.y2 - person.bbox.y1)]
      .filter((h) => h > 0);
    const medianHeight = heights.length > 0 ? median(heights) : 0;
    const qualifies = candidate !== undefined && candidate.confidence >= ELIMINATION_TRACK_MIN_SCORE - 1e-9 &&
      frame.persons.every((person) => boxIou(person.bbox, candidate.bbox!) <= ELIMINATION_TRACK_MAX_IOU + 1e-9) &&
      medianHeight > 0 &&
      (candidate.bbox!.y2 - candidate.bbox!.y1) / medianHeight >= ELIMINATION_TRACK_HEIGHT_RANGE[0] - 1e-9 &&
      (candidate.bbox!.y2 - candidate.bbox!.y1) / medianHeight <= ELIMINATION_TRACK_HEIGHT_RANGE[1] + 1e-9;
    if (!qualifies) {
      // 中断：还是只缺这一个人，但这一帧没有合格的框。中断超过 0.3 秒截断。
      if (open && frame.timestamp - lastTime > maxGap + 1e-6) close();
      return;
    }
    const item: Item = { index, candidate };
    if (open && frame.timestamp - lastTime <= maxGap + 1e-6 &&
        linked(open.items[open.items.length - 1], item)) {
      open.items.push(item);
      return;
    }
    close();
    open = { dancer, items: [item] };
  });
  close();

  const fills = new Map<number, { dancer: number; candidate: FillCandidate }>();
  for (const chain of chains) {
    if (chain.items.length < minFrames) continue;
    const first = chain.items[0];
    const last = chain.items[chain.items.length - 1];
    if (contradicted(chain.dancer, sorted[first.index].timestamp, first.candidate, true) ||
        contradicted(chain.dancer, sorted[last.index].timestamp, last.candidate, false) ||
        claimedByOtherAtBoundary(chain.dancer, first.index, first.candidate, true) ||
        claimedByOtherAtBoundary(chain.dancer, last.index, last.candidate, false)) continue;
    for (const item of chain.items) fills.set(item.index, { dancer: chain.dancer, candidate: item.candidate });
  }

  return sorted.map((frame, index) => {
    const fill = fills.get(index);
    if (!fill) return frame;
    const { dancer, candidate } = fill;
    const gp = groundPointOf(candidate as Parameters<typeof groundPointOf>[0]);
    const filled: NativePosePerson = {
      targetDancerId: dancer,
      trackId: `dancer-${dancer}`,
      trackingState: "tracked",
      identityConfidence: GUESSED_IDENTITY_CONFIDENCE,
      confidence: candidate.confidence,
      keypoints: candidate.keypoints ? candidate.keypoints.map((point) => ({ ...point })) : [],
      footPoint: { x: gp.x, y: gp.y },
      bbox: { ...candidate.bbox! },
      needsReview: false,
      boxSource: "own",
    };
    const persons = [...frame.persons, filled].sort((a, b) => (a.targetDancerId ?? 0) - (b.targetDancerId ?? 0));
    return { ...frame, persons, needsReview: persons.length < expectedPeople };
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
export { OCCLUDED_DEPTH_MARGIN };

export function frameAllValidBoxes(frame: NativePoseFrameDetection): NativePosePerson["bbox"][] {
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
  person: Pick<NativePosePerson, "bbox"> & Partial<Pick<NativePosePerson, "trackingState">>,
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
