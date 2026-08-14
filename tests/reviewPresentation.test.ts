import assert from "node:assert/strict";
import test from "node:test";

import {
  buildIdentityResolutionSteps,
  buildFormationReviewPresentation,
  toggleExpandedPreviewFormation,
} from "../src/components/workflow/reviewPresentation";
import type { Formation, FormationReviewIssue } from "../src/types/formation";

test("preview disclosure expands, collapses, and moves between formations", () => {
  assert.equal(toggleExpandedPreviewFormation(null, "formation-1"), "formation-1");
  assert.equal(toggleExpandedPreviewFormation("formation-1", "formation-1"), null);
  assert.equal(
    toggleExpandedPreviewFormation("formation-1", "formation-2"),
    "formation-2",
  );
});

test("a grouped identity correction swaps once and resolves duplicate evidence without re-swapping", () => {
  assert.deepEqual(
    buildIdentityResolutionSteps(["issue-a", "issue-b", "issue-c"], 2),
    [
      { issueId: "issue-a", dancerId: 2 },
      { issueId: "issue-b", dancerId: undefined },
      { issueId: "issue-c", dancerId: undefined },
    ],
  );
});

function issue(
  issueId: string,
  reason: FormationReviewIssue["reason"],
  dancerId: number,
  startTime: number,
  endTime: number,
  candidateDancerIds?: number[],
): FormationReviewIssue {
  return {
    issueId,
    reason,
    dancerId,
    startTime,
    endTime,
    candidateDancerIds,
    confidence: 0.4,
    sourceTrackIds: [`track-${dancerId}`],
    status: "open",
  };
}

function formation(
  formationId: string,
  reviewIssues: FormationReviewIssue[],
): Formation {
  return {
    formationId,
    name: formationId,
    videoTime: 1,
    dancers: [1, 2, 3, 4].map((id) => ({
      id,
      name: String(id),
      x: id * 20,
      y: 50,
    })),
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: true,
    reviewIssues,
  };
}

test("46 raw observations become formation-level summaries and bounded identity choices", () => {
  const rawIssues = Array.from({ length: 38 }, (_, index) =>
    issue(
      `quality-${index}`,
      index % 2 === 0 ? "low-confidence" : "missing-dancer",
      (index % 4) + 1,
      index,
      index + 4,
    ),
  );
  const identityIssues = Array.from({ length: 8 }, (_, index) =>
    issue(
      `identity-${index}`,
      "identity-ambiguous",
      (index % 4) + 1,
      10 + index,
      12 + index,
      [1, 2, 3, 4],
    ),
  );
  const formations = [
    formation("formation-1", [...rawIssues, ...identityIssues]),
    formation("formation-2", [issue("quality-second", "low-confidence", 1, 4, 8)]),
  ];

  const presentation = buildFormationReviewPresentation(formations, 36);

  assert.equal(presentation.affectedFormationCount, 2);
  assert.equal(presentation.groups.length, 2);
  assert.equal(presentation.groups[0].diagnosticSummary?.issueCount, 38);
  assert.equal(presentation.groups[0].identityDecisions.length, 4);
  assert.equal(presentation.groups[0].identityDecisions[0].issueIds.length, 2);
  assert.equal(
    presentation.groups[0].identityDecisions.every((decision) => decision.endTime <= 36),
    true,
  );
  assert.equal(formations[0].reviewIssues?.length, 46, "raw diagnostics stay untouched");
});

test("identity candidates deduplicate and visible ranges clamp deterministically", () => {
  const first = issue("late-a", "identity-ambiguous", 1, 35, 42, [3, 2, 2]);
  first.sourceTrackIds = ["track-b", "track-a"];
  const second = issue("late-b", "identity-ambiguous", 1, 36, 44, [2, 4]);
  second.sourceTrackIds = ["track-a", "track-c"];
  const presentation = buildFormationReviewPresentation([
    formation("formation-1", [
      first,
      second,
    ]),
  ], 36);
  const decision = presentation.groups[0].identityDecisions[0];

  assert.deepEqual(decision.issueIds, ["late-a", "late-b"]);
  assert.deepEqual(decision.candidateDancerIds, [2, 3, 4]);
  assert.deepEqual(decision.sourceTrackIds, ["track-a", "track-b", "track-c"]);
  assert.equal(decision.startTime, 35);
  assert.equal(decision.endTime, 36);
});

test("identity choices only include dancers that exist in the formation", () => {
  const presentation = buildFormationReviewPresentation([
    formation("formation-1", [
      issue("identity", "identity-ambiguous", 1, 4, 6, [1, 2, 99]),
    ]),
  ]);

  assert.deepEqual(
    presentation.groups[0].identityDecisions[0].candidateDancerIds,
    [2],
  );
});
