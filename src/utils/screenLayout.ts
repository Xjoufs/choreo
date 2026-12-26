/**
 * 按窗口大小决定页面怎么排。iPhone、iPad 全屏、分屏和侧拉（Slide Over）、折叠屏 iPhone Duo 的
 * 内外两块屏都走这一个判断：窗口一变（旋转、拖动分屏条、把 Duo 打开或合上）useWindowDimensions
 * 就给新值，页面跟着换排法，不看机型（Duo 两块屏报的都是 iPhone）。
 *
 * - regular：窗口够宽（iPad 全屏、较宽的分屏、Duo 打开后竖拿）。放宽内容的最大宽度，编辑页的视频参考也放大一些。
 * - sideBySide：又宽、又横着、又不太矮的窗口（iPad 横屏全屏、Duo 打开后横拿）。视频和队形左右并排，
 *   不再上下各占一半。竖着的 iPad 仍然上下排：那时上下各一半，视频和舞台都已经够大。
 *
 * 这里的宽高是内容可用空间；已测量的内容区不能再扣一次安全区。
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

/** 短横屏至少给视频、舞台和工具各留一栏，单位为布局点。 */
export const COMPACT_VIDEO_WIDTH = 320;
export const COMPACT_WORKSPACE_WIDTH = 160 + 80;
const SHORT_WINDOW_HEIGHT = 600;

/** 视频和舞台共用的空间。左右系统栏可能不等宽，旋转后会换边。已量到内容区时不传 insets。 */
export function workspaceLayout(width: number, height: number, insets?: { left: number; right: number; top: number; bottom: number }) {
  const layout = screenLayout(
    width - (insets?.left ?? 0) - (insets?.right ?? 0),
    height - (insets?.top ?? 0) - (insets?.bottom ?? 0),
  );
  // 短横屏上下叠放会把舞台和工具挤出屏幕。至少给视频 320、舞台 160、工具 80。
  const compactSplit = layout.width >= COMPACT_VIDEO_WIDTH + COMPACT_WORKSPACE_WIDTH && layout.height > 0 &&
    layout.height < SHORT_WINDOW_HEIGHT && layout.width >= layout.height * SIDE_BY_SIDE_MIN_ASPECT;
  return { ...layout, compactSplit, sideBySide: layout.sideBySide || compactSplit };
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

/**
 * 手机检查页：视频和站位图各多高。对着视频看完整张站位图才点得了「正确」，所以两样都整个露在底部按钮上面，不用上下滑
 *（盲审第十轮 1.5：SE 上站位图被底部那一排挡掉一大半，「正确」却一直亮着）。
 * 站位图先留够看得清的大小（地方的一半，180–200），剩下的给视频；视频到了 videoMax 再接着给站位图。
 * 放不下时先不要最上面那行标题（titleRow 为 false：还剩几个写在队形名下面那一行里），再不够收视频，站位图不小于 least。
 *
 * height 是标题栏以下的高度；extraRows 是上面多出来的几排（切换两份结果、上次识别没完成）一共多高。
 * CHROME 是视频和站位图以外固定要占的：播放条 47、队形名一行 44、说「刚才 / 此刻」的一行 16、为什么待确认的两行 34、
 * 底部按钮 65，加各处间距。
 */
const PHONE_REVIEW_CHROME = 240;
const PHONE_REVIEW_TITLE_ROW = 26;
const PHONE_REVIEW_STAGE = { least: 180, enough: 200, most: 280 };
const PHONE_REVIEW_VIDEO_LEAST = 115;

export function phoneReviewHeights({ height, videoMax, stageMax, extraRows = 0 }: {
  height: number; videoMax: number; stageMax: number; extraRows?: number;
}): { video: number; stage: number; titleRow: boolean } {
  const room = height - PHONE_REVIEW_CHROME - extraRows;
  const enough = Math.max(PHONE_REVIEW_STAGE.least, Math.min(PHONE_REVIEW_STAGE.enough, room / 2));
  const titleRow = room - PHONE_REVIEW_TITLE_ROW >= videoMax + enough;
  const left = titleRow ? room - PHONE_REVIEW_TITLE_ROW : room;
  const video = Math.round(Math.min(videoMax, Math.max(PHONE_REVIEW_VIDEO_LEAST, left - enough)));
  const stage = Math.round(Math.max(PHONE_REVIEW_STAGE.least, Math.min(PHONE_REVIEW_STAGE.most, stageMax, left - video)));
  return { video, stage, titleRow };
}

/**
 * 竖着的 iPad 检查页：视频和站位图一样高。以前视频照屏宽排满，下面要人判断「正确 / 不对」的站位图只剩约 200 点宽，
 * 两边都空着（盲审第十轮 2.15）。CHROME 是这两样以外固定要占的高度。
 */
const TABLET_REVIEW_CHROME = 450;
export function tabletReviewVideoHeight(height: number, videoMax: number): number {
  return Math.round(Math.min(videoMax, Math.max(0, height - TABLET_REVIEW_CHROME) / 2));
}
