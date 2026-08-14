import assert from "node:assert/strict";
import test from "node:test";
import {
  createProjectVideoMediaPath,
  getSupportedProjectVideoExtension,
  isSafeProjectVideoMediaPath,
} from "../src/services/projectVideoReference";

test("creates an app-owned relative MP4 path", () => {
  assert.equal(
    createProjectVideoMediaPath(1786182896789),
    "choreostage-media/video-1786182896789.mp4",
  );
});

test("preserves supported iPhone video container extensions", () => {
  assert.equal(
    createProjectVideoMediaPath(1786182896789, "mov"),
    "choreostage-media/video-1786182896789.mov",
  );
  assert.equal(
    createProjectVideoMediaPath(1786182896789, "m4v"),
    "choreostage-media/video-1786182896789.m4v",
  );
  assert.equal(getSupportedProjectVideoExtension("IMG_8144.MOV"), "mov");
  assert.equal(getSupportedProjectVideoExtension("file:///clip.m4v?asset=1"), "m4v");
  assert.equal(getSupportedProjectVideoExtension("clip.avi"), null);
});

test("accepts only a relative path below the project media directory", () => {
  assert.equal(isSafeProjectVideoMediaPath("choreostage-media/video-a.mp4"), true);
  assert.equal(isSafeProjectVideoMediaPath("choreostage-media/video-a.mov"), true);
  assert.equal(isSafeProjectVideoMediaPath("choreostage-media/video-a.m4v"), true);
  assert.equal(isSafeProjectVideoMediaPath("choreostage-media/video-a.avi"), false);
  assert.equal(isSafeProjectVideoMediaPath("../video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("C:/video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("file:///video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("other/video-a.mp4"), false);
});
