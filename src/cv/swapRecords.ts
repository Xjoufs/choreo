/** 存下来的对调记录（整支舞的 corrections、只在一个队形里的 scopedSwaps）怎么读：几号经过这些对调以后是几号。 */
import type { IdentityCorrection, NativePoseFrameDetection } from "../types/nativePose";
import type { FormationDancer } from "../types/formation";

/**
 * 改错：从 time 起把 a 号和 b 号对调。其中一个编号在某帧没有人时，等于把另一个人改成这个编号。
 * 研究里的错认大多是交叉处互换，一次对调修一段。
 * endTime 给了只换 [time, endTime)（2026-11-30：默认换到这两人下一次被确认为止，见 nextConfirmationTime）；
 * 不给（或不是有限数、不晚于 time）= 换到结尾（以前的行为）。
 */
export function swapDancersFrom(
  frames: NativePoseFrameDetection[],
  time: number,
  a: number,
  b: number,
  endTime?: number,
): NativePoseFrameDetection[] {
  if (a === b) return frames;
  const end = validEndTime(time, endTime);
  return frames.map((frame) => {
    if (frame.timestamp + 1e-6 < time) return frame;
    if (end !== undefined && frame.timestamp + 1e-6 >= end) return frame;
    if (!frame.persons.some((person) => person.targetDancerId === a || person.targetDancerId === b)) return frame;
    return {
      ...frame,
      persons: frame.persons.map((person) => {
        if (person.targetDancerId !== a && person.targetDancerId !== b) return person;
        const next = person.targetDancerId === a ? b : a;
        return { ...person, targetDancerId: next, trackId: `dancer-${next}` };
      }),
    };
  });
}

/**
 * a 号与 b 号互换站位（位置、前后层、跟踪信息）；编号、名字、颜色不动。两人缺一个时原样返回。
 * trackId 是这个编号在逐帧结果里对应哪条轨迹（复核页靠它把编号贴到视频里的人身上）。只换队形、逐帧编号没动时它跟着站位走；
 * 这段时间的逐帧编号也一起换过（framesRenumbered）时，逐帧结果里的 trackId 已经跟着编号改了，这里就留在编号上，
 * 不然等于换了两次：这一段视频上的编号看起来没换，段外反而换了（盲审第五轮第 1 条）。
 */
export function swapDancerPlacement(dancers: FormationDancer[], a: number, b: number, framesRenumbered = false): FormationDancer[] {
  const da = dancers.find((d) => d.id === a);
  const db = dancers.find((d) => d.id === b);
  if (!da || !db || da.unidentified || db.unidentified) return dancers;
  const placement = (d: FormationDancer) => ({
    x: d.x, y: d.y, depthLayer: d.depthLayer, depthUncertain: d.depthUncertain,
    ...(framesRenumbered ? {} : { trackId: d.trackId }), trackingState: d.trackingState, identityConfidence: d.identityConfidence,
  });
  const clean = (d: FormationDancer) => {
    const out = { ...d } as Record<string, unknown>;
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    return out as unknown as FormationDancer;
  };
  return dancers.map((d) => d.id === a ? clean({ ...d, ...placement(db) })
    : d.id === b ? clean({ ...d, ...placement(da) }) : d);
}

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

/**
 * 存着的对调里眼下还作数的，按做的先后。换了又原样换回来的去掉；「一直改到结尾」存的是首尾相接的两条，人看着是一次，合成一条。
 * 一条是检查页换的、接着的一条是编辑页换的，不合：换回来的做法不一样。
 */
export function standingSwaps(swaps: readonly IdentityCorrection[]): IdentityCorrection[] {
  const out: IdentityCorrection[] = [];
  for (const swap of swaps) {
    const last = out[out.length - 1];
    const samePair = last !== undefined && Math.min(last.a, last.b) === Math.min(swap.a, swap.b) && Math.max(last.a, last.b) === Math.max(swap.a, swap.b);
    if (samePair && last.time === swap.time && last.endTime === swap.endTime) { out.pop(); continue; }
    if (samePair && last.endTime !== undefined && Math.abs(last.endTime - swap.time) < 1e-6 && !last.placed && !swap.placed) {
      out[out.length - 1] = { ...swap, time: last.time, a: last.a, b: last.b };
      continue;
    }
    out.push(swap);
  }
  return out;
}
