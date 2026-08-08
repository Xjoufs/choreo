import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkVideoPlaybackBoundary } from "../scripts/check-video-playback.mjs";

const playerSource = readFileSync("src/components/video/VideoPlayer.tsx", "utf8");
const panelSource = readFileSync("src/components/VideoPanel.tsx", "utf8");

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "choreostage-playback-"));
  const videoRoot = join(root, "src", "components", "video");
  await mkdir(videoRoot, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ dependencies: { "expo-video": "~3.0.16" } }),
  );
  await writeFile(
    join(videoRoot, "VideoPlayer.tsx"),
    "import { VideoView, useVideoPlayer } from 'expo-video';\n",
  );
  return root;
}

async function run() {
  const cleanRoot = await createFixture();
  try {
    assert.deepEqual(await checkVideoPlaybackBoundary(cleanRoot), []);
  } finally {
    await rm(cleanRoot, { recursive: true, force: true });
  }

  const deprecatedRoot = await createFixture();
  try {
    await writeFile(
      join(deprecatedRoot, "package.json"),
      JSON.stringify({ dependencies: { "expo-av": "~16.0.8" } }),
    );
    assert.deepEqual(await checkVideoPlaybackBoundary(deprecatedRoot), [
      "Required playback dependency is missing: expo-video",
      "Retired playback dependency exists: expo-av",
    ]);
  } finally {
    await rm(deprecatedRoot, { recursive: true, force: true });
  }

  const splitRoot = await createFixture();
  try {
    await writeFile(
      join(splitRoot, "src", "components", "video", "NativeVideoPlayer.tsx"),
      "export default function NativeVideoPlayer() { return null; }\n",
    );
    assert.deepEqual(await checkVideoPlaybackBoundary(splitRoot), [
      "Retired platform player exists: src/components/video/NativeVideoPlayer.tsx",
    ]);
  } finally {
    await rm(splitRoot, { recursive: true, force: true });
  }
}

await run();

test("video player observes status and track events", () => {
  assert.match(playerSource, /useEventListener\(player,\s*["']statusChange["']/);
  assert.match(playerSource, /useEventListener\(player,\s*["']sourceLoad["']/);
  assert.match(playerSource, /useEventListener\(player,\s*["']videoTrackChange["']/);
  assert.match(playerSource, /readyToPlay/);
  assert.match(playerSource, /error\?\.message/);
  assert.match(playerSource, /player\.videoTrack/);
  assert.match(playerSource, /player\.videoTrack === null/);
});

test("video panel renders playback recovery that reloads the source", () => {
  assert.match(panelSource, /PLAYBACK_FAILED/);
  assert.match(panelSource, /重新关联视频/);
  assert.match(panelSource, /reloadToken/);
  assert.match(playerSource, /replaceAsync\(\{ uri \}\)/);
});

console.log("videoPlaybackBoundary.test.mjs: all tests passed");
