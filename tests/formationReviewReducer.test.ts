import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { importProjectJSON } from "../src/services/projectStorage";
import { choreographyReducer, type ChoreographyState } from "../src/state/ChoreographyContext";
import type { Formation } from "../src/types/formation";

const pendingFormation: Formation = {
  formationId: "f-1",
  name: "Formation 1",
  videoTime: 2,
  dancers: [
    {
      id: 1,
      name: "Alice",
      x: 30,
      y: 80,
      depthLayer: "front",
      depthUncertain: false,
      trackId: "track-a",
      trackingState: "tracked",
      identityConfidence: 0.8,
    },
    {
      id: 2,
      name: "Bob",
      x: 70,
      y: 60,
      depthLayer: "back",
      depthUncertain: true,
      trackId: "track-b",
      trackingState: "reacquired",
      identityConfidence: 0.48,
    },
  ],
  isAIGenerated: true,
  isManuallyEdited: false,
  needsReview: true,
};

function createState(): ChoreographyState {
  const marker = {
    markerId: "marker-1",
    time: 2,
    label: "F1",
    status: "draft" as const,
    expectedPeople: 2,
    linkedFormationId: "f-1",
    lastRun: {
      engine: "ios-mediapipe" as const,
      rawDetected: 2,
      accepted: 2,
      degraded: 0,
      rejected: 0,
      calibrated: true,
      needsReview: true,
    },
  };
  const segment = {
    segmentId: "segment-1",
    startTime: 1,
    endTime: 3,
    representativeTime: 2,
    confidence: 0.6,
    lowConfidence: true,
    needsReview: true,
    identityBreaks: [],
    expectedPeople: 2,
    detectedPeople: 2,
    sourceFrameTimestamps: [1, 2, 3],
    dancers: pendingFormation.dancers,
    linkedFormationId: "f-1",
  };

  return {
    projectId: "test-project",
    projectCreatedAt: "2026-09-08T00:00:00Z",
    sourceRevision: 0,
    activeAnalysisRequestId: null,
    analysisPreview: null,
    reviewSource: "current",
    choreography: {
      title: "Test",
      bpm: 120,
      timeSignature: "4/4",
      dancers: [],
      beatMarkers: [],
      waveform: [],
      formations: [pendingFormation],
      formationMarkers: [marker],
    },
    confirmedIds: [],
    correctionPointsMap: {},
    correctedPathsMap: {},
    videoInfo: null,
    videoStatus: "none",
    videoError: undefined,
    calibration: null,
    selectedFormationId: "f-1",
    autoAnalysis: {
      engine: "mediapipe",
      platform: "ios",
      model: "test",
      sampleFps: 1,
      expectedPeople: 2,
      processedAt: "2026-08-08T00:00:00.000Z",
      applicationStatus: "applied",
      frames: [],
      segments: [segment],
      formations: [pendingFormation],
      formationMarkers: [marker],
      formationTransitions: [],
    },
    formationTransitions: [],
    formationEditHistoryPast: [],
    formationEditHistoryFuture: [],
  };
}

test("dancer color updates every linked surface in one undoable edit", () => {
  const state = createState();

  const updated = choreographyReducer(state, {
    type: "SET_DANCER_COLOR",
    payload: { dancerId: 1, color: "#00a6a6" },
  });

  assert.equal(updated.choreography.formations[0].dancers[0].color, "#00A6A6");
  assert.equal(updated.autoAnalysis?.formations[0].dancers[0].color, "#00A6A6");
  assert.equal(updated.autoAnalysis?.segments[0].dancers[0].color, "#00A6A6");
  assert.equal(updated.formationEditHistoryPast.length, 1);

  const undone = choreographyReducer(updated, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.choreography.formations[0].dancers[0].color, undefined);
  assert.equal(undone.autoAnalysis?.formations[0].dancers[0].color, undefined);
  assert.equal(undone.autoAnalysis?.segments[0].dancers[0].color, undefined);

  const invalid = choreographyReducer(state, {
    type: "SET_DANCER_COLOR",
    payload: { dancerId: 1, color: "blue" },
  });
  assert.equal(invalid, state);

  const missing = choreographyReducer({ ...state, autoAnalysis: null }, {
    type: "SET_DANCER_COLOR",
    payload: { dancerId: 99, color: "#00A6A6" },
  });
  assert.equal(missing.formationEditHistoryPast.length, 0);
  assert.equal(missing.choreography.formations, state.choreography.formations);
});

test("empty auto analysis is a reference-preserving no-op", () => {
  const state = createState();
  const emptyAnalysis = {
    ...state.autoAnalysis!,
    applicationStatus: "preview" as const,
    formations: [],
    formationMarkers: [],
    formationTransitions: [],
  };

  assert.equal(choreographyReducer(state, {
    type: "APPLY_AUTO_FORMATION_ANALYSIS",
    payload: emptyAnalysis,
  }), state);
  assert.equal(choreographyReducer(state, {
    type: "APPLY_AUTO_FORMATION_ANALYSIS",
    payload: emptyAnalysis,
    replaceExisting: true,
  }), state);
});

test("confirming a formation clears its flag on every linked surface and completes the marker", () => {
  const state = createState();
  const confirmed = choreographyReducer(state, {
    type: "CONFIRM_FORMATION_REVIEW",
    payload: "f-1",
  });

  assert.equal(confirmed.choreography.formations[0].needsReview, false);
  assert.equal(confirmed.autoAnalysis?.formations[0].needsReview, false);
  assert.equal(confirmed.autoAnalysis?.segments[0].needsReview, false);
  assert.equal(confirmed.choreography.formationMarkers[0].status, "done");
  assert.equal(confirmed.choreography.formationMarkers[0].lastRun?.needsReview, false);
  assert.deepEqual(confirmed.choreography.formations[0].dancers, state.choreography.formations[0].dancers);
  const undone = choreographyReducer(confirmed, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.choreography.formations[0].needsReview, true);
  assert.equal(undone.autoAnalysis?.segments[0].needsReview, true);
});

// 2026-11-19：原来导入时会给「待确认、但没有复核问题」的队形补一个 legacy 问题（复核页显示「标记：legacy」）。
test("an imported pending formation keeps its plain flag, and retired issue fields are dropped", () => {
  const stored = {
    version: "0.1.0",
    project: { title: "Pending", bpm: 120, timeSignature: "4/4", dancerCount: 2 },
    formations: [{ ...pendingFormation, reviewIssues: [], unassignedTracks: [] }],
    formationMarkers: [],
    autoAnalysis: {
      ...createState().autoAnalysis!,
      segments: [{ ...createState().autoAnalysis!.segments[0], reviewIssues: [{ issueId: "old", reason: "legacy", status: "open" }] }],
      formations: [{ ...pendingFormation, reviewIssues: [], unassignedTracks: [] }],
    },
  };
  const imported = importProjectJSON(JSON.stringify(stored));
  assert.ok(imported);
  for (const item of [imported.formations[0], imported.autoAnalysis!.formations[0], imported.autoAnalysis!.segments[0]]) {
    assert.equal(item.needsReview, true);
    assert.equal("reviewIssues" in item, false);
    assert.equal("unassignedTracks" in item, false);
    assert.deepEqual(item.identityBreaks, []);
  }
  const confirmedFormation = { ...pendingFormation, needsReview: false };
  const roundTrip = importProjectJSON(JSON.stringify({ ...stored, formations: [confirmedFormation] }));
  assert.equal(roundTrip?.formations[0].needsReview, false, "a confirmed formation stays confirmed");
});

test("guided confirmation clears a pending formation and a pending transition", () => {
  const state = createState();
  state.choreography.formations = [{
    ...state.choreography.formations[0],
    needsReview: true,
  }];
  state.formationTransitions = [{
    transitionId: "transition-1",
    fromFormationId: "f-1",
    toFormationId: "f-2",
    startTime: 2,
    endTime: 4,
    duration: 2,
    confidence: 0.5,
    needsReview: true,
  }];

  const formationConfirmed = choreographyReducer(state, {
    type: "CONFIRM_FORMATION_REVIEW",
    payload: "f-1",
  });
  const transitionConfirmed = choreographyReducer(formationConfirmed, {
    type: "CONFIRM_TRANSITION_REVIEW",
    payload: "transition-1",
  });

  assert.equal(formationConfirmed.choreography.formations[0].needsReview, false);
  assert.equal(transitionConfirmed.formationTransitions[0].needsReview, false);
  const guided = readFileSync(
    path.resolve(process.cwd(), "src/screens/GuidedProjectEditor.tsx"),
    "utf8",
  );
  assert.match(guided, /type: "CONFIRM_FORMATION_REVIEW"/);
  assert.match(guided, /type: "CONFIRM_TRANSITION_REVIEW"/);
});
