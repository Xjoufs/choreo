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
