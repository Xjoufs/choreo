import type {
  FocusAnalysisRequest,
  FocusAnalysisResult,
  FocusTargetCorrection,
  FocusProgressEvent,
  FocusReviewReason,
  FocusPreviewRequest,
  FocusPreviewResult,
  FocusExportRequest,
  FocusExportResult,
  FocusReviewInterval,
} from "../features/videoFocus/types";

declare const require: (name: string) => unknown;

// ── Capabilities ──────────────────────────────────────────────

export interface ChoreoVideoFocusCapabilities {
  platform: string;
  engine: string;
  maxDurationSeconds: number;
  maxInputLongEdge: number;
  maxOutputLongEdge: number;
  aspectRatios: string[];
  processingLocation: string;
}

// ── Progress ──────────────────────────────────────────────────

export type ProgressListener = (event: FocusProgressEvent) => void;

// ── Native module contract ────────────────────────────────────

export interface ChoreoVideoFocusNativeModule {
  getCapabilities(): Promise<unknown>;
  analyzeVideo(request: FocusAnalysisRequest): Promise<unknown>;
  applyTargetCorrection(correction: {
    jobId: string;
    timeMs: number;
    point: { x: number; y: number };
  }): Promise<unknown>;
  cancelJob(request: { jobId: string }): Promise<unknown>;
  renderPreviewFrame(request: FocusPreviewRequest): Promise<unknown>;
  exportVideo(request: FocusExportRequest): Promise<unknown>;
  deleteJob(request: {
    jobId: string;
    analysisUri?: string;
    outputUri?: string;
  }): Promise<unknown>;
  addListener?(eventName: string, listener: (event: unknown) => void): Subscription;
}

interface Subscription {
  remove(): void;
}

// ── Public API ────────────────────────────────────────────────

export function isChoreoVideoFocusAvailable(): boolean {
  return tryLoadChoreoVideoFocus() !== null;
}

export async function getCapabilities(): Promise<ChoreoVideoFocusCapabilities> {
  const mod = loadChoreoVideoFocus();
  const raw = await mod.getCapabilities();
  return normalizeCapabilities(raw);
}

export async function analyzeVideo(
  request: FocusAnalysisRequest,
): Promise<FocusAnalysisResult> {
  const mod = loadChoreoVideoFocus();
  const raw = await mod.analyzeVideo(request);
  return normalizeAnalysisResult(raw, {
    jobId: request.jobId,
    durationMs: request.durationMs,
    sampleFps: request.sampleFps,
  });
}

export async function applyTargetCorrection(
  jobId: string,
  correction: FocusTargetCorrection,
): Promise<FocusAnalysisResult> {
  const mod = loadChoreoVideoFocus();
  const raw = await mod.applyTargetCorrection({
    jobId,
    timeMs: correction.timeMs,
    point: correction.point,
  });
  return normalizeAnalysisResult(raw, { jobId });
}

export async function cancelJob(jobId: string): Promise<void> {
  const mod = loadChoreoVideoFocus();
  await mod.cancelJob({ jobId });
}

export function onProgress(listener: ProgressListener): () => void {
  const mod = loadChoreoVideoFocus();
  if (!mod.addListener) {
    throw createChoreoVideoFocusUnavailableError();
  }
  const subscription = mod.addListener("onProgress", (raw: unknown) => {
    listener(normalizeProgressEvent(raw));
  });
  return () => subscription.remove();
}

export async function renderPreviewFrame(
  request: FocusPreviewRequest,
): Promise<FocusPreviewResult> {
  validatePreviewRequest(request);
  const mod = loadChoreoVideoFocus();
  const raw = await mod.renderPreviewFrame(request);
  return normalizePreviewResult(raw);
}

export async function exportVideo(
  request: FocusExportRequest,
  reviewIntervals: readonly FocusReviewInterval[],
): Promise<FocusExportResult> {
  if (
    reviewIntervals.some(
      (interval) => interval.mandatory && !interval.resolved,
    )
  ) {
    throw new Error(
      "ChoreoVideoFocus: export is blocked by an unresolved mandatory review.",
    );
  }
  validateExportRequest(request);
  const mod = loadChoreoVideoFocus();
  return normalizeExportResult(await mod.exportVideo(request), request);
}

export async function deleteJob(input: {
  jobId: string;
  analysisUri?: string;
  outputUri?: string;
}): Promise<void> {
  validateDeleteRequest(input);
  const mod = loadChoreoVideoFocus();
  await mod.deleteJob(input);
}

// ── Request validation ─────────────────────────────────────────

const VALID_ASPECT_RATIOS: ReadonlySet<string> = new Set(["source", "9:16"]);
const JOB_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isLocalUri(value: string): boolean {
  return !value.includes("://") || value.startsWith("file://");
}

function isFileUri(value: string): boolean {
  return value.startsWith("file://");
}

function isValidJobId(value: string): boolean {
  return value.length > 0 && JOB_ID_PATTERN.test(value);
}

function isValidAspectRatio(value: string): boolean {
  return VALID_ASPECT_RATIOS.has(value);
}

function validateExportRequest(request: FocusExportRequest): void {
  if (
    request === null ||
    typeof request !== "object" ||
    typeof request.jobId !== "string" ||
    !isValidJobId(request.jobId) ||
    typeof request.uri !== "string" ||
    request.uri.length === 0 ||
    !isLocalUri(request.uri) ||
    typeof request.analysisUri !== "string" ||
    !isFileUri(request.analysisUri) ||
    !isValidAspectRatio(request.aspectRatio) ||
    request.maxLongEdge !== 2560 ||
    request.anonymization !== "mosaic" ||
    request.preserveAudio !== true
  ) {
    throw new Error(
      'ChoreoVideoFocus: export request requires a valid jobId, local source, file analysis URI, supported aspect ratio, maxLongEdge 2560, anonymization "mosaic", and preserveAudio true.',
    );
  }
}

function validateDeleteRequest(input: {
  jobId: string;
  analysisUri?: string;
  outputUri?: string;
}): void {
  if (input === null || typeof input !== "object") {
    throw new Error(
      "ChoreoVideoFocus: delete request requires an owned job, file analysis URI, and optional finalized MP4 output URI.",
    );
  }
  const outputUri = input.outputUri;
  if (
    typeof input.jobId !== "string" ||
    !isValidJobId(input.jobId) ||
    (input.analysisUri !== undefined &&
      (typeof input.analysisUri !== "string" ||
        !isFileUri(input.analysisUri))) ||
    (outputUri !== undefined &&
      (typeof outputUri !== "string" ||
        !outputUri.startsWith("file://") ||
        !outputUri.toLowerCase().endsWith(".mp4") ||
        outputUri === input.analysisUri))
  ) {
    throw new Error(
      "ChoreoVideoFocus: delete request requires an owned job, file analysis URI, and optional finalized MP4 output URI.",
    );
  }
}

function validatePreviewRequest(request: FocusPreviewRequest): void {
  // Invalid or empty job ID — must match native alphanumeric + -_ pattern
  if (
    typeof request.jobId !== "string" ||
    request.jobId.length === 0 ||
    !JOB_ID_PATTERN.test(request.jobId)
  ) {
    throw new Error("ChoreoVideoFocus: preview request must have a valid jobId.");
  }
  // Invalid or empty source URI
  if (typeof request.uri !== "string" || request.uri.length === 0) {
    throw new Error("ChoreoVideoFocus: preview request must have a non-empty uri.");
  }
  // Non-local source URI — must be a file:// URL or a path without protocol
  if (request.uri.includes("://") && !request.uri.startsWith("file://")) {
    throw new Error("ChoreoVideoFocus: preview request uri must be a local file.");
  }
  // Non-file analysis URI
  if (
    typeof request.analysisUri !== "string" ||
    !request.analysisUri.startsWith("file://")
  ) {
    throw new Error("ChoreoVideoFocus: preview request analysisUri must be a file:// URL.");
  }
  // Negative, non-finite, or out-of-domain timestamp
  if (
    typeof request.timeMs !== "number" ||
    !Number.isFinite(request.timeMs) ||
    request.timeMs < 0 ||
    request.timeMs > 600_000
  ) {
    throw new Error(
      `ChoreoVideoFocus: preview request timeMs must be 0–600000, got ${request.timeMs}.`,
    );
  }
  // Unsupported aspect ratio
  if (!VALID_ASPECT_RATIOS.has(request.aspectRatio)) {
    throw new Error(
      `ChoreoVideoFocus: preview request aspectRatio must be "source" or "9:16", got "${request.aspectRatio}".`,
    );
  }
}

// ── Preview normalizer ─────────────────────────────────────────

function normalizePreviewResult(value: unknown): FocusPreviewResult {
  const result = asRecord(value);
  const uri = requiredString(result.uri, "preview.uri");
  const width = requiredFiniteNumber(result.width, "preview.width");
  const height = requiredFiniteNumber(result.height, "preview.height");
  const timeMs = requiredFiniteNumber(result.timeMs, "preview.timeMs");

  // Reject non-local or empty URI in response
  if (uri.length === 0 || (uri.includes("://") && !uri.startsWith("file://"))) {
    throw new Error(
      `ChoreoVideoFocus: preview result uri must be a local file, got "${uri}".`,
    );
  }

  // Reject non-positive or non-integer width/height
  if (width <= 0 || !Number.isInteger(width)) {
    throw new Error(
      `ChoreoVideoFocus: preview result width must be a positive integer, got ${width}.`,
    );
  }
  if (height <= 0 || !Number.isInteger(height)) {
    throw new Error(
      `ChoreoVideoFocus: preview result height must be a positive integer, got ${height}.`,
    );
  }

  // Reject negative, non-finite, or out-of-domain actual time
  if (timeMs < 0 || timeMs > 600_000) {
    throw new Error(
      `ChoreoVideoFocus: preview result timeMs must be 0–600000, got ${timeMs}.`,
    );
  }

  return { uri, width, height, timeMs };
}

function normalizeExportResult(
  value: unknown,
  request: FocusExportRequest,
): FocusExportResult {
  const result = asRecord(value);
  const uri = requiredString(result.uri, "export result.uri");
  const width = requiredFiniteNumber(result.width, "export result.width");
  const height = requiredFiniteNumber(result.height, "export result.height");
  const durationMs = requiredFiniteNumber(
    result.durationMs,
    "export result.durationMs",
  );

  if (!uri.startsWith("file://") || !uri.toLowerCase().endsWith(".mp4")) {
    throw new Error(
      "ChoreoVideoFocus: export result uri must be a local file MP4.",
    );
  }
  if (
    !Number.isInteger(width) ||
    width <= 0 ||
    width % 2 !== 0 ||
    width > 2560
  ) {
    throw new Error(
      "ChoreoVideoFocus: export result width must be a positive even integer at most 2560.",
    );
  }
  if (
    !Number.isInteger(height) ||
    height <= 0 ||
    height % 2 !== 0 ||
    height > 2560
  ) {
    throw new Error(
      "ChoreoVideoFocus: export result height must be a positive even integer at most 2560.",
    );
  }
  if (durationMs <= 0 || durationMs > 600_000) {
    throw new Error(
      "ChoreoVideoFocus: export result durationMs must be within (0, 600000].",
    );
  }
  if (
    request.aspectRatio === "9:16" &&
    (width > 1440 || height > 2560 || width * 16 !== height * 9)
  ) {
    throw new Error(
      "ChoreoVideoFocus: export result for 9:16 must preserve 9:16 geometry within 1440x2560.",
    );
  }

  return { uri, width, height, durationMs };
}

export function createChoreoVideoFocusUnavailableError(): Error {
  return new Error(
    "ChoreoVideoFocus native module is unavailable. Install an iOS development build with the local ChoreoVideoFocus Expo module; Expo Go, web, and Docker cannot run offline native video focus.",
  );
}

// ── Test seam ─────────────────────────────────────────────────

let _testOverrideModule: ChoreoVideoFocusNativeModule | null = null;

export function __setTestModule(
  module: ChoreoVideoFocusNativeModule | null,
): void {
  _testOverrideModule = module;
}

// ── Module loading ────────────────────────────────────────────

function loadChoreoVideoFocus(): ChoreoVideoFocusNativeModule {
  if (_testOverrideModule) {
    return _testOverrideModule;
  }
  try {
    const expoModulesCore = require("expo-modules-core") as {
      requireNativeModule?: (
        moduleName: string,
      ) => ChoreoVideoFocusNativeModule;
    };
    const module = expoModulesCore.requireNativeModule?.("ChoreoVideoFocus");
    if (!module) {
      throw createChoreoVideoFocusUnavailableError();
    }
    return module;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("iOS development build")
    ) {
      throw error;
    }
    throw createChoreoVideoFocusUnavailableError();
  }
}

function tryLoadChoreoVideoFocus(): ChoreoVideoFocusNativeModule | null {
  try {
    return loadChoreoVideoFocus();
  } catch {
    return null;
  }
}

// ── Valid review reasons ──────────────────────────────────────

const VALID_REVIEW_REASONS: ReadonlySet<string> = new Set([
  "target_lost",
  "identity_uncertain",
  "target_face_uncertain",
  "face_track_gap",
]);

// ── Normalizers ───────────────────────────────────────────────

function normalizeCapabilities(
  value: unknown,
): ChoreoVideoFocusCapabilities {
  const cap = asRecord(value);
  return {
    platform: requiredString(cap.platform, "capabilities.platform"),
    engine: requiredString(cap.engine, "capabilities.engine"),
    maxDurationSeconds: requiredFiniteNumber(
      cap.maxDurationSeconds,
      "capabilities.maxDurationSeconds",
    ),
    maxInputLongEdge: requiredFiniteNumber(
      cap.maxInputLongEdge,
      "capabilities.maxInputLongEdge",
    ),
    maxOutputLongEdge: requiredFiniteNumber(
      cap.maxOutputLongEdge,
      "capabilities.maxOutputLongEdge",
    ),
    aspectRatios: requiredStringArray(
      cap.aspectRatios,
      "capabilities.aspectRatios",
    ),
    processingLocation: requiredString(
      cap.processingLocation,
      "capabilities.processingLocation",
    ),
  };
}

function normalizeAnalysisResult(
  value: unknown,
  expected: { jobId: string; durationMs?: number; sampleFps?: number },
): FocusAnalysisResult {
  const result = asRecord(value);
  if (!Array.isArray(result.reviewIntervals)) {
    throw new Error(
      "ChoreoVideoFocus: native result has invalid reviewIntervals field (expected an array).",
    );
  }
  const jobId = requiredString(result.jobId, "result.jobId");
  const analysisUri = requiredString(
      result.analysisUri,
      "result.analysisUri",
    );
  const durationMs = requiredFiniteNumber(
      result.durationMs,
      "result.durationMs",
    );
  const sampleFps = requiredFiniteNumber(
      result.sampleFps,
      "result.sampleFps",
    );
  const reviewIntervals = result.reviewIntervals.map(normalizeReviewInterval);
  if (jobId !== expected.jobId) {
    throw new Error("ChoreoVideoFocus: native analysis jobId does not match request.");
  }
  if (!isFileUri(analysisUri)) {
    throw new Error("ChoreoVideoFocus: native analysis URI must be a local file.");
  }
  if (durationMs <= 0 || durationMs > 600_000) {
    throw new Error("ChoreoVideoFocus: native analysis durationMs is outside the supported range.");
  }
  if (expected.durationMs !== undefined && expected.durationMs > 600_000) {
    throw new Error("ChoreoVideoFocus: analysis request durationMs is outside the supported range.");
  }
  if (sampleFps <= 0 || sampleFps > 10 ||
      (expected.sampleFps !== undefined && sampleFps !== expected.sampleFps)) {
    throw new Error("ChoreoVideoFocus: native analysis sampleFps does not match request.");
  }
  if (reviewIntervals.some((interval) =>
    interval.startMs < 0 ||
    interval.endMs < interval.startMs ||
    interval.endMs > durationMs
  )) {
    throw new Error("ChoreoVideoFocus: native analysis has an invalid review interval.");
  }
  return {
    jobId,
    analysisUri,
    durationMs,
    sampleFps,
    targetTrackId: requiredString(
      result.targetTrackId,
      "result.targetTrackId",
    ),
    reviewIntervals,
  };
}

function normalizeReviewInterval(
  value: unknown,
): FocusAnalysisResult["reviewIntervals"][number] {
  const interval = asRecord(value);
  const reason = requiredString(interval.reason, "reviewInterval.reason");
  if (!VALID_REVIEW_REASONS.has(reason)) {
    throw new Error(
      `ChoreoVideoFocus: native result has invalid review reason "${reason}". Expected one of: ${[...VALID_REVIEW_REASONS].join(", ")}.`,
    );
  }
  return {
    id: requiredString(interval.id, "reviewInterval.id"),
    startMs: requiredFiniteNumber(
      interval.startMs,
      "reviewInterval.startMs",
    ),
    endMs: requiredFiniteNumber(
      interval.endMs,
      "reviewInterval.endMs",
    ),
    reason: reason as FocusReviewReason,
    resolved: requiredBoolean(interval.resolved, "reviewInterval.resolved"),
    mandatory: requiredBoolean(interval.mandatory, "reviewInterval.mandatory"),
  };
}

function normalizeProgressEvent(value: unknown): FocusProgressEvent {
  const event = asRecord(value);
  return {
    jobId: requiredString(event.jobId, "progress.jobId"),
    phase: requiredProgressPhase(event.phase),
    processedMs: requiredFiniteNumber(
      event.processedMs,
      "progress.processedMs",
    ),
    durationMs: requiredFiniteNumber(
      event.durationMs,
      "progress.durationMs",
    ),
  };
}

function requiredProgressPhase(
  value: unknown,
): FocusProgressEvent["phase"] {
  if (
    value !== "analysis" &&
    value !== "preview" &&
    value !== "export"
  ) {
    throw new Error(
      `ChoreoVideoFocus: native progress event has invalid phase "${String(value)}". Expected "analysis", "preview", or "export".`,
    );
  }
  return value;
}

// ── Helpers ───────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(
      `ChoreoVideoFocus: native result missing required field "${label}".`,
    );
  }
  return value;
}

function requiredFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(
      `ChoreoVideoFocus: native result missing required field "${label}".`,
    );
  }
  return value;
}

function requiredBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(
      `ChoreoVideoFocus: native result has non-boolean value for "${label}".`,
    );
  }
  return value;
}

function requiredStringArray(value: unknown, label: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error(
      `ChoreoVideoFocus: native result missing required field "${label}".`,
    );
  }
  return value as string[];
}
