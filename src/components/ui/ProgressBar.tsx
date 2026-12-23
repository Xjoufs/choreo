import { useEffect, useRef } from "react";
import { Animated, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_MOTION } from "../../constants/theme";

const useNativeDriver = Platform.OS !== "web";
const linear = (t: number) => t;

/**
 * 进度条：进度大约每半秒更新一次，条子匀速走到新位置，看起来一直在动，不一格一格跳。
 * 这是状态信息，不是装饰，所以减弱动态效果时照样走。progress 为 null 时是空条。
 */
export default function ProgressBar({ progress, color = STUDIO_COLORS.accent, height = 6, stepMs = 500, style }: {
  progress: number | null;
  color?: string;
  height?: number;
  /** 两次更新大约隔多久；条子用这么长时间走过去。 */
  stepMs?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const target = Math.max(0, Math.min(1, progress ?? 0));
  const value = useRef(new Animated.Value(target)).current;
  const last = useRef(target);
  useEffect(() => {
    const back = target < last.current;
    last.current = target;
    if (back) { value.setValue(target); return undefined; }
    const animation = Animated.timing(value, { toValue: target, duration: target >= 1 ? STUDIO_MOTION.fast : stepMs, easing: linear, useNativeDriver });
    animation.start();
    return () => animation.stop();
  }, [target, value, stepMs]);
  return (
    <View style={[styles.track, { height, borderRadius: height / 2 }, style]}>
      <Animated.View style={[styles.fill, { backgroundColor: color, borderRadius: height / 2, transformOrigin: "left", transform: [{ scaleX: value }] }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { overflow: "hidden", backgroundColor: STUDIO_COLORS.raised },
  fill: { width: "100%", height: "100%" },
});
