// 设计稿 R-01 / R-02：待确认原因的一行说明，被挡优先，编号最多写 2 个，确认后由 reducer 清空。
import assert from "node:assert/strict";
import test from "node:test";

import { describeReviewReason } from "../src/components/workflow/reviewReasonText";
import { choreographyReducer, initialChoreographyState } from "../src/state/ChoreographyContext";

test("the review line names who was blocked or crouching, blocked first", () => {
  assert.equal(describeReviewReason(undefined), null);
  assert.equal(describeReviewReason([{ kind: "posture", dancerIds: [4] }, { kind: "occluded", dancerIds: [2] }]),
    "2 号当时被挡住了，位置是按相邻时刻补的，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "occluded", dancerIds: [3, 1], whole: true, wholeDancerIds: [1, 3] }]), "1、3 号一直被挡住，站位可能不准，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "posture", dancerIds: [1, 2, 5] }]), "多名舞者当时在蹲下或弯腰，站位可能偏，请核对一下。");
});

test("someone blocked the whole time is never described as filled in from nearby moments", () => {
  assert.equal(describeReviewReason([{ kind: "occluded", dancerIds: [2, 3], whole: true, wholeDancerIds: [2] }]), "2 号一直被挡住，站位可能不准，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "occluded", dancerIds: [2], whole: true }]), "2 号一直被挡住，站位可能不准，请核对一下。");
});

test("confirming a formation clears its review reasons", () => {
  const formation = { formationId: "f1", name: "F", videoTime: 1, dancers: [], needsReview: true,
    reviewReasons: [{ kind: "occluded" as const, dancerIds: [2] }] };
  const state = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: [formation] } };
  const next = choreographyReducer(state as any, { type: "CONFIRM_FORMATION_REVIEW", payload: "f1" } as any);
  assert.equal(next.choreography.formations[0].needsReview, false);
  assert.equal(next.choreography.formations[0].reviewReasons, undefined);
});
