import assert from "node:assert/strict";
import test from "node:test";

import { autoNumberBoxes, describeClickProblems } from "../src/cv/anchorChoice";

test("第一次点名自动编号：从左到右 1…K，每个点只落在自己的框里", () => {
  const boxes = [
    { x1: 0.6, y1: 0.2, x2: 0.7, y2: 0.8 },
    { x1: 0.1, y1: 0.2, x2: 0.2, y2: 0.8 },
    { x1: 0.35, y1: 0.2, x2: 0.45, y2: 0.8 },
  ];
  const points = autoNumberBoxes(boxes, 3);
  assert.ok(points);
  assert.deepEqual(points.map((point) => Math.round(point.x * 100)), [15, 40, 65]);
  assert.ok(describeClickProblems(boxes, points).every((problem) => problem === null));
});

test("框有重叠时换一个只属于这个人的点；人框数不对或被完全盖住时不自动编号", () => {
  const overlapping = [
    { x1: 0.1, y1: 0.2, x2: 0.4, y2: 0.8 },
    { x1: 0.2, y1: 0.3, x2: 0.5, y2: 0.9 },
  ];
  const points = autoNumberBoxes(overlapping, 2);
  assert.ok(points);
  assert.ok(describeClickProblems(overlapping, points).every((problem) => problem === null));
  assert.equal(autoNumberBoxes(overlapping, 3), null);
  const covered = [
    { x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9 },
    { x1: 0.3, y1: 0.3, x2: 0.5, y2: 0.5 },
    { x1: 0.31, y1: 0.31, x2: 0.49, y2: 0.49 },
  ];
  assert.equal(autoNumberBoxes(covered, 3), null);
});
