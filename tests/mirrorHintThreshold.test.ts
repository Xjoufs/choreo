import assert from "node:assert/strict";
import test from "node:test";
import { suggestMirrorSide } from "../src/cv/mirrorExclusion";
import type { VideoDetectionResult } from "../src/types/videoDetection";

// 画面 1000×500；K 个人站在中间，edge 指定的帧再多一个贴边框（倒影）。
function film(K: number, frames: number, extra: (i: number) => Array<"left" | "right">): VideoDetectionResult {
  const box = (cx: number) => ({ bbox: { x1: cx - 20, y1: 100, x2: cx + 20, y2: 400 }, score: 0.9, footPoint: { x: cx, y: 400 }, hist: null, valid: null });
  return {
    source: "native", engine: "coreml", platform: "ios", model: "m", detectionFps: 10, durationSeconds: frames / 10,
    imageSize: { width: 1000, height: 500 },
    frames: Array.from({ length: frames }, (_, i) => ({
      timestamp: i / 10,
      detections: [
        ...Array.from({ length: K }, (_, k) => box(300 + (400 * k) / Math.max(1, K - 1))),
        ...extra(i).map((side) => box(side === "left" ? 60 : 940)),
      ],
    })),
  } as unknown as VideoDetectionResult;
}

test("镜墙倒影只在一成多的帧里露出（SHOOTING STAR 12%）：提示那一侧", () => {
  // 7 人，200 帧里 24 帧（12%）右缘多一个框，4 帧（2%）左缘多一个框
  const data = film(7, 200, (i) => (i < 24 ? ["right"] : i >= 190 && i < 194 ? ["left"] : []));
  assert.equal(suggestMirrorSide(data, 7), "right");
});

test("贴边多框太少（< 8% 帧）不提示；两侧都多、差不到 5% 不提示；框数不多于人数的帧不算", () => {
  // 6%：不够
  assert.equal(suggestMirrorSide(film(4, 200, (i) => (i < 12 ? ["left"] : [])), 4), null);
  // 两侧都常有多余框（50% / 47%）：像是场边另有人，不提示
  assert.equal(suggestMirrorSide(film(4, 200, (i) => [...(i < 100 ? ["left" as const] : []), ...(i >= 6 && i < 100 ? ["right" as const] : [])]), 4), null);
  // 每帧都有贴边框，但人数设成 5：框数 = 人数，不算多框
  assert.equal(suggestMirrorSide(film(4, 200, () => ["left"]), 5), null);
  // 正好 8%（16/200）且另一侧 0：提示
  assert.equal(suggestMirrorSide(film(4, 200, (i) => (i < 16 ? ["left"] : [])), 4), "left");
});
