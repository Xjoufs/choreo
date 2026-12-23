/**
 * 设计系统的唯一来源：颜色、字号、字重、间距、圆角、动效时长。界面文件不写死这些值。
 * 用法和取舍见 docs/design-system.md。
 */

export const STUDIO_COLORS = {
  background: "#090A0F",
  surface: "#14151C",
  raised: "#1C1E27",
  /** 按在 raised 上面的控件（工具条里的圆按钮、分段控件里选中的那一格）。 */
  control: "#262935",
  text: "#F7F5F0",
  muted: "#9699A8",
  hairline: "rgba(255,255,255,0.08)",
  /** 需要看得见的边框（次要按钮、输入框）；hairline 只用来分隔。 */
  outline: "rgba(255,255,255,0.18)",
  accent: "#2F80ED",
  /** Filled controls with white labels; #2F80ED itself only reaches 3.9:1 against white. */
  accentFill: "#1F6FD6",
  /** 深色底上的蓝色小字：同一色相调亮，压在 surface / raised / accentSoft 上都够 4.5:1。 */
  accentText: "#6BA6F6",
  onAccent: "#FFFFFF",
  accentSoft: "rgba(47,128,237,0.16)",
  accentLine: "rgba(47,128,237,0.46)",
  accentGlow: "rgba(47,128,237,0.28)",
  success: "#68DDBB",
  successSoft: "rgba(104,221,187,0.13)",
  /** 黄色只表示「待确认」。 */
  warning: "#F1C66D",
  warningSoft: "rgba(241,198,109,0.12)",
  warningLine: "rgba(241,198,109,0.4)",
  /** 时间条上待确认的队形块：面积大，用压暗的黄。 */
  warningBlock: "#8A6D1F",
  onWarning: "#090A0F",
  /** 红色只表示出错和删除。 */
  error: "#FF746C",
  errorSoft: "rgba(255,116,108,0.12)",
  errorLine: "rgba(255,116,108,0.4)",
  /** 白字的删除 / 清空按钮；error 本身配白字只有 2.6:1。 */
  errorFill: "#C93A33",
  scrim: "rgba(0,0,0,0.55)",
  /** 视频画面四周和压在视频上的控制层。 */
  videoBackground: "#000000",
  videoControl: "rgba(9,10,15,0.72)",
  videoTrack: "rgba(255,255,255,0.28)",
} as const;

/** 舞台（俯视图）上的颜色：编辑、复核、编排谱、首页小图共用。舞者自己的颜色是数据，在 utils/dancerAppearance.ts。 */
export const STAGE_COLORS = {
  floor: "#0D0E15",
  floorEditor: "#11131A",
  wing: "#181B24",
  grid: "#262A36",
  line: "rgba(255,255,255,0.09)",
  edge: "rgba(255,255,255,0.16)",
  front: "rgba(247,245,240,0.54)",
  axis: "#2F80ED",
  label: "#9699A8",
  markerText: "#FFFFFF",
  markerOutline: "rgba(255,255,255,0.76)",
  markerHalo: "#090A0F",
  /** 前后位置没把握：虚线圈。 */
  uncertain: "#F1C66D",
} as const;

export const STUDIO_SPACE = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

export const STUDIO_RADIUS = {
  /** 小图、标签、时间条这类小块。 */
  small: 8,
  control: 12,
  compact: 16,
  card: 24,
  pill: 999,
} as const;

/**
 * 动效时长（毫秒）。每个动效都要能回答「它帮用户知道了什么」，答不出来就不做（docs/design-system.md）。
 * 出现用 base，收起用 fast：出比进快，不挡下一次点击。
 */
export const STUDIO_MOTION = {
  press: 90,
  fast: 160,
  base: 220,
  slow: 300,
  stagger: 30,
} as const;

/** 可点目标的最小边长（pt）。外观不想变大时用 hitSlop 补足，相邻目标的 hitSlop 不重叠。 */
export const STUDIO_TOUCH = {
  min: 44,
} as const;

/** 字号（pt）。12 是下限，不再用 10、11 号字。 */
export const STUDIO_TYPE = {
  display: 28,
  title: 22,
  heading: 18,
  subheading: 16,
  body: 14,
  label: 13,
  caption: 12,
} as const;

/**
 * 字重只用三档。苹方最粗只到 600：写 700 / 800 / 900 时中文停在 600，同一行的数字和字母却继续变粗，
 * 一句话里粗细不齐。正文和说明用 regular，按钮和小标题用 medium / strong。
 */
export const STUDIO_WEIGHT = {
  regular: "400",
  medium: "500",
  strong: "600",
} as const;
