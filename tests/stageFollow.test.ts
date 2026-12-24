// 「跟视频看」拖时间条时舞台上的人要跟着手指（2026-12-23 检查 F-1：往回拖时人落后两三秒的舞）。
import assert from "node:assert/strict";
import test from "node:test";

import { SCRUB_GAP_MS, stageGlideMs } from "../src/components/stageFollow";

test("while the time is being dragged the dancers follow the finger with no glide", () => {
  // 手指拖动：每一帧（约 16 毫秒）来一个新时间，往回、往前、跳得远都一样。
  assert.equal(stageGlideMs(27.5, 27.1, 16), 0, "backward drag");
  assert.equal(stageGlideMs(10, 10.3, 16), 0, "forward drag");
  assert.equal(stageGlideMs(10, 14, 33), 0, "fast forward drag");
  assert.equal(stageGlideMs(10, 10, 0), 0);
});

test("normal playback still moves continuously between the player's time reports", () => {
  // 播放器每 100 毫秒报一次时间，倍速也是。
  assert.ok(SCRUB_GAP_MS < 100, "the player's own reports must never count as dragging");
  assert.equal(stageGlideMs(10, 10.1, 100), 100);
  assert.equal(stageGlideMs(10, 10.2, 100), 100, "double speed");
  assert.equal(stageGlideMs(10, 10.1, 5000), 400, "first report after a pause");
});

test("a single jump still glides so the eye can follow where everyone went", () => {
  assert.equal(stageGlideMs(10, 40, 900), 240, "tap far ahead");
  assert.equal(stageGlideMs(10, 4, 900), 240, "tap back");
  // 刚打开：还没有上一次更新，隔的时间是个很大的数。
  assert.equal(stageGlideMs(0, 8, Date.now()), 240);
});
