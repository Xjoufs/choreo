import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, Platform, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_MOTION } from "../../constants/theme";
import { useReducedMotion } from "./useReducedMotion";

const useNativeDriver = Platform.OS !== "web";

interface FadeInViewProps {
  children: ReactNode;
  /** Position in a list; each step waits STUDIO_MOTION.stagger before entering. */
  index?: number;
  /** Starting vertical offset; panels rising from the toolbar use a larger lift. */
  offset?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Fades and lifts its children in once on mount. */
export default function FadeInView({ children, index = 0, offset = 10, style, testID }: FadeInViewProps) {
  const reduceMotion = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: STUDIO_MOTION.base,
      delay: Math.min(index, 8) * STUDIO_MOTION.stagger,
      easing: Easing.out(Easing.cubic),
      useNativeDriver,
    });
    animation.start();
    return () => animation.stop();
  }, [index, progress, reduceMotion]);

  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [offset, 0] });
  return (
    <Animated.View testID={testID} style={[style, { opacity: progress, transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}
