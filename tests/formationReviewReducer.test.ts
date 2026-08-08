import assert from "node:assert/strict";
import test from "node:test";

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
