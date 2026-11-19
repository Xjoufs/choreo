import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const autoAnalysis: AutoFormationAnalysisRun = {
  engine: "coreml",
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
      expectedPeople: 2,
      detectedPeople: 2,
      sourceFrameTimestamps: [0, 1],
      linkedFormationId: "auto-form-1",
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
      identityBreaks: [{ trackId: "track-1", timestamp: 1, reason: "reacquired" }],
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
assertEqual(parsed?.autoAnalysis?.segments[0].needsReview, true, "segment review state persists");
assertEqual(parsed?.autoAnalysis?.formations[0].needsReview, true, "analysis formation review state persists");
assertEqual(parsed?.autoAnalysis?.formations[0].identityBreaks?.length, 1, "identity breaks persist as data");
// 2026-11-19：复核问题子系统已删；导入不再补 legacy 问题，也不带回旧字段。
assertEqual("reviewIssues" in (parsed?.formations[0] ?? {}), false, "no review issue is synthesized on import");
assertEqual("reviewIssues" in (parsed?.autoAnalysis?.segments[0] ?? {}), false, "no segment review issue is synthesized on import");

const legacy = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Legacy", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
  formations: [],
  autoAnalysis: {
    platform: "ios",
    model: "legacy-pose-landmarker",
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

assertEqual(legacy?.autoAnalysis?.engine, "coreml", "a run without a known engine is labelled with the production engine");
assertEqual(legacy?.autoAnalysis?.frames[0].persons[0].trackId, "pose-0", "legacy string pose id remains a string track id");
assertEqual(legacy?.autoAnalysis?.frames[0].persons[0].bbox.x2, 40, "legacy project bbox migrates to x2");
assertEqual(legacy?.autoAnalysis?.frames[0].needsReview, true, "legacy identity migration requires review");

const incompleteLegacy = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Incomplete legacy", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
}));

assertEqual(incompleteLegacy?.formations.length, 0, "missing legacy formations normalize to an empty list");
assertEqual(incompleteLegacy?.formationMarkers?.length, 0, "missing legacy markers normalize to an empty list");
assertEqual(incompleteLegacy?.formationTransitions?.length, 0, "missing legacy transitions normalize to an empty list");
assertEqual(incompleteLegacy?.editor.lastSegment, "Stage", "missing legacy editor receives a safe segment");
assertEqual(incompleteLegacy?.editor.currentTime, 0, "missing legacy editor receives a safe playback position");
