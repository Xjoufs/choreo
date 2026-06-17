/**
 * T-018 — 舞台校准与二维坐标映射工具
 *
 * 提供两套视频坐标 → 舞台坐标的映射：
 *   1. defaultScreenToStage()      — 纯线性缩放（无校准时的 fallback）
 *   2. calibratedScreenToStage()   — 四点透视变换（校准启用时使用）
 *
 * 透视变换算法：8-DOF 齐次映射，从 4 个源/目标点对求解 8×8 线性方程组。
 */

import type { StagePoint, StageCalibration } from "../types";

/* ════════════════════════════════════════════════════════
 * 1. 默认映射（线性缩放）
 * ════════════════════════════════════════════════════════ */

/**
 * 无校准时的默认坐标映射。
 * 假设视频帧的整个画面就是舞台区域，仅做线性缩放。
 *
 * @param px         视频像素 x
 * @param py         视频像素 y
 * @param videoWidth  视频宽度（像素）
 * @param videoHeight 视频高度（像素）
 * @returns StagePoint 坐标范围 [0, 100]
 */
export function defaultScreenToStage(
  px: number,
  py: number,
  videoWidth: number,
  videoHeight: number,
): StagePoint {
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { x: 50, y: 50 };
  }
  const x = (px / videoWidth) * 100;
  const y = (py / videoHeight) * 100;
  return {
    x: clamp(x),
    y: clamp(y),
  };
}

/**
 * 根据校准数据，将视频像素坐标映射为舞台坐标。
 * 当校准未完成时自动降级为 defaultScreenToStage。
 *
 * @param px          视频像素 x
 * @param py          视频像素 y
 * @param calibration 校准数据（可为 null 或 calibrated===false）
 * @returns StagePoint 坐标范围 [0, 100]
 */
export function calibratedScreenToStage(
  px: number,
  py: number,
  calibration: StageCalibration | null,
): StagePoint {
  if (!calibration || !calibration.calibrated) {
    // 降级为线性缩放
    return defaultScreenToStage(px, py, calibration?.sourceSize.width ?? 1920, calibration?.sourceSize.height ?? 1080);
  }

  const target = calibration.targetRect ?? DEFAULT_TARGET_RECT;
  const transform = getCachedTransform(calibration.corners, target);
  const raw = applyPerspectiveTransform(px, py, transform);
  return {
    x: clamp(raw.x),
    y: clamp(raw.y),
  };
}

/* ════════════════════════════════════════════════════════
 * 2. 透视变换
 * ════════════════════════════════════════════════════════ */

/** 默认目标矩形：四角对应舞台 0-100 的四角 */
const DEFAULT_TARGET_RECT: [StagePoint, StagePoint, StagePoint, StagePoint] = [
  { x: 0, y: 0 },   // P0: upstage-left
  { x: 100, y: 0 },  // P1: upstage-right
  { x: 100, y: 100 }, // P2: downstage-right
  { x: 0, y: 100 },   // P3: downstage-left
];

/** 透视变换 8 参数 [a, b, c, d, e, f, g, h] */
type PerspectiveParams = [number, number, number, number, number, number, number, number];

/**
 * 从 4 个源点对求解透视变换参数。
 * 使用高斯消元法求解 8×8 线性系统。
 *
 * 变换公式：
 *   sx = (a·px + b·py + c) / (g·px + h·py + 1)
 *   sy = (d·px + e·py + f) / (g·px + h·py + 1)
 */
function computePerspectiveTransform(
  src: [StagePoint, StagePoint, StagePoint, StagePoint],
  dst: [StagePoint, StagePoint, StagePoint, StagePoint],
): PerspectiveParams {
  // 构造 8×9 增广矩阵
  const m: number[][] = [];

  for (let i = 0; i < 4; i++) {
    const pxs = src[i].x;
    const pys = src[i].y;
    const sxd = dst[i].x;
    const syd = dst[i].y;

    // 行 2i:   [px, py, 1, 0,  0,  0, -px·sx, -py·sx] = sx
    m.push([pxs, pys, 1, 0, 0, 0, -pxs * sxd, -pys * sxd, sxd]);
    // 行 2i+1: [0,  0,  0, px, py, 1, -px·sy, -py·sy] = sy
    m.push([0, 0, 0, pxs, pys, 1, -pxs * syd, -pys * syd, syd]);
  }

  const result = gaussianElimination(m);
  return result as PerspectiveParams;
}

/**
 * 高斯消元法求解 8×9 增广线性系统。
 * 返回 8 个参数（列向量）。
 */
function gaussianElimination(matrix: number[][]): number[] {
  const n = 8;
  // 深拷贝
  const aug: number[][] = matrix.map((row) => [...row]);

  // 前向消元（部分主元）
  for (let col = 0; col < n; col++) {
    // 选主元
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(aug[row][col]) > Math.abs(aug[maxRow][col])) {
        maxRow = row;
      }
    }
    // 交换行
    [aug[col], aug[maxRow]] = [aug[maxRow], aug[col]];

    const pivot = aug[col][col];
    if (Math.abs(pivot) < 1e-12) {
      // 奇异矩阵——使用单位参数作为回退
      return [1, 0, 0, 0, 1, 0, 0, 0];
    }

    // 消去主元下方
    for (let row = col + 1; row < n; row++) {
      const factor = aug[row][col] / pivot;
      for (let j = col; j <= n; j++) {
        aug[row][j] -= factor * aug[col][j];
      }
    }
  }

  // 回代求解
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = aug[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= aug[i][j] * x[j];
    }
    const pivot = aug[i][i];
    x[i] = Math.abs(pivot) < 1e-12 ? 0 : sum / pivot;
  }

  return x;
}

// 简单的变换缓存：key 由 corners JSON 序列化决定
const transformCache = new Map<string, PerspectiveParams>();

function getCachedTransform(
  src: [StagePoint, StagePoint, StagePoint, StagePoint],
  dst: [StagePoint, StagePoint, StagePoint, StagePoint],
): PerspectiveParams {
  const key = JSON.stringify({ src, dst });
  const cached = transformCache.get(key);
  if (cached) return cached;

  const params = computePerspectiveTransform(src, dst);
  transformCache.set(key, params);
  return params;
}

/**
 * 将透视变换参数应用到单个像素坐标上。
 *
 * @param px     源 x（视频像素）
 * @param py     源 y（视频像素）
 * @param params 透视变换 8 参数
 * @returns      舞台坐标
 */
function applyPerspectiveTransform(
  px: number,
  py: number,
  params: PerspectiveParams,
): StagePoint {
  const [a, b, c, d, e, f, g, h] = params;
  const denom = g * px + h * py + 1;
  if (Math.abs(denom) < 1e-10) {
    // 退化情况，回退到仿射部分
    return { x: a * px + b * py + c, y: d * px + e * py + f };
  }
  return {
    x: (a * px + b * py + c) / denom,
    y: (d * px + e * py + f) / denom,
  };
}

/* ════════════════════════════════════════════════════════
 * 3. 坐标验证
 * ════════════════════════════════════════════════════════ */

/**
 * 验证四点能否构成凸四边形（可用的校准区域）。
 * 返回 true 表示四点构成有效的凸四边形。
 *
 * 检测方法：叉积符号一致性检验。
 * 如果所有相邻边的叉积同号（顺时针或逆时针），则为凸四边形。
 */
export function validateCorners(
  corners: [StagePoint, StagePoint, StagePoint, StagePoint],
): boolean {
  const pts = corners;
  let sign = 0;

  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const k = (i + 2) % 4;

    const dx1 = pts[j].x - pts[i].x;
    const dy1 = pts[j].y - pts[i].y;
    const dx2 = pts[k].x - pts[j].x;
    const dy2 = pts[k].y - pts[j].y;

    const cross = dx1 * dy2 - dy1 * dx2;

    if (Math.abs(cross) < 1e-10) continue; // 共线点，跳过

    if (sign === 0) {
      sign = cross > 0 ? 1 : -1;
    } else if ((cross > 0 ? 1 : -1) !== sign) {
      return false; // 叉积符号变化 → 非凸
    }
  }

  return true;
}

/* ════════════════════════════════════════════════════════
 * 4. 内部工具
 * ════════════════════════════════════════════════════════ */

function clamp(value: number, min = 0, max = 100): number {
  return Math.round(Math.max(min, Math.min(max, value)) * 100) / 100;
}
