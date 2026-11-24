import { Feather } from "@expo/vector-icons";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import { tx } from "../../i18n/tx";

export interface AnalysisStepProps {
  engineLabel: string;
  /** 新流程的阶段与检测进度（0..1）；旧流程不传。 */
  stage?: "detecting" | "preparing" | "identifying" | null;
  progress?: number | null;
  onCancel: () => void;
}

export function describeAnalysisProgress(
  stage: AnalysisStepProps["stage"],
  progress: number | null | undefined,
): string {
  if (stage === "detecting") {
    return typeof progress === "number" && Number.isFinite(progress)
      ? tx("正在逐帧找人 {0}%", Math.round(Math.max(0, Math.min(1, progress)) * 100))
      : tx("正在逐帧找人");
  }
  if (stage === "preparing") return tx("正在准备点名的画面（可能要十几秒，可以随时取消）");
  if (stage === "identifying") return tx("正在推断每个人的编号（可能要十几秒，可以随时取消）");
  return tx("分析进行中");
}

interface StoredAnalysisMetrics {
  sampledFrames: number;
  expectedPeople: number;
}

export function deriveRunningAnalysisMetrics(
  _storedAnalysis?: StoredAnalysisMetrics,
) {
  return {
    sampledFrames: tx("分析完成后显示"),
    detectedSlots: tx("分析完成后显示"),
  } as const;
}

export default function AnalysisStep({
  engineLabel,
  stage,
  progress,
  onCancel,
}: AnalysisStepProps) {
  const { state } = useChoreography();
  const filename = state.videoInfo?.uri.split("/").pop() ?? tx("当前视频");
  const metrics = deriveRunningAnalysisMetrics();

  return (
    <View style={styles.container}>
      <View style={styles.reference}>
        <Feather name="video" size={24} color={STUDIO_COLORS.accent} />
        <View style={styles.referenceCopy}>
          <Text style={styles.referenceLabel}>{tx("正在分析")}</Text>
          <Text numberOfLines={1} style={styles.referenceName}>{filename}</Text>
        </View>
        <ActivityIndicator color={STUDIO_COLORS.accent} />
      </View>

      <View style={styles.content}>
        <Text style={styles.eyebrow}>{tx("分析")}</Text>
        <Text style={styles.title}>{tx("正在识别队形")}</Text>
        <Text style={styles.subtitle}>{tx("一共三步：逐帧找人（约一分钟）→ 你来点名（最多 3 次）→ 推断编号。请留在这个页面、不要锁屏；找完人以后需要你回来点名。结果会先进入复核，不会直接替换现有队形。")}</Text>

        <View style={styles.metrics}>
          <Metric label={tx("识别引擎")} value={engineLabel} />
          <Metric label={tx("已采样画面")} value={metrics.sampledFrames} />
          <Metric label={tx("检测到的位置")} value={metrics.detectedSlots} />
        </View>

        <View accessibilityRole="progressbar" accessibilityLabel={tx("队形分析进行中")} style={styles.progressRow}>
          <ActivityIndicator color={STUDIO_COLORS.accent} />
          <Text style={styles.progressText}>{describeAnalysisProgress(stage, progress)}</Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx("取消分析")}
          style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}
          onPress={onCancel}
        >
          <Text style={styles.cancelText}>{tx("取消分析")}</Text>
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
  // iPad 上不铺满：最多 720 宽、居中（手机上 maxWidth 把它压回屏幕宽）。
  container: { flex: 1, width: 720, maxWidth: "100%", alignSelf: "center", padding: STUDIO_SPACE.md, gap: STUDIO_SPACE.lg },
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
