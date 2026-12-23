import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Platform, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_MOTION } from "../../constants/theme";
import { easeEnter } from "./easings";
import { useReducedMotion } from "./useReducedMotion";

const useNativeDriver = Platform.OS !== "web";
/** 一组里最多错开这么多项，再往后一起出来：用户不用等列表表演完。 */
const MAX_STAGGERED = 4;

interface FadeInViewProps {
  children: ReactNode;
  /** 在一组里的第几个；每个比前一个晚 STUDIO_MOTION.stagger 出来。 */
  index?: number;
  /** 出现前往下偏多少；0 = 只淡入（换内容、同一块地方换一页时用）。 */
  offset?: number;
  /** 出现前往右偏多少（「下一张」从右边来时用）。 */
  offsetX?: number;
  duration?: number;
  /** false：先排好版但不显示、不能点（内容还没读完时用），变 true 再淡入。 */
  ready?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** 挂载时淡入并轻轻升起一次。换 key 就会重放：同一块地方换内容时用 offset={0}。 */
export default function FadeInView({ children, index = 0, offset = 8, offsetX = 0, duration = STUDIO_MOTION.base, ready = true, style, testID }: FadeInViewProps) {
  const reduceMotion = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!ready) return undefined;
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: reduceMotion ? STUDIO_MOTION.fast : duration,
      delay: reduceMotion ? 0 : Math.min(index, MAX_STAGGERED) * STUDIO_MOTION.stagger,
      easing: easeEnter,
      useNativeDriver,
    });
    animation.start();
    return () => animation.stop();
  }, [index, progress, reduceMotion, duration, ready]);

  const lift = reduceMotion ? 0 : offset;
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [lift, 0] });
  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [reduceMotion ? 0 : offsetX, 0] });
  return (
    <Animated.View testID={testID} pointerEvents={ready ? "auto" : "none"} style={[style, { opacity: progress, transform: [{ translateX }, { translateY }] }]}>
      {children}
    </Animated.View>
  );
}
