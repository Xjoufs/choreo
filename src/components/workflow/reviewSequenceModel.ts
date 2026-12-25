import { blockAtTime, type TimelineBlock } from "../../cv/formationTimeline";
import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";

export type ReviewSequenceItem =
  | { type: "formation"; id: string; time: number; formation: Formation }
  | { type: "transition"; id: string; time: number; transition: FormationTransition };

/**
 * 检查页一项一项翻的顺序，和翻到每一项时视频跳到的时刻。
 * 时刻不压在视频长度以内：队形可以排在视频结束之后（Winter 2026-12-25），压回视频结尾的话，
 * 翻到那个队形时播放头落在前一个队形的时段里，页面又跟着跳回去。
 */
export function buildReviewSequence(
  formations: Formation[],
  transitions: FormationTransition[],
): ReviewSequenceItem[] {
  const uniqueFormations = new Map<string, { formation: Formation; index: number }>();
  formations.forEach((formation, index) => {
    if (!uniqueFormations.has(formation.formationId)) {
      uniqueFormations.set(formation.formationId, { formation, index });
    }
  });
  const orderedFormations = [...uniqueFormations.values()].sort((left, right) => {
    const timeDifference = navigationTime(left.formation.videoTime) - navigationTime(right.formation.videoTime);
    return timeDifference || left.index - right.index;
  });
  if (orderedFormations.length === 0) return [];

  const uniqueTransitions = new Map<string, FormationTransition>();
  for (const transition of transitions) {
    if (!uniqueTransitions.has(transition.transitionId)) {
      uniqueTransitions.set(transition.transitionId, transition);
    }
  }

  const items: ReviewSequenceItem[] = [];
  orderedFormations.forEach(({ formation }, index) => {
    items.push({ type: "formation", id: formation.formationId, time: navigationTime(formation.videoTime), formation });
    const nextFormation = orderedFormations[index + 1]?.formation;
    if (!nextFormation) return;
    const transition = [...uniqueTransitions.values()].find((candidate) =>
      candidate.fromFormationId === formation.formationId &&
      candidate.toFormationId === nextFormation.formationId,
    );
    if (!transition) return;
    const startTime = finiteOrZero(transition.startTime);
    const midpoint = startTime + (finiteOrZero(transition.endTime) - startTime) / 2;
    items.push({ type: "transition", id: transition.transitionId, time: navigationTime(midpoint), transition });
  });
  return items;
}

/**
 * 停着的那一项不在了，接下来停哪一项（`sequence` 不为空）。
 * - 只是它被删掉、其余的都还在：停在补上它位置的那一项（原来的下一项）；它原来是最后一项，就停在前一项。
 *   和编辑页删队形、任何列表里删一行一样，往前检查的人不会被送回已经看过的那一项。
 * - 整份结果换了（出现了以前没有的项）：停在时间上最近的那一项，视频不跳走。
 */
export function landingAfterRemoval<Item extends { id: string; time: number }>(
  sequence: Item[],
  last: { id: string; time: number; ids: string[] },
): Item {
  const known = new Set(last.ids);
  const position = last.ids.indexOf(last.id);
  if (position >= 0 && sequence.every((item) => known.has(item.id))) {
    const remaining = new Map(sequence.map((item) => [item.id, item]));
    const after = last.ids.slice(position + 1).find((id) => remaining.has(id));
    const before = last.ids.slice(0, position).reverse().find((id) => remaining.has(id));
    const neighbour = remaining.get(after ?? before ?? "");
    if (neighbour) return neighbour;
  }
  return sequence.reduce((best, item) => Math.abs(item.time - last.time) < Math.abs(best.time - last.time) ? item : best);
}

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

function navigationTime(value: number): number {
  return Math.max(0, finiteOrZero(value));
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
