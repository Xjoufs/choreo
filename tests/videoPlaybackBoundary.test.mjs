import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkVideoPlaybackBoundary } from "../scripts/check-video-playback.mjs";

/** 2026-11-25：界面文字接上了翻译入口（tx("中文")）。看结构的断言仍按原来的写法匹配，所以先把 tx 包装去掉。 */
const untx = (source) => source
  .replace(/>\{tx\("([^"]*)"\)\}</g, ">$1<")
  .replace(/=\{tx\("([^"]*)"\)\}/g, '="$1"')
  .replace(/\btx\("([^"]*)"\)/g, '"$1"');
const playerSource = untx(readFileSync("src/components/video/VideoPlayer.tsx", "utf8"));
const panelSource = untx(readFileSync("src/components/VideoPanel.tsx", "utf8"));
const guidedSource = untx(readFileSync("src/screens/GuidedProjectEditor.tsx", "utf8"));
const videoStepSource = untx(readFileSync("src/components/workflow/VideoStep.tsx", "utf8"));
const formationScreenSource = untx(readFileSync("src/screens/FormationEditorScreen.tsx", "utf8"));
const storageSource = untx(readFileSync("src/services/projectVideoStorage.ts", "utf8"));
const homeSource = untx(readFileSync("app/index.tsx", "utf8"));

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
  assert.match(playerSource, /useEventListener\(player,\s*["']sourceLoad["'],\s*\(\{ videoSource, availableVideoTracks, duration \}\)/);
  assert.match(playerSource, /useEventListener\(player,\s*["']videoTrackChange["']/);
  assert.match(playerSource, /readyToPlay/);
  assert.match(playerSource, /error\?\.message/);
  assert.match(playerSource, /transitionPlaybackEvent/);
  assert.match(playerSource, /availableVideoTracks/);
  assert.match(playerSource, /onFirstFrameRender/);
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
  assert.equal(existsSync("src/screens/StudioEditor.tsx"), false);
  const relinkStart = guidedSource.indexOf("const relinkVideo");
  const relinkEnd = guidedSource.indexOf("const handleCalibrationPoint", relinkStart);
  const relink = guidedSource.slice(relinkStart, relinkEnd);
  assert.ok(relinkStart >= 0 && relinkEnd > relinkStart);
  assert.match(relink, /const result = await pickVideo\(\);/);
  const rejectedSelection = relink.slice(relink.indexOf('if (result.status !== "success")'), relink.indexOf("analysis.cancel()"));
  assert.match(rejectedSelection, /return;\s*\}/);
  assert.doesNotMatch(rejectedSelection, /choreoDispatch/);
  // 2026-11-28（设计稿 P-M7 / R-14 / R-20）：没选成时统一弹框（权限被拒带"去设置"），不再挂顶部红条。
  assert.match(rejectedSelection, /if \(result\.status !== "cancel"\) await showPickFailure\(result\);/);
  assert.doesNotMatch(relink.slice(0, relink.indexOf("if (result.status")), /choreoDispatch/);
  assert.match(videoStepSource, /hasVideoError \? "重新关联视频" : "选择视频"/);
  assert.match(videoStepSource, /onPress=\{onRelinkVideo\}/);
  // 视频参考（手机和竖着的 iPad 在编辑区上方，横屏 iPad 在左栏）都带着「返回项目重新关联」。
  assert.match(formationScreenSource, /const videoPanel = <VideoPanel variant="compact" fillHeight=\{[^}]*\} onRelinkVideo=\{returnToVideoRelink\}[^\n]*\/>;/);
  // 2026-11-22：横屏大屏时视频在左侧卡片里（sideVideo），其余排法仍是上面的视频条；同一个节点，只换样式。
  assert.match(formationScreenSource, /showVideo \? <View style=\{side \? styles\.sideVideo : styles\.video\}>\{videoPanel\}<\/View> : null/);
  assert.match(formationScreenSource, /router\.dismissTo\("\/editor"\)/);
});

test("legacy supported video is copied before it is restored and its media path persists", () => {
  assert.match(storageSource, /legacyFormat\?: string/);
  assert.match(storageSource, /getLegacyVideoExtension/);
  assert.match(storageSource, /await source\.copy\(destination\)/);
  assert.match(storageSource, /mediaPath/);
  assert.match(homeSource, /resolveProjectVideo\(\s*projectFile\.video\?\.mediaPath,\s*projectFile\.video\?\.uri,\s*projectFile\.video\?\.format,\s*\)/);
  assert.match(homeSource, /mediaPath: resolved\.mediaPath/);
});

console.log("videoPlaybackBoundary.test.mjs: all tests passed");
