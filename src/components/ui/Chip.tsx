import { StyleSheet, Text } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import PressableScale from "../motion/PressableScale";

interface ChipProps {
  label: string;
  selected?: boolean;
  onPress: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  /** 一排里只能选一个的用 radio；只是长得像一排里的一块、点了就办事的用 button。 */
  accessibilityRole: "radio" | "button";
  /** 读屏念的文字，默认同 label。 */
  accessibilityLabel?: string;
  testID?: string;
}

const HEIGHT = 36;
const SLOP = (STUDIO_TOUCH.min - HEIGHT) / 2;

/**
 * 一排里选一个的小块（摆法、改哪些队形）。选中 = 浅蓝底加蓝描边，和选视频、检查编号那几页的分段选择一个样；
 * 不用实心蓝：那是这一屏的主按钮，一屏只有一个。
 */
export default function Chip({ label, selected = false, onPress, onPressIn, onPressOut, accessibilityRole, accessibilityLabel = label, testID }: ChipProps) {
  return (
    <PressableScale testID={testID} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityRole === "radio" ? { selected, checked: selected } : undefined}
      aria-checked={accessibilityRole === "radio" ? selected : undefined}
      hitSlop={{ top: SLOP, bottom: SLOP }} onPress={onPress} onPressIn={onPressIn} onPressOut={onPressOut} style={[styles.base, selected && styles.selected]}>
      <Text numberOfLines={1} style={[styles.label, selected && styles.labelSelected]}>{label}</Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    minWidth: STUDIO_TOUCH.min, height: HEIGHT, alignItems: "center", justifyContent: "center", paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.pill, borderWidth: 1, borderColor: STUDIO_COLORS.hairline, backgroundColor: STUDIO_COLORS.raised,
  },
  selected: { borderColor: STUDIO_COLORS.accent, backgroundColor: STUDIO_COLORS.accentSoft },
  label: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.label, fontWeight: STUDIO_WEIGHT.strong },
  labelSelected: { color: STUDIO_COLORS.text },
});
