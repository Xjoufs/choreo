import assert from "node:assert/strict";
import test from "node:test";
import { identityPrecheck, prepareIdentityVideo, runIdentityAsync } from "../src/cv/identity";
import { buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { toIdentityFrames } from "../src/cv/identityFrames";
import { deriveIdentityPrecheckTier } from "../src/cv/precheckVerdict";
import { HIST_BINS, HIST_REGIONS, type VideoDetectionResult } from "../src/types/videoDetection";

// 不需要本机视频。两个场景的检测完全一致，只有第二次点名能区分交叉穿过和原路折返。
function scene(): VideoDetectionResult {
  const hist = new Float32Array(HIST_REGIONS * HIST_BINS);
  for (let r = 0; r < HIST_REGIONS; r++) hist[r * HIST_BINS + 20] = 1;
  return {
    source: "native", engine: "coreml", platform: "dev", model: "synthetic",
    imageSize: { width: 1000, height: 500 }, detectionFps: 10, durationSeconds: 21.1,
    frames: Array.from({ length: 211 }, (_, i) => {
      const dx = Math.max(0, Math.min(500, (i - 75) * 10));
      const xs = Math.abs(i - 100) <= 3 ? [850] : [650 - dx, 150 + dx, 850];
      // 每帧打乱框的顺序，不能靠检测下标当编号。
      if (i % 2) xs.reverse();
      if (i % 3) xs.push(xs.shift()!);
      return {
        timestamp: i / 10,
        detections: xs.map(x => ({
          bbox: { x1: x - 38, y1: 140, x2: x + 38, y2: 410 },
          footPoint: { x, y: 410 }, score: 0.95, hist: hist.slice(), valid: [true, true, true],
        })),
      };
    }),
  };
}

for (const crossed of [true, false]) {
  test(`同色三人，前两人遮挡 7 帧后${crossed ? "穿过" : "折返"}，两次点名约束逐帧编号和前后队形`, async () => {
    const detection = scene();
    const clicks = [0, 20].map(pts => ({
      pts, points: (pts === 20 && crossed ? [0.15, 0.65, 0.85] : [0.65, 0.15, 0.85])
        .map((x, i) => ({ dancer: i + 1, x, y: 0.5 })),
    }));
    const raw = toIdentityFrames(detection);
    const main = prepareIdentityVideo(raw, detection.imageSize, { hz: 10, colourCues: false, tracking: "auto" });
    const colour = prepareIdentityVideo(raw, detection.imageSize, { hz: 10 });
    const result = await runIdentityAsync(main, 3, clicks, { pause: async () => {} }, { colourFallback: colour });
    assert.ok(result);
    assert.deepEqual(result.anchorFrameTimes, [0, 20]);
    assert.deepEqual(result.usableClicks, [3, 3]);

    // 逐框比较，避免只数覆盖率而漏掉两人换号，或者拼帧时借邻帧掩盖丢号。
    const before = [2, 1, 3], after = crossed ? [1, 2, 3] : before;
    const labels = detection.frames.map(frame => frame.detections.map(() => 0));
    for (const { pos, det, dancer } of result.labels) {
      assert.equal(labels[pos][det], 0, `第 ${pos} 帧第 ${det} 框重复编号`);
      labels[pos][det] = dancer;
    }
    detection.frames.forEach(({ detections }, pos) => {
      const ids = detections.map((d, i) => ({ x: d.footPoint.x, id: labels[pos][i] }))
        .sort((a, b) => a.x - b.x).map(d => d.id);
      assert.deepEqual(ids, pos < 97 ? before : pos > 103 ? after : [3], `第 ${pos} 帧从左到右的编号`);
    });

    const precheck = identityPrecheck(colour, 3, clicks);
    const run = buildAnchoredAnalysisRun({
      detection, inputUri: "synthetic", expectedPeople: 3, calibration: null, clicks,
      labels: result.labels, excludedDetections: result.excludedDetections,
      anchorTimes: result.anchorFrameTimes, usableClicks: result.usableClicks, consistencyCuts: result.cuts,
      precheck, tier: deriveIdentityPrecheckTier(3, precheck, { colourCues: true }).tier,
      colourCues: true, tracking: "auto", referenceTime: 0, targetPoints: clicks[0].points.map(({ x, y }) => ({ x, y })),
    });
    assert.deepEqual(run.frames.find(f => f.timestamp === 10)?.persons.map(p => p.targetDancerId), [3]);
    assert.ok(run.formations.length >= 2);
    const order = (i: number) => run.formations[i].dancers.slice().sort((a, b) => a.x - b.x).map(d => d.id);
    assert.deepEqual(order(0), before);
    assert.deepEqual(order(run.formations.length - 1), after);
  });
}
