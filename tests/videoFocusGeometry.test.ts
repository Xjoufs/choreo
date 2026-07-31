import {
  calculateFocusOutputSize,
  mapPressToVideoPoint,
} from "../src/features/videoFocus/geometry";

const point = mapPressToVideoPoint({
  pressX: 195,
  pressY: 422,
  viewWidth: 390,
  viewHeight: 844,
  videoWidth: 1920,
  videoHeight: 1080,
});
if (!point || Math.abs(point.x - 0.5) > 0.001 || Math.abs(point.y - 0.5) > 0.001) {
  throw new Error("center tap must map to normalized video center");
}

const blackBarPoint = mapPressToVideoPoint({
  pressX: 195,
  pressY: 100,
  viewWidth: 390,
  viewHeight: 844,
  videoWidth: 1920,
  videoHeight: 1080,
});
if (blackBarPoint !== null) {
  throw new Error("taps in contain-layout black bars must be rejected");
}

const pillarboxPoint = mapPressToVideoPoint({
  pressX: 100,
  pressY: 195,
  viewWidth: 844,
  viewHeight: 390,
  videoWidth: 1080,
  videoHeight: 1920,
});
if (pillarboxPoint !== null) {
  throw new Error("taps in contain-layout pillarboxes must be rejected");
}

const portrait = calculateFocusOutputSize(3840, 2160, "9:16");
if (portrait.width !== 1440 || portrait.height !== 2560) {
  throw new Error("9:16 2K output must be 1440x2560");
}

const source = calculateFocusOutputSize(3840, 2160, "source");
if (source.width !== 2560 || source.height !== 1440) {
  throw new Error("source-ratio 4K input must cap at 2560x1440");
}

const smallSource = calculateFocusOutputSize(1280, 720, "source");
if (smallSource.width !== 1280 || smallSource.height !== 720) {
  throw new Error("source-ratio output must never upscale");
}

const oddSource = calculateFocusOutputSize(1919, 1079, "source");
if (oddSource.width % 2 !== 0 || oddSource.height % 2 !== 0) {
  throw new Error("output dimensions must always be even");
}

const nanPoint = mapPressToVideoPoint({
  pressX: Number.NaN,
  pressY: 422,
  viewWidth: 390,
  viewHeight: 844,
  videoWidth: 1920,
  videoHeight: 1080,
});
if (nanPoint !== null) {
  throw new Error("NaN press coordinates must be rejected");
}

const infinitePoint = mapPressToVideoPoint({
  pressX: 195,
  pressY: Number.POSITIVE_INFINITY,
  viewWidth: 390,
  viewHeight: 844,
  videoWidth: 1920,
  videoHeight: 1080,
});
if (infinitePoint !== null) {
  throw new Error("infinite press coordinates must be rejected");
}

for (const invalidDimension of [Number.NaN, Number.POSITIVE_INFINITY]) {
  let rejected = false;
  try {
    calculateFocusOutputSize(invalidDimension, 1080, "source");
  } catch {
    rejected = true;
  }
  if (!rejected) {
    throw new Error("non-finite source dimensions must be rejected");
  }
}
