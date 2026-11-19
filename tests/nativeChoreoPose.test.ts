import {
  getConfiguredNativePoseEngine,
  isMockNativePoseEnabled,
} from "../src/native/ChoreoPose";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const previousEngine = process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE;
const previousMock = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
try {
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
  process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE = "coreml";
  assertEqual(getConfiguredNativePoseEngine(), "coreml", "configured Core ML engine is preserved");

  delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  assertEqual(isMockNativePoseEnabled(), false, "mock native pose defaults off");
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = "1";
  assertEqual(isMockNativePoseEnabled(), true, "mock native pose accepts 1");
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = "true";
  assertEqual(isMockNativePoseEnabled(), true, "mock native pose accepts true");
} finally {
  if (previousEngine === undefined) delete process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE;
  else process.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE = previousEngine;
  if (previousMock === undefined) delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  else process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = previousMock;
}
