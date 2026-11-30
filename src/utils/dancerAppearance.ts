import type { Formation, FormationDancer } from "../types/formation";

export const DEFAULT_DANCER_COLOR = "#2F80ED";

export function normalizeDancerColor(color: unknown): string | null {
  return typeof color === "string" && /^#[0-9A-Fa-f]{6}$/.test(color)
    ? color.toUpperCase()
    : null;
}

export function dancerDisplayColor(dancer: FormationDancer): string {
  return normalizeDancerColor(dancer.color) ?? DEFAULT_DANCER_COLOR;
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
      if (dancer.id !== dancerId || dancer.color === normalized) return dancer;
      changed = true;
      formationChanged = true;
      return { ...dancer, color: normalized };
    });
    // 原始站位里的同一个人也换色（看「原始站位」时颜色一致）。
    const rawDancers = formation.rawDancers?.map((dancer) => dancer.id === dancerId && dancer.color !== normalized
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
export function dancerMarkerLabel(dancer: Pick<FormationDancer, "id" | "name">): { inside: string; below: string | null } {
  const name = (dancer.name ?? "").trim();
  if (!name) return { inside: String(dancer.id), below: null };
  if (/^[0-9A-Za-z]{1,2}$/.test(name)) return { inside: name, below: null };
  const letters = Array.from(name);
  return { inside: String(dancer.id), below: letters.length > 6 ? `${letters.slice(0, 5).join("")}…` : name };
}
