import assert from "node:assert/strict";
import test from "node:test";

import { buildReviewVideoLabels } from "../src/components/workflow/reviewVideoOverlay";
import type { FormationDancer } from "../src/types/formation";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

const dancers: FormationDancer[] = [{
  id: 1,
  name: "1",
  x: 50,
  y: 50,
  trackId: "track-1",
}];

function frame(
  timestamp = 10,
  trackId = "track-1",
  bbox = { x1: 400, y1: 200, x2: 600, y2: 800 },
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1000, height: 1000 },
    persons: [{
      trackId,
      trackingState: "tracked",
      identityConfidence: 0.9,
      confidence: 0.9,
      keypoints: [],
      footPoint: { x: 500, y: 800 },
      bbox,
      needsReview: false,
    }],
    identityBreaks: [],
    needsReview: false,
  };
}

test("a matching analyzed box produces one normalized highlighted label", () => {
  assert.deepEqual(
    buildReviewVideoLabels({
      frames: [frame()],
      dancers,
      currentTime: 10,
      sampleFps: 1,
      highlightedTrackIds: ["track-1"],
    }),
    [{
      dancerId: 1,
      trackId: "track-1",
      normalizedX: 0.5,
      normalizedY: 0.2,
      normalizedFootY: 0.8,
      highlighted: true,
    }],
  );
});

test("an ambiguity track override labels the real source box without changing input dancers", () => {
  const original = structuredClone(dancers);
  const labels = buildReviewVideoLabels({
    frames: [frame(10, "ambiguous-track")],
    dancers,
    currentTime: 10,
    sampleFps: 1,
    reviewTrackLabels: new Map([["ambiguous-track", 1]]),
  });

  assert.equal(labels[0]?.dancerId, 1);
  assert.equal(labels[0]?.trackId, "ambiguous-track");
  assert.deepEqual(dancers, original);
});

test("video labels fail closed when time, dimensions, boxes, or tracks are unreliable", () => {
  const cases: Array<{ name: string; input: Parameters<typeof buildReviewVideoLabels>[0] }> = [
    {
      name: "stale frame",
      input: { frames: [frame(9.4)], dancers, currentTime: 10, sampleFps: 1 },
    },
    {
      name: "non-finite time",
      input: { frames: [frame()], dancers, currentTime: Number.NaN, sampleFps: 1 },
    },
    {
      name: "zero image size",
      input: {
        frames: [{ ...frame(), imageSize: { width: 0, height: 1000 } }],
        dancers,
        currentTime: 10,
        sampleFps: 1,
      },
    },
    {
      name: "inverted box",
      input: {
        frames: [frame(10, "track-1", { x1: 600, y1: 800, x2: 400, y2: 200 })],
        dancers,
        currentTime: 10,
        sampleFps: 1,
      },
    },
    {
      name: "out of bounds box",
      input: {
        frames: [frame(10, "track-1", { x1: -1, y1: 200, x2: 600, y2: 800 })],
        dancers,
        currentTime: 10,
        sampleFps: 1,
      },
    },
    {
      name: "unknown track",
      input: { frames: [frame(10, "other-track")], dancers, currentTime: 10, sampleFps: 1 },
    },
  ];

  for (const item of cases) {
    assert.deepEqual(buildReviewVideoLabels(item.input), [], item.name);
  }
});

// ---- 2026-11-14：编号牌不挡脸 ----
import { REVIEW_TAG_SIZE, reviewTagPosition } from "../src/components/workflow/reviewVideoOverlay";

test("the number tag sits under the dancer's feet, clear of the whole body", () => {
  const [label] = buildReviewVideoLabels({ frames: [frame()], dancers, currentTime: 10, sampleFps: 1 });
  const rect = { renderedW: 400, renderedH: 400, offsetX: 10, offsetY: 30 };
  const tag = reviewTagPosition(label, rect);
  const bodyTop = rect.offsetY + 0.2 * rect.renderedH;
  const bodyBottom = rect.offsetY + 0.8 * rect.renderedH;
  assert.ok(tag.top >= bodyBottom, `tag top ${tag.top} must be below the feet at ${bodyBottom}`);
  assert.ok(tag.top > bodyTop + 100, "nowhere near the head");
  assert.equal(tag.left + REVIEW_TAG_SIZE / 2, rect.offsetX + 0.5 * rect.renderedW, "centred under the person");
});

test("with no room under the feet the tag goes above the head, and never leaves the picture", () => {
  const rect = { renderedW: 400, renderedH: 400, offsetX: 0, offsetY: 0 };
  // 脚贴着画面底边：改贴头顶上方，仍然不压在人身上。
  const low = reviewTagPosition({ normalizedX: 0.5, normalizedY: 0.4, normalizedFootY: 0.99 }, rect);
  assert.ok(low.top + REVIEW_TAG_SIZE <= 0.4 * 400, `tag bottom ${low.top + REVIEW_TAG_SIZE} must be above the head at 160`);
  // 人占满整个画面高度：只能压在画面底边以内。
  const full = reviewTagPosition({ normalizedX: 0.999, normalizedY: 0, normalizedFootY: 1 }, rect);
  assert.equal(full.top, 400 - REVIEW_TAG_SIZE);
  assert.ok(full.left + REVIEW_TAG_SIZE <= 400);
});
