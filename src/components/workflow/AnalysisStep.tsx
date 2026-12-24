import { Feather } from "@expo/vector-icons";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
  STUDIO_TOUCH,
  STUDIO_TYPE,
} from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import { displayProjectTitle } from "../../text/displayNames";
import { tx } from "../../i18n/tx";
import { formatTime } from "../../utils/formatTime";
import { confirmAsync } from "../../utils/confirm";
// 阶段和「被打断」的形状只在识别的 hook 里定义一处，这里照着显示。
import type { AnalysisInterruption, AnalysisStage } from "../../hooks/useAutoFormationAnalysis";

export interface AnalysisStepProps {
  /** 识别引擎名（调试信息，页面上不再显示；留着给日志和设置页）。 */
  engineLabel?: string;
  stage?: AnalysisStage | null;
  /** 逐帧找人的进度 0..1；还没有时为 null。 */
  progress?: number | null;
  /**
   * 逐帧找人已经做完。识别停下来等用户回答（填人数、中途的提示）时没有阶段，
   * 这一页仍在后面：靠它知道第 1 段已经完成，不把进度画回「逐帧找人」。
   */
  detected?: boolean;
  onCancel: () => void;
  interrupted?: AnalysisInterruption | null;
  onRestart?: () => void;
  onBackToVideo?: () => void;
}

export function describeAnalysisProgress(
  stage: AnalysisStepProps["stage"],
  progress: number | null | undefined,
): string {
  if (stage === "detecting") {
    return typeof progress === "number" && Number.isFinite(progress)
      ? tx("正在逐帧找人 {0}%", percentOf(progress))
      : tx("正在逐帧找人…");
  }
  if (stage === "preparing") return tx("正在准备点名画面…");
  if (stage === "checking") return tx("正在核对这几次点名够不够，通常十几秒");
  if (stage === "identifying") return tx("正在推断每个人的编号，通常十几秒");
  return tx("识别进行中");
}

function percentOf(progress: number): number {
  return Math.round(Math.max(0, Math.min(1, progress)) * 100);
}

export type PhaseState = "done" | "active" | "todo";

/** 三段进度条：逐帧找人 → 点名 → 推断编号。准备点名画面时，第 1 段已完成、第 2 段进行中；人找完了在等用户回答时也是。 */
export function analysisPhases(stage: AnalysisStepProps["stage"], detected = false): Array<{ label: string; state: PhaseState }> {
  const active = stage === "identifying" ? 2 : stage === "preparing" || stage === "checking" || (!stage && detected) ? 1 : 0;
  return [tx("逐帧找人"), tx("点名"), tx("推断编号")].map((label, index) => ({
    label,
    state: index < active ? "done" : index === active ? "active" : "todo",
  }));
}

/** "取消识别"前确认框的说明（设计稿第七节确认表）。 */
export function cancelAnalysisMessage(stage: AnalysisStepProps["stage"], progress: number | null | undefined): string {
  if (stage === "preparing" || stage === "checking" || stage === "identifying") {
    return tx("已经点好的编号不会保留。留在这一页重新开始，不用再等逐帧找人。");
  }
  return typeof progress === "number" && Number.isFinite(progress)
    ? tx("逐帧找人已完成 {0}%，取消后要从头再来。", percentOf(progress))
    : tx("正在逐帧找人，取消后要从头再来。");
}

/** 被打断提示卡的说明和按钮。 */
export function interruptionCopy(interrupted: AnalysisInterruption): { message: string; restartLabel: string } {
  const reason = tx("刚才切到别的 App、接电话或锁屏时，系统暂停了识别。");
  const afterNaming = interrupted.stage !== "detecting";
  return {
    message: afterNaming ? `${reason}${tx("已经点好的编号没有保留。")}` : reason,
    restartLabel: interrupted.hasDetectionCache ? tx("重新点名") : tx("重新开始识别"),
  };
}

export default function AnalysisStep({
  stage,
  progress,
  detected = false,
  onCancel,
  interrupted = null,
  onRestart,
  onBackToVideo,
}: AnalysisStepProps) {
  const { state } = useChoreography();
  const title = displayProjectTitle(state.choreography.title);
  const duration = state.videoInfo?.duration;
  const heading = typeof duration === "number" && duration > 0 ? `${title} · ${formatTime(duration, { padMinutes: true })}` : title;

  const askCancel = async () => {
    const leave = await confirmAsync({
      title: tx("放弃这次识别？"),
      message: cancelAnalysisMessage(stage, progress),
      cancelText: tx("继续识别"),
      confirmText: tx("放弃识别"),
      destructive: true,
    });
    if (leave) onCancel();
  };

  if (interrupted) {
    const copy = interruptionCopy(interrupted);
    return (
      <ScrollView contentContainerStyle={styles.container}>
        <Text numberOfLines={1} style={styles.heading}>{heading}</Text>
        <View accessibilityRole="alert" style={styles.card}>
          <Feather name="pause-circle" size={28} color={STUDIO_COLORS.warning} />
          <Text style={styles.title}>{tx("识别被打断了")}</Text>
          <Text style={styles.subtitle}>{copy.message}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={copy.restartLabel} onPress={onRestart}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
            <Text style={styles.primaryText}>{copy.restartLabel}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("回到视频")} onPress={onBackToVideo}
            style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}>
            <Text style={styles.cancelText}>{tx("回到视频")}</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  const phases = analysisPhases(stage, detected);
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text numberOfLines={1} style={styles.heading}>{heading}</Text>
      <Text style={styles.title}>{tx("正在识别")}</Text>

      <View accessibilityRole="progressbar" accessibilityLabel={describeAnalysisProgress(stage, progress)} style={styles.phases}>
        {phases.map((phase, index) => (
          <View key={phase.label} style={styles.phase}>
            <View style={[styles.phaseBar, phase.state === "done" && styles.phaseDone, phase.state === "active" && styles.phaseActive]} />
            <View style={styles.phaseLabelRow}>
              {phase.state === "done" ? <Feather name="check" size={14} color={STUDIO_COLORS.success} /> : null}
              <Text numberOfLines={1} style={[styles.phaseLabel, phase.state === "active" && styles.phaseLabelActive]}>
                {`${index + 1} ${phase.label}`}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <View style={styles.progressRow}>
        <ActivityIndicator color={STUDIO_COLORS.accent} />
        <View style={styles.progressCopy}>
          <Text style={styles.progressText}>{describeAnalysisProgress(stage, progress)}</Text>
          {stage === "detecting" || (!stage && !detected) ? <Text style={styles.progressNote}>{tx("通常 1 分钟左右，视频越长越久")}</Text> : null}
        </View>
      </View>

      <Text style={styles.subtitle}>{tx("识别期间屏幕会保持亮着，请留在这个页面。找完人以后要你来点名：一般 3–5 次，容易认错的视频最多 8 次。")}</Text>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tx("取消识别")}
        style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}
        onPress={() => void askCancel()}
      >
        <Text style={styles.cancelText}>{tx("取消识别")}</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // iPad 上不铺满：最多 720 宽、居中（手机上 maxWidth 把它压回屏幕宽）。小屏和大字号时整页可以滚动，"取消识别"总能点到。
  container: { flexGrow: 1, justifyContent: "center", width: 720, maxWidth: "100%", alignSelf: "center", padding: STUDIO_SPACE.md, gap: STUDIO_SPACE.md },
  heading: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.label, fontWeight: "700" },
  title: { color: STUDIO_COLORS.text, fontSize: 24, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.body, lineHeight: 21 },
  phases: { flexDirection: "row", gap: STUDIO_SPACE.xs },
  phase: { flex: 1, gap: STUDIO_SPACE.xxs },
  phaseBar: { height: 6, borderRadius: 3, backgroundColor: STUDIO_COLORS.raised },
  phaseDone: { backgroundColor: STUDIO_COLORS.success },
  phaseActive: { backgroundColor: STUDIO_COLORS.accent },
  phaseLabelRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  phaseLabel: { flexShrink: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "700" },
  phaseLabelActive: { color: STUDIO_COLORS.text },
  progressRow: { minHeight: STUDIO_TOUCH.min, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm },
  progressCopy: { flex: 1, gap: 2 },
  progressText: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: "700" },
  progressNote: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption },
  card: {
    gap: STUDIO_SPACE.sm, padding: STUDIO_SPACE.lg, borderRadius: STUDIO_RADIUS.compact,
    borderWidth: 1, borderColor: STUDIO_COLORS.hairline, backgroundColor: STUDIO_COLORS.surface,
  },
  primaryButton: {
    minHeight: 48, alignItems: "center", justifyContent: "center", marginTop: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.accentFill,
  },
  primaryText: { color: STUDIO_COLORS.onAccent, fontSize: STUDIO_TYPE.body, fontWeight: "800" },
  cancelButton: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
  },
  cancelText: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: "800" },
  pressed: { opacity: 0.72 },
});
