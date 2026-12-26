import { useEffect, useRef } from "react";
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
import { easeEnter } from "./easings";
import { useReducedMotion } from "./useReducedMotion";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const useNativeDriver = Platform.OS !== "web";

type PressableScaleProps = Omit<PressableProps, "style"> & {
  style?: StyleProp<ViewStyle>;
  /** 按下时缩到多少。越大的东西缩得越少：卡片 0.985、按钮 0.97、图标 0.92。 */
  pressedScale?: number;
};

/**
 * 全 App 唯一的按压反馈：手指一碰就微微下沉、变暗，松开平稳回来，不弹。
 * 它只回答「我点到了」，所以不拖长、不回弹，也不影响 onPress 的时机。
 */
export default function PressableScale({
  style,
  pressedScale = 0.97,
  onPressIn,
  onPressOut,
  disabled,
  ...rest
}: PressableScaleProps) {
  const reduceMotion = useReducedMotion();
  const pressed = useRef(new Animated.Value(0)).current;
  const go = (toValue: number, duration: number) =>
    Animated.timing(pressed, { toValue, duration, easing: easeEnter, useNativeDriver }).start();

  // 按着的时候按钮被关掉（点下去页面进入「正在打开」、别的入口一起停用），松手那一下不会再送到：
  // 不在这里放开的话，等它重新能点时还停在按下的样子，变暗、缩小，像被禁用了（2026-12-24 盲审第三轮 1.3、2.8）。
  useEffect(() => {
    if (!disabled) return;
    pressed.stopAnimation();
    pressed.setValue(0);
  }, [disabled, pressed]);

  const pressIn = (event: GestureResponderEvent) => {
    go(1, STUDIO_MOTION.press);
    onPressIn?.(event);
  };
  const pressOut = (event: GestureResponderEvent) => {
    go(0, STUDIO_MOTION.fast);
    onPressOut?.(event);
  };

  const opacity = pressed.interpolate({ inputRange: [0, 1], outputRange: [1, 0.72] });
  const scale = pressed.interpolate({ inputRange: [0, 1], outputRange: [1, reduceMotion ? 1 : pressedScale] });
  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={pressIn}
      onPressOut={pressOut}
      style={disabled ? style : [style, { opacity, transform: [{ scale }] }]}
    />
  );
}
