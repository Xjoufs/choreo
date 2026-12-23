import { Feather } from "@expo/vector-icons";
import { useEffect, useRef } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import Presence, { type PresenceFrom } from "../motion/Presence";
import Button from "./Button";

/**
 * 做完一件事之后的一句话（「已对调 2 号和 4 号」+ 撤销）。浮在内容上面，不推动下面的东西；
 * autoHideMs 到了自己走（带撤销的给 8 秒，纯告知的给 3 秒，出错的不自动走）。放在哪由 style 定位。
 */
export default function Toast({ visible, message, tone = "info", actionLabel, onAction, onHide, autoHideMs, from = "up", style, testID }: {
  visible: boolean;
  message: string;
  tone?: "info" | "success" | "error";
  actionLabel?: string;
  onAction?: () => void;
  /** 自动收起时调用；调用方把 visible 改成 false。 */
  onHide?: () => void;
  autoHideMs?: number;
  from?: PresenceFrom;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const hide = useRef(onHide);
  hide.current = onHide;
  useEffect(() => {
    if (!visible || !autoHideMs) return undefined;
    const timer = setTimeout(() => hide.current?.(), autoHideMs);
    return () => clearTimeout(timer);
  }, [visible, message, autoHideMs]);
  return (
    <Presence visible={visible} from={from} testID={testID} style={style}>
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.toast}>
        {tone === "info" ? null : <Feather name={tone === "error" ? "alert-triangle" : "check"} size={16} color={tone === "error" ? STUDIO_COLORS.error : STUDIO_COLORS.success} />}
        <Text style={styles.message}>{message}</Text>
        {actionLabel && onAction ? <Button size="sm" variant="plain" label={actionLabel} onPress={onAction} /> : null}
      </View>
    </Presence>
  );
}

const styles = StyleSheet.create({
  toast: {
    minHeight: STUDIO_TOUCH.min, maxWidth: 520, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs,
    paddingHorizontal: STUDIO_SPACE.md, paddingVertical: STUDIO_SPACE.xxs, borderRadius: STUDIO_RADIUS.control, borderWidth: 1, borderColor: STUDIO_COLORS.outline,
    backgroundColor: STUDIO_COLORS.control, shadowColor: STUDIO_COLORS.videoBackground, shadowOpacity: 0.4, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  message: { flexShrink: 1, color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.label, lineHeight: 19, fontWeight: STUDIO_WEIGHT.medium },
});
