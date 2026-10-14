import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { importProjectJSON } from "../src/services/projectStorage";
import { choreographyReducer, type ChoreographyState } from "../src/state/ChoreographyContext";
import { resolveFormationReviewIssue } from "../src/state/formationReview";
import type { Formation } from "../src/types/formation";

const formationWithTwoOpenIssues: Formation = {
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
  reviewIssues: [
    {
      issueId: "review-1",
      dancerId: 1,
      startTime: 1,
      endTime: 2,
      reason: "identity-ambiguous",
      confidence: 0.48,
      candidateDancerIds: [1, 2],
      sourceTrackIds: ["track-a"],
      status: "open",
    },
    {
      issueId: "review-2",
      dancerId: 2,
      startTime: 2,
      endTime: 3,
      reason: "low-confidence",
      confidence: 0.42,
      sourceTrackIds: ["track-b"],
      status: "open",
    },
  ],
};

test("resolves only the targeted review issue and swaps assignment evidence", () => {
  const formations = [formationWithTwoOpenIssues];
  const resolved = resolveFormationReviewIssue(formations, {
    formationId: "f-1",
    issueId: "review-1",
    dancerId: 2,
  });

  assert.equal(resolved[0].reviewIssues?.[0].status, "resolved");
  assert.deepEqual(resolved[0].reviewIssues?.[0].candidateDancerIds, [2]);
  assert.equal(resolved[0].reviewIssues?.[1].status, "open");
  assert.deepEqual(
    resolved[0].dancers.map(({ id, name }) => ({ id, name })),
    [{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }],
  );
  assert.deepEqual(
    resolved[0].dancers.map(({ x, y, depthLayer, depthUncertain, trackId, trackingState, identityConfidence }) => ({
      x,
      y,
      depthLayer,
      depthUncertain,
      trackId,
      trackingState,
      identityConfidence,
    })),
    [
      { x: 70, y: 60, depthLayer: "back", depthUncertain: true, trackId: "track-b", trackingState: "reacquired", identityConfidence: 0.48 },
      { x: 30, y: 80, depthLayer: "front", depthUncertain: false, trackId: "track-a", trackingState: "tracked", identityConfidence: 0.8 },
    ],
  );
  assert.equal(resolved[0].isManuallyEdited, true);
  assert.equal(resolved[0].needsReview, true);
});

test("no-swap resolution leaves dancers and unrelated formations unchanged", () => {
  const unrelated: Formation = {
    ...formationWithTwoOpenIssues,
    formationId: "f-2",
    name: "Formation 2",
  };
  const resolved = resolveFormationReviewIssue(
    [formationWithTwoOpenIssues, unrelated],
    { formationId: "f-1", issueId: "review-1", dancerId: 1 },
  );

  assert.deepEqual(resolved[0].dancers, formationWithTwoOpenIssues.dancers);
  assert.equal(resolved[0].isManuallyEdited, false);
  assert.equal(resolved[1], unrelated);
});

test("invalid dancer choices do not resolve or mutate an issue", () => {
  const formations = [formationWithTwoOpenIssues];
  const nonCandidate = resolveFormationReviewIssue(formations, {
    formationId: "f-1",
    issueId: "review-1",
    dancerId: 99,
  });
  assert.equal(nonCandidate, formations);

  const missingTargetFormation: Formation = {
    ...formationWithTwoOpenIssues,
    reviewIssues: formationWithTwoOpenIssues.reviewIssues?.map((issue) =>
      issue.issueId === "review-1"
        ? { ...issue, candidateDancerIds: [1, 3] }
        : issue,
    ),
  };
  const missingTarget = [missingTargetFormation];
  assert.equal(resolveFormationReviewIssue(missingTarget, {
    formationId: "f-1",
    issueId: "review-1",
    dancerId: 3,
  }), missingTarget);

  const wrongReason = [formationWithTwoOpenIssues];
  assert.equal(resolveFormationReviewIssue(wrongReason, {
    formationId: "f-1",
    issueId: "review-2",
    dancerId: 1,
  }), wrongReason);
});

test("explicit identity choice swaps a manually edited formation", () => {
  const manualFormation: Formation = {
    ...formationWithTwoOpenIssues,
    isManuallyEdited: true,
    dancers: formationWithTwoOpenIssues.dancers.map((dancer, index) => ({
      ...dancer,
      color: index === 0 ? "#AA0000" : "#00AA00",
      x: index === 0 ? 12 : 88,
      y: index === 0 ? 34 : 76,
      trackId: index === 0 ? "manual-track-a" : "manual-track-b",
    })),
  };
  const resolved = resolveFormationReviewIssue([manualFormation], {
    formationId: "f-1",
    issueId: "review-1",
    dancerId: 2,
  });

  assert.deepEqual(
    resolved[0].dancers.map(({ id, name, color }) => ({ id, name, color })),
    [
      { id: 1, name: "Alice", color: "#AA0000" },
      { id: 2, name: "Bob", color: "#00AA00" },
    ],
  );
  assert.deepEqual(
    resolved[0].dancers.map(({ x, y, depthLayer, depthUncertain, trackId, trackingState, identityConfidence }) => ({
      x,
      y,
      depthLayer,
      depthUncertain,
      trackId,
      trackingState,
      identityConfidence,
    })),
    [
      { x: 88, y: 76, depthLayer: "back", depthUncertain: true, trackId: "manual-track-b", trackingState: "reacquired", identityConfidence: 0.48 },
      { x: 12, y: 34, depthLayer: "front", depthUncertain: false, trackId: "manual-track-a", trackingState: "tracked", identityConfidence: 0.8 },
    ],
  );
  assert.equal(resolved[0].isManuallyEdited, true);
  assert.equal(resolved[0].reviewIssues?.[0].status, "resolved");
  assert.deepEqual(resolved[0].reviewIssues?.[0].candidateDancerIds, [2]);
});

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
    reviewIssues: formationWithTwoOpenIssues.reviewIssues!,
    expectedPeople: 2,
    detectedPeople: 2,
    sourceFrameTimestamps: [1, 2, 3],
    dancers: formationWithTwoOpenIssues.dancers,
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
      formations: [formationWithTwoOpenIssues],
      formationMarkers: [marker],
    },
    confirmedIds: [],
    correctionPointsMap: {},
    correctedPathsMap: {},
    extraPoints: [],
    videoRect: null,
    videoInfo: null,
    videoStatus: "none",
    videoError: undefined,
    calibration: null,
    editHistoryPast: [],
    editHistoryFuture: [],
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
      formations: [formationWithTwoOpenIssues],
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

test("reducer keeps linked formation, segment, marker, and history consistent", () => {
  const once = choreographyReducer(createState(), {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "review-1", dancerId: 2 },
  });

  assert.equal(once.choreography.formations[0].reviewIssues?.[0].status, "resolved");
  assert.equal(once.autoAnalysis?.formations[0].reviewIssues?.[0].status, "resolved");
  assert.equal(once.autoAnalysis?.segments[0].reviewIssues[0].status, "resolved");
  assert.equal(once.choreography.formationMarkers[0].status, "draft");
  assert.equal(once.choreography.formationMarkers[0].lastRun?.needsReview, true);
  assert.equal(once.formationEditHistoryPast.length, 1);

  const twice = choreographyReducer(once, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "review-2" },
  });

  assert.equal(twice.choreography.formations[0].needsReview, false);
  assert.equal(twice.autoAnalysis?.formations[0].needsReview, false);
  assert.equal(twice.autoAnalysis?.segments[0].needsReview, false);
  assert.equal(twice.choreography.formationMarkers[0].status, "done");
  assert.equal(twice.choreography.formationMarkers[0].lastRun?.needsReview, false);
  assert.equal(twice.formationEditHistoryPast.length, 2);
});

test("reducer applies consecutive explicit identity swaps across linked surfaces with undo and redo", () => {
  const state = createState();
  const extraDancers = [
    {
      id: 3,
      name: "Cara",
      color: "#0000AA",
      x: 20,
      y: 30,
      depthLayer: "middle" as const,
      depthUncertain: false,
      trackId: "manual-track-c",
      trackingState: "new" as const,
      identityConfidence: 0.7,
    },
    {
      id: 4,
      name: "Drew",
      color: "#AAAA00",
      x: 80,
      y: 40,
      depthLayer: "front" as const,
      depthUncertain: true,
      trackId: "manual-track-d",
      trackingState: "lost" as const,
      identityConfidence: 0.3,
    },
  ];
  const secondIssue = {
    issueId: "review-3",
    dancerId: 3,
    startTime: 3,
    endTime: 4,
    reason: "identity-ambiguous" as const,
    confidence: 0.3,
    candidateDancerIds: [3, 4],
    sourceTrackIds: ["manual-track-c", "manual-track-d"],
    status: "open" as const,
  };
  const manualFormation: Formation = {
    ...formationWithTwoOpenIssues,
    isManuallyEdited: true,
    dancers: formationWithTwoOpenIssues.dancers.map((dancer, index) => ({
      ...dancer,
      color: index === 0 ? "#AA0000" : "#00AA00",
      x: index === 0 ? 12 : 88,
      y: index === 0 ? 34 : 76,
      trackId: index === 0 ? "manual-track-a" : "manual-track-b",
    })).concat(extraDancers),
    reviewIssues: [formationWithTwoOpenIssues.reviewIssues![0], secondIssue],
  };
  state.choreography = {
    ...state.choreography,
    formations: [manualFormation],
  };
  state.autoAnalysis = state.autoAnalysis
    ? {
        ...state.autoAnalysis,
        formations: [manualFormation],
        segments: state.autoAnalysis.segments.map((segment) => ({
          ...segment,
          dancers: manualFormation.dancers,
          reviewIssues: manualFormation.reviewIssues!,
        })),
      }
    : null;

  const first = choreographyReducer(state, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "review-1", dancerId: 2 },
  });
  const resolved = choreographyReducer(first, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "review-3", dancerId: 4 },
  });

  for (const reviewable of [
    resolved.choreography.formations[0],
    resolved.autoAnalysis!.formations[0],
    resolved.autoAnalysis!.segments[0],
  ]) {
    assert.deepEqual(
      reviewable.dancers.map(({ id, name, color }) => ({ id, name, color })),
      [
        { id: 1, name: "Alice", color: "#AA0000" },
        { id: 2, name: "Bob", color: "#00AA00" },
        { id: 3, name: "Cara", color: "#0000AA" },
        { id: 4, name: "Drew", color: "#AAAA00" },
      ],
    );
    assert.deepEqual(
      reviewable.dancers.map(({ x, y, trackId }) => ({ x, y, trackId })),
      [
        { x: 88, y: 76, trackId: "manual-track-b" },
        { x: 12, y: 34, trackId: "manual-track-a" },
        { x: 80, y: 40, trackId: "manual-track-d" },
        { x: 20, y: 30, trackId: "manual-track-c" },
      ],
    );
    assert.equal(reviewable.reviewIssues?.[0].status, "resolved");
    assert.equal(reviewable.reviewIssues?.[1].status, "resolved");
  }
  assert.equal(first.choreography.formations[0].isManuallyEdited, true);
  assert.equal(resolved.choreography.formations[0].isManuallyEdited, true);
  assert.equal(resolved.choreography.formationMarkers[0].status, "done");
  assert.equal(resolved.autoAnalysis?.formationMarkers[0].status, "done");
  assert.equal(resolved.formationEditHistoryPast.length, 2);

  const undone = choreographyReducer(resolved, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.choreography.formations[0].dancers[2].trackId, "manual-track-c");
  assert.equal(undone.choreography.formations[0].reviewIssues?.[1].status, "open");

  const redone = choreographyReducer(undone, { type: "REDO_FORMATION_EDIT" });
  assert.equal(redone.choreography.formations[0].dancers[2].trackId, "manual-track-d");
  assert.equal(redone.autoAnalysis?.formations[0].dancers[2].trackId, "manual-track-d");
  assert.equal(redone.autoAnalysis?.segments[0].dancers[2].trackId, "manual-track-d");
  assert.equal(redone.choreography.formations[0].reviewIssues?.[1].status, "resolved");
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

test("marker waits for every linked segment review issue", () => {
  const state = createState();
  const primaryIssue = formationWithTwoOpenIssues.reviewIssues![0];
  const formationWithPrimaryIssue: Formation = {
    ...formationWithTwoOpenIssues,
    reviewIssues: [primaryIssue],
  };
  state.choreography = {
    ...state.choreography,
    formations: [formationWithPrimaryIssue],
  };
  state.autoAnalysis = state.autoAnalysis
    ? {
        ...state.autoAnalysis,
        formations: [formationWithPrimaryIssue],
        segments: state.autoAnalysis.segments.map((segment) => ({
          ...segment,
          reviewIssues: [
            primaryIssue,
            {
              issueId: "segment-only-review",
              dancerId: 2,
              startTime: 2,
              endTime: 3,
              reason: "missing-dancer" as const,
              confidence: 0,
              sourceTrackIds: [],
              status: "open" as const,
            },
          ],
        })),
      }
    : null;

  const resolved = choreographyReducer(state, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "review-1", dancerId: 1 },
  });

  assert.equal(resolved.choreography.formations[0].needsReview, false);
  assert.equal(resolved.autoAnalysis?.segments[0].needsReview, true);
  assert.equal(resolved.choreography.formationMarkers[0].status, "draft");
  assert.equal(resolved.choreography.formationMarkers[0].lastRun?.needsReview, true);
});

test("auto-analysis-only marker survives resolution and completes", () => {
  const state = createState();
  const primaryIssue = formationWithTwoOpenIssues.reviewIssues![0];
  const formationWithPrimaryIssue: Formation = {
    ...formationWithTwoOpenIssues,
    reviewIssues: [primaryIssue],
  };
  state.choreography = {
    ...state.choreography,
    formations: [],
    formationMarkers: [],
  };
  state.autoAnalysis = state.autoAnalysis
    ? {
        ...state.autoAnalysis,
        formations: [formationWithPrimaryIssue],
        segments: state.autoAnalysis.segments.map((segment) => ({
          ...segment,
          reviewIssues: [primaryIssue],
        })),
      }
    : null;

  const resolved = choreographyReducer(state, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "review-1", dancerId: 1 },
  });

  assert.equal(resolved.choreography.formationMarkers.length, 0);
  assert.equal(resolved.autoAnalysis?.formationMarkers.length, 1);
  assert.equal(resolved.autoAnalysis?.formationMarkers[0].markerId, "marker-1");
  assert.equal(resolved.autoAnalysis?.formationMarkers[0].status, "done");
  assert.equal(resolved.autoAnalysis?.formationMarkers[0].lastRun?.needsReview, false);
});

test("confirm-all cannot leave open review issues", () => {
  const confirmed = choreographyReducer(createState(), {
    type: "CONFIRM_FORMATION_REVIEW",
    payload: "f-1",
  });

  assert.equal(
    confirmed.choreography.formations[0].reviewIssues?.some((issue) => issue.status === "open"),
    false,
  );
  assert.equal(
    confirmed.autoAnalysis?.segments[0].reviewIssues.some((issue) => issue.status === "open"),
    false,
  );
  assert.equal(confirmed.choreography.formationMarkers[0].status, "done");
});

test("missing or already-resolved reducer issues are reference-preserving no-ops", () => {
  const state = createState();
  const missing = choreographyReducer(state, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "does-not-exist" },
  });
  assert.equal(missing, state);
  assert.equal(missing.formationEditHistoryPast.length, 0);

  const resolvedFormation: Formation = {
    ...formationWithTwoOpenIssues,
    reviewIssues: formationWithTwoOpenIssues.reviewIssues?.map((issue) =>
      issue.issueId === "review-1" ? { ...issue, status: "resolved" } : issue,
    ),
  };
  const resolvedState = createState();
  resolvedState.choreography = {
    ...resolvedState.choreography,
    formations: [resolvedFormation],
  };
  resolvedState.autoAnalysis = resolvedState.autoAnalysis
    ? {
        ...resolvedState.autoAnalysis,
        formations: [resolvedFormation],
        segments: resolvedState.autoAnalysis.segments.map((segment) => ({
          ...segment,
          reviewIssues: segment.reviewIssues.map((issue) =>
            issue.issueId === "review-1"
              ? { ...issue, status: "resolved" as const }
              : issue,
          ),
        })),
      }
    : null;
  const alreadyResolved = choreographyReducer(resolvedState, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "f-1", issueId: "review-1" },
  });
  assert.equal(alreadyResolved, resolvedState);
  assert.equal(alreadyResolved.formationEditHistoryPast.length, 0);
});

test("imported legacy formation and segment resolve together before marker completes", () => {
  const imported = importProjectJSON(JSON.stringify({
    version: "0.1.0",
    project: { title: "Legacy chain", bpm: 120, timeSignature: "4/4", dancerCount: 1 },
    formations: [{
      formationId: "legacy-chain-form",
      name: "Formation 1",
      videoTime: 2,
      dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
      isAIGenerated: true,
      isManuallyEdited: false,
      needsReview: true,
      identityBreaks: [{ trackId: "track-old", timestamp: 2, reason: "low-confidence" }],
    }],
    formationMarkers: [{
      markerId: "legacy-chain-marker",
      time: 2,
      label: "F1",
      status: "draft",
      expectedPeople: 1,
      linkedFormationId: "legacy-chain-form",
    }],
    autoAnalysis: {
      engine: "mediapipe",
      platform: "ios",
      model: "legacy",
      sampleFps: 1,
      expectedPeople: 1,
      applicationStatus: "applied",
      frames: [],
      segments: [{
        segmentId: "legacy-chain-segment",
        startTime: 1,
        endTime: 3,
        representativeTime: 2,
        confidence: 0.5,
        lowConfidence: true,
        needsReview: true,
        identityBreaks: [{ trackId: "track-old", timestamp: 2, reason: "low-confidence" }],
        expectedPeople: 1,
        detectedPeople: 1,
        sourceFrameTimestamps: [1, 2, 3],
        dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
        linkedFormationId: "legacy-chain-form",
      }],
      formations: [{
        formationId: "legacy-chain-form",
        name: "Formation 1",
        videoTime: 2,
        dancers: [{ id: 1, name: "1", x: 50, y: 80 }],
        isAIGenerated: true,
        isManuallyEdited: false,
        needsReview: true,
        identityBreaks: [{ trackId: "track-old", timestamp: 2, reason: "low-confidence" }],
      }],
      formationMarkers: [],
      formationTransitions: [],
    },
  }));
  assert.ok(imported);

  const base = createState();
  const restored = choreographyReducer(base, {
    type: "RESTORE_PROJECT_DATA",
    payload: {
      videoInfo: null,
      videoStatus: "none",
      calibration: null,
      confirmedIds: [],
      correctionPointsMap: {},
      correctedPathsMap: {},
      formations: imported.formations,
      formationMarkers: imported.formationMarkers ?? [],
      autoAnalysis: imported.autoAnalysis,
      formationTransitions: imported.formationTransitions ?? [],
      selectedFormationId: "legacy-chain-form",
    },
  });
  const issueId = restored.choreography.formations[0].reviewIssues?.[0]?.issueId;
  assert.ok(issueId);
  assert.equal(restored.autoAnalysis?.segments[0].reviewIssues[0].issueId, issueId);

  const resolved = choreographyReducer(restored, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: { formationId: "legacy-chain-form", issueId },
  });
  assert.equal(resolved.choreography.formations[0].needsReview, false);
  assert.equal(resolved.autoAnalysis?.formations[0].needsReview, false);
  assert.equal(resolved.autoAnalysis?.segments[0].needsReview, false);
  assert.equal(resolved.choreography.formationMarkers[0].status, "done");
});

test("duplicate persisted issue ids merge deterministically and remain resolvable", () => {
  const duplicateIssues = [
    {
      issueId: "duplicate-review",
      dancerId: 1,
      startTime: 2,
      endTime: 3,
      reason: "low-confidence",
      confidence: 0.7,
      candidateDancerIds: [1],
      sourceTrackIds: ["track-z", "track-a"],
      status: "resolved",
    },
    {
      issueId: "duplicate-review",
      dancerId: 2,
      startTime: 1,
      endTime: 4,
      reason: "identity-ambiguous",
      confidence: 0.4,
      candidateDancerIds: [2, 1, 2],
      sourceTrackIds: ["track-b", "track-a"],
      status: "open",
    },
  ];
  const formation = {
    formationId: "duplicate-form",
    name: "Formation 1",
    videoTime: 2,
    dancers: [
      { id: 1, name: "1", x: 30, y: 80 },
      { id: 2, name: "2", x: 70, y: 80 },
    ],
    isAIGenerated: true,
    isManuallyEdited: false,
    needsReview: true,
    reviewIssues: duplicateIssues,
  };
  const imported = importProjectJSON(JSON.stringify({
    version: "0.1.0",
    project: { title: "Duplicate issues", bpm: 120, timeSignature: "4/4", dancerCount: 2 },
    formations: [formation],
    formationMarkers: [{
      markerId: "duplicate-marker",
      time: 2,
      label: "F1",
      status: "draft",
      expectedPeople: 2,
      linkedFormationId: "duplicate-form",
    }],
    autoAnalysis: {
      engine: "mediapipe",
      platform: "ios",
      model: "test",
      sampleFps: 1,
      expectedPeople: 2,
      applicationStatus: "applied",
      frames: [],
      segments: [{
        segmentId: "duplicate-segment",
        startTime: 1,
        endTime: 4,
        representativeTime: 2,
        confidence: 0.7,
        lowConfidence: false,
        needsReview: true,
        identityBreaks: [],
        reviewIssues: duplicateIssues,
        expectedPeople: 2,
        detectedPeople: 2,
        sourceFrameTimestamps: [1, 2, 3, 4],
        dancers: formation.dancers,
        linkedFormationId: "duplicate-form",
      }],
      formations: [formation],
      formationMarkers: [],
      formationTransitions: [],
    },
  }));
  assert.ok(imported);

  const importedIssue = imported.formations[0].reviewIssues;
  assert.equal(importedIssue?.length, 1);
  assert.equal(importedIssue?.[0].status, "open");
  assert.equal(importedIssue?.[0].dancerId, 2);
  assert.equal(importedIssue?.[0].reason, "identity-ambiguous");
  assert.equal(importedIssue?.[0].startTime, 1);
  assert.equal(importedIssue?.[0].endTime, 4);
  assert.equal(importedIssue?.[0].confidence, 0.4);
  assert.deepEqual(importedIssue?.[0].sourceTrackIds, ["track-a", "track-b", "track-z"]);
  assert.deepEqual(importedIssue?.[0].candidateDancerIds, [1, 2]);
  assert.equal(imported.autoAnalysis?.segments[0].reviewIssues.length, 1);

  const base = createState();
  const restored = choreographyReducer(base, {
    type: "RESTORE_PROJECT_DATA",
    payload: {
      videoInfo: null,
      videoStatus: "none",
      calibration: null,
      confirmedIds: [],
      correctionPointsMap: {},
      correctedPathsMap: {},
      formations: imported.formations,
      formationMarkers: imported.formationMarkers ?? [],
      autoAnalysis: imported.autoAnalysis,
      formationTransitions: [],
      selectedFormationId: "duplicate-form",
    },
  });
  const resolved = choreographyReducer(restored, {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE",
    payload: {
      formationId: "duplicate-form",
      issueId: "duplicate-review",
      dancerId: 2,
    },
  });
  assert.equal(resolved.choreography.formations[0].needsReview, false);
  assert.equal(resolved.autoAnalysis?.formations[0].needsReview, false);
  assert.equal(resolved.autoAnalysis?.segments[0].needsReview, false);
});

test("guided confirmation clears an empty-issue formation and a pending transition", () => {
  const state = createState();
  state.choreography.formations = [{
    ...state.choreography.formations[0],
    needsReview: true,
    reviewIssues: [],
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

test("timeline keeps fallback review state visible without inventing zero intervals", () => {
  const source = readFileSync(
    path.resolve(process.cwd(), "src/components/FormationTimeline.tsx"),
    "utf8",
  );
  assert.match(
    source,
    /const requiresReview = formation\.needsReview \|\| unresolvedCount > 0;/,
  );
  assert.match(
    source,
    /unresolvedCount > 0\s*\? `身份待复核 · \$\{unresolvedCount\} 个区间`\s*:\s*"队形待复核"/,
  );
  assert.doesNotMatch(source, /身份待复核 · \{unresolvedCount\} 个区间/);
});
