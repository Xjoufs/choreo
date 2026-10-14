/**
 * stageCoords.ts — Stage coordinate system utilities.
 *
 * Purpose:
 *   All interactive choreography editing works in a SINGLE coordinate space:
 *   the stage viewBox (0–100). Screen touches are mapped to viewBox via
 *   screenToStage(). Hit detection, drag updates, and SVG rendering all
 *   use the same viewBox coordinates — no secondary mapping.
 *
 * Calibration scope:
 *   Calibration (T-018) is for converting video-pixel coordinates to
 *   stage viewBox space. It is NOT applied to coordinates already in
 *   viewBox space. Correction points, paths, and dancer positions are
 *   always stored and rendered in viewBox (0–100).
 */

import type { StagePoint, StageCalibration } from "../types";

/** Hit threshold for tapping correction points (in viewBox units). */
export const HIT_THRESHOLD = 4;

/** Layout info captured via onLayout for screen-to-viewBox mapping. */
export interface StageLayout {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function nativePagePointToNormalizedStage(
  pageX: number,
  pageY: number,
  layout: StageLayout,
): StagePoint | null {
  if (
    !Number.isFinite(pageX) ||
    !Number.isFinite(pageY) ||
    !Number.isFinite(layout.x) ||
    !Number.isFinite(layout.y) ||
    !Number.isFinite(layout.width) ||
    !Number.isFinite(layout.height) ||
    layout.width <= 0 ||
    layout.height <= 0
  ) {
    return null;
  }

  const x = (pageX - layout.x) / layout.width;
  const y = (pageY - layout.y) / layout.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

/**
 * Map absolute screen coordinates to the Stage SVG viewBox (0–100) coordinate space.
 * Clamps values to [0, 100].
 */
export function screenToStage(
  screenX: number,
  screenY: number,
  layout: StageLayout,
): StagePoint {
  const x = ((screenX - layout.x) / layout.width) * 100;
  const y = ((screenY - layout.y) / layout.height) * 100;
  return {
    x: Math.round(Math.max(0, Math.min(100, x)) * 100) / 100,
    y: Math.round(Math.max(0, Math.min(100, y)) * 100) / 100,
  };
}

/* ─── Video → Stage Coordinate Mapping (T-018) ────────── */

/**
 * Default linear mapping: video pixels → stage coords (0–100).
 * Assumes the entire video frame corresponds to the full stage area.
 * Used when no calibration data is available.
 */
export function defaultVideoToStage(
  videoX: number,
  videoY: number,
  videoWidth: number,
  videoHeight: number,
): StagePoint {
  return {
    x: Math.round(Math.max(0, Math.min(100, (videoX / videoWidth) * 100)) * 100) / 100,
    y: Math.round(Math.max(0, Math.min(100, (videoY / videoHeight) * 100)) * 100) / 100,
  };
}

/** Corners must describe one non-degenerate convex perimeter in tap order. */
export function areValidCalibrationCorners(points: StagePoint[]): boolean {
  if (points.length !== 4 || points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) return false;
  const turns = points.map((a, i) => {
    const b = points[(i + 1) % 4];
    const c = points[(i + 2) % 4];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  return turns.every(turn => turn > 1e-6) || turns.every(turn => turn < -1e-6);
}

/**
 * Solve a 4-point perspective transform (8-DOF homography).
 * Uses the Direct Linear Transform (DLT) method.
 * Returns a 3×3 matrix as a flat array [a,b,c, d,e,f, g,h,1].
 */
function solveHomography(
  src: [StagePoint, StagePoint, StagePoint, StagePoint],
  dst: [StagePoint, StagePoint, StagePoint, StagePoint],
): number[] | null {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const x = src[i].x, y = src[i].y;
    const u = dst[i].x, v = dst[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }

  // Gaussian elimination with partial pivoting (8×9 augmented matrix)
  const n = 8;
  const M: number[][] = A.map((row) => [...row]);

  for (let col = 0; col < n; col++) {
    // Find pivot
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null; // singular
    [M[col], M[pivot]] = [M[pivot], M[col]];

    // Eliminate below
    for (let row = col + 1; row < n; row++) {
      const factor = M[row][col] / M[col][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  // Back substitution
  const h: number[] = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    h[i] = M[i][n];
    for (let j = i + 1; j < n; j++) {
      h[i] -= M[i][j] * h[j];
    }
    h[i] /= M[i][i];
  }

  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Apply a 3×3 homography matrix to a point.
 */
function applyHomography(point: StagePoint, H: number[]): StagePoint {
  const x = point.x, y = point.y;
  const w = H[6] * x + H[7] * y + H[8];
  return {
    x: Math.round(((H[0] * x + H[1] * y + H[2]) / w) * 100) / 100,
    y: Math.round(((H[3] * x + H[4] * y + H[5]) / w) * 100) / 100,
  };
}

/**
 * Map video pixel coordinates to stage coordinates using calibration data.
 * When calibration is available and complete, applies perspective transform.
 * Otherwise falls back to default linear mapping.
 */
export function calibratedVideoToStage(
  videoX: number,
  videoY: number,
  videoWidth: number,
  videoHeight: number,
  calibration: StageCalibration | null,
): StagePoint {
  if (!calibration || !calibration.calibrated || !areValidCalibrationCorners(calibration.corners)) {
    return defaultVideoToStage(videoX, videoY, videoWidth, videoHeight);
  }

  const target = calibration.targetRect ?? [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  const H = solveHomography(calibration.corners, target);
  if (!H) {
    // If homography fails, fall back to linear
    return defaultVideoToStage(videoX, videoY, videoWidth, videoHeight);
  }

  return applyHomography({ x: videoX, y: videoY }, H);
}

/**
 * Create a default calibration preset (identity mapping).
 * Useful as a starting point for manual calibration.
 */
export function createDefaultCalibration(videoWidth: number, videoHeight: number): StageCalibration {
  return {
    calibrated: true,
    corners: [
      { x: 0, y: 0 },
      { x: videoWidth, y: 0 },
      { x: videoWidth, y: videoHeight },
      { x: 0, y: videoHeight },
    ],
    targetRect: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ],
    sourceSize: { width: videoWidth, height: videoHeight },
  };
}

/**
 * Euclidean distance between two viewBox points.
 */
export function stageDistance(a: StagePoint, b: StagePoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Find the index of the nearest correction point within the given threshold.
 * Returns -1 when no point is close enough.
 *
 * @param target  Touch position in viewBox (0–100) space
 * @param points  Array of StagePoint to test against (must be in same space as target)
 * @param threshold  Max distance in viewBox units (default HIT_THRESHOLD)
 */
export function findNearestPointIndex(
  target: StagePoint,
  points: StagePoint[],
  threshold = HIT_THRESHOLD,
): number {
  let nearest = -1;
  let minDist = threshold;
  for (let i = 0; i < points.length; i++) {
    const d = stageDistance(target, points[i]);
    if (d < minDist) {
      minDist = d;
      nearest = i;
    }
  }
  return nearest;
}

/**
 * 将视频像素坐标转换为舞台 0-100 坐标。
 * 统一入口：校准完成时使用四点透视变换，否则使用线性缩放降级。
 *
 * @param videoX      视频像素 x
 * @param videoY      视频像素 y
 * @param videoWidth  视频宽度（像素）
 * @param videoHeight 视频高度（像素）
 * @param calibration 校准数据（可为 null）
 * @returns StagePoint 0-100 坐标
 */
export function videoToStagePoint(
  videoX: number,
  videoY: number,
  videoWidth: number,
  videoHeight: number,
  calibration: StageCalibration | null,
): StagePoint {
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { x: 50, y: 50 }; // 无效尺寸时返回舞台中心
  }
  return calibratedVideoToStage(videoX, videoY, videoWidth, videoHeight, calibration);
}
