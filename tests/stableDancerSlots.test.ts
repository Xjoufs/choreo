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

test("global assignment cost avoids false local ambiguity", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("a", 0, 80), detection("b", 40, 80)]),
    stableFrame(1, [detection("c", 20, 80), detection("d", -20, 80)]),
  ], 2, 1);

  assert.equal(frames[1].slots[0].detection?.trackId, "d");
  assert.equal(frames[1].slots[1].detection?.trackId, "c");
  assert.deepEqual(
    frames[1].reviewObservations.filter((item) => item.reason === "identity-ambiguous"),
    [],
  );
});

test("global alternative reports actionable ambiguity candidates", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("a", 30, 80), detection("b", 70, 80)]),
    stableFrame(1, [detection("c", 49, 80), detection("d", 51, 80)]),
  ], 2, 1);
  const observations = frames[1].reviewObservations.filter(
    (item) => item.reason === "identity-ambiguous",
  );

  assert.equal(observations.length, 2);
  assert.deepEqual(observations.map((item) => item.candidateDancerIds), [
    [1, 2],
    [1, 2],
  ]);
});

test("velocity prediction spans consecutive missing samples", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("old", 10, 80)]),
    stableFrame(1, [detection("old", 30, 80)]),
    stableFrame(2, []),
    stableFrame(3, []),
    stableFrame(4, [detection("new", 90, 80)]),
  ], 1, 1);

  assert.equal(frames[4].slots[0].detection?.trackId, "new");
  assert.equal(frames[4].unassignedDetections.length, 0);
});

test("near-duplicate positive timestamps do not explode velocity", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("old", 10, 80)]),
    stableFrame(1e-12, [detection("old", 30, 80)]),
    stableFrame(1, [detection("old", 50, 80)]),
  ], 1, 1);

  assert.equal(frames[2].slots[0].detection?.trackId, "old");
  assert.equal(frames[2].unassignedDetections.length, 0);
  assert.equal(
    frames[2].reviewObservations.some((item) => item.reason === "missing-dancer"),
    false,
  );
});

test("240fps timestamp rounding preserves velocity prediction", () => {
  const frames = buildStableDancerFrames([
    stableFrame(10 / 240, [detection("old", 0, 80)]),
    stableFrame(11 / 240, [detection("old", 40, 80)]),
    stableFrame(12 / 240, [detection("replacement", 80, 80)]),
  ], 1, 240);

  assert.equal(frames[2].slots[0].detection?.trackId, "replacement");
  assert.equal(frames[2].unassignedDetections.length, 0);
  assert.equal(
    frames[2].reviewObservations.some((item) => item.reason === "missing-dancer"),
    false,
  );
});

test("an empty pre-initialization frame emits missing dancer", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, []),
  ], 1, 1);

  assert.equal(frames[0].slots[0].trackingState, "lost");
  assert.deepEqual(frames[0].reviewObservations.map((item) => ({
    dancerId: item.dancerId,
    reason: item.reason,
  })), [{ dancerId: 1, reason: "missing-dancer" }]);
});

test("equal-score candidate cap keeps known track independent of input order", () => {
  const firstOrder = buildStableDancerFrames([
    stableFrame(0, [detection("old", 50, 80)]),
    stableFrame(1, [
      detection("extra-left", 0, 80),
      detection("extra-right", 100, 80),
      detection("old", 50, 80),
    ]),
  ], 1, 1);
  const secondOrder = buildStableDancerFrames([
    stableFrame(0, [detection("old", 50, 80)]),
    stableFrame(1, [
      detection("old", 50, 80),
      detection("extra-right", 100, 80),
      detection("extra-left", 0, 80),
    ]),
  ], 1, 1);

  assert.equal(firstOrder[1].slots[0].detection?.trackId, "old");
  assert.equal(secondOrder[1].slots[0].detection?.trackId, "old");
  assert.deepEqual(firstOrder[1], secondOrder[1]);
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
