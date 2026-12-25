/**
 * 舞台上圆点的几何（100×100 画布单位）。编辑、检查、编排谱、首页小图共用，改一处就都改。
 * 圆点和编号的大小按「屏幕上实际多大」定，不按画布比例定：舞台小的时候圆点放大，
 * 编号才不会缩成 6、7 号字（docs/design-system.md「舞台」一节）。
 */
export const DOT_RADIUS = 4;
/** 圆点里编号的字号是圆点半径的这么多倍：半径 10pt 的圆点里正好是 12 号字。 */
export const DOT_LABEL_RATIO = 1.2;
/** 只读舞台（检查、编排谱）的圆点在屏幕上至少这么大（半径，pt）。 */
const MIN_DOT_RADIUS_PT = 10;
/** 编辑页的画布更大，圆点画小一些，再按舞台实际大小放大（workspaceMarkerScale）。 */
export const WORKSPACE_DOT_RADIUS = 2.3;
/** 「前后位置没把握」的虚线圈半径是圆点半径的这么多倍。 */
export const UNCERTAIN_RING_RATIO = 1.75;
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

/** 小图里最近的两个人放大后至少隔这么远（画布单位）：圆点直径 12–13，中间要留出「从哪来」那一小段线。 */
const THUMBNAIL_SPACING = 17;
/** 放大后离舞台正中最远到这里：最边上的圆点不出画，也不压住前沿那道线。 */
const THUMBNAIL_REACH = 40;

/**
 * 小图要放大几倍。标准队形照真实大小画以后（主人 2026-12-25），本来就站得很挤的作品在小图里缩成一团，
 * 圆点贴着圆点、看不出是什么队形，也看不出从哪来。这时整个作品的小图用同一个倍数放大：
 * 队形之间谁宽谁窄照旧，只是都离近了看。站得开的作品是 1，不动。大舞台上不放大，那里看的是真实大小。
 * 传进来的是要放在一起比的全部队形；用「每个队形最近两人的距离」的中位数，个别叠在一起的人不会把整个作品撑大。
 */
export function thumbnailZoom(formations: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>): number {
  const gaps: number[] = [];
  let reach = 0;
  for (const spots of formations) {
    let gap = Number.POSITIVE_INFINITY;
    spots.forEach((a, i) => {
      reach = Math.max(reach, Math.abs(a.x - 50), Math.abs(a.y - 50));
      for (const b of spots.slice(i + 1)) gap = Math.min(gap, Math.hypot(a.x - b.x, a.y - b.y));
    });
    if (Number.isFinite(gap)) gaps.push(gap);
  }
  if (gaps.length === 0 || reach <= 0) return 1;
  const typical = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  return Math.max(1, Math.min(THUMBNAIL_SPACING / Math.max(typical, 0.01), THUMBNAIL_REACH / reach));
}

/** 从舞台正中放大 zoom 倍。 */
export function zoomedSpots<T extends { x: number; y: number }>(spots: T[], zoom: number): T[] {
  return zoom === 1 ? spots : spots.map((spot) => ({ ...spot, x: 50 + (spot.x - 50) * zoom, y: 50 + (spot.y - 50) * zoom }));
}
