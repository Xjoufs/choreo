/**
 * 点名画面的放大与平移（纯计算，不依赖界面）。
 *
 * 视图用三个与布局无关的数表示：放大倍数 zoom，以及此刻位于画框正中的那个画面点 (cx, cy)（归一化 0..1）。
 * 这样旋转屏幕、分屏、折叠屏开合改变画框大小时，看到的仍是同一块画面，不用换算。
 * 点击换回画面坐标时除以倍数，所以放大以后点得更准，存下来的仍是整幅画面上的归一化坐标。
 */

export interface FrameView { zoom: number; cx: number; cy: number }
export interface FrameBox { x1: number; y1: number; x2: number; y2: number }
export interface FramePoint { x: number; y: number }

export const FULL_FRAME: FrameView = { zoom: 1, cx: 0.5, cy: 0.5 };
/** 手动最多放大到这么多倍。 */
export const MAX_FRAME_ZOOM = 6;
/** 自动对准舞者时最多放大到这么多倍（再大画面就糊了）。 */
export const MAX_AUTO_ZOOM = 4;
/** 自动对准后不到这个倍数就不放大：舞者本来就占了大半个画面。 */
const MIN_USEFUL_ZOOM = 1.25;
/** 按钮每按一下放大 / 缩小的比例。 */
export const ZOOM_STEP = 1.5;
/** 手指移动不超过这么多点算点击，超过算拖动。 */
export const TAP_SLOP = 8;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** 倍数限制在 1..MAX_FRAME_ZOOM，并且不让画面边缘露出画框。 */
export function clampView(view: FrameView): FrameView {
  const zoom = Number.isFinite(view.zoom) ? clamp(view.zoom, 1, MAX_FRAME_ZOOM) : 1;
  const half = 0.5 / zoom;
  return {
    zoom,
    cx: Number.isFinite(view.cx) ? clamp(view.cx, half, 1 - half) : 0.5,
    cy: Number.isFinite(view.cy) ? clamp(view.cy, half, 1 - half) : 0.5,
  };
}

/**
 * 对准所有人框：留出四周的边（头顶多留一些放编号牌），放大到人框正好占满画框。
 * 没有人框、或者舞者本来就占了大半个画面时返回全景。
 */
export function fitBoxes(boxes: FrameBox[]): FrameView {
  const usable = boxes.filter((box) => [box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) && box.x2 > box.x1 && box.y2 > box.y1);
  if (usable.length === 0) return FULL_FRAME;
  const x1 = Math.min(...usable.map((box) => box.x1));
  const x2 = Math.max(...usable.map((box) => box.x2));
  const y1 = Math.min(...usable.map((box) => box.y1));
  const y2 = Math.max(...usable.map((box) => box.y2));
  const width = x2 - x1;
  const height = y2 - y1;
  const left = x1 - width * 0.12;
  const right = x2 + width * 0.12;
  const top = y1 - height * 0.3;
  const bottom = y2 + height * 0.15;
  const zoom = Math.min(MAX_AUTO_ZOOM, 1 / (right - left), 1 / (bottom - top));
  if (!(zoom >= MIN_USEFUL_ZOOM)) return FULL_FRAME;
  return clampView({ zoom, cx: (left + right) / 2, cy: (top + bottom) / 2 });
}

/** 画框里的一个位置（按画框宽高归一化，0..1）对应画面上的哪个点；落在画面外返回 null。 */
export function framePointToImage(view: FrameView, at: FramePoint): FramePoint | null {
  const x = view.cx + (at.x - 0.5) / view.zoom;
  const y = view.cy + (at.y - 0.5) / view.zoom;
  return [at.x, at.y, x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ? { x, y } : null;
}

/** 点偏了，离人框这么近（屏幕上的点数）还算点中他。 */
export const TAP_REACH = 16;

/**
 * 手指点在画面上的一下算谁的：
 * - 落在某个人框里：原样用。
 * - 落在所有框外，但离最近的框不超过 reach（屏幕上的点数）：算点中他，把点夹进他的框里。
 *   人离镜头远时人框只有十几点宽，手指很容易点偏一点。
 * - 更远：这一下不算（返回 null）。框外的点过不了「下一个时刻」，记下来只会让编号飘在半空、还跳到下一位。
 * scale 是画面上一个归一化单位在屏幕上有多少点（画框宽高 × 放大倍数）。没有人框时不拦，原样用。
 */
export function snapTapToBox(point: FramePoint, boxes: FrameBox[], scale: { x: number; y: number }, reach = TAP_REACH): FramePoint | null {
  if (boxes.length === 0) return point;
  if (boxes.some((box) => point.x >= box.x1 && point.x <= box.x2 && point.y >= box.y1 && point.y <= box.y2)) return point;
  let best: { box: FrameBox; distance: number } | null = null;
  for (const box of boxes) {
    const dx = Math.max(box.x1 - point.x, 0, point.x - box.x2) * scale.x;
    const dy = Math.max(box.y1 - point.y, 0, point.y - box.y2) * scale.y;
    const distance = Math.hypot(dx, dy);
    if (!best || distance < best.distance) best = { box, distance };
  }
  if (!best || !(best.distance <= reach)) return null;
  // 夹到框里面一点（不压在边线上），判断「点在谁身上」时不会因为浮点误差又落到框外。
  const inset = (low: number, high: number, value: number) => {
    const margin = Math.min((high - low) / 4, 1e-3);
    return Math.max(low + margin, Math.min(high - margin, value));
  };
  return { x: inset(best.box.x1, best.box.x2, point.x), y: inset(best.box.y1, best.box.y2, point.y) };
}

/** 换一个倍数，保持 focus（画框内归一化位置）底下的画面点不动。 */
export function zoomAbout(view: FrameView, zoom: number, focus: FramePoint = { x: 0.5, y: 0.5 }): FrameView {
  const next = clamp(zoom, 1, MAX_FRAME_ZOOM);
  const x = view.cx + (focus.x - 0.5) / view.zoom;
  const y = view.cy + (focus.y - 0.5) / view.zoom;
  return clampView({ zoom: next, cx: x - (focus.x - 0.5) / next, cy: y - (focus.y - 0.5) / next });
}

/** 手指拖过 (dx, dy)（按画框宽高归一化）后的视图：画面跟着手指走。 */
export function panBy(view: FrameView, dx: number, dy: number): FrameView {
  return clampView({ zoom: view.zoom, cx: view.cx - dx / view.zoom, cy: view.cy - dy / view.zoom });
}

/**
 * 双指缩放：start 是两指刚落下时的视图、间距和中点，now 是现在的间距和中点（中点按画框归一化）。
 * 起始中点底下的画面点始终跟着两指的中点走，所以两指一起移动就是平移。
 */
export function pinchView(
  start: { view: FrameView; distance: number; focus: FramePoint },
  now: { distance: number; focus: FramePoint },
): FrameView {
  if (!(start.distance > 0) || !(now.distance > 0)) return start.view;
  const zoom = clamp(start.view.zoom * now.distance / start.distance, 1, MAX_FRAME_ZOOM);
  const x = start.view.cx + (start.focus.x - 0.5) / start.view.zoom;
  const y = start.view.cy + (start.focus.y - 0.5) / start.view.zoom;
  return clampView({ zoom, cx: x - (now.focus.x - 0.5) / zoom, cy: y - (now.focus.y - 0.5) / zoom });
}
