import type { AutoFormationAnalysisRun, IdentityCorrection, NativePoseBBox } from "../types/nativePose";

/**
 * 「几号是谁」的对照：每个编号一张小图，各自取自用户点名的某一刻，加上这个人在那一刻的人框。坐标都是 0–1。
 * 主人 2026-11-30：以前整排小图都取同一刻（编号最全、同样全取最早），那一刻大家挤在一起，小图里混着别人。
 * 现在每个人各自挑「最清楚、不和别人挡在一起」的那一刻。
 */
export interface DancerReference {
  imageSize: { width: number; height: number };
  /** 按编号排列（下标 0 是 1 号）：这个人在他那一刻的框；所有点名时刻里都没有这个人时为 null。 */
  dancerBoxes: Array<NativePoseBBox | null>;
  /** 按编号排列：这个人的小图取自哪一刻（秒）。 */
  dancerTimes: Array<number | null>;
  /** 用到的时刻，去重从小到大（取帧用）。 */
  times: number[];
}

type Frame = AutoFormationAnalysisRun["frames"][number];
type Box = { x1: number; y1: number; x2: number; y2: number };

/** 这个框被别的框盖住的比例（按这个框自己的面积算），0 = 谁也没挡着它。 */
function coveredShare(box: Box, others: Box[]): number {
  const area = Math.max(1e-6, (box.x2 - box.x1) * (box.y2 - box.y1));
  let worst = 0;
  for (const other of others) {
    const w = Math.min(box.x2, other.x2) - Math.max(box.x1, other.x1);
    const h = Math.min(box.y2, other.y2) - Math.max(box.y1, other.y1);
    if (w > 0 && h > 0) worst = Math.max(worst, (w * h) / area);
  }
  return worst;
}

function lessThan(a: number[], b: number[]): boolean {
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return a[index] < b[index];
  return false;
}

/** 左右离最近的人还有多远（按这个人的框宽算，最多算 2 个框宽）。 */
function clearance(box: Box, others: Box[]): number {
  const width = Math.max(1e-6, box.x2 - box.x1);
  let gap = 2 * width;
  for (const other of others) {
    const apart = Math.max(other.x1 - box.x2, box.x1 - other.x2, 0);
    gap = Math.min(gap, apart);
  }
  return gap / width;
}

/**
 * 整支舞里的 dancer 号，在 time 这一帧的逐帧编号里写的是几号。只有「只在这个队形里对调」过的时段两者不同：
 * 那是那一个队形自己的例外，小图是整支舞的，不跟着换（盲审第五轮第 1 条：点名那一刻正好落在被对调的队形里，
 * 小图整支舞都换了）。
 */
function numberShownAt(scoped: ReadonlyArray<IdentityCorrection>, time: number, dancer: number): number {
  return scoped.reduce((id, swap) =>
    time + 1e-6 < swap.time || (swap.endTime !== undefined && time + 1e-6 >= swap.endTime) ? id
      : id === swap.a ? swap.b : id === swap.b ? swap.a : id, dancer);
}

/**
 * time 这一帧里的 dancer 号，点名时点的是不是另一个人（之后被「从这里起对调」换过）。小图是拿来核对编号的，
 * 有没被换过的点名就用它：对调要是点错了，小图不能跟着一起错（盲审第八轮 1.3：把后半段对调到结尾以后，
 * 队形 1 的视频里红衣是 1 号，旁边的小图却是黄衣 1 号）。对调了又换回来的不算换过。
 */
function renumberedAt(corrections: ReadonlyArray<IdentityCorrection>, time: number, dancer: number): boolean {
  return corrections.reduceRight((id, swap) =>
    time + 1e-6 < swap.time || (swap.endTime !== undefined && time + 1e-6 >= swap.endTime) ? id
      : id === swap.a ? swap.b : id === swap.b ? swap.a : id, dancer) !== dancer;
}

/**
 * 从识别结果里取出每个人的对照小图：在用户点名的各个时刻里（编号是用户自己点的，可靠），
 * 先挑编号没被对调过的，再给每个人挑被别人挡得最少、离别人最远、框最完整（不贴画面边、个子最高）的那一刻。
 * 不是点名识别出来的结果、或者点名时刻都没有抽样帧时返回 null。
 */
export function buildDancerReference(run: AutoFormationAnalysisRun | null | undefined): DancerReference | null {
  const anchorTimes = run?.identity?.anchorTimes ?? [];
  if (!run || anchorTimes.length === 0 || !(run.sampleFps > 0)) return null;
  const frames: Frame[] = [];
  for (const time of anchorTimes) {
    const frame = run.frames.reduce<Frame | null>((nearest, item) =>
      !nearest || Math.abs(item.timestamp - time) < Math.abs(nearest.timestamp - time) ? item : nearest, null);
    if (!frame || Math.abs(frame.timestamp - time) > 0.6 / run.sampleFps) continue;
    if (!(frame.imageSize.width > 0) || !(frame.imageSize.height > 0)) continue;
    if (!frames.includes(frame)) frames.push(frame);
  }
  if (frames.length === 0) return null;
  const scoped = run.identity?.scopedSwaps ?? [];
  const corrections = run.identity?.corrections ?? [];
  const { width, height } = frames[0].imageSize;
  const dancerBoxes: Array<NativePoseBBox | null> = [];
  const dancerTimes: Array<number | null> = [];
  for (let dancer = 1; dancer <= run.expectedPeople; dancer += 1) {
    let best: { frame: Frame; box: Box; key: number[] } | null = null;
    for (const frame of frames) {
      const shown = numberShownAt(scoped, frame.timestamp, dancer);
      const person = frame.persons.find((item) => item.targetDancerId === shown && item.trackingState !== "lost");
      if (!person) continue;
      // 同一刻的所有检测框都算"别人"（包括没编号的伴舞），免得小图里混进人。
      const others = [...frame.persons.filter((item) => item !== person).map((item) => item.bbox),
        ...(frame.detectionCandidates ?? []).flatMap((item) => item.bbox && Math.abs(item.bbox.x1 - person.bbox.x1) + Math.abs(item.bbox.x2 - person.bbox.x2) > 2 ? [item.bbox] : [])];
      const fw = frame.imageSize.width || width;
      const touchesEdge = person.bbox.x1 <= 2 || person.bbox.x2 >= fw - 2 ? 1 : 0;
      // 排序键（小的好）：编号对调过没有、被挡比例（按 5% 分档，档内不细分）、贴边、离别人远近、个子高矮。
      const key = [
        renumberedAt(corrections, frame.timestamp, dancer) ? 1 : 0, Math.round(coveredShare(person.bbox, others) * 20), touchesEdge, -clearance(person.bbox, others), -(person.bbox.y2 - person.bbox.y1),
      ];
      if (!best || lessThan(key, best.key)) best = { frame, box: person.bbox, key };
    }
    if (!best) { dancerBoxes.push(null); dancerTimes.push(null); continue; }
    const fw = best.frame.imageSize.width || width;
    const fh = best.frame.imageSize.height || height;
    dancerBoxes.push({
      x1: Math.max(0, best.box.x1 / fw), y1: Math.max(0, best.box.y1 / fh),
      x2: Math.min(1, best.box.x2 / fw), y2: Math.min(1, best.box.y2 / fh),
    });
    dancerTimes.push(best.frame.timestamp);
  }
  if (dancerBoxes.every((box) => box === null)) return null;
  const times = [...new Set(dancerTimes.filter((time): time is number => time !== null))].sort((a, b) => a - b);
  return { imageSize: { width, height }, dancerBoxes, dancerTimes, times };
}
