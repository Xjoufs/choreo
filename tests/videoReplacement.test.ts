import assert from "node:assert/strict";
import test from "node:test";

import {
  choreographyReducer,
  initialChoreographyState,
  type ChoreographyState,
} from "../src/state/ChoreographyContext";
import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import type { StageCalibration } from "../src/types";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";
import type { VideoInfo } from "../src/types/video";

const replacement: VideoInfo = {
  uri: "file:///replacement.mov",
  duration: 0,
  format: "mov",
  selectedAt: 1786182896789,
};

const formation = {
  formationId: "formation-1",
  name: "Formation 1",
  videoTime: 2,
  dancers: [{ id: 1, name: "Alice", x: 25, y: 75 }],
  isAIGenerated: true,
  isManuallyEdited: false,
};

function createAnalysis(
  applicationStatus: AutoFormationAnalysisRun["applicationStatus"],
): AutoFormationAnalysisRun {
  return {
    engine: "mediapipe",
    platform: "ios",
    model: "test",
    sampleFps: 1,
    expectedPeople: 1,
    processedAt: "2026-09-06T00:00:00.000Z",
    applicationStatus,
    frames: [],
    segments: [{
      segmentId: "segment-1",
      startTime: 1,
      endTime: 3,
      representativeTime: 2,
      confidence: 0.9,
      lowConfidence: false,
      needsReview: false,
      identityBreaks: [],
      reviewIssues: [],
      expectedPeople: 1,
      detectedPeople: 1,
      sourceFrameTimestamps: [1, 2, 3],
      dancers: formation.dancers,
      linkedFormationId: formation.formationId,
    }],
    formations: [formation],
    formationMarkers: [{
      markerId: "marker-1",
      time: 2,
      label: "F1",
      status: "done",
      expectedPeople: 1,
      linkedFormationId: formation.formationId,
    }],
    formationTransitions: [{
      transitionId: "transition-1",
      fromFormationId: "formation-1",
      toFormationId: "formation-2",
      startTime: 3,
      endTime: 4,
      duration: 1,
      confidence: 0.8,
    }],
  };
}

test("replacing a video clears every video-dependent analysis state", () => {
  const state: ChoreographyState = {
    ...initialChoreographyState,
    videoStatus: "error" as const,
    videoError: { code: "PLAYBACK_FAILED" as const, message: "old error" },
    calibration: {
      calibrated: true,
      corners: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
      sourceSize: { width: 1, height: 1 },
    },
    selectedFormationId: "old-formation",
    autoAnalysis: { applicationStatus: "preview" } as typeof initialChoreographyState.autoAnalysis,
    formationTransitions: [{ transitionId: "old-transition" }] as typeof initialChoreographyState.formationTransitions,
  };

  const next = choreographyReducer(state, {
    type: "REPLACE_VIDEO",
    payload: replacement,
  });

  assert.equal(next.videoInfo, replacement);
  assert.equal(next.videoStatus, "loading");
  assert.equal(next.videoError, undefined);
  assert.equal(next.calibration, null);
  assert.equal(next.selectedFormationId, null);
  assert.equal(next.autoAnalysis, null);
  assert.deepEqual(next.formationTransitions, []);
});

test("authoritative player duration updates only the current video", () => {
  const state = choreographyReducer(initialChoreographyState, {
    type: "REPLACE_VIDEO",
    payload: replacement,
  });
  const updated = choreographyReducer(state, {
    type: "SET_VIDEO_DURATION",
    payload: { uri: replacement.uri, duration: 36.4 },
  });
  assert.equal(updated.videoInfo?.duration, 36.4);

  const stale = choreographyReducer(updated, {
    type: "SET_VIDEO_DURATION",
    payload: { uri: "file:///old.mp4", duration: 99 },
  });
  assert.equal(stale, updated);
});

test("relinking updates the video binding while preserving applied and preview analysis", () => {
  for (const applicationStatus of ["applied", "preview"] as const) {
    const autoAnalysis = createAnalysis(applicationStatus);
    const calibration: StageCalibration = {
      calibrated: true,
      corners: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
      sourceSize: { width: 1920, height: 1080 },
    };
    const state: ChoreographyState = {
      ...initialChoreographyState,
      choreography: {
        ...initialChoreographyState.choreography,
        formations: [formation],
        formationMarkers: autoAnalysis.formationMarkers,
      },
      videoInfo: {
        uri: "file:///missing.mov",
        duration: 12,
        format: "mov",
        selectedAt: 1,
      },
      videoStatus: "error",
      videoError: { code: "VIDEO_MISSING", message: "Relink required" },
      videoRect: { renderedW: 320, renderedH: 180, offsetX: 0, offsetY: 12 },
      calibration,
      selectedFormationId: formation.formationId,
      autoAnalysis,
      formationTransitions: autoAnalysis.formationTransitions,
      editHistoryPast: [{
        confirmedIds: [],
        correctionPointsMap: {},
        correctedPathsMap: {},
        extraPoints: [],
        calibration,
      }],
      formationEditHistoryPast: [{
        formations: [formation],
        formationMarkers: autoAnalysis.formationMarkers,
        selectedFormationId: formation.formationId,
        autoAnalysis,
        formationTransitions: autoAnalysis.formationTransitions,
      }],
    };

    const next = choreographyReducer(state, {
      type: "RELINK_VIDEO",
      payload: replacement,
    });

    assert.equal(next.videoInfo, replacement);
    assert.equal(next.videoStatus, "loading");
    assert.equal(next.videoError, undefined);
    assert.equal(next.videoRect, null);
    assert.equal(next.choreography, state.choreography);
    assert.equal(next.calibration, calibration);
    assert.equal(next.selectedFormationId, formation.formationId);
    assert.equal(next.autoAnalysis, autoAnalysis);
    assert.equal(next.autoAnalysis?.applicationStatus, applicationStatus);
    assert.equal(next.formationTransitions, state.formationTransitions);
    assert.equal(next.editHistoryPast, state.editHistoryPast);
    assert.equal(next.editHistoryFuture, state.editHistoryFuture);
    assert.equal(next.formationEditHistoryPast, state.formationEditHistoryPast);
    assert.equal(next.formationEditHistoryFuture, state.formationEditHistoryFuture);
  }
});

test("portable applied and preview projects retain analysis through import and relink", () => {
  const editor = {
    beat: 32,
    segment: "Stage",
    selectedId: 1,
    editMode: "Select",
    pathStrength: 80,
    visible: true,
    solo: false,
    currentTime: 2,
    playbackSpeed: 1,
  } as never;

  for (const applicationStatus of ["applied", "preview"] as const) {
    const autoAnalysis = createAnalysis(applicationStatus);
    const exported = exportProjectJSON({
      ...initialChoreographyState,
      choreography: {
        ...initialChoreographyState.choreography,
        formations: [formation],
        formationMarkers: autoAnalysis.formationMarkers,
      },
      videoInfo: replacement,
      calibration: {
        calibrated: true,
        corners: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
        sourceSize: { width: 1920, height: 1080 },
      },
      autoAnalysis,
      formationTransitions: autoAnalysis.formationTransitions,
    }, editor);
    const imported = importProjectJSON(exported);
    assert.ok(imported);
    assert.equal(imported.video?.requiresRelink, true);
    assert.equal(imported.video?.uri, undefined);
    const importedAnalysis = applicationStatus === "preview" ? imported.analysisPreview : imported.autoAnalysis;
    assert.equal(importedAnalysis?.applicationStatus, applicationStatus);
    assert.equal(importedAnalysis?.formations[0].formationId, "formation-1");

    const restored = choreographyReducer(initialChoreographyState, {
      type: "RESTORE_PROJECT_DATA",
      payload: {
        videoInfo: null,
        videoStatus: "none",
        calibration: imported.calibration,
        confirmedIds: imported.editor.confirmedIds,
        correctionPointsMap: imported.editor.correctionPointsMap,
        correctedPathsMap: imported.editor.correctedPathsMap,
        formations: imported.formations,
        formationMarkers: imported.formationMarkers ?? [],
        autoAnalysis: imported.autoAnalysis,
        analysisPreview: imported.analysisPreview,
        reviewSource: imported.reviewSource,
        formationTransitions: imported.formationTransitions ?? [],
        selectedFormationId: imported.formations[0]?.formationId ?? null,
      },
    });
    const relinked = choreographyReducer(restored, {
      type: "RELINK_VIDEO",
      payload: replacement,
    });

    assert.equal(relinked.videoInfo, replacement);
    assert.equal(relinked.videoStatus, "loading");
    assert.equal(relinked.videoError, undefined);
    assert.equal(relinked.videoRect, null);
    assert.equal(relinked.autoAnalysis, restored.autoAnalysis);
    assert.equal(relinked.analysisPreview, restored.analysisPreview);
    assert.equal((applicationStatus === "preview" ? relinked.analysisPreview : relinked.autoAnalysis)?.applicationStatus, applicationStatus);
    assert.equal(relinked.choreography.formations, restored.choreography.formations);
    assert.equal(relinked.formationTransitions, restored.formationTransitions);
    assert.equal(relinked.calibration, restored.calibration);
  }
});
