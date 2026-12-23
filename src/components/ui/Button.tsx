import { Feather } from "@expo/vector-icons";
import type { ComponentProps, ReactNode } from "react";
import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import PressableScale from "../motion/PressableScale";

export type IconName = ComponentProps<typeof Feather>["name"];

/**
 * primary：这一屏现在该做的那件事，每屏最多一个。
 * secondary：别的常用操作。outline：次一级、但要看得出能点（例如「重新选视频」）。
 * plain：最轻，只有字（取消、知道了、撤销）。destructive：删除、清空，点了回不来。
 */
export type ButtonVariant = "primary" | "secondary" | "outline" | "plain" | "destructive";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  /** sm：行内小按钮（看起来 36 高，触区补到 44）；md：44；lg：页面底部的主操作，52。 */
  size?: ButtonSize;
  icon?: IconName;
  iconRight?: IconName;
  /** 读屏念的文字，默认同 label。 */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  disabled?: boolean;
  /** 正在做：图标换成转圈，不能再点，文字照旧（由调用方决定要不要换）。 */
  busy?: boolean;
  selected?: boolean;
  /** 占满一行里剩下的宽度。 */
  grow?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const HEIGHT: Record<ButtonSize, number> = { sm: 36, md: STUDIO_TOUCH.min, lg: 52 };

/** 全 App 唯一的文字按钮。需要别的样子时先想是不是层级没分对，再考虑加变体。 */
export default function Button({
  label, onPress, variant = "secondary", size = "md", icon, iconRight, accessibilityLabel, accessibilityHint,
  disabled = false, busy = false, selected, grow = false, style, testID,
}: ButtonProps) {
  const color = TEXT_COLOR[variant];
  const off = disabled || busy;
  const slop = (STUDIO_TOUCH.min - HEIGHT[size]) / 2;
  const iconSize = size === "lg" ? 20 : size === "sm" ? 15 : 17;
  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, ...(busy ? { busy } : {}), ...(selected === undefined ? {} : { selected }) }}
      disabled={off}
      hitSlop={slop > 0 ? { top: slop, bottom: slop } : undefined}
      onPress={onPress}
      style={[styles.base, { minHeight: HEIGHT[size] }, size === "sm" && styles.small, styles[variant], grow && styles.grow, disabled && styles.disabled, style]}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : icon ? <Feather name={icon} size={iconSize} color={color} /> : null}
      <Text numberOfLines={1} style={[styles.label, { color }, size === "lg" && styles.labelLarge, size === "sm" && styles.labelSmall]}>{label}</Text>
      {iconRight ? <Feather name={iconRight} size={iconSize} color={color} /> : null}
    </PressableScale>
  );
}

/** 并排的一组按钮：等高、等间距；放两个时左边是退路，右边是往前走。 */
export function ButtonRow({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

const TEXT_COLOR: Record<ButtonVariant, string> = {
  primary: STUDIO_COLORS.onAccent,
  secondary: STUDIO_COLORS.text,
  outline: STUDIO_COLORS.accentText,
  plain: STUDIO_COLORS.accentText,
  destructive: STUDIO_COLORS.onAccent,
};

const styles = StyleSheet.create({
  base: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: STUDIO_SPACE.xs,
    paddingHorizontal: STUDIO_SPACE.md, borderRadius: STUDIO_RADIUS.control,
  },
  small: { paddingHorizontal: STUDIO_SPACE.sm, gap: 6, borderRadius: STUDIO_RADIUS.small + 2 },
  primary: { backgroundColor: STUDIO_COLORS.accentFill },
  secondary: { backgroundColor: STUDIO_COLORS.raised },
  outline: { borderWidth: 1, borderColor: STUDIO_COLORS.accentLine },
  plain: { paddingHorizontal: STUDIO_SPACE.xs },
  destructive: { backgroundColor: STUDIO_COLORS.errorFill },
  grow: { flex: 1 },
  disabled: { opacity: 0.4 },
  label: { flexShrink: 1, fontSize: STUDIO_TYPE.body, fontWeight: STUDIO_WEIGHT.strong, textAlign: "center" },
  labelSmall: { fontSize: STUDIO_TYPE.label },
  labelLarge: { fontSize: STUDIO_TYPE.subheading },
  row: { flexDirection: "row", gap: STUDIO_SPACE.xs },
});
