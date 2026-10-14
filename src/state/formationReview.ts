import type {
  Formation,
  FormationDancer,
  FormationReviewIssue,
} from "../types/formation";

export interface ResolveFormationReviewIssuePayload {
  formationId: string;
  issueId: string;
  dancerId?: number;
}

type ReviewableItem = {
  dancers: FormationDancer[];
  reviewIssues?: FormationReviewIssue[];
  needsReview?: boolean;
  isManuallyEdited?: boolean;
};

export function reviewIssueDancerId(
  dancers: FormationDancer[],
  issue: FormationReviewIssue,
): number | undefined {
  const sourceTracks = [...new Set(issue.sourceTrackIds)];
  if (sourceTracks.length === 1) {
    const sourceDancer = dancers.find((dancer) => dancer.trackId === sourceTracks[0]);
    if (sourceDancer) return sourceDancer.id;
  }
  return issue.dancerId;
}

function assignment(dancer: FormationDancer) {
  return {
    x: dancer.x,
    y: dancer.y,
    depthLayer: dancer.depthLayer,
    depthUncertain: dancer.depthUncertain,
    trackId: dancer.trackId,
    trackingState: dancer.trackingState,
    identityConfidence: dancer.identityConfidence,
  };
}

export function swapDancerSlotAssignments(
  dancers: FormationDancer[],
  firstId: number,
  secondId: number,
): FormationDancer[] {
  const first = dancers.find((dancer) => dancer.id === firstId);
  const second = dancers.find((dancer) => dancer.id === secondId);
  if (!first || !second) return dancers;

  const firstAssignment = assignment(first);
  const secondAssignment = assignment(second);
  return dancers.map((dancer) => {
    if (dancer.id === firstId) return { ...dancer, ...secondAssignment };
    if (dancer.id === secondId) return { ...dancer, ...firstAssignment };
    return dancer;
  });
}

export function resolveReviewIssue<T extends ReviewableItem>(
  item: T,
  payload: Pick<ResolveFormationReviewIssuePayload, "issueId" | "dancerId">,
): T {
  const issues = item.reviewIssues;
  const issue = issues?.find((candidate) => candidate.issueId === payload.issueId);
  if (!issues || !issue || issue.status !== "open") return item;

  const selectedDancerId = payload.dancerId;
  const sourceDancerId = reviewIssueDancerId(item.dancers, issue);
  if (selectedDancerId !== undefined) {
    const validChoice =
      issue.reason === "identity-ambiguous" &&
      sourceDancerId !== undefined &&
      (issue.candidateDancerIds?.includes(selectedDancerId) ?? false) &&
      item.dancers.some((dancer) => dancer.id === sourceDancerId) &&
      item.dancers.some((dancer) => dancer.id === selectedDancerId);
    if (!validChoice) return item;
  }

  const canChooseCandidate = selectedDancerId !== undefined;
  const shouldSwap =
    canChooseCandidate &&
    sourceDancerId !== selectedDancerId;
  const dancers = shouldSwap
    ? swapDancerSlotAssignments(item.dancers, sourceDancerId!, selectedDancerId)
    : item.dancers;
  const reviewIssues = issues.map((candidate) => {
    const previousId = reviewIssueDancerId(item.dancers, candidate);
    // Evidence follows the physical assignment, not the numbered slot it left.
    const dancerId = shouldSwap
      ? previousId === sourceDancerId ? selectedDancerId
        : previousId === selectedDancerId ? sourceDancerId : previousId
      : previousId;
    const rebound = dancerId === candidate.dancerId ? candidate : { ...candidate, dancerId };
    return candidate.issueId === payload.issueId
      ? {
          ...rebound,
          status: "resolved" as const,
          candidateDancerIds: canChooseCandidate
            ? [selectedDancerId!]
            : candidate.candidateDancerIds,
        }
      : rebound;
  });

  return {
    ...item,
    dancers,
    reviewIssues,
    needsReview: reviewIssues.some((candidate) => candidate.status === "open"),
    ...("isManuallyEdited" in item && shouldSwap
      ? { isManuallyEdited: true }
      : {}),
  };
}

export function resolveFormationReviewIssue(
  formations: Formation[],
  payload: ResolveFormationReviewIssuePayload,
): Formation[] {
  let changed = false;
  const resolved = formations.map((formation) => {
    if (formation.formationId !== payload.formationId) return formation;
    const next = resolveReviewIssue(formation, payload);
    changed ||= next !== formation;
    return next;
  });
  return changed ? resolved : formations;
}

export function resolveAllReviewIssues<T extends ReviewableItem>(item: T): T {
  return {
    ...item,
    reviewIssues: item.reviewIssues?.map((issue) => ({
      ...issue,
      status: "resolved" as const,
    })),
    needsReview: false,
  };
}
