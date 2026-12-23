/**
 * 派活单 D1.3：站位窗口里某人被前面的人挡掉一截（交叠 > OVERLAP_FOOT_THRESHOLD），框底不可信时，
 * 用同一段站定里他没被挡的帧补前后位置。这里是选帧和对齐的规则；补的是框底、地面深度还是舞台 y，
 * 哪些帧算候选（离段首尾多远、怎样算蹲下），由调用方给。
 */
import { median } from "../utils/collections";

/** 候选少于这么多帧就不补。 */
const REPAIR_MIN_SAMPLES = 3;
/** 姿态比（框高 ÷ 参考身高）到这个数算站直；站直的够 REPAIR_MIN_SAMPLES 帧就只用站直的。 */
const REPAIR_UPRIGHT_RATIO = 0.85;

/** 没被挡的样本够直接用了：至少 2 个；总共只有一两个样本时 1 个也算。 */
export function enoughCleanSamples(clean: number, total: number): boolean {
  return clean >= 2 || (clean > 0 && total <= 2);
}

/** 从候选帧里挑至多 limit 帧来补：先看站直，再看交叠小，再看离代表时刻近。不够补时返回空数组。 */
export function pickRepairSamples<T>(
  candidates: T[],
  limit: number,
  representativeTime: number,
  measure: (candidate: T) => { time: number; overlap: number; uprightRatio: number },
): T[] {
  if (candidates.length < REPAIR_MIN_SAMPLES) return [];
  const measured = candidates.map((candidate) => ({ candidate, ...measure(candidate) }));
  const upright = measured.filter((item) => item.uprightRatio >= REPAIR_UPRIGHT_RATIO);
  return [...(upright.length >= REPAIR_MIN_SAMPLES ? upright : measured)]
    .sort((a, b) =>
      a.overlap - b.overlap ||
      Math.abs(a.time - representativeTime) - Math.abs(b.time - representativeTime))
    .slice(0, limit)
    .map((item) => item.candidate);
}

/**
 * 把别的时刻量到的值换成站位窗口那一刻的：全组这段时间一起前后挪了多少，用窗口里没被挡的人（锚点）量出来加上。
 * valueOf 给出锚点在那个时刻的值；那时看不到他就返回 undefined。
 */
export function alignToAnchors(
  value: number,
  anchors: ReadonlyMap<number, number>,
  valueOf: (dancerId: number) => number | undefined,
): number {
  const shifts = [...anchors].flatMap(([dancerId, anchor]) => {
    const then = valueOf(dancerId);
    return then === undefined ? [] : [anchor - then];
  });
  return value + (shifts.length > 0 ? median(shifts) : 0);
}
