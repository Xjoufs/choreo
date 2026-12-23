import { Feather } from "@expo/vector-icons";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import Button, { type IconName } from "./Button";

export type NoticeTone = "info" | "success" | "warning" | "error";

/**
 * 页面里的一条提示：出了什么事 + 能做什么。error 只给真的失败，warning 只给「待确认 / 缺东西」。
 * 同一件事只提示一次，不在视频里和视频下面各说一遍。
 */
export default function Notice({ tone = "info", title, message, icon, actionLabel, actionAccessibilityLabel, onAction, busy, style, testID }: {
  tone?: NoticeTone;
  title?: string;
  message?: string;
  icon?: IconName;
  actionLabel?: string;
  actionAccessibilityLabel?: string;
  onAction?: () => void;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  return (
    <View testID={testID} accessibilityRole={tone === "error" || tone === "warning" ? "alert" : undefined} style={[styles.base, TONE[tone].box, style]}>
      <Feather name={icon ?? TONE[tone].icon} size={18} color={TONE[tone].color} />
      <View style={styles.copy}>
        {title ? <Text style={styles.title}>{title}</Text> : null}
        {message ? <Text style={[styles.message, !title && styles.messageOnly]}>{message}</Text> : null}
      </View>
      {actionLabel && onAction ? <Button size="sm" variant="outline" label={actionLabel} accessibilityLabel={actionAccessibilityLabel} onPress={onAction} busy={busy} /> : null}
    </View>
  );
}

const TONE: Record<NoticeTone, { icon: IconName; color: string; box: ViewStyle }> = {
  info: { icon: "info", color: STUDIO_COLORS.muted, box: { backgroundColor: STUDIO_COLORS.surface, borderColor: STUDIO_COLORS.hairline } },
  success: { icon: "check-circle", color: STUDIO_COLORS.success, box: { backgroundColor: STUDIO_COLORS.successSoft, borderColor: "transparent" } },
  warning: { icon: "alert-circle", color: STUDIO_COLORS.warning, box: { backgroundColor: STUDIO_COLORS.warningSoft, borderColor: STUDIO_COLORS.warningLine } },
  error: { icon: "alert-triangle", color: STUDIO_COLORS.error, box: { backgroundColor: STUDIO_COLORS.errorSoft, borderColor: STUDIO_COLORS.errorLine } },
};

const styles = StyleSheet.create({
  base: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm, paddingHorizontal: STUDIO_SPACE.sm, paddingVertical: STUDIO_SPACE.xs, borderRadius: STUDIO_RADIUS.control, borderWidth: 1 },
  copy: { flex: 1, gap: 2 },
  title: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: STUDIO_WEIGHT.strong },
  message: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.label, lineHeight: 19 },
  messageOnly: { color: STUDIO_COLORS.text },
});
