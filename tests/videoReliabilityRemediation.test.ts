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

// 2026-12-24 盲审第三轮 2.6：播完再点「一起播放」，播放器会先报一次「加载中」再报「可以播了」，
// 但同一段视频不会再来第二次「第一帧」。以前「加载中」把出过画面这件事清掉，「正在加载视频...」就一直挂着。
const shownState = (uri: string) => {
  let state = createPlaybackEventState(uri);
  state = transitionPlaybackEvent(state, { type: "sourceLoad", videoSource: uri, availableVideoTracks: [{}], duration: 48 }).state;
  state = transitionPlaybackEvent(state, { type: "readyToPlay" }).state;
  return transitionPlaybackEvent(state, { type: "firstFrameRender" }).state;
};

test("a video that already showed a frame is ready again once a re-buffer ends", () => {
  let state = shownState("file:///current.mp4");

  let transition = transitionPlaybackEvent(state, { type: "loading" });
  state = transition.state;
  assert.equal(transition.playbackState, null, "the picture is still there: a re-buffer is not announced as loading the video");

  transition = transitionPlaybackEvent(state, { type: "readyToPlay" });
  assert.deepEqual(transition.playbackState, { status: "ready", hasVideoTrack: true });
  assert.equal(transition.state.loadingAfterFrame, false);
});

test("replaying from the end twice never leaves the video stuck on loading", () => {
  let state = shownState("file:///current.mp4");
  for (let round = 0; round < 2; round += 1) {
    state = transitionPlaybackEvent(state, { type: "loading" }).state;
    const transition = transitionPlaybackEvent(state, { type: "readyToPlay" });
    state = transition.state;
    assert.equal(transition.playbackState?.status, "ready", `round ${round + 1}`);
  }
});

test("a real reload after a shown frame still waits for the new first frame", () => {
  const uri = "file:///current.mp4";
  let state = shownState(uri);

  // 重试：播放器重新载入同一个文件，「加载中」之后先来的是 sourceLoad。
  state = transitionPlaybackEvent(state, { type: "loading" }).state;
  let transition = transitionPlaybackEvent(state, { type: "sourceLoad", videoSource: uri, availableVideoTracks: [{}], duration: 48 });
  state = transition.state;
  assert.equal(transition.playbackState?.status, "loading");

  transition = transitionPlaybackEvent(state, { type: "readyToPlay" });
  state = transition.state;
  assert.equal(transition.playbackState?.status, "loading", "the old picture does not count for the reloaded file");

  transition = transitionPlaybackEvent(state, { type: "firstFrameRender" });
  assert.deepEqual(transition.playbackState, { status: "ready", hasVideoTrack: true });
});

test("a reload that turns out to have no picture track is still reported", () => {
  const uri = "file:///current.mp4";
  let state = shownState(uri);
  state = transitionPlaybackEvent(state, { type: "loading" }).state;
  const transition = transitionPlaybackEvent(state, { type: "sourceLoad", videoSource: uri, availableVideoTracks: [] });
  assert.equal(transition.playbackState?.status, "error");
});

test("the very first loading event is still announced", () => {
  const transition = transitionPlaybackEvent(createPlaybackEventState("file:///current.mp4"), { type: "loading" });
  assert.deepEqual(transition.playbackState, { status: "loading" });
  assert.equal(transition.state.loadingAfterFrame, false);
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
