import { STAGE_COLORS } from "../constants/theme";
import { txMark } from "../i18n/tx";
import type { Formation, FormationDancer } from "../types/formation";

/** 编号 → 手动名字。显示和重新识别采用同一份名单，忽略占位和默认编号。 */
export function dancerNames(formations: ReadonlyArray<Pick<Formation, "dancers">>): ReadonlyMap<number, string> {
  const names = new Map<number, string>();
  for (const { dancers } of formations) {
    for (const { id, name, unidentified } of dancers) {
      const called = (name ?? "").trim();
      if (!unidentified && called && called !== String(id) && !names.has(id)) names.set(id, called);
    }
  }
  return names;
}

/**
 * 没设过颜色的人用的蓝，和视频上的编号牌同一个蓝：白字压在上面 4.9:1。
 * 以前是 FORMER_BLUE，白字只有 3.9:1（盲审第十轮 2.21）。
 */
export const DEFAULT_DANCER_COLOR = "#1F6FD6";
/** 以前的蓝。在颜色面板里点过「蓝」的作品还存着它：画的时候当现在的蓝，同一支舞里不会有两种蓝。 */
const FORMER_BLUE = "#2F80ED";

/**
 * 颜色面板上能选的十种。七个人也分得过来（盲审第十轮 2.22：以前六种，总有两个人撞色）。
 * 挑的时候每两种之间、和台面、「待确认 / 位置没把握」的黄圈、出错的红都分得开（tests/dancerAppearance.test.ts 算过）；
 * 所以没有黄、橙、大红：以前那三种和黄圈、报错的红几乎是同一个颜色。存着它们的作品照旧画。
 * 粉、绿、紫和走位线的调色板用同一个值：有人选了，routeColorPicker 就不会再把它分给别人。
 */
export const DANCER_COLOR_PALETTE: ReadonlyArray<{ color: string; name: string }> = [
  { color: DEFAULT_DANCER_COLOR, name: txMark("蓝色") },
  { color: "#8FD3FF", name: txMark("天蓝色") },
  { color: "#00A6A6", name: txMark("青色") },
  { color: "#1E7F4F", name: txMark("深绿色") },
  { color: "#4CD07D", name: txMark("绿色") },
  { color: "#C9E265", name: txMark("黄绿色") },
  { color: "#8F5A33", name: txMark("棕色") },
  { color: "#FF6FB1", name: txMark("粉色") },
  { color: "#A9359C", name: txMark("紫红色") },
  { color: "#A77BFF", name: txMark("紫色") },
];

export function normalizeDancerColor(color: unknown): string | null {
  return typeof color === "string" && /^#[0-9A-Fa-f]{6}$/.test(color)
    ? color.toUpperCase()
    : null;
}

/** 没认出来的人（"?"位）的圆点颜色：灰色，不用任何舞者的颜色（cards-snap 设计稿第三节）。 */
export const UNIDENTIFIED_DANCER_COLOR = "#6B7280";

/** 人给他选过的颜色；没选过（或存的不是颜色）是 null。 */
function chosenColor(dancer: Pick<FormationDancer, "color">): string | null {
  const color = normalizeDancerColor(dancer.color);
  return color === FORMER_BLUE ? DEFAULT_DANCER_COLOR : color;
}

export function dancerDisplayColor(dancer: FormationDancer): string {
  if (dancer.unidentified) return UNIDENTIFIED_DANCER_COLOR;
  return chosenColor(dancer) ?? DEFAULT_DANCER_COLOR;
}

/** 普通字号的文字至少要这么大的对比（WCAG AA，docs/design-system.md）。 */
const READABLE_CONTRAST = 4.5;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * 压在圆点上的编号用白字还是深色字：白字看得清就用白的，不然用深的。凡是把编号写在舞者颜色上的地方都用它
 *（盲审第十轮 2.21：黄色圆点上写白字，隔一米认不出是几号）。fill 是六位的颜色（dancerDisplayColor 的结果）。
 */
export function dancerInkColor(fill: string): string {
  const { markerText: white, markerHalo: dark } = STAGE_COLORS;
  const onWhite = contrast(fill, white);
  return onWhite >= READABLE_CONTRAST || onWhite >= contrast(fill, dark) ? white : dark;
}

/**
 * 走位线的 8 色（设计稿 20-design.md 第 3 节 4）：蓝、青、粉、黄、紫、绿、橙、红，在深色舞台上都看得清；
 * 前 5 个最常用，避开状态色，也避开红绿相邻。
 */
export const ROUTE_COLOR_PALETTE = ["#4C8DFF", "#22C3D6", "#FF6FB1", "#F2C94C", "#A77BFF", "#4CD07D", "#FF9F43", "#FF6B6B"] as const;

/** 走位线和舞台地面至少要这么大的对比：下一步的预告只画四成深，选了深绿、棕、紫红、蓝的人那条线比别人的暗一大截（第十轮复查 2.5）。 */
const ROUTE_CONTRAST = 5.5;

/** 他选的颜色太暗就掺白，掺到线看得清为止；够亮的原样用。 */
function routeLineColor(color: string): string {
  const mixed = (white: number) => `#${[1, 3, 5].map((at) => {
    const value = parseInt(color.slice(at, at + 2), 16);
    return Math.round(value + (255 - value) * white).toString(16).padStart(2, "0");
  }).join("")}`.toUpperCase();
  let white = 0;
  while (contrast(mixed(white), STAGE_COLORS.floor) < ROUTE_CONTRAST) white += 0.02;
  return mixed(white);
}

/**
 * 给一支舞做一个「走位颜色」取色器（走位线、终点目标圈、舞台圆点外的细描边用；圆点填色不变）：
 * - 设了颜色的舞者用他自己的颜色，太暗的提亮一点（routeLineColor）；
 * - 没设颜色的按编号从 ROUTE_COLOR_PALETTE 里循环取，跳过这支舞里已经有人手动选用的颜色（同一个 hex 算重复）；
 *   8 色都被手动用掉时不再跳过。
 * allDancers 传这支舞里所有出现过的舞者（各队形里的都可以，重复的不要紧）。
 */
export function routeColorPicker(allDancers: Iterable<Pick<FormationDancer, "color" | "unidentified">>): (dancer: Pick<FormationDancer, "id" | "color" | "unidentified">) => string {
  const used = new Set<string>();
  for (const dancer of allDancers) {
    if (dancer.unidentified) continue;
    const color = chosenColor(dancer);
    if (color) used.add(color);
  }
  const free = ROUTE_COLOR_PALETTE.filter((color) => !used.has(color));
  const choices: readonly string[] = free.length > 0 ? free : ROUTE_COLOR_PALETTE;
  return (dancer) => {
    if (dancer.unidentified) return UNIDENTIFIED_DANCER_COLOR;
    const own = chosenColor(dancer);
    if (own) return routeLineColor(own);
    const id = Number.isFinite(dancer.id) ? Math.round(dancer.id) : 0;
    const index = (((id - 1) % choices.length) + choices.length) % choices.length;
    return choices[index];
  };
}

/**
 * routeColorPicker 的缓存键：取色只看这批舞者里手动选用了哪些颜色（去重、排好序），和数组是不是同一个、谁在台上无关。
 * 换位播放时台上的人每 0.1 秒是一个新数组，按这个键缓存就不会每帧重建（审查第 1 轮建议 6）。
 */
export function routeColorKey(allDancers: Iterable<Pick<FormationDancer, "color" | "unidentified">>): string {
  const used = new Set<string>();
  for (const dancer of allDancers) {
    if (dancer.unidentified) continue;
    const color = chosenColor(dancer);
    if (color) used.add(color);
  }
  return [...used].sort().join(",");
}

/** 一个舞者的走位颜色（规则见 routeColorPicker）。要给很多人取色时先建一个 routeColorPicker 复用。 */
export function routeColorFor(dancer: Pick<FormationDancer, "id" | "color" | "unidentified">, allDancers: Iterable<Pick<FormationDancer, "color" | "unidentified">>): string {
  return routeColorPicker(allDancers)(dancer);
}

export function applyDancerColor(
  formations: Formation[],
  dancerId: number,
  color: string,
): Formation[] {
  const normalized = normalizeDancerColor(color);
  if (!normalized) return formations;

  let changed = false;
  const next = formations.map((formation) => {
    let formationChanged = false;
    const dancers = formation.dancers.map((dancer) => {
      // "?"位不跟着换色：它的 id 只属于它那一张卡（审查第 1 轮必须改 3）。
      if (dancer.id !== dancerId || dancer.unidentified || dancer.color === normalized) return dancer;
      changed = true;
      formationChanged = true;
      return { ...dancer, color: normalized };
    });
    // 原始站位里的同一个人也换色（看「原始站位」时颜色一致）。
    const rawDancers = formation.rawDancers?.map((dancer) => dancer.id === dancerId && !dancer.unidentified && dancer.color !== normalized
      ? { ...dancer, color: normalized } : dancer);
    const rawChanged = Boolean(rawDancers && formation.rawDancers && rawDancers.some((dancer, index) => dancer !== formation.rawDancers![index]));
    if (rawChanged) changed = true;
    return formationChanged || rawChanged ? { ...formation, dancers, ...(rawChanged ? { rawDancers } : {}) } : formation;
  });

  return changed ? next : formations;
}

/**
 * 圆点里放得下什么。一两位数字或字母放得下，照旧写在圆点里；起了名字（「小红」「Amy」）就放不下了：
 * 圆点里写编号，名字写在圆点下面，太长的截到 5 个字，免得横穿旁边的人。
 */
export function dancerMarkerLabel(dancer: Pick<FormationDancer, "id" | "name" | "unidentified">): { inside: string; below: string | null } {
  // "?"位：id 只是占位，任何地方都不能露出来（cards-snap 设计稿第六节）。
  if (dancer.unidentified) return { inside: "?", below: null };
  const name = (dancer.name ?? "").trim();
  if (!name) return { inside: String(dancer.id), below: null };
  if (/^[0-9A-Za-z]{1,2}$/.test(name)) return { inside: name, below: null };
  const letters = Array.from(name);
  return { inside: String(dancer.id), below: letters.length > 6 ? `${letters.slice(0, 5).join("")}…` : name };
}
