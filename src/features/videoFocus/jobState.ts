import type { VideoInfo } from "../../types/video";
import type {
  FocusAnalysisResult,
  FocusExportResult,
  FocusJobStatus,
  FocusPoint,
  FocusPreviewResult,
  FocusProgressEvent,
  FocusReviewInterval,
  FocusTargetCorrection,
} from "./types";
import type { VideoFocusStoredJob } from "./storage";

export interface VideoFocusJobState {
  status: FocusJobStatus;
  jobId?: string;
  video?: Readonly<VideoInfo>;
  target?: { timestampMs: number; point: FocusPoint };
  analysis?: FocusAnalysisResult;
  analysisUri?: string;
  reviewIntervals: FocusReviewInterval[];
  corrections?: FocusTargetCorrection[];
  aspectRatio?: "source" | "9:16";
  previewResult?: FocusPreviewResult;
  progress?: Omit<FocusProgressEvent, "jobId">;
  exportResult?: FocusExportResult;
  outputUri?: string;
  retryStatus?: FocusJobStatus;
  lastError?: string;
}

export type VideoFocusAction =
  | { type: "RESTORED"; job: VideoFocusStoredJob }
  | { type: "VIDEO_SELECTED"; video: Readonly<VideoInfo>; jobId?: string }
  | { type: "TARGET_SELECTED"; timestampMs: number; point: FocusPoint }
  | { type: "ANALYSIS_COMPLETED"; analysis: FocusAnalysisResult }
  | { type: "REVIEW_RESOLVED"; reviewId: string }
  | {
      type: "CORRECTION_COMPLETED";
      correction: FocusTargetCorrection;
      analysis: FocusAnalysisResult;
    }
  | { type: "PREVIEW_COMPLETED"; result: FocusPreviewResult }
  | { type: "PROGRESS_UPDATED"; progress: FocusProgressEvent }
  | { type: "EXPORT_STARTED"; aspectRatio?: "source" | "9:16" }
  | { type: "EXPORT_COMPLETED"; result: FocusExportResult }
  | { type: "CANCELLED" }
  | { type: "FAILED"; error: string }
  | { type: "RETRY" }
  | { type: "RESET" };

export const initialVideoFocusState: VideoFocusJobState = {
  status: "selectingVideo",
  reviewIntervals: [],
};

export function canExportFocusJob(state: VideoFocusJobState): boolean {
  return (
    state.status === "readyToExport" &&
    !state.reviewIntervals.some((interval) => interval.mandatory && !interval.resolved)
  );
}

export function videoFocusReducer(
  state: VideoFocusJobState,
  action: VideoFocusAction,
): VideoFocusJobState {
  if (action.type === "RESET") {
    return initialVideoFocusState;
  }

  if (action.type === "RESTORED" && state.status === "selectingVideo") {
    const job = action.job;
    if (!job.analysisUri) {
      return {
        status: "failed",
        retryStatus: "analyzing",
        jobId: job.jobId,
        video: job.video,
        target: job.target,
        reviewIntervals: [],
        corrections: [],
        aspectRatio: job.aspectRatio,
        lastError: "Analysis was interrupted and can be resumed.",
      };
    }
    return {
      status: job.outputUri
        ? "completed"
        : requiresMandatoryReview(job.reviewIntervals)
          ? "needsReview"
          : "readyToExport",
      jobId: job.jobId,
      video: job.video,
      target: job.target,
      analysisUri: job.analysisUri,
      reviewIntervals: job.reviewIntervals,
      corrections: job.corrections,
      aspectRatio: job.aspectRatio,
      outputUri: job.outputUri,
    };
  }

  if (action.type === "RETRY" && state.status === "failed") {
    const retryStatus = state.retryStatus;
    const status =
      retryStatus === "exporting"
        ? "readyToExport"
        : retryStatus === "analyzing"
          ? "analyzing"
          : state.analysisUri
            ? requiresMandatoryReview(state.reviewIntervals)
              ? "needsReview"
              : "readyToExport"
            : state.target
              ? "analyzing"
              : "selectingTarget";
    return { ...state, status, retryStatus: undefined, lastError: undefined };
  }

  if (action.type === "CANCELLED") {
    return state.status === "completed"
      ? illegalTransition(state)
      : { ...state, status: "cancelled", lastError: undefined };
  }

  if (action.type === "FAILED") {
    return isTerminal(state.status)
      ? illegalTransition(state)
      : {
          ...state,
          status: "failed",
          retryStatus: state.status,
          lastError: action.error,
        };
  }

  if (action.type === "VIDEO_SELECTED" && state.status === "selectingVideo") {
    return {
      status: "selectingTarget",
      jobId: action.jobId,
      video: action.video,
      reviewIntervals: [],
      corrections: [],
    };
  }

  if (action.type === "TARGET_SELECTED" && state.status === "selectingTarget") {
    return {
      ...state,
      status: "analyzing",
      target: { timestampMs: action.timestampMs, point: action.point },
      lastError: undefined,
    };
  }

  if (action.type === "ANALYSIS_COMPLETED" && state.status === "analyzing") {
    const reviewIntervals = action.analysis.reviewIntervals;
    return {
      ...state,
      status: requiresMandatoryReview(reviewIntervals) ? "needsReview" : "readyToExport",
      analysis: action.analysis,
      analysisUri: action.analysis.analysisUri,
      reviewIntervals,
      lastError: undefined,
    };
  }

  if (
    action.type === "CORRECTION_COMPLETED" &&
    (state.status === "needsReview" || state.status === "readyToExport")
  ) {
    const reviewIntervals = action.analysis.reviewIntervals;
    return {
      ...state,
      status: requiresMandatoryReview(reviewIntervals)
        ? "needsReview"
        : "readyToExport",
      analysis: action.analysis,
      analysisUri: action.analysis.analysisUri,
      reviewIntervals,
      corrections: [...(state.corrections ?? []), action.correction],
      lastError: undefined,
    };
  }

  if (
    action.type === "PREVIEW_COMPLETED" &&
    (state.status === "needsReview" || state.status === "readyToExport")
  ) {
    return { ...state, previewResult: action.result, lastError: undefined };
  }

  if (
    action.type === "PROGRESS_UPDATED" &&
    action.progress.jobId === state.jobId &&
    !isTerminal(state.status)
  ) {
    const { phase, processedMs, durationMs } = action.progress;
    return { ...state, progress: { phase, processedMs, durationMs } };
  }

  if (action.type === "REVIEW_RESOLVED" && state.status === "needsReview") {
    const reviewIntervals = state.reviewIntervals.map((interval) =>
      interval.id === action.reviewId ? { ...interval, resolved: true } : interval,
    );
    if (!reviewIntervals.some((interval) => interval.id === action.reviewId)) {
      return illegalTransition(state);
    }

    return {
      ...state,
      status: requiresMandatoryReview(reviewIntervals) ? "needsReview" : "readyToExport",
      reviewIntervals,
      lastError: undefined,
    };
  }

  if (action.type === "EXPORT_STARTED" && canExportFocusJob(state)) {
    return {
      ...state,
      status: "exporting",
      aspectRatio: action.aspectRatio ?? state.aspectRatio,
      lastError: undefined,
    };
  }

  if (action.type === "EXPORT_COMPLETED" && state.status === "exporting") {
    return {
      ...state,
      status: "completed",
      exportResult: action.result,
      outputUri: action.result.uri,
      progress: undefined,
      lastError: undefined,
    };
  }

  return illegalTransition(state);
}

function isTerminal(status: FocusJobStatus): boolean {
  return status === "completed" || status === "cancelled" || status === "failed";
}

function requiresMandatoryReview(intervals: FocusReviewInterval[]): boolean {
  return intervals.some((interval) => interval.mandatory && !interval.resolved);
}

function illegalTransition(state: VideoFocusJobState): VideoFocusJobState {
  return { ...state, lastError: "Illegal video focus transition" };
}
