import { StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
  STUDIO_TYPE,
} from "../../constants/theme";
import type { GuidedProjectPhase } from "../../workflow/guidedProjectFlow";
import { tx, txMark } from "../../i18n/tx";

interface WorkflowProgressProps {
  phase: GuidedProjectPhase;
}

const STEPS: Array<{ phase: GuidedProjectPhase; label: string }> = [
  { phase: "video", label: txMark("视频") },
  { phase: "analysis", label: txMark("分析") },
  { phase: "review", label: txMark("复核") },
];

export default function WorkflowProgress({ phase }: WorkflowProgressProps) {
  const currentIndex = STEPS.findIndex((step) => step.phase === phase);

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={tx("项目进度")}
      accessibilityValue={{
        min: 1,
        max: 3,
        now: currentIndex + 1,
        text: tx("第 {0} 步，共 3 步：{1}", currentIndex + 1, tx(STEPS[currentIndex].label)),
      }}
      style={styles.container}
    >
      {STEPS.map((step, index) => {
        const isCurrent = index === currentIndex;
        const isComplete = index < currentIndex;
        return (
          <View key={step.phase} style={styles.step}>
            <View
              style={[
                styles.marker,
                isComplete && styles.markerDone,
                isCurrent && styles.markerActive,
              ]}
            >
              <Text
                style={[
                  styles.markerText,
                  isComplete && styles.markerTextDone,
                  isCurrent && styles.markerTextActive,
                ]}
              >
                {isComplete ? "✓" : index + 1}
              </Text>
            </View>
            <Text style={[styles.label, isCurrent && styles.labelActive]}>
              {tx(step.label)}
            </Text>
            {index < STEPS.length - 1 ? (
              <View style={[styles.line, isComplete && styles.lineActive]} />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: STUDIO_SPACE.md,
    paddingVertical: STUDIO_SPACE.sm,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
  },
  step: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
  },
  marker: {
    width: 20,
    height: 20,
    borderRadius: STUDIO_RADIUS.control,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.raised,
  },
  // 这是进度，不是按钮：走过的步骤只留一个描边的小勾，只有当前这一步是实心的。
  // 以前三步都是实心蓝圆，和页面上的按钮一个样，点了却没反应（2026-11 盲审）。
  markerDone: { borderColor: STUDIO_COLORS.accentLine, backgroundColor: "transparent" },
  markerTextDone: { color: STUDIO_COLORS.accent },
  markerActive: {
    borderColor: STUDIO_COLORS.accent,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  markerText: {
    color: STUDIO_COLORS.muted,
    fontSize: STUDIO_TYPE.caption,
    fontWeight: "800",
  },
  markerTextActive: {
    color: STUDIO_COLORS.text,
  },
  label: {
    color: STUDIO_COLORS.muted,
    fontSize: 12,
    fontWeight: "700",
  },
  labelActive: {
    color: STUDIO_COLORS.text,
  },
  line: {
    flex: 1,
    height: 1,
    marginRight: STUDIO_SPACE.xs,
    backgroundColor: STUDIO_COLORS.hairline,
  },
  lineActive: {
    backgroundColor: STUDIO_COLORS.accent,
  },
});
