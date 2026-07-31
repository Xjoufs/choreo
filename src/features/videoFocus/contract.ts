import type { VideoInfo } from "../../types/video";
import type { FocusAnalysisResult, FocusReviewInterval } from "./types";

export type FocusVideoValidationErrorCode =
  | "video_duration_invalid"
  | "video_too_long"
  | "video_dimensions_unsupported";

export type FocusVideoValidationResult =
  | { ok: true; video: Readonly<VideoInfo>; code?: never }
  | { ok: false; code: FocusVideoValidationErrorCode };

export function validateFocusVideo(video: Readonly<VideoInfo>): FocusVideoValidationResult {
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    return { ok: false, code: "video_duration_invalid" };
  }

  if (video.duration > 600) {
    return { ok: false, code: "video_too_long" };
  }

  if (
    (video.width !== undefined && !isSupportedDimension(video.width)) ||
    (video.height !== undefined && !isSupportedDimension(video.height))
  ) {
    return { ok: false, code: "video_dimensions_unsupported" };
  }

  return { ok: true, video };
}

export function normalizeFocusAnalysisResult(result: FocusAnalysisResult): FocusAnalysisResult {
  if (!result.jobId || !result.analysisUri || !result.targetTrackId) {
    throw new Error("Focus analysis result requires job, manifest, and target identifiers");
  }

  if (!Number.isFinite(result.durationMs) || result.durationMs < 0) {
    throw new Error("Focus analysis result requires a valid duration");
  }

  return {
    ...result,
    sampleFps: clamp(result.sampleFps, 5, 10),
    reviewIntervals: result.reviewIntervals
      .map((interval) => normalizeReviewInterval(interval, result.durationMs))
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs),
  };
}

function isSupportedDimension(value: number | undefined): boolean {
  return value !== undefined && Number.isFinite(value) && value > 0 && value <= 4096;
}

function normalizeReviewInterval(
  interval: FocusReviewInterval,
  durationMs: number,
): FocusReviewInterval {
  const startMs = clamp(interval.startMs, 0, durationMs);
  const endMs = Math.max(startMs, clamp(interval.endMs, 0, durationMs));

  return {
    ...interval,
    startMs,
    endMs,
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.min(Math.max(value, minimum), maximum);
}
