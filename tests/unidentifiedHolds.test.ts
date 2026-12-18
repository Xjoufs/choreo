import test from "node:test";
import assert from "node:assert/strict";
import { assembleFormationRunFromFrames } from "../src/cv/identityAnalysis";
import { buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import { buildTrajectories, transitionKey } from "../src/cv/realTrajectories";
import { normalizeReviewReasons } from "../src/services/storedAnalysisNormalization";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

function replay(boxCount: number, labelled: number, enabled = true, stageWidth?: number, approach = false) {
  const frames: NativePoseFrameDetection[] = Array.from({ length: 36 }, (_, i) => {
    const boxes = Array.from({ length: boxCount }, (_, j) => ({
      confidence: 0.95, bbox: { x1: 25 + j * 100, y1: 10, x2: 75 + j * 100, y2: 190 },
      footPoint: { x: 50 + j * 100, y: 190 }, keypoints: [],
    }));
    if (approach) boxes.slice(0,2).forEach((box,j) => {
      const dx = (j ? -1 : 1) * i * 1.3;
      box.bbox.x1 += dx;
      box.bbox.x2 += dx;
      box.footPoint.x += dx;
    });
    return { timestamp: i / 10, needsReview: true, imageSize: { width: 500, height: 250 },
      rawDetectionCount: boxCount, detectionCount: boxCount, detectionCandidates: boxes,
      persons: boxes.slice(0, labelled).map((b,j) => ({ ...b, targetDancerId: j + 1,
        trackId: String(j+1), trackingState: "tracked", identityConfidence: 1, needsReview: false })) };
  });
  return assembleFormationRunFromFrames({ frames, expectedPeople: 4, sampleFps: 10, targetPoints: [],
    calibration: stageWidth === undefined ? null : { calibrated: true, sourceSize: { width: 500, height: 250 },
      corners: [{ x: 0, y: 0 }, { x: stageWidth, y: 0 }, { x: stageWidth, y: 250 }, { x: 0, y: 250 }] }, engine: "vision-2d", platform: "ios", model: "test", unidentifiedHolds: enabled });
}

test("站定的真实框够数可出匿名队形；缺框、多框或关闭开关均不新增", () => {
  const run = replay(4, 1);
  assert.equal(run.formations.length, 1);
  const card = run.formations[0];
  assert.equal(card.needsReview, true);
  assert.deepEqual(normalizeReviewReasons(card.reviewReasons), [{ kind: "identity", dancerIds: [2,3,4], unidentifiedCount: 3 }]);
  for (const dancers of [card.dancers, card.rawDancers!]) {
    const unknown = dancers.filter(p => p.unidentified);
    assert.equal(unknown.length, 3);
    assert.ok(unknown.every(p => p.name === "?" && p.identityConfidence === 0 && !p.trackId));
  }
  assert.ok(run.frames.every(f => f.persons.length === 1));
  assert.equal(replay(3, 1).formations.length, 0);
  assert.equal(replay(5, 1).formations.length, 0);
  assert.equal(replay(4, 1, true, 300).formations.length, 0, "匿名框落在标定舞台外");
  assert.equal(replay(4, 1, true, 500).formations.length, 1);
  assert.equal(replay(4, 1, false).formations.length, 0);
  assert.equal(replay(4, 0).formations[0].dancers.filter(p => p.unidentified).length, 4);
});

test("已编号框与匿名框持续相向移动时拒绝补卡", () => {
  assert.equal(replay(4, 1, true, undefined, true).formations.length, 0);
});

test("过渡两端任一是匿名占位，则线性与真实路线均不使用该编号", () => {
  const run = replay(4, 2);
  const first = run.formations[0];
  const next = { ...first, formationId: "next", videoTime: 6, rawDancers: undefined,
    dancers: first.dancers.map(d => ({ ...d, x: d.x + 12, unidentified: d.id === 1 })) };
  const segments = [{ ...run.segments[0], startTime: 0, endTime: 2, representativeTime: 1 },
    { ...run.segments[0], linkedFormationId: next.formationId, startTime: 5, endTime: 7, representativeTime: 6 }];
  const timeline = buildFormationTimeline([first,next], segments);
  assert.deepEqual(stageAtTime(timeline,4.5).moves.map(m => m.id), [2]);
  const paths = buildTrajectories({ ...run, segments }, [first,next], null);
  assert.deepEqual([...(paths.get(transitionKey(first.formationId,next.formationId))?.keys() ?? [])], [2]);
});
