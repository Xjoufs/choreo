import { Feather } from "@expo/vector-icons";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";

export interface AnalysisStepProps {
  engineLabel: string;
  onCancel: () => void;
}

interface StoredAnalysisMetrics {
  sampledFrames: number;
  expectedPeople: number;
}

export function deriveRunningAnalysisMetrics(
  _storedAnalysis?: StoredAnalysisMetrics,
) {
  return {
    sampledFrames: "分析完成后显示",
    detectedSlots: "分析完成后显示",
  } as const;
}

export default function AnalysisStep({
  engineLabel,
  onCancel,
}: AnalysisStepProps) {
  const { state } = useChoreography();
  const filename = state.videoInfo?.uri.split("/").pop() ?? "当前视频";
  const metrics = deriveRunningAnalysisMetrics();

  return (
    <View style={styles.container}>
      <View style={styles.reference}>
        <Feather name="video" size={24} color={STUDIO_COLORS.accent} />
        <View style={styles.referenceCopy}>
          <Text style={styles.referenceLabel}>正在分析</Text>
          <Text numberOfLines={1} style={styles.referenceName}>{filename}</Text>
        </View>
        <ActivityIndicator color={STUDIO_COLORS.accent} />
      </View>

      <View style={styles.content}>
        <Text style={styles.eyebrow}>分析</Text>
        <Text style={styles.title}>正在识别队形</Text>
        <Text style={styles.subtitle}>保持此页面打开，结果会先进入复核，不会直接替换现有队形。</Text>

        <View style={styles.metrics}>
          <Metric label="识别引擎" value={engineLabel} />
          <Metric label="已采样画面" value={metrics.sampledFrames} />
          <Metric label="检测到的位置" value={metrics.detectedSlots} />
        </View>

        <View accessibilityRole="progressbar" accessibilityLabel="队形分析进行中" style={styles.progressRow}>
          <ActivityIndicator color={STUDIO_COLORS.accent} />
          <Text style={styles.progressText}>分析进行中</Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消分析"
          style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}
          onPress={onCancel}
        >
          <Text style={styles.cancelText}>取消分析</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: STUDIO_SPACE.md, gap: STUDIO_SPACE.lg },
  reference: {
    maxHeight: 112,
    minHeight: 88,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.md,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  referenceCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  referenceLabel: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  referenceName: { color: STUDIO_COLORS.muted, fontSize: 11 },
  content: { flex: 1, justifyContent: "center", gap: STUDIO_SPACE.sm },
  eyebrow: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "800" },
  title: { color: STUDIO_COLORS.text, fontSize: 24, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 20 },
  metrics: {
    marginTop: STUDIO_SPACE.sm,
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.md,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  metric: { flexDirection: "row", justifyContent: "space-between", gap: STUDIO_SPACE.md },
  metricLabel: { color: STUDIO_COLORS.muted, fontSize: 12 },
  metricValue: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  progressRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
  },
  progressText: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  cancelButton: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
  },
  cancelText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  pressed: { opacity: 0.72 },
});
