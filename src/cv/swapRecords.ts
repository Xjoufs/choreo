/** 存下来的对调记录（整支舞的 corrections、只在一个队形里的 scopedSwaps）怎么读：几号经过这些对调以后是几号。 */
import type { IdentityCorrection } from "../types/nativePose";

/** endTime 有效（有限、晚于 time）时返回它，否则 undefined（= 到结尾）。 */
export function validEndTime(time: number, endTime: number | undefined): number | undefined {
  return endTime !== undefined && Number.isFinite(endTime) && endTime > time + 1e-6 ? endTime : undefined;
}

/** 这次对调盖不盖得住 time 这一刻。没有终点的一直到结尾。 */
export function swapCovers(swap: IdentityCorrection, time: number): boolean {
  const end = validEndTime(swap.time, swap.endTime);
  return time + 1e-6 >= swap.time && (end === undefined || time + 1e-6 < end);
}

const through = (time: number) => (dancer: number, swap: IdentityCorrection): number =>
  !swapCovers(swap, time) ? dancer : dancer === swap.a ? swap.b : dancer === swap.b ? swap.a : dancer;

/** 对调以前是 dancer 号的人，在 time 这一刻换过以后是几号。 */
export function numberAfterSwaps(swaps: ReadonlyArray<IdentityCorrection>, time: number, dancer: number): number {
  return swaps.reduce(through(time), dancer);
}

/** 反过来：time 这一刻换过以后是 dancer 号的人，对调以前是几号。 */
export function numberBeforeSwaps(swaps: ReadonlyArray<IdentityCorrection>, time: number, dancer: number): number {
  return swaps.reduceRight(through(time), dancer);
}
