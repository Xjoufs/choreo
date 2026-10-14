import type { Formation, FormationReviewIssue } from "../../types/formation";
import { reviewIssueDancerId } from "../../state/formationReview";

export interface IdentityReviewDecision {
  dancerId: number;
  issueIds: string[];
  sourceTrackIds: string[];
  candidateDancerIds: number[];
  startTime: number;
  endTime: number;
  confidence: number;
}

export interface FormationDiagnosticSummary {
  issueCount: number;
  reasons: FormationReviewIssue["reason"][];
  startTime: number;
  endTime: number;
}

export interface FormationReviewGroup {
  formation: Formation;
  identityDecisions: IdentityReviewDecision[];
  diagnosticSummary: FormationDiagnosticSummary | null;
}

export interface FormationReviewPresentation {
  affectedFormationCount: number;
  groups: FormationReviewGroup[];
}

export function buildIdentityResolutionSteps(
  issueIds: string[],
  dancerId?: number,
  issues?: FormationReviewIssue[],
): Array<{ issueId: string; dancerId: number | undefined }> {
  let orderedIds = issueIds;
  if (dancerId !== undefined && issues) {
    const applicableId = issueIds.find((issueId) => issues.some((issue) =>
      issue.issueId === issueId && issue.status === "open" &&
      issue.reason === "identity-ambiguous" && issue.candidateDancerIds?.includes(dancerId),
    ));
    if (!applicableId) return [];
    orderedIds = [applicableId, ...issueIds.filter((issueId) => issueId !== applicableId)];
  }
  return orderedIds.map((issueId, index) => ({
    issueId,
    dancerId: index === 0 ? dancerId : undefined,
  }));
}

export function buildFormationReviewPresentation(
  formations: Formation[],
  videoDuration?: number,
): FormationReviewPresentation {
  const groups = formations.flatMap((formation): FormationReviewGroup[] => {
    const openIssues = (formation.reviewIssues ?? []).filter(
      (issue) => issue.status === "open",
    );
    if (!formation.needsReview && openIssues.length === 0) return [];

    const identityByDancer = new Map<number, IdentityReviewDecision>();
    const diagnosticIssues: FormationReviewIssue[] = [];
    const dancerIds = new Set(formation.dancers.map((dancer) => dancer.id));

    for (const issue of openIssues) {
      const dancerId = reviewIssueDancerId(formation.dancers, issue);
      const candidateDancerIds = uniqueSorted(issue.candidateDancerIds ?? []).filter(
        (candidateId) => candidateId !== dancerId && dancerIds.has(candidateId),
      );
      if (
        issue.reason !== "identity-ambiguous" ||
        dancerId === undefined ||
        !dancerIds.has(dancerId) ||
        candidateDancerIds.length === 0
      ) {
        diagnosticIssues.push(issue);
        continue;
      }

      const range = visibleRange(issue.startTime, issue.endTime, videoDuration);
      const existing = identityByDancer.get(dancerId);
      if (!existing) {
        identityByDancer.set(dancerId, {
          dancerId,
          issueIds: [issue.issueId],
          sourceTrackIds: uniqueSortedStrings(issue.sourceTrackIds),
          candidateDancerIds,
          startTime: range.startTime,
          endTime: range.endTime,
          confidence: issue.confidence,
        });
        continue;
      }

      existing.issueIds.push(issue.issueId);
      existing.sourceTrackIds = uniqueSortedStrings([
        ...existing.sourceTrackIds,
        ...issue.sourceTrackIds,
      ]);
      existing.candidateDancerIds = uniqueSorted([
        ...existing.candidateDancerIds,
        ...candidateDancerIds,
      ]);
      existing.startTime = Math.min(existing.startTime, range.startTime);
      existing.endTime = Math.max(existing.endTime, range.endTime);
      existing.confidence = Math.min(existing.confidence, issue.confidence);
    }

    const diagnosticSummary = diagnosticIssues.length > 0
      ? summarizeDiagnostics(diagnosticIssues, videoDuration)
      : null;

    return [{
      formation,
      identityDecisions: [...identityByDancer.values()].sort(
        (left, right) => left.dancerId - right.dancerId,
      ),
      diagnosticSummary,
    }];
  });

  return { affectedFormationCount: groups.length, groups };
}

export function countIdentityReviewDecisions(
  formations: Formation[],
  videoDuration?: number,
): number {
  return buildFormationReviewPresentation(formations, videoDuration).groups.reduce(
    (total, group) => total + group.identityDecisions.length,
    0,
  );
}

function summarizeDiagnostics(
  issues: FormationReviewIssue[],
  videoDuration?: number,
): FormationDiagnosticSummary {
  const ranges = issues.map((issue) =>
    visibleRange(issue.startTime, issue.endTime, videoDuration),
  );
  return {
    issueCount: issues.length,
    reasons: [...new Set(issues.map((issue) => issue.reason))].sort(),
    startTime: Math.min(...ranges.map((range) => range.startTime)),
    endTime: Math.max(...ranges.map((range) => range.endTime)),
  };
}

function visibleRange(
  rawStartTime: number,
  rawEndTime: number,
  videoDuration?: number,
): { startTime: number; endTime: number } {
  const maximum = Number.isFinite(videoDuration) && (videoDuration ?? 0) > 0
    ? videoDuration!
    : Number.POSITIVE_INFINITY;
  const startTime = clampTime(rawStartTime, maximum);
  const endTime = Math.max(startTime, clampTime(rawEndTime, maximum));
  return { startTime, endTime };
}

function clampTime(value: number, maximum: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(maximum, Math.max(0, value));
}

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values.filter(Number.isFinite))].sort((left, right) => left - right);
}

function uniqueSortedStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))].sort();
}
