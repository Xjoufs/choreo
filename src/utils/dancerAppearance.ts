import type { Formation, FormationDancer } from "../types/formation";

export const DEFAULT_DANCER_COLOR = "#2F80ED";

export function normalizeDancerColor(color: unknown): string | null {
  return typeof color === "string" && /^#[0-9A-Fa-f]{6}$/.test(color)
    ? color.toUpperCase()
    : null;
}

/** 没认出来的人（"?"位）的圆点颜色：灰色，不用任何舞者的颜色（cards-snap 设计稿第三节）。 */
export const UNIDENTIFIED_DANCER_COLOR = "#6B7280";

export function dancerDisplayColor(dancer: FormationDancer): string {
  if (dancer.unidentified) return UNIDENTIFIED_DANCER_COLOR;
  return normalizeDancerColor(dancer.color) ?? DEFAULT_DANCER_COLOR;
}

/**
 * 走位线的 8 色（设计稿 20-design.md 第 3 节 4）：蓝、青、粉、黄、紫、绿、橙、红，在深色舞台上都看得清；
 * 前 5 个最常用，避开状态色，也避开红绿相邻。
 */
export const ROUTE_COLOR_PALETTE = ["#4C8DFF", "#22C3D6", "#FF6FB1", "#F2C94C", "#A77BFF", "#4CD07D", "#FF9F43", "#FF6B6B"] as const;

/**
 * 给一支舞做一个「走位颜色」取色器（走位线、终点目标圈、舞台圆点外的细描边用；圆点填色不变）：
 * - 设了颜色的舞者用他自己的颜色；
 * - 没设颜色的按编号从 ROUTE_COLOR_PALETTE 里循环取，跳过这支舞里已经有人手动选用的颜色（同一个 hex 算重复）；
 *   8 色都被手动用掉时不再跳过。
 * allDancers 传这支舞里所有出现过的舞者（各队形里的都可以，重复的不要紧）。
 */
export function routeColorPicker(allDancers: Iterable<Pick<FormationDancer, "color" | "unidentified">>): (dancer: Pick<FormationDancer, "id" | "color" | "unidentified">) => string {
  const used = new Set<string>();
  for (const dancer of allDancers) {
    if (dancer.unidentified) continue;
    const color = normalizeDancerColor(dancer.color);
    if (color) used.add(color);
  }
  const free = ROUTE_COLOR_PALETTE.filter((color) => !used.has(color));
  const choices: readonly string[] = free.length > 0 ? free : ROUTE_COLOR_PALETTE;
  return (dancer) => {
    if (dancer.unidentified) return UNIDENTIFIED_DANCER_COLOR;
    const own = normalizeDancerColor(dancer.color);
    if (own) return own;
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
    const color = normalizeDancerColor(dancer.color);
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
