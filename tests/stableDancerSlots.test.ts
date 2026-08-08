import assert from "node:assert/strict";
import test from "node:test";
import { buildStableDancerFrames } from "../src/cv/stableDancerSlots";

test("a nearby replacement fragment continues the same dancer slot", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("track-old", 40, 80)]),
    stableFrame(1, [detection("track-new", 43, 80)]),
  ], 1, 1);

  assert.equal(frames[1].slots[0].dancerId, 1);
  assert.equal(frames[1].slots[0].detection?.trackId, "track-new");
  assert.equal(frames[1].unassignedDetections.length, 0);
});

test("native track continuity survives crossing positions", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("track-a", 20, 80), detection("track-b", 80, 80)]),
    stableFrame(1, [detection("track-a", 65, 70), detection("track-b", 35, 70)]),
  ], 2, 1);

  assert.equal(frames[1].slots[0].detection?.trackId, "track-a");
  assert.equal(frames[1].slots[1].detection?.trackId, "track-b");
});

test("one-frame extra detection stays diagnostic", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("track-a", 30, 80), detection("extra", 90, 20)]),
    stableFrame(1, [detection("track-a", 31, 80)]),
  ], 1, 1);

  assert.equal(frames.flatMap((frame) => frame.reviewObservations).length, 0);
});

function stableFrame(timestamp: number, detections: ReturnType<typeof detection>[]) {
  return { timestamp, detections };
}

function detection(trackId: string, x: number, y: number) {
  return {
    trackId,
    x,
    y,
    bbox: {
      x1: (x - 3) / 100,
      y1: (y - 18) / 100,
      x2: (x + 3) / 100,
      y2: y / 100,
    },
    confidence: 0.95,
    identityConfidence: 0.95,
    trackingState: "tracked" as const,
    needsReview: false,
  };
}
