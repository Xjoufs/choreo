import {
  buildFilteredAICandidates,
  filterProjectedAICandidates,
  shouldWarnCalibrationProjection,
  type CandidatePoseInput,
  type RejectedAICandidateReason,
} from "../src/cv/aiCandidateFiltering";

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

function assertTruthy(value: unknown, message: string): void {
  if (!value) {
    throw new Error(message);
  }
}

function assertInStageBounds(value: number, message: string): void {
  if (value < 0 || value > 100) {
    throw new Error(`${message}: expected 0..100, got ${value}`);
  }
}

function poseAt(x: number, y: number, score = 0.9): CandidatePoseInput {
  const keypoints = Array.from({ length: 33 }, () => ({
    x,
    y,
    visibility: 0.2,
  }));

  for (const index of [23, 24, 25, 26, 27, 28]) {
    keypoints[index] = { x, y: y + 0.02, visibility: 0.9 };
  }
  keypoints[27] = { x: x - 0.015, y, visibility: 0.9 };
  keypoints[28] = { x: x + 0.015, y, visibility: 0.9 };

  return { keypoints, score };
}

function fallbackPose(score = 0.8): CandidatePoseInput {
  return {
    keypoints: Array.from({ length: 33 }, () => ({
      x: 0.5,
      y: 0.5,
      visibility: 0.1,
    })),
    score,
  };
}

const result = buildFilteredAICandidates({
  persons: [
    poseAt(0.1, 0.8),
    poseAt(0.25, 0.8),
    poseAt(0.4, 0.8),
    poseAt(0.55, 0.8),
    poseAt(0.7, 0.8),
    poseAt(0.105, 0.8),
    fallbackPose(),
  ],
  expectedPeople: 5,
  imageWidth: 1920,
  imageHeight: 1080,
  projectPoint: ({ x, y }) => ({
    stagePoint: { x: x * 100, y: y * 100 },
    calibrated: true,
    reason: "calibrated_homography",
  }),
});

assertEqual(result.summary.rawDetected, 7, "rawDetected");
assertEqual(result.summary.acceptedCount, 5, "acceptedCount");
assertEqual(result.summary.expectedPeople, 5, "expectedPeople");
assertEqual(result.summary.calibrated, true, "calibrated");
assertEqual(result.candidates.length, 5, "candidate count");

const rejectedReasons = result.summary.rejected.map((r) => r.reason);
assertIncludes<RejectedAICandidateReason>(
  rejectedReasons,
  "duplicate_stage_point",
  "duplicate rejection",
);
assertIncludes<RejectedAICandidateReason>(
  rejectedReasons,
  "fallback_center",
  "fallback rejection",
);

const projected = filterProjectedAICandidates(
  [
    projectedCandidate(1, 10, 80, "ankle_midpoint"),
    projectedCandidate(2, 25, 80, "ankle_midpoint"),
    projectedCandidate(3, 40, 80, "ankle_midpoint"),
    projectedCandidate(4, 55, 80, "ankle_midpoint"),
    projectedCandidate(5, 70, 80, "ankle_midpoint"),
    projectedCandidate(6, 10.5, 80, "ankle_midpoint"),
    projectedCandidate(7, 50, 50, "fallback_center"),
  ],
  {
    rawDetected: 7,
    expectedPeople: 5,
    calibrated: true,
  },
);

assertEqual(projected.summary.rawDetected, 7, "projected rawDetected");
assertEqual(projected.candidates.length, 5, "projected candidate count");
assertIncludes<RejectedAICandidateReason>(
  projected.summary.rejected.map((r) => r.reason),
  "duplicate_stage_point",
  "projected duplicate rejection",
);
assertIncludes<RejectedAICandidateReason>(
  projected.summary.rejected.map((r) => r.reason),
  "fallback_center",
  "projected fallback rejection",
);

const projectedOutOfBounds = filterProjectedAICandidates(
  [
    projectedCandidate(1, -20, 80, "ankle_midpoint"),
    projectedCandidate(2, 40, 130, "ankle_midpoint"),
    projectedCandidate(3, 140, -10, "bbox_bottom_center"),
  ],
  {
    rawDetected: 3,
    expectedPeople: 5,
    calibrated: true,
  },
);

assertEqual(projectedOutOfBounds.summary.rawDetected, 3, "out-of-bounds rawDetected");
assertEqual(projectedOutOfBounds.summary.acceptedCount, 3, "out-of-bounds acceptedCount");
assertEqual(projectedOutOfBounds.summary.degradedCount, 3, "out-of-bounds degradedCount");
assertEqual(projectedOutOfBounds.summary.rejected.length, 0, "out-of-bounds rejected count");
assertEqual(projectedOutOfBounds.candidates.length, 3, "out-of-bounds candidate count");
for (const candidate of projectedOutOfBounds.candidates) {
  assertEqual(
    candidate.reason,
    "calibrated_out_of_bounds_clamped",
    "out-of-bounds candidate reason",
  );
  assertTruthy(candidate.originalStagePoint, "out-of-bounds originalStagePoint");
  assertInStageBounds(candidate.stagePoint.x, "out-of-bounds clamped x");
  assertInStageBounds(candidate.stagePoint.y, "out-of-bounds clamped y");
}

const sameCornerOutOfBounds = filterProjectedAICandidates(
  [
    projectedCandidateWithRaw(1, 0.12, 0.82, -12, -46, "ankle_midpoint"),
    projectedCandidateWithRaw(2, 0.34, 0.86, -11, -45, "ankle_midpoint"),
    projectedCandidateWithRaw(3, 0.58, 0.79, -10, -44, "ankle_midpoint"),
    projectedCandidateWithRaw(4, 0.82, 0.84, -9, -43, "ankle_midpoint"),
  ],
  {
    rawDetected: 4,
    expectedPeople: 4,
    calibrated: true,
  },
);

assertEqual(
  sameCornerOutOfBounds.summary.acceptedCount,
  4,
  "same-corner out-of-bounds acceptedCount",
);
assertEqual(
  sameCornerOutOfBounds.summary.degradedCount,
  4,
  "same-corner out-of-bounds degradedCount",
);
assertEqual(
  sameCornerOutOfBounds.summary.rejected.length,
  0,
  "same-corner out-of-bounds rejected count",
);
assertEqual(sameCornerOutOfBounds.candidates[0].stagePoint.x, 12, "linear fallback x #1");
assertEqual(sameCornerOutOfBounds.candidates[3].stagePoint.x, 82, "linear fallback x #4");

assertEqual(
  shouldWarnCalibrationProjection(sameCornerOutOfBounds.summary),
  true,
  "warns when calibrated candidates degrade out of bounds",
);
assertEqual(
  shouldWarnCalibrationProjection({
    ...sameCornerOutOfBounds.summary,
    calibrated: false,
  }),
  false,
  "does not warn for uncalibrated linear fallback",
);
assertEqual(
  shouldWarnCalibrationProjection({
    ...sameCornerOutOfBounds.summary,
    degradedCount: 0,
  }),
  false,
  "does not warn when no candidates degrade",
);

function projectedCandidate(
  id: number,
  stageX: number,
  stageY: number,
  source: "ankle_midpoint" | "bbox_bottom_center" | "fallback_center",
) {
  return {
    id,
    x: stageX / 100,
    y: stageY / 100,
    confidence: 0.9,
    source,
    rawImagePoint: { x: stageX / 100, y: stageY / 100 },
    stagePoint: { x: stageX, y: stageY },
    reason: "calibrated_homography" as const,
    calibrated: true,
  };
}

function projectedCandidateWithRaw(
  id: number,
  rawX: number,
  rawY: number,
  stageX: number,
  stageY: number,
  source: "ankle_midpoint" | "bbox_bottom_center" | "fallback_center",
) {
  return {
    id,
    x: stageX / 100,
    y: stageY / 100,
    confidence: 0.9,
    source,
    rawImagePoint: { x: rawX, y: rawY },
    stagePoint: { x: stageX, y: stageY },
    reason: "calibrated_homography" as const,
    calibrated: true,
  };
}
