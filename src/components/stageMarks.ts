/**
 * 舞台上圆点的几何（100×100 画布单位）。编辑、检查、编排谱、首页小图共用，改一处就都改。
 * 圆点和编号的大小按「屏幕上实际多大」定，不按画布比例定：舞台小的时候圆点放大，
 * 编号才不会缩成 6、7 号字（docs/design-system.md「舞台」一节）。
 */
export const DOT_RADIUS = 4;
/** 圆点里编号的字号是圆点半径的这么多倍：半径 10pt 的圆点里正好是 12 号字。 */
export const DOT_LABEL_RATIO = 1.2;
/** 只读舞台（检查、编排谱）的圆点在屏幕上至少这么大（半径，pt）。 */
export const MIN_DOT_RADIUS_PT = 10;
/** 编辑页的画布更大，圆点画小一些，再按舞台实际大小放大（workspaceMarkerScale）。 */
export const WORKSPACE_DOT_RADIUS = 2.3;
/** 「前后位置没把握」的虚线圈半径是圆点半径的这么多倍。 */
export const UNCERTAIN_RING_RATIO = 1.75;
/** 没认出来、沿用上次位置的人画成半透明。 */
export const LOST_OPACITY = 0.45;
/** 小图（首页项目卡）：只画圆点，不写编号。 */
export const COMPACT_DOT_RADIUS = 6.5;

/**
 * 只读舞台边长 side（pt）时圆点要放大多少倍，屏幕上的半径才有 MIN_DOT_RADIUS_PT。
 * 不缩小；最多 2.2 倍（再大圆点会互相盖住，这时舞台本身就该做大）。side 不知道时不放大。
 */
export function viewerMarkerScale(side: number): number {
  if (!(side > 0)) return 1;
  return Math.max(1, Math.min(2.2, MIN_DOT_RADIUS_PT / (side * DOT_RADIUS / 100)));
}
