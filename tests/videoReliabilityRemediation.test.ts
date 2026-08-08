import assert from "node:assert/strict";
import test from "node:test";

import {
  consumeRetryRequest,
  createRetryRequest,
  getSourceLoadPlaybackState,
} from "../src/components/video/videoPlaybackState";

test("ignores stale source loads and trusts matching available tracks", () => {
  assert.equal(getSourceLoadPlaybackState("file:///current.mp4", "file:///stale.mp4", []), null);
  assert.deepEqual(
    getSourceLoadPlaybackState("file:///current.mp4", "file:///current.mp4", []),
    { status: "error", message: "视频文件没有可播放的画面轨道。" },
  );
  assert.deepEqual(
    getSourceLoadPlaybackState("file:///current.mp4", "file:///current.mp4", [{}]),
    { status: "ready", hasVideoTrack: true },
  );
});

test("consumes a retry request once and never replays it for a different URI", () => {
  const request = createRetryRequest(3, "file:///failed.mp4");
  assert.equal(consumeRetryRequest(request, "file:///failed.mp4", 0), true);
  assert.equal(consumeRetryRequest(request, "file:///failed.mp4", 3), false);
  assert.equal(consumeRetryRequest(request, "file:///replacement.mp4", 0), false);
});
