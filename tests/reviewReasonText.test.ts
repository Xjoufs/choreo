// 设计稿 R-01 / R-02：待确认原因的一行说明，被挡优先，编号最多写 2 个，确认后由 reducer 清空。
import assert from "node:assert/strict";
import test from "node:test";

import { describeReviewReason } from "../src/components/workflow/reviewReasonText";
import { normalizeReviewReasons } from "../src/services/storedAnalysisNormalization";
import { choreographyReducer, initialChoreographyState } from "../src/state/ChoreographyContext";

test("the review line names who was blocked or crouching, blocked first", () => {
  assert.equal(describeReviewReason(undefined), null);
  assert.equal(describeReviewReason([{ kind: "posture", dancerIds: [4] }, { kind: "occluded", dancerIds: [2] }]),
    "2 号当时被挡住了，位置是按相邻时刻补的，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "occluded", dancerIds: [3, 1], whole: true, wholeDancerIds: [1, 3] }]), "1、3 号一直被挡住，站位可能不准，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "posture", dancerIds: [1, 2, 5] }]), "多名舞者当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。");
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
test("审查第 2 轮 S7、S8：认人没把握（identity）也有一行说明，排在被挡、蹲下后面（收尾 F4 起也在形状后面）；存读盘保留", () => {
  assert.equal(describeReviewReason([{ kind: "identity", dancerIds: [4] }]), "4 号当时没认准，编号或站位是推断的，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "identity", dancerIds: [1, 3, 5] }]), "多名舞者当时没认准，编号或站位是推断的，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "identity", dancerIds: [4] }, { kind: "posture", dancerIds: [2] }]),
    "2 号当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。");
  assert.deepEqual(normalizeReviewReasons([{ kind: "identity", dancerIds: [3, 1, 3], whole: true }, { kind: "identity", dancerIds: [2] }]),
    [{ kind: "identity", dancerIds: [1, 2, 3] }]);
});

test("收尾 F4：自由队形同时带 shape 和 identity 时仍显示「按原样显示」那一行，identity 排在后面（phone-1 / 5 / 6 的三张自由队形）", () => {
  const shapeLine = "站位不太像常见队形，按原样显示，请核对一下。";
  // phone-5 144.6–155.53 那种：自由队形，2 号排除法补号。
  assert.equal(describeReviewReason([{ kind: "identity", dancerIds: [2] }, { kind: "shape", dancerIds: [1, 2, 3, 4, 5] }]), shapeLine);
  assert.equal(describeReviewReason([{ kind: "shape", dancerIds: [1, 2, 3] }, { kind: "identity", dancerIds: [3] }]), shapeLine);
  // 被挡、蹲下仍在形状前面（第 2 轮以前就是这样）。
  assert.equal(describeReviewReason([{ kind: "shape", dancerIds: [1, 2, 3] }, { kind: "occluded", dancerIds: [2] }]),
    "2 号当时被挡住了，位置是按相邻时刻补的，请核对一下。");
  // 没有形状原因时照旧显示 identity。
  assert.equal(describeReviewReason([{ kind: "identity", dancerIds: [4] }]), "4 号当时没认准，编号或站位是推断的，请核对一下。");
});

test("收尾 F4：合并进来的相邻几段里被挡 / 蹲下过（nearby）不说「当时」，排在最后；存读盘保留、只留编号", () => {
  assert.equal(describeReviewReason([{ kind: "nearby", dancerIds: [5] }]),
    "5 号在前后几秒里被挡住或在画面里明显变矮过，这里显示的是看得清的那一刻，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "nearby", dancerIds: [1, 2, 3, 4, 5] }]),
    "多名舞者在前后几秒里被挡住或在画面里明显变矮过，这里显示的是看得清的那一刻，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "nearby", dancerIds: [5] }, { kind: "identity", dancerIds: [2] }]),
    "2 号当时没认准，编号或站位是推断的，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "nearby", dancerIds: [5] }, { kind: "posture", dancerIds: [3] }]),
    "3 号当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。");
  assert.equal(describeReviewReason([{ kind: "nearby", dancerIds: [5] }, { kind: "shape", dancerIds: [1, 2, 3, 4, 5] }]),
    "站位不太像常见队形，按原样显示，请核对一下。");
  assert.deepEqual(normalizeReviewReasons([{ kind: "nearby", dancerIds: [5, 3], whole: true, wholeDancerIds: [5] }, { kind: "nearby", dancerIds: [1] }]),
    [{ kind: "nearby", dancerIds: [1, 3, 5] }]);
});

test("盲测第 2 轮 2.2：posture 量到的只是「画面里比自己前后几秒矮了一截」，提示不把它说成蹲下或弯腰", () => {
  // 测试者的三张：队形 2（0:08）1、6 号只是退到了后排、直立着；队形 3（0:14）4 号站在 3 号身后被挡住一部分；
  // 队形 4（0:22）六个人都站着。量的是这个人这一刻的身高估计不到他自己前后 5 秒里最高那一档的 0.75，蹲下只是其中一种可能。
  const lines = [
    describeReviewReason([{ kind: "posture", dancerIds: [6, 1] }]),
    describeReviewReason([{ kind: "posture", dancerIds: [4] }]),
    describeReviewReason([{ kind: "posture", dancerIds: [1, 2, 3, 4, 5, 6] }]),
    describeReviewReason([{ kind: "nearby", dancerIds: [4] }]),
    describeReviewReason([{ kind: "nearby", dancerIds: [1, 2, 3] }]),
  ];
  assert.equal(lines[0], "1、6 号当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。");
  assert.equal(lines[1], "4 号当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。");
  for (const line of lines) {
    assert.ok(line);
    assert.doesNotMatch(line, /在蹲下|弯腰|蹲下过/, "没量到的原因不能当成事实说");
    assert.match(line, /在画面里明显变矮/, "说的是量到的事");
  }
});
