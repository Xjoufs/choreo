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
