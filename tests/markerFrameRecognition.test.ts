import {
  runDockerRecognitionForMarkerFrame,
} from "../src/cv/markerFrameRecognition";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

async function main(): Promise<void> {
  const success = await runDockerRecognitionForMarkerFrame({
    videoUri: "memory://video",
    time: 12,
    expectedPeople: 2,
    calibration: null,
    extractFrameFn: async () => ({
      imageBase64: "abc",
      width: 1000,
      height: 500,
    }),
    recognizeFn: async () => ({
      engine: "docker-yolo-pose",
      model: "test-pose",
      latencyMs: 12,
      image: { width: 1000, height: 500 },
      persons: [
        { id: 1, score: 0.9, footPoint: { x: 100, y: 400 } },
        { id: 2, score: 0.8, bbox: { x1: 300, y1: 100, x2: 380, y2: 420 } },
      ],
    }),
  });

  assertEqual(success.status, "success", "success status");
  if (success.status !== "success") throw new Error("expected success");
  assertEqual(success.candidates.length, 2, "candidate count");
  assertEqual(success.summary.rawDetected, 2, "raw detected");
  assertEqual(success.summary.acceptedCount, 2, "accepted count");

  const failure = await runDockerRecognitionForMarkerFrame({
    videoUri: "memory://video",
    time: 12,
    expectedPeople: 2,
    calibration: null,
    extractFrameFn: async () => {
      throw new Error("frame failed");
    },
    recognizeFn: async () => {
      throw new Error("should not call recognize");
    },
  });

  assertEqual(failure.status, "error", "failure status");
  if (failure.status !== "error") throw new Error("expected error");
  assertEqual(failure.error, "frame failed", "failure message");
}

void main();
