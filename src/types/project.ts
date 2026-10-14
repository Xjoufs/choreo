/** T-019: Project file structure and serialization for save/import/export. */

import type { StagePoint, StageCalibration, Choreography } from "./choreography";
import type { Formation } from "./formation";
import type { FormationMarker } from "./formationMarker";
import type { AutoFormationAnalysisRun, FormationTransition } from "./nativePose";
import type { VideoInfo } from "./video";
import type { EditMode, Segment } from "./editor";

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

  /** 队形序列（新模型核心，v2 数据） */
  formations: Formation[];
  /** Timeline markers used to batch-generate formation drafts. */
  formationMarkers?: FormationMarker[];
  /** Offline native auto-analysis metadata for generated formations. */
  autoAnalysis?: AutoFormationAnalysisRun | null;
  /** Pending analysis that has not replaced the applied formation sequence. */
  analysisPreview?: AutoFormationAnalysisRun | null;
  /** Sequence selected for review when reopening the project. */
  reviewSource?: "current" | "preview";
  /** Transition intervals between adjacent generated formations. */
  formationTransitions?: FormationTransition[];
}

export interface ProjectMeta {
  title: string;
  bpm: number;
  timeSignature: string;
  /** Number of dancers detected. */
  dancerCount: number;
}

export interface VideoMeta {
  uri?: string;
  mediaPath?: string;
  requiresRelink?: boolean;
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
  /** Per-dancer frames snapshot (完整帧数据). */
  dancers: DancerRecognitionSnapshot[];
}

export interface DancerRecognitionSnapshot {
  dancerId: number;
  label: string;
  averageConfidence: number;
  qualityMark: string;
  frameCount: number;
  /** 完整帧数据 */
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
  pathStrength: number;
  visible: boolean;
  solo: boolean;
  currentTime: number;
  playbackSpeed: number;
}
