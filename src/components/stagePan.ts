/** 编辑页舞台放大后的平移（设计稿 M-05）。纯函数，方便测试。 */

/**
 * 放大后的平移量夹在范围里：舞台边缘最多拖到视口中线，不会拖出一片黑（设计稿 M-05）。
 * width/height 是舞台没放大时的大小；拿不到尺寸时不夹。
 */
export function clampStagePan(pan: { x: number; y: number }, zoom: number, width: number, height: number): { x: number; y: number } {
  if (!(zoom > 1)) return { x: 0, y: 0 };
  const limitX = width > 0 ? (zoom * width) / 2 : Infinity;
  const limitY = height > 0 ? (zoom * height) / 2 : Infinity;
  return { x: Math.max(-limitX, Math.min(limitX, pan.x)), y: Math.max(-limitY, Math.min(limitY, pan.y)) };
}

/** 点"缩小"：平移按比例收拢，画面中心不跳；回到 1× 时归零。 */
export function zoomOutPan(pan: { x: number; y: number }, from: number, to: number): { x: number; y: number } {
  if (to <= 1 || from <= 1) return { x: 0, y: 0 };
  const ratio = (to - 1) / (from - 1);
  return { x: pan.x * ratio, y: pan.y * ratio };
}
