import assert from "node:assert/strict";
import test from "node:test";

import {
  buildReviewSequence,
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

test("formations sort by clamped time and insert only an adjacent transition", () => {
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

  assert.deepEqual(summary(buildReviewSequence(formations, transitions, 36)), [
    { type: "formation", id: "f-1", time: 0 },
    { type: "transition", id: "t-13", time: 10 },
    { type: "formation", id: "f-3", time: 0 },
    { type: "formation", id: "f-2", time: 36 },
  ]);
  assert.deepEqual(formations.map((item) => item.formationId), ["f-2", "f-1", "f-3"]);
});

test("transition midpoint is clamped and duplicate ids keep the first input", () => {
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

  assert.deepEqual(summary(buildReviewSequence(formations, transitions, 24)), [
    { type: "formation", id: "f-1", time: 10 },
    { type: "transition", id: "t-1", time: 24 },
    { type: "formation", id: "f-2", time: 24 },
  ]);
});

test("empty input returns an empty sequence", () => {
  assert.deepEqual(buildReviewSequence([], [], 36), []);
});
