export type FocusJobStatus =
  | "selectingVideo"
  | "selectingTarget"
  | "analyzing"
  | "needsReview"
  | "readyToExport"
  | "exporting"
  | "completed"
  | "cancelled"
  | "failed";

export type FocusTrackingState = "new" | "tracked" | "reacquired" | "lost";
export type FocusReviewReason =
  | "target_lost"
  | "identity_uncertain"
  | "target_face_uncertain"
  | "face_track_gap";
export type FocusAspectRatio = "source" | "9:16";

export interface FocusPoint {
  x: number;
  y: number;
}

export interface FocusBBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface FocusImageSize {
  width: number;
  height: number;
}

export interface FocusReviewInterval {
  id: string;
  startMs: number;
  endMs: number;
  reason: FocusReviewReason;
  resolved: boolean;
  mandatory: boolean;
}

export interface FocusTargetSample {
  timeMs: number;
  bbox: FocusBBox;
  confidence: number;
  state: FocusTrackingState;
}

export interface FocusFaceMaskSample {
  trackId: string;
  timeMs: number;
  bbox: FocusBBox;
  confidence: number;
  targetAssociation: boolean;
}

export interface FocusCropSample {
  timeMs: number;
  crop: FocusBBox;
}

export interface FocusAnalysisRequest {
  jobId: string;
  uri: string;
  durationMs: number;
  targetTimestampMs: number;
  targetPoint: FocusPoint;
  sampleFps: number;
}

export interface FocusAnalysisResult {
  jobId: string;
  analysisUri: string;
  durationMs: number;
  sampleFps: number;
  targetTrackId: string;
  reviewIntervals: FocusReviewInterval[];
}

export interface FocusTargetCorrection {
  timeMs: number;
  point: FocusPoint;
}

export interface FocusPreviewRequest {
  jobId: string;
  uri: string;
  analysisUri: string;
  timeMs: number;
  aspectRatio: FocusAspectRatio;
}

export interface FocusPreviewResult {
  uri: string;
  width: number;
  height: number;
  timeMs: number;
}

export interface FocusExportRequest {
  jobId: string;
  uri: string;
  analysisUri: string;
  aspectRatio: FocusAspectRatio;
  maxLongEdge: 2560;
  anonymization: "mosaic";
  preserveAudio: true;
}

export interface FocusExportResult {
  uri: string;
  width: number;
  height: number;
  durationMs: number;
}

export interface FocusProgressEvent {
  jobId: string;
  phase: "analysis" | "preview" | "export";
  processedMs: number;
  durationMs: number;
}
