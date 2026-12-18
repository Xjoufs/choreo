export type {
  StagePoint,
  StageCalibration,
  Choreography,
} from "./choreography";

export type {
  EditorState,
} from "./editor";

export type {
  VideoInfo,
  VideoStatus,
  VideoError,
  VideoRect,
} from "./video";

export {
  MOCK_VIDEO_INFO,
} from "./video";

export type {
  Formation,
  FormationDancer,
} from "./formation";

export type {
  NativePoseEngine,
  NativePoseTrackingState,
  NativePosePoint,
  NativePoseBBox,
  NativePoseKeypoint,
  NativePosePerson,
  NativePoseFrameDetection,
  NativePoseAnalysisResponse,
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  FormationTransition,
} from "./nativePose";

export type {
  DanceProjectFile,
  ProjectMeta,
  VideoMeta,
  CalibrationMeta,
  EditorMeta,
} from "./project";

export interface MirrorExclusion {
  a: { x: number; y: number };
  b: { x: number; y: number };
  sidePoint: { x: number; y: number };
}
