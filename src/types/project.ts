/** T-019: Project file structure and serialization for save/import/export. */

import type { StagePoint, StageCalibration, Choreography } from "./choreography";
import type { Formation } from "./formation";
import type { AutoFormationAnalysisRun, FormationTransition } from "./nativePose";
import type { VideoError, VideoInfo, VideoStatus } from "./video";
import type { MirrorExclusion } from "./index";

/** 复核页看的是哪一份：已采用的（current）还是还没采用的识别结果（preview）。 */
export type ReviewSource = "current" | "preview";

/**
 * 内存里的项目草稿：会写进项目文件的那部分内容。
 * ChoreographyState 在它上面加版本号、选中、撤销历史等只在内存里的东西。
 */
/**
 * 「换成新的」时被换下来的那一份（主人 2026-12-25：换完能撤销；盲审第七轮 3.3 / 4.8：点「好」以后就再也找不回来）。
 * 只留最近换下来的一份，随时能和现在的互换；自己排的作品没有识别结果，autoAnalysis 是 null。
 */
export interface ReplacedWork {
  formations: Formation[];
  autoAnalysis: AutoFormationAnalysisRun | null;
  formationTransitions: FormationTransition[];
}

/**
 * 点到一半的点名（主人 2026-12-25：点名每点完一次就存，退出再打开接着点；盲审第七轮 1.4）。
 * 有它就能接着点；出了识别结果、换了视频、选了「重新点名」就清掉。只在自己手机上留着，发给别人的副本没有。
 */
export interface UnfinishedNaming {
  /** 这几次点名是按几位舞者点的。 */
  expectedPeople: number;
  /** 已经点完的每一次，按点的先后；至少一次。 */
  clicks: NonNullable<NonNullable<AutoFormationAnalysisRun["identity"]>["clicks"]>;
  /** 用户「换一个」跳过的、取不出画面的时刻：接着点时不再拿出来。 */
  skipped: number[];
  /** 点名时画的镜子线。 */
  mirrorExclusion: MirrorExclusion | null;
  /** 用户说了就用这几次（「直接推断」「就用这几次开始推断」）：接着做时直接去推断，不再要他补点。 */
  finished: boolean;
}

export interface ProjectDraft {
  projectId: string;
  projectCreatedAt: string;
  choreography: Choreography;
  /** 视频元数据 */
  videoInfo: VideoInfo | null;
  /** Persistent description retained when the playable video is unavailable. */
  videoMetadata?: VideoMeta | null;
  /** 舞台校准数据（视频→舞台坐标映射，T-018） */
  calibration: StageCalibration | null;
  /** Last offline native auto-analysis run used to create formations. */
  autoAnalysis: AutoFormationAnalysisRun | null;
  analysisPreview: AutoFormationAnalysisRun | null;
  reviewSource: ReviewSource;
  /** Transition intervals between adjacent generated formations. */
  formationTransitions: FormationTransition[];
  replacedWork?: ReplacedWork | null;
  unfinishedNaming?: UnfinishedNaming | null;
}

/** 从项目文件（或新建模板）换进内存的一份内容：RESTORE_PROJECT_DATA 的 payload。 */
export interface ProjectRestoreData {
  projectId?: string;
  projectCreatedAt?: string;
  isSaved?: boolean;
  isDemo?: boolean;
  project?: Pick<Choreography, "title">;
  analysisPreview?: AutoFormationAnalysisRun | null;
  reviewSource?: ReviewSource;
  videoInfo: VideoInfo | null;
  videoMetadata?: VideoMeta | null;
  videoStatus: VideoStatus;
  /** Set when the project's video is known to be missing at restore time. */
  videoError?: VideoError;
  calibration: StageCalibration | null;
  formations: Formation[];
  autoAnalysis?: AutoFormationAnalysisRun | null;
  formationTransitions?: FormationTransition[];
  replacedWork?: ReplacedWork | null;
  unfinishedNaming?: UnfinishedNaming | null;
  selectedFormationId: string | null;
}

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
  /** Offline native auto-analysis metadata for generated formations. */
  autoAnalysis?: AutoFormationAnalysisRun | null;
  /** Pending analysis that has not replaced the applied formation sequence. */
  analysisPreview?: AutoFormationAnalysisRun | null;
  /** Sequence selected for review when reopening the project. */
  reviewSource?: ReviewSource;
  /** Transition intervals between adjacent generated formations. */
  formationTransitions?: FormationTransition[];
  /** 「换成新的」换下来的那一份（2026-12-25 起；没换过、旧文件、分享出去的副本没有）。 */
  replacedWork?: ReplacedWork | null;
  /** 点到一半的点名（2026-12-25 起；没点过、已经出了结果、旧文件、分享出去的副本没有）。 */
  unfinishedNaming?: UnfinishedNaming | null;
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
  /** 见 VideoInfo.scanned。只存在本机，不随 .dance 文件带走（逐帧结果不在文件里）。 */
  scanned?: boolean;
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
