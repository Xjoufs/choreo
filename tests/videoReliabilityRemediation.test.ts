import assert from "node:assert/strict";
import test from "node:test";

import {
  beginRetryAttempt,
  createPlaybackEventState,
  createRetryLifecycle,
  createRetryRequest,
  markRetryLifecycleUnmounted,
  shouldReportRetryFailure,
  transitionPlaybackEvent,
} from "../src/components/video/videoPlaybackState";

test("sourceLoad(current, []) -> error -> readyToPlay -> error", () => {
  const uri = "file:///current.mp4";
  let state = createPlaybackEventState(uri);

  let transition = transitionPlaybackEvent(state, {
    type: "sourceLoad",
    videoSource: uri,
    availableVideoTracks: [],
  });
  state = transition.state;
  assert.equal(state.trackState, "missing");
  assert.equal(transition.playbackState?.status, "error");

  transition = transitionPlaybackEvent(state, { type: "readyToPlay" });
  assert.equal(transition.state.trackState, "missing");
  assert.equal(transition.playbackState?.status, "error");
});

test("metadata and readyToPlay stay loading until a real first frame renders", () => {
  const uri = "file:///current.mp4";
  let state = createPlaybackEventState(uri);

  let transition = transitionPlaybackEvent(state, {
    type: "sourceLoad",
    videoSource: uri,
    availableVideoTracks: [{}],
    duration: 36,
  });
  state = transition.state;
  assert.equal(transition.playbackState?.status, "loading");
  assert.equal(transition.duration, 36);

  transition = transitionPlaybackEvent(state, { type: "readyToPlay" });
  state = transition.state;
  assert.equal(state.trackState, "present");
  assert.equal(transition.playbackState?.status, "loading");

  transition = transitionPlaybackEvent(state, { type: "firstFrameRender" });
  assert.equal(transition.state.firstFrameRendered, true);
  assert.deepEqual(transition.playbackState, { status: "ready", hasVideoTrack: true });
});

test("a rendered frame proves a video track even when web metadata stays pending", () => {
  const state = createPlaybackEventState("http://127.0.0.1/review.mp4");

  const transition = transitionPlaybackEvent(state, { type: "firstFrameRender" });

  assert.equal(transition.state.trackState, "present");
  assert.equal(transition.state.firstFrameRendered, true);
  assert.deepEqual(transition.playbackState, { status: "ready", hasVideoTrack: true });
});

test("a recovered video track still waits for a rendered frame", () => {
  const uri = "file:///current.mp4";
  let state = createPlaybackEventState(uri);

  let transition = transitionPlaybackEvent(state, {
    type: "sourceLoad",
    videoSource: uri,
    availableVideoTracks: [],
    duration: 36,
  });
  state = transition.state;
  assert.equal(transition.playbackState?.status, "error");

  transition = transitionPlaybackEvent(state, { type: "videoTrackChange", videoTrack: {} });
  state = transition.state;
  assert.equal(transition.playbackState?.status, "loading");

  transition = transitionPlaybackEvent(state, { type: "firstFrameRender" });
  assert.deepEqual(transition.playbackState, { status: "ready", hasVideoTrack: true });
});

test("sourceLoad(stale, tracks) -> ignored", () => {
  const state = createPlaybackEventState("file:///current.mp4");
  const transition = transitionPlaybackEvent(state, {
    type: "sourceLoad",
    videoSource: "file:///stale.mp4",
    availableVideoTracks: [{}],
    duration: 99,
  });

  assert.equal(transition.state, state);
  assert.equal(transition.playbackState, null);
  assert.equal(transition.duration, undefined);
});

test("retry A is silent after its keyed lifecycle unmounts and URI B starts", () => {
  const lifecycleA = createRetryLifecycle("file:///a.mp4");
  const attemptA = beginRetryAttempt(lifecycleA, createRetryRequest(1, "file:///a.mp4"));
  markRetryLifecycleUnmounted(lifecycleA);
  const lifecycleB = createRetryLifecycle("file:///b.mp4");
  beginRetryAttempt(lifecycleB, createRetryRequest(1, "file:///b.mp4"));

  assert.equal(shouldReportRetryFailure(lifecycleA, attemptA), false);
});

test("only the latest same-URI retry rejection may report an error", () => {
  const lifecycle = createRetryLifecycle("file:///current.mp4");
  const firstAttempt = beginRetryAttempt(lifecycle, createRetryRequest(1, "file:///current.mp4"));
  const secondAttempt = beginRetryAttempt(lifecycle, createRetryRequest(2, "file:///current.mp4"));

  assert.equal(shouldReportRetryFailure(lifecycle, firstAttempt), false);
  assert.equal(shouldReportRetryFailure(lifecycle, secondAttempt), true);
});
