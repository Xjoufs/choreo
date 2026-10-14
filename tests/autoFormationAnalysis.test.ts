import {
  buildAutoFormationAnalysisRun,
} from "../src/cv/autoFormationAnalysis";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function frame(
  timestamp: number,
  points: Array<[number, number]>,
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1000, height: 1000 },
    persons: points.map(([x, y], index) => ({
      trackId: `track-${index + 1}`,
      trackingState: index === 0 ? "new" : "tracked",
      identityConfidence: 0.9,
      confidence: 0.9,
      footPoint: { x: x * 1000, y: y * 1000 },
      bbox: {
        x1: x * 1000 - 20,
        y1: y * 1000 - 120,
        x2: x * 1000 + 20,
        y2: y * 1000,
      },
      keypoints: [],
      needsReview: false,
    })),
    identityBreaks: [],
    needsReview: false,
  };
}

function trackedFrame(
  timestamp: number,
  people: Array<{
    trackId: string;
    x: number;
    y: number;
    state?: "tracked" | "reacquired";
    identityConfidence?: number;
    needsReview?: boolean;
  }>,
): NativePoseFrameDetection {
  const identityBreaks = people
    .filter((person) => person.state === "reacquired")
    .map((person) => ({
      trackId: person.trackId,
      timestamp,
      reason: "reacquired" as const,
    }));
  return {
    timestamp,
    imageSize: { width: 1000, height: 1000 },
    persons: people.map((person) => ({
      trackId: person.trackId,
      trackingState: person.state ?? "tracked",
      identityConfidence:
        person.identityConfidence ?? (person.state === "reacquired" ? 0.45 : 0.95),
      confidence: 0.95,
      bbox: {
        x1: person.x * 1000 - 20,
        y1: person.y * 1000 - 120,
        x2: person.x * 1000 + 20,
        y2: person.y * 1000,
      },
      footPoint: { x: person.x * 1000, y: person.y * 1000 },
      keypoints: [],
      needsReview: person.needsReview ?? person.state === "reacquired",
    })),
    identityBreaks,
    needsReview: identityBreaks.length > 0,
  };
}

const stable = buildAutoFormationAnalysisRun({
  frames: [
    frame(0, [[0.2, 0.8], [0.5, 0.8], [0.8, 0.8]]),
    frame(1, [[0.21, 0.8], [0.5, 0.81], [0.79, 0.8]]),
    frame(2, [[0.2, 0.79], [0.51, 0.8], [0.8, 0.81]]),
  ],
  expectedPeople: 3,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});

assertEqual(stable.formations.length, 1, "stable frames create one formation");
assertEqual(stable.formations[0].dancers.length, 3, "stable formation keeps dancer count");
assertEqual(stable.formationMarkers.length, 1, "stable run creates one marker");
assertEqual(stable.formationTransitions.length, 0, "stable run has no transition");

const moving = buildAutoFormationAnalysisRun({
  frames: [
    frame(0, [[0.2, 0.8], [0.5, 0.8], [0.8, 0.8]]),
    frame(1, [[0.2, 0.8], [0.5, 0.8], [0.8, 0.8]]),
    frame(4, [[0.3, 0.65], [0.5, 0.45], [0.7, 0.65]]),
    frame(5, [[0.31, 0.65], [0.5, 0.46], [0.69, 0.65]]),
  ],
  expectedPeople: 3,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});

assertEqual(moving.formations.length, 2, "large movement creates second formation");
assertEqual(moving.formationTransitions.length, 1, "large movement creates transition");
assertEqual(moving.formationTransitions[0].startTime, 1, "transition starts after first segment");
assertEqual(moving.formationTransitions[0].endTime, 4, "transition ends before next segment");

const slowMovement = buildAutoFormationAnalysisRun({
  frames: [20, 20, 20, 26, 32, 38, 44, 50, 56, 62, 68, 74, 80, 80, 80]
    .map((x, timestamp) => trackedFrame(timestamp, [{
      trackId: "track-slow",
      x: x / 100,
      y: 0.8,
    }])),
  expectedPeople: 1,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 2,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "vision-2d",
});

assertEqual(slowMovement.formations.length, 2, "slow movement keeps both stable endpoints");
assert(slowMovement.formations[0].dancers[0].x < 30, "first formation remains near the starting endpoint");
assert(slowMovement.formations[1].dancers[0].x > 70, "second formation remains near the ending endpoint");
assertEqual(slowMovement.formationTransitions.length, 1, "slow movement creates a transition");
assertEqual(slowMovement.formationTransitions[0].startTime, 3, "slow transition starts after the first stable endpoint");
assertEqual(slowMovement.formationTransitions[0].endTime, 12, "slow transition ends before the second stable endpoint");

const sparseStableSamples = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(0, [{ trackId: "track-gap", x: 0.4, y: 0.8 }]),
    trackedFrame(3, [{ trackId: "track-gap", x: 0.4, y: 0.8 }]),
  ],
  expectedPeople: 1,
  sampleFps: 30,
  maxFormations: 16,
  minStableSeconds: 2,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});

assertEqual(sparseStableSamples.formations.length, 1, "elapsed time accepts sparse stable samples");
assertEqual(sparseStableSamples.formations[0].needsReview, false, "sparse stable samples do not use the unstable fallback");

const wholeSegmentBound = buildAutoFormationAnalysisRun({
  frames: [0, 9, 9, 10, 1, 1].map((x, timestamp) => trackedFrame(timestamp, [{
    trackId: "track-bound",
    x: x / 100,
    y: 0.8,
  }])),
  expectedPeople: 1,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 2,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});

assertEqual(wholeSegmentBound.formations.length, 2, "a merged segment retains the stable layout bound");
assertEqual(wholeSegmentBound.formationTransitions.length, 1, "a bound-breaking change remains a transition");

const underDetected = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(0, [{ trackId: "track-a", x: 0.2, y: 0.8 }, { trackId: "track-c", x: 0.8, y: 0.8 }]),
    trackedFrame(1, [{ trackId: "track-a", x: 0.2, y: 0.8 }, { trackId: "track-b", x: 0.5, y: 0.8 }, { trackId: "track-c", x: 0.8, y: 0.8 }]),
  ],
  expectedPeople: 3,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});

assertEqual(underDetected.formations.length, 1, "under-detected run still creates formation");
assertEqual(underDetected.formations[0].dancers.length, 3, "expected dancer count is preserved");
assert(
  underDetected.formations[0].dancers.some((dancer) => dancer.depthUncertain),
  "placeholder or inferred dancer is marked uncertain",
);

const crossing = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(0, [{ trackId: "track-a", x: 0.2, y: 0.8 }, { trackId: "track-b", x: 0.8, y: 0.8 }]),
    trackedFrame(1, [{ trackId: "track-a", x: 0.2, y: 0.8 }, { trackId: "track-b", x: 0.8, y: 0.8 }]),
    trackedFrame(4, [{ trackId: "track-b", x: 0.3, y: 0.7 }, { trackId: "track-a", x: 0.7, y: 0.7 }]),
    trackedFrame(5, [{ trackId: "track-b", x: 0.3, y: 0.7 }, { trackId: "track-a", x: 0.7, y: 0.7 }]),
  ],
  expectedPeople: 2,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "vision-2d",
});

assertEqual(crossing.formations.length, 2, "crossing creates two stable formations");
assertEqual(crossing.formations[1].dancers[0].trackId, "track-a", "native track identity remains authoritative");
assertEqual(crossing.formations[1].dancers[0].x, 70, "track-a is not reassigned to the nearest prior position");

const reacquired = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(0, [{ trackId: "track-a", x: 0.4, y: 0.8 }]),
    trackedFrame(1, [{ trackId: "track-a", x: 0.4, y: 0.8, state: "reacquired" }]),
  ],
  expectedPeople: 1,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});

assertEqual(reacquired.formations[0].needsReview, true, "reacquired identity marks formation for review");
assertEqual(reacquired.segments[0].identityBreaks.length, 1, "identity break survives segmentation");

const replacementTrack = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(0, [{ trackId: "track-old", x: 0.4, y: 0.8 }]),
    trackedFrame(1, [{ trackId: "track-new", x: 0.45, y: 0.8 }]),
  ],
  expectedPeople: 1,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});
assertEqual(
  replacementTrack.formations[0].dancers[0].trackId,
  "track-new",
  "a replacement fragment continues the stable dancer slot",
);
assertEqual(
  replacementTrack.formations[0].unassignedTracks?.length ?? 0,
  0,
  "a clear replacement fragment is not exposed for manual binding",
);

const repeatedLowConfidence = buildAutoFormationAnalysisRun({
  frames: Array.from({ length: 10 }, (_, index) => trackedFrame(index / 2, [{
    trackId: "track-low",
    x: 0.4,
    y: 0.8,
    identityConfidence: 0.4,
    needsReview: true,
  }])),
  expectedPeople: 1,
  sampleFps: 2,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});
const repeatedLowConfidenceIssues = repeatedLowConfidence.formations.flatMap(
  (formation) => formation.reviewIssues ?? [],
);
assertEqual(
  repeatedLowConfidenceIssues.length,
  1,
  "ten repeated low-confidence samples create one review interval",
);
assertEqual(
  repeatedLowConfidenceIssues[0]?.status,
  "open",
  "the repeated low-confidence interval remains actionable",
);

const mergedLowConfidence = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(0, [{ trackId: "track-low", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1, [{ trackId: "track-low", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(2, [{ trackId: "track-low", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(3, [{ trackId: "track-low", x: 0.2, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(4, [{ trackId: "track-low", x: 0.1, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(5, [{ trackId: "track-low", x: 0.1, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(6, [{ trackId: "track-low", x: 0.1, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
  ],
  expectedPeople: 1,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 2,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});
const mergedLowConfidenceIssues = mergedLowConfidence.formations.flatMap(
  (formation) => formation.reviewIssues ?? [],
);
assertEqual(mergedLowConfidence.formations.length, 2, "stable endpoints do not merge across discarded movement");
assertEqual(
  mergedLowConfidenceIssues.length,
  2,
  "review issues remain attached to both retained endpoints",
);
assertEqual(mergedLowConfidenceIssues[0]?.reason, "low-confidence", "merged issue keeps its reason");
assertEqual(mergedLowConfidenceIssues[0]?.status, "open", "merged issue stays open");
assertEqual(mergedLowConfidenceIssues[0]?.startTime, 0, "merged issue starts at the first sample");
assertEqual(mergedLowConfidenceIssues[0]?.endTime, 2, "first endpoint issue ends before movement");
assertEqual(mergedLowConfidenceIssues[1]?.startTime, 4, "second endpoint issue starts after movement");
assertEqual(mergedLowConfidenceIssues[1]?.endTime, 6, "second endpoint issue ends at the last sample");

const overlappingIssueDuplicate = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(1, [{ trackId: "track-overlap", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1, [{ trackId: "track-overlap", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1, [{ trackId: "track-overlap", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1, [{ trackId: "track-overlap", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1, [{ trackId: "track-overlap", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
  ],
  expectedPeople: 1,
  sampleFps: 1000,
  maxFormations: 16,
  minStableSeconds: 0,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});
assertEqual(overlappingIssueDuplicate.formations.length, 1, "overlapping similar segments merge");
assertEqual(
  overlappingIssueDuplicate.formations[0].reviewIssues?.length ?? 0,
  1,
  "overlapping duplicate review issues deduplicate after segment merge",
);

const highFpsIssueIdCollision = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(1, [{ trackId: "track-fast", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1.001, [{ trackId: "track-fast", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1.004, [{ trackId: "track-fast", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1.005, [{ trackId: "track-fast", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
    trackedFrame(1.006, [{ trackId: "track-fast", x: 0.09, y: 0.8, identityConfidence: 0.4, needsReview: true }]),
  ],
  expectedPeople: 1,
  sampleFps: 1000,
  maxFormations: 16,
  minStableSeconds: 0,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});
const highFpsCollisionIssues = highFpsIssueIdCollision.formations[0].reviewIssues ?? [];
assertEqual(highFpsIssueIdCollision.formations.length, 1, "high-FPS similar segments still merge");
assertEqual(
  highFpsCollisionIssues.length,
  2,
  "rounded issue ID collisions do not merge discontinuous periods",
);
assertEqual(
  new Set(highFpsCollisionIssues.map((issue) => issue.issueId)).size,
  2,
  "colliding review issue IDs are disambiguated deterministically",
);

const fragmented = buildAutoFormationAnalysisRun({
  frames: Array.from({ length: 36 }, (_, frameIndex) => trackedFrame(
    frameIndex / 2,
    [
      ...[0.2, 0.4, 0.6, 0.8].map((x, dancerIndex) => ({
        trackId: `fragment-${frameIndex}-${dancerIndex + 1}`,
        x,
        y: 0.8,
      })),
      { trackId: `extra-${frameIndex}`, x: 0.95, y: 0.5 },
    ],
  )),
  expectedPeople: 4,
  sampleFps: 2,
  maxFormations: 16,
  minStableSeconds: 1,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "mediapipe",
});
assertEqual(
  fragmented.formations[0].unassignedTracks?.length ?? 0,
  1,
  "the representative frame exposes exactly one current persistent extra",
);
assertEqual(
  fragmented.formations[0].unassignedTracks?.[0].trackId,
  "extra-18",
  "the unassigned track carries representative-frame evidence",
);
assertEqual(
  fragmented.formations.flatMap((formation) => formation.reviewIssues ?? []).length < 12,
  true,
  "review intervals remain bounded by actionable periods",
);
const fragmentedExtraIssues = fragmented.formations.flatMap(
  (formation) => formation.reviewIssues ?? [],
).filter((issue) => issue.reason === "extra-detection");
assertEqual(fragmentedExtraIssues.length, 1, "persistent extras create one continuous review issue");
assertEqual(fragmentedExtraIssues[0]?.startTime, 0.5, "extra review begins after persistence is proven");
assertEqual(fragmentedExtraIssues[0]?.endTime, 17.5, "extra review continues through the final sample");
assertEqual(
  fragmented.formations[0].dancers.every((dancer) => dancer.trackingState !== "lost"),
  true,
  "all four stable dancer slots remain assigned",
);
assertEqual(
  fragmented.formations[0].dancers.map((dancer) => dancer.x).join(","),
  "20,40,60,80",
  "stable slots keep the four stage positions",
);
assertEqual(
  fragmented.formations[0].dancers.map((dancer) => dancer.trackId).join(","),
  "fragment-35-1,fragment-35-2,fragment-35-3,fragment-35-4",
  "stable slots retain the latest native track evidence",
);

const continuousMotion = buildAutoFormationAnalysisRun({
  frames: [
    trackedFrame(0, [{ trackId: "track-a", x: 0.1, y: 0.8 }]),
    trackedFrame(1, [{ trackId: "track-a", x: 0.3, y: 0.8 }]),
    trackedFrame(2, [{ trackId: "track-a", x: 0.5, y: 0.8 }]),
    trackedFrame(3, [{ trackId: "track-a", x: 0.7, y: 0.8 }]),
  ],
  expectedPeople: 1,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 2,
  calibration: null,
  platform: "ios",
  model: "test-pose",
  engine: "vision-2d",
});
assertEqual(continuousMotion.formations.length > 0, true, "continuous motion remains reviewable");
assertEqual(
  continuousMotion.formations.every((formation) => formation.needsReview),
  true,
  "unstable fallback segments cannot look final",
);
