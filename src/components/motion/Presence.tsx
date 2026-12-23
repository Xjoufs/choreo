import { useRef, type ReactNode } from "react";
import { Animated, type StyleProp, type ViewStyle } from "react-native";

import { usePresence } from "./usePresence";
import { useReducedMotion } from "./useReducedMotion";

export type PresenceFrom = "fade" | "up" | "down" | "left" | "right" | "scale";

interface PresenceProps {
  visible: boolean;
  /** 从哪来：up = 从下面升上来（收起时往下回去），scale = 从 origin 那一角长出来。 */
  from?: PresenceFrom;
  /** 位移的距离（pt）。 */
  distance?: number;
  /** from="scale" 时从哪一角长出来，例如 "top right"。 */
  origin?: ViewStyle["transformOrigin"];
  enterMs?: number;
  exitMs?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  onExited?: () => void;
  children: ReactNode;
}

/**
 * 让一块东西有来有回：出现时从指定方向进来，visible 变 false 后原路退回去再卸载。
 * 退场时保留最后一次的内容、不再接收触摸，所以不会挡住下一次点击。
 * 「减弱动态效果」打开时只淡入淡出。
 */
export default function Presence({ visible, from = "fade", distance = 12, origin, enterMs, exitMs, style, testID, onExited, children }: PresenceProps) {
  const reduceMotion = useReducedMotion();
  const { mounted, progress } = usePresence(visible, { enterMs, exitMs, onExited });
  const last = useRef(children);
  if (visible) last.current = children;
  if (!mounted) return null;
  const slide = (start: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [start, 0] });
  const transform = reduceMotion || from === "fade" ? []
    : from === "scale" ? [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }]
    : from === "up" ? [{ translateY: slide(distance) }]
    : from === "down" ? [{ translateY: slide(-distance) }]
    : from === "left" ? [{ translateX: slide(-distance) }]
    : [{ translateX: slide(distance) }];
  return (
    <Animated.View testID={testID} pointerEvents={visible ? "box-none" : "none"}
      style={[style, { opacity: progress, transform }, from === "scale" && origin ? { transformOrigin: origin } : null]}>
      {visible ? children : last.current}
    </Animated.View>
  );
}
