import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** 全 App 只问系统一次、只订阅一次；之后挂载的界面第一帧就知道该不该动，不会先动一下再停。 */
let current = false;
let started = false;
const listeners = new Set<(value: boolean) => void>();

function publish(value: boolean) {
  current = value;
  listeners.forEach((listener) => listener(value));
}

function start() {
  if (started) return;
  started = true;
  AccessibilityInfo?.isReduceMotionEnabled?.().then(publish).catch(() => {});
  AccessibilityInfo?.addEventListener?.("reduceMotionChanged", publish);
}

start();

/** Follows the system "Reduce Motion" switch; movement falls back to a fade or an instant change. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(current);
  useEffect(() => {
    start();
    setReduced(current);
    listeners.add(setReduced);
    return () => { listeners.delete(setReduced); };
  }, []);
  return reduced;
}
