import { Feather } from "@expo/vector-icons";
import { ActivityIndicator, StyleSheet, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_TOUCH } from "../../constants/theme";
import PressableScale from "../motion/PressableScale";
import type { IconName } from "./Button";

export interface IconButtonProps {
  icon: IconName;
  /** 必填：图标按钮没有字，读屏全靠它。 */
  accessibilityLabel: string;
  onPress?: () => void;
  /** plain：顶栏里的（没有底色）；raised：浮在内容上或工具条里的（有圆底）；primary：播放键。 */
  variant?: "plain" | "raised" | "primary";
  size?: number;
  color?: string;
  disabled?: boolean;
  busy?: boolean;
  selected?: boolean;
  expanded?: boolean;
  accessibilityRole?: "button" | "switch" | "tab";
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** 全 App 唯一的图标按钮：44×44 圆形触区。 */
export default function IconButton({
  icon, accessibilityLabel, onPress, variant = "plain", size = 22, color, disabled = false, busy = false, selected, expanded,
  accessibilityRole = "button", style, testID,
}: IconButtonProps) {
  const tint = color ?? (variant === "primary" ? STUDIO_COLORS.onAccent : selected ? STUDIO_COLORS.accentText : STUDIO_COLORS.text);
  const off = disabled || busy;
  return (
    <PressableScale
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: off, ...(busy ? { busy } : {}), ...(selected === undefined ? {} : accessibilityRole === "switch" ? { checked: selected } : { selected }), ...(expanded === undefined ? {} : { expanded }) }}
      disabled={off}
      pressedScale={0.92}
      onPress={onPress}
      style={[styles.base, variant === "raised" && styles.raised, variant === "primary" && styles.primary, selected && variant !== "primary" && styles.selected, disabled && styles.disabled, style]}
    >
      {busy ? <ActivityIndicator size="small" color={tint} /> : <Feather name={icon} size={size} color={tint} />}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: { width: STUDIO_TOUCH.min, height: STUDIO_TOUCH.min, alignItems: "center", justifyContent: "center", borderRadius: STUDIO_TOUCH.min / 2 },
  raised: { backgroundColor: STUDIO_COLORS.raised },
  primary: { backgroundColor: STUDIO_COLORS.accentFill },
  selected: { backgroundColor: STUDIO_COLORS.accentSoft },
  disabled: { opacity: 0.4 },
});
