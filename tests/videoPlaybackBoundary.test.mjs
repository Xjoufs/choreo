import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkVideoPlaybackBoundary } from "../scripts/check-video-playback.mjs";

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
console.log("videoPlaybackBoundary.test.mjs: all tests passed");
