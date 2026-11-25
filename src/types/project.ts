/** T-019: Project file structure and serialization for save/import/export. */

import type { StagePoint, StageCalibration, Choreography } from "./choreography";
import type { Formation } from "./formation";
import type { FormationMarker } from "./formationMarker";
import type { AutoFormationAnalysisRun, FormationTransition } from "./nativePose";
import type { VideoInfo } from "./video";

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
  /** 轨迹时代的识别快照，现在恒为 null；只为旧版 App 能读新文件而保留这个键。 */
  recognition: null;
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
  /** 轨迹时代的字段，现在恒为 120 / "4/4"，读入时忽略。 */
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

/**
 * 项目文件里的 editor 段。真正有用的只有 currentTime 和 playbackSpeed；
 * 其余字段是轨迹时代留下的，现在写固定值（见 projectStorage.ts 的 LEGACY_EDITOR_FIELDS）、读入时忽略，
 * 只为 0.1.0 格式的旧版 App 还能打开新文件。升到下一个文件格式时一起删掉。
 */
export interface EditorMeta {
  currentTime: number;
  playbackSpeed: number;
  confirmedIds: number[];
  correctionPointsMap: Record<number, StagePoint[]>;
  correctedPathsMap: Record<number, string[]>;
  beatMarkers: number[];
  lastBeat: number;
  lastSegment: string;
  selectedId: number;
  editMode: string;
  pathStrength: number;
  visible: boolean;
  solo: boolean;
}
