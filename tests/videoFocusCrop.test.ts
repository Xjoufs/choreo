import {
  planFocusCropSamples,
  pixelCropSize,
  HEAD_MARGIN,
  FOOT_MARGIN,
  SIDE_MARGIN,
  MAX_CENTER_MOVEMENT_PER_SECOND,
  MAX_SCALE_CHANGE_PER_SECOND,
} from "../src/features/videoFocus/crop";
import type {
  FocusTargetSample,
  FocusCropSample,
  FocusAspectRatio,
  FocusBBox,
} from "../src/features/videoFocus/types";

// ── Helpers ──────────────────────────────────────────────────

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertOk(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function assertThrows(fn: () => unknown, messageContains: string): void {
  try {
    fn();
    throw new Error(`expected throw containing "${messageContains}"`);
  } catch (e) {
    if (e instanceof Error && !e.message.includes("expected throw")) {
      assertOk(e.message.includes(messageContains), `error message must contain "${messageContains}": ${e.message}`);
      return;
    }
    throw e;
  }
}

function assertBBoxClose(actual: FocusBBox, expected: FocusBBox, message: string): void {
  const eps = 1e-10;
  assertOk(
    Math.abs(actual.x1 - expected.x1) < eps &&
      Math.abs(actual.y1 - expected.y1) < eps &&
      Math.abs(actual.x2 - expected.x2) < eps &&
      Math.abs(actual.y2 - expected.y2) < eps,
    `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

function makeSample(overrides: Partial<FocusTargetSample> & { timeMs: number; bbox: FocusBBox }): FocusTargetSample {
  return {
    confidence: 1.0,
    state: "tracked",
    ...overrides,
  };
}

// ── Constants ────────────────────────────────────────────────

const SOURCE_1920 = { width: 1920, height: 1080 };
const SOURCE_PORTRAIT = { width: 1080, height: 1920 };

// ── Tests ─────────────────────────────────────────────────────

// --- T-108: 1920x1080 source-ratio crop has pixel ratio 16:9 ---
{
  const bbox: FocusBBox = { x1: 0.3, y1: 0.3, x2: 0.5, y2: 0.5 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });

  assertEqual(result.length, 1, "source-ratio yields one crop sample");
  const { width, height, pixelRatio } = pixelCropSize(result[0].crop, SOURCE_1920.width, SOURCE_1920.height);
  const expectedPixelRatio = 1920 / 1080;
  assertOk(
    Math.abs(pixelRatio - expectedPixelRatio) < 0.01,
    `1920x1080 source-ratio pixel ratio should be ${expectedPixelRatio.toFixed(3)}, got ${pixelRatio.toFixed(3)} (pixel ${width.toFixed(1)}x${height.toFixed(1)})`,
  );
}

// --- T-108: 1920x1080 9:16 crop has pixel ratio 9:16 ---
{
  const bbox: FocusBBox = { x1: 0.3, y1: 0.3, x2: 0.5, y2: 0.5 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "9:16",
  });

  const { width, height, pixelRatio } = pixelCropSize(result[0].crop, SOURCE_1920.width, SOURCE_1920.height);
  assertOk(
    Math.abs(pixelRatio - 9 / 16) < 0.01,
    `1920x1080 9:16 pixel ratio should be 0.5625, got ${pixelRatio.toFixed(4)} (pixel ${width.toFixed(1)}x${height.toFixed(1)})`,
  );
}

// --- T-108: 1080x1920 9:16 crop has pixel ratio 9:16 ---
{
  const bbox: FocusBBox = { x1: 0.3, y1: 0.3, x2: 0.5, y2: 0.5 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_PORTRAIT.width,
    sourceHeight: SOURCE_PORTRAIT.height,
    aspectRatio: "9:16",
  });

  const { width, height, pixelRatio } = pixelCropSize(result[0].crop, SOURCE_PORTRAIT.width, SOURCE_PORTRAIT.height);
  assertOk(
    Math.abs(pixelRatio - 9 / 16) < 0.01,
    `1080x1920 9:16 pixel ratio should be 0.5625, got ${pixelRatio.toFixed(4)} (pixel ${width.toFixed(1)}x${height.toFixed(1)})`,
  );
}

// --- Head margin expands body upwards ---
{
  const bbox: FocusBBox = { x1: 0.4, y1: 0.4, x2: 0.6, y2: 0.6 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const crop = result[0].crop;
  const cropCy = (crop.y1 + crop.y2) / 2;
  const bodyCy = (bbox.y1 + bbox.y2) / 2;
  assertOk(cropCy < bodyCy, `crop center y (${cropCy}) should be above body center y (${bodyCy})`);
}

// --- Foot margin expands body downwards ---
{
  const bbox: FocusBBox = { x1: 0.4, y1: 0.4, x2: 0.6, y2: 0.6 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const crop = result[0].crop;
  assertOk(crop.y1 <= 0.36 + 1e-10, `foot margin: crop.y1=${crop.y1} should be <= 0.36`);
  assertOk(crop.y2 >= 0.616 - 1e-10, `foot margin: crop.y2=${crop.y2} should be >= 0.616`);
}

// --- Side margins ---
{
  const bbox: FocusBBox = { x1: 0.4, y1: 0.4, x2: 0.6, y2: 0.6 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const crop = result[0].crop;
  const expandedX1 = 0.4 - 0.2 * SIDE_MARGIN;
  const expandedX2 = 0.6 + 0.2 * SIDE_MARGIN;
  assertOk(crop.x1 <= expandedX1 + 1e-10, `side margin: crop.x1=${crop.x1} should be <= ${expandedX1}`);
  assertOk(crop.x2 >= expandedX2 - 1e-10, `side margin: crop.x2=${crop.x2} should be >= ${expandedX2}`);
}

// --- T-108: Edge smoothing preserves ratio and remains in bounds ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 0, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
    makeSample({ timeMs: 1000, bbox: { x1: 0.7, y1: 0.3, x2: 0.8, y2: 0.4 }, state: "tracked" }),
  ];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });

  // Edge smoothing must not change the fitted aspect ratio
  for (let i = 0; i < result.length; i++) {
    const { pixelRatio } = pixelCropSize(result[i].crop, SOURCE_1920.width, SOURCE_1920.height);
    const expectedPixelRatio = 1920 / 1080;
    assertOk(
      Math.abs(pixelRatio - expectedPixelRatio) < 0.01,
      `edge smoothing: sample ${i} pixel ratio ${pixelRatio.toFixed(4)} should match source ${expectedPixelRatio.toFixed(4)}`,
    );
  }

  // All crops must remain in bounds
  for (let i = 0; i < result.length; i++) {
    const c = result[i].crop;
    assertOk(c.x1 >= 0 && c.x2 <= 1 && c.y1 >= 0 && c.y2 <= 1, `edge smoothing: sample ${i} must be in [0,1] bounds`);
  }
}

// --- Edge clamping ---
{
  const bbox: FocusBBox = { x1: 0.0, y1: 0.0, x2: 0.2, y2: 0.2 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const crop = result[0].crop;
  assertOk(crop.x1 >= 0, `clamp x1: ${crop.x1} >= 0`);
  assertOk(crop.y1 >= 0, `clamp y1: ${crop.y1} >= 0`);
  assertOk(crop.x2 <= 1, `clamp x2: ${crop.x2} <= 1`);
  assertOk(crop.y2 <= 1, `clamp y2: ${crop.y2} <= 1`);
}

// --- Edge clamping at right/bottom ---
{
  const bbox: FocusBBox = { x1: 0.8, y1: 0.8, x2: 1.0, y2: 1.0 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const crop = result[0].crop;
  assertOk(crop.x1 >= 0, `right clamp x1: ${crop.x1} >= 0`);
  assertOk(crop.y1 >= 0, `bottom clamp y1: ${crop.y1} >= 0`);
  assertOk(crop.x2 <= 1, `right clamp x2: ${crop.x2} <= 1`);
  assertOk(crop.y2 <= 1, `bottom clamp y2: ${crop.y2} <= 1`);
}

// --- Never upscale beyond full frame ---
{
  const bbox: FocusBBox = { x1: 0.05, y1: 0.05, x2: 0.95, y2: 0.95 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 0, bbox, state: "new" })];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "9:16",
  });
  const crop = result[0].crop;
  assertOk(crop.x2 - crop.x1 <= 1 + 1e-10, "crop width <= 1");
  assertOk(crop.y2 - crop.y1 <= 1 + 1e-10, "crop height <= 1");
  assertOk(crop.x1 >= 0 && crop.x2 <= 1, "crop within x bounds");
  assertOk(crop.y1 >= 0 && crop.y2 <= 1, "crop within y bounds");
}

// --- Deterministic ordering sorted by timeMs ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 3000, bbox: { x1: 0.5, y1: 0.5, x2: 0.6, y2: 0.6 }, state: "new" }),
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
    makeSample({ timeMs: 2000, bbox: { x1: 0.4, y1: 0.4, x2: 0.5, y2: 0.5 }, state: "tracked" }),
  ];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  assertEqual(result.length, 3, "3 crop samples");
  assertEqual(result[0].timeMs, 1000, "first by timeMs");
  assertEqual(result[1].timeMs, 2000, "second by timeMs");
  assertEqual(result[2].timeMs, 3000, "third by timeMs");
}

// --- Input immutability ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
    makeSample({ timeMs: 2000, bbox: { x1: 0.4, y1: 0.4, x2: 0.5, y2: 0.5 }, state: "tracked" }),
  ];
  const originalJson = JSON.stringify(samples);
  planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  assertEqual(JSON.stringify(samples), originalJson, "input samples must not be mutated");
}

// --- Center movement limit ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 0, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
    makeSample({ timeMs: 1000, bbox: { x1: 0.7, y1: 0.3, x2: 0.8, y2: 0.4 }, state: "tracked" }),
  ];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const crop1Cx = (result[0].crop.x1 + result[0].crop.x2) / 2;
  const crop2Cx = (result[1].crop.x1 + result[1].crop.x2) / 2;
  const dx = Math.abs(crop2Cx - crop1Cx);
  assertOk(dx <= 0.1201, `center movement dx=${dx} must not exceed max ${MAX_CENTER_MOVEMENT_PER_SECOND}`);
}

// --- Scale change limit ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 0, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
    makeSample({ timeMs: 1000, bbox: { x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9 }, state: "tracked" }),
  ];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const area1 = (result[0].crop.x2 - result[0].crop.x1) * (result[0].crop.y2 - result[0].crop.y1);
  const area2 = (result[1].crop.x2 - result[1].crop.x1) * (result[1].crop.y2 - result[1].crop.y1);
  const scale1 = Math.sqrt(area1);
  const scale2 = Math.sqrt(area2);
  const maxChange = MAX_SCALE_CHANGE_PER_SECOND * 1.0 * scale1;
  assertOk(
    Math.abs(scale2 - scale1) <= maxChange + 0.01,
    `scale change ${Math.abs(scale2 - scale1).toFixed(4)} should be <= max ${maxChange.toFixed(4)}`,
  );
}

// --- Exact byte-for-byte crop hold for .lost ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "tracked" }),
    makeSample({ timeMs: 2000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "lost" }),
  ];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  assertEqual(
    JSON.stringify(result[1].crop),
    JSON.stringify(result[0].crop),
    "lost sample must be byte-for-byte identical to previous crop",
  );
  assertOk(result[1].crop !== result[0].crop, "lost crop must be a copy, not shared reference");
}

// --- T-108: Consecutive loss frames must not fail, move, recenter, or zoom out ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "tracked" }),
    makeSample({ timeMs: 2000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "lost" }),
    makeSample({ timeMs: 3000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "lost" }),
    makeSample({ timeMs: 4000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "lost" }),
  ];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  assertEqual(result.length, 4, "4 crop samples for consecutive loss");
  // Each lost sample must copy the original safe crop exactly
  const originalJson = JSON.stringify(result[0].crop);
  assertEqual(JSON.stringify(result[1].crop), originalJson, "first loss = original");
  assertEqual(JSON.stringify(result[2].crop), originalJson, "second loss = same original");
  assertEqual(JSON.stringify(result[3].crop), originalJson, "third loss = same original");

  // Verify no movement/zooming/recentering: all centers and sizes identical
  for (let i = 1; i < result.length; i++) {
    const cx = (result[i].crop.x1 + result[i].crop.x2) / 2;
    const cy = (result[i].crop.y1 + result[i].crop.y2) / 2;
    const origCx = (result[0].crop.x1 + result[0].crop.x2) / 2;
    const origCy = (result[0].crop.y1 + result[0].crop.y2) / 2;
    assertOk(Math.abs(cx - origCx) < 1e-10, `consecutive loss ${i}: center x must not move`);
    assertOk(Math.abs(cy - origCy) < 1e-10, `consecutive loss ${i}: center y must not move`);
  }
}

// --- T-108: Lost-history hold: planning through selected time copies prior safe crop ---
{
  // Plan all samples up to and including the preview time, not just the selected sample
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "tracked" }),
    makeSample({ timeMs: 2000, bbox: { x1: 0.4, y1: 0.4, x2: 0.5, y2: 0.5 }, state: "tracked" }),
    makeSample({ timeMs: 3000, bbox: { x1: 0.5, y1: 0.5, x2: 0.6, y2: 0.6 }, state: "lost" }),
    makeSample({ timeMs: 4000, bbox: { x1: 0.5, y1: 0.5, x2: 0.6, y2: 0.6 }, state: "lost" }),
  ];

  // Plan through timeMs=3000 (inclusive) — should include samples at 1000,2000,3000
  const through3000 = samples.filter(s => s.timeMs <= 3000);
  const result = planFocusCropSamples({
    samples: through3000,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  // The lost sample at 3000 must copy the crop from 2000
  assertEqual(JSON.stringify(result[2].crop), JSON.stringify(result[1].crop), "lost-history: 3000ms copies 2000ms crop");
}

// --- First sample cannot be lost ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "lost" }),
  ];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "first sample",
  );
}

// --- T-108: Invalid state (malformed) rejects ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "invalid_state" as any }),
  ];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "invalid state",
  );
}

// --- T-108: Invalid bbox (x2 < x1) rejects ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.5, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
  ];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "invalid bbox",
  );
}

// --- T-108: Invalid bbox (out of range x2 > 1) rejects ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 1.5, y2: 0.4 }, state: "new" }),
  ];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "invalid bbox",
  );
}

// --- T-108: Invalid bbox (non-finite) rejects ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: NaN, x2: 0.4, y2: 0.4 }, state: "new" }),
  ];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "invalid bbox",
  );
}

// --- T-108: Negative timeMs rejects ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: -100, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
  ];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "invalid timeMs",
  );
}

// --- T-108: Duplicate timeMs rejects ---
{
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "new" }),
    makeSample({ timeMs: 1000, bbox: { x1: 0.4, y1: 0.4, x2: 0.5, y2: 0.5 }, state: "tracked" }),
  ];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "duplicate",
  );
}

// --- Invalid aspect ratio rejects ---
{
  const bbox: FocusBBox = { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 1000, bbox, state: "new" })];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "1:1" as FocusAspectRatio,
      }),
    "invalid aspect ratio",
  );
}

// --- Invalid source dimensions reject ---
{
  const bbox: FocusBBox = { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 };
  const samples: FocusTargetSample[] = [makeSample({ timeMs: 1000, bbox, state: "new" })];
  assertThrows(
    () =>
      planFocusCropSamples({
        samples,
        sourceWidth: 0,
        sourceHeight: 1080,
        aspectRatio: "source",
      }),
    "source dimensions",
  );
}

// --- Reacquired sample does not smooth ---
{
  const diffBbox: FocusBBox = { x1: 0.7, y1: 0.3, x2: 0.8, y2: 0.4 };
  const samples: FocusTargetSample[] = [
    makeSample({ timeMs: 1000, bbox: { x1: 0.3, y1: 0.3, x2: 0.4, y2: 0.4 }, state: "tracked" }),
    makeSample({ timeMs: 1200, bbox: diffBbox, state: "reacquired" }),
  ];
  const result = planFocusCropSamples({
    samples,
    sourceWidth: SOURCE_1920.width,
    sourceHeight: SOURCE_1920.height,
    aspectRatio: "source",
  });
  const crop2Cx = (result[1].crop.x1 + result[1].crop.x2) / 2;
  const bbox2Cx = (diffBbox.x1 + diffBbox.x2) / 2;
  assertOk(
    Math.abs(crop2Cx - bbox2Cx) < 0.15,
    `reacquired crop center x (${crop2Cx.toFixed(4)}) should be close to bbox center x (${bbox2Cx.toFixed(4)})`,
  );
}

// --- Empty samples array rejects ---
{
  assertThrows(
    () =>
      planFocusCropSamples({
        samples: [],
        sourceWidth: SOURCE_1920.width,
        sourceHeight: SOURCE_1920.height,
        aspectRatio: "source",
      }),
    "non-empty array",
  );
}

// --- Constants match spec ---
{
  assertEqual(HEAD_MARGIN, 0.2, "HEAD_MARGIN = 0.20");
  assertEqual(FOOT_MARGIN, 0.08, "FOOT_MARGIN = 0.08");
  assertEqual(SIDE_MARGIN, 0.35, "SIDE_MARGIN = 0.35");
  assertEqual(MAX_CENTER_MOVEMENT_PER_SECOND, 0.12, "MAX_CENTER_MOVEMENT_PER_SECOND = 0.12");
  assertEqual(MAX_SCALE_CHANGE_PER_SECOND, 0.18, "MAX_SCALE_CHANGE_PER_SECOND = 0.18");
}

console.log("videoFocusCrop.test.ts: all tests passed");
