import assert from "node:assert/strict";
import test from "node:test";

import {
  choreographyReducer,
  initialChoreographyState,
  type ChoreographyState,
} from "../src/state/ChoreographyContext";
import type { VideoInfo } from "../src/types/video";

const replacement: VideoInfo = {
  uri: "file:///replacement.mov",
  duration: 0,
  format: "mov",
  selectedAt: 1786182896789,
};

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
