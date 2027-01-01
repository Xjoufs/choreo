import test from "node:test";
import assert from "node:assert/strict";
import { assembleFormationRunStages, type AssembleFormationRunOptions } from "../src/cv/identityAnalysis";
import type { NativePoseFrameDetection, NativePosePerson } from "../src/types/nativePose";

// 三个人一直直立。身高不同，真实人的实框不变。turn 为 false 时，改号恰好纠正了原来跳号。
function scene(turn = true, length = 81): AssembleFormationRunOptions {
  const frames: NativePoseFrameDetection[] = Array.from({ length }, (_, i) => {
    const timestamp = i / 10;
    const persons: NativePosePerson[] = [1,2,3].map(n => {
      const x = n * 240, h = [200,400,300][n-1], y = 560;
      const id = turn && timestamp >= 4 && n <= 2 ? 3-n : n;
      return { targetDancerId: id, trackId: "dancer-" + id, trackingState: "tracked", identityConfidence: 1, confidence: .95,
        needsReview: false, bbox: { x1: x-60, x2: x+60, y1: y-h, y2: y }, footPoint: { x,y },
        keypoints: [{ name: "left_hip", x: x-15, y: y-h/2, score: .99 }, { name: "right_hip", x: x+15, y: y-h/2, score: .99 }] };
    });
    return { frameIndex: i, timestamp, imageSize: { width: 960, height: 640 }, detectionCount: 3, rawDetectionCount: 3,
      persons, detectionCandidates: persons.map(({confidence,footPoint,bbox,keypoints}) => ({ confidence,footPoint,bbox,keypoints })), needsReview: false };
  });
  return { frames, expectedPeople: 3, sampleFps: 10, preserveBindings: true, calibration: null, platform: "ios", model: "test", engine: "coreml",
    targetPoints: [1,2,3].map(n => ({ x: n/4, y: .875 })), identity: { tracking: "auto", method: "anchored-offline-colour-v1",
      detectionSource: "mock", detectionFps: 10, anchorTimes: [], usableClicks: [], precheck: { S:null,C:0,U:0,X:0,comparablePairs:0,tier:"good" },
      labelsBySource: {}, consistencyCuts: 0, corrections: [{ time: 4, a: 1, b: 2 }], numberingBasis: { labels: 0, clicks: 0 } } };
}

function posture(o: AssembleFormationRunOptions) {
  const snapshot = JSON.stringify(o);
  const run = assembleFormationRunStages(o).rawRun;
  assert.equal(JSON.stringify(o), snapshot);
  return run.segments.map(s => s.reviewReasons?.find(r => r.kind === "posture")?.dancerIds ?? []);
}

test("单纯改号时，实框连续的矮个子不会因混入另一人的参考身高而被标成蹲下", () => {
  assert.deepEqual(posture(scene()), [[],[]]);
});

test("原来跳号而人已改对，不能按旧号混回另一个人", () => {
  assert.deepEqual(posture(scene(false)), [[]]);
});

test("修正真正跳号早晚一两帧，实框边界虽相接也不能混回旧号", () => {
  for (const dt of [-2,-1,1,2]) for (const blank of [0,1,3]) {
    const o = scene(false);
    for (const [i,f] of o.frames.entries()) if ((i >= 40) !== (i >= 40+dt)) {
      for (const p of f.persons.slice(0,2)) {
        p.targetDancerId = 3-p.targetDancerId!;
        p.trackId = "dancer-" + p.targetDancerId;
      }
    }
    for (let j=0; j<blank; j++) {
      const f = o.frames[dt > 0 ? 40+dt+j : 39+dt-j];
      f.detectionCandidates!.splice(0,2);
      f.rawDetectionCount = f.detectionCount = 1;
    }
    assert.deepEqual(posture(o), [[]]);
  }
});

test("另一处真实纠错不能让远处证据完整的改号重新产生假蹲", () => {
  const o = scene(true, 201);
  // 14 秒之后原来有一次跳号，恰好已被纠正，所以现在显示的号不应再变。
  o.identity!.corrections.push({ time: 14, a: 1, b: 2 });
  assert.deepEqual(posture(o), [[],[]]);
});

test("PTS 落在改号前，归整后的采样时刻不能提前切断原人的身高", () => {
  const o = scene();
  o.frames[39].timestamp = 3.899;
  o.identity!.corrections[0].time = 3.8995;
  assert.deepEqual(posture(o), [[],[]]);
});

test("无来源、重认时已采用的改号及无独立实框的边界沿用当前编号", () => {
  const unknown = scene(), renamed = scene(), missing = scene(), broken = scene(), gap = scene();
  delete unknown.identity!.numberingBasis;
  renamed.identity!.numberingBasis = { labels: 1, clicks: 1 };
  missing.frames[40].detectionCandidates = [];
  broken.identity!.corrections[0].endTime = 3;
  gap.frames.splice(39,1);
  for (const source of [unknown, renamed, missing, broken, gap]) assert.deepEqual(posture(source), [[1],[2]]);
});

test("只确认有直接实框的那个人，不能依靠排除法给另一人换参考身高", () => {
  const short = scene(), tall = scene();
  short.frames[40].detectionCandidates!.splice(1,1);
  tall.frames[40].detectionCandidates!.splice(0,1);
  assert.deepEqual(posture(short), [[],[]]);
  assert.deepEqual(posture(tall), [[1],[2]]);
});
