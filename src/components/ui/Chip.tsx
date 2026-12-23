import { Feather } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import PressableScale from "../motion/PressableScale";
import type { IconName } from "./Button";

export interface ChipProps {
  label: string;
  selected?: boolean;
  /** 已经处理过（例如已经标好的编号）：边框变蓝，不是选中。 */
  done?: boolean;
  onPress?: () => void;
  icon?: IconName;
  accessibilityLabel?: string;
  accessibilityRole?: "button" | "radio" | "tab" | "switch";
  disabled?: boolean;
  dimmed?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children?: ReactNode;
}

/** 一排里选一个或几个的小块：编号、队形、摆法、筛选。选中 = 实心蓝。 */
export default function Chip({ label, selected = false, done = false, onPress, icon, accessibilityLabel, accessibilityRole = "button", disabled = false, dimmed = false, style, testID, children }: ChipProps) {
  const color = selected ? STUDIO_COLORS.onAccent : dimmed ? STUDIO_COLORS.muted : STUDIO_COLORS.text;
  return (
    <PressableScale testID={testID} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected, ...(accessibilityRole === "radio" || accessibilityRole === "switch" ? { checked: selected } : {}) }} disabled={disabled} onPress={onPress}
      style={[styles.base, done && styles.done, selected && styles.selected, disabled && styles.disabled, style]}>
      {icon ? <Feather name={icon} size={16} color={color} /> : null}
      <Text numberOfLines={1} style={[styles.label, { color }]}>{label}</Text>
      {children}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    minWidth: STUDIO_TOUCH.min, minHeight: STUDIO_TOUCH.min, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    paddingHorizontal: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.pill, borderWidth: 1, borderColor: "transparent", backgroundColor: STUDIO_COLORS.raised,
  },
  done: { borderColor: STUDIO_COLORS.accentLine },
  selected: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  disabled: { opacity: 0.4 },
  label: { fontSize: STUDIO_TYPE.body, fontWeight: STUDIO_WEIGHT.strong },
});
