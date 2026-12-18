// 认人第 2 步（2026-11-30）：原生检测每行在 8 个基本列后附带髋、膝、踝 6 个关键点；旧原生包没有这些列。
import assert from "node:assert/strict";
import test from "node:test";

import { normalizeVideoDetectionResponse, EXPORTED_KEYPOINTS } from "../src/native/videoDetection";
import { decodeDetection, encodeDetection } from "../src/services/detectionCacheCodec";

const base = [100, 50, 200, 450, 0.9, 150, 440, -1];
const extras = EXPORTED_KEYPOINTS.flatMap((_, index) => [140 + index, 300 + index * 20, index === 3 ? 0 : 0.8]);

test("keypoints after the eight basic columns are read; old rows still work", () => {
  const result = normalizeVideoDetectionResponse({ frames: [{ t: 0, d: [[...base, ...extras], base] }], imageSize: { width: 1280, height: 720 } }, "coreml");
  const [withPoints, old] = result.frames[0].detections;
  assert.equal(withPoints.keypoints?.length, 5, "a point with score 0 is left out");
  assert.deepEqual(withPoints.keypoints?.[0], { name: "left_hip", x: 140, y: 300, score: 0.8 });
  assert.ok(withPoints.keypoints?.some((point) => point.name === "right_ankle"));
  assert.equal(old.keypoints, undefined);
  assert.deepEqual(old.bbox, { x1: 100, y1: 50, x2: 200, y2: 450 });
});

test("the detection cache keeps keypoints", () => {
  const result = normalizeVideoDetectionResponse({ frames: [{ t: 0, d: [[...base, ...extras]] }], imageSize: { width: 1280, height: 720 } }, "coreml");
  const { json, hist } = encodeDetection("v", result);
  const back = decodeDetection("v", json, hist);
  assert.deepEqual(back?.frames[0].detections[0].keypoints, result.frames[0].detections[0].keypoints);
});
