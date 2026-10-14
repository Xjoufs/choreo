import assert from "node:assert/strict";
import test from "node:test";
import { summarizeFormation } from "./funnel-formation-summary.ts";

// Artificial coordinates only; no video, labels, or saved analyses are loaded.
const archivePath = process.env.CHOREO_FORMATION_ARCHIVE;
assert.ok(archivePath, "Set CHOREO_FORMATION_ARCHIVE to the hash-locked source archive.");
type Json = Record<string, any>;
const input = { expectedPeople: 3, sampleFps: 2, maxFormations: 16, minStableSeconds: 1.5,
  engine: "yolo26-pose", targetPoints: [{ x: .2, y: .8 }, { x: .5, y: .8 }, { x: .8, y: .8 }] };
function person(id: number, x: number): Json {
  return { targetDancerId: id, trackId: `synthetic-${id}`, confidence: .95, identityConfidence: .95,
    trackingState: "tracked", needsReview: false, keypoints: [], footPoint: { x, y: 80 },
    footPointSource: "ankles", footPointConfidence: .95,
    bbox: { x1: x - 5, x2: x + 5, y1: 30, y2: 80 }, originalDetectorObserved: true };
}
function frames(): Json[] {
  return Array.from({ length: 10 }, (_, i) => ({ timestamp: i * .5,
    imageSize: { width: 100, height: 100 }, persons: [person(1, 20), person(2, 50), person(3, 80)],
    identityBreaks: [], identityNeedsReview: false, needsReview: false }));
}
async function run(items: Json[]) {
  const before = JSON.stringify(items);
  const result = await summarizeFormation({ archivePath: archivePath!, response: { frames: items }, input });
  assert.equal(JSON.stringify(items), before);
  return result;
}

test("artificial normal summary: admission, presence spans and detector provenance", async () => {
  const result = await run(frames());
  assert.equal(result.summary.presence.fullAdmittedFrames, 10);
  assert.equal(result.summary.presence.fullAdmittedRate, 1);
  assert.equal(result.summary.presence.longestFullAdmittedSeconds, 4.5);
  assert.equal(result.summary.evidenceSources.admitted.observed, 30);
  assert.equal(result.summary.evidenceSources.diagnosticObservedNormalizations, 30);
  assert.equal(result.summary.presence.identityCorrectnessVerified, false);
});

test("artificial missing summary: native rejection is separate and held coordinates are placeholders", async () => {
  const items = frames();
  for (const index of [3, 7]) items[index].persons[0].trackingState = "lost";
  const result = await run(items);
  assert.equal(result.summary.nativeConversionRejects.lost, 2);
  assert.deepEqual(result.summary.selectedTargetRejects, {});
  assert.equal(result.summary.presence.fullAdmittedFrames, 8);
  assert.equal(result.summary.presence.longestFullAdmittedSeconds, 1);
  assert.equal(result.summary.evidenceSources.placeholderSlots, 2);
  assert.equal(result.summary.evidenceSources.admitted.predicted ?? 0, 0);
  assert.equal(result.research.segments.length, 1);
});

test("artificial reviewed overlap summary: full presence is independent of frame review", async () => {
  const items = frames();
  for (const item of items) {
    item.persons[1] = person(2, 20);
    item.identityNeedsReview = true;
    item.needsReview = true;
  }
  const result = await run(items);
  assert.equal(result.baseline.fullPresenceFrames, 0);
  assert.equal(result.summary.identityReviewFreeFrames, 0);
  assert.equal(result.summary.presence.fullAdmittedFrames, 10);
  assert.equal(result.summary.presence.longestFullAdmittedSeconds, 4.5);
  assert.equal(result.research.barriers.length, 10);
});

test("artificial bystander summary: selection reject, not conversion reject; source is inherited", async () => {
  const items = frames();
  for (const item of items) {
    const bystander = person(4, 95);
    delete bystander.targetDancerId;
    item.persons.push(bystander);
    item.persons[0].source = "review-confirmed";
    item.persons[1].source = "predicted";
  }
  const result = await run(items);
  assert.deepEqual(result.summary.nativeConversionRejects, {});
  assert.equal(result.summary.selectedTargetRejects["unselected-target"], 10);
  assert.equal(result.summary.presence.fullAdmittedFrames, 10);
  assert.equal(result.summary.evidenceSources.admitted["review-confirmed"], 10);
  assert.equal(result.summary.evidenceSources.admitted.predicted, 10);
  assert.equal(result.summary.evidenceSources.admitted.observed, 10);
});

test("artificial reacquired summary: preserve production admission without inventing observation provenance", async () => {
  const items = frames();
  for (const item of items) {
    item.persons[0].trackingState = "reacquired";
    delete item.persons[0].originalDetectorObserved;
  }
  const result = await run(items);
  assert.equal(result.summary.presence.fullAdmittedFrames, 10);
  assert.equal(result.summary.evidenceSources.admitted.unknown, 10);
  assert.equal(result.summary.evidenceSources.admitted.predicted ?? 0, 0);
  assert.equal(result.research.barriers.length, 10,
    "The research reacquisition barrier is not a production slot rejection.");
});

test("artificial duplicate target summary: selection rejection stays separate", async () => {
  const items = frames();
  for (const item of items) item.persons.push({ ...person(1, 25), trackId: "duplicate-target" });
  const result = await run(items);
  assert.deepEqual(result.summary.nativeConversionRejects, {});
  assert.equal(result.summary.selectedTargetRejects["duplicate-target"], 20);
  assert.equal(result.summary.presence.fullAdmittedFrames, 0);
  assert.equal(result.summary.evidenceSources.placeholderSlots, 10);
});
