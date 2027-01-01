/**
 * 示例作品第一次被改动、自动另存为新作品时，屏幕下方轻提示一句"已另存为你的作品"，3 秒后自己消失
 * （设计稿 M-01、R-27）。挂在根布局里。
 */
import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../constants/theme";
import { tx } from "../i18n/tx";
import { useChoreography } from "../state/useChoreography";

const NOTICE_MS = 3000;

export default function SavedAsCopyNotice() {
  const { state, dispatch } = useChoreography();
  const insets = useSafeAreaInsets();
  const event = state.savedAsCopyEvent ?? null;
  useEffect(() => {
    if (!event) return undefined;
    const timer = setTimeout(() => dispatch({ type: "CLEAR_SAVED_AS_COPY_EVENT" }), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [event, dispatch]);
  if (!event) return null;
  return (
    <View pointerEvents="none" style={[styles.wrap, { bottom: Math.max(insets.bottom, STUDIO_SPACE.sm) + 72 }]}>
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.toast}>
        <Text style={styles.text} numberOfLines={2}>{event.conflict ? tx("已另存为「{0}」", event.title) : tx("已另存为你的作品")}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  toast: { paddingHorizontal: STUDIO_SPACE.md, paddingVertical: STUDIO_SPACE.xs, borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised },
  text: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "700" },
});
