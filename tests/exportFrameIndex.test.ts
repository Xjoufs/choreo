import { exportProjectJSON, withExplicitFrameIndices } from "../src/services/projectStorage";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function frame(timestamp: number, frameIndex?: number) {
  return {
    timestamp,
    ...(frameIndex === undefined ? {} : { frameIndex }),
    imageSize: { width: 1920, height: 1080 },
    persons: [],
    identityBreaks: [],
    needsReview: false,
  };
}

const run = {
  engine: "yolo",
  platform: "ios",
  model: "yolo26s-pose-960-coreml",
  sampleFps: 10,
  expectedPeople: 1,
  processedAt: "2026-10-25T00:00:00.000Z",
  applicationStatus: "applied",
  frames: [frame(0), frame(1), frame(2.5), frame(3, 77)],
  segments: [],
  formations: [],
  formationMarkers: [],
  formationTransitions: [],
} as unknown as AutoFormationAnalysisRun;

const withIndices = withExplicitFrameIndices(run);
assertEqual(withIndices.fps, 10, "导出写出顶层 fps");
assertEqual(withIndices.frames[0].frameIndex, 0, "frameIndex 由 timestamp × fps 得到（0）");
assertEqual(withIndices.frames[1].frameIndex, 10, "frameIndex 由 timestamp × fps 得到（10）");
assertEqual(withIndices.frames[2].frameIndex, 25, "frameIndex 由 timestamp × fps 得到（25）");
assertEqual(withIndices.frames[3].frameIndex, 77, "已有 frameIndex 不被覆盖");

const noFpsRun = {
  ...run,
  sampleFps: 0,
  frames: [frame(0), frame(1)],
} as unknown as AutoFormationAnalysisRun;
const noFpsOut = withExplicitFrameIndices(noFpsRun);
assertEqual(noFpsOut.fps, undefined, "fps 无效时不写顶层 fps");
assertEqual(noFpsOut.frames[0].frameIndex, undefined, "fps 无效时不写 frameIndex（不拿数组下标兜底）");
assertEqual(noFpsOut.frames[1].frameIndex, undefined, "fps 无效时每帧都不写 frameIndex");

const state = {
  choreography: {
    title: "Export frame index",
    bpm: 120,
    timeSignature: "4/4",
    dancers: [],
    beatMarkers: [],
    waveform: [],
    formations: [],
    formationMarkers: [],
  },
  confirmedIds: [],
  correctionPointsMap: {},
  correctedPathsMap: {},
  videoInfo: null,
  calibration: null,
  autoAnalysis: run,
  formationTransitions: [],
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

const exported = JSON.parse(exportProjectJSON(state, editor));
assertEqual(exported.autoAnalysis.fps, 10, "导出 JSON 顶层带 fps");
assertEqual(exported.autoAnalysis.frames[1].frameIndex, 10, "导出 JSON 每帧带 frameIndex");
assertEqual(exported.autoAnalysis.frames[2].frameIndex, 25, "导出 JSON 的 frameIndex 按 sampleFps 换算");
assertEqual(exported.autoAnalysis.frames[3].frameIndex, 77, "导出 JSON 保留已有 frameIndex");

const nanRun = {
  ...run,
  frames: [frame(Number.NaN), frame(1)],
} as unknown as AutoFormationAnalysisRun;
const nanOut = JSON.parse(JSON.stringify(withExplicitFrameIndices(nanRun)));
assertEqual("frameIndex" in nanOut.frames[0], false, "timestamp 非有限时不写 frameIndex（否则序列化成 null）");
assertEqual(nanOut.frames[1].frameIndex, 10, "其余帧照常写 frameIndex");
