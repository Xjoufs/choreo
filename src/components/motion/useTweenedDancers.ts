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
 * dragging so markers follow it exactly. When `scope` itself changes the stage
 * is a different picture (another project, or the same one seen mirrored):
 * nobody walks across from the old picture, everyone is simply there.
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
  const shownScope = useRef(scope);
  const sameScope = shownScope.current === scope;
  const [frame, setFrame] = useState<FormationDancer[] | null>(
    () => typeof requestAnimationFrame === "function" && carried && hasDancerMovement(carried, target) ? carried : null,
  );
  const signature = positionSignature(target);
  /** 舞台上已经画到的是哪一份站位；和 signature 不一样就是这一次渲染刚换了目标，动画要等画完才开始。 */
  const settledSignature = useRef(signature);

  useEffect(() => {
    const to = targetRef.current;
    settledSignature.current = signature;
    const cut = shownScope.current !== scope;
    shownScope.current = scope;
    if (scope) lastShown = { scope, dancers: to };
    const from = shownRef.current;
    const canAnimate = typeof requestAnimationFrame === "function";
    if (cut || !animate || reduceMotion || !canAnimate || !hasDancerMovement(from, to)) {
      shownRef.current = to;
      setFrame(null);
      return;
    }
    const start = Date.now();
    let handle = 0;
    // 动画的第一步要等下一帧；这中间页面因为别的事又画一次（换队形时清掉选中的人），也得留在出发的地方。
    setFrame(from);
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

  if (frame && sameScope) return overlayDancerPositions(target, frame);
  // 刚换目标的这一帧：人还留在原来的地方，下一帧开始走。以前这一帧直接画了终点，人先闪到终点、再弹回来重走一遍
  //（盲审第七轮 3.26 / 4.13：左右翻转、排成圆形）。
  const aboutToMove = sameScope && signature !== settledSignature.current && animate && !reduceMotion && typeof requestAnimationFrame === "function";
  return aboutToMove && hasDancerMovement(shownRef.current, target) ? overlayDancerPositions(target, shownRef.current) : target;
}
