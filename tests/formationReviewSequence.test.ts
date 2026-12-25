import assert from "node:assert/strict";
import test from "node:test";

import {
  buildReviewSequence,
  landingAfterRemoval,
  type ReviewSequenceItem,
} from "../src/components/workflow/reviewSequenceModel";
import type { Formation } from "../src/types/formation";
import type { FormationTransition } from "../src/types/nativePose";

function formation(id: string, time: number): Formation {
  return {
    formationId: id,
    name: id,
    videoTime: time,
    dancers: [],
    isAIGenerated: true,
    isManuallyEdited: false,
  };
}

function transition(
  id: string,
  from: string,
  to: string,
  startTime: number,
  endTime: number,
): FormationTransition {
  return {
    transitionId: id,
    fromFormationId: from,
    toFormationId: to,
    startTime,
    endTime,
    duration: endTime - startTime,
    confidence: 0.8,
  };
}

function summary(items: ReviewSequenceItem[]) {
  return items.map(({ type, id, time }) => ({ type, id, time }));
}

// 时刻不再压在视频长度以内：队形可以排在视频结束之后（Winter 2026-12-25），翻到它时视频时间就到那里。
test("formations sort by time (never negative, not capped at the video's length) and insert only an adjacent transition", () => {
  const formations = [
    formation("f-2", 50),
    formation("f-1", -4),
    formation("f-3", Number.NaN),
  ];
  const transitions = [
    transition("t-12", "f-1", "f-2", 10, 20),
    transition("t-23", "f-2", "f-3", 21, 22),
    transition("t-13", "f-1", "f-3", 8, 12),
    transition("t-missing", "f-2", "missing", 0, 1),
  ];

  assert.deepEqual(summary(buildReviewSequence(formations, transitions)), [
    { type: "formation", id: "f-1", time: 0 },
    { type: "transition", id: "t-13", time: 10 },
    { type: "formation", id: "f-3", time: 0 },
    { type: "formation", id: "f-2", time: 50 },
  ]);
  assert.deepEqual(formations.map((item) => item.formationId), ["f-2", "f-1", "f-3"]);
});

test("duplicate ids keep the first input", () => {
  const formations = [
    formation("f-2", 30),
    formation("f-1", 10),
    formation("f-1", 1),
  ];
  const transitions = [
    transition("t-1", "f-1", "f-2", 20, 40),
    transition("t-1", "f-1", "f-2", 2, 4),
    transition("t-2", "f-1", "f-2", 12, 18),
  ];

  assert.deepEqual(summary(buildReviewSequence(formations, transitions)), [
    { type: "formation", id: "f-1", time: 10 },
    { type: "transition", id: "t-1", time: 30 },
    { type: "formation", id: "f-2", time: 30 },
  ]);
});

test("empty input returns an empty sequence", () => {
  assert.deepEqual(buildReviewSequence([], []), []);
});

test("when the item the page is on is deleted, the page lands on the one that takes its place", () => {
  const items = (ids: string[]) => ids.map((id) => ({ id, time: Number(id.slice(1)) * 10 }));
  const all = ["f1", "f2", "f3", "f4", "f5"];
  // 删中间一个：停在原来的下一个，哪怕前一个在时间上更近。
  const closerBefore = [{ id: "f1", time: 10 }, { id: "f2", time: 28 }, { id: "f4", time: 60 }, { id: "f5", time: 70 }];
  assert.equal(landingAfterRemoval(closerBefore, { id: "f3", time: 30, ids: all }).id, "f4");
  // 删最后一个：停在前一个。
  assert.equal(landingAfterRemoval(items(["f1", "f2", "f3", "f4"]), { id: "f5", time: 50, ids: all }).id, "f4");
  // 删第一个：停在新的第一个。
  assert.equal(landingAfterRemoval(items(["f2", "f3", "f4", "f5"]), { id: "f1", time: 10, ids: all }).id, "f2");
  // 连它后面那个也一起没了：再往后找。
  assert.equal(landingAfterRemoval(items(["f1", "f2", "f5"]), { id: "f3", time: 30, ids: all }).id, "f5");
});

test("when the whole result is replaced, the page lands on the item nearest in time", () => {
  const fresh = [{ id: "n1", time: 4 }, { id: "n2", time: 29 }, { id: "n3", time: 41 }];
  assert.equal(landingAfterRemoval(fresh, { id: "f3", time: 30, ids: ["f1", "f2", "f3"] }).id, "n2");
  // 留下了一部分旧的、又多了新的：也按时间找，不按位置。
  const mixed = [{ id: "f1", time: 10 }, { id: "n2", time: 31 }, { id: "f4", time: 60 }];
  assert.equal(landingAfterRemoval(mixed, { id: "f3", time: 30, ids: ["f1", "f2", "f3", "f4"] }).id, "n2");
});
