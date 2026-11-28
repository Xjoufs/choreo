export const TEAL = "#00877e";
export const INK = "#1f2428";
export const MUTED = "#657077";
export const LINE = "#d7dbdd";

export const STUDIO_COLORS = {
  background: "#090A0F",
  surface: "#14151C",
  raised: "#1C1E27",
  text: "#F7F5F0",
  muted: "#9699A8",
  hairline: "rgba(255,255,255,0.08)",
  accent: "#2F80ED",
  /** Filled controls with white labels; #2F80ED itself only reaches 3.9:1 against white. */
  accentFill: "#1F6FD6",
  onAccent: "#FFFFFF",
  accentSoft: "rgba(47,128,237,0.16)",
  accentLine: "rgba(47,128,237,0.46)",
  accentGlow: "rgba(47,128,237,0.28)",
  success: "#68DDBB",
  warning: "#F1C66D",
  error: "#FF746C",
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
  control: 12,
  compact: 16,
  card: 24,
} as const;

/** Durations (ms) shared by every animated surface so the app moves at one tempo. */
export const STUDIO_MOTION = {
  press: 110,
  fast: 160,
  base: 240,
  slow: 320,
  stagger: 45,
} as const;

/** 可点目标的最小边长（pt）。外观不想变大时用 hitSlop 补足，相邻目标的 hitSlop 不重叠。 */
export const STUDIO_TOUCH = {
  min: 44,
} as const;

/** 字号下限（pt）：正文和按钮字、标签、角标与时间等辅助信息。不再用 10、11 号字。 */
export const STUDIO_TYPE = {
  body: 14,
  label: 13,
  caption: 12,
} as const;
