import type { StagePoint } from "../types";

export type CalibrationQualitySeverity = "ok" | "warning" | "error";

export type CalibrationQualityWarningCode =
  | "not_four_points"
  | "invalid_point"
  | "point_out_of_bounds"
  | "points_too_close"
  | "area_too_small"
  | "point_order_crossed"
  | "point_order_suspect";

export interface CalibrationQualityWarning {
  code: CalibrationQualityWarningCode;
  message: string;
}

export interface CalibrationQualityResult {
  valid: boolean;
  severity: CalibrationQualitySeverity;
  warnings: CalibrationQualityWarning[];
}

export interface CalibrationSourceSize {
  width: number;
  height: number;
}

const MIN_AREA_RATIO = 0.03;
const MIN_DISTANCE_RATIO = 0.02;
const MIN_DISTANCE_PX = 12;

export function validateVideoCalibrationCorners(
  corners: ReadonlyArray<StagePoint>,
  sourceSize?: CalibrationSourceSize | null,
): CalibrationQualityResult {
  const warnings: CalibrationQualityWarning[] = [];

  if (corners.length !== 4) {
    warnings.push({
      code: "not_four_points",
      message: "需要按 1 左后 / 2 右后 / 3 右前 / 4 左前 点满四个校准点。",
    });
    return buildResult(warnings);
  }

  if (corners.some((point) => !isFinitePoint(point))) {
    warnings.push({
      code: "invalid_point",
      message: "校准点坐标无效，请重新校准。",
    });
  }

  if (
    sourceSize &&
    corners.some(
      (point) =>
        point.x < 0 ||
        point.y < 0 ||
        point.x > sourceSize.width ||
        point.y > sourceSize.height,
    )
  ) {
    warnings.push({
      code: "point_out_of_bounds",
      message: "有校准点落在视频画面外，请重新点选。",
    });
  }

  const minDistance = getMinimumAllowedDistance(corners, sourceSize);
  if (hasPointsTooClose(corners, minDistance)) {
    warnings.push({
      code: "points_too_close",
      message: "校准点之间距离过近，请把四个点放在舞台地面的四个角。",
    });
  }

  if (polygonArea(corners) < getMinimumAllowedArea(corners, sourceSize)) {
    warnings.push({
      code: "area_too_small",
      message: "校准区域太小，透视映射会不稳定，请重新覆盖完整舞台地面。",
    });
  }

  if (segmentsIntersect(corners[0], corners[1], corners[2], corners[3]) ||
      segmentsIntersect(corners[1], corners[2], corners[3], corners[0])) {
    warnings.push({
      code: "point_order_crossed",
      message: "四点连线发生交叉，请按 1 左后 / 2 右后 / 3 右前 / 4 左前 的顺序重校准。",
    });
  }

  if (looksLikeOrderIsReversed(corners)) {
    warnings.push({
      code: "point_order_suspect",
      message: "校准点顺序可能不对；推荐顺序是 1 左后 / 2 右后 / 3 右前 / 4 左前。",
    });
  }

  return buildResult(warnings);
}

export function formatCalibrationWarnings(
  result: CalibrationQualityResult,
): string {
  return result.warnings.map((warning) => `- ${warning.message}`).join("\n");
}

function buildResult(
  warnings: CalibrationQualityWarning[],
): CalibrationQualityResult {
  const hasError = warnings.some((warning) => warning.code !== "point_order_suspect");
  if (hasError) {
    return { valid: false, severity: "error", warnings };
  }
  if (warnings.length > 0) {
    return { valid: true, severity: "warning", warnings };
  }
  return { valid: true, severity: "ok", warnings };
}

function isFinitePoint(point: StagePoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function distance(a: StagePoint, b: StagePoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function hasPointsTooClose(
  points: ReadonlyArray<StagePoint>,
  minDistance: number,
): boolean {
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (distance(points[i], points[j]) < minDistance) {
        return true;
      }
    }
  }
  return false;
}

function getMinimumAllowedDistance(
  points: ReadonlyArray<StagePoint>,
  sourceSize?: CalibrationSourceSize | null,
): number {
  if (sourceSize) {
    const diagonal = Math.sqrt(sourceSize.width ** 2 + sourceSize.height ** 2);
    return Math.max(MIN_DISTANCE_PX, diagonal * MIN_DISTANCE_RATIO);
  }
  const bounds = getBounds(points);
  const diagonal = Math.sqrt(bounds.width ** 2 + bounds.height ** 2);
  return Math.max(MIN_DISTANCE_PX, diagonal * MIN_DISTANCE_RATIO);
}

function getMinimumAllowedArea(
  points: ReadonlyArray<StagePoint>,
  sourceSize?: CalibrationSourceSize | null,
): number {
  if (sourceSize) {
    return sourceSize.width * sourceSize.height * MIN_AREA_RATIO;
  }
  const bounds = getBounds(points);
  return bounds.width * bounds.height * MIN_AREA_RATIO;
}

function getBounds(points: ReadonlyArray<StagePoint>): {
  width: number;
  height: number;
} {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

function polygonArea(points: ReadonlyArray<StagePoint>): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const current = points[i];
    const next = points[(i + 1) % points.length];
    sum += current.x * next.y - next.x * current.y;
  }
  return Math.abs(sum) / 2;
}

function segmentsIntersect(
  a: StagePoint,
  b: StagePoint,
  c: StagePoint,
  d: StagePoint,
): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

function orientation(a: StagePoint, b: StagePoint, c: StagePoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function looksLikeOrderIsReversed(points: ReadonlyArray<StagePoint>): boolean {
  const [leftBack, rightBack, rightFront, leftFront] = points;
  const backEdgeIsLeftToRight = leftBack.x < rightBack.x;
  const frontEdgeIsRightToLeft = rightFront.x > leftFront.x;
  const leftEdgeMovesForward = leftFront.y > leftBack.y;
  const rightEdgeMovesForward = rightFront.y > rightBack.y;
  return !(
    backEdgeIsLeftToRight &&
    frontEdgeIsRightToLeft &&
    leftEdgeMovesForward &&
    rightEdgeMovesForward
  );
}
