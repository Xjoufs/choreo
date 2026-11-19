import { Feather } from "@expo/vector-icons";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import type { StagePoint } from "../../types";
import VideoPanel from "../VideoPanel";
import AnchorNamingPanel, { type AnchorNamingPanelProps } from "./AnchorNamingPanel";

export type TrackingModeChoice = "auto" | "tracker" | "conservative";

/** 分析入口「怎么跟人」三个选项的名字和说明。 */
export const TRACKING_MODE_TEXT: Record<TrackingModeChoice, { label: string; text: string }> = {
  auto: { label: "自动", text: "人分得开时按位置和速度接得更远，挤在一起或交叉时改成保守。推荐。" },
  tracker: { label: "积极", text: "一律按位置和速度往下接，没编号的最少；人挤在一起时更容易认错。" },
  conservative: { label: "保守", text: "人一靠近就断开，认错最少，但没编号的时段最多。" },
};

/** 视频太短，或点完名后的预检结果（文案见 docs/video-identity-import.md 2.2）。 */
export type IdentityNoticeCard =
  | { kind: "short-video"; durationSeconds: number }
  | { kind: "precheck"; expectedPeople: number; tier: "good" | "fair" | "poor"; reason: string | null };

export function describeIdentityNotice(notice: IdentityNoticeCard): {
  title: string; text: string; proceedLabel: string; declineLabel: string;
} {
  if (notice.kind === "short-video") {
    return {
      title: "视频太短",
      text: "这段视频不到 20 秒，只放得下一个点名时刻，识别后无法自查。直接手动创建队形更快：在舞台上自己摆出每个人。",
      proceedLabel: "仍要识别",
      declineLabel: "手动创建队形",
    };
  }
  const head = `按 ${notice.expectedPeople} 位舞者识别。`;
  if (notice.tier === "good") {
    return { title: "预计效果好", text: `${head}这段视频的人数和站位适合识别。`, proceedLabel: "继续识别", declineLabel: "手动创建队形" };
  }
  if (notice.tier === "fair") {
    return {
      title: "预计效果一般",
      text: `${head}${notice.reason ?? "舞者经常互相遮挡"}。识别后请检查编号，有错可以逐段改。`,
      proceedLabel: "继续识别",
      declineLabel: "手动创建队形",
    };
  }
  return {
    title: "预计效果差",
    text: `${head}${notice.reason ?? "服装相近"}。建议手动创建队形，或者继续识别并准备逐段检查。`,
    proceedLabel: "继续识别",
    declineLabel: "手动创建队形",
  };
}

export interface VideoStepProps {
  anchorNaming?: AnchorNamingPanelProps["naming"] | null;
  onSkipTarget?: () => void;
  onChangeMoment?: () => void;
  onClearNaming?: () => void;
  onSelectDancer?: (dancer: number) => void;
  identityNotice?: IdentityNoticeCard | null;
  onAnswerIdentityNotice?: (proceed: boolean) => void;
  targetSelection?: { expectedPeople: number; points: StagePoint[] } | null;
  onSelectTarget?: (point: StagePoint) => void;
  onUndoTarget?: () => void;
  onConfirmTargets?: () => void;
  onCancelTargets?: () => void;
  analysisError: string | null;
  calibrationMode: boolean;
  calibrationPoints: StagePoint[];
  onStartAnalysis: () => void;
  /** 测试选项：身份推断时用服装颜色辅助认人。不传 onToggleColourCues 时不显示开关。 */
  colourCues?: boolean;
  onToggleColourCues?: (value: boolean) => void;
  /** 主模型的跟踪方式（测试选项）。不传 onChangeTracking 时不显示。 */
  tracking?: TrackingModeChoice;
  onChangeTracking?: (mode: TrackingModeChoice) => void;
  onCreateManually: () => void;
  onReviewFormations?: () => void;
  onRelinkVideo: () => void;
  onToggleCalibration: () => void;
  onClearCalibration: () => void;
  onCalibrationPoint: (point: StagePoint) => void;
}

export default function VideoStep({
  anchorNaming, onSkipTarget, onChangeMoment, onClearNaming, onSelectDancer, identityNotice, onAnswerIdentityNotice,
  targetSelection, onSelectTarget, onUndoTarget, onConfirmTargets, onCancelTargets,
  analysisError,
  calibrationMode,
  calibrationPoints,
  onStartAnalysis,
  colourCues = false,
  onToggleColourCues,
  tracking = "auto",
  onChangeTracking,
  onCreateManually,
  onReviewFormations,
  onRelinkVideo,
  onToggleCalibration,
  onClearCalibration,
  onCalibrationPoint,
}: VideoStepProps) {
  const { state } = useChoreography();
  const hasPlayableVideo = Boolean(
    state.videoStatus === "loaded" &&
      state.videoInfo?.uri &&
      !state.videoInfo.uri.startsWith("mock://"),
  );
  const hasCalibration = state.calibration?.calibrated === true;
  const hasVideoError = state.videoStatus === "error";

  if (anchorNaming && onSelectTarget && onUndoTarget && onSkipTarget && onConfirmTargets && onCancelTargets) {
    return (
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <AnchorNamingPanel
          naming={anchorNaming}
          onPoint={onSelectTarget}
          onUndo={onUndoTarget}
          onSkip={onSkipTarget}
          onChangeMoment={onChangeMoment}
          onClear={onClearNaming}
          onSelectDancer={onSelectDancer}
          onConfirm={onConfirmTargets}
          onCancel={onCancelTargets}
        />
      </ScrollView>
    );
  }

  if (identityNotice && onAnswerIdentityNotice) {
    const copy = describeIdentityNotice(identityNotice);
    return (
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View accessibilityRole="alert" style={styles.noticeCard}>
          <Text style={styles.title}>{copy.title}</Text>
          <Text style={styles.subtitle}>{copy.text}</Text>
        </View>
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" accessibilityLabel={copy.proceedLabel}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
            onPress={() => onAnswerIdentityNotice(true)}>
            <Text style={styles.primaryButtonText}>{copy.proceedLabel}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={copy.declineLabel}
            style={({ pressed }) => [styles.manualButton, pressed && styles.pressed]}
            onPress={() => {
              const leave = () => { onAnswerIdentityNotice(false); onCreateManually(); };
              // 点名已经做完了：改走手动会丢掉刚才点的名，先问一句。
              if (identityNotice.kind !== "precheck") { leave(); return; }
              Alert.alert("放弃这次点名，改为手动创建？", "刚才点的名不会保留。之后想再识别，可以回到视频页重新开始（不用再等逐帧找人）。", [
                { text: "取消", style: "cancel" },
                { text: "放弃并手动创建", style: "destructive", onPress: leave },
              ]);
            }}>
            <Text style={styles.manualButtonText}>{copy.declineLabel}</Text>
          </Pressable>
          {identityNotice.kind === "precheck" ? (
            <Pressable accessibilityRole="button" accessibilityLabel="重新点名"
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={() => { onAnswerIdentityNotice(false); onStartAnalysis(); }}>
              <Text style={styles.secondaryButtonText}>重新点名（不用再等逐帧找人）</Text>
            </Pressable>
          ) : null}
          {identityNotice.kind === "short-video" ? (
            <Pressable accessibilityRole="button" accessibilityLabel="换一段视频"
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={() => { onAnswerIdentityNotice(false); onRelinkVideo(); }}>
              <Text style={styles.secondaryButtonText}>换一段视频</Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.intro}>
        <Text style={styles.eyebrow}>视频</Text>
        <Text style={styles.title}>准备舞蹈视频</Text>
        <Text style={styles.subtitle}>确认画面可播放，再开始识别队形。</Text>
      </View>

      {hasPlayableVideo && !targetSelection ? (
        <View style={styles.noticeCard}>
          <View style={styles.betaRow}>
            <Text style={styles.mediaTitle}>从视频识别队形</Text>
            <Text style={styles.betaTag}>Beta</Text>
          </View>
          <Text style={styles.mediaText}>你在 3 个时刻点出每位舞者，应用推断其余时间的位置和编号。</Text>
          <Text style={styles.mediaText}>效果最好的视频：舞者 5 人以内、服装容易区分、手机固定、画面明亮、20 秒以上。</Text>
          <Text style={styles.mediaText}>识别结果可以逐段修改。</Text>
          {onChangeTracking ? (
            <View style={styles.optionBlock}>
              <View style={styles.betaRow}>
                <Text style={styles.optionTitle}>怎么跟人</Text>
                <Text style={styles.betaTag}>测试</Text>
              </View>
              <View accessibilityRole="radiogroup" style={styles.segmentRow}>
                {(["auto", "tracker", "conservative"] as const).map((mode) => (
                  <Pressable
                    key={mode}
                    accessibilityRole="radio"
                    accessibilityLabel={`跟人方式：${TRACKING_MODE_TEXT[mode].label}`}
                    accessibilityState={{ checked: tracking === mode }}
                    style={[styles.segment, tracking === mode && styles.segmentActive]}
                    onPress={() => onChangeTracking(mode)}
                  >
                    <Text style={[styles.segmentText, tracking === mode && styles.segmentTextActive]}>
                      {TRACKING_MODE_TEXT[mode].label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.mediaText}>{TRACKING_MODE_TEXT[tracking].text}点名时尽量选每个人都看得清的时刻，编号会更准。</Text>
            </View>
          ) : null}
          {onToggleColourCues ? (
            <View style={styles.optionRow}>
              <View style={styles.optionCopy}>
                <View style={styles.betaRow}>
                  <Text style={styles.optionTitle}>用服装颜色辅助认人</Text>
                  <Text style={styles.betaTag}>测试</Text>
                </View>
                <Text style={styles.mediaText}>
                  {colourCues
                    ? "已开启：先按位置和动作认人，认不出来的时段再用衣服颜色补编号。服装相近时，补上的编号可能有错。"
                    : "已关闭：只按位置和动作认人。认错的少，但人被挡住或走散后接不回来，那些时段没有编号。"}
                </Text>
              </View>
              <Switch
                accessibilityLabel="用服装颜色辅助认人（测试）"
                accessibilityState={{ checked: colourCues }}
                value={colourCues}
                onValueChange={onToggleColourCues}
                trackColor={{ false: STUDIO_COLORS.hairline, true: STUDIO_COLORS.accent }}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={styles.videoCard}>
        <VideoPanel
          targetSelection={targetSelection && onSelectTarget ? { points: targetSelection.points, onPoint: onSelectTarget } : undefined}
          calibrationMode={calibrationMode}
          calibrationPoints={calibrationPoints}
          onCalibrationPoint={onCalibrationPoint}
          onRelinkVideo={onRelinkVideo}
        />
      </View>

      {!hasPlayableVideo || hasVideoError ? (
        <View accessibilityRole={hasVideoError ? "alert" : undefined} style={styles.mediaCard}>
          <Feather
            name={hasVideoError ? "alert-triangle" : "video"}
            size={20}
            color={hasVideoError ? STUDIO_COLORS.error : STUDIO_COLORS.accent}
          />
          <View style={styles.mediaCopy}>
            <Text style={styles.mediaTitle}>
              {hasVideoError ? "视频需要重新关联" : "还没有选择视频"}
            </Text>
            <Text style={styles.mediaText}>
              {hasVideoError
                ? state.videoError?.message ?? "原视频不可用，请重新选择。"
                : "从照片图库选择一段完整舞台视频。"}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hasVideoError ? "重新关联视频" : "选择视频"}
            style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}
            onPress={onRelinkVideo}
          >
            <Text style={styles.smallButtonText}>
              {hasVideoError ? "重新关联" : "选择视频"}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {targetSelection ? (
        <View style={styles.actions}>
          <Text style={styles.mediaTitle}>首帧选人：{targetSelection.points.length}/{targetSelection.expectedPeople}</Text>
          <Text style={styles.mediaText}>点身体中间，每人只点一次。数字就是之后的舞者编号。跟丢的片段不会拿旁观者补位，也不会自动恢复跟踪。</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="撤销上一位舞者" onPress={onUndoTarget} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>撤销上一人</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="确认舞者并分析"
            disabled={!hasPlayableVideo || targetSelection.points.length !== targetSelection.expectedPeople}
            style={[styles.primaryButton, (!hasPlayableVideo || targetSelection.points.length !== targetSelection.expectedPeople) && styles.disabled]}
            onPress={onConfirmTargets}><Text style={styles.primaryButtonText}>确认舞者并分析</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="取消选人" onPress={onCancelTargets} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>取消选人</Text>
          </Pressable>
        </View>
      ) : null}

      {hasPlayableVideo && !targetSelection ? (
        <View style={styles.calibrationRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={calibrationMode ? "取消校准" : "校准舞台"}
            accessibilityState={{ selected: calibrationMode }}
            style={({ pressed }) => [
              styles.secondaryButton,
              calibrationMode && styles.secondaryButtonActive,
              pressed && styles.pressed,
            ]}
            onPress={onToggleCalibration}
          >
            <Feather name="maximize" size={16} color={STUDIO_COLORS.text} />
            <Text style={styles.secondaryButtonText}>
              {calibrationMode ? "取消校准" : "校准舞台"}
            </Text>
          </Pressable>
          {hasCalibration ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清除校准"
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={onClearCalibration}
            >
              <Text style={styles.secondaryButtonText}>清除校准</Text>
            </Pressable>
          ) : null}
          {calibrationMode ? (
            <Text style={styles.calibrationHint}>已选 {calibrationPoints.length}/4 个角点</Text>
          ) : null}
        </View>
      ) : null}

      {analysisError ? (
        <View accessibilityRole="alert" style={styles.analysisError}>
          <Text style={styles.analysisErrorTitle}>上次分析未完成</Text>
          <Text style={styles.analysisErrorText}>{analysisError}</Text>
        </View>
      ) : null}

      {!targetSelection && <View style={styles.actions}>
        {onReviewFormations ? (
          <Pressable accessibilityRole="button" accessibilityLabel="返回队形"
            style={styles.secondaryButton} onPress={onReviewFormations}>
            <Text style={styles.secondaryButtonText}>返回队形</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="开始分析"
          accessibilityState={{ disabled: !hasPlayableVideo }}
          disabled={!hasPlayableVideo}
          style={({ pressed }) => [
            styles.primaryButton,
            !hasPlayableVideo && styles.disabled,
            pressed && styles.pressed,
          ]}
          onPress={onStartAnalysis}
        >
          <Feather name="activity" size={18} color={STUDIO_COLORS.text} />
          <Text style={styles.primaryButtonText}>开始分析</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="手动创建队形"
          style={({ pressed }) => [styles.manualButton, pressed && styles.pressed]}
          onPress={onCreateManually}
        >
          <Feather name="plus" size={18} color={STUDIO_COLORS.accent} />
          <Text style={styles.manualButtonText}>手动创建队形</Text>
        </Pressable>
      </View>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: {
    // iPad 上不铺满：和视频面板一样最多 960 宽、居中。
    width: "100%",
    maxWidth: 960,
    alignSelf: "center",
    gap: STUDIO_SPACE.md,
    padding: STUDIO_SPACE.md,
    paddingBottom: STUDIO_SPACE.xl,
  },
  intro: { gap: STUDIO_SPACE.xxs },
  eyebrow: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "800" },
  title: { color: STUDIO_COLORS.text, fontSize: 22, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 19 },
  videoCard: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  mediaCard: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  noticeCard: {
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  betaRow: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    marginTop: STUDIO_SPACE.xs,
    paddingTop: STUDIO_SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  optionCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  optionBlock: {
    gap: STUDIO_SPACE.xs,
    marginTop: STUDIO_SPACE.xs,
    paddingTop: STUDIO_SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  segmentRow: { flexDirection: "row", gap: STUDIO_SPACE.xs },
  segment: {
    flex: 1,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
  },
  segmentActive: { borderColor: STUDIO_COLORS.accent, backgroundColor: STUDIO_COLORS.accentSoft },
  segmentText: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "700" },
  segmentTextActive: { color: STUDIO_COLORS.text },
  optionTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  betaTag: {
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    color: STUDIO_COLORS.text,
    backgroundColor: STUDIO_COLORS.accentFill,
    fontSize: 10,
    fontWeight: "800",
  },
  mediaCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  mediaTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  mediaText: { color: STUDIO_COLORS.muted, fontSize: 11, lineHeight: 16 },
  smallButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  smallButtonText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  calibrationRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
  },
  secondaryButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  secondaryButtonActive: { borderColor: STUDIO_COLORS.warning },
  secondaryButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  calibrationHint: { color: STUDIO_COLORS.warning, fontSize: 11, fontWeight: "700" },
  analysisError: {
    gap: STUDIO_SPACE.xxs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.error,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  analysisErrorTitle: { color: STUDIO_COLORS.error, fontSize: 13, fontWeight: "800" },
  analysisErrorText: { color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 18 },
  actions: { gap: STUDIO_SPACE.sm },
  primaryButton: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  primaryButtonText: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800" },
  manualButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: STUDIO_RADIUS.control,
  },
  manualButtonText: { color: STUDIO_COLORS.accent, fontSize: 14, fontWeight: "800" },
  pressed: { opacity: 0.76 },
  disabled: { opacity: 0.38 },
});
