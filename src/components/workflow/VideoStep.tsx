import { useState } from "react";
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
import { AnchorNamingScroll, type AnchorNamingPanelProps } from "./AnchorNamingPanel";
import { tx, txMark } from "../../i18n/tx";

export type TrackingModeChoice = "auto" | "tracker" | "conservative";

/** 分析入口「怎么跟人」三个选项的名字和说明。 */
export const TRACKING_MODE_TEXT: Record<TrackingModeChoice, { label: string; text: string }> = {
  auto: { label: txMark("自动"), text: txMark("人分得开时按位置和速度接得更远，挤在一起或交叉时改成保守。推荐。") },
  tracker: { label: txMark("积极"), text: txMark("一律按位置和速度往下接，没编号的最少；人挤在一起时更容易认错。") },
  conservative: { label: txMark("保守"), text: txMark("人一靠近就断开，认错最少，但没编号的时段最多。") },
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
      title: tx("视频太短"),
      text: tx("这段视频不到 20 秒，只放得下一个点名时刻，识别后无法自查。直接手动创建队形更快：在舞台上自己摆出每个人。"),
      proceedLabel: tx("仍要分析"),
      declineLabel: tx("手动创建队形"),
    };
  }
  const head = tx("按 {0} 位舞者识别。", notice.expectedPeople);
  if (notice.tier === "good") {
    return { title: tx("预计效果好"), text: tx("{0}这段视频的人数和站位适合识别。", head), proceedLabel: tx("继续分析"), declineLabel: tx("手动创建队形") };
  }
  if (notice.tier === "fair") {
    return {
      title: tx("预计效果一般"),
      text: tx("{0}{1}。识别后请检查编号，有错可以逐段改。", head, notice.reason ?? "舞者经常互相遮挡"),
      proceedLabel: tx("继续分析"),
      declineLabel: tx("手动创建队形"),
    };
  }
  return {
    title: tx("预计效果差"),
    text: tx("{0}{1}。建议手动创建队形，或者继续识别并准备逐段检查。", head, notice.reason ?? "服装相近"),
    proceedLabel: tx("继续分析"),
    declineLabel: tx("手动创建队形"),
  };
}

export interface VideoStepProps {
  anchorNaming?: AnchorNamingPanelProps["naming"] | null;
  onSkipNaming?: () => void;
  onChangeAnchor?: () => void;
  onClearNaming?: () => void;
  onSelectDancer?: (dancer: number) => void;
  identityNotice?: IdentityNoticeCard | null;
  onAnswerIdentityNotice?: (proceed: boolean) => void;
  onPlaceNaming?: (point: StagePoint) => void;
  onUndoNaming?: () => void;
  onConfirmNamings?: () => void;
  /** 第 3 次起这一页点完后就用已点的几次开始推断。 */
  onFinishNamingsEarly?: () => void;
  onCancelTargets?: () => void;
  /** 点名页"改人数"：当前人数与打开改人数卡片。 */
  expectedPeople?: number | null;
  onChangePeople?: () => void;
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
  /** 校准时撤销上一点、全部重来。 */
  onUndoCalibrationPoint?: () => void;
  onResetCalibrationPoints?: () => void;
}

export default function VideoStep({
  anchorNaming, onSkipNaming, onChangeAnchor, onClearNaming, onSelectDancer, identityNotice, onAnswerIdentityNotice,
  onPlaceNaming, onUndoNaming, onConfirmNamings, onFinishNamingsEarly, onCancelTargets, expectedPeople = null, onChangePeople,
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
  onUndoCalibrationPoint,
  onResetCalibrationPoints,
}: VideoStepProps) {
  const { state } = useChoreography();
  const hasPlayableVideo = Boolean(
    state.videoStatus === "loaded" &&
      state.videoInfo?.uri &&
      !state.videoInfo.uri.startsWith("mock://"),
  );
  const hasCalibration = state.calibration?.calibrated === true;
  const hasVideoError = state.videoStatus === "error";
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // 标地面改为推荐步骤（主人 2026-11-30）：选好视频、还没标、也还没有分析结果时出一张卡；跳过后本次不再出。
  const [floorSkipped, setFloorSkipped] = useState(false);
  const suggestFloor = hasPlayableVideo && !hasCalibration && !calibrationMode && !floorSkipped && !onReviewFormations;
  const advancedSummary = [
    colourCues ? tx("已开服装颜色") : null,
    tracking !== "auto" ? tx(TRACKING_MODE_TEXT[tracking].label) : null,
  ].filter(Boolean).join(" · ");

  if (anchorNaming && onPlaceNaming && onUndoNaming && onSkipNaming && onConfirmNamings && onCancelTargets) {
    return (
      <AnchorNamingScroll
        style={styles.scroll}
        contentContainerStyle={styles.content}
        naming={anchorNaming}
        onPoint={onPlaceNaming}
        onUndo={onUndoNaming}
        onSkip={onSkipNaming}
        onChangeAnchor={onChangeAnchor}
        onClear={onClearNaming}
        onSelectDancer={onSelectDancer}
        onConfirm={onConfirmNamings}
        onFinishEarly={onFinishNamingsEarly}
        onCancel={onCancelTargets}
        expectedPeople={expectedPeople}
        onChangePeople={onChangePeople}
      />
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
              Alert.alert(tx("放弃这次点名，改为手动创建？"), tx("刚才点的名不会保留。之后想再识别，可以回到视频页重新开始（不用再等逐帧找人）。"), [
                { text: tx("取消"), style: "cancel" },
                { text: tx("放弃并手动创建"), style: "destructive", onPress: leave },
              ]);
            }}>
            <Text style={styles.manualButtonText}>{copy.declineLabel}</Text>
          </Pressable>
          {identityNotice.kind === "precheck" ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("重新点名")}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={() => { onAnswerIdentityNotice(false); onStartAnalysis(); }}>
              <Text style={styles.secondaryButtonText}>{tx("重新点名（不用再等逐帧找人）")}</Text>
            </Pressable>
          ) : null}
          {identityNotice.kind === "short-video" ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("换一段视频")}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={() => { onAnswerIdentityNotice(false); onRelinkVideo(); }}>
              <Text style={styles.secondaryButtonText}>{tx("换一段视频")}</Text>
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
        <Text style={styles.eyebrow}>{tx("视频")}</Text>
        <Text style={styles.title}>{tx("准备舞蹈视频")}</Text>
        <Text style={styles.subtitle}>{tx("确认画面可播放，再开始识别队形。")}</Text>
      </View>

      <View style={styles.videoCard}>
        <VideoPanel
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
              {hasVideoError ? tx("视频需要重新关联") : tx("还没有选择视频")}
            </Text>
            <Text style={styles.mediaText}>
              {hasVideoError
                ? state.videoError?.message ?? tx("原视频不可用，请重新选择。")
                : tx("从照片图库选择一段完整舞台视频。")}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hasVideoError ? tx("重新关联视频") : tx("选择视频")}
            style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}
            onPress={onRelinkVideo}
          >
            <Text style={styles.smallButtonText}>
              {hasVideoError ? tx("重新关联") : tx("选择视频")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {suggestFloor ? (
        <View style={styles.floorCard}>
          <Text style={styles.floorTitle}>{tx("先标一下地面（约 10 秒）")}</Text>
          <Text style={styles.calibrationNote}>
            {tx("在视频里点出地面四个角，队形图的前后左右会更贴近真实站位，分前后排更稳。不想做可以直接跳过。")}
          </Text>
          <View style={styles.calibrationRow}>
            <Pressable accessibilityRole="button" accessibilityLabel={tx("标地面四角")}
              style={({ pressed }) => [styles.secondaryButton, styles.floorButton, pressed && styles.pressed]}
              // 从卡片开始标：之后清除标地面只回到按钮，不再弹卡（审查 41 建议 3）。
              onPress={() => { setFloorSkipped(true); onToggleCalibration(); }}>
              <Feather name="maximize" size={16} color={STUDIO_COLORS.text} />
              <Text style={styles.secondaryButtonText}>{tx("标地面四角")}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={tx("跳过标地面")}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={() => setFloorSkipped(true)}>
              <Text style={styles.secondaryButtonText}>{tx("跳过")}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {hasPlayableVideo && !suggestFloor ? (
        <View style={styles.calibrationRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={calibrationMode ? tx("取消标地面") : hasCalibration ? tx("重标地面") : tx("标地面四角")}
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
              {calibrationMode ? tx("取消标地面") : hasCalibration ? tx("重标") : tx("标地面四角")}
            </Text>
          </Pressable>
          {hasCalibration ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("清除标地面")}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={onClearCalibration}
            >
              <Text style={styles.secondaryButtonText}>{tx("清除标地面")}</Text>
            </Pressable>
          ) : null}
          {calibrationMode && onUndoCalibrationPoint ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("撤销上一点")}
              accessibilityState={{ disabled: calibrationPoints.length === 0 }}
              disabled={calibrationPoints.length === 0}
              style={({ pressed }) => [styles.secondaryButton, calibrationPoints.length === 0 && styles.disabledButton, pressed && styles.pressed]}
              onPress={onUndoCalibrationPoint}
            >
              <Text style={styles.secondaryButtonText}>{tx("撤销上一点")}</Text>
            </Pressable>
          ) : null}
          {calibrationMode && onResetCalibrationPoints && calibrationPoints.length > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("全部重来")}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={onResetCalibrationPoints}
            >
              <Text style={styles.secondaryButtonText}>{tx("全部重来")}</Text>
            </Pressable>
          ) : null}
          {calibrationMode ? (
            <Text style={styles.calibrationHint}>{tx("已选")} {calibrationPoints.length}{tx("/4 个角点")}</Text>
          ) : hasCalibration ? (
            <Text style={styles.calibrationDone}>{tx("已标地面")}</Text>
          ) : null}
        </View>
      ) : null}
      {hasPlayableVideo && !suggestFloor ? (
        <Text style={styles.calibrationNote}>
          {calibrationMode
            ? tx("按视频画面的方向点舞台地面 4 个角：左后（远处左边）→ 右后 → 右前 → 左前（近处左边）。点错了可以撤销上一点；看不清地面时可先拖动进度条。")
            : hasCalibration
            ? tx("已标好地面，可以开始分析。队形的前后左右按你点的四个角换算。")
            : tx("标地面可以不做。做了的话，队形图的前后左右会更贴近真实站位：点出舞台地面的四个角即可。")}
        </Text>
      ) : null}

      {analysisError ? (
        <View accessibilityRole="alert" style={styles.analysisError}>
          <Text style={styles.analysisErrorTitle}>{tx("上次分析未完成")}</Text>
          <Text style={styles.analysisErrorText}>{analysisError}</Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        {onReviewFormations ? (
          <Pressable accessibilityRole="button" accessibilityLabel={tx("返回队形")}
            style={styles.secondaryButton} onPress={onReviewFormations}>
            <Text style={styles.secondaryButtonText}>{tx("返回队形")}</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx("开始分析")}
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
          <Text style={styles.primaryButtonText}>{tx("开始分析")}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx("手动创建队形")}
          style={({ pressed }) => [styles.manualButton, pressed && styles.pressed]}
          onPress={onCreateManually}
        >
          <Feather name="plus" size={18} color={STUDIO_COLORS.accent} />
          <Text style={styles.manualButtonText}>{tx("手动创建队形")}</Text>
        </Pressable>
      </View>

      {/* 说明和测试选项放在最后：进来先看到自己的视频和「开始分析」，要调选项的人再往下翻。 */}
      {hasPlayableVideo ? (
        <View style={styles.noticeCard}>
          <View style={styles.betaRow}>
            <Text style={styles.mediaTitle}>{tx("从视频识别队形")}</Text>
            <Text style={styles.betaTag}>Beta</Text>
          </View>
          <Text style={styles.mediaText}>{tx("你在几个关键时刻点出每位舞者（一般 3–5 次），应用推断其余时间的位置和编号。")}</Text>
          <Text style={styles.mediaText}>{tx("效果最好的视频：舞者 5 人以内、服装容易区分、手机固定、画面明亮、20 秒以上。")}</Text>
          <Text style={styles.mediaText}>{tx("识别结果可以逐段修改。")}</Text>
          {onChangeTracking || onToggleColourCues ? (
            // 测试用的识别选项默认收起，第一次用不用管（设计稿 L-04）；改过默认值时标题旁写出来，收起也看得到。
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: advancedOpen }}
              accessibilityLabel={advancedSummary ? tx("高级选项（{0}）", advancedSummary) : tx("高级选项")}
              onPress={() => setAdvancedOpen((open) => !open)} style={styles.advancedToggle}>
              <Feather name={advancedOpen ? "chevron-down" : "chevron-right"} size={16} color={STUDIO_COLORS.muted} />
              <Text style={styles.optionTitle}>{tx("高级选项")}</Text>
              {advancedSummary ? <Text numberOfLines={1} style={styles.advancedSummary}>{advancedSummary}</Text> : null}
            </Pressable>
          ) : null}
          {advancedOpen && onChangeTracking ? (
            <View style={styles.optionBlock}>
              <View style={styles.betaRow}>
                <Text style={styles.optionTitle}>{tx("怎么跟人")}</Text>
                <Text style={styles.betaTag}>{tx("测试")}</Text>
              </View>
              <View accessibilityRole="radiogroup" style={styles.segmentRow}>
                {(["auto", "tracker", "conservative"] as const).map((mode) => (
                  <Pressable
                    key={mode}
                    accessibilityRole="radio"
                    accessibilityLabel={tx("跟人方式：{0}", tx(TRACKING_MODE_TEXT[mode].label))}
                    accessibilityState={{ checked: tracking === mode }}
                    style={[styles.segment, tracking === mode && styles.segmentActive]}
                    onPress={() => onChangeTracking(mode)}
                  >
                    <Text style={[styles.segmentText, tracking === mode && styles.segmentTextActive]}>
                      {tx(TRACKING_MODE_TEXT[mode].label)}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.mediaText}>{tx(TRACKING_MODE_TEXT[tracking].text)}{tx("点名时尽量选每个人都看得清的时刻，编号会更准。")}</Text>
            </View>
          ) : null}
          {advancedOpen && onToggleColourCues ? (
            <View style={styles.optionRow}>
              <View style={styles.optionCopy}>
                <View style={styles.betaRow}>
                  <Text style={styles.optionTitle}>{tx("用服装颜色辅助认人")}</Text>
                  <Text style={styles.betaTag}>{tx("测试")}</Text>
                </View>
                <Text style={styles.mediaText}>
                  {colourCues
                    ? tx("已开启：按位置和动作认人，衣服颜色帮着补上认不出来的时段，并纠正跟错的人。服装相近时，颜色帮不上多少。")
                    : tx("已关闭：只按位置和动作认人。认错的少，但人被挡住或走散后接不回来，那些时段没有编号。")}
                </Text>
              </View>
              <Switch
                accessibilityLabel={tx("用服装颜色辅助认人（测试）")}
                accessibilityState={{ checked: colourCues }}
                value={colourCues}
                onValueChange={onToggleColourCues}
                trackColor={{ false: STUDIO_COLORS.hairline, true: STUDIO_COLORS.accent }}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  advancedToggle: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 },
  advancedSummary: { flexShrink: 1, color: STUDIO_COLORS.warning, fontSize: 12, fontWeight: "700" },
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
    minHeight: 44,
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
    fontSize: 12,
    fontWeight: "800",
  },
  mediaCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  mediaTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  mediaText: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16 },
  smallButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  smallButtonText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  disabledButton: { opacity: 0.4 },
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
  calibrationHint: { color: STUDIO_COLORS.warning, fontSize: 12, fontWeight: "700" },
  calibrationDone: { color: STUDIO_COLORS.success, fontSize: 12, fontWeight: "800" },
  calibrationNote: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 17 },
  floorCard: {
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  floorTitle: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  floorButton: { borderColor: STUDIO_COLORS.accent },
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
