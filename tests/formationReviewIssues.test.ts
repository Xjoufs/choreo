import assert from "node:assert/strict";
import test from "node:test";
import { groupFormationReviewObservations } from "../src/cv/formationReviewIssues";

test("groups repeated low-confidence samples into one interval", () => {
  const issues = groupFormationReviewObservations([
    observation(1.0, 1, "low-confidence", 0.41, "track-a"),
    observation(1.5, 1, "low-confidence", 0.46, "track-a"),
    observation(2.0, 1, "low-confidence", 0.44, "track-b"),
  ], 2);

  assert.equal(issues.length, 1);
  assert.equal(issues[0].startTime, 1);
  assert.equal(issues[0].endTime, 2);
  assert.deepEqual(issues[0].sourceTrackIds, ["track-a", "track-b"]);
});

test("separates intervals when the sample gap is too large", () => {
  const issues = groupFormationReviewObservations([
    observation(1, 2, "missing-dancer", 0, "track-old"),
    observation(4, 2, "missing-dancer", 0, "track-old"),
  ], 1);

  assert.equal(issues.length, 2);
});

function observation(
  timestamp: number,
  dancerId: number,
  reason: "low-confidence" | "missing-dancer",
  confidence: number,
  sourceTrackId: string,
) {
  return { timestamp, dancerId, reason, confidence, sourceTrackId } as const;
}
