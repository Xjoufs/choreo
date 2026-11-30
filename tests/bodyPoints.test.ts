// 认人第 2 步（2026-11-30）：有关键点时用支撑脚定地面点、用髋到踝长度当身高；没有关键点时和以前逐字一样。
import assert from "node:assert/strict";
import test from "node:test";

import { bodyLengthOf, estimatedHeightOf, groundPointOf } from "../src/cv/bodyPoints";

const bbox = { x1: 100, y1: 40, x2: 200, y2: 460 };
const kp = (name: string, x: number, y: number, score = 0.9) => ({ name, x, y, score });

test("without keypoints the ground point is the old rule: foot x, the lower of foot y and box bottom", () => {
  assert.deepEqual(groundPointOf({ bbox, footPoint: { x: 150, y: 440 } }), { x: 150, y: 460 });
  assert.deepEqual(groundPointOf({ bbox, footPoint: { x: 150, y: 470 }, keypoints: [] }), { x: 150, y: 470 });
  assert.equal(estimatedHeightOf({ bbox }), 420, "height falls back to the box height");
});

test("with both ankles the lower one is the supporting foot; a lifted foot does not move the dancer back", () => {
  const keypoints = [kp("left_ankle", 130, 455), kp("right_ankle", 175, 380)];
  assert.deepEqual(groundPointOf({ bbox, footPoint: { x: 150, y: 420 }, keypoints }), { x: 130, y: 455 });
  assert.deepEqual(groundPointOf({ bbox, keypoints: [kp("left_ankle", 130, 455, 0.1), kp("right_ankle", 175, 450)] }), { x: 175, y: 450 },
    "an unreliable ankle is ignored");
});

test("body length is hip to ankle, not the box, so raised arms or hair do not change it", () => {
  const keypoints = [kp("left_hip", 140, 250), kp("right_hip", 160, 250), kp("left_ankle", 140, 450), kp("right_ankle", 160, 450)];
  assert.equal(bodyLengthOf({ keypoints }), 200);
  const tallBox = { x1: 100, y1: -60, x2: 200, y2: 460 };
  assert.equal(estimatedHeightOf({ bbox: tallBox, keypoints }), estimatedHeightOf({ bbox, keypoints }));
  assert.equal(bodyLengthOf({ keypoints: [kp("left_hip", 140, 250)] }), null, "no ankle, no length");
});
