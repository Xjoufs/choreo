import {
  evaluateRecognitionRunRecords,
  type EvalConfig,
  type RecognitionRunRecord,
} from "../src/cv/recognitionEvaluation";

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

const config: EvalConfig = {
  videos: [
    {
      name: "test-a",
      path: "assets/test-videos/test-a.mp4",
      frames: [
        {
          time: 13,
          expectedPeople: 3,
          annotations: [
            { id: 1, x: 0.1, y: 0.8 },
            { id: 2, x: 0.3, y: 0.8 },
            { id: 3, x: 0.5, y: 0.8 },
          ],
        },
        {
          time: 21,
          expectedPeople: 2,
          annotations: [
            { id: 1, x: 0.2, y: 0.7 },
            { id: 2, x: 0.4, y: 0.7 },
          ],
        },
      ],
    },
  ],
};

const records: RecognitionRunRecord[] = [
  {
    videoName: "test-a",
    time: 13,
    rawDetected: 4,
    accepted: 3,
    degraded: 1,
    rejected: [{ reason: "duplicate_stage_point", count: 1 }],
    manualAdjusted: true,
    aiImagePoints: [
      { x: 0.1, y: 0.8 },
      { x: 0.3, y: 0.8 },
      { x: 0.5, y: 0.8 },
    ],
    confirmedImagePoints: [
      { x: 0.101, y: 0.799 },
      { x: 0.3, y: 0.8 },
      { x: 0.498, y: 0.802 },
    ],
  },
];

const report = evaluateRecognitionRunRecords(config, records, {
  videoWidth: 1000,
  videoHeight: 1000,
  maxMatchDistancePx: 30,
});

assertEqual(report.summary.totalFrames, 2, "total frames");
assertEqual(report.summary.evaluatedFrames, 1, "evaluated frames");
assertEqual(report.summary.missingFrames, 1, "missing frames");
assertEqual(report.summary.rawDetected, 4, "rawDetected");
assertEqual(report.summary.accepted, 3, "accepted");
assertEqual(report.summary.degraded, 1, "degraded");
assertEqual(report.summary.rejected, 1, "rejected");
assertEqual(report.summary.manualAdjusted, 1, "manualAdjusted");
assertClose(report.summary.averageRecall, 1, "averageRecall");
assertClose(report.summary.averagePrecision, 1, "averagePrecision");

assertEqual(report.frames[0].status, "evaluated", "first frame status");
assertEqual(report.frames[0].rawDetected, 4, "first frame rawDetected");
assertEqual(report.frames[0].manualAdjusted, true, "first frame manualAdjusted");
assertEqual(report.frames[1].status, "missing_run", "second frame status");
assertEqual(report.frames[1].failureReason, "missing_run", "second frame failure");
