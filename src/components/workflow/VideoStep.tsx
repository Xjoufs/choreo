import { Feather } from "@expo/vector-icons";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import type { StagePoint } from "../../types";
import VideoPanel from "../VideoPanel";

export interface VideoStepProps {
  targetSelection?: { expectedPeople: number; points: StagePoint[] } | null;
  onSelectTarget?: (point: StagePoint) => void;
  onUndoTarget?: () => void;
  onConfirmTargets?: () => void;
  onCancelTargets?: () => void;
  analysisError: string | null;
  calibrationMode: boolean;
  calibrationPoints: StagePoint[];
  onStartAnalysis: () => void;
  onCreateManually: () => void;
  onReviewFormations?: () => void;
  onRelinkVideo: () => void;
  onToggleCalibration: () => void;
  onClearCalibration: () => void;
  onCalibrationPoint: (point: StagePoint) => void;
}

export default function VideoStep({
  targetSelection, onSelectTarget, onUndoTarget, onConfirmTargets, onCancelTargets,
  analysisError,
  calibrationMode,
  calibrationPoints,
  onStartAnalysis,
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
