import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkVideoPlaybackBoundary } from "../scripts/check-video-playback.mjs";

const playerSource = readFileSync("src/components/video/VideoPlayer.tsx", "utf8");
const panelSource = readFileSync("src/components/VideoPanel.tsx", "utf8");
const studioSource = readFileSync("src/screens/StudioEditor.tsx", "utf8");
const projectActionsSource = readFileSync("src/hooks/useProjectFileActions.ts", "utf8");
const storageSource = readFileSync("src/services/projectVideoStorage.ts", "utf8");
const homeSource = readFileSync("app/index.tsx", "utf8");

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

test("video player accepts only matching source metadata", () => {
  assert.match(playerSource, /useEventListener\(player,\s*["']statusChange["']/);
  assert.match(playerSource, /useEventListener\(player,\s*["']sourceLoad["'],\s*\(\{ videoSource, availableVideoTracks \}\)/);
  assert.match(playerSource, /useEventListener\(player,\s*["']videoTrackChange["']/);
  assert.match(playerSource, /readyToPlay/);
  assert.match(playerSource, /error\?\.message/);
  assert.match(playerSource, /transitionPlaybackEvent/);
  assert.match(playerSource, /availableVideoTracks/);
  assert.doesNotMatch(playerSource, /readyToPlay[\s\S]{0,180}player\.videoTrack === null/);
});

test("video player handles each URI-bound retry once", () => {
  assert.match(playerSource, /consumeRetryRequest/);
  assert.match(panelSource, /createRetryRequest/);
  assert.match(playerSource, /reloadRequest/);
});

test("video panel keys the player by URI and retry cleanup runs in a layout effect", () => {
  assert.match(panelSource, /const videoPlayerKey = videoInfo\?\.uri \?\? "no-video";/);
  assert.match(panelSource, /<VideoPlayer\s+key=\{videoPlayerKey\}/);
  assert.match(playerSource, /import \{ useEffect, useLayoutEffect, useMemo, useRef \} from "react";/);
  assert.match(
    playerSource,
    /useLayoutEffect\(\(\) => \{[\s\S]*?return \(\) => \{[\s\S]*?markRetryLifecycleUnmounted/,
  );
});

test("video panel renders playback recovery that reloads the source", () => {
  assert.match(panelSource, /PLAYBACK_FAILED/);
  assert.match(panelSource, /重新关联视频/);
  assert.match(panelSource, /reloadRequest/);
  assert.match(playerSource, /replaceAsync\(\{ uri \}\)/);
});

test("missing video recovery is reachable in both editor layouts", () => {
  const missingMessage = "项目视频不可用，请重新关联视频。";
  assert.equal((studioSource.match(new RegExp(missingMessage, "g")) ?? []).length, 2);
  assert.match(studioSource, /const handleInitialPickVideo/);
  assert.match(studioSource, /const handleRelinkVideo/);
  const relinkHandler = studioSource.match(/const handleRelinkVideo = async \(\) => \{([\s\S]*?)\n  \};/);
  assert.ok(relinkHandler);
  assert.doesNotMatch(relinkHandler[1], /runAutoAnalysisForVideo/);
  const beforeRelinkSuccess = relinkHandler[1].split('if (result.status === "success")')[0];
  assert.doesNotMatch(beforeRelinkSuccess, /choreoDispatch/);
  assert.equal((studioSource.match(/onRelinkVideo=\{handleRelinkVideo\}/g) ?? []).length, 2);
  assert.match(projectActionsSource, /videoStatus: projectFile\.video\?\.requiresRelink \? "error" : "none"/);
});

test("legacy MP4 is copied before it is restored and its media path persists", () => {
  assert.match(storageSource, /legacyFormat\?: string/);
  assert.match(storageSource, /isLegacyMp4Compatible/);
  assert.match(storageSource, /source\.copy\(destination\)/);
  assert.match(storageSource, /mediaPath/);
  assert.match(homeSource, /resolveProjectVideo\(\s*projectFile\.video\?\.mediaPath,\s*projectFile\.video\?\.uri,\s*projectFile\.video\?\.format,\s*\)/);
  assert.match(homeSource, /mediaPath: resolved\.mediaPath/);
});

console.log("videoPlaybackBoundary.test.mjs: all tests passed");
