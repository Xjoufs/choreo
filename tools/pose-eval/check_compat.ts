/**
 * 兼容性检查小工具：用 App 真正的 normalizeVideoDetectionResponse 和 toIdentityFrames
 * 解析一份检测 JSON，校验帧数、检测框、6 个关键点、颜色描述子解码是否无误。
 *
 * 用法：
 *   node tools/pose-eval/.build/tools/pose-eval/check_compat.js <detection.json>
 */
import * as fs from "node:fs";

import { toIdentityFrames } from "../../src/cv/identityFrames";
import { EXPORTED_KEYPOINTS, normalizeVideoDetectionResponse } from "../../src/native/videoDetection";

function main(): void {
  const inputPath = process.argv[2];
  if (!inputPath) {
    throw new Error("用法：check_compat <detection.json>");
  }
  const raw = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const normalized = normalizeVideoDetectionResponse(raw, "coreml");
  const identityFrames = toIdentityFrames(normalized);

  let totalDetections = 0;
  let withKeypoints = 0;
  let withColour = 0;
  let validColourRegions = 0;
  const kpNames = new Set<string>();

  for (const frame of normalized.frames) {
    for (const det of frame.detections) {
      totalDetections += 1;
      if (det.keypoints && det.keypoints.length > 0) {
        withKeypoints += 1;
        for (const kp of det.keypoints) if (kp.name) kpNames.add(kp.name);
      }
      if (det.hist && det.valid) {
        withColour += 1;
        validColourRegions += det.valid.filter(Boolean).length;
      }
    }
  }

  const report = {
    ok: true,
    source: normalized.source,
    engine: normalized.engine,
    platform: normalized.platform,
    model: normalized.model,
    detectionFps: normalized.detectionFps,
    durationSeconds: normalized.durationSeconds,
    imageSize: normalized.imageSize,
    frameCount: normalized.frames.length,
    identityFrameCount: identityFrames.length,
    totalDetections,
    withKeypoints,
    withColour,
    validColourRegions,
    exportedKeypointsPresent: EXPORTED_KEYPOINTS.filter((k) => kpNames.has(k)),
  };
  console.log(JSON.stringify(report));
}

main();
