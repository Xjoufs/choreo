import type { NativePoseFrameDetection } from "../../types/nativePose";

/**
 * 编辑页的视频参考「对准舞者」：固定机位拍的全景里，人往往只占画面中间一小块，手机上那条视频里每个人只有十几个点高，
 * 看不清谁在前谁在后。暂停时把画面放大到这一刻认出来的所有人所在的那一块（四周留边），同样大小的视频区里人能大一两倍。
 * 这里只做两步纯计算：人在画面的哪一块（dancerFocusRegion）→ 视频该放大多少、往哪挪（focusTransform）。
 */

/** 画面里的一块，按画面宽高归一（0–1），x / y 是左上角。 */
export interface FocusRegion { x: number; y: number; width: number; height: number }

export interface FocusTransform { scale: number; translateX: number; translateY: number }

/** 最多放大这么多倍：再大画面就糊了，也容易把刚走出人群的人切掉。 */
export const FOCUS_MAX_ZOOM = 3;
/** 放大不到这么多倍就不放了：变化小到看不出来，白白裁掉四周。 */
export const FOCUS_MIN_ZOOM = 1.15;
/** 人群四周留的边，按人群自己的宽 / 高算：头顶多留一些（举手、跳起），脚下要看得见地板上的落点。 */
const MARGIN_SIDE = 0.18;
const MARGIN_TOP = 0.2;
const MARGIN_BOTTOM = 0.15;
/** 人群很窄（一路纵队）时左右至少留画面宽的这么多。 */
const MIN_SIDE_MARGIN = 0.04;

/**
 * time 这一刻认出来的所有人合起来占画面的哪一块（已留边、不超出画面）。
 * 取离 time 最近的抽样帧，相差超过半个抽样间隔（这一刻没有识别结果）或一个人都没有时返回 null。
 */
export function dancerFocusRegion(
  frames: readonly NativePoseFrameDetection[] | undefined,
  time: number,
  sampleFps: number | undefined,
): FocusRegion | null {
  if (!frames?.length || !Number.isFinite(time) || !sampleFps || !Number.isFinite(sampleFps) || sampleFps <= 0) return null;
  let frame: NativePoseFrameDetection | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const candidate of frames) {
    const gap = Math.abs(candidate.timestamp - time);
    if (gap < distance) { frame = candidate; distance = gap; }
  }
  if (!frame || distance > 0.55 / sampleFps) return null;
  const { width, height } = frame.imageSize ?? { width: 0, height: 0 };
  if (!(width > 0) || !(height > 0)) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const person of frame.persons) {
    const box = person.bbox;
    if (person.trackingState === "lost" || !box || ![box.x1, box.y1, box.x2, box.y2].every(Number.isFinite)) continue;
    left = Math.min(left, box.x1, box.x2);
    right = Math.max(right, box.x1, box.x2);
    top = Math.min(top, box.y1, box.y2);
    bottom = Math.max(bottom, box.y1, box.y2);
  }
  if (!(right > left) || !(bottom > top)) return null;
  const side = Math.max((right - left) * MARGIN_SIDE, width * MIN_SIDE_MARGIN);
  const x1 = Math.max(0, left - side) / width;
  const x2 = Math.min(width, right + side) / width;
  const y1 = Math.max(0, top - (bottom - top) * MARGIN_TOP) / height;
  const y2 = Math.min(height, bottom + (bottom - top) * MARGIN_BOTTOM) / height;
  if (!(x2 > x1) || !(y2 > y1)) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/**
 * 视频按「完整显示」（contain）放在 container 里时，要把 region 放到最大还得整块看得见，画面该怎么缩放和平移。
 * 返回的变换按 [平移, 缩放] 的顺序用在铺满 container 的视频视图上（缩放以视图中心为原点）。
 * 能铺满的方向不露黑边；放大不到 FOCUS_MIN_ZOOM 倍时返回 null（保持全景）。
 */
export function focusTransform(
  container: { width: number; height: number },
  video: { width: number; height: number },
  region: FocusRegion | null,
  maxZoom: number = FOCUS_MAX_ZOOM,
): FocusTransform | null {
  if (!region || !(container.width > 0) || !(container.height > 0) || !(video.width > 0) || !(video.height > 0)) return null;
  if (!(region.width > 0) || !(region.height > 0)) return null;
  const fit = Math.min(container.width / video.width, container.height / video.height);
  const renderedW = video.width * fit;
  const renderedH = video.height * fit;
  // 向下取到百分位：平移的上限按取整后的倍数算，否则画面边缘会被多拉进来不到一个点，露出一条黑线。
  const scale = Math.floor(Math.min(maxZoom, container.width / (region.width * renderedW), container.height / (region.height * renderedH)) * 100) / 100;
  if (!(scale >= FOCUS_MIN_ZOOM)) return null;
  // region 的中心离画面中心多远（未放大时的屏幕点）；放大后把它挪回视图中心。
  const offsetX = (region.x + region.width / 2 - 0.5) * renderedW;
  const offsetY = (region.y + region.height / 2 - 0.5) * renderedH;
  // 放大后的画面比视图宽 / 高时，平移不能把画面边缘拉进视图里（露黑边）；比视图窄 / 矮时居中。
  const slackX = Math.max(0, (renderedW * scale - container.width) / 2);
  const slackY = Math.max(0, (renderedH * scale - container.height) / 2);
  const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
  const round = (value: number) => Math.round(value * 100) / 100 || 0;
  return {
    scale,
    translateX: round(clamp(-offsetX * scale, slackX)),
    translateY: round(clamp(-offsetY * scale, slackY)),
  };
}
