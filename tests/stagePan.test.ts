// 设计稿 M-05：放大后的平移夹在范围里；点"缩小"时按比例收拢，画面中心不跳。
import assert from "node:assert/strict";
import test from "node:test";

import { clampStagePan, zoomOutPan } from "../src/components/stagePan";

test("panning a zoomed stage stops when its edge reaches the middle of the view", () => {
  assert.deepEqual(clampStagePan({ x: 900, y: -900 }, 2, 300, 300), { x: 300, y: -300 });
  assert.deepEqual(clampStagePan({ x: 40, y: -20 }, 2, 300, 300), { x: 40, y: -20 });
  assert.deepEqual(clampStagePan({ x: 40, y: -20 }, 1, 300, 300), { x: 0, y: 0 }, "no pan at 1×");
});

test("zooming out scales the pan down instead of snapping back to the centre", () => {
  assert.deepEqual(zoomOutPan({ x: 100, y: -60 }, 3, 2), { x: 50, y: -30 });
  assert.deepEqual(zoomOutPan({ x: 100, y: -60 }, 1.25, 1), { x: 0, y: 0 });
});
