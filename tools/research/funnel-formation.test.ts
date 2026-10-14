import assert from "node:assert/strict";
import test from "node:test";
import { analyzeFormation, selfTestFormation } from "./funnel-formation.ts";

// Artificial coordinates only: these tests do not read videos, labels, or saved analyses.
const archivePath = process.env.CHOREO_FORMATION_ARCHIVE;
assert.ok(archivePath, "Set CHOREO_FORMATION_ARCHIVE to the hash-locked source archive.");
type Json = Record<string, any>;
const input = {
  expectedPeople: 3,
  sampleFps: 2,
  maxFormations: 16,
  minStableSeconds: 1.5,
  engine: "yolo26-pose",
  targetPoints: [{ x: .2, y: .8 }, { x: .5, y: .8 }, { x: .8, y: .8 }],
};

function person(id: number, x: number): Json {
  return {
    targetDancerId: id, trackId: `synthetic-target-${id}`, confidence: .95,
    identityConfidence: .95, trackingState: "tracked", needsReview: false,
    keypoints: [], footPoint: { x, y: 80 }, footPointSource: "ankles",
    footPointConfidence: .95, bbox: { x1: x - 5, x2: x + 5, y1: 30, y2: 80 },
  };
}

function makeFrames(): Json[] {
  return Array.from({ length: 10 }, (_, index) => ({
    timestamp: index * .5, imageSize: { width: 100, height: 100 },
    persons: [person(1, 20), person(2, 50), person(3, 80)],
    identityBreaks: [], identityNeedsReview: false, needsReview: false,
  }));
}

async function analyze(frames: Json[]) {
  const before = JSON.stringify(frames);
  const result = await analyzeFormation({ archivePath: archivePath!, response: { frames }, input });
  assert.equal(JSON.stringify(frames), before, "Artificial input must remain unchanged.");
  assert.equal(result.research.productApplied, false);
  return result;
}

test("artificial existing self-test: strict, 20% missing, median and 30% rejection", async () => {
  assert.deepEqual(await selfTestFormation(archivePath!), {
    pass: true, baseline: 1, missingBaseline: 0, researchCandidates: 1,
  });
});

test("artificial normal: all three admitted dancers produce one stable formation", async () => {
  const result = await analyze(makeFrames());
  assert.equal(result.baseline.formationCount, 1);
  assert.equal(result.baseline.fullyObservedSlotFrames, 10);
  assert.equal(result.gates.counts.admitted, 30);
  assert.equal(result.research.segments.length, 1);
  assert.deepEqual(result.research.segments[0].dancers.map((d: Json) => [d.id, d.x, d.y]),
    [[1, 20, 80], [2, 50, 80], [3, 80, 80]]);
});

test("artificial missing detections: two absent samples are not held-position evidence", async () => {
  const frames = makeFrames();
  for (const index of [3, 7]) frames[index].persons = frames[index].persons.slice(1);
  const result = await analyze(frames);
  assert.equal(result.baseline.formationCount, 0);
  assert.equal(result.baseline.fullyObservedSlotFrames, 8);
  assert.equal(result.research.segments.length, 1);
  assert.ok(Math.abs(result.research.segments[0].missingFraction - .2) < 1e-9);
  assert.equal(result.research.segments[0].dancers[0].observedFrames, 8);
  assert.equal(result.research.segments[0].dancers[0].imputedFrames, 0);
});

test("artificial overlap with explicit identity review: presence is not review-free identity", async () => {
  const frames = makeFrames();
  for (const frame of frames) {
    frame.persons[1] = person(2, 20);
    frame.identityNeedsReview = true;
    frame.needsReview = true;
  }
  const result = await analyze(frames);
  assert.equal(result.baseline.fullyObservedSlotFrames, 10);
  assert.equal(result.baseline.fullPresenceFrames, 0,
    "Legacy fullPresenceFrames is identity-review-free, not a person count.");
  assert.equal(result.baseline.formationCount, 0);
  assert.equal(result.research.segments.length, 0);
  assert.equal(result.research.barriers.length, 10);
});

test("artificial bystander: an unselected fourth detection cannot become a target", async () => {
  const frames = makeFrames();
  for (const frame of frames) {
    const bystander = person(4, 95);
    delete bystander.targetDancerId;
    frame.persons.push(bystander);
  }
  const result = await analyze(frames);
  assert.equal(result.gates.counts["unselected-target"], 10);
  assert.equal(result.baseline.formationCount, 1);
  assert.equal(result.baseline.fullyObservedSlotFrames, 10);
  assert.deepEqual(result.research.segments[0].dancers.map((d: Json) => d.trackId),
    ["synthetic-target-1", "synthetic-target-2", "synthetic-target-3"]);
});
