import {
  normalizeNativePoseAnalysisResponse,
  runNativePoseEngineComparison,
} from "../src/native/ChoreoPose";
import type {
  NativePoseAnalysisRequest,
  NativePoseAnalysisResponse,
  NativePoseEngine,
} from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const normalized = normalizeNativePoseAnalysisResponse(
  {
    platform: "ios",
    model: "legacy-mediapipe",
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
  "mediapipe",
);

assertEqual(normalized.engine, "mediapipe", "response records selected engine");
assertEqual(normalized.frames[0].persons[0].trackId, "pose-0", "string identity is preserved");
assertEqual(normalized.frames[0].persons[0].bbox.x1, 10, "legacy bbox x converts to x1");
assertEqual(normalized.frames[0].persons[0].bbox.y2, 80, "legacy bbox height converts to y2");
assertEqual(normalized.frames[0].persons[0].keypoints[0].score, 0.7, "keypoint confidence converts to score");
assertEqual(normalized.frames[0].needsReview, true, "legacy identity is reviewable");
assertEqual(normalized.frames[0].identityBreaks.length, 1, "legacy identity emits a break record");

(async () => {
  const calls: NativePoseEngine[] = [];
  const module = {
    analyzeVideo: async (request: NativePoseAnalysisRequest): Promise<NativePoseAnalysisResponse> => {
      calls.push(request.engine);
      return {
        engine: request.engine,
        platform: "ios",
        model: request.engine,
        sampleFps: request.sampleFps,
        frames: [],
      };
    },
  };

  const comparison = await runNativePoseEngineComparison(
    {
      uri: "file:///video.mov",
      expectedPeople: 2,
      sampleFps: 1,
      maxFormations: 16,
      minStableSeconds: 1,
    },
    { nativeModule: module },
  );

  assertEqual(calls.join(","), "vision-2d,mediapipe", "comparison invokes both engines explicitly");
  assertEqual(comparison[0].engine, "vision-2d", "Vision result stays labeled");
  assertEqual(comparison[1].engine, "mediapipe", "MediaPipe result stays labeled");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
