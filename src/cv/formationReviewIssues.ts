import type {
  FormationReviewIssue,
  FormationReviewReason,
} from "../types/formation";

export interface FormationReviewObservation {
  timestamp: number;
  dancerId?: number;
  reason: FormationReviewReason;
  confidence: number;
  candidateDancerIds?: number[];
  sourceTrackId: string;
}

export function groupFormationReviewObservations(
  observations: FormationReviewObservation[],
  sampleFps: number,
): FormationReviewIssue[] {
  const maxGap = 1.5 / Math.max(sampleFps, 0.1);
  const sorted = [...observations].sort((a, b) => a.timestamp - b.timestamp);
  const groups: FormationReviewObservation[][] = [];

  for (const observation of sorted) {
    const key = `${observation.dancerId ?? "unknown"}:${observation.reason}`;
    let current: FormationReviewObservation[] | undefined;
    for (let index = groups.length - 1; index >= 0; index -= 1) {
      const group = groups[index];
      const last = group[group.length - 1];
      const lastKey = `${last.dancerId ?? "unknown"}:${last.reason}`;
      if (lastKey === key && observation.timestamp - last.timestamp <= maxGap) {
        current = group;
        break;
      }
    }
    if (current) current.push(observation);
    else groups.push([observation]);
  }

  return groups.map((group) => {
    const first = group[0];
    const last = group[group.length - 1];
    const candidateDancerIds = uniqueNumbers(
      group.flatMap((item) => item.candidateDancerIds ?? []),
    );
    const issue: FormationReviewIssue = {
      issueId: `review-${first.dancerId ?? "unknown"}-${first.reason}-${round2(first.timestamp).toFixed(2)}`,
      dancerId: first.dancerId,
      startTime: round2(first.timestamp),
      endTime: round2(last.timestamp),
      reason: first.reason,
      confidence: round3(
        group.reduce((sum, item) => sum + item.confidence, 0) / group.length,
      ),
      sourceTrackIds: [...new Set(group.map((item) => item.sourceTrackId))],
      status: "open",
    };
    if (candidateDancerIds.length > 0) {
      issue.candidateDancerIds = candidateDancerIds;
    }
    return issue;
  });
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}
