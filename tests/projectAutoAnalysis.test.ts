import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

// 段和队形上的 identityBreaks 是旧存档才有的字段，用来验证读入时会被丢掉。
const autoAnalysis = {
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
} as unknown as AutoFormationAnalysisRun;

const state = {
  choreography: {
    title: "Test",
    bpm: 120,
    timeSignature: "4/4",
    dancers: [],
    beatMarkers: [],
    waveform: [],
    formations: autoAnalysis.formations,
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
assertEqual("identityBreaks" in (parsed?.autoAnalysis?.formations[0] ?? {}), false, "old identity break records are dropped on load");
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
  formationMarkers: [{ markerId: "m1", time: 1, label: "F1", status: "draft", expectedPeople: 1 }],
  analysisPreview: { engine: "coreml", platform: "ios", model: "m", sampleFps: 1, expectedPeople: 1, frames: [],
    segments: [], formations: [], formationTransitions: [], formationMarkers: [{ markerId: "m1", time: 1 }] },
}));
assertEqual((incompleteLegacy as { formationMarkers?: unknown } | null)?.formationMarkers, undefined, "old timeline markers are dropped on import");
assertEqual((incompleteLegacy?.analysisPreview as { formationMarkers?: unknown } | undefined)?.formationMarkers, undefined, "old analysis markers are dropped on import");

assertEqual(incompleteLegacy?.formations.length, 0, "missing legacy formations normalize to an empty list");
assertEqual(incompleteLegacy?.formationTransitions?.length, 0, "missing legacy transitions normalize to an empty list");
assertEqual(incompleteLegacy?.editor.lastSegment, "Stage", "missing legacy editor receives a safe segment");
assertEqual(incompleteLegacy?.editor.currentTime, 0, "missing legacy editor receives a safe playback position");

// 2026-11-23 盲审：旧版本识别出的人可以落在舞台外（y = -13）。这种项目重开或导入后，
// 人还在但画不出来、点不到；已采用的队形里则被整个丢掉。读进来时收到舞台边上，一个都不少。
const offStage = importProjectJSON(JSON.stringify({
  version: "0.1.0",
  project: { title: "Off stage", bpm: 120, timeSignature: "4/4", dancerCount: 2 },
  formations: [{ formationId: "f1", name: "队形 1", videoTime: 0, dancers: [
    { id: 1, name: "1", x: 104, y: 50 }, { id: 2, name: "2", x: 40, y: -13.5 }, { id: 3, name: "3", x: "bad", y: 50 },
  ] }],
  analysisPreview: {
    engine: "coreml", platform: "ios", model: "pose-960-coreml", sampleFps: 1, expectedPeople: 2, frames: [],
    segments: [], formationMarkers: [], formationTransitions: [],
    formations: [{ formationId: "p1", name: "Formation 1", videoTime: 24, dancers: [
      { id: 1, name: "1", x: 18.2, y: -13.5 }, { id: 2, name: "2", x: 70.8, y: -12.3 },
    ] }],
  },
}));
assertEqual(JSON.stringify(offStage?.formations[0].dancers.map((d) => [d.id, d.x, d.y])), "[[1,100,50],[2,40,0]]",
  "saved dancers outside the stage are kept at its edge; only unreadable positions are dropped");
assertEqual(JSON.stringify(offStage?.analysisPreview?.formations[0].dancers.map((d) => [d.x, d.y])), "[[18.2,0],[70.8,0]]",
  "recognised dancers outside the stage come back on its edge, where they can be seen and dragged");
assertEqual(offStage?.analysisPreview?.formations[0].dancers[0].depthUncertain, true,
  "a dancer moved onto the edge is marked as an uncertain front/back position");
