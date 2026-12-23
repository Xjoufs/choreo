import { useEffect, useRef, useState } from "react";
import { Animated, Platform } from "react-native";

import { STUDIO_MOTION } from "../../constants/theme";
import { easeEnter, easeExit } from "./easings";

const useNativeDriver = Platform.OS !== "web";

/**
 * 出现 / 收起共用的进度：visible 变 false 后先把收起动画走完，再真正卸载。
 * progress 0 = 收起，1 = 完全出现。收起途中又打开时从当前位置接着走，不闪。
 */
export function usePresence(
  visible: boolean,
  { enterMs = STUDIO_MOTION.base, exitMs = STUDIO_MOTION.fast, onExited }: { enterMs?: number; exitMs?: number; onExited?: () => void } = {},
): { mounted: boolean; progress: Animated.Value } {
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  const exited = useRef(onExited);
  exited.current = onExited;
  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    if (!mounted) return undefined;
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: visible ? enterMs : exitMs,
      easing: visible ? easeEnter : easeExit,
      useNativeDriver,
    });
    animation.start(({ finished }) => {
      if (!finished || visible) return;
      setMounted(false);
      exited.current?.();
    });
    return () => animation.stop();
  }, [visible, mounted, enterMs, exitMs, progress]);

  return { mounted, progress };
}
