import {
  __setTestModule,
  deleteJob,
  exportVideo,
} from "../src/native/ChoreoVideoFocus";
import type {
  FocusExportRequest,
  FocusReviewInterval,
} from "../src/features/videoFocus/types";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

async function rejects(
  operation: () => Promise<unknown>,
  pattern: RegExp,
  message: string,
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof Error && pattern.test(error.message)) {
      return;
    }
    throw new Error(`${message}: unexpected error ${String(error)}`);
  }
  throw new Error(`${message}: expected rejection`);
}

const request: FocusExportRequest = {
  jobId: "focus-1",
  uri: "file:///dance.mov",
  analysisUri: "file:///jobs/focus-1/analysis.json",
  aspectRatio: "9:16",
  maxLongEdge: 2560,
  anonymization: "mosaic",
  preserveAudio: true,
};

const unresolvedReviews: FocusReviewInterval[] = [{
  id: "review-1",
  startMs: 1000,
  endMs: 2000,
  reason: "target_lost",
  resolved: false,
  mandatory: true,
}];

function nativeModule(overrides: Record<string, unknown> = {}): any {
  return {
    getCapabilities: async () => ({}),
    analyzeVideo: async () => ({}),
    applyTargetCorrection: async () => ({}),
    cancelJob: async () => {},
    renderPreviewFrame: async () => ({}),
    exportVideo: async () => ({
      uri: "file:///jobs/focus-1/focus-1.mp4",
      width: 1440,
      height: 2560,
      durationMs: 10_000,
    }),
    deleteJob: async () => {},
    ...overrides,
  };
}

(async () => {
  let exportCalls = 0;
  __setTestModule(nativeModule({
    exportVideo: async () => {
      exportCalls += 1;
      return {
        uri: "file:///jobs/focus-1/focus-1.mp4",
        width: 1440,
        height: 2560,
        durationMs: 10_000,
      };
    },
  }));

  await rejects(
    () => exportVideo(request, unresolvedReviews),
    /mandatory review/i,
    "unresolved mandatory review must fail closed",
  );
  assert(exportCalls === 0, "blocked export must not invoke native code");

  const result = await exportVideo(request, []);
  assert(exportCalls === 1, "valid export must invoke native exactly once");
  assert(result.uri.endsWith(".mp4"), "valid export must return an MP4");
  assert(result.width === 1440 && result.height === 2560, "valid export dimensions");

  for (const [label, value] of [
    ["remote uri", { ...request, uri: "https://example.invalid/dance.mov" }],
    ["remote analysis", { ...request, analysisUri: "https://example.invalid/analysis.json" }],
    ["max edge", { ...request, maxLongEdge: 2558 }],
    ["anonymization", { ...request, anonymization: "blur" }],
    ["audio", { ...request, preserveAudio: false }],
    ["aspect", { ...request, aspectRatio: "square" }],
  ] as const) {
    await rejects(
      () => exportVideo(value as FocusExportRequest, []),
      /export request/i,
      `invalid ${label} must reject before native`,
    );
  }
  assert(exportCalls === 1, "invalid requests must not invoke native export");
  await rejects(
    () => exportVideo(null as unknown as FocusExportRequest, []),
    /export request/i,
    "null export request must fail closed",
  );

  for (const [label, malformed] of [
    ["remote output", { uri: "https://example.invalid/out.mp4", width: 1440, height: 2560, durationMs: 10_000 }],
    ["odd width", { uri: "file:///out.mp4", width: 1439, height: 2560, durationMs: 10_000 }],
    ["zero height", { uri: "file:///out.mp4", width: 1440, height: 0, durationMs: 10_000 }],
    ["negative duration", { uri: "file:///out.mp4", width: 1440, height: 2560, durationMs: -1 }],
    ["long duration", { uri: "file:///out.mp4", width: 1440, height: 2560, durationMs: 600_001 }],
    ["string width", { uri: "file:///out.mp4", width: "1440", height: 2560, durationMs: 10_000 }],
    ["wrong 9:16 geometry", { uri: "file:///out.mp4", width: 2000, height: 2000, durationMs: 10_000 }],
  ] as const) {
    __setTestModule(nativeModule({ exportVideo: async () => malformed }));
    await rejects(
      () => exportVideo(request, []),
      /export result/i,
      `malformed ${label} must reject`,
    );
  }

  let deleted: unknown;
  __setTestModule(nativeModule({
    deleteJob: async (input: unknown) => {
      deleted = input;
    },
  }));
  const deletion = {
    jobId: "focus-1",
    analysisUri: "file:///jobs/focus-1/analysis.json",
    outputUri: "file:///jobs/focus-1/focus-1.mp4",
  };
  await deleteJob(deletion);
  assert(
    JSON.stringify(deleted) === JSON.stringify(deletion),
    "deleteJob must pass only the validated deletion request",
  );
  await rejects(
    () => deleteJob({ ...deletion, outputUri: request.uri }),
    /delete request/i,
    "source video must not be accepted as an output deletion target",
  );
  await rejects(
    () => deleteJob({ ...deletion, outputUri: deletion.analysisUri }),
    /delete request/i,
    "analysis manifest must not be accepted as output",
  );
  await rejects(
    () => deleteJob(null as never),
    /delete request/i,
    "null delete request must fail closed",
  );

  __setTestModule(null);
  await rejects(
    () => exportVideo(request, []),
    /iOS development build/i,
    "unavailable export must give the stable development-build guidance",
  );

  console.log("videoFocusNativeBridge.test.ts: all tests passed");
})().catch((error) => {
  console.error(error);
  throw error;
});
