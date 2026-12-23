import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import PressableScale from "../motion/PressableScale";
import SegmentIndicator from "./SegmentIndicator";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  accessibilityLabel?: string;
}

/**
 * 二选一、三选一（标准队形 / 原始站位、跟视频看 / 一览）。每一格等宽，选中的底色滑过去。
 * role="tab" 用在换页，"radio" 用在换看法。
 */
export default function SegmentedControl<T extends string>({ options, value, onChange, role = "radio", accessibilityLabel, style, testID }: {
  options: ReadonlyArray<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  role?: "tab" | "radio";
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  return (
    <View testID={testID} accessibilityRole={role === "tab" ? "tablist" : "radiogroup"} accessibilityLabel={accessibilityLabel} style={[styles.control, style]}>
      <SegmentIndicator index={options.findIndex((option) => option.value === value)} count={options.length} />
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <PressableScale key={option.value} accessibilityRole={role} accessibilityLabel={option.accessibilityLabel ?? option.label}
            accessibilityState={role === "tab" ? { selected } : { selected, checked: selected }}
            onPress={() => { if (!selected) onChange(option.value); }} style={styles.segment}>
            <Text numberOfLines={1} style={[styles.label, selected && styles.labelSelected]}>{option.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  control: { flexDirection: "row", padding: 3, borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised },
  segment: { flex: 1, minHeight: STUDIO_TOUCH.min - 6, alignItems: "center", justifyContent: "center", paddingHorizontal: STUDIO_SPACE.sm },
  label: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.body, fontWeight: STUDIO_WEIGHT.medium },
  labelSelected: { color: STUDIO_COLORS.onAccent, fontWeight: STUDIO_WEIGHT.strong },
});
