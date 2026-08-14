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
    return formationChanged ? { ...formation, dancers } : formation;
  });

  return changed ? next : formations;
}
