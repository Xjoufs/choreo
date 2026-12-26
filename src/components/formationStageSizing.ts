const MAX_STAGE_SIZE = 760;
const HORIZONTAL_MARGIN = 24;
const MAX_HEIGHT_RATIO = 0.72;

export function getFormationStageSize(
  windowWidth: number,
  windowHeight: number,
): number {
  return Math.max(
    0,
    Math.min(
      MAX_STAGE_SIZE,
      windowWidth - HORIZONTAL_MARGIN,
      windowHeight * MAX_HEIGHT_RATIO,
    ),
  );
}

/**
 * 编辑页舞台的宽高比（宽 ÷ 高）。2026-11-25 起是 1：和复核、同步播放、一览一样是方的。
 * 以前是 1.75（宽矩形），同一个队形在编辑页和别处疏密不同，「圆形」预设哪边都不圆。
 * 舞台坐标前后左右本来就是同一把尺（0–100），方的才不变形。
 */
export const WORKSPACE_STAGE_ASPECT = 1;
/** 编辑页网格每边的格数（每格 10 个舞台单位）；吸附落在格线交点上。 */
export const WORKSPACE_GRID_DIVISIONS = 10;
/**
 * 编辑页圆点希望的屏幕半径（点）。舞台小的时候按它放大圆点，手指才点得中。
 * 2026-12-23 从 9 加到 12：直径 18 的圆点手指一盖就看不见落在哪，里面的编号只有 8 号字，低于 12 号字的下限。
 */
export const WORKSPACE_MARKER_RADIUS_PT = 12;

/** 挤的时候圆点不小于这个半径（点）：2026-12-23 以前所有人都是这么大。 */
const WORKSPACE_MARKER_MIN_RADIUS_PT = 9;

/**
 * 舞台宽 width 点时，圆点（画布里半径 2.3 个单位）要放大多少倍才有 WORKSPACE_MARKER_RADIUS_PT 那么大；不缩小，最多放大到 3 倍。
 * nearestGap：这个队形里站得最近的两个人隔多远（舞台单位）。给了就让圆点不超过这段距离的 45%，
 * 两个挨着的人不会互相盖住编号；但也不小于 WORKSPACE_MARKER_MIN_RADIUS_PT，再挤也要点得中。
 */
export function workspaceMarkerScale(width: number, nearestGap?: number): number {
  if (!(width > 0)) return 1;
  const scaleFor = (radiusPt: number) => Math.max(1, Math.min(3, radiusPt / (width * 0.023)));
  const full = scaleFor(WORKSPACE_MARKER_RADIUS_PT);
  if (nearestGap === undefined || !Number.isFinite(nearestGap)) return full;
  return Math.max(scaleFor(WORKSPACE_MARKER_MIN_RADIUS_PT), Math.min(full, nearestGap * 0.45 / 2.3));
}

/** 一组站位里最近的两个人隔多远（舞台单位）；不到两个人时没有这个数。 */
export function nearestDancerGap(dancers: readonly { x: number; y: number }[]): number | undefined {
  let nearest: number | undefined;
  for (let i = 0; i < dancers.length; i += 1) for (let j = i + 1; j < dancers.length; j += 1) {
    const gap = Math.hypot(dancers[i].x - dancers[j].x, dancers[i].y - dancers[j].y);
    if (nearest === undefined || gap < nearest) nearest = gap;
  }
  return nearest;
}
