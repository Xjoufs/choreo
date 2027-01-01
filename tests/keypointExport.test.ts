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

function scanWithGap() {
  return normalizeVideoDetectionResponse({
    frames: [{ t: 0, d: [base] }, { t: 0.083, d: [] }, { t: 0.24, d: [[...base, ...extras]] }],
    imageSize: { width: 1280, height: 720 },
  }, "coreml");
}

test("缓存时间须非负且严格递增，保留空帧和不等间隔的正常采样", () => {
  const scan = scanWithGap();
  const { json, hist } = encodeDetection("v", scan);
  assert.deepEqual(decodeDetection("v", json, hist), scan);
  for (const [index, time] of [[0, -0.1], [1, 0], [2, 0.04]]) {
    const stored = JSON.parse(json);
    stored.frames[index].t = time;
    assert.equal(decodeDetection("v", JSON.stringify(stored), hist), null, `frame ${index} at ${time}s`);
  }
});

test("颜色文件长度正确也不能接受非有限值，只检查当前缓存占用的字节", () => {
  const scan = scanWithGap();
  const dancer = scan.frames[2].detections[0];
  dancer.hist = new Float32Array([0.25, 0.5, 0.25]);
  dancer.valid = [true, true, true];
  const { json, hist } = encodeDetection("v", scan);
  const buffer = new Float32Array([NaN, ...hist, Infinity]);
  const view = buffer.subarray(1, 1 + hist.length);
  assert.deepEqual(decodeDetection("v", json, view), scan);
  for (const [index, value] of [[0, NaN], [1, Infinity], [2, -Infinity]]) {
    view.set(hist);
    view[index] = value;
    assert.equal(decodeDetection("v", json, view), null, `colour bin ${index} = ${value}`);
  }
});
