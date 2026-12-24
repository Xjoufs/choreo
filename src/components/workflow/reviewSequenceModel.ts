import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";

export type ReviewSequenceItem =
  | { type: "formation"; id: string; time: number; formation: Formation }
  | { type: "transition"; id: string; time: number; transition: FormationTransition };

export function buildReviewSequence(
  formations: Formation[],
  transitions: FormationTransition[],
  videoDuration?: number,
): ReviewSequenceItem[] {
  const uniqueFormations = new Map<string, { formation: Formation; index: number }>();
  formations.forEach((formation, index) => {
    if (!uniqueFormations.has(formation.formationId)) {
      uniqueFormations.set(formation.formationId, { formation, index });
    }
  });
  const orderedFormations = [...uniqueFormations.values()].sort((left, right) => {
    const timeDifference = navigationTime(left.formation.videoTime, videoDuration) -
      navigationTime(right.formation.videoTime, videoDuration);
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
    items.push({ type: "formation", id: formation.formationId, time: navigationTime(formation.videoTime, videoDuration), formation });
    const nextFormation = orderedFormations[index + 1]?.formation;
    if (!nextFormation) return;
    const transition = [...uniqueTransitions.values()].find((candidate) =>
      candidate.fromFormationId === formation.formationId &&
      candidate.toFormationId === nextFormation.formationId,
    );
    if (!transition) return;
    const startTime = finiteOrZero(transition.startTime);
    const midpoint = startTime + (finiteOrZero(transition.endTime) - startTime) / 2;
    items.push({ type: "transition", id: transition.transitionId, time: navigationTime(midpoint, videoDuration), transition });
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

function navigationTime(value: number, videoDuration?: number): number {
  const time = finiteOrZero(value);
  const maximum = Number.isFinite(videoDuration) && (videoDuration ?? 0) >= 0
    ? videoDuration!
    : Number.POSITIVE_INFINITY;
  return Math.min(maximum, Math.max(0, time));
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
