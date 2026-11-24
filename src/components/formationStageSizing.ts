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
/** 编辑页圆点希望的屏幕半径（点）。舞台小的时候按它放大圆点，手指才点得中。 */
export const WORKSPACE_MARKER_RADIUS_PT = 9;

/** 舞台宽 width 点时，圆点（画布里半径 2.3 个单位）要放大多少倍才有 WORKSPACE_MARKER_RADIUS_PT 那么大；不缩小，最多放大到 2 倍。 */
export function workspaceMarkerScale(width: number): number {
  if (!(width > 0)) return 1;
  return Math.max(1, Math.min(2, WORKSPACE_MARKER_RADIUS_PT / (width * 0.023)));
}
