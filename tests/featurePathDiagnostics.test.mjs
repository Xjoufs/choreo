import assert from "node:assert/strict";
import test from "node:test";
import { compareCards, countUnmatchedLabels, countReviewedBackupLabels } from "../tools/pose-eval/featurePathDiagnostics.mjs";

test("只计人工复核的伴舞框，换号仍算，真人同帧带号不计", () => {
  const bbox = [10, 20, 30, 40];
  const frames = [2, null, 5].map((dancer, pts) => ({ pts, boxes: [
    { bbox, dancer }, { bbox: [11, 20, 30, 40], dancer: 1 },
  ] }));
  assert.deepEqual(countReviewedBackupLabels(frames, frames.map(f => [f.pts, bbox])), { reviewed: 3, labelled: 2 });
  assert.throws(() => countReviewedBackupLabels(frames, [[10, bbox]]), /Missing reviewed frame/);
});

test("带号但不包含可见真值点的框单独计数，跳过点名和不确定检查点", () => {
  const visible = { state: "visible", point_xy_norm: [0.2, 0.2] };
  const boxes = [{ dancer: 1, bboxNorm: [0.1, 0.1, 0.3, 0.3] },
    { dancer: 2, bboxNorm: [0.5, 0.5, 0.9, 0.9] },
    { dancer: null, bboxNorm: [0.6, 0.6, 0.9, 0.9] }];
  const counts = countUnmatchedLabels({
    truth: { checkpoints: [
      { pts: 0, dancers: { 1: visible } },
      { pts: 1.01, dancers: { 1: visible } },
      { pts: 2, dancers: { 1: visible, 2: { state: "uncertain" } } },
    ] },
    anchorFrameTimes: [0], scoredFrames: [0, 1, 2].map((pts) => ({ pts, boxes })),
  });
  assert.deepEqual(counts, { count: 1, labelled: 2, checkpoints: [{ pts: 1.01, labelled: 2, unmatched: [2] }] });
});

test("认可卡拆段、换模板、变待确认时逐张列出，不靠卡编号匹配", () => {
  const base = { segments: [{ id: "a", start: 1, end: 3, rep: 2 }],
    formations: [{ id: "a", templateId: "row" }] };
  const changed = { segments: [{ id: "z", start: 1, end: 2, rep: 1.5 }, { id: "b", start: 2, end: 3, rep: 2.5 }],
    formations: [{ id: "z", templateId: "row" }, { id: "b", templateId: "v", needsReview: true }] };
  const diff = compareCards(base, changed, [[1, 3]]);
  assert.equal(diff.approved[0].changed, true);
  assert.deepEqual(diff.approved[0].current.map((c) => [c.template, c.needsReview]), [["row", false], ["v", true]]);
  assert.equal(compareCards(base, base, [[1, 3]]).approved[0].changed, false);
});
