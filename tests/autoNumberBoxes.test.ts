import assert from "node:assert/strict";
import test from "node:test";

import { autoNumberBoxes, describeClickProblems, swapPartnerFor } from "../src/cv/anchorChoice";

test("第一次点名自动编号：从左到右 1…K，每个点只落在自己的框里", () => {
  const boxes = [
    { x1: 0.6, y1: 0.2, x2: 0.7, y2: 0.8 },
    { x1: 0.1, y1: 0.2, x2: 0.2, y2: 0.8 },
    { x1: 0.35, y1: 0.2, x2: 0.45, y2: 0.8 },
  ];
  const points = autoNumberBoxes(boxes, 3);
  const frames = Array.from({ length: 20 }, (_, i) => ({ detections: i < 3 ? [...boxes, boxes[0]] : boxes }));
  assert.deepEqual(autoNumberBoxes(boxes, 3, frames), points);
  assert.equal(autoNumberBoxes(boxes, 3, [...frames, { detections: [...boxes, boxes[0]] }]), null);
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

// 2026-11-25 自动走查：提示写着「想换某人的编号，先选编号，再点这个人」，照做以后两个编号挤在同一个人身上、
// 另一个人没了编号，还得再点两次。选了编号再点一个已有别的编号的人，应该是两个人对调。
test("选了编号再点一个已经有别的编号的人：返回要对调的编号；其它情形不对调", () => {
  const boxes = [
    { x1: 0.1, y1: 0.2, x2: 0.2, y2: 0.8 },
    { x1: 0.35, y1: 0.2, x2: 0.45, y2: 0.8 },
    { x1: 0.6, y1: 0.2, x2: 0.7, y2: 0.8 },
  ];
  const points = autoNumberBoxes(boxes, 3) as Array<{ x: number; y: number }>;
  assert.equal(swapPartnerFor(boxes, points, 3, { x: 0.15, y: 0.5 }), 1, "3 号点在 1 号身上：和 1 号对调");
  assert.equal(swapPartnerFor(boxes, points, 3, { x: 0.65, y: 0.3 }), null, "点回自己：只是挪一下点");
  assert.equal(swapPartnerFor(boxes, points, 3, { x: 0.9, y: 0.5 }), null, "点在空处：不对调");
  assert.equal(swapPartnerFor(boxes, [points[0], undefined, undefined], 2, { x: 0.15, y: 0.5 }), null, "自己还没点过，没有位置可换");
  assert.equal(swapPartnerFor(boxes, [undefined, undefined, points[2]], 3, { x: 0.15, y: 0.5 }), null, "那个人还没有编号：直接改过去");
  // 对调之后每个编号仍然各占一个人，没有问题提示。
  const swapped = [...points];
  swapped[0] = points[2];
  swapped[2] = { x: 0.15, y: 0.5 };
  assert.ok(describeClickProblems(boxes, swapped).every((problem) => problem === null));
});
