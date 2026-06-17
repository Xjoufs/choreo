/** T-019: Project file structure and serialization for save/import/export. */

import type { StagePoint, StageCalibration, Choreography } from "./choreography";
import type { VideoInfo } from "./video";
import type { RecognitionResult } from "./recognition";
import type { CorrectionTool, EditMode, Segment } from "./editor";

/** Top-level project file (versioned JSON, .dance). */
export interface DanceProjectFile {
  /** Schema version (SemVer). */
  version: string;
  /** App version that created this file. */
  appVersion: string;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 last-modified timestamp. */
  modifiedAt: string;
  /** Project metadata. */
  project: ProjectMeta;
  /** Video metadata (null if mock). */
  video: VideoMeta | null;
  /** Stage calibration (null if uncalibrated). */
  calibration: CalibrationMeta | null;
  /** Recognition result snapshot. */
  recognition: RecognitionMeta | null;
  /** Editor state (optional snapshot). */
  editor: EditorMeta;
}

export interface ProjectMeta {
  title: string;
  bpm: number;
  timeSignature: string;
  /** Number of dancers detected. */
  dancerCount: number;
}

export interface VideoMeta {
  uri: string;
  duration: number;
  format: string;
  fileSize?: number;
  width?: number;
  height?: number;
  selectedAt?: string;
}

export interface CalibrationMeta {
  calibrated: boolean;
  corners: [StagePoint, StagePoint, StagePoint, StagePoint];
  targetRect?: [StagePoint, StagePoint, StagePoint, StagePoint];
  sourceSize: { width: number; height: number };
}

export interface RecognitionMeta {
  status: string;
  modelVersion?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  detectionRate?: number;
  processedAt?: string;
  dancerCount: number;
  /** Per-dancer frames snapshot (truncated to 120 frames/dancer). */
  dancers: DancerRecognitionSnapshot[];
}

export interface DancerRecognitionSnapshot {
  dancerId: number;
  label: string;
  averageConfidence: number;
  qualityMark: string;
  frameCount: number;
  /** Sampled frames (max 120 per dancer). */
  frames: FrameSnapshot[];
  /** AI path as SVG path string. */
  aiPath: string;
}

export interface FrameSnapshot {
  frameIndex: number;
  timestamp: number;
  position: StagePoint;
  confidence: number;
}

export interface EditorMeta {
  confirmedIds: number[];
  correctionPointsMap: Record<number, StagePoint[]>;
  correctedPathsMap: Record<number, string[]>;
  beatMarkers: number[];
  /** Last editor beat position. */
  lastBeat: number;
  /** Last editor segment. */
  lastSegment: Segment;
  selectedId: number;
  editMode: EditMode;
  correctionTool: CorrectionTool;
  pathStrength: number;
  visible: boolean;
  solo: boolean;
  currentTime: number;
  playbackSpeed: number;
}
