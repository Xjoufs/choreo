import { useRef } from "react";
import {
  Animated,
  Platform,
  Pressable,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { STUDIO_MOTION } from "../../constants/theme";
import { useReducedMotion } from "./useReducedMotion";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const useNativeDriver = Platform.OS !== "web";

type PressableScaleProps = Omit<PressableProps, "style"> & {
  style?: StyleProp<ViewStyle>;
  /** Scale while pressed; cards use a smaller dip than buttons. */
  pressedScale?: number;
};

/** Pressable that dips and springs back so every tap has the same physical feel. */
export default function PressableScale({
  style,
  pressedScale = 0.96,
  onPressIn,
  onPressOut,
  disabled,
  ...rest
}: PressableScaleProps) {
  const reduceMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const opacity = useRef(new Animated.Value(1)).current;

  const pressIn = (event: GestureResponderEvent) => {
    if (!reduceMotion) {
      Animated.parallel([
        Animated.timing(scale, { toValue: pressedScale, duration: STUDIO_MOTION.press, useNativeDriver }),
        Animated.timing(opacity, { toValue: 0.86, duration: STUDIO_MOTION.press, useNativeDriver }),
      ]).start();
    } else {
      opacity.setValue(0.7);
    }
    onPressIn?.(event);
  };
  const pressOut = (event: GestureResponderEvent) => {
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, speed: 28, bounciness: 7, useNativeDriver }),
      Animated.timing(opacity, { toValue: 1, duration: STUDIO_MOTION.fast, useNativeDriver }),
    ]).start();
    onPressOut?.(event);
  };

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={pressIn}
      onPressOut={pressOut}
      style={[style, { opacity, transform: [{ scale }] }]}
    />
  );
}
