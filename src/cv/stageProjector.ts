/**
 * 画面里的一个点站在舞台哪里。先用手动校准；没校准就用从舞者估计的地面透视（groundPlane.ts）；
 * 估计不出来（样本太少）才按画面比例。算队形、匿名队形和走位线都从这里换算，同一个人在三处落在同一点。
 */
import type { StageCalibration, StagePoint } from "../types";
import type { NativePoseFrameDetection } from "../types/nativePose";
import { calibratedStageProjection, videoToStagePoint } from "../utils/stageCoords";
import { MAX_UNITS_PER_BODY, estimateGroundPlane, groundToStage, groundToStageUnclamped, type GroundPlane } from "./groundPlane";

interface ImageSize { width: number; height: number }

export interface StageProjector {
  /** 舞台上一个人高多少格；没有地面估计时按上限算。 */
  unitsPerBody: number;
  /** 画面像素 → 舞台坐标，夹在 0–100、取两位小数。 */
  toStage(x: number, y: number, size: ImageSize): StagePoint;
  /** 同上但不夹边，给认形状用；点落在标定地面的消失线上或另一侧时投影没有意义，返回 null。 */
  toStageUnclamped(x: number, y: number, size: ImageSize): StagePoint | null;
}

/** ground 给抽样帧就现估地面，也可以给已经估好的（null = 估不出来）；手动校准过时不看它。 */
export function stageProjectorOf(
  calibration: StageCalibration | null,
  ground: NativePoseFrameDetection[] | GroundPlane | null,
): StageProjector {
  if (calibration?.calibrated) {
    return {
      unitsPerBody: MAX_UNITS_PER_BODY,
      toStage: (x, y, size) => videoToStagePoint(x, y, size.width, size.height, calibration),
      toStageUnclamped: (x, y) => calibratedStageProjection(x, y, calibration),
    };
  }
  const plane = Array.isArray(ground) ? estimateGroundPlane(ground) : ground;
  if (plane) {
    return {
      unitsPerBody: plane.unitsPerBody,
      toStage: (x, y, size) => groundToStage(plane, x, y, size.height),
      toStageUnclamped: (x, y, size) => groundToStageUnclamped(plane, x, y, size.height),
    };
  }
  return {
    unitsPerBody: MAX_UNITS_PER_BODY,
    toStage: (x, y, size) => videoToStagePoint(x, y, size.width, size.height, null),
    toStageUnclamped: (x, y, size) => ({ x: (x / size.width) * 100, y: (y / size.height) * 100 }),
  };
}
