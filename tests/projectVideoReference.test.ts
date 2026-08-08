import assert from "node:assert/strict";
import test from "node:test";
import {
  createProjectVideoMediaPath,
  isSafeProjectVideoMediaPath,
} from "../src/services/projectVideoReference";

test("creates an app-owned relative MP4 path", () => {
  assert.equal(
    createProjectVideoMediaPath(1786182896789),
    "choreostage-media/video-1786182896789.mp4",
  );
});

test("accepts only a relative path below the project media directory", () => {
  assert.equal(isSafeProjectVideoMediaPath("choreostage-media/video-a.mp4"), true);
  assert.equal(isSafeProjectVideoMediaPath("../video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("C:/video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("file:///video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("other/video-a.mp4"), false);
});
