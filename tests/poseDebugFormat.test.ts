import { formatPoseDebugLine, poseDebugFilePath } from "../src/native/poseDebugFormat";

declare const require: (name: string) => {
  test: (name: string, fn: () => void) => void;
  ok: (value: unknown, message?: string) => void;
  strictEqual: (a: unknown, b: unknown, message?: string) => void;
};
const { test } = require("node:test");
const assert = require("node:assert/strict");

test("empty snapshot shows waiting hint", () => {
  assert.ok(formatPoseDebugLine(null).includes("还没有分析记录"));
  assert.ok(formatPoseDebugLine({}).includes("还没有分析记录"));
});

test("loaded model and last frame render shape, timing, people and raw rows", () => {
  const line = formatPoseDebugLine({
    device: { machine: "iPhone16,1" },
    model: { status: "loaded", summary: "960x960 -> 1,300,57", weightBytes: 20923152, loadMilliseconds: 812.4 },
    forwardStats: { count: 3, meanMilliseconds: 90.12 },
    expectedFrameCount: 45,
    lastFrame: {
      frameIndex: 3, forwardMilliseconds: 85.31, outputShape: "1,300,57",
      personCount: 2, personThreshold: 0.1, personScoreMin: 0.4123, personScoreMax: 0.9211, rawCandidateCount: 37,
      firstRows: [[1, 2, 3, 4, 0.92, 0, 10, 11, 0.9, 12, 13, 0.8, 14, 15, 0.7]],
    },
    filePath: "file:///docs/debug-pose.json",
  });
  for (const part of ["帧 3/45", "iPhone16,1", "960x960 -> 1,300,57", "20923152 B", "85.3ms", "人数 2", "0.412–0.921", "候选 37",
    "r0 [1.000 2.000 3.000 4.000 0.920 0.000 | 10.000 11.000 0.900 | 12.000 13.000 0.800 | 14.000 15.000 0.700]"]) {
    assert.ok(line.includes(part), `missing ${part} in ${line}`);
  }
});

test("model failure shows the full error", () => {
  const line = formatPoseDebugLine({
    model: { status: "failed", error: "pose-960.mlmodelc is missing", errorDomain: "ChoreoPose", errorCode: 1, errorDetail: "modelMissing" },
  });
  assert.ok(line.includes("模型加载失败：pose-960.mlmodelc is missing"));
  assert.ok(line.includes("modelMissing"));
});

test("no detections shows 无 for score range; file path is extracted", () => {
  const snapshot = {
    model: { status: "loaded", summary: "960x960 -> 1,300,57" },
    lastFrame: { frameIndex: 1, personCount: 0, personScoreMin: null, personScoreMax: null, firstRows: [] },
    filePath: "file:///docs/debug-pose.json",
  };
  assert.ok(formatPoseDebugLine(snapshot).includes("分数 无"));
  assert.ok(formatPoseDebugLine({ ...snapshot, expectedFrameCount: 10, finished: "ok" }).includes("帧 1/10 完成"));
  assert.strictEqual(poseDebugFilePath(snapshot), "file:///docs/debug-pose.json");
  assert.strictEqual(poseDebugFilePath({}), null);
});
