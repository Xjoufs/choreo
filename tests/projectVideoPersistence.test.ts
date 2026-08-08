import assert from "node:assert/strict";
import test from "node:test";

import { exportProjectJSON, stateToProjectFile } from "../src/services/projectStorage";

const state = {
  choreography: {
    title: "Video reference",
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
  videoInfo: {
    uri: "file:///private/app-container/choreostage-media/video-1.mp4",
    mediaPath: "choreostage-media/video-1.mp4",
    duration: 36,
    format: "mp4",
    selectedAt: 1786182896789,
  },
  calibration: null,
  autoAnalysis: null,
  formationTransitions: [],
} as never;

const editor = {
  beat: 0,
  segment: "Stage",
  selectedId: 1,
  editMode: "Select",
  pathStrength: 50,
  visible: true,
  solo: false,
  currentTime: 0,
  playbackSpeed: 1,
} as never;

test("local project data keeps only the relative media reference", () => {
  const file = stateToProjectFile(state, editor);

  assert.equal(file.video?.mediaPath, "choreostage-media/video-1.mp4");
  assert.equal(file.video?.uri, undefined);
  assert.equal(file.video?.requiresRelink, false);
});

test("portable export requests relinking and removes device paths", () => {
  const file = JSON.parse(exportProjectJSON(state, editor));

  assert.equal(file.video.mediaPath, undefined);
  assert.equal(file.video.uri, undefined);
  assert.equal(file.video.requiresRelink, true);
});
