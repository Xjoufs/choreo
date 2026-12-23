import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Platform, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_MOTION } from "../../constants/theme";
import { easeEnter } from "./easings";
import { useReducedMotion } from "./useReducedMotion";

const useNativeDriver = Platform.OS !== "web";

/**
 * 「刚刚放下的就是它」：编号落到人身上、标记落到舞台上。从稍大缩到原大（或 from<1 时从小长大），一次，不回弹。
 * 挂载时放一次，换 key 重放；只是画面，不挡触摸。
 */
export default function PopIn({ children, from = 1.3, duration = 120, style, testID }: {
  children: ReactNode;
  from?: number;
  duration?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const reduceMotion = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(progress, { toValue: 1, duration: duration || STUDIO_MOTION.press, easing: easeEnter, useNativeDriver });
    animation.start();
    return () => animation.stop();
  }, [progress, duration]);
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [reduceMotion ? 1 : from, 1] });
  return <Animated.View testID={testID} style={[style, { opacity: progress, transform: [{ scale }] }]}>{children}</Animated.View>;
}
