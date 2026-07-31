declare const require: (name: string) => any;

import {
  __setFocusJobStorage,
  deleteFocusJob,
  loadFocusJobs,
  saveFocusJob,
  VIDEO_FOCUS_STORAGE_KEY,
  type VideoFocusStoredJob,
} from "../src/features/videoFocus/storage";
import {
  initialVideoFocusState,
  videoFocusReducer,
} from "../src/features/videoFocus/jobState";
import { __setTestModule } from "../src/native/ChoreoVideoFocus";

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

const values = new Map<string, string>();
const store = {
  async getItem(key: string) {
    return values.get(key) ?? null;
  },
  async setItem(key: string, value: string) {
    values.set(key, value);
  },
  async removeItem(key: string) {
    values.delete(key);
  },
};

const stored: VideoFocusStoredJob = {
  version: 1,
  jobId: "focus-1",
  video: {
    uri: "file:///dance.mov",
    duration: 10,
    format: "mov",
    width: 1920,
    height: 1080,
    selectedAt: 1,
  },
  target: { timestampMs: 1200, point: { x: 0.5, y: 0.4 } },
  analysisUri: "file:///jobs/focus-1/analysis.json",
  reviewIntervals: [],
  corrections: [],
  aspectRatio: "source",
  outputUri: "file:///jobs/focus-1/focus-1.mp4",
  updatedAt: 1,
};

(async () => {
  __setFocusJobStorage(store);
  assert(
    VIDEO_FOCUS_STORAGE_KEY === "choreostage.video-focus.jobs.v1",
    "storage key must remain stable",
  );

  await saveFocusJob(stored);
  const serialized = values.get(VIDEO_FOCUS_STORAGE_KEY) ?? "";
  for (const forbidden of [
    "formations",
    "formationMarkers",
    "danceProject",
    ".dance",
    "embedding",
    "frameBytes",
  ]) {
    assert(!serialized.includes(forbidden), `persisted payload must exclude ${forbidden}`);
  }

  const loaded = await loadFocusJobs();
  assert(loaded.length === 1, "saved job must round-trip");
  assert(JSON.stringify(loaded[0]) === JSON.stringify(stored), "round-trip must preserve metadata");

  await saveFocusJob({ ...stored, aspectRatio: "9:16", updatedAt: 2 });
  const updated = await loadFocusJobs();
  assert(updated.length === 1, "saving the same jobId must replace metadata");
  assert(updated[0].aspectRatio === "9:16", "replacement must keep the latest metadata");

  const restored = videoFocusReducer(initialVideoFocusState, {
    type: "RESTORED",
    job: updated[0],
  });
  assert(restored.status === "completed", "restored output must be completed");
  assert(restored.outputUri === stored.outputUri, "restore must retain the output URI");
  assert(
    restored.exportResult === undefined,
    "restore must not invent output dimensions that were not persisted",
  );

  const progress = videoFocusReducer(
    {
      ...restored,
      status: "exporting",
      exportResult: undefined,
    },
    {
      type: "PROGRESS_UPDATED",
      progress: {
        jobId: "focus-1",
        phase: "export",
        processedMs: 5000,
        durationMs: 10_000,
      },
    },
  );
  assert(progress.progress?.processedMs === 5000, "progress action must retain native progress");

  const preview = videoFocusReducer(
    { ...restored, status: "readyToExport", exportResult: undefined },
    {
      type: "PREVIEW_COMPLETED",
      result: {
        uri: "file:///preview.jpg",
        width: 720,
        height: 404,
        timeMs: 1200,
      },
    },
  );
  assert(preview.previewResult?.timeMs === 1200, "preview action must retain preview metadata");

  const corrected = videoFocusReducer(
    {
      ...restored,
      status: "needsReview",
      exportResult: undefined,
      reviewIntervals: [{
        id: "review-1",
        startMs: 1000,
        endMs: 1400,
        reason: "target_lost",
        resolved: false,
        mandatory: true,
      }],
    },
    {
      type: "CORRECTION_COMPLETED",
      correction: { timeMs: 1200, point: { x: 0.5, y: 0.4 } },
      analysis: {
        jobId: "focus-1",
        analysisUri: stored.analysisUri!,
        durationMs: 10_000,
        sampleFps: 5,
        targetTrackId: "target-1",
        reviewIntervals: [],
      },
    },
  );
  assert(corrected.status === "readyToExport", "correction must adopt refreshed review state");
  assert(corrected.corrections?.length === 1, "correction must be retained for persistence");

  const failed = videoFocusReducer(
    videoFocusReducer(corrected, {
      type: "EXPORT_STARTED",
      aspectRatio: "9:16",
    }),
    { type: "FAILED", error: "interrupted" },
  );
  const retried = videoFocusReducer(failed, { type: "RETRY" });
  assert(retried.status === "readyToExport", "failed export must be retryable");
  assert(retried.analysis === failed.analysis, "retry must retain resumable analysis");
  assert(retried.aspectRatio === "9:16", "retry must retain the failed export ratio");

  const reset = videoFocusReducer(retried, { type: "RESET" });
  assert(
    JSON.stringify(reset) === JSON.stringify(initialVideoFocusState),
    "reset must return the exact initial state",
  );

  let nativeDeleted = false;
  __setTestModule({
    getCapabilities: async () => ({}),
    analyzeVideo: async () => ({}),
    applyTargetCorrection: async () => ({}),
    cancelJob: async () => {},
    renderPreviewFrame: async () => ({}),
    exportVideo: async () => ({}),
    deleteJob: async () => {
      nativeDeleted = true;
    },
  } as any);
  const mp4Source = {
    ...updated[0],
    video: { ...updated[0].video, uri: "file:///source.mp4", format: "mp4" },
    outputUri: "file:///source.mp4",
  };
  await rejects(
    () => deleteFocusJob(mp4Source),
    /source video/i,
    "an MP4 source must never be accepted as finalized output",
  );
  assert(!nativeDeleted, "source/output collision must reject before native deletion");

  await deleteFocusJob(updated[0]);
  assert(nativeDeleted, "native artifacts must be deleted before metadata");
  assert((await loadFocusJobs()).length === 0, "deleted job metadata must be removed");

  const pending: VideoFocusStoredJob = {
    ...stored,
    analysisUri: undefined,
    outputUri: undefined,
    updatedAt: 3,
  };
  let pendingDeleteRequest: unknown;
  __setTestModule({
    getCapabilities: async () => ({}),
    analyzeVideo: async () => ({}),
    applyTargetCorrection: async () => ({}),
    cancelJob: async () => {},
    renderPreviewFrame: async () => ({}),
    exportVideo: async () => ({}),
    deleteJob: async (request: unknown) => {
      pendingDeleteRequest = request;
    },
  } as any);
  await saveFocusJob(pending);
  const restoredPending = videoFocusReducer(initialVideoFocusState, {
    type: "RESTORED",
    job: (await loadFocusJobs())[0],
  });
  assert(restoredPending.status === "failed", "pending analysis must restore as retryable");
  assert(restoredPending.retryStatus === "analyzing", "pending analysis retry must restart analysis");
  await deleteFocusJob(pending);
  assert(
    JSON.stringify(pendingDeleteRequest) === JSON.stringify({ jobId: pending.jobId }),
    "pending cleanup must be scoped by jobId without inventing an analysis URI",
  );

  values.set(
    VIDEO_FOCUS_STORAGE_KEY,
    JSON.stringify([{ ...stored, reviewIntervals: ["corrupt"] }]),
  );
  assert(
    (await loadFocusJobs()).length === 0,
    "corrupt nested metadata must not be restored",
  );
  values.delete(VIDEO_FOCUS_STORAGE_KEY);

  const hookSource = require("fs").readFileSync(
    require("path").join(process.cwd(), "src/features/videoFocus/useVideoFocusJob.ts"),
    "utf8",
  ).replaceAll("\r\n", "\n") as string;
  for (const required of [
    "useVideoFocusJob",
    "AppState",
    "onProgress",
    "event.jobId",
    "cancelJob",
    "retry",
    "reset",
    "try {\n      return onProgress",
    "outputUri: state.outputUri",
    "try {\n        await cancelJob(nativeJobId);",
  ]) {
    assert(hookSource.includes(required), `controller must contain ${required}`);
  }
  assert(
    hookSource.indexOf("await saveFocusJob({") <
      hookSource.indexOf("const analysis = await analyzeVideo"),
    "controller must persist the resumable request before native analysis begins",
  );
  for (const required of [
    "operationGenerationRef.current",
    "nativeOperationJobIdRef.current",
    "operationGeneration !== operationGenerationRef.current",
  ]) {
    assert(
      hookSource.includes(required),
      `controller cancellation race guard must contain ${required}`,
    );
  }
  assert(
    hookSource.indexOf("operationGeneration !== operationGenerationRef.current") <
      hookSource.indexOf("const analysis = await analyzeVideo"),
    "controller must recheck cancellation after persistence and before native begin",
  );

  const screenSource = require("fs").readFileSync(
    require("path").join(process.cwd(), "src/features/videoFocus/FocusVideoScreen.tsx"),
    "utf8",
  ).replaceAll("\r\n", "\n") as string;
  assert(
    screenSource.includes("await job.cancel()") &&
      screenSource.includes("onPress={() => void cancel()}"),
    "busy analysis/export UI must expose active cancellation",
  );

  __setTestModule(null);
  __setFocusJobStorage(null);
  console.log("videoFocusStorage.test.ts: all tests passed");
})().catch((error) => {
  console.error(error);
  throw error;
});
