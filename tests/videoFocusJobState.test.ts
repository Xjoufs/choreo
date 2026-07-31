import {
  canExportFocusJob,
  initialVideoFocusState,
  videoFocusReducer,
} from "../src/features/videoFocus/jobState";

const selected = videoFocusReducer(initialVideoFocusState, {
  type: "VIDEO_SELECTED",
  video: {
    uri: "file:///dance.mov",
    duration: 10,
    format: "mov",
    selectedAt: 1,
  },
});
if (selected.status !== "selectingTarget") {
  throw new Error("video selection must enter target selection");
}

const analyzing = videoFocusReducer(selected, {
  type: "TARGET_SELECTED",
  timestampMs: 500,
  point: { x: 0.5, y: 0.5 },
});
if (analyzing.status !== "analyzing") {
  throw new Error("target selection must enter analysis");
}

const blocked = {
  ...selected,
  status: "needsReview" as const,
  reviewIntervals: [{
    id: "r1",
    startMs: 1000,
    endMs: 1500,
    reason: "identity_uncertain" as const,
    resolved: false,
    mandatory: true,
  }],
};
if (canExportFocusJob(blocked)) {
  throw new Error("mandatory unresolved review must block export");
}

const mandatoryReview = videoFocusReducer(analyzing, {
  type: "ANALYSIS_COMPLETED",
  analysis: {
    jobId: "focus-mandatory",
    analysisUri: "file:///focus-mandatory.json",
    durationMs: 10000,
    sampleFps: 10,
    targetTrackId: "target-1",
    reviewIntervals: [{
      id: "r-mandatory",
      startMs: 1000,
      endMs: 1500,
      reason: "identity_uncertain",
      resolved: false,
      mandatory: true,
    }],
  },
});
if (mandatoryReview.status !== "needsReview" || canExportFocusJob(mandatoryReview)) {
  throw new Error("unresolved mandatory review must enter needsReview and block export");
}

const mandatoryResolved = videoFocusReducer(mandatoryReview, {
  type: "REVIEW_RESOLVED",
  reviewId: "r-mandatory",
});
if (mandatoryResolved.status !== "readyToExport" || !canExportFocusJob(mandatoryResolved)) {
  throw new Error("resolving the final mandatory review must allow export");
}

const nonMandatoryReview = videoFocusReducer(analyzing, {
  type: "ANALYSIS_COMPLETED",
  analysis: {
    jobId: "focus-non-mandatory",
    analysisUri: "file:///focus-non-mandatory.json",
    durationMs: 10000,
    sampleFps: 10,
    targetTrackId: "target-1",
    reviewIntervals: [{
      id: "r2",
      startMs: 1000,
      endMs: 1500,
      reason: "face_track_gap",
      resolved: false,
      mandatory: false,
    }],
  },
});
if (nonMandatoryReview.status !== "readyToExport" || !canExportFocusJob(nonMandatoryReview)) {
  throw new Error("unresolved non-mandatory review must not block export");
}

const ready = videoFocusReducer(analyzing, {
  type: "ANALYSIS_COMPLETED",
  analysis: {
    jobId: "focus-1",
    analysisUri: "file:///focus-1.json",
    durationMs: 10000,
    sampleFps: 10,
    targetTrackId: "target-1",
    reviewIntervals: [],
  },
});
if (ready.status !== "readyToExport" || !canExportFocusJob(ready)) {
  throw new Error("completed analysis without reviews must allow export");
}

const exporting = videoFocusReducer(ready, { type: "EXPORT_STARTED" });
const completed = videoFocusReducer(exporting, {
  type: "EXPORT_COMPLETED",
  result: {
    uri: "file:///focus-output.mov",
    width: 1440,
    height: 2560,
    durationMs: 10000,
  },
});
if (completed.status !== "completed") {
  throw new Error("export completion must complete the job");
}

const failedDuringCancellation = videoFocusReducer(exporting, {
  type: "FAILED",
  error: "cancelled",
});
const cancelledAfterNativeRejection = videoFocusReducer(
  failedDuringCancellation,
  { type: "CANCELLED" },
);
if (
  cancelledAfterNativeRejection.status !== "cancelled" ||
  cancelledAfterNativeRejection.lastError !== undefined
) {
  throw new Error("cancel must win over a concurrent native rejection");
}

const illegal = videoFocusReducer(initialVideoFocusState, { type: "EXPORT_STARTED" });
if (illegal.status !== "selectingVideo" || illegal.lastError !== "Illegal video focus transition") {
  throw new Error("illegal actions must preserve state data with a stable error");
}

const populatedState = {
  status: "readyToExport" as const,
  video: {
    uri: "file:///populated.mov",
    duration: 10,
    format: "mov",
    selectedAt: 1,
  },
  target: {
    timestampMs: 500,
    point: { x: 0.25, y: 0.75 },
  },
  analysis: {
    jobId: "focus-populated",
    analysisUri: "file:///focus-populated.json",
    durationMs: 10000,
    sampleFps: 10,
    targetTrackId: "target-1",
    reviewIntervals: [],
  },
  reviewIntervals: [{
    id: "r-resolved",
    startMs: 1000,
    endMs: 1500,
    reason: "target_lost" as const,
    resolved: true,
    mandatory: true,
  }],
  progress: {
    phase: "export" as const,
    processedMs: 5000,
    durationMs: 10000,
  },
  exportResult: {
    uri: "file:///partial-output.mov",
    width: 1440,
    height: 2560,
    durationMs: 10000,
  },
  lastError: "previous error",
};
const populatedIllegal = videoFocusReducer(populatedState, {
  type: "VIDEO_SELECTED",
  video: populatedState.video,
}) as typeof populatedState;
if (
  populatedIllegal.status !== populatedState.status ||
  populatedIllegal.video !== populatedState.video ||
  populatedIllegal.target !== populatedState.target ||
  populatedIllegal.analysis !== populatedState.analysis ||
  populatedIllegal.reviewIntervals !== populatedState.reviewIntervals ||
  populatedIllegal.progress !== populatedState.progress ||
  populatedIllegal.exportResult !== populatedState.exportResult ||
  populatedIllegal.lastError !== "Illegal video focus transition"
) {
  throw new Error("illegal actions must preserve populated state data and only replace lastError");
}
