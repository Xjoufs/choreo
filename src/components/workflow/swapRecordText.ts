/** 检查页上怎么写对调：刚做完的那一句，和存在作品里的记录（重开以后也看得到，盲审第十轮 4.6）。纯函数，测试直接用。 */
import { tx } from "../../i18n/tx";
import { numberAndName, type DancerNames } from "../../text/dancerNames";
import type { IdentityCorrection } from "../../types/nativePose";
import { formatTime, formatTimeRange } from "../../utils/formatTime";

/** 「1 ↔ 2」；起了名字的写「1 小雨 ↔ 2 大伟」，和对调按钮上一样。 */
export function swapPairText(a: number, b: number, names: DancerNames): string {
  return `${numberAndName(a, names)} ↔ ${numberAndName(b, names)}`;
}

/** 「0:00–0:19」；换到结尾的写「0:19 到结尾」。 */
export function swapRangeText(time: number, endTime?: number): string {
  return endTime === undefined ? tx("{0} 到结尾", formatTime(time)) : formatTimeRange(time, endTime);
}

/**
 * 存着的对调里眼下还作数的，按做的先后。换了又原样换回来的去掉；「一直改到结尾」存的是首尾相接的两条，人看着是一次，合成一条。
 */
export function standingSwaps(swaps: readonly IdentityCorrection[]): IdentityCorrection[] {
  const out: IdentityCorrection[] = [];
  for (const swap of swaps) {
    const last = out[out.length - 1];
    const samePair = last !== undefined && Math.min(last.a, last.b) === Math.min(swap.a, swap.b) && Math.max(last.a, last.b) === Math.max(swap.a, swap.b);
    if (samePair && last.time === swap.time && last.endTime === swap.endTime) { out.pop(); continue; }
    if (samePair && last.endTime !== undefined && Math.abs(last.endTime - swap.time) < 1e-6) {
      const { endTime: _joined, ...start } = last;
      out[out.length - 1] = swap.endTime === undefined ? start : { ...start, endTime: swap.endTime };
      continue;
    }
    out.push(swap);
  }
  return out;
}

/** 最多列几次；再多只写最近的一次和一共几次。 */
const LISTED_SWAPS = 2;

/**
 * 整支舞的对调：是谁、哪一段。以前重开后只剩「已对调 1 次」，看不出换的是谁。
 * 一次一行，最后一行是最近的一次：「换回来」就放在它旁边，看得出换的是哪一次。
 */
export function describeStandingSwaps(standing: readonly IdentityCorrection[], names: DancerNames): string[] {
  const pair = (swap: IdentityCorrection) => swapPairText(swap.a, swap.b, names);
  const range = (swap: IdentityCorrection) => swapRangeText(swap.time, swap.endTime);
  if (standing.length <= LISTED_SWAPS) return standing.map((swap) => tx("{0} 对调过，{1}", pair(swap), range(swap)));
  const latest = standing[standing.length - 1];
  return [tx("共对调过 {0} 次，最近一次 {1}，{2}", standing.length, pair(latest), range(latest))];
}

/** 眼下这个队形里「只改这个队形」换过的，也是一次一行。 */
export function describeSwapsHere(standing: readonly IdentityCorrection[], names: DancerNames): string[] {
  return standing.map((swap) => tx("这个队形里 {0} 对调过", swapPairText(swap.a, swap.b, names)));
}
