import { useRef, useState, type ReactNode } from "react";
import { Animated, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, type LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import { usePresence } from "./usePresence";
import { useReducedMotion } from "./useReducedMotion";

/**
 * 底部卡片的那一层：蒙层只淡入淡出，卡片从底部升起、按原路退回，退完才卸载。
 * 只管怎么来怎么走；里面放什么、几个按钮由 BottomSheet 和使用方决定。
 */
export default function SheetSurface({ visible, backdropLabel, onRequestClose, dismissOnBackdrop, onClosed, children }: {
  visible: boolean;
  backdropLabel: string;
  onRequestClose: () => void;
  dismissOnBackdrop: boolean;
  onClosed?: () => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const { mounted, progress } = usePresence(visible, { onExited: onClosed });
  const [height, setHeight] = useState(0);
  // 收起途中保留最后一次的内容：使用方常在关掉的同时把数据清空，不能让卡片空着往下掉。
  const last = useRef(children);
  if (visible) last.current = children;
  if (!mounted) return null;
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [reduceMotion ? 0 : height || 400, 0] });
  return (
    <Modal visible transparent animationType="none" onRequestClose={onRequestClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.fill} pointerEvents={visible ? "auto" : "none"}>
        <Animated.View style={[styles.backdrop, { opacity: progress }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={backdropLabel} style={StyleSheet.absoluteFill} onPress={dismissOnBackdrop ? onRequestClose : undefined} />
        </Animated.View>
        <Animated.View accessibilityViewIsModal onLayout={(event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height)}
          style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, STUDIO_SPACE.xs) + STUDIO_SPACE.md, transform: [{ translateY }] }, reduceMotion && { opacity: progress }]}>
          {visible ? children : last.current}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: STUDIO_COLORS.scrim },
  sheet: {
    width: "100%", maxWidth: 480, alignSelf: "center", gap: STUDIO_SPACE.sm,
    paddingTop: STUDIO_SPACE.lg, paddingHorizontal: STUDIO_SPACE.lg,
    borderTopLeftRadius: STUDIO_RADIUS.card, borderTopRightRadius: STUDIO_RADIUS.card,
    backgroundColor: STUDIO_COLORS.surface,
  },
});
