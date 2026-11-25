import { normalizeNativePoseAnalysisResponse } from "../src/services/storedAnalysisNormalization";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const normalized = normalizeNativePoseAnalysisResponse(
  {
    platform: "ios",
    model: "legacy-pose",
    sampleFps: 1,
    frames: [
      {
        timestamp: 0,
        imageSize: { width: 100, height: 200 },
        persons: [
          {
            id: "pose-0",
            confidence: 0.8,
            bbox: { x: 10, y: 20, width: 30, height: 60 },
            footPoint: { x: 25, y: 80 },
            keypoints: [{ name: "left_ankle", x: 20, y: 80, confidence: 0.7 }],
          },
        ],
      },
    ],
  },
  "coreml",
);

assertEqual(normalized.engine, "coreml", "response records selected engine");
assertEqual(normalized.frames[0].persons[0].trackId, "pose-0", "string identity is preserved");
assertEqual(normalized.frames[0].persons[0].bbox.x1, 10, "legacy bbox x converts to x1");
assertEqual(normalized.frames[0].persons[0].bbox.y2, 80, "legacy bbox height converts to y2");
assertEqual(normalized.frames[0].persons[0].keypoints[0].score, 0.7, "keypoint confidence converts to score");
assertEqual(normalized.frames[0].needsReview, true, "legacy identity is reviewable");
assertEqual(normalized.frames[0].identityBreaks.length, 1, "legacy identity emits a break record");
