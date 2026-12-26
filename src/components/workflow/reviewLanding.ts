import { blockAtTime, type TimelineBlock } from "../../cv/formationTimeline";

/**
 * 换一份结果看（「现在的」↔「新识别的」）时停在哪：视频此刻正站着的那个队形，视频一动不动，前后只有站位不一样，才好比较。
 * 那一份里此刻没有站定的队形：半秒以内就有一个的，停在它身上，视频只挪到它的边上（两份的起止常常只差零点几秒）；
 * 隔得远的（只有一份里才有的队形），视频不动，页面照平时那样写「此刻没有站定的队形」。以前挪了好几秒，切回来时
 * 就回不到刚才在比的那个队形了。
 * 以前每切一次都从头挑：去「新识别的」落在第一个待确认的，回「现在的」落在队形 1（盲审第七轮 3.5 / 4.9）。
 */
export function landingAtTime(timeline: TimelineBlock[], time: number): { formationId: string; time: number } | null {
  const away = (block: { start: number; end: number }) => Math.max(block.start - time, time - block.end, 0);
  const nearest = timeline.reduce<(typeof timeline)[number] | null>((best, block) => best === null || away(block) < away(best) ? block : best, null);
  if (!nearest) return null;
  if (away(nearest) > 0.5) return { formationId: (blockAtTime(timeline, time) ?? nearest).formationId, time };
  const landed = away(nearest) === 0 ? time : time < nearest.start ? Math.min(nearest.start + 0.05, nearest.end) : nearest.end;
  return { formationId: nearest.formationId, time: landed };
}
