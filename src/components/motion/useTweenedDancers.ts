import { useEffect, useRef, useState } from "react";

import { STUDIO_MOTION } from "../../constants/theme";
import type { FormationDancer } from "../../types/formation";
import {
  easeOutCubic,
  hasDancerMovement,
  interpolateDancers,
  overlayDancerPositions,
} from "./dancerTween";
import { useReducedMotion } from "./useReducedMotion";

/**
 * Last positions shown on the stage. Switching formations replaces the route
 * (and remounts the editor), so the new screen starts from here and the dancers
 * walk to their next spots instead of jumping.
 */
let lastShown: { scope: string; dancers: FormationDancer[] } | null = null;

function positionSignature(dancers: FormationDancer[]): string {
  return dancers.map(d => `${d.id}:${d.x}:${d.y}`).join("|");
}

/**
 * Animates dancer positions toward `target` whenever they change (formation
 * switch, undo, presets, mirroring). Pass `animate: false` while a finger is
 * dragging so markers follow it exactly.
 */
export function useTweenedDancers(
  target: FormationDancer[],
  { animate, scope, duration = STUDIO_MOTION.slow }: { animate: boolean; scope?: string; duration?: number },
): FormationDancer[] {
  const reduceMotion = useReducedMotion();
  const carried = scope && lastShown?.scope === scope ? lastShown.dancers : null;
  const shownRef = useRef<FormationDancer[]>(carried ?? target);
  const targetRef = useRef(target);
  targetRef.current = target;
  const [frame, setFrame] = useState<FormationDancer[] | null>(
    () => typeof requestAnimationFrame === "function" && carried && hasDancerMovement(carried, target) ? carried : null,
  );
  const signature = positionSignature(target);

  useEffect(() => {
    const to = targetRef.current;
    if (scope) lastShown = { scope, dancers: to };
    const from = shownRef.current;
    const canAnimate = typeof requestAnimationFrame === "function";
    if (!animate || reduceMotion || !canAnimate || !hasDancerMovement(from, to)) {
      shownRef.current = to;
      setFrame(null);
      return;
    }
    const start = Date.now();
    let handle = 0;
    const step = () => {
      const progress = Math.min(1, (Date.now() - start) / duration);
      const next = interpolateDancers(from, to, easeOutCubic(progress));
      shownRef.current = next;
      setFrame(progress >= 1 ? null : next);
      if (progress < 1) handle = requestAnimationFrame(step);
    };
    handle = requestAnimationFrame(step);
    return () => cancelAnimationFrame(handle);
  }, [signature, animate, reduceMotion, duration, scope]);

  return frame ? overlayDancerPositions(target, frame) : target;
}
