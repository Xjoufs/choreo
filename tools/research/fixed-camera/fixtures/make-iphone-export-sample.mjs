// 生成研究侧用的 iPhone 导出样例（由 App 的 exportProjectJSON 实际产出，不手写）。
//
// 运行（仓库根目录）：
//   npm run build:tests
//   node tools/research/fixed-camera/fixtures/make-iphone-export-sample.mjs > tools/research/fixed-camera/fixtures/iphone-export-sample.json
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { exportProjectJSON } = require(join(here, "..", "..", "..", "..", ".tmp-tests/build/src/services/projectStorage.js"));

function frame(timestamp, persons, identityBreaks = [], needsReview = false) {
  return {
    timestamp,
    imageSize: { width: 1920, height: 1080 },
    persons,
    identityBreaks,
    needsReview,
  };
}

function person(targetDancerId, trackId, x) {
  return {
    targetDancerId,
    trackId,
    trackingState: "tracked",
    identityConfidence: 0.9,
    confidence: 0.88,
    bbox: { x1: x, y1: 200, x2: x + 120, y2: 900 },
    footPoint: { x: x + 60, y: 900 },
    keypoints: [
      { name: "left_shoulder", x: x + 30, y: 260, score: 0.9 },
      { name: "right_shoulder", x: x + 90, y: 260, score: 0.9 },
    ],
    needsReview: false,
  };
}

const autoAnalysis = {
  engine: "yolo",
  platform: "ios",
  model: "yolo26s-pose-960-coreml",
  sampleFps: 10,
  expectedPeople: 2,
  processedAt: "2026-10-25T00:00:00.000Z",
  applicationStatus: "applied",
  frames: [
    frame(0, [person(1, "track-1", 100), person(2, "track-2", 400)]),
    frame(0.5, [person(1, "track-1", 110), person(2, "track-2", 410)],
      [{ trackId: "track-2", timestamp: 0.5, reason: "identity-switch" }], true),
  ],
  segments: [],
  formations: [],
  formationMarkers: [],
  formationTransitions: [],
};

const state = {
  choreography: {
    title: "iPhone export sample",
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
  autoAnalysis,
  formationTransitions: [],
};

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
};

const output = process.argv[2];
const json = exportProjectJSON(state, editor) + "\n";
if (output) {
  writeFileSync(output, json, "utf8");
} else {
  process.stdout.write(json);
}
