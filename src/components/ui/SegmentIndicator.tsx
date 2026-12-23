import { useEffect, useRef, useState } from "react";
import { Animated, Platform, StyleSheet, View, type LayoutChangeEvent } from "react-native";

import { STUDIO_COLORS, STUDIO_MOTION, STUDIO_RADIUS } from "../../constants/theme";
import { easeMove } from "../motion/easings";
import { useReducedMotion } from "../motion/useReducedMotion";

const useNativeDriver = Platform.OS !== "web";

/**
 * 分段控件里选中的那块底：从旧的一格滑到新的一格，告诉用户「还是同一个控件，只是换了一档」。
 * 第一次出现和减弱动态效果时直接到位。
 */
export default function SegmentIndicator({ index, count, inset = 3 }: { index: number; count: number; inset?: number }) {
  const reduceMotion = useReducedMotion();
  const [width, setWidth] = useState(0);
  const at = useRef(new Animated.Value(index)).current;
  const shown = useRef(false);
  useEffect(() => {
    if (!shown.current || reduceMotion) {
      at.setValue(index);
      if (width > 0) shown.current = true;
      return undefined;
    }
    const animation = Animated.timing(at, { toValue: index, duration: STUDIO_MOTION.base, easing: easeMove, useNativeDriver });
    animation.start();
    return () => animation.stop();
  }, [index, width, at, reduceMotion]);
  const step = count > 0 ? width / count : 0;
  return (
    <View pointerEvents="none" style={[styles.track, { top: inset, bottom: inset, left: inset, right: inset }]} onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 && index >= 0 ? (
        <Animated.View style={[styles.thumb, { width: step, transform: [{ translateX: Animated.multiply(at, step) }] }]} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { position: "absolute" },
  thumb: { height: "100%", borderRadius: STUDIO_RADIUS.control - 3, backgroundColor: STUDIO_COLORS.accentFill },
});
