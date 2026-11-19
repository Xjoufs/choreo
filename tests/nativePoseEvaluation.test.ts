import {
  aggregateNativePoseEvaluation,
  evaluateNativePoseCase,
  selectNativePoseEngine,
} from "../tools/evaluation/nativePoseEvaluation";
import type {
  NativePoseAnalysisResponse,
  NativePoseCaseEvaluation,
  NativePoseEngine,
} from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const assignmentResponse: NativePoseAnalysisResponse = {
  engine: "vision-2d",
  platform: "ios",
  model: "fixture",
  sampleFps: 10,
  processingTimeSeconds: 1,
  frames: [{
    timestamp: 0.03,
    imageSize: { width: 100, height: 100 },
    needsReview: false,
    identityBreaks: [],
    persons: [
      {
        trackId: "track-b",
        trackingState: "tracked",
        identityConfidence: 0.9,
        confidence: 0.9,
        bbox: { x1: 5, y1: 0, x2: 15, y2: 20 },
        footPoint: { x: 10, y: 0 },
        keypoints: [],
        needsReview: false,
      },
      {
        trackId: "track-a",
        trackingState: "tracked",
        identityConfidence: 0.9,
        confidence: 0.9,
        bbox: { x1: 15, y1: 0, x2: 25, y2: 20 },
        footPoint: { x: 20, y: 0 },
        keypoints: [],
        needsReview: false,
      },
    ],
  }],
};
const assignmentEvaluation = evaluateNativePoseCase({
  caseId: "assignment",
  response: assignmentResponse,
  groundTruthFrames: [{
    timestamp: 0,
    imageSize: { width: 100, height: 100 },
    persons: [
      { identity: "a", footPoint: { x: 9, y: 0 } },
      { identity: "b", footPoint: { x: 0, y: 0 } },
    ],
  }],
  expectedPeople: 2,
  expectedFrameCount: 1,
  durationSeconds: 1,
  processingTimeSeconds: 1,
  peakMemoryMB: 100,
  energyImpact: "low",
  formationSegmentAccuracy: 1,
  transitionIntervalAccuracy: 1,
  maxNormalizedMatchDistance: 0.111,
  maxTimestampDeltaSeconds: 0.05,
});
assertEqual(assignmentEvaluation.missedPeopleRate, 0, "global frame matching avoids greedy false misses");
assertEqual(assignmentEvaluation.complete, true, "nearby timestamp frames satisfy a configured complete case");
const reusedFrameEvaluation = evaluateNativePoseCase({
  caseId: "reused-frame",
  response: assignmentResponse,
  groundTruthFrames: [
    {
      timestamp: 0,
      imageSize: { width: 100, height: 100 },
      persons: [
        { identity: "a", footPoint: { x: 9, y: 0 } },
        { identity: "b", footPoint: { x: 0, y: 0 } },
      ],
    },
    {
      timestamp: 0.04,
      imageSize: { width: 100, height: 100 },
      persons: [
        { identity: "a", footPoint: { x: 9, y: 0 } },
        { identity: "b", footPoint: { x: 0, y: 0 } },
      ],
    },
  ],
  expectedPeople: 2,
  expectedFrameCount: 2,
  durationSeconds: 1,
  processingTimeSeconds: 1,
  peakMemoryMB: 100,
  energyImpact: "low",
  formationSegmentAccuracy: 1,
  transitionIntervalAccuracy: 1,
  maxTimestampDeltaSeconds: 0.1,
});
assertEqual(reusedFrameEvaluation.complete, false, "one prediction frame cannot complete two annotation frames");

function caseResult(
  caseId: string,
  engine: NativePoseEngine,
  identitySwitches: number,
): NativePoseCaseEvaluation {
  return {
    caseId,
    engine,
    complete: true,
    identitySwitches,
    trackFragments: identitySwitches,
    missedPeopleRate: engine === "vision-2d" ? 0.05 : 0.08,
    meanFootPointError: engine === "vision-2d" ? 0.03 : 0.04,
    formationSegmentAccuracy: 0.9,
    transitionIntervalAccuracy: 0.85,
    needsReviewRate: engine === "vision-2d" ? 0.1 : 0.12,
    processingSecondsPerVideoMinute: engine === "vision-2d" ? 25 : 20,
    peakMemoryMB: 400,
    energyImpact: "medium",
  };
}

const CASE_IDS = Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`);
const THRESHOLDS = {
  requiredCaseIds: CASE_IDS,
  maxIdentitySwitchesPerCase: 1,
  maxMissedPeopleRate: 0.2,
  maxMeanFootPointError: 0.1,
  maxNeedsReviewRate: 0.3,
};
const allCases = (engine: NativePoseEngine, identitySwitches: number) =>
  CASE_IDS.map((caseId) => caseResult(caseId, engine, identitySwitches));

const incomplete = aggregateNativePoseEvaluation([
  caseResult("case-01", "coreml", 0),
  caseResult("case-01", "vision-2d", 0),
]);
assertEqual(selectNativePoseEngine(incomplete, THRESHOLDS).status, "insufficient-evidence", "partial runs cannot select an engine");

// T-104（2026-11）：先测 Core ML；Core ML 过了就定它，不需要 Vision 的对照结果。
const coremlOnly = aggregateNativePoseEvaluation(allCases("coreml", 0));
assertEqual(coremlOnly[0].energyImpact, "medium", "known energy values aggregate to their worst measured level");
const coremlDecision = selectNativePoseEngine(coremlOnly, THRESHOLDS);
assertEqual(coremlDecision.status, "selected", "complete passing Core ML evidence selects an engine");
assertEqual(coremlDecision.selectedEngine, "coreml", "Core ML is confirmed on its own evidence");

const both = aggregateNativePoseEvaluation([...allCases("vision-2d", 0), ...allCases("coreml", 1)]);
assertEqual(both.map((aggregate) => aggregate.engine).join(","), "coreml,vision-2d", "aggregates follow the preference order");
assertEqual(selectNativePoseEngine(both, THRESHOLDS).selectedEngine, "coreml",
  "a passing Core ML is kept even when Vision scores better");

// Core ML 没过：要有完整的 Vision 结果才能决定；Vision 过了它就是后备。
const coremlFails = allCases("coreml", 3);
assertEqual(selectNativePoseEngine(aggregateNativePoseEvaluation(coremlFails), THRESHOLDS).status, "insufficient-evidence",
  "a failing Core ML needs complete Vision fallback evidence before a decision");
const fallback = selectNativePoseEngine(aggregateNativePoseEvaluation([...coremlFails, ...allCases("vision-2d", 0)]), THRESHOLDS);
assertEqual(fallback.status, "selected", "a passing fallback is selected");
assertEqual(fallback.selectedEngine, "vision-2d", "Vision is selected only as the fallback");
assertEqual(
  selectNativePoseEngine(aggregateNativePoseEvaluation([...coremlFails, ...allCases("vision-2d", 3)]), THRESHOLDS).status,
  "no-qualified-engine",
  "analysis stays experimental when neither engine passes",
);

assertEqual(
  selectNativePoseEngine(coremlOnly.map((aggregate) => ({ ...aggregate, meanProcessingSecondsPerVideoMinute: null })), THRESHOLDS).status,
  "insufficient-evidence",
  "missing performance evidence blocks selection",
);
assertEqual(
  selectNativePoseEngine(coremlOnly.map((aggregate) => ({ ...aggregate, meanFootPointError: Number.NaN })), THRESHOLDS).status,
  "insufficient-evidence",
  "non-finite metric evidence blocks selection",
);
const incompleteCaseMetrics = aggregateNativePoseEvaluation([
  { ...caseResult("case-01", "vision-2d", 0), formationSegmentAccuracy: null },
  { ...caseResult("case-01", "coreml", 0), energyImpact: "unknown" },
]);
assertEqual(
  incompleteCaseMetrics.every((aggregate) => aggregate.completeCaseIds.length === 0),
  true,
  "a case is incomplete when any quality or performance metric is missing",
);
let duplicateError = "";
try {
  aggregateNativePoseEvaluation([...allCases("coreml", 0), caseResult("case-01", "coreml", 0)]);
} catch (error) {
  duplicateError = error instanceof Error ? error.message : String(error);
}
assertEqual(duplicateError.includes("duplicate"), true, "duplicate engine/case records are rejected");
assertEqual(
  selectNativePoseEngine([...coremlOnly, coremlOnly[0]], THRESHOLDS).status,
  "insufficient-evidence",
  "duplicate engine aggregates block selection",
);

console.log("nativePoseEvaluation tests passed");
