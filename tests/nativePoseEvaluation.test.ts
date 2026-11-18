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

const incomplete = aggregateNativePoseEvaluation([
  caseResult("case-01", "vision-2d", 0),
  caseResult("case-01", "mediapipe", 1),
]);
const incompleteDecision = selectNativePoseEngine(incomplete, {
  requiredCaseIds: Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`),
  maxIdentitySwitchesPerCase: 1,
  maxMissedPeopleRate: 0.2,
  maxMeanFootPointError: 0.1,
  maxNeedsReviewRate: 0.3,
});
assertEqual(incompleteDecision.status, "insufficient-evidence", "partial runs cannot select an engine");

const completeCases: NativePoseCaseEvaluation[] = [];
for (let index = 1; index <= 10; index += 1) {
  const caseId = `case-${String(index).padStart(2, "0")}`;
  completeCases.push(caseResult(caseId, "vision-2d", 0));
  completeCases.push(caseResult(caseId, "mediapipe", 1));
}

const aggregates = aggregateNativePoseEvaluation(completeCases);
assertEqual(aggregates[0].energyImpact, "medium", "known energy values aggregate to their worst measured level");
assertEqual(
  selectNativePoseEngine([aggregates[0]], {
    requiredCaseIds: Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`),
    maxIdentitySwitchesPerCase: 1,
    maxMissedPeopleRate: 0.2,
    maxMeanFootPointError: 0.1,
    maxNeedsReviewRate: 0.3,
  }).status,
  "insufficient-evidence",
  "one engine aggregate cannot satisfy paired evidence",
);
const missingPerformance = aggregates.map((aggregate) =>
  aggregate.engine === "mediapipe"
    ? { ...aggregate, meanProcessingSecondsPerVideoMinute: null }
    : aggregate,
);
assertEqual(
  selectNativePoseEngine(missingPerformance, {
    requiredCaseIds: Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`),
    maxIdentitySwitchesPerCase: 1,
    maxMissedPeopleRate: 0.2,
    maxMeanFootPointError: 0.1,
    maxNeedsReviewRate: 0.3,
  }).status,
  "insufficient-evidence",
  "missing performance evidence blocks selection",
);
const nonFiniteEvidence = aggregates.map((aggregate) =>
  aggregate.engine === "mediapipe"
    ? { ...aggregate, meanFootPointError: Number.NaN }
    : aggregate,
);
assertEqual(
  selectNativePoseEngine(nonFiniteEvidence, {
    requiredCaseIds: Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`),
    maxIdentitySwitchesPerCase: 1,
    maxMissedPeopleRate: 0.2,
    maxMeanFootPointError: 0.1,
    maxNeedsReviewRate: 0.3,
  }).status,
  "insufficient-evidence",
  "non-finite metric evidence blocks selection",
);
const incompleteCaseMetrics = aggregateNativePoseEvaluation([
  { ...caseResult("case-01", "vision-2d", 0), formationSegmentAccuracy: null },
  { ...caseResult("case-01", "mediapipe", 0), energyImpact: "unknown" },
]);
assertEqual(
  incompleteCaseMetrics.every((aggregate) => aggregate.completeCaseIds.length === 0),
  true,
  "a case is incomplete when any quality or performance metric is missing",
);
let duplicateError = "";
try {
  aggregateNativePoseEvaluation([...completeCases, completeCases[0]]);
} catch (error) {
  duplicateError = error instanceof Error ? error.message : String(error);
}
assertEqual(duplicateError.includes("duplicate"), true, "duplicate engine/case records are rejected");
const decision = selectNativePoseEngine(aggregates, {
  requiredCaseIds: Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`),
  maxIdentitySwitchesPerCase: 1,
  maxMissedPeopleRate: 0.2,
  maxMeanFootPointError: 0.1,
  maxNeedsReviewRate: 0.3,
});
assertEqual(decision.status, "selected", "complete passing evidence can select an engine");
assertEqual(decision.selectedEngine, "vision-2d", "identity continuity wins before runtime speed");

assertEqual(aggregates.some((aggregate) => aggregate.engine === "coreml"), false,
  "engines without results are not aggregated");
const threeEngineCases: NativePoseCaseEvaluation[] = [...completeCases];
for (let index = 1; index <= 10; index += 1) {
  const caseId = `case-${String(index).padStart(2, "0")}`;
  threeEngineCases.push({ ...caseResult(caseId, "vision-2d", 0), engine: "coreml", trackFragments: 0, identitySwitches: 0,
    missedPeopleRate: 0.01 });
}
const threeEngineAggregates = aggregateNativePoseEvaluation(threeEngineCases);
assertEqual(threeEngineAggregates.map((aggregate) => aggregate.engine).join(","), "vision-2d,mediapipe,coreml",
  "coreml aggregates alongside the other engines");
const threeEngineDecision = selectNativePoseEngine(threeEngineAggregates, {
  requiredCaseIds: Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`),
  maxIdentitySwitchesPerCase: 1,
  maxMissedPeopleRate: 0.2,
  maxMeanFootPointError: 0.1,
  maxNeedsReviewRate: 0.3,
});
assertEqual(threeEngineDecision.selectedEngine, "coreml", "coreml can be selected when its evidence is best");
assertEqual(
  selectNativePoseEngine([...threeEngineAggregates, threeEngineAggregates[2]], {
    requiredCaseIds: Array.from({ length: 10 }, (_, index) => `case-${String(index + 1).padStart(2, "0")}`),
    maxIdentitySwitchesPerCase: 1,
    maxMissedPeopleRate: 0.2,
    maxMeanFootPointError: 0.1,
    maxNeedsReviewRate: 0.3,
  }).status,
  "insufficient-evidence",
  "duplicate engine aggregates block selection",
);
