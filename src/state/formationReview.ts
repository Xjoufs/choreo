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
  if (selectedDancerId !== undefined) {
    const validChoice =
      issue.reason === "identity-ambiguous" &&
      issue.dancerId !== undefined &&
      (issue.candidateDancerIds?.includes(selectedDancerId) ?? false) &&
      item.dancers.some((dancer) => dancer.id === issue.dancerId) &&
      item.dancers.some((dancer) => dancer.id === selectedDancerId);
    if (!validChoice) return item;
  }

  const canChooseCandidate = selectedDancerId !== undefined;
  const shouldSwap =
    canChooseCandidate &&
    issue.dancerId !== selectedDancerId &&
    item.isManuallyEdited !== true;
  const dancers = shouldSwap
    ? swapDancerSlotAssignments(item.dancers, issue.dancerId!, selectedDancerId)
    : item.dancers;
  const reviewIssues = issues.map((candidate) =>
    candidate.issueId === payload.issueId
      ? {
          ...candidate,
          status: "resolved" as const,
          candidateDancerIds: canChooseCandidate
            ? [selectedDancerId!]
            : candidate.candidateDancerIds,
        }
      : candidate,
  );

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
