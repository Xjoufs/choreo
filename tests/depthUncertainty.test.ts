import {
  analyzeDepthUncertainty,
  applyDancerDepthLayer,
  getDepthLayerForStageY,
  isCandidateDepthUncertain,
} from "../src/utils/depthUncertainty";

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

assertEqual(getDepthLayerForStageY(25), "back", "back layer");
assertEqual(getDepthLayerForStageY(55), "middle", "middle layer");
assertEqual(getDepthLayerForStageY(85), "front", "front layer");

assertEqual(
  isCandidateDepthUncertain({
    source: "ankle_midpoint",
    reason: "calibrated_homography",
  }),
  false,
  "ankle homography is not uncertain",
);
assertEqual(
  isCandidateDepthUncertain({
    source: "bbox_bottom_center",
    reason: "calibrated_homography",
  }),
  true,
  "bbox fallback is uncertain",
);
assertEqual(
  isCandidateDepthUncertain({
    source: "ankle_midpoint",
    reason: "calibrated_out_of_bounds_clamped",
  }),
  true,
  "projection degradation is uncertain",
);

const analysis = analyzeDepthUncertainty([
  {
    source: "ankle_midpoint",
    reason: "calibrated_homography",
    stagePoint: { x: 20, y: 76 },
  },
  {
    source: "bbox_bottom_center",
    reason: "calibrated_homography",
    stagePoint: { x: 24, y: 78 },
  },
  {
    source: "ankle_midpoint",
    reason: "calibrated_homography",
    stagePoint: { x: 55, y: 77 },
  },
]);

assertEqual(analysis.uncertain, true, "analysis uncertain");
assertIncludes(analysis.reasons, "missing_feet", "missing feet reason");
assertIncludes(analysis.reasons, "overlap", "overlap reason");
assertIncludes(analysis.reasons, "vertical_compression", "compression reason");

const layered = applyDancerDepthLayer(
  [
    { id: 1, name: "1", x: 20, y: 80, depthUncertain: true },
    { id: 2, name: "2", x: 40, y: 70, depthUncertain: true },
  ],
  1,
  "back",
);

assertEqual(layered[0].depthLayer, "back", "manual depth layer");
assertEqual(layered[0].depthUncertain, false, "manual depth clears uncertainty");
assertEqual(layered[1].depthUncertain, true, "other dancers unchanged");
