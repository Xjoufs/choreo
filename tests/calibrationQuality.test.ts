import {
  validateVideoCalibrationCorners,
  type CalibrationQualityWarningCode,
} from "../src/utils/calibrationQuality";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertIncludes<T>(values: T[], expected: T, message: string): void {
  if (!values.includes(expected)) {
    throw new Error(`${message}: expected ${String(expected)} in ${values.join(", ")}`);
  }
}

const valid = validateVideoCalibrationCorners(
  [
    { x: 120, y: 110 },
    { x: 900, y: 130 },
    { x: 860, y: 680 },
    { x: 150, y: 710 },
  ],
  { width: 1000, height: 800 },
);

assertEqual(valid.valid, true, "valid corners");
assertEqual(valid.severity, "ok", "valid severity");
assertEqual(valid.warnings.length, 0, "valid warnings");

const crossed = validateVideoCalibrationCorners(
  [
    { x: 120, y: 110 },
    { x: 900, y: 130 },
    { x: 150, y: 710 },
    { x: 860, y: 680 },
  ],
  { width: 1000, height: 800 },
);

assertEqual(crossed.valid, false, "crossed corners");
assertIncludes<CalibrationQualityWarningCode>(
  crossed.warnings.map((warning) => warning.code),
  "point_order_crossed",
  "crossed warning",
);

const tooSmall = validateVideoCalibrationCorners(
  [
    { x: 100, y: 100 },
    { x: 130, y: 102 },
    { x: 129, y: 128 },
    { x: 101, y: 127 },
  ],
  { width: 1000, height: 800 },
);

assertEqual(tooSmall.valid, false, "too small corners");
assertIncludes<CalibrationQualityWarningCode>(
  tooSmall.warnings.map((warning) => warning.code),
  "area_too_small",
  "area warning",
);

const tooClose = validateVideoCalibrationCorners(
  [
    { x: 100, y: 100 },
    { x: 104, y: 101 },
    { x: 860, y: 680 },
    { x: 150, y: 710 },
  ],
  { width: 1000, height: 800 },
);

assertEqual(tooClose.valid, false, "too close corners");
assertIncludes<CalibrationQualityWarningCode>(
  tooClose.warnings.map((warning) => warning.code),
  "points_too_close",
  "distance warning",
);
