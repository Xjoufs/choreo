import assert from "node:assert/strict";
import test from "node:test";
import {
  buildStableDancerFrames,
  IDENTITY_SLOT_THRESHOLD,
  MAX_EXPECTED_PEOPLE,
  type StableDancerDetection,
} from "../src/cv/stableDancerSlots";
import { GUESSED_IDENTITY_CONFIDENCE } from "../src/cv/identityAnalysis";

function detection(dancer: number, overrides: Partial<StableDancerDetection> = {}): StableDancerDetection {
  return {
    targetDancerId: dancer,
    trackId: `dancer-${dancer}`,
    x: dancer * 20,
    y: 80,
    bbox: { x1: 0.1, y1: 0.2, x2: 0.2, y2: 0.8 },
    confidence: 0.9,
    identityConfidence: 1,
    trackingState: "tracked",
    needsReview: false,
    ...overrides,
  };
}

test("each numbered detection fills its own slot, in time order", () => {
  const frames = buildStableDancerFrames([
    { timestamp: 1, detections: [detection(2), detection(1)] },
    { timestamp: 0, detections: [detection(1), detection(2)] },
  ], 2);
  assert.deepEqual(frames.map((frame) => frame.timestamp), [0, 1]);
  assert.deepEqual(frames[1].slots.map((slot) => slot.detection?.trackId), ["dancer-1", "dancer-2"]);
});

test("a slot stays empty when its number is missing, duplicated, weak or below the identity gate", () => {
  const [frame] = buildStableDancerFrames([{ timestamp: 0, detections: [
    detection(2), detection(2, { trackId: "other" }),
    detection(3, { confidence: 0.4 }),
    detection(4, { identityConfidence: IDENTITY_SLOT_THRESHOLD - 0.01 }),
    detection(5, { trackingState: "lost" }),
  ] }], 5);
  assert.deepEqual(frame.slots.map((slot) => slot.detection?.trackId), [undefined, undefined, undefined, undefined, undefined]);
  assert.ok(frame.slots.every((slot) => slot.trackingState === "lost" && slot.identityConfidence === 0));
});

test("a dancer numbered by elimination clears the identity gate", () => {
  assert.ok(GUESSED_IDENTITY_CONFIDENCE >= IDENTITY_SLOT_THRESHOLD);
  const [frame] = buildStableDancerFrames([{ timestamp: 0, detections: [
    detection(1, { identityConfidence: GUESSED_IDENTITY_CONFIDENCE }),
  ] }], 1);
  assert.equal(frame.slots[0].detection?.trackId, "dancer-1");
});

test("the score floor is configurable and the dancer count is bounded", () => {
  const [frame] = buildStableDancerFrames([{ timestamp: 0, detections: [detection(1, { confidence: 0.35 })] }], 1, 0.3);
  assert.equal(frame.slots[0].detection?.trackId, "dancer-1");
  assert.throws(() => buildStableDancerFrames([], 0));
  assert.equal(MAX_EXPECTED_PEOPLE, 15);
  assert.equal(buildStableDancerFrames([{ timestamp: 0, detections: [detection(15)] }], 15)[0].slots[14].detection?.trackId, "dancer-15");
  assert.throws(() => buildStableDancerFrames([], 16));
});
