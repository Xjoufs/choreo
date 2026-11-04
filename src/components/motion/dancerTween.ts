import type { FormationDancer } from "../../types/formation";

/** Positions closer than this (viewBox units) are treated as unmoved. */
const MOVEMENT_EPSILON = 0.01;

export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - (1 - clamped) ** 3;
}

/** True when at least one dancer present in both lists changed position. */
export function hasDancerMovement(from: FormationDancer[], to: FormationDancer[]): boolean {
  const previous = new Map(from.map(d => [d.id, d]));
  return to.some(d => {
    const before = previous.get(d.id);
    return before !== undefined &&
      (Math.abs(before.x - d.x) > MOVEMENT_EPSILON || Math.abs(before.y - d.y) > MOVEMENT_EPSILON);
  });
}

/**
 * Moves dancers shared by both formations along a straight line; dancers that
 * only exist in `to` appear at their target and dancers only in `from` drop out.
 */
export function interpolateDancers(
  from: FormationDancer[],
  to: FormationDancer[],
  progress: number,
): FormationDancer[] {
  if (progress >= 1) return to;
  const previous = new Map(from.map(d => [d.id, d]));
  return to.map(d => {
    const before = previous.get(d.id);
    if (!before) return d;
    return { ...d, x: before.x + (d.x - before.x) * progress, y: before.y + (d.y - before.y) * progress };
  });
}

/**
 * Applies in-flight positions to the latest dancers so names and colors edited
 * mid-animation show immediately; unmoved dancers keep their identity.
 */
export function overlayDancerPositions(
  target: FormationDancer[],
  frame: FormationDancer[],
): FormationDancer[] {
  const positions = new Map(frame.map(d => [d.id, d]));
  return target.map(d => {
    const p = positions.get(d.id);
    return p && (p.x !== d.x || p.y !== d.y) ? { ...d, x: p.x, y: p.y } : d;
  });
}
