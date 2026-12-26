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
    engine: "coreml",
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
      expectedPeople: 1,
      detectedPeople: 1,
      sourceFrameTimestamps: [1, 2, 3],
      dancers: formation.dancers,
      linkedFormationId: formation.formationId,
    }],
    formations: [formation],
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

test("换视频后撤销、重做仍能改名字，但旧视频的识别、预览和过渡都不能回来", () => {
  const run = createAnalysis("applied");
  const preview = createAnalysis("preview");
  const current: ChoreographyState = {
    ...initialChoreographyState, videoInfo: { ...replacement, uri: "file:///old.mov" },
    choreography: { ...initialChoreographyState.choreography, formations: run.formations },
    autoAnalysis: run, formationTransitions: run.formationTransitions, analysisPreview: preview, reviewSource: "preview",
    replacedWork: { formations: run.formations, autoAnalysis: run, formationTransitions: run.formationTransitions },
  };
  const rename = (state: ChoreographyState, name: string) =>
    choreographyReducer(state, { type: "RENAME_DANCER", payload: { dancerId: 1, name } });
  const viewed = choreographyReducer(current, {
    type: "CONFIRM_FORMATION_REVIEW", payload: formation.formationId, target: { source: "preview" },
  });
  const edited = rename(rename(viewed, "B"), "C");
  const between = choreographyReducer(edited, { type: "UNDO_FORMATION_EDIT" });
  const changed = choreographyReducer(between, { type: "REPLACE_VIDEO", payload: replacement });
  const failed = choreographyReducer(changed, { type: "SET_VIDEO_ERROR", payload: { code: "PLAYBACK_FAILED", message: "new error" } });
  for (const direction of ["UNDO_FORMATION_EDIT", "REDO_FORMATION_EDIT"] as const) {
    const restored = choreographyReducer(failed, { type: direction });
    assert.equal(restored.choreography.formations[0].dancers[0].name, direction === "UNDO_FORMATION_EDIT" ? "Alice" : "C");
    assert.equal(restored.videoInfo, replacement);
    assert.equal(restored.videoError?.message, "new error");
    assert.equal(restored.autoAnalysis, null);
    assert.equal(restored.analysisPreview, null);
    assert.equal(restored.reviewSource, "current");
    assert.deepEqual(restored.formationTransitions, []);
    assert.equal(restored.replacedWork?.autoAnalysis, null);
    assert.deepEqual(restored.replacedWork?.formationTransitions, []);
    assert.deepEqual(restored.replacedWork?.formations, run.formations);
    const stale = choreographyReducer(restored, {
      type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: preview, sourceRevision: current.sourceRevision, replaceExisting: true,
    });
    assert.equal(stale, restored);
  }
  assert.equal(changed.formationEditHistoryPast.length, 1, "只在旧预览上点正确的那一步无须再撤销");
  const relinked = choreographyReducer(between, { type: "RELINK_VIDEO", payload: replacement });
  const undone = choreographyReducer(relinked, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.autoAnalysis, run);
  assert.equal(undone.analysisPreview, viewed.analysisPreview);
  assert.equal(undone.replacedWork?.autoAnalysis, run);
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
      },
      videoInfo: {
        uri: "file:///missing.mov",
        duration: 12,
        format: "mov",
        selectedAt: 1,
      },
      videoStatus: "error",
      videoError: { code: "VIDEO_MISSING", message: "Relink required" },
      calibration,
      selectedFormationId: formation.formationId,
      autoAnalysis,
      formationTransitions: autoAnalysis.formationTransitions,
      formationEditHistoryPast: [{
        formations: [formation],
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
    assert.equal(next.choreography, state.choreography);
    assert.equal(next.calibration, calibration);
    assert.equal(next.selectedFormationId, formation.formationId);
    assert.equal(next.autoAnalysis, autoAnalysis);
    assert.equal(next.autoAnalysis?.applicationStatus, applicationStatus);
    assert.equal(next.formationTransitions, state.formationTransitions);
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
        formations: imported.formations,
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
    assert.equal(relinked.autoAnalysis, restored.autoAnalysis);
    assert.equal(relinked.analysisPreview, restored.analysisPreview);
    assert.equal((applicationStatus === "preview" ? relinked.analysisPreview : relinked.autoAnalysis)?.applicationStatus, applicationStatus);
    assert.equal(relinked.choreography.formations, restored.choreography.formations);
    assert.equal(relinked.formationTransitions, restored.formationTransitions);
    assert.equal(relinked.calibration, restored.calibration);
  }
});
