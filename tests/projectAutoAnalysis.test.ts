import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const autoAnalysis: AutoFormationAnalysisRun = {
  engine: "mediapipe",
  platform: "ios",
  model: "mock-native-pose",
  sampleFps: 1,
  expectedPeople: 2,
  processedAt: "2026-06-24T00:00:00.000Z",
  applicationStatus: "applied",
  frames: [],
  segments: [
    {
      segmentId: "auto-segment-1",
      startTime: 0,
      endTime: 1,
      representativeTime: 1,
      confidence: 0.9,
      lowConfidence: false,
      needsReview: true,
      identityBreaks: [{ trackId: "track-1", timestamp: 1, reason: "reacquired" }],
      reviewIssues: [],
      expectedPeople: 2,
      detectedPeople: 2,
      sourceFrameTimestamps: [0, 1],
      linkedFormationId: "auto-form-1",
      unassignedTracks: [{
        trackId: "track-new",
        x: 40,
        y: 80,
        confidence: 0.8,
        trackingState: "new",
        identityConfidence: 0.4,
      }],
      dancers: [
        { id: 1, name: "1", x: 25, y: 80, trackId: "track-1", trackingState: "reacquired", identityConfidence: 0.45 },
        { id: 2, name: "2", x: 75, y: 80 },
      ],
    },
  ],
  formations: [
    {
      formationId: "auto-form-1",
      name: "Formation 1",
      videoTime: 1,
      dancers: [
        { id: 1, name: "1", x: 25, y: 80, trackId: "track-1", trackingState: "reacquired", identityConfidence: 0.45 },
        { id: 2, name: "2", x: 75, y: 80 },
      ],
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: true,
      reviewIssues: [],
      identityBreaks: [{ trackId: "track-1", timestamp: 1, reason: "reacquired" }],
      unassignedTracks: [{
        trackId: "track-new",
        x: 40,
        y: 80,
        confidence: 0.8,
        trackingState: "new",
        identityConfidence: 0.4,
      }],
    },
  ],
  formationMarkers: [
    {
      markerId: "auto-marker-1",
      time: 1,
      label: "F1",
      status: "draft",
      expectedPeople: 2,
      linkedFormationId: "auto-form-1",
    },
  ],
  formationTransitions: [
    {
      transitionId: "transition-auto-form-1-auto-form-2",
      fromFormationId: "auto-form-1",
      toFormationId: "auto-form-2",
      startTime: 1,
      endTime: 4,
      duration: 3,
      confidence: 0.8,
    },
  ],
};

const state = {
  choreography: {
    title: "Test",
    bpm: 120,
    timeSignature: "4/4",
    dancers: [],
    beatMarkers: [],
    waveform: [],
    formations: autoAnalysis.formations,
    formationMarkers: autoAnalysis.formationMarkers,
  },
  confirmedIds: [],
  correctionPointsMap: {},
  correctedPathsMap: {},
  videoInfo: null,
  calibration: null,
  autoAnalysis,
  formationTransitions: autoAnalysis.formationTransitions,
} as never;

const editor = {
  beat: 0,
  segment: "Video",
  selectedId: 1,
  editMode: "Select",
  pathStrength: 50,
  visible: true,
  solo: false,
  currentTime: 0,
  playbackSpeed: 1,
} as never;

const parsed = importProjectJSON(exportProjectJSON(state, editor));

assertEqual(parsed?.autoAnalysis?.expectedPeople, 2, "auto analysis expected people persists");
assertEqual(parsed?.autoAnalysis?.segments.length, 1, "auto analysis segments persist");
assertEqual(parsed?.formationTransitions?.length, 1, "formation transitions persist");
assertEqual(parsed?.formations[0].dancers[0].trackId, "track-1", "formation track identity persists");
assertEqual(parsed?.formations[0].needsReview, true, "formation review state persists");
assertEqual(parsed?.formations[0].unassignedTracks?.[0].trackId, "track-new", "unassigned track candidates persist for manual binding");
assertEqual(parsed?.autoAnalysis?.segments[0].reviewIssues.length, 1, "empty segment review issues preserve fallback review state");
assertEqual(parsed?.autoAnalysis?.formations[0].reviewIssues?.length, 1, "legacy auto-analysis formations receive a bounded issue");
assertEqual(parsed?.autoAnalysis?.segments[0].needsReview, true, "empty segment review issues do not clear needsReview");
assertEqual(parsed?.formations[0].needsReview, true, "empty formation review issues do not clear needsReview");

const legacy = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Legacy", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
  formations: [],
  autoAnalysis: {
    platform: "ios",
    model: "mediapipe-pose-landmarker",
    sampleFps: 1,
    expectedPeople: 1,
    frames: [{
      timestamp: 0,
      imageSize: { width: 100, height: 100 },
      persons: [{
        id: "pose-0",
        confidence: 0.8,
        bbox: { x: 10, y: 20, width: 30, height: 60 },
        footPoint: { x: 25, y: 80 },
        keypoints: [{ x: 25, y: 80, confidence: 0.7 }],
      }],
    }],
    segments: [],
    formations: [],
    formationMarkers: [],
    formationTransitions: [],
  },
}));

assertEqual(legacy?.autoAnalysis?.engine, "mediapipe", "legacy native run receives an engine label");
assertEqual(legacy?.autoAnalysis?.frames[0].persons[0].trackId, "pose-0", "legacy string pose id remains a string track id");
assertEqual(legacy?.autoAnalysis?.frames[0].persons[0].bbox.x2, 40, "legacy project bbox migrates to x2");
assertEqual(legacy?.autoAnalysis?.frames[0].needsReview, true, "legacy identity migration requires review");

const repeatedLegacyBreaks = Array.from({ length: 10 }, (_, index) => ({
  trackId: index % 2 === 0 ? "track-old" : "track-new",
  timestamp: index / 10,
  reason: index % 2 === 0 ? "low-confidence" : "reacquired",
}));
const legacyDiagnostics = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Legacy diagnostics", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
  formations: [{
    formationId: "legacy-form-1",
    name: "Formation 1",
    videoTime: 2,
    dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: true,
    identityBreaks: repeatedLegacyBreaks,
    unassignedTracks: [{
      trackId: "track-new",
      x: 50,
      y: 80,
      confidence: 0.62,
      trackingState: "reacquired",
      identityConfidence: 0.52,
    }],
  }],
  formationMarkers: [],
  autoAnalysis: {
    engine: "mediapipe",
    platform: "ios",
    model: "mediapipe-pose-landmarker",
    sampleFps: 10,
    expectedPeople: 1,
    applicationStatus: "applied",
    frames: [],
    segments: [{
      segmentId: "legacy-segment-1",
      startTime: 1,
      endTime: 3,
      representativeTime: 2,
      confidence: 0.62,
      lowConfidence: true,
      needsReview: true,
      identityBreaks: repeatedLegacyBreaks,
      expectedPeople: 1,
      detectedPeople: 1,
      sourceFrameTimestamps: [1, 2, 3],
      dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
      unassignedTracks: [{
        trackId: "track-new",
        x: 50,
        y: 80,
        confidence: 0.62,
        trackingState: "reacquired",
        identityConfidence: 0.52,
      }],
      linkedFormationId: "legacy-form-1",
    }],
    formations: [],
    formationMarkers: [],
    formationTransitions: [],
  },
}));

assertEqual(
  legacyDiagnostics?.autoAnalysis?.segments[0]?.reviewIssues.length ?? 0,
  1,
  "legacy diagnostics normalize into one segment review issue",
);
assertEqual(
  legacyDiagnostics?.autoAnalysis?.segments[0]?.identityBreaks.length ?? 0,
  10,
  "legacy raw segment identity diagnostics remain available",
);
assertEqual(
  legacyDiagnostics?.autoAnalysis?.segments[0]?.unassignedTracks?.length ?? 0,
  1,
  "legacy raw unassigned track diagnostics remain available",
);
assertEqual(
  legacyDiagnostics?.formations[0]?.reviewIssues?.length ?? 0,
  1,
  "legacy diagnostics normalize into one formation review issue",
);
assertEqual(
  legacyDiagnostics?.formations[0]?.identityBreaks?.length ?? 0,
  10,
  "legacy raw formation identity diagnostics remain available",
);
assertEqual(
  legacyDiagnostics?.autoAnalysis?.segments[0]?.reviewIssues[0]?.sourceTrackIds.length ?? 0,
  2,
  "legacy review issue deduplicates source track fragments",
);
assertEqual(
  legacyDiagnostics?.autoAnalysis?.segments[0]?.reviewIssues[0]?.issueId,
  legacyDiagnostics?.formations[0]?.reviewIssues?.[0]?.issueId,
  "linked legacy segment and formation share a stable issue id",
);

const malformedReviewIssues = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Malformed issues", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
  formations: [{
    formationId: "malformed-form-1",
    name: "Formation 1",
    videoTime: 2,
    dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: true,
    identityBreaks: [{ trackId: "track-fallback", timestamp: 2, reason: "low-confidence" }],
    reviewIssues: [{
      issueId: "bad-formation-issue",
      startTime: null,
      endTime: "later",
      reason: "low-confidence",
      confidence: null,
      sourceTrackIds: "track-fallback",
      status: "open",
    }],
  }],
  formationMarkers: [],
  autoAnalysis: {
    engine: "mediapipe",
    platform: "ios",
    model: "mediapipe-pose-landmarker",
    sampleFps: 1,
    expectedPeople: 1,
    applicationStatus: "applied",
    frames: [],
    segments: [{
      segmentId: "malformed-segment-1",
      startTime: 1,
      endTime: 3,
      representativeTime: 2,
      confidence: 0.7,
      lowConfidence: false,
      needsReview: true,
      identityBreaks: [],
      expectedPeople: 1,
      detectedPeople: 1,
      sourceFrameTimestamps: [1, 2, 3],
      dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
      linkedFormationId: "malformed-form-1",
      reviewIssues: [
        {
          issueId: "valid-issue",
          dancerId: 1,
          startTime: 1,
          endTime: 2,
          reason: "low-confidence",
          confidence: 0.6,
          sourceTrackIds: ["track-a", "track-a", 3],
          status: "open",
        },
        {
          issueId: "bad-segment-issue",
          startTime: null,
          endTime: 3,
          reason: "low-confidence",
          confidence: "low",
          sourceTrackIds: [],
          status: "open",
        },
      ],
    }],
    formations: [],
    formationMarkers: [],
    formationTransitions: [],
  },
}));

assertEqual(
  malformedReviewIssues?.autoAnalysis?.segments[0]?.reviewIssues.length,
  1,
  "malformed persisted issues are filtered",
);
assertEqual(
  malformedReviewIssues?.autoAnalysis?.segments[0]?.reviewIssues[0]?.sourceTrackIds.length,
  1,
  "valid persisted issue track ids are normalized",
);
assertEqual(
  malformedReviewIssues?.formations[0]?.reviewIssues?.[0]?.reason,
  "legacy",
  "invalid formation issue falls back to a bounded legacy issue",
);

const resolvedLegacyIssue = {
  issueId: "legacy-review-resolved-form",
  startTime: 1,
  endTime: 2,
  reason: "legacy",
  confidence: 0.5,
  sourceTrackIds: ["track-old"],
  status: "resolved",
};
const resolvedLegacy = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Resolved legacy", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
  formations: [{
    formationId: "resolved-form",
    name: "Formation 1",
    videoTime: 2,
    dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: true,
    identityBreaks: [{ trackId: "track-old", timestamp: 2, reason: "low-confidence" }],
    reviewIssues: [resolvedLegacyIssue],
  }],
  formationMarkers: [],
  autoAnalysis: {
    engine: "mediapipe",
    platform: "ios",
    model: "legacy",
    sampleFps: 1,
    expectedPeople: 1,
    applicationStatus: "applied",
    frames: [],
    segments: [{
      segmentId: "resolved-segment",
      startTime: 1,
      endTime: 3,
      representativeTime: 2,
      confidence: 0.5,
      lowConfidence: true,
      needsReview: true,
      identityBreaks: [{ trackId: "track-old", timestamp: 2, reason: "low-confidence" }],
      reviewIssues: [resolvedLegacyIssue],
      expectedPeople: 1,
      detectedPeople: 1,
      sourceFrameTimestamps: [1, 2, 3],
      dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
      linkedFormationId: "resolved-form",
    }],
    formations: [],
    formationMarkers: [],
    formationTransitions: [],
  },
}));

assertEqual(
  resolvedLegacy?.formations[0]?.reviewIssues?.length,
  1,
  "resolved legacy formation issue remains unique",
);
assertEqual(
  resolvedLegacy?.autoAnalysis?.segments[0]?.reviewIssues.length,
  1,
  "resolved legacy segment issue remains unique",
);
assertEqual(
  resolvedLegacy?.formations[0]?.reviewIssues?.[0]?.status,
  "resolved",
  "resolved legacy formation issue stays resolved",
);
assertEqual(
  resolvedLegacy?.autoAnalysis?.segments[0]?.reviewIssues[0]?.status,
  "resolved",
  "resolved legacy segment issue stays resolved",
);

const incompleteLegacy = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Incomplete legacy", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
}));

assertEqual(incompleteLegacy?.formations.length, 0, "missing legacy formations normalize to an empty list");
assertEqual(incompleteLegacy?.formationMarkers?.length, 0, "missing legacy markers normalize to an empty list");
assertEqual(incompleteLegacy?.formationTransitions?.length, 0, "missing legacy transitions normalize to an empty list");
assertEqual(incompleteLegacy?.editor.lastSegment, "Stage", "missing legacy editor receives a safe segment");
assertEqual(incompleteLegacy?.editor.currentTime, 0, "missing legacy editor receives a safe playback position");
