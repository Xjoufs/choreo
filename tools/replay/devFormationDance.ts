/**
 * 把研究开发集（.tmp-tests/identity-port/fixtures/<asset>.json，逐帧检测 + 颜色描述子 + 录下的点名）先按 replay:identity --dev
 * 的方式认人（app 模式、录下的点名：runIdentity → buildIdentityPoseFrames → fillUnlabelledByElimination），
 * 再写成只含 autoAnalysis.frames 的 .dance，供 replayDance / formationTemplateReport 走切队形流程（2026-12-01，ITZY 第 0–2 步回归）。
 * 开发集没有手动标定（calibration = null，舞台坐标走地面透视估计），也没有关键点（脚点 = 框底中点）。
 *
 * 用法：node .tmp-tests/replay/tools/replay/devFormationDance.js <outDir> [asset,...]
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { prepareIdentityVideo, runIdentity, type AnchorClicks } from "../../src/cv/identity";
import { buildIdentityPoseFrames, fillUnlabelledByElimination } from "../../src/cv/identityFrames";
import { loadDevFixture } from "./identity/replayIdentity";

const DEV_ASSETS = ["case1", "case3", "studio-05", "studio-06", "studio-08", "studio-10"];

function main(): void {
  const [outDir, list] = process.argv.slice(2);
  if (!outDir) throw new Error("Usage: devFormationDance <outDir> [asset,...]");
  const assets = list ? list.split(",") : DEV_ASSETS;
  const repoRoot = process.cwd();
  fs.mkdirSync(outDir, { recursive: true });
  for (const asset of assets) {
    const { fixture, frames, detection, imageSize } = loadDevFixture(asset, repoRoot);
    const K: number = fixture.K;
    const hz: number = fixture.hz || 10;
    const mainVideo = prepareIdentityVideo(frames, imageSize, { hz, colourCues: false, tracking: "auto" });
    const colourVideo = prepareIdentityVideo(frames, imageSize, { hz });
    const result = runIdentity(mainVideo, K, fixture.clicks as AnchorClicks[], { colourFallback: colourVideo });
    const poseFrames = fillUnlabelledByElimination(buildIdentityPoseFrames(detection, result.labels, K, hz), K, hz)
      .map((frame) => ({ ...frame, imageSize: frame.imageSize ?? imageSize }));
    const dance = {
      calibration: null,
      autoAnalysis: {
        engine: "coreml",
        platform: "ios",
        model: "fixture-960",
        sampleFps: hz,
        expectedPeople: K,
        processedAt: new Date(0).toISOString(),
        applicationStatus: "preview",
        targetPoints: [],
        frames: poseFrames,
        segments: [],
        formations: [],
        formationTransitions: [],
      },
    };
    const outPath = path.join(outDir, `${asset}.dance`);
    fs.writeFileSync(outPath, JSON.stringify(dance), "utf8");
    console.log(`${asset}: ${K} 人, ${poseFrames.length} 帧, 点名 ${result.anchorFrameTimes.map((t) => t.toFixed(1)).join("/")} -> ${outPath}`);
  }
}

if (require.main === module) {
  main();
}
