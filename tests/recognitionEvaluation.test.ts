import {
  evaluateRecognitionSample,
  evaluateRecognitionSet,
} from "../src/utils/recognitionEvaluation";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertClose(
  actual: number | null,
  expected: number,
  message: string,
  epsilon = 0.001,
): void {
  if (actual === null || Math.abs(actual - expected) > epsilon) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const sample = evaluateRecognitionSample({
  sampleId: "video-a@12.5",
  videoId: "video-a",
  timestampSec: 12.5,
  maxMatchDistancePx: 30,
  expectedImagePoints: [
    { x: 100, y: 200 },
    { x: 300, y: 200 },
    { x: 500, y: 200 },
  ],
  aiImagePoints: [
    { x: 103, y: 204 },
    { x: 294, y: 208 },
  ],
  confirmedImagePoints: [
    { x: 101, y: 201 },
    { x: 300, y: 201 },
    { x: 498, y: 203 },
  ],
});

assertEqual(sample.expectedCount, 3, "expectedCount");
assertEqual(sample.predictedCount, 2, "predictedCount");
assertEqual(sample.matchedCount, 2, "matchedCount");
assertClose(sample.recall, 2 / 3, "recall");
assertClose(sample.averagePixelError, 7.5, "averagePixelError");
assertClose(sample.averageConfirmedPixelError, 2.01, "averageConfirmedPixelError", 0.01);

const set = evaluateRecognitionSet([
  {
    sampleId: "video-a@12.5",
    videoId: "video-a",
    timestampSec: 12.5,
    expectedImagePoints: [{ x: 0, y: 0 }],
    aiImagePoints: [{ x: 3, y: 4 }],
  },
  {
    sampleId: "video-b@3",
    videoId: "video-b",
    timestampSec: 3,
    expectedImagePoints: [{ x: 100, y: 100 }],
    aiImagePoints: [],
  },
]);

assertEqual(set.sampleCount, 2, "sampleCount");
assertClose(set.averageRecall, 0.5, "averageRecall");
assertClose(set.averagePixelError, 5, "set averagePixelError");
