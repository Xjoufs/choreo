/** A point on the stage grid (0–100 coordinate space). */
export interface StagePoint {
  x: number;
  y: number;
}

/**
 * Video-to-stage coordinate calibration data.
 * Pairs 4 video-frame corner points with their corresponding stage coordinates.
 * When calibrated (calibrated === true), use perspective transform;
 * otherwise fall back to linear scaling.
 */
export interface StageCalibration {
  /** Whether calibration is complete (all 4 corners are marked). */
  calibrated: boolean;
  /** Video-frame corner pixel coords in order:
   *   P0=upstage-left, P1=upstage-right, P2=downstage-right, P3=downstage-left */
  corners: [StagePoint, StagePoint, StagePoint, StagePoint];
  /** Target stage coords for each corner.
   *  Defaults to [(0,0), (100,0), (100,100), (0,100)] when omitted. */
  targetRect?: [StagePoint, StagePoint, StagePoint, StagePoint];
  /** Source video dimensions at calibration time. */
  sourceSize: { width: number; height: number };
}

import type { VideoInfo, VideoStatus, VideoError } from "./video";
import type { Formation } from "./formation";
import type { FormationMarker } from "./formationMarker";

/** 项目里会存盘的内容：标题和队形序列。 */
export interface Choreography {
  title: string;

  /** 视频元数据（可选） */
  videoInfo?: VideoInfo;
  /** 视频加载状态（可选） */
  videoStatus?: VideoStatus;
  /** 错误详情（可选） */
  videoError?: VideoError;

  /** 队形序列（新模型核心） */
  formations: Formation[];
  /** Video timeline keyframes for batch AI formation drafting. */
  formationMarkers: FormationMarker[];
}
