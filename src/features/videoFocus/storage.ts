import AsyncStorage from "@react-native-async-storage/async-storage";
import type { VideoInfo } from "../../types/video";
import { deleteJob } from "../../native/ChoreoVideoFocus";
import type {
  FocusAspectRatio,
  FocusReviewInterval,
  FocusTargetCorrection,
} from "./types";

export const VIDEO_FOCUS_STORAGE_KEY = "choreostage.video-focus.jobs.v1";

export interface VideoFocusStoredJob {
  version: 1;
  jobId: string;
  video: Readonly<VideoInfo>;
  target: {
    timestampMs: number;
    point: { x: number; y: number };
  };
  analysisUri?: string;
  reviewIntervals: FocusReviewInterval[];
  corrections: FocusTargetCorrection[];
  aspectRatio: FocusAspectRatio;
  outputUri?: string;
  updatedAt: number;
}

interface FocusJobStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

let storageOverride: FocusJobStorage | null = null;

function storage(): FocusJobStorage {
  return storageOverride ?? AsyncStorage;
}

export function __setFocusJobStorage(value: FocusJobStorage | null): void {
  storageOverride = value;
}

export async function saveFocusJob(job: VideoFocusStoredJob): Promise<void> {
  const normalized = normalizeStoredJob(job);
  if (!normalized) {
    throw new Error("Invalid video focus stored job.");
  }
  const jobs = await loadFocusJobs();
  const next = jobs.filter((candidate) => candidate.jobId !== job.jobId);
  next.push(normalized);
  next.sort((left, right) => right.updatedAt - left.updatedAt);
  await storage().setItem(VIDEO_FOCUS_STORAGE_KEY, JSON.stringify(next));
}

export async function loadFocusJobs(): Promise<VideoFocusStoredJob[]> {
  const raw = await storage().getItem(VIDEO_FOCUS_STORAGE_KEY);
  if (raw === null) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map(normalizeStoredJob)
      .filter((job): job is VideoFocusStoredJob => job !== null);
  } catch {
    return [];
  }
}

export async function deleteFocusJob(job: VideoFocusStoredJob): Promise<void> {
  validateStoredJob(job);
  if (
    job.outputUri &&
    normalizeLocalUri(job.outputUri) === normalizeLocalUri(job.video.uri)
  ) {
    throw new Error(
      "The source video cannot be used as a video focus deletion target.",
    );
  }
  await deleteJob({
    jobId: job.jobId,
    ...(job.analysisUri ? { analysisUri: job.analysisUri } : {}),
    outputUri: job.outputUri,
  });
  const jobs = await loadFocusJobs();
  const remaining = jobs.filter((candidate) => candidate.jobId !== job.jobId);
  if (remaining.length === 0) {
    await storage().removeItem(VIDEO_FOCUS_STORAGE_KEY);
  } else {
    await storage().setItem(
      VIDEO_FOCUS_STORAGE_KEY,
      JSON.stringify(remaining),
    );
  }
}

function validateStoredJob(value: VideoFocusStoredJob): void {
  if (!normalizeStoredJob(value)) {
    throw new Error("Invalid video focus stored job.");
  }
}

function normalizeStoredJob(value: unknown): VideoFocusStoredJob | null {
  if (value === null || typeof value !== "object") {
    return null;
  }
  const job = value as Record<string, unknown>;
  const video = job.video as Record<string, unknown> | undefined;
  const target = job.target as Record<string, unknown> | undefined;
  const point = target?.point as Record<string, unknown> | undefined;
  if (
    job.version === 1 &&
    typeof job.jobId === "string" &&
    /^[A-Za-z0-9_-]+$/.test(job.jobId) &&
    video !== undefined &&
    typeof video.uri === "string" &&
    (!video.uri.includes("://") || video.uri.startsWith("file://")) &&
    typeof video.duration === "number" &&
    Number.isFinite(video.duration) &&
    video.duration > 0 &&
    video.duration <= 600 &&
    typeof video.format === "string" &&
    typeof video.selectedAt === "number" &&
    Number.isFinite(video.selectedAt) &&
    target !== undefined &&
    typeof target.timestampMs === "number" &&
    Number.isFinite(target.timestampMs) &&
    target.timestampMs >= 0 &&
    target.timestampMs <= 600_000 &&
    point !== undefined &&
    isUnitNumber(point.x) &&
    isUnitNumber(point.y) &&
    (job.analysisUri === undefined ||
      (typeof job.analysisUri === "string" &&
        job.analysisUri.startsWith("file://"))) &&
    Array.isArray(job.reviewIntervals) &&
    job.reviewIntervals.every(isReviewInterval) &&
    Array.isArray(job.corrections) &&
    job.corrections.every(isCorrection) &&
    (job.aspectRatio === "source" || job.aspectRatio === "9:16") &&
    (job.outputUri === undefined ||
      (typeof job.outputUri === "string" &&
        job.outputUri.startsWith("file://") &&
        job.outputUri.toLowerCase().endsWith(".mp4"))) &&
    typeof job.updatedAt === "number" &&
    Number.isFinite(job.updatedAt)
  ) {
    return {
      version: 1,
      jobId: job.jobId,
      video: {
        uri: video.uri,
        duration: video.duration,
        format: video.format,
        ...(isOptionalFiniteNumber(video.fileSize)
          ? { fileSize: video.fileSize }
          : {}),
        ...(isOptionalFiniteNumber(video.width) ? { width: video.width } : {}),
        ...(isOptionalFiniteNumber(video.height)
          ? { height: video.height }
          : {}),
        selectedAt: video.selectedAt,
      },
      target: {
        timestampMs: target.timestampMs,
        point: { x: point.x, y: point.y },
      },
      ...(typeof job.analysisUri === "string"
        ? { analysisUri: job.analysisUri }
        : {}),
      reviewIntervals: job.reviewIntervals.map((item) => {
        const interval = item as FocusReviewInterval;
        return {
          id: interval.id,
          startMs: interval.startMs,
          endMs: interval.endMs,
          reason: interval.reason,
          resolved: interval.resolved,
          mandatory: interval.mandatory,
        };
      }),
      corrections: job.corrections.map((item) => {
        const correction = item as FocusTargetCorrection;
        return {
          timeMs: correction.timeMs,
          point: { x: correction.point.x, y: correction.point.y },
        };
      }),
      aspectRatio: job.aspectRatio,
      ...(typeof job.outputUri === "string"
        ? { outputUri: job.outputUri }
        : {}),
      updatedAt: job.updatedAt,
    };
  }
  return null;
}

function isUnitNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function normalizeLocalUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isOptionalFiniteNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
  );
}

function isReviewInterval(value: unknown): value is FocusReviewInterval {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const interval = value as Record<string, unknown>;
  return (
    typeof interval.id === "string" &&
    interval.id.length > 0 &&
    typeof interval.startMs === "number" &&
    Number.isFinite(interval.startMs) &&
    interval.startMs >= 0 &&
    typeof interval.endMs === "number" &&
    Number.isFinite(interval.endMs) &&
    interval.endMs >= interval.startMs &&
    (interval.reason === "target_lost" ||
      interval.reason === "identity_uncertain" ||
      interval.reason === "target_face_uncertain" ||
      interval.reason === "face_track_gap") &&
    typeof interval.resolved === "boolean" &&
    typeof interval.mandatory === "boolean"
  );
}

function isCorrection(value: unknown): value is FocusTargetCorrection {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const correction = value as Record<string, unknown>;
  const point = correction.point as Record<string, unknown> | undefined;
  return (
    typeof correction.timeMs === "number" &&
    Number.isFinite(correction.timeMs) &&
    correction.timeMs >= 0 &&
    correction.timeMs <= 600_000 &&
    point !== undefined &&
    isUnitNumber(point.x) &&
    isUnitNumber(point.y)
  );
}
