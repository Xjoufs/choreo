/**
 * 按窗口大小决定页面怎么排。iPhone、iPad 全屏、分屏和侧拉（Slide Over）、折叠屏 iPhone Duo 的
 * 内外两块屏都走这一个判断：窗口一变（旋转、拖动分屏条、把 Duo 打开或合上）useWindowDimensions
 * 就给新值，页面跟着换排法，不看机型（Duo 两块屏报的都是 iPhone）。
 *
 * - regular：窗口够宽（iPad 全屏、较宽的分屏、Duo 打开后竖拿）。放宽内容的最大宽度，编辑页的视频参考也放大一些。
 * - sideBySide：又宽、又横着、又不太矮的窗口（iPad 横屏全屏、Duo 打开后横拿）。视频和队形左右并排，
 *   不再上下各占一半。竖着的 iPad 仍然上下排：那时上下各一半，视频和舞台都已经够大。
 *
 * 参考尺寸（点）：Duo 合上 466×678；打开约 669×951 / 951×669（第三方按像素推算，早先也有 626×890 的说法），
 * 侧边竖排工具栏约占 84；Duo 打开后分屏左窗约 469 宽。门槛按两种说法都能命中来定。
 */
export const REGULAR_MIN_WIDTH = 600;
export const SIDE_BY_SIDE_MIN_WIDTH = 760;
/** 横着的手机（高不到 500）不算：两栏各剩一小条，不如上下排。 */
export const SIDE_BY_SIDE_MIN_HEIGHT = 500;
/** 宽至少是高的这么多倍才算横着；接近正方形的分屏窗口（如 13 英寸横屏的 2/3）仍然上下排。 */
export const SIDE_BY_SIDE_MIN_ASPECT = 1.15;
/** 首页、设置这类一列内容在大屏上的最大宽度；再宽一行字太长，按钮离得太远。 */
export const READABLE_MAX_WIDTH = 760;
/** 左右并排的页面整体最大宽度（超大外接屏时两边留白）。 */
export const WIDE_MAX_WIDTH = 1400;

export interface ScreenLayout {
  width: number;
  height: number;
  regular: boolean;
  sideBySide: boolean;
}

export function screenLayout(width: number, height: number): ScreenLayout {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  return {
    width: w,
    height: h,
    regular: w >= REGULAR_MIN_WIDTH,
    sideBySide: w >= SIDE_BY_SIDE_MIN_WIDTH && h >= SIDE_BY_SIDE_MIN_HEIGHT && w >= h * SIDE_BY_SIDE_MIN_ASPECT,
  };
}

/**
 * 手机（上下排）编辑页的视频参考多高。以前固定 96 点：16:9 的全景只有屏幕三分之一宽，看不清真实队形（2026-11-22 用户反馈）。
 * - standard：约占「视频 + 舞台」可用高度的四成，不低于原来的 96，也不超过画面铺满屏幕宽度时的高度。
 * - large：点「放大」后的高度。放大时队形名那一行收起来，腾出的高度（PHONE_EDITOR_META_ROWS）全给视频，
 *   所以舞台和标准档一样大；同样不超过画面铺满屏幕宽度时的高度。
 * 可用高度 = 窗口高 − 其余固定占用（PHONE_EDITOR_CHROME：状态栏与底部安全区约 96、标题栏 56、名字和时间一行 50、
 * 视频控制栏 44、间距 6、选中 / 提示行 44、撤销 / 缩放行 52、队形条 60、工具栏 76，合计约 484）。
 * 2026-12-23 以前是 572：时间单独一行（48）、舞台下面还有一行提示（24）、工具栏 92。那时 iPhone 上舞台只剩约 150 点见方，
 * 圆点拖不准；这三处省下的 88 点按下面的比例分给视频和舞台。
 */
export const PHONE_EDITOR_CHROME = 484;
export const PHONE_EDITOR_META_ROWS = 50;
export const PHONE_VIDEO_MIN_HEIGHT = 96;
export const PHONE_VIDEO_STANDARD_SHARE = 0.4;

export function phoneEditorVideoHeights(width: number, height: number, videoAspect: number): { standard: number; large: number } {
  const aspect = Number.isFinite(videoAspect) && videoAspect > 0 ? videoAspect : 16 / 9;
  const natural = width > 0 ? width / aspect : PHONE_VIDEO_MIN_HEIGHT;
  const room = Math.max(0, height - PHONE_EDITOR_CHROME);
  const standard = Math.round(Math.max(PHONE_VIDEO_MIN_HEIGHT, Math.min(natural, room * PHONE_VIDEO_STANDARD_SHARE)));
  const large = Math.round(Math.max(standard, Math.min(natural, standard + PHONE_EDITOR_META_ROWS)));
  return { standard, large };
}
