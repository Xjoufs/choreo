import { WORKSPACE_GRID_DIVISIONS, nearestDancerGap } from "./formationStageSizing";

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
/** 编辑页圆点外面那圈光晕的半径。 */
export const WORKSPACE_HALO_RADIUS = 3;
/** 编辑页圆点下面名字的字号，和它的基线在圆点中心往下多远。 */
export const WORKSPACE_NAME_SIZE = 1.8;
export const WORKSPACE_NAME_BASELINE = WORKSPACE_DOT_RADIUS + WORKSPACE_NAME_SIZE * 1.05;
/**
 * 编辑页：站在舞台最边上的人，圆点只在画的时候往里收到整个露出来，位置数据不变。以前圆点有一半画在舞台框外面被切掉。
 * value 是舞台坐标，scale 是圆点放大的倍数。
 */
export function workspaceMarkAt(value: number, scale: number): number {
  const edge = WORKSPACE_HALO_RADIUS * scale;
  return Math.min(100 - edge, Math.max(edge, value));
}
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

/** 圆点往外最远画到哪（画布单位，圆点半径 4）：「位置没把握」的虚线圈、选中时的光晕、写在下面的名字，都在这以内。 */
const MARK_REACH = 8;

/**
 * 检查页的舞台四边各留多少空（画布单位）：舞台坐标 0 和 100 画在留空以内，站在最边上、站进侧幕的人，圆点、外面的圈、
 * 下面的名字都整个露出来（盲审第九轮 2.13）。圆点按屏幕上的大小放大了几倍，留空就跟着多留。
 */
export function viewerInset(side: number): number {
  const reach = MARK_REACH * viewerMarkerScale(side);
  return reach / (1 + 2 * reach / 100);
}

/**
 * 「跟视频看」的大舞台四边留的空：圆点和它外面那圈走位颜色整个在框里。比检查页留得少，舞台上人和人的距离才不会一下子变近；
 * 虚线圈和名字超出框一点也不裁（见 FormationMotionStage）。
 */
export const MOTION_STAGE_INSET = 5.5;

/** 舞台坐标 0–100 里，左右两边各有多宽是侧幕（和改队形页一样，正好一格）。 */
const WING_SIZE = 100 / WORKSPACE_GRID_DIVISIONS;
/** 画出来窄成这样就看不出是侧幕了，不画。 */
const MIN_WING_SHOWN = 4;

/** 画布左右两边各多宽涂成侧幕的深色：舞台上的侧幕加上四边留的空。zoom：小图放大缩小以后，侧幕跟着挪，放大到看不见就是 0。 */
export function wingWidth(inset = 0, zoom = 1): number {
  const width = inset + (50 - (50 - WING_SIZE) * zoom) * (100 - 2 * inset) / 100;
  return width < MIN_WING_SHOWN ? 0 : width;
}

/** 小图里最近的两个人放大后大约隔这么远（画布单位）：圆点直径 12–13，中间要留出「从哪来」那一小段线。 */
const THUMBNAIL_SPACING = 17;
/** 离小图正中最远到这里：最边上的圆点不出画，也不压住前沿那道线。 */
const THUMBNAIL_REACH = 40;
/** 一般的队形放大以后最远到这里：再往外留着地方，队形拉宽了看得出比别的宽，不会一下顶到边被缩回来。 */
const THUMBNAIL_ROOM = 34;
/** 小图只有这几档大小，挑和算出来的最接近的一档。档和档差得开，改一个队形不会让整个作品换一档。 */
const THUMBNAIL_ZOOMS = [1, 1.4, 2, 2.8];

/**
 * 整个作品的小图放大几倍。标准队形照真实大小画以后（主人 2026-12-25），本来就站得很挤的作品在小图里缩成一团，
 * 圆点贴着圆点、看不出是什么队形，也看不出从哪来。这时整个作品的小图用同一个倍数放大：
 * 队形之间谁宽谁窄照旧，只是都离近了看。站得开的作品是 1，不动。大舞台上不放大，那里看的是真实大小。
 * 传进来的是要放在一起比的全部队形；用「每个队形最近两人的距离」的中位数，个别叠在一起的人不会把整个作品撑大。
 * 队形有多宽也按「一般的队形」（中位数）算，不按最宽的那个：以前把一个人拖到边上，没动过的队形也跟着缩成一团（盲审第九轮 2.3）。
 * 队形数是偶数时两个中位数取小的：只有两个队形时，把一个拉宽，另一个不跟着变。
 */
export function thumbnailZoom(formations: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>): number {
  const gaps = formations.map((spots) => nearestDancerGap(spots)).filter((gap): gap is number => gap !== undefined);
  if (gaps.length === 0) return 1;
  const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];
  const wanted = Math.log(THUMBNAIL_SPACING / Math.max(middle(gaps), 0.01));
  // 每个队形看第二远的人：只有一个人跑到边上，不算这个队形变宽了。
  const reach = middle(formations.filter((spots) => spots.length > 1).map((spots) => distances(spots)[1]));
  return THUMBNAIL_ZOOMS.reduce((best, zoom) => (zoom * reach <= THUMBNAIL_ROOM && Math.abs(Math.log(zoom) - wanted) < Math.abs(Math.log(best) - wanted) ? zoom : best));
}

/** 每个人横着或竖着离舞台正中多远，从远到近。 */
function distances(spots: ReadonlyArray<{ x: number; y: number }>): number[] {
  return spots.map((spot) => Math.max(Math.abs(spot.x - 50), Math.abs(spot.y - 50))).sort((a, b) => b - a);
}

/**
 * 这一张小图画几倍：整个作品的倍数，放不下时按这个队形自己缩，可以比 1 小，站在侧幕、台口的人也整个露出来（盲审第九轮 2.13）。
 * 只看它自己，别的队形不受影响。
 */
export function cardZoom(spots: ReadonlyArray<{ x: number; y: number }>, workZoom: number): number {
  const [reach = 0] = distances(spots);
  return reach > 0 ? Math.min(workZoom, THUMBNAIL_REACH / reach) : workZoom;
}

/** 从舞台正中放大 zoom 倍。 */
export function zoomedSpots<T extends { x: number; y: number }>(spots: T[], zoom: number): T[] {
  return zoom === 1 ? spots : spots.map((spot) => ({ ...spot, x: 50 + (spot.x - 50) * zoom, y: 50 + (spot.y - 50) * zoom }));
}
