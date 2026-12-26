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
import { bestVideoText } from "./expectedPeople";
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
  /**
   * 逐帧找人做完后问「几位舞者？」，用户把那张卡收起了：给了就在这一页放「填舞者人数」，点了再打开那张卡
   * （主人 2026-12-25：点取消只关面板，识别留着）。
   */
  onAskPeople?: () => void;
  /**
   * 识别停着，在等用户填「几位舞者？」（那张卡开着或收起了都算）。这时没有东西在跑：标题不写「正在识别」，
   * 不转圈，也不说「请留在这个页面」（盲审第六轮 4.19：明明在等我填人数，页面还写着正在识别）。
   */
  awaitingPeople?: boolean;
  /** 点了「取消识别」。要不要先问一句、问的时候识别又往前走了怎么办，由页面管（它还要管人数卡什么时候出）。 */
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

/** 被打断提示卡的说明和按钮。savedNamings：已经点完、存在作品里的点名次数。 */
export function interruptionCopy(interrupted: AnalysisInterruption, savedNamings = 0): { message: string; restartLabel: string } {
  const reason = tx("刚才切到别的 App、接电话或锁屏时，系统暂停了识别。");
  const afterNaming = interrupted.stage !== "detecting";
  if (afterNaming && savedNamings > 0) {
    return { message: `${reason}${tx("已经点完的 {0} 次点名都留着。", savedNamings)}`, restartLabel: tx("接着识别") };
  }
  return {
    message: afterNaming ? `${reason}${tx("已经点好的编号没有保留。")}` : reason,
    restartLabel: interrupted.hasDetectionCache ? tx("重新点名") : tx("重新开始识别"),
  };
}

export default function AnalysisStep({
  stage,
  progress,
  detected = false,
  onAskPeople, awaitingPeople = false,
  onCancel,
  interrupted = null,
  onRestart,
  onBackToVideo,
}: AnalysisStepProps) {
  const { state } = useChoreography();
  const title = displayProjectTitle(state.choreography.title);
  const duration = state.videoInfo?.duration;
  const heading = typeof duration === "number" && duration > 0 ? `${title} · ${formatTime(duration, { padMinutes: true })}` : title;

  if (interrupted) {
    const copy = interruptionCopy(interrupted, state.unfinishedNaming?.clicks.length);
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
  /** 轮到用户了：等着填人数。 */
  const waiting = awaitingPeople || Boolean(onAskPeople);
  /** 还在逐帧找人：第一段等待，最久，也还来得及换一段视频。 */
  const finding = !waiting && (stage === "detecting" || (!stage && !detected));
  // 逐帧找人这一段按真实进度填：以前一开始就是整条蓝的，像已经做完，等的一分钟里它一动不动（2026-12-23 走查）。
  // 还没有数字时是空的，不先画满再退回去。后两段没有百分比，进行中仍是整条蓝。
  const detectShare = typeof progress === "number" && Number.isFinite(progress) ? percentOf(progress) : 0;
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text numberOfLines={1} style={styles.heading}>{heading}</Text>
      <Text style={styles.title}>{waiting ? tx("等你填舞者人数") : tx("正在识别")}</Text>

      <View accessibilityRole="progressbar" accessibilityLabel={waiting ? tx("逐帧找人已经做完，等你填有几位舞者。") : describeAnalysisProgress(stage, progress)} style={styles.phases}>
        {phases.map((phase, index) => (
          <View key={phase.label} style={styles.phase}>
            {index === 0 && phase.state === "active" ? (
              <View style={styles.phaseBar}>
                <View testID="detect-progress-fill" style={[styles.phaseFill, { width: `${detectShare}%` }]} />
              </View>
            ) : (
              <View style={[styles.phaseBar, phase.state === "done" && styles.phaseDone, phase.state === "active" && styles.phaseActive]} />
            )}
            <View style={styles.phaseLabelRow}>
              {phase.state === "done" ? <Feather name="check" size={14} color={STUDIO_COLORS.success} /> : null}
              <Text numberOfLines={1} style={[styles.phaseLabel, phase.state === "active" && styles.phaseLabelActive]}>
                {`${index + 1} ${phase.label}`}
              </Text>
            </View>
          </View>
        ))}
      </View>

      {onAskPeople ? (
        // 等用户填人数：没有东西在转，说清停在哪、下一步点什么。
        <View style={styles.waiting}>
          <Text style={styles.progressText}>{tx("逐帧找人已经做完，结果留着。填上有几位舞者，就接着点名。")}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("填舞者人数")} onPress={onAskPeople}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
            <Text style={styles.primaryText}>{tx("填舞者人数")}</Text>
          </Pressable>
        </View>
      ) : waiting ? (
        // 人数卡开着，这一页在它后面：不转圈，只说停在哪。
        <View style={styles.progressRow}>
          <View style={styles.progressCopy}>
            <Text style={styles.progressText}>{tx("逐帧找人已经做完，等你填有几位舞者。")}</Text>
          </View>
        </View>
      ) : (
      <View style={styles.progressRow}>
        <ActivityIndicator color={STUDIO_COLORS.accent} />
        <View style={styles.progressCopy}>
          <Text style={styles.progressText}>{describeAnalysisProgress(stage, progress)}</Text>
          {finding ? <Text style={styles.progressNote}>{tx("通常 1 分钟左右，视频越长越久")}</Text> : null}
        </View>
      </View>
      )}

      <Text style={styles.subtitle}>{waiting
        ? tx("填好人数以后要你来点名：一般 3–5 次，容易认错的视频最多 8 次。")
        : tx("识别期间屏幕会保持亮着，请留在这个页面。找完人以后要你来点名：一般 3–5 次，容易认错的视频最多 8 次。")}</Text>
      {finding ? <Text testID="best-video" style={styles.subtitle}>{bestVideoText()}</Text> : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tx("取消识别")}
        style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}
        onPress={onCancel}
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
  phaseBar: { height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: STUDIO_COLORS.raised },
  phaseFill: { height: 6, borderRadius: 3, backgroundColor: STUDIO_COLORS.accent },
  phaseDone: { backgroundColor: STUDIO_COLORS.success },
  phaseActive: { backgroundColor: STUDIO_COLORS.accent },
  phaseLabelRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  phaseLabel: { flexShrink: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "700" },
  phaseLabelActive: { color: STUDIO_COLORS.text },
  progressRow: { minHeight: STUDIO_TOUCH.min, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm },
  progressCopy: { flex: 1, gap: 2 },
  waiting: { gap: STUDIO_SPACE.sm },
  // 百分比每半秒换一次：数字等宽，后面的字不跟着左右挪。
  progressText: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: "700", fontVariant: ["tabular-nums"] },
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
