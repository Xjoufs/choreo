import {
  filterFramesToVideoDuration,
  getConfiguredNativePoseEngine,
  isMockNativePoseEnabled,
  runNativeAutoFormationAnalysis,
} from "../src/native/ChoreoPose";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function frame(
  timestamp: number,
  points: Array<[number, number]>,
): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1000, height: 1000 },
    persons: points.map(([x, y], index) => ({
      trackId: `track-${index + 1}`,
      trackingState: "tracked",
      identityConfidence: 0.9,
      confidence: 0.9,
      footPoint: { x: x * 1000, y: y * 1000 },
      bbox: {
        x1: x * 1000 - 20,
        y1: y * 1000 - 120,
        x2: x * 1000 + 20,
        y2: y * 1000,
      },
      keypoints: [],
      needsReview: false,
    })),
    identityBreaks: [],
    needsReview: false,
  };
}

(async () => {
  const previousEngine = process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE;
  const previousMockForEngine = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  delete process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE;
  delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  let missingEngineMessage = "";
  try {
    getConfiguredNativePoseEngine();
  } catch (error) {
    missingEngineMessage = error instanceof Error ? error.message : String(error);
  }
  assertEqual(missingEngineMessage.includes("EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE"), true, "real native flow requires explicit engine configuration");
  process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE = "vision-2d";
  assertEqual(getConfiguredNativePoseEngine(), "vision-2d", "configured Vision engine is preserved");
  if (previousEngine === undefined) delete process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE;
  else process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE = previousEngine;
  if (previousMockForEngine === undefined) delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  else process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = previousMockForEngine;

  const success = await runNativeAutoFormationAnalysis(
    {
      uri: "file:///video.mov",
      engine: "mediapipe",
      expectedPeople: 2,
      sampleFps: 1,
      maxFormations: 16,
      minStableSeconds: 1,
    },
    {
      nativeModule: {
        analyzeVideo: async () => ({
          platform: "ios",
          model: "mock-native-pose",
          sampleFps: 1,
          diagnostics: {
            source: "native",
            inputUri: "file:///video.mov",
            durationSeconds: 2,
            attemptedFrameCount: 2,
            decodedFrameCount: 2,
            frameExtractionFailureCount: 0,
            imageSize: { width: 1000, height: 1000 },
            frameExtractionFailures: [],
          },
          frames: [
            { ...frame(0, [[0.25, 0.8], [0.75, 0.8]]), detectionCount: 2 },
            { ...frame(1, [[0.25, 0.8], [0.75, 0.8]]), detectionCount: 2 },
          ],
        }),
      },
      calibration: null,
    },
  );

  assertEqual(success.platform, "ios", "native run platform");
  assertEqual(success.model, "mock-native-pose", "native run model");
  assertEqual(success.formations.length, 1, "native run creates formation");
  assertEqual(success.formationMarkers.length, 1, "native run creates marker");
  const diagnosticRun = success as typeof success & {
    nativeDiagnostics?: { source?: string; decodedFrameCount?: number };
  };
  assertEqual(
    diagnosticRun.nativeDiagnostics?.source,
    "native",
    "native diagnostics survive the analysis boundary",
  );
  assertEqual(
    diagnosticRun.nativeDiagnostics?.decodedFrameCount,
    2,
    "native decoded frame count survives the analysis boundary",
  );
  const diagnosticFrame = success.frames[0] as NativePoseFrameDetection & {
    detectionCount?: number;
  };
  assertEqual(
    diagnosticFrame.detectionCount,
    2,
    "raw detector count survives separately from tracked persons",
  );

  const boundedFrames = filterFramesToVideoDuration(
    [frame(0, [[0.5, 0.8]]), frame(36, [[0.5, 0.8]]), frame(38, [[0.5, 0.8]])],
    36,
    1,
  );
  assertEqual(boundedFrames.length, 2, "frames later than one sample interval are removed");

  const boundedRun = await runNativeAutoFormationAnalysis(
    {
      uri: "file:///video.mov",
      engine: "mediapipe",
      expectedPeople: 1,
      sampleFps: 1,
      maxFormations: 16,
      minStableSeconds: 1,
    },
    {
      nativeModule: {
        analyzeVideo: async () => ({
          platform: "ios",
          model: "bounded-native-pose",
          sampleFps: 1,
          frames: [frame(0, [[0.5, 0.8]]), frame(36, [[0.5, 0.8]]), frame(42, [[0.5, 0.8]])],
        }),
      },
      calibration: null,
      videoDuration: 36,
    },
  );
  assertEqual(
    boundedRun.frames.every((item) => item.timestamp <= 37),
    true,
    "analysis cannot retain frames beyond the video boundary",
  );

  let allDecodeFailuresMessage = "";
  try {
    await runNativeAutoFormationAnalysis(
      {
        uri: "file:///video.mov",
        engine: "mediapipe",
        expectedPeople: 1,
        sampleFps: 1,
        maxFormations: 16,
        minStableSeconds: 1,
      },
      {
        nativeModule: {
          analyzeVideo: async () => ({
            diagnostics: {
              source: "native",
              inputUri: "file:///video.mov",
              durationSeconds: 30,
              attemptedFrameCount: 30,
              decodedFrameCount: 0,
              frameExtractionFailureCount: 30,
              imageSize: { width: 0, height: 0 },
              frameExtractionFailures: [],
            },
            frames: [],
          }),
        },
        calibration: null,
      },
    );
  } catch (error) {
    allDecodeFailuresMessage = error instanceof Error ? error.message : String(error);
  }
  assertEqual(
    allDecodeFailuresMessage.includes("no valid frames"),
    true,
    "all decode failures reject the native response",
  );
  assertEqual(
    allDecodeFailuresMessage.includes("attempted=30, decoded=0, failures=30"),
    true,
    "all decode failures report extraction counts",
  );

  let durationFilteredMessage = "";
  try {
    await runNativeAutoFormationAnalysis(
      {
        uri: "file:///video.mov",
        engine: "mediapipe",
        expectedPeople: 1,
        sampleFps: 1,
        maxFormations: 16,
        minStableSeconds: 1,
      },
      {
        nativeModule: {
          analyzeVideo: async () => ({
            sampleFps: 1,
            frames: [frame(3, [[0.5, 0.8]])],
          }),
        },
        calibration: null,
        videoDuration: 1,
      },
    );
  } catch (error) {
    durationFilteredMessage = error instanceof Error ? error.message : String(error);
  }
  assertEqual(
    durationFilteredMessage.includes("no valid frames"),
    true,
    "duration filtering cannot leave an empty analysis run",
  );

  let invalidTimestampMessage = "";
  try {
    await runNativeAutoFormationAnalysis(
      {
        uri: "file:///video.mov",
        engine: "mediapipe",
        expectedPeople: 1,
        sampleFps: 1,
        maxFormations: 16,
        minStableSeconds: 1,
      },
      {
        nativeModule: {
          analyzeVideo: async () => ({
            diagnostics: {
              source: "native",
              inputUri: "file:///video.mov",
              durationSeconds: 1,
              attemptedFrameCount: 2,
              decodedFrameCount: 2,
              frameExtractionFailureCount: 0,
              imageSize: { width: 1000, height: 1000 },
              frameExtractionFailures: [],
            },
            frames: [frame(Number.NaN, [[0.5, 0.8]]), frame(-1, [[0.5, 0.8]])],
          }),
        },
        calibration: null,
      },
    );
  } catch (error) {
    invalidTimestampMessage = error instanceof Error ? error.message : String(error);
  }
  assertEqual(
    invalidTimestampMessage.includes("attempted=2, decoded=2, failures=0"),
    true,
    "invalid timestamps report available extraction counts",
  );

  const zeroPersonRun = await runNativeAutoFormationAnalysis(
    {
      uri: "file:///video.mov",
      engine: "mediapipe",
      expectedPeople: 1,
      sampleFps: 1,
      maxFormations: 16,
      minStableSeconds: 1,
    },
    {
      nativeModule: {
        analyzeVideo: async () => ({ frames: [frame(0, [])] }),
      },
      calibration: null,
    },
  );
  assertEqual(zeroPersonRun.frames.length, 1, "valid frames with zero persons continue");

  const partialExtractionRun = await runNativeAutoFormationAnalysis(
    {
      uri: "file:///video.mov",
      engine: "mediapipe",
      expectedPeople: 1,
      sampleFps: 1,
      maxFormations: 16,
      minStableSeconds: 1,
    },
    {
      nativeModule: {
        analyzeVideo: async () => ({
          diagnostics: {
            source: "native",
            inputUri: "file:///video.mov",
            durationSeconds: 30,
            attemptedFrameCount: 30,
            decodedFrameCount: 1,
            frameExtractionFailureCount: 29,
            imageSize: { width: 1000, height: 1000 },
            frameExtractionFailures: [{ requestedTimestamp: 1, message: "decode failed" }],
          },
          frames: [frame(0, [[0.5, 0.8]])],
        }),
      },
      calibration: null,
    },
  );
  assertEqual(
    partialExtractionRun.nativeDiagnostics?.frameExtractionFailureCount,
    29,
    "partial extraction success retains diagnostics",
  );
  assertEqual(
    partialExtractionRun.nativeDiagnostics?.attemptedFrameCount,
    30,
    "partial extraction success retains attempted frame count",
  );
  assertEqual(
    partialExtractionRun.nativeDiagnostics?.decodedFrameCount,
    1,
    "partial extraction success retains decoded frame count",
  );

  let unsupportedCountMessage = "";
  try {
    await runNativeAutoFormationAnalysis(
      {
        uri: "file:///video.mov",
        engine: "mediapipe",
        expectedPeople: 9,
        sampleFps: 1,
        maxFormations: 16,
        minStableSeconds: 1,
      },
      { nativeModule: { analyzeVideo: async () => ({}) }, calibration: null },
    );
  } catch (error) {
    unsupportedCountMessage = error instanceof Error ? error.message : String(error);
  }
  assertEqual(unsupportedCountMessage.includes("1 to 8"), true, "native dancer count rejects values above eight");

  let unavailableMessage = "";
  try {
    await runNativeAutoFormationAnalysis(
      {
        uri: "file:///video.mov",
        engine: "mediapipe",
        expectedPeople: 2,
        sampleFps: 1,
        maxFormations: 16,
        minStableSeconds: 1,
      },
      {
        nativeModule: null,
        calibration: null,
      },
    );
  } catch (error) {
    unavailableMessage = error instanceof Error ? error.message : String(error);
  }

  assertEqual(
    unavailableMessage.includes("iOS development build"),
    true,
    "unavailable native module gives iOS development build hint",
  );

  const previousMockFlag = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  assertEqual(isMockNativePoseEnabled(), false, "mock native pose defaults off");
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = "1";
  assertEqual(isMockNativePoseEnabled(), true, "mock native pose accepts 1");
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = "true";
  assertEqual(isMockNativePoseEnabled(), true, "mock native pose accepts true");
  try {
    const mockFallback = await runNativeAutoFormationAnalysis(
      {
        uri: "file:///video.mov",
        engine: "mediapipe",
        expectedPeople: 3,
        sampleFps: 1,
        maxFormations: 16,
        minStableSeconds: 1,
      },
      {
        nativeModule: null,
        calibration: null,
      },
    );

    assertEqual(mockFallback.platform, "ios", "mock fallback platform");
    assertEqual(mockFallback.model, "mock-ios-mediapipe", "mock fallback model");
    assertEqual(mockFallback.expectedPeople, 3, "mock fallback preserves expected people");
    assertEqual(mockFallback.formations.length, 2, "mock fallback creates fixed formations");
    assertEqual(mockFallback.formationTransitions.length, 1, "mock fallback creates transition interval");
  } finally {
    if (previousMockFlag === undefined) {
      delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
    } else {
      process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = previousMockFlag;
    }
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
