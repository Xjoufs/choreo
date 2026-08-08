import assert from "node:assert/strict";
import test from "node:test";

import {
  createRetryAttempt,
  createRetryRequest,
  getReadyToPlayState,
  getSourceLoadDecision,
  getVideoTrackChangeState,
  isRetryAttemptCurrent,
} from "../src/components/video/videoPlaybackState";

test("keeps a matching empty source load in error through readyToPlay", () => {
  assert.equal(getSourceLoadDecision("file:///current.mp4", "file:///stale.mp4", []), null);

  const emptyLoad = getSourceLoadDecision("file:///current.mp4", "file:///current.mp4", []);
  assert.deepEqual(emptyLoad, {
    metadata: { uri: "file:///current.mp4", hasVideoTracks: false },
    playbackState: { status: "error", message: "视频文件没有可播放的画面轨道。" },
  });
  assert.deepEqual(
    getReadyToPlayState("file:///current.mp4", emptyLoad?.metadata ?? null),
    { status: "error", message: "视频文件没有可播放的画面轨道。" },
  );
});

test("becomes ready only after matching metadata proves tracks or a later non-null track arrives", () => {
  const metadataOnly = getSourceLoadDecision("file:///current.mp4", "file:///current.mp4", []);
  assert.deepEqual(
    getVideoTrackChangeState("file:///current.mp4", metadataOnly?.metadata ?? null, {}),
    { status: "ready", hasVideoTrack: true },
  );

  const trackLoad = getSourceLoadDecision("file:///current.mp4", "file:///current.mp4", [{}]);
  assert.deepEqual(
    getReadyToPlayState("file:///current.mp4", trackLoad?.metadata ?? null),
    { status: "ready", hasVideoTrack: true },
  );
});

test("ignores an old retry rejection after a replacement source changes player generation", () => {
  const request = createRetryRequest(4, "file:///failed.mp4");
  const oldPlayer = {};
  const attempt = createRetryAttempt(request, oldPlayer, 7);

  assert.equal(isRetryAttemptCurrent(attempt, "file:///failed.mp4", oldPlayer, 7), true);
  assert.equal(isRetryAttemptCurrent(attempt, "file:///replacement.mp4", {}, 8), false);
});
