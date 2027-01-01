import assert from "node:assert/strict";
import test from "node:test";
import { prepareIdentityVideo, runIdentity, runIdentityAsync } from "../src/cv/identity";
import { labelsAcrossShortGaps } from "../src/cv/identity/shortGaps";
import { buildIdentityPoseFrames, INFERRED_IDENTITY_CONFIDENCE, toIdentityFrames } from "../src/cv/identityFrames";
import type { VideoDetectionResult } from "../src/types/videoDetection";

// 并排穿过时检测框突然变窄。两人的脚点仍然可分，正中间一帧则会被 NMS 合成一个框。
function crossing(): VideoDetectionResult {
  return {
    source: "native", engine: "coreml", platform: "dev", model: "synthetic",
    imageSize: { width: 1000, height: 500 }, detectionFps: 10, durationSeconds: 8,
    frames: Array.from({ length: 81 }, (_, pos) => {
      const dx = Math.max(-220, Math.min(220, (pos - 40) * 19));
      const narrow = Math.abs(pos - 40) < 3;
      const half = narrow ? 28 : 80;
      const order = [[400 + dx, 360], [400 - dx, 390], [850, 360]];
      if (pos % 2) order.reverse();
      return {
        timestamp: pos / 10,
        detections: order.map(([x, y]) => ({
          bbox: { x1: x - half, x2: x + half, y1: narrow ? 160 : 140, y2: y },
          score: 0.96, footPoint: { x, y }, hist: null, valid: null,
        })),
      };
    }),
  };
}

const clicks = [0, 8].map(pts => ({
  pts, points: (pts ? [0.62, 0.18, 0.85] : [0.18, 0.62, 0.85]).map((x, i) => ({ x, y: 0.5, dancer: i + 1 })),
}));

test("遮挡复核不把被挡住的旧号借回本帧，其他人照常借，当前实框优先", () => {
  const d = crossing();
  const revised = { pos: 40, det: 0, dancer: 1, source: "hard" as const, frameOnly: true as const, mergeTime: 4, displacedDancer: 2 };
  const nearby = [{ pos: 39, det: 1, dancer: 2, source: "hard" as const }, { pos: 39, det: 0, dancer: 3, source: "hard" as const }];
  const frame = buildIdentityPoseFrames(d, [revised, ...nearby], 3, 10);
  assert.deepEqual(frame[40].persons.map(p => [p.targetDancerId, p.identityConfidence]), [[1, INFERRED_IDENTITY_CONFIDENCE], [3, 1]]);
  assert.equal(frame[39].persons.some(p => p.targetDancerId === 1), false);
  const direct = buildIdentityPoseFrames(d, [revised, ...nearby, { ...nearby[0], pos: 40 }], 3, 10);
  assert.deepEqual(direct[40].persons.map(p => p.targetDancerId), [1, 2, 3]);
});

test("交叉处两侧编号一致时用当前真框，保留推断标记，不给无法分辨的并框硬派号", async () => {
  const detection = crossing();
  const raw = toIdentityFrames(detection);
  const main = prepareIdentityVideo(raw, detection.imageSize, { colourCues: false });
  const options = { colourFallback: prepareIdentityVideo(raw, detection.imageSize) };
  const result = runIdentity(main, 3, clicks, options);
  const asyncResult = await runIdentityAsync(main, 3, clicks, { pause: async () => {} }, options);
  assert.deepEqual(asyncResult, result);
  const frames = buildIdentityPoseFrames(detection, result.labels, 3, 10);
  for (const pos of [38, 39, 41, 42]) {
    const actual = frames[pos].persons.map(person => [person.targetDancerId, person.footPoint.x, person.identityConfidence]);
    const dx = (pos - 40) * 19;
    assert.deepEqual(actual, [
      [1, 400 + dx, INFERRED_IDENTITY_CONFIDENCE], [2, 400 - dx, INFERRED_IDENTITY_CONFIDENCE], [3, 850, 1],
    ], "第 " + pos + " 帧");
  }
  assert.deepEqual(result.labels.filter(label => label.pos === 40).map(label => label.dancer), [3]);
  assert.deepEqual(frames[40].persons.map(person => person.targetDancerId), [3], "推断号不能借到相邻的并框帧");
  assert.deepEqual(result.usableClicks, [3, 3]);
  assert.equal(result.stats.labelledDetections, result.labels.length);
  for (const pos of [0, 80]) {
    assert.deepEqual(frames[pos].persons.map(p => p.footPoint.x), pos === 0 ? [180, 620, 850] : [620, 180, 850]);
  }
});

test("跨帧补号必须有两条互相穿过的轨迹，不借点名框、不碰排除框", () => {
  const detection = crossing();
  const main = prepareIdentityVideo(toIdentityFrames(detection), detection.imageSize, { colourCues: false });
  const box = (pos: number, dancer: number) => ({ pos, dancer, det: pos % 2 ? 3 - dancer : dancer - 1 });
  const single = [36, 37, 43, 44].map(pos => box(pos, 1));
  const labels = [...single, ...[36, 37, 43, 44].map(pos => box(pos, 2))];
  const base = { labels, anchorFrameTimes: [4] };
  const positions = (input: Parameters<typeof labelsAcrossShortGaps>[2]) =>
    labelsAcrossShortGaps(main, 3, input).map(label => label.pos);
  assert.deepEqual(positions({ ...base, labels: single }), [], "一个人短暂漏号不能证明两人交叉");
  assert.deepEqual(positions(base), [38, 38, 39, 39, 41, 41, 42, 42]);
  assert.deepEqual(positions({ ...base, labels: labels.slice(1) }), []);
  assert.deepEqual(positions({ ...base, labels: labels.map(l => ({ ...l, mergeTime: 3.6 })) }), []);
  assert.deepEqual(positions({ ...base, anchorFrameTimes: [3.9, 4], excludedDetections: [box(41, 1)] }), []);
  assert.deepEqual(positions({ ...base, labels: [...labels, { ...box(39, 1), dancer: 3 }] }), [41, 41, 42, 42]);
  assert.deepEqual(positions({ labels, anchorFrameTimes: [] }), [38, 38, 39, 39, 41, 41, 42, 42]);
});
