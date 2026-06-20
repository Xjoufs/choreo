import {
  buildFilteredAICandidates,
  filterProjectedAICandidates,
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
